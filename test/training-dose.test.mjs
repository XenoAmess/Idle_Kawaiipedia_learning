import test from 'node:test';
import assert from 'node:assert/strict';
import {Dosing} from '../dosing.mjs';
import {trainingPlan,verifiedTraining,confirmTrainingDose,noteTraining} from '../training-dose.mjs';

function setup() {
  const members=['a','b','c'],ids=[...members,'d','e'];
  const common={epoch:7,formation:'f',progress:'p',equipped:'e'};
  const s={...common,items:{speed_up:13,crit_mult_up:66},mode:'normal',view:'home',phase:'result',
    endTick:20,levels:10,invites:[],collection:{revision:1,starRevision:2},resultLeft:9,
    fever:{charge:0},ranks:{d:2,e:2}};
  const picks=['d','e'].map((id,i)=>({id,name:id,rank:2,best:i?9:0,speed:i?0:1,mult:i?150:0,
    multUsed:0,speedUsed:0,check:{native:i?110:190,n:2048,hits:[947,946]}}));
  const proof={...common,revision:1,star:2,at:5000,plan:{members,lead:'a',hp:500,won:2,need:5,picks,
    speed:1,mult:150,base:1000,upgraded:1030,alternative:1009,gain:1030/1009-1}};
  const units=Object.fromEntries(ids.map(id=>[id,{id,constellation:2,
    permanentItemUses:{speed_up:0,crit_mult_up:0}}]));
  const byUnit=Object.fromEntries(members.map(id=>[id,{best:10,equipped:12}]));
  byUnit.e={best:9,equipped:9};
  const state={units,satellite:{byUnit,raid:{best:2}}};
  const angel=n=>({unitId:'angel-'+n,total:n===13?500:100,rematch:n>10,members:5});
  const stats=u=>({speed:50+u.permanentItemUses.speed_up,critMult:3+u.permanentItemUses.crit_mult_up/100});
  const price=(_,u,base)=>u.id==='a'?2200:base.speed>50?190:base.critMult>=4.5?110:50;
  const validate=p=>confirmTrainingDose(p,s,state,5200,verifiedTraining,angel,price,stats);
  return {s,state,proof,validate};
}

test('training only spends stock on a still-verified projected five-person party',()=>{
  const {s,state,proof,validate}=setup(),spent={};
  const get=item=>trainingPlan(proof,s,item,5200,spent);
  const speed=get('speed_up'),mult=get('crit_mult_up');
  assert.equal(speed.amount,1);
  assert.equal(mult.amount,50);
  assert.equal(get('attack_up'),undefined);
  const plan={...mult,proof,stock:66};
  assert.equal(validate(plan),true);
  assert.equal(validate({...speed,proof,stock:13}),true);
  for (const change of [{id:'d'},{amount:51},{training:false},{used:1},{item:'attack_up'}])
    assert.equal(validate({...plan,...change}),false);
  state.units.d.permanentItemUses.speed_up++;
  assert.equal(validate(plan),false);
  state.units.d.permanentItemUses.speed_up--;
  state.satellite.byUnit.e.equipped=8;
  assert.equal(validate(plan),false);
  noteTraining(spent,mult);
  assert.equal(trainingPlan(proof,s,'crit_mult_up',5200,spent.raidSpend),undefined);
});

test('reject incomplete or risky promotion proofs, stale builds, FEVER and takeover',()=>{
  const {s,proof}=setup();
  for (const diff of [{progress:'q'},{equipped:'new'},{formation:'moved'},{epoch:8},{focused:true},
      {paused:true},{phase:'battle'},{resultLeft:2},{invites:[1]},{collection:{revision:2}},
      {waiting:[[3,30]]},{fever:{charge:1750}},{ranks:{d:2,e:3}}])
    assert.equal(verifiedTraining(proof,{...s,...diff},5100),false);
  assert.equal(verifiedTraining(proof,s,125001),false);
  const p=proof.plan;
  for (const change of [{won:1},{need:4},{members:['a','a','c']},{speed:2},{mult:151},
      {base:960,alternative:1000,upgraded:1012,gain:.012}])
    assert.equal(verifiedTraining({...proof,plan:{...p,...change}},s,5100),false);
  p.picks[0].prep={};
  assert.equal(verifiedTraining(proof,s,5100),false);
  delete p.picks[0].prep;
  p.picks[0].check.hits[0]=921;
  assert.equal(verifiedTraining(proof,s,5100),false);
});

test('a lost training reply must consume its durable budget once',async()=>{
  const {s,proof,validate}=setup();
  const d=new Dosing();
  d.rounds=[{},{},{}];
  d.pick=()=> 'crit_mult_up';
  let disk,receipt;
  d.persist=x=>disk=structuredClone(x);
  await assert.rejects(d.attempt({canDose:true,dose:async p=>{
    assert.equal(validate(p),true);
    assert.equal(disk.pending.training,true);
    receipt={...disk.pending,result:{verified:true,field:'critMult',before:{used:0,stock:66,stat:3},
      after:{used:50,stock:16,stat:3.5}}};
    throw Error('lost reply');
  }},s,5100,()=>false,[],proof),/lost reply/);
  const resumed=new Dosing(disk),lookup={doseReceipt:async()=>receipt};
  const answer=await resumed.reconcile(lookup,s,12000);
  assert.equal(answer.training,true);
  assert.equal(await resumed.reconcile(lookup,s,15000),undefined);
  assert.deepEqual(disk.raidSpend,{crit_mult_up:{id:'e',amount:50}});
});

test('send one training dose through the normal ledger and preserve the remaining allowance',async()=>{
  const {s,proof,validate}=setup();
  const d=new Dosing();
  d.rounds=[{},{},{}];
  d.pick=()=> 'crit_mult_up';
  const result=await d.attempt({canDose:true,dose:async p=>{
    assert.equal(validate(p),true);
    return {verified:true,field:'critMult',before:{used:0,stock:66,stat:3},
      after:{used:50,stock:16,stat:3.5},progress:'p1'};
  }},s,5100,()=>false,[],proof);
  assert.equal(result.verified,true);
  assert.equal(result.training,true);
  assert.equal(d.saved.pending,undefined);
  assert.equal(d.saved.raidSpend.crit_mult_up.amount,50);
  assert.equal(trainingPlan(proof,s,'crit_mult_up',5200,d.saved.raidSpend),undefined);
  proof.plan.picks[1].multUsed=50;
  proof.plan.picks[1].mult=proof.plan.mult=100;
  assert.equal(trainingPlan(proof,s,'crit_mult_up',5200,d.saved.raidSpend).amount,50);
  d.saved.raidSpend.crit_mult_up.id='other';
  assert.equal(trainingPlan(proof,s,'crit_mult_up',5200,d.saved.raidSpend),undefined);
});

test('a missed five-second signature only takes a complete, phase-safe correction once',()=>{
  const {s,state,proof,validate}=setup();
  const [d,e]=proof.plan.picks;
  Object.assign(proof.plan,{speed:16,mult:0});
  Object.assign(d,{best:9,cycle:5,speed:16,speedUsed:1});
  d.check.hits=[1024,1024];
  Object.assign(e,{mult:0,multUsed:150});
  state.units.d.equipmentCombat={weaponSignature:{kind:'glass',seconds:5}};
  state.units.d.permanentItemUses.speed_up=1;
  state.units.e.permanentItemUses.crit_mult_up=150;
  state.satellite.byUnit.d={best:9,equipped:9,attempts:1,bestDamage:65};
  const spent={speed_up:{id:'d',amount:1},crit_mult_up:{id:'e',amount:150}};
  const get=(prior=spent)=>trainingPlan(proof,s,'speed_up',5200,prior);
  assert.equal(get(),undefined);
  s.items.speed_up=26;
  assert.equal(get({}),undefined);
  assert.equal(get({speed_up:{id:'x',amount:1}}),undefined);
  const plan={...get(),proof,stock:26};
  assert.equal(plan.amount,16);
  assert.equal(validate(plan),true);
  assert.equal(validate({...plan,amount:15}),false);
  d.check.hits[1]--;
  assert.equal(get(),undefined);
  d.check.hits[1]++;
  state.units.d.equipmentCombat.weaponSignature.seconds=4;
  assert.equal(validate(plan),false);
  state.units.d.equipmentCombat.weaponSignature.seconds=5;
  state.satellite.byUnit.d.attempts=0;
  assert.equal(validate(plan),false);
  noteTraining({raidSpend:spent},plan);
  assert.equal(spent.speed_up.amount,17);
  assert.equal(get(),undefined);
});
