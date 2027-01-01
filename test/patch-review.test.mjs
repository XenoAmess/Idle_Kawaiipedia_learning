import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {exe} from '../game.mjs';
import {changes,compareBaseline,fingerprints,inspectInstallation,inspectPackage} from '../patch-review.mjs';

function fixture(diff={},close=()=>{}) {
  const files={'main.js':'main','src/renderer/systems/offline.js':'calc',
    'data/challenges.json':'[]','src/renderer/index.html':'home',...diff};
  return {names:()=>[...Object.keys(files),'save.json','data/music.ogg','src/icon.png'],
    get:name=>{assert.ok(Object.hasOwn(files,name));return files[name];},close};
}

test('compare only packed game code and data, with deterministic path ordering',()=>{
  const before=fingerprints(fixture({'data/stale.json':'old'}));
  const after=fingerprints(fixture({'main.js':'new','src/menu.js':'menu','data/new.json':'new'}));
  assert.equal(Object.keys(before).length,5);
  assert.deepEqual(changes(before,before),{added:[],removed:[],modified:[]});
  assert.deepEqual(changes(before,after),{added:['data/new.json','src/menu.js'],
    removed:['data/stale.json'],modified:['main.js']});
  for (const invalid of [{},undefined,{'main.js':'missing'}])
    assert.throws(()=>changes(invalid,after),/Invalid/);
});

test('never report a partial or changing package and always close the file',()=>{
  let closed=0;
  const open=()=>fixture({},()=>closed++);
  for (const key of ['dev','size','mtimeMs','ino']) {
    let n=1;
    assert.throws(()=>inspectPackage(open,()=>({[key]:n++})),/changed/);
  }
  const incomplete=()=>({...open(),names:()=>['main.js']});
  assert.throws(()=>inspectPackage(incomplete,()=>({})),/Incomplete/);
  const report=inspectPackage(open,()=>({size:300,mtimeMs:50}));
  assert.equal(report.mtime,50);
  assert.equal(closed,6);
});

test('report the native version without executing the main process module',()=>{
  const inspect=source=>inspectPackage(()=>fixture({'src/main/game-version.cjs':source}),()=>({}));
  assert.equal(inspect('throw Error(); module.exports={GAME_VERSION:"1.3.1"};').version,'1.3.1');
  assert.equal(inspect('{"GAME_VERSION": "1.10.21"}').version,'1.10.21');
  assert.equal(inspect('const OLD_GAME_VERSION="1.0.0"').version,undefined);
});

test('detect an executable-only update and distinguish missing entry point coverage',t=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'pilot-patch-'));
  const file=path.join(tmp,exe);
  t.after(()=>{fs.rmSync(file,{force:true});fs.rmdirSync(tmp);});
  const content=Buffer.alloc(1024*1024+13,13);
  fs.writeFileSync(file,content);
  const open=()=>fixture({'preload.js':'bridge','package.json':'{}'});
  const scan=()=>inspectInstallation(file,open,()=>({size:1})).hashes;
  const before=scan();
  assert.equal(before[exe],createHash('sha256').update(content).digest('hex'));
  const old=fingerprints(fixture());
  const expected={added:[],removed:[],modified:[],untracked:[exe,'package.json','preload.js'].sort()};
  assert.deepEqual(compareBaseline('old',before,()=>JSON.stringify({hashes:old})),expected);
  delete old['src/renderer/index.html'];
  const legacy=file=>{
    if (file.startsWith('package-')) throw Object.assign(Error('missing'),{code:'ENOENT'});
    return JSON.stringify(old);
  };
  assert.deepEqual(compareBaseline('old',before,legacy).untracked,
    [...expected.untracked,'src/renderer/index.html'].sort());
  content[content.length-1]++;
  fs.writeFileSync(file,content);
  assert.deepEqual(compareBaseline('old',scan(),()=>JSON.stringify({hashes:before})),
    {added:[],removed:[],modified:[exe]});
  assert.throws(()=>inspectInstallation(file,()=>fixture({},()=>fs.appendFileSync(file,'x')),()=>({})),
    /executable changed/);
  fs.truncateSync(file,0);
  assert.throws(scan,/Missing game executable/);
});

test('compare a pre-HTML flat baseline without reporting pages as new code',()=>{
  const before=fingerprints(fixture({'data/old.json':'one'}));
  delete before['src/renderer/index.html'];
  const after=fingerprints(fixture({'src/renderer/systems/runtime.js':'tick','main.js':'updated'}));
  const read=file=>{
    if (file==='version-27776862.json') return JSON.stringify(before);
    throw Object.assign(Error('missing'),{code:'ENOENT'});
  };
  assert.deepEqual(compareBaseline('27776862',after,read),{
    added:['src/renderer/systems/runtime.js'],removed:['data/old.json'],modified:['main.js'],
    untracked:['src/renderer/index.html']
  });
  const known=path=>{
    assert.equal(path,'package-27776862.json');
    return JSON.stringify({hashes:before});
  };
  assert.deepEqual(compareBaseline('27776862',after,known),changes(before,after));
  assert.throws(()=>compareBaseline('old',after,()=>'{'),SyntaxError);
  assert.throws(()=>compareBaseline('old',after,()=>{throw Error('cannot read');}),/cannot read/);
  assert.throws(()=>compareBaseline('../old',after,read),/Invalid baseline/);
  delete before['main.js'];
  assert.throws(()=>compareBaseline('27776862',after,read),/Incomplete/);
});
