import { test } from 'node:test';
import assert from 'node:assert/strict';
import { median, RoundTracker, pollDelay } from '../rounds.mjs';

test('median uses both middle values from six real samples', () => {
  const damage = [15234779,83475445,69203618,43233306,61796553,42435878];
  assert.equal(median(damage),52514929.5);
  assert.equal(median([]),null);
  assert.equal(median([10,1,3]),3);
});
const battle = { mode:'normal',phase:'battle',endTick:100,epoch:0,battleLeft:8,
  equipped:'a',formation:'b',fever:{round:0} };
const result = { ...battle,phase:'result',battleLeft:0,lastDamage:123 };

test('poll just past each phase boundary, accounting for work without busy waiting',()=>{
  const s={...result,view:'home',resultLeft:1.62};
  assert.equal(pollDelay(s,350),1520);
  assert.equal(pollDelay({...s,phase:'battle',battleLeft:0.03},10),270);
  assert.equal(pollDelay({...s,resultLeft:9.2},1400),1000);
  assert.equal(pollDelay(s,6213),250);
  assert.equal(pollDelay(s,6213,true),500);
  for (const diff of [{paused:true},{focused:true},{view:'gear'},{mode:'solo'},
    {skillActive:true},{resultLeft:-1},{resultLeft:NaN}])
    assert.equal(pollDelay({...s,...diff},350),2400);
});

test('wake for a scheduled favorite tick without charging work twice or deferring a faster opening',()=>{
  const s={...result,view:'home',resultLeft:7.4};
  const delay=(left,patch={},job=false)=>pollDelay({...s,...patch},80,job,undefined,false,left);
  assert.equal(delay(913),913);
  assert.equal(delay(-20),0);
  assert.equal(delay(913,{resultLeft:.1}),270);
  assert.equal(delay(913,{phase:'battle',battleLeft:8}),913);
  assert.equal(delay(100,{},true),500);
  assert.equal(delay(NaN),2320);
  for(const patch of [{paused:true},{focused:true},{skillActive:true},{view:'gear'}])
    assert.equal(delay(913,patch),2400);
  for(const patch of [{mode:'challenge'},{fever:{running:true}},{fever:{ready:true}}])
    assert.equal(delay(913,patch),2320);
  assert.equal(pollDelay(s,80,false,'attack_up',false,913),0);
});

test('record the first remaining battle time, preserving the unrounded late cutoff',()=>{
  for (const [left,expected] of [[6.4999,'excluded-round'],[6.5,'round'],[undefined,'excluded-round']]) {
    const tracker=new RoundTracker();
    tracker.observe({...battle,battleLeft:left});
    tracker.observe({...battle,battleLeft:3});
    const r=tracker.observe(result);
    assert.equal(r.event,expected);
    assert.equal(r.firstLeft,left===undefined?undefined:6.5);
  }
});

test('resume on a logged result without a second exclusion or a fabricated opening',()=>{
  const attach={event:'attached',pid:41};
  const sample={event:'round',endTick:100,time:new Date(1000).toISOString()};
  const events=[attach,sample,{event:'stopped'},attach];
  const tracker=new RoundTracker(events,41,10200);
  assert.equal(tracker.observe(result),undefined);
  assert.equal(tracker.observe({...result,endTick:200}).reason,'missing-start');
  tracker.observe({...battle,endTick:300});
  assert.equal(tracker.observe({...result,endTick:300}).event,'round');
  for (const args of [[events,50,10500],[events,41,15000],[events,41,500],
    [[sample,attach],41,8100],[[...events,{event:'game-closed'}],41,8100],
    [[attach,sample,{...attach,pid:50}],41,8100]]) {
    assert.equal(new RoundTracker(...args).observe(result).reason,'missing-start');
  }
});

test('a suspended result survives an extended disconnect only with matching clock, process and damage',()=>{
  const events=[{event:'attached',pid:22},
    {event:'round',time:new Date(1000).toISOString(),endTick:100,damage:123},
    {event:'paused',reason:'unowned',view:'seals'}];
  const initial={...result,view:'seals'};
  const tracker=new RoundTracker(events,22,525000,initial);
  assert.equal(tracker.observe(result),undefined);
  for (const delta of [{mode:'challenge'},{phase:'battle'},{lastDamage:900},{endTick:101}])
    assert.equal(new RoundTracker(events,22,525000,{...initial,...delta}).lastEnd,undefined);
  assert.equal(new RoundTracker(events,23,525000,initial).lastEnd,undefined);
});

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

test('shorten just the next read when a skipped speed slot leaves time for a different dose',()=>{
  const s={...result,view:'home',resultLeft:9.75};
  for (const item of ['attack_up','crit_mult_up','crit_rate_up'])
    assert.equal(pollDelay(s,100,false,item),0);
  assert.equal(pollDelay(s,100,false,'speed_up'),2300);
  assert.equal(pollDelay(s,100,false,'speed_up',true),0);
  assert.equal(pollDelay(s,100,false,undefined,true),2300);
  assert.equal(pollDelay({...s,focused:true},100,false,'speed_up',true),2400);
  assert.equal(pollDelay(s,100,false),2300);
  assert.equal(pollDelay(s,100,true,'attack_up'),500);
  for (const change of [{paused:true},{focused:true},{view:'gear'},{mode:'solo'},{skillActive:true}])
    assert.equal(pollDelay({...s,...change},100,false,'attack_up'),2400);
  assert.equal(pollDelay({...s,resultLeft:6.3},100,false,'attack_up'),2300);
  assert.equal(pollDelay({...s,phase:'battle',battleLeft:8},100,false,'attack_up'),2300);
});

test('a challenge result polls near the next normal opening without enabling an early dose retry',()=>{
  const state={...result,mode:'challenge',view:'home',resultLeft:.85};
  const delay=patch=>pollDelay({...state,...patch},100,false,'attack_up');
  assert.equal(delay({}),1000);
  assert.equal(delay({resultLeft:8}),2300);
  assert.equal(delay({resultLeft:0}),250);
  for(const patch of [{mode:'solo'},{phase:'battle'},{focused:true},{paused:true},{view:'seals'},
    {resultLeft:NaN},{resultLeft:-1},{skillActive:true}]) assert.equal(delay(patch),2400);
});
