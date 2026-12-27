import {test} from 'node:test';
import assert from 'node:assert/strict';
import {auditFarm,auditReserve,breakEven,delivery} from '../seal-economy.mjs';
import {Policy} from '../policy.mjs';

const at=seconds=>new Date(seconds*1000).toISOString();
const round=(t,endTick)=>({time:at(t),event:'round',endTick,damage:1000});
const start={time:at(20),event:'start',target:7,success:true,receipt:{items:{attack_up:4}},
  prediction:{item:'attack_up',count:10}};
const win={time:at(52),event:'outcome',action:'start',stage:7,won:true,result:'observed',
  inventoryConfirmed:true,rewards:[{item:'attack_up',count:10}]};
const dose=(t,n)=>({event:'elixir',verified:true,time:at(t),item:'attack_up',amount:6,
  before:{stock:n},after:{stock:n-6},gain:60,baseline:1000});
const batches=[dose(100,14),dose(200,10),dose(300,12)];

test('reserve audit ignores pickups and rejects gaps, uncertain doses and unfinished windows',()=>{
  const first=dose(0,18),end=round(180,900);
  const entries=[first,dose(70,13),dose(140,12),dose(180,6)];
  assert.deepEqual(auditReserve(entries),{threshold:12,windows:1,peak:12,stocked:1,exceeded:0});
  assert.equal(auditReserve([first,...entries.slice(1,3),dose(175,6),end]).exceeded,1);
  assert.equal(auditReserve(entries.slice(0,-1)).windows,0);
  for (const change of [{event:'attached'},{event:'paused',reason:'player'},{event:'control-change'},
    {...dose(100,6),verified:false},{...dose(100,6),amount:3},{time:at(69)}])
    assert.equal(auditReserve([first,entries[1],{time:at(100),...change},end]).windows,0);
});

test('two full doses postpone only a winning stage 7 repeat and release on a stock change',()=>{
  const pick={id:7,item:'attack_up',count:10,gain:0.018};
  const other={id:8,item:'crit_rate_up',count:10,gain:0.003};
  const p=Object.assign(new Policy(),{forecast:12e9,damage:Array(5).fill(4e9),gearId:1,
    review:{epoch:1,endTick:500,levels:400,values:[pick,other],at:900000}});
  const s={view:'home',mode:'normal',phase:'result',resultLeft:9,epoch:1,endTick:500,
    gear:1,levels:400,canChallenge:true,fever:{charge:700},invites:[],items:{attack_up:12,crit_rate_up:2},
    nextSeal:9,nextHp:25e9,repeat:[{...pick,hp:6e8},{...other,hp:5e9}],
    seals:[...Array(6).fill([1]),[15,4e9],[1,5.1e9]]};
  assert.equal(p.decide(s,900000),undefined);
  assert.equal(p.decide({...s,nextHp:10e9},900000).advance,true);
  assert.equal(p.decide({...s,items:{attack_up:11}},900000).value,7);
  const next={...s,endTick:600};
  assert.deepEqual(p.pricing(next,920000),[]);
  assert.equal(p.pricing(next,1020000).length,2);
  assert.equal(p.pricing({...next,items:{attack_up:6}},920000).length,2);
  p.review.values=[{...other,gain:0.03},pick];
  assert.equal(p.decide(s,900000).value,8);
});

test('account for stock present at launch and later drops without spending a bottle twice',()=>{
  const parts=delivery(batches,start,10);
  assert.deepEqual(parts.map(p=>p.amount),[2,6,2]);
  assert.deepEqual(parts.map(p=>p.delay),[80,180,280]);
  assert.equal(delivery(batches.slice(0,2),start,10),undefined);
  for (const extra of [{event:'paused',reason:'player'},{event:'control-change'},dose(55,12),
    {...dose(55,14),verified:false}]) assert.equal(delivery([extra,...batches],start,10),undefined);
  assert.equal(breakEven(32,[{delay:100,gain:0.05},{delay:900,gain:0.05}]),740);
  assert.equal(breakEven(32,[{delay:300,gain:0.05},{delay:250,gain:0.05}]),undefined);
});

test('measure ordinary time displaced by an inventory-confirmed repeat, excluding interruptions',()=>{
  const prefix=[round(0,0),round(20,100),start],rest=[round(72,500),...batches];
  const result=auditFarm([...prefix,win,...rest]);
  assert.equal(result.normal,20);
  assert.equal(result.cost,32);
  assert.equal(result.lostRounds,1.6);
  assert.equal(result.completed,1);
  assert.ok(Math.abs(result.runs[0].payback-500)<1e-8);
  for (const bad of [[{...win,inventoryConfirmed:false}],[{event:'stopped'},win],[win,win],
    [{event:'fever'},win],[{...win,stage:8}],[{...win,won:false}]])
    assert.equal(auditFarm([...prefix,...bad,...rest]).observed,0);
});

test('defer only low-return stage 7 repeats near LR, preserving first clears and high gains',()=>{
  const pick={id:7,item:'attack_up',count:10,gain:0.025};
  const p=Object.assign(new Policy(),{forecast:5e9,damage:Array(5).fill(5e9/3),gearId:1,
    review:{epoch:1,endTick:500,levels:400,values:[pick]}});
  const s={view:'home',mode:'normal',phase:'result',resultLeft:9,epoch:1,endTick:500,
    gear:1,levels:400,canChallenge:true,fever:{charge:700},invites:[],items:{attack_up:1},
    nextSeal:9,nextHp:25e9,lrRemaining:15e9,repeat:[{...pick,hp:6e8}],
    seals:[...Array(6).fill([1]),[15,4e9],[1,5.1e9]]};
  assert.equal(p.decide(s,0),undefined);
  assert.equal(p.decide({...s,nextHp:5e9},0).advance,true);
  for (const value of [null,undefined,NaN,15e9+1,440e9])
    assert.equal(p.decide({...s,lrRemaining:value},0).value,7);
  for (const diff of [{gain:0.2},{id:8},{item:'speed_up'}])
    assert.equal(p.deferForLR(s,{...pick,...diff}),false);
});

test('a near invitation preserves the ongoing study ahead of a repeat, without holding up scarce doses or first clears',()=>{
  const pick={id:7,item:'attack_up',count:10,gain:0.0156};
  const p=Object.assign(new Policy(),{forecast:12e9,damage:Array(5).fill(4e9),gearId:1,
    review:{epoch:1,endTick:500,levels:400,values:[pick],at:900000}});
  const s={view:'home',mode:'normal',phase:'result',resultLeft:8,epoch:1,endTick:500,
    gear:1,levels:400,canChallenge:true,fever:{charge:700},invites:[],items:{attack_up:5},
    nextSeal:9,nextHp:25e9,repeat:[{...pick,hp:6e8}],waiting:[[4,200],[5,52]],
    seals:[...Array(6).fill([1]),[15,4e9],[1,5.1e9]]};
  const decide=(diff={},hold=true)=>p.decide({...s,...diff},900000,false,hold);
  assert.equal(p.studyInvite(s,pick,true,false),52);
  assert.equal(decide(),undefined);
  assert.equal(decide({waiting:[[4,32]]}),undefined);
  assert.equal(decide({waiting:[[4,53]]}).value,7);
  assert.equal(decide({waiting:undefined}).value,7);
  assert.equal(decide({items:{attack_up:2}}).value,7);
  assert.equal(decide({},false).value,7);
  assert.equal(decide({nextHp:10e9}).advance,true);
  assert.equal(decide({invites:[4]}).action,'invite');
  assert.equal(p.decide(s,900000,true,true,true).prediction.refill,true);
});
