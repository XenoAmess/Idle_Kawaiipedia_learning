import test from 'node:test';
import assert from 'node:assert/strict';
import {auditTen,tenControl} from '../raid-audit.mjs';
import {rankTen,screenAlly,searchTen} from '../raid-search.mjs';

function fixture() {
  const ids=[...'abcdefghij'];
  const units=Object.fromEntries(ids.map((id,position)=>[id,{id,name:id,position,
    constellation:1,favoriteSeconds:0,baseAttack:100,baseCritMult:3,baseCritRate:20,baseSpeed:50,
    permanentItemUses:{attack_up:0,speed_up:0,crit_rate_up:0,crit_mult_up:0}}]));
  const byUnit=Object.fromEntries(ids.slice(0,7).map(id=>[id,{best:10,equipped:14}]));
  const stats=Object.fromEntries(ids.map(id=>[id,{attack:100,speed:50,critRate:20,critMult:3}]));
  const world={units,satellite:{raid:{best:4},byUnit}};
  const snapshot={world,stats,rows:[],rateCapped:'a',reference:{damage:300000,dps:{a:10000}}};
  const angels=Array.from({length:15},(_,i)=>({order:i+1,total:(i+1)*10,members:10,damage:(i+1)/20,rematch:i>=10}));
  const hit=(w,u)=>u.id==='a'?5000:u.id==='j'?120:w.satellite.byUnit[u.id]?.best===9?110:95;
  const engine={
    satelliteDefinition:()=>({angels,base:10,duration:20}),
    raidMemberIds:s=>Object.keys(s.byUnit).filter(k=>s.byUnit[k].best===10),
    isAngelUnit:()=>false,raidStageLimit:()=>5,seededRandom:x=>x,soloReach:hit,
    soloFight:(w,u,s,seed,opt)=>opt.step===.05?hit(w,u):0,
    commitSatelliteResult(w,id,damage) {
      const best=damage>=100?10:9;
      return w.satellite.byUnit[id]={best,equipped:best===10?14:9,qualified:best===10};
    },
    commitRaidResult(w) {
      w.satellite.byUnit.a.equipped=15;
      return w.satellite.raid={best:5};
    },
    estimateDpsByUnit:(w,h,opts,{getBaseStats})=>{
      const s=getBaseStats(w.units.a);
      return new Map([['a',10000+(w.satellite.raid.best-4)*300+(s.speed-50)+50*(s.critMult-3)+(s.attack-100)/100]]);
    }
  };
  const offers=[{name:'h',rate:200},{name:'i',mult:50},{name:'j',speed:13}];
  return {engine,snapshot,offers};
}

test('price the extra three only, with native direct vs prerequisite paths and untouched controls',async()=>{
  const {engine,snapshot,offers}=fixture(),original=structuredClone(snapshot);
  const control=await tenControl(engine,snapshot);
  const result=await auditTen(engine,control,offers);
  assert.equal(result.projectedSeven,false);
  assert.equal(result.passes,true);
  assert.deepEqual(result.allies.map(a=>a.steps.map(t=>t.tier)),[[9,10],[9,10],[10]]);
  assert.deepEqual(result.allies[0].steps[0].hits,[1024,1024,1024,1024]);
  assert.equal(result.alternative,301140);
  assert.equal(result.upgraded,309000);
  assert.equal(result.packs,4);
  assert.deepEqual(control.snapshot,original);
  assert.deepEqual(snapshot,original);
});

test('a single weak held-out block or an expensive alternative prevents approval',async()=>{
  const {engine,snapshot,offers}=fixture(),control=await tenControl(engine,snapshot);
  const original=engine.soloFight;
  engine.soloFight=(w,u,s,seed,opt)=>u.id==='j' && /^preparation:58/.test(seed)?0:original(w,u,s,seed,opt);
  const weak=await auditTen(engine,control,offers);
  assert.equal(weak.passes,false);
  assert.deepEqual(weak.allies[2].steps[0].hits,[1024,1024,24,1024]);
  engine.soloFight=original;
  offers[1].mult=600;
  const expensive=await auditTen(engine,control,offers);
  assert.equal(expensive.passes,false);
  assert.ok(expensive.expected<0);
  engine.soloReach=()=>80;
  assert.equal((await auditTen(engine,control,offers)).reason,'prerequisite unavailable');
});

test('reject impossible budgets, duplicate or existing members, stale controls and unknown caps',async()=>{
  const {engine,snapshot,offers}=fixture(),control=await tenControl(engine,snapshot);
  for(const invalid of [{name:'h'},{name:'a'},{name:'j',rate:4001},{name:'j',mult:-1},{name:'j',speed:.1}])
    await assert.rejects(auditTen(engine,control,[...offers.slice(0,2),invalid]));
  await assert.rejects(auditTen(engine,control,offers.slice(1)));
  await assert.rejects(tenControl(engine,{...snapshot,rateCapped:null}));
  await assert.rejects(tenControl(engine,{...snapshot,rateCapped:'c'}));
  snapshot.reference.dps.a--;
  await assert.rejects(tenControl(engine,snapshot));
});

test('price level-scaled attack for both sides and reject stale base values',async()=>{
  const {engine,snapshot,offers}=fixture();
  snapshot.world.units.h.constellation=500;
  snapshot.stats.h.attack=5100;
  const original=engine.soloReach;
  engine.soloReach=(w,u,s)=>u.id==='h' && s.attack>=5100*252 ? 120 : original(w,u,s);
  engine.soloFight=(w,u,s)=>engine.soloReach(w,u,s);
  const control=await tenControl(engine,snapshot);
  offers[0].attack=251;
  const projected=await auditTen(engine,control,offers);
  assert.equal(projected.cost.attack,251);
  assert.equal(projected.packs,6);
  assert.equal(projected.alternative,301140+251*30);
  assert.equal(projected.passes,false);
  assert.deepEqual(projected.allies[0].steps.map(t=>t.tier),[10]);
  assert.equal(control.snapshot.stats.h.attack,5100);
  offers[0].attack=-1;
  await assert.rejects(auditTen(engine,control,offers),/Invalid training/);
  offers[0].attack=1;
  control.snapshot.stats.h.attack++;
  await assert.rejects(auditTen(engine,control,offers),/Unmatched permanent stat attack/);
});

test('evaluate only missing members as real qualifications arrive, stop at ten',async()=>{
  const {engine,snapshot}=fixture();
  for (let n=3;n>=1;n--) {
    const control=await tenControl(engine,snapshot);
    assert.equal(control.missing,n);
    const result=await searchTen(engine,control);
    assert.equal(result.candidates,n);
    assert.equal(result.passed,1);
    assert.equal(result.best.packs,0);
    assert.equal(result.best.offers.length,n);
    assert.deepEqual(result.best.allies.at(-1).steps.map(t=>t.tier),[10]);
    assert.ok(result.best.offers.every(o=>!snapshot.world.satellite.byUnit[o.name]));
    engine.commitSatelliteResult(snapshot.world,result.best.offers[0].name,120);
  }
  await assert.rejects(tenControl(engine,snapshot),/seven to nine/);
});

test('a quick frame pass cannot nominate a route rejected by the separate final blocks',async()=>{
  const {engine,snapshot}=fixture();
  const original=engine.soloFight;
  engine.soloFight=(w,u,s,seed,opt)=>u.id==='i' && seed.startsWith('preparation:58')?0:original(w,u,s,seed,opt);
  const result=await searchTen(engine,await tenControl(engine,snapshot));
  assert.equal(result.tested,1);
  assert.equal(result.passed,0);
  assert.equal(result.best,undefined);
});

test('search tests the direct path, rejects manual equipment changes and never counts one owner twice',async()=>{
  const {engine,snapshot}=fixture(),control=await tenControl(engine,snapshot);
  const w=control.snapshot.world,h=w.units.h;
  engine.soloReach=engine.soloFight=(world,u,s)=>u.id==='h' && s.attack>=5100?120:5;
  const options=screenAlly(engine,control,h);
  assert.deepEqual(options,[{name:'h',attack:50,rate:0,mult:0,loss:0}]);
  assert.deepEqual(rankTen(control,[options,options,options],.03),[]);
  w.satellite.byUnit.h={best:8,equipped:7};
  assert.deepEqual(screenAlly(engine,control,h),[]);
});
