import test from 'node:test';
import assert from 'node:assert/strict';
import {changes,compareBaseline,fingerprints,inspectPackage} from '../patch-review.mjs';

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
