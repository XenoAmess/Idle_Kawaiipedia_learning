import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { publicStatus, publishStatus, Journal } from '../journal.mjs';

test('status readers retain a complete sample even when replacement is blocked', t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pilot-status-'));
  const file=path.join(dir,'status.json');
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const initial={epoch:7,paused:true},next={epoch:9,paused:false};
  publishStatus(file,initial);
  const fd=fs.openSync(file,'r');
  try {
    const published=publishStatus(file,next);
    assert.deepEqual(JSON.parse(fs.readFileSync(fd)),initial);
    assert.deepEqual(JSON.parse(fs.readFileSync(file)),published ? next : initial);
  } finally { fs.closeSync(fd); }
  const latest={epoch:10,paused:true};
  assert.ok(publishStatus(file,latest));
  assert.deepEqual(JSON.parse(fs.readFileSync(file)),latest);
  assert.deepEqual(fs.readdirSync(dir),['status.json']);
});

test('a settings panel blocks actions without classifying an unfocused game as active player input',()=>{
  const s={view:'other',epoch:4,focused:false,paused:false,reason:'settings',
    formation:'f',equipped:'q',ranks:{a:1},favoriteTimes:{a:120},progress:'p',beforeCollection:'old',contributions:{a:4},combatCounts:{a:{attacks:3}}};
  const report=publicStatus(s,null);
  assert.equal(report.paused,true);
  assert.equal(report.focused,false);
  assert.equal(report.pauseReason,'设置面板仍打开');
  assert.equal(s.paused,false);
  for (const key of ['ranks','contributions','combatCounts','favoriteTimes','progress','beforeCollection','formation','equipped'])
    assert.equal(key in report,false);
});

test('only a matching multi-step job owns its dialog',()=>{
  const s={view:'bulk',epoch:4,paused:false};
  assert.equal(publicStatus(s,{type:'gear',epoch:4}).paused,false);
  for(const job of [null,{type:'gear',epoch:3},{type:'invite',epoch:4}])
    assert.equal(publicStatus(s,job).reason,'unowned');
  assert.equal(publicStatus({...s,reason:'player'},null).reason,'player');
  assert.equal(publicStatus({...s,view:'home'},null).paused,false);
  const page={...s,view:'seals',ownSelector:true};
  assert.equal(publicStatus(page,null).paused,false);
  assert.equal(publicStatus({...page,reason:'grace'},null).reason,'grace');
  assert.equal(publicStatus({...page,ownSelector:false},{type:'challenge',epoch:4}).reason,'unowned');
});

test('dose reports display only complete counts and omit unknown history',()=>{
  const journal=new Journal();
  const before={count:3,share:0.8};
  journal.study({name:'A',before,after:{...before,counts:{attacks:23,crits:20,echoCount:15}},reason:'complete'},1000);
  assert.match(journal.actions[0],/攻击 23 次，暴击 20 次，额外攻击 15 次/);
  assert.equal(journal.actions[0].split('→')[0].includes('攻击'),false);
});
