import {test} from 'node:test';
import assert from 'node:assert/strict';
import {auditFarm,breakEven,delivery} from '../seal-economy.mjs';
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
