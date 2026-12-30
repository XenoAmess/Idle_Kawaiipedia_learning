import test from 'node:test';
import assert from 'node:assert/strict';
import {reserveForTwenty} from '../raid-reserve.mjs';
import {secondaryDelay} from '../dosing.mjs';
import {permanentStats} from '../growth.mjs';

function fixture() {
  const members=Array.from({length:16},(_,i)=>'m'+i);
  const byUnit=Object.fromEntries(members.map(id=>[id,{best:10,equipped:17}]));
  const unit=id=>({id,name:id,baseAttack:100,baseSpeed:220,baseCritRate:10,baseCritMult:3,
    constellation:72,permanentItemUses:{attack_up:0,speed_up:0,crit_rate_up:0,crit_mult_up:0}});
  const units=Object.fromEntries(['m0','angel','a'].map(id=>[id,unit(id)]));
  const snapshot={world:{satellite:{byUnit,raid:{best:7}},units},rateCapped:'m0',
    stats:Object.fromEntries(Object.values(units).map(u=>[u.id,permanentStats(u)])),
    reference:{damage:300,dps:{m0:10}}};
  const angels={8:{total:100},9:{total:500},16:{damage:.85},
    17:{total:1000,members:20,order:18,rematch:true,damage:.9}};
  const engine={satelliteDefinition:()=>({base:10,angels,duration:20}),isAngelUnit:id=>id==='angel',
    raidMemberIds:()=>members,seededRandom:s=>s,
    soloReach:(w,u)=>u.id==='m0'?5000:u.id==='angel'?assert.fail('angel') :
      (w.satellite.byUnit.a?.best===9 && u.permanentItemUses.crit_rate_up>=2448?600:150),
    soloFight:(w,u,stats,seed,{goal})=>goal,
    commitSatelliteResult:(w,id)=>w.satellite.byUnit[id]={best:9,equipped:9}};
  return {engine,snapshot,angels,members};
}

test('reserve only a rate-only candidate with both simulated stages validated on the original party',()=>{
  const {engine,snapshot}=fixture(),initial=structuredClone(snapshot);
  let fights=0;
  engine.soloFight=(w,u,stats,seed,{goal})=>{fights++;return goal};
  assert.deepEqual(reserveForTwenty(engine,snapshot),{lead:'m0',id:'a',name:'a',rank:72,rate:2448,prep:true});
  assert.equal(fights,8192);
  assert.deepEqual(snapshot,initial);
});

test('no speculative reserve across marginal preparation, rejected final block, changed tier or free solution',()=>{
  for (const fault of ['prep','final','tier','members','angel','uncapped','stats','free','formation','table']) {
    const {engine,snapshot,members,angels}=fixture();
    if (fault==='prep') engine.soloFight=(_w,_u,_s,seed,{goal})=>goal===100 && seed==='preparation:24000'?0:goal;
    if (fault==='final') engine.soloFight=(_w,_u,_s,seed,{goal})=>goal===500 && +seed.split(':')[1]>27900?0:goal;
    if (fault==='tier') snapshot.world.satellite.raid.best=6;
    if (fault==='members') members.pop();
    if (fault==='angel') engine.isAngelUnit=()=>true;
    if (fault==='uncapped') delete snapshot.rateCapped;
    if (fault==='stats') snapshot.stats.a.speed++;
    if (fault==='free') engine.soloReach=()=>5000;
    if (fault==='formation') snapshot.reference.dps.m0=9;
    if (fault==='table') angels[17].members=19;
    assert.equal(reserveForTwenty(engine,snapshot),undefined,fault);
  }
});

test('defer only a negligible secondary batch dipping into a live measured reserve',()=>{
  const s={epoch:80,raidBest:7,rateCapped:'m0',formation:'f',progress:'p',equipped:'e',ranks:{a:72},
    items:{crit_rate_up:220}};
  const reserve={at:1000,epoch:80,lead:'m0',id:'a',rank:72,rate:2448,formation:'f',progress:'p',equipped:'e'};
  const plan={amount:96,share:2.5e-14,expectedGain:94e12};
  const run=(change={},quote=reserve,dose=plan,now=5000)=>secondaryDelay({...s,...change},dose,1.5e29,
    null,now,{},null,quote);
  assert.equal(run(),'preserving rate for twenty-member candidate');
  assert.ok(run({items:{crit_rate_up:2543}}));
  for (const patch of [{epoch:81},{focused:true},{paused:true},{raidBest:8},{formation:'g'},{progress:'q'},
      {equipped:'w'},{ranks:{a:73}},{rateCapped:'x'},{items:{crit_rate_up:2544}}])
    assert.equal(run(patch),undefined);
  for (const now of [999,301000]) assert.equal(run({},reserve,plan,now),undefined);
  for (const rate of [0,2501,NaN,3.5]) assert.equal(run({},{...reserve,rate}),undefined);
  assert.equal(run({},reserve,{...plan,expectedGain:2e19}),undefined);
  assert.equal(run({},null),undefined);
});

test('a missing or stale reserve cannot turn measured noise into a 192-bottle spend',()=>{
  const s={epoch:80,raidBest:7,rateCapped:'carry',formation:'f',progress:'p',equipped:'e',
    ranks:{candidate:76},items:{crit_rate_up:953}};
  const r={at:1000,epoch:80,lead:'carry',id:'candidate',rank:75,rate:2400,
    formation:'f',progress:'p',equipped:'e'};
  const plan={amount:192,share:2.329e-14,observedShare:2.717e-14,gain:2.055e14,expectedGain:2.081e14};
  const run=(state={},dose={},quote=r,at=40000)=>secondaryDelay({...s,...state},{...plan,...dose},
    1.836e29,undefined,at,{},undefined,quote);
  const reason='recheck negligible secondary rate';
  assert.equal(run(),reason);
  assert.equal(run({},{},null),reason);
  const current={...r,rank:76,rate:2352};
  assert.equal(run({},{},current),'preserving rate for twenty-member candidate');
  assert.equal(run({},{},current,301000),reason);
  for (const state of [{formation:'new'},{progress:'new'},{equipped:'new'}])
    assert.equal(run(state,{},current),reason);
  for (const state of [{raidBest:8},{focused:true},{paused:true},{items:{crit_rate_up:2692}}])
    assert.equal(run(state),undefined);
  assert.equal(run({items:{crit_rate_up:2544}},{},current),undefined);
  for (const dose of [{observedShare:.01},{share:.01},{gain:2e19},{expectedGain:2e19}])
    assert.equal(run({},dose),undefined);
});
