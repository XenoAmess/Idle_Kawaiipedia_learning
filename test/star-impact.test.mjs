import assert from 'node:assert/strict';
import test from 'node:test';
import {extraStar,starImpact} from '../star-impact.mjs';

const stars={byUnit:{a:{count:1},b:{count:1}},selectedUnitId:'a',revision:3};
const snapshot={
  reference:{damage:3000,dps:{a:99,b:1}},
  world:{units:{a:{id:'a'},b:{id:'b'}},stars},
  encounter:{active:'a',revision:3,damageLevels:[65,100,135],
    listed:['a','b'].map(id=>({id,name:id,count:1,global:.01,drops:[[.1,.2],[.2,.4],[.3,.6]]})),
    cases:[{id:'a',odds:[.6,.4]},{id:'b',odds:[.4,.6]}]}
};
test('one extra copy changes only that holder and the offline cache revision',()=>{
  const old=structuredClone(snapshot),copy=extraStar(snapshot,'a');
  assert.deepEqual(copy.world.stars,{...stars,revision:4,byUnit:{a:{count:2},b:{count:1}}});
  assert.equal(copy.reference,undefined);
  assert.equal(copy.encounter,undefined);
  assert.deepEqual(snapshot,old);
  assert.throws(()=>extraStar(snapshot,'c'));
});

test('a low-damage support can lead all star comparisons without double counting global attack',async()=>{
  const measure=s=>s===snapshot?s.reference:{damage:s.world.stars.byUnit.a.count===2?3030:3300};
  const result=await starImpact(snapshot,measure);
  assert.equal(result.baseline[0].id,'a');
  assert.deepEqual(result.comparisons.map(r=>r.seconds),[30,10,60]);
  for (const group of result.comparisons) {
    assert.deepEqual(group.winners,['b','b','b']);
    const [best]=group.ranking;
    assert.ok(Math.abs(best.extraCopyGain-.1)<1e-9);
    assert.ok(Math.abs(best.score-(.4*.01*.2+.6*.1*.4))<1e-9);
  }
  for (const change of [{revision:4},{active:'b'},{listed:[{id:'a',count:2}]},
      {cases:[snapshot.encounter.cases[0],snapshot.encounter.cases[0]]}]) {
    await assert.rejects(starImpact({...snapshot,encounter:{...snapshot.encounter,...change}},measure),/Stale/);
  }
  await assert.rejects(starImpact(snapshot,()=>({damage:3000,dps:{a:98,b:2}})),/Stale/);
});
