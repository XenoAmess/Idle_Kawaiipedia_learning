import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Dosing } from '../dosing.mjs';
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
    doseTicket:'local',lastLaunch:{},formation:'f',equipped:'q',ranks:{a:1},favoriteTimes:{a:120},progress:'p',beforeCollection:'old',contributions:{a:4},combatCounts:{a:{attacks:3}}};
  const report=publicStatus(s,null);
  assert.equal(report.paused,true);
  assert.equal(report.focused,false);
  assert.equal(report.pauseReason,'设置面板仍打开');
  assert.equal(s.paused,false);
  for (const key of ['doseTicket','lastLaunch','ranks','contributions','combatCounts','favoriteTimes','progress','beforeCollection','formation','equipped'])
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

test('explain idle stock using the actual rotation, per-item holds and first-clear guard',()=>{
  const items={attack_up:2,crit_rate_up:0,crit_mult_up:0,speed_up:0};
  const s={view:'home',mode:'normal',phase:'result',resultLeft:8,nextSeal:20,items,fever:{},invites:[]};
  const d=new Dosing({last:100000});
  d.rounds=[{},{},{}];
  const explain=(at,diff={},advance)=>elixirReport({...s,...diff},d,{},null,at,advance,{}).reasons.join(' ');
  assert.match(explain(155000),/常规用药间隔剩余 65 秒/);
  assert.match(explain(130000,{items:{...items,attack_up:48}}),/加速用药间隔剩余 20 秒/);
  d.saved.quickDoses=2;
  assert.match(explain(130000,{items:{...items,attack_up:48}}),/加速用药间隔剩余 60 秒/);
  assert.equal(explain(220000),'');
  assert.match(explain(220000,{phase:'battle'}),/等待普通战斗结算/);
  assert.match(explain(220000,{}, {collect:true,missing:2}),/保留第 20 封印首通样本/);
  d.hold.attack_up=222001;
  assert.match(explain(220000),/攻击药暂缓复核，剩余 3 秒/);
  assert.doesNotMatch(explain(220000,{focused:true}),/剩余/);
  assert.equal(explain(220000,{items:{...items,attack_up:0}}),'');
});

test('distinguish the speed review gate from its independent live comparison timer',()=>{
  const items={attack_up:0,crit_mult_up:0,crit_rate_up:0,speed_up:116};
  const s={items,invites:[],view:'home',mode:'normal',phase:'battle',battleLeft:8,fever:{charge:100}};
  const d=new Dosing();
  d.hold.speed_up=d.missingSpeedUntil=11111;
  const explain=(diff={},gate={},review={},proof)=>elixirReport({...s,...diff},d,review,proof,1000,
    undefined,undefined,gate).reasons.join(' ');
  assert.match(explain({},{placing:true}),/速度药现场比价间隔剩余 11 秒.*徽章或贴纸/);
  assert.match(explain({},{wait:true}),/合并下一批速度药/);
  assert.match(explain({waiting:[[5,120]]}),/临近的招募/);
  assert.match(explain({fever:{charge:1680}}),/FEVER/);
  assert.match(explain({},{},{next:2001}),/速度审核重试间隔剩余 2 秒/);
  assert.match(explain({battleLeft:5.9}),/普通战斗开局/);
  assert.doesNotMatch(explain({},{placing:true},{},{amount:116,captured:900}),/徽章|暂无可用/);
  for (const diff of [{focused:true},{paused:true},{mode:'challenge'},{fever:{running:true}}])
    assert.doesNotMatch(explain(diff,{placing:true}),/速度审核|现场比价|暂无可用/);
});
