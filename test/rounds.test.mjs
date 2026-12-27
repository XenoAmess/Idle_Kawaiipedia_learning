import { test } from 'node:test';
import assert from 'node:assert/strict';
import { median, RoundTracker } from '../rounds.mjs';

test('median uses both middle values from six real samples', () => {
  const damage = [15234779,83475445,69203618,43233306,61796553,42435878];
  assert.equal(median(damage),52514929.5);
  assert.equal(median([]),null);
  assert.equal(median([10,1,3]),3);
});
const battle = { mode:'normal',phase:'battle',endTick:100,epoch:0,battleLeft:8,
  equipped:'a',formation:'b',fever:{round:0} };
const result = { ...battle,phase:'result',battleLeft:0,lastDamage:123 };

test('each observed round counts once including two identical results', () => {
  const tracker = new RoundTracker();
  for (const endTick of [100,200]) {
    tracker.observe({...battle,endTick});
    assert.equal(tracker.observe({...result,endTick}).event,'round');
    assert.equal(tracker.observe({...result,endTick}),undefined);
  }
});
test('mixed, late, and interrupted rounds are excluded', () => {
  for (const [interruption,reason] of [[{equipped:'c'},'build'],[{formation:'a'},'build'],
    [{progress:'satellite'},'build'],[{epoch:2},'focus'],[{paused:true},'interrupted'],[{mode:'challenge'},'interrupted'],
    [{skillActive:true},'interrupted'],[{focused:true},'interrupted']]) {
    const tracker = new RoundTracker();
    tracker.observe(battle);
    tracker.observe({...battle,...interruption});
    assert.equal(tracker.observe(result).reason,reason);
  }
  const tracker = new RoundTracker();
  tracker.observe({...battle,battleLeft:3});
  assert.equal(tracker.observe(result).reason,'late');
  assert.equal(new RoundTracker().observe(result).reason,'missing-start');
});
test('FEVER uses the round marker even when the next charge starts', () => {
  const tracker = new RoundTracker();
  tracker.observe(battle);
  assert.equal(tracker.observe({...result,fever:{round:6,running:false}}).event,'fever-round');
});

test('use opening level before a settlement upgrade without logging per-unit snapshots',()=>{
  const tracker=new RoundTracker();
  tracker.observe({...battle,ranks:{a:4},favoriteTimes:{a:120}});
  const sample=tracker.observe({...result,ranks:{a:5},favoriteTimes:{a:180}});
  assert.deepEqual(sample.opening,{ranks:{a:4},favoriteTimes:{a:120}});
  assert.ok(!JSON.stringify(sample).includes('opening'));
});
