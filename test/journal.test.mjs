import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { publicStatus, publishStatus, Journal, elixirReport, inventoryTable } from '../journal.mjs';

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

test('show the rolling stock balance and offline speed review without inferring missing debits',()=>{
  const now=120000;
  const s={items:{attack_up:136,crit_rate_up:37,crit_mult_up:119,speed_up:128},invites:[],mode:'normal',fever:{}};
  const saved={flow:{since:0,stock:{...s.items,attack_up:4},changes:[
    {at:60000,item:'attack_up',count:110},{at:119000,item:'attack_up',count:-132},
    {at:60000,item:'speed_up',count:103}]},study:{after:[{}]}};
  const d={saved,rounds:[{}]};
  const text=(state=s,review={},proof)=>inventoryTable(elixirReport(state,d,review,proof,now)).join('\n');
  const live=text(s,{child:{},started:20000,amount:106});
  assert.match(live,/攻击 \| 4 \| 110 \| 132 \| -22 \| 55.00/);
  assert.match(live,/合计 \| 288 \| 213 \| 132 \| \+81/);
  assert.match(live,/已观察 1 \/ 3 场/);
  assert.match(live,/106 瓶逐帧验证中，已用 100 秒/);
  assert.match(text(s,{},{amount:106,captured:40000}),/106 瓶已通过离线验证/);
  const player=text({...s,focused:true});
  assert.match(player,/暂无连续的收支记录/);
  assert.ok(!player.includes('确认使用'));
  saved.pending={};
  assert.match(text(),/尚未核实/);
  assert.ok(!text().includes('确认使用'));
});
