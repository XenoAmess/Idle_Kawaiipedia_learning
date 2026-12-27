import test from 'node:test';
import assert from 'node:assert/strict';
import {changes,fingerprints,inspectPackage} from '../patch-review.mjs';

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
