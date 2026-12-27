import test from 'node:test';
import assert from 'node:assert/strict';
import { initialSurge,nextBattle,projectCombat } from '../carry.mjs';

test('a measured surge can already be ready, and later draws stay aligned',()=>{
  const engine={nextAbilitySurgeAt:(t,r)=>t+6000+r()*8000};
  const d={clock:10000,surgeReadyAt:9000};
  let draws=0;
  const random=()=>{draws++;return 0.5;};
  assert.equal(initialSurge(engine,d,random,true,true),9000);
  assert.equal(draws,1);
  assert.equal(initialSurge(engine,d,random,true,false),20000);
  assert.equal(draws,2);
  for (const invalid of [undefined,null,NaN,24001])
    assert.throws(()=>initialSurge(engine,{...d,surgeReadyAt:invalid},random,true,true),/timer/);
  assert.throws(()=>initialSurge(engine,d,random,false,true),/timer/);
});

const data={endTick:36001,last:150,time:1500};
const source={time:new Date(1200).toISOString(),event:'round',endTick:36001,damage:150};
const result={...source,time:new Date(21500).toISOString(),endTick:36101,damage:170};

test('only pair adjacent ordinary battles with the same control and build',()=>{
  assert.deepEqual(nextBattle(data,[source,result]),{seconds:10,actual:170});
  for (const event of ['paused','control-change','progress-change','gear-change','recruit',
    'solo','fever-round','excluded-round','disconnected','elixir'])
    assert.equal(nextBattle(data,[source,{event},result]),undefined);
  assert.equal(nextBattle(data,[source,{...result,endTick:36201}]),undefined);
  assert.equal(nextBattle({...data,time:50000},[source,result]),undefined);
});

test('a matching challenge outcome uses the 30-second horizon',()=>{
  const start={event:'start',success:true,target:7};
  const outcome={event:'outcome',action:'start',stage:7,result:'observed',damage:650};
  assert.deepEqual(nextBattle(data,[source,start,outcome]),{seconds:30,actual:650,stage:7});
  const dialog={event:'paused',reason:'dialog',time:new Date(32000).toISOString()};
  const defeat={...outcome,time:new Date(32001).toISOString(),won:false};
  assert.equal(nextBattle(data,[source,start,dialog,defeat]).stage,7);
  assert.equal(nextBattle(data,[source,start,{...dialog,reason:'player'},defeat]),undefined);
  assert.equal(nextBattle(data,[source,start,dialog,{...defeat,time:new Date(33100).toISOString()}]),undefined);
  assert.equal(nextBattle(data,[source,start,{...outcome,stage:6}]),undefined);
  assert.equal(nextBattle(data,[source,start,result]),undefined);
});

test('missing gauge state cannot produce a carry forecast',()=>{
  const snapshot={world:{units:{a:{id:'a'}}}};
  assert.throws(()=>projectCombat(null,{snapshot,clock:1}),/Missing live/);
});
