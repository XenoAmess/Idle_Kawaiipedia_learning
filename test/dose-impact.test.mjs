import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withoutDose, doseImpact } from '../dose-impact.mjs';

function data() {
  const unit={id:'a',name:'A',baseAttack:10,baseSpeed:200,baseCritRate:0,baseCritMult:3,constellation:500,
    favoriteSeconds:0,position:0,permanentItemUses:{attack_up:1,speed_up:2,crit_rate_up:1,crit_mult_up:2}};
  const other={id:'b',name:'B',position:1,favoriteSeconds:1};
  return {world:{units:{a:unit,b:other}},rows:[],stats:{a:{attack:5610,speed:202,critRate:0.02,critMult:3.02}},
    reference:{damage:300,dps:{a:6,b:4}}};
}

test('reconstruct the contribution of a verified dose only on an isolated snapshot',()=>{
  const s=data(),original=structuredClone(s);
  for (const [item,field,stat] of [['attack_up','attack',510],['speed_up','speed',201],
    ['crit_rate_up','critRate',0],['crit_mult_up','critMult',3.01]]) {
    const {before}=withoutDose(s,'A',item,1);
    assert.equal(before.stats.a[field],stat);
    assert.equal(before.world.units.a.permanentItemUses[item],s.world.units.a.permanentItemUses[item]-1);
    assert.equal(before.reference,undefined);
    assert.deepEqual(s,original);
  }
  for (const n of [NaN,0,-1,1.5,3]) assert.throws(()=>withoutDose(s,'A','speed_up',n));
  assert.throws(()=>withoutDose(s,'A','unknown',1));
  s.stats.a.speed++;
  assert.throws(()=>withoutDose(s,'A','speed_up',1),/base stat/);
  s.world.units.b.name='A';
  assert.throws(()=>withoutDose(s,'A','attack_up',1),/matching unit/);
});

test('report recipient and teammate DPS separately and reject wrong per-unit reference',async()=>{
  const s=data();
  const engine={estimateDpsByUnit:async(world,seconds,params,ops)=>{
    const current=ops.getBaseStats(world.units.a).speed===202;
    return new Map([['a',current?6:7],['b',current?4:1]]);
  }};
  const r=await doseImpact(engine,s,'A','speed_up',1);
  assert.deepEqual(r.horizons.map(h=>h.damage),[[80,100],[240,300],[480,600]]);
  assert.deepEqual(r.horizons[0].dps,{personal:-1,otherUnits:3,largestChanges:[{id:'b',name:'B',delta:3}]});
  s.reference.dps.a=10;
  await assert.rejects(doseImpact(engine,s,'A','speed_up',1),/control/);
});
