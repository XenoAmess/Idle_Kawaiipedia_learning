import assert from 'node:assert/strict';
import { test } from 'node:test';
import { achievementPair,coverage } from '../achievement-impact.mjs';

test('use a fresh achievement record and order control and reward independently of unlock state',()=>{
  const catalog=[{id:'A',reward:{attack:0.1}}];
  for (const earned of [true,false]) {
    const record={earned:{B:true,...(earned?{A:{time:1}}:{})}};
    const s={world:{achievements:record,units:{a:{level:2}}},reference:{damage:10}};
    const copy=structuredClone(s);
    const result=achievementPair(s,catalog,'A');
    const [a,b]=result.plans;
    assert.equal(result.earned,earned);
    assert.notEqual(a.world.achievements,b.world.achievements);
    assert.deepEqual(a.world.achievements.earned,{B:true});
    assert.ok(b.world.achievements.earned.A && b.world.achievements.earned.B);
    assert.deepEqual(a.world.units,b.world.units);
    assert.equal((earned?a:b).reference,undefined);
    assert.deepEqual(s,copy);
    assert.throws(()=>achievementPair(s,catalog,'C'),/definition/);
  }
});

test('count paired clears at the exact threshold and keep gains distinct from losses',()=>{
  const result=coverage([1,2,3,5,4,6],[4,2,4,3,4,7],4);
  assert.deepEqual(result.wins,[3,4]);
  assert.equal(result.added,2);
  assert.equal(result.lost,1);
  assert.equal(result.full.samples,6);
  assert.throws(()=>coverage([],[],0),/HP/);
  assert.throws(()=>coverage([1,2,3,4],[4,3,5],4),/matched/);
});
