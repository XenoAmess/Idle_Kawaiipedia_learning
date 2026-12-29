import assert from 'node:assert/strict';
import test from 'node:test';
import {rowResults} from '../row-results.mjs';

const change={event:'row-applied',verified:true,time:'2026-12-29T21:04:50.700Z',
  gains:[{seconds:30,samples:40,gain:.03},{seconds:10,samples:80,gain:.25}]};
const receipt={event:'roster-or-formation-change',time:'2026-12-29T21:04:50.730Z',roster:280};
const round=(endTick,damage=100)=>({event:'round',time:new Date(endTick*1000).toISOString(),
  firstLeft:9.7,roster:280,damage,endTick,feverRound:0});
const before=[1,2,3,4].map(t=>round(t));
const after=[5,6,7,8].map(t=>round(t,80));

test('use equal adjacent samples and disclose observed drift even when the native forecast won',()=>{
  const x=rowResults([round(0,10000),{event:'gear-change'},...before,change,receipt,
    {event:'progress-change'},{event:'elixir',amount:50,verified:true},{event:'gear-change'},
    {event:'elixir',amount:96,verified:false},...after]);
  assert.deepEqual(x.available,[5,4]);
  assert.equal(x.perSide,4);
  assert.equal(x.forecast,.25);
  assert.equal(x.forecastSamples,80);
  assert.equal(x.before.mean,100);
  assert.equal(x.before.gear,0);
  assert.equal(x.after.gear,1);
  assert.equal(x.after.build,1);
  assert.equal(x.after.bottles,50);
  assert.equal(x.after.doses,1);
  assert.equal(x.after.median,80);
  assert.ok(Math.abs(x.observed.trimmed+.2)<1e-12);
});

test('exclude FEVER, missing starts, duplicates and malformed values, preserve verified reward results',()=>{
  const x=rowResults([...before,change,receipt,round(5,60),round(5,999),
    {...round(6,999),feverRound:1,event:'excluded-round',reason:'build',collectionDrops:['star']},
    {...round(7,999),event:'fever-round'}, {...round(8,999),firstLeft:5},
    {...round(9,999),event:'excluded-round',reason:'missing-start'},round(10,Infinity),
    {...round(11,80),event:'excluded-round',reason:'build',collectionDrops:['star']},
    {event:'maintenance'},{event:'stopped'},{event:'attached'},round(12,100),round(13,2000)],4);
  assert.equal(x.after.trimmed,90);
  assert.equal(x.after.mean,560);
  assert.equal(x.after.fever,2);
  assert.equal(x.after.partial,3);
  assert.equal(x.after.attached,1);
  assert.equal(x.after.collectionRounds,1);
});

test('never bridge a broken receipt, player handoff, changed roster, reset clock or another layout',()=>{
  assert.equal(rowResults([{...change,verified:false}]),undefined);
  assert.ok(rowResults([change]).reason);
  assert.ok(rowResults([change,{...receipt,time:'2026-12-29T21:05:00Z'}]).reason);
  for(const e of [{event:'log-gap'},{event:'stopped'},{event:'paused'},{event:'control-change'},
    {event:'roster-or-formation-change'},{event:'disconnected'},{event:'row-applied'},
    {...round(6),roster:281},round(1)]) {
    const x=rowResults([...before,change,receipt,round(5),e,...after]);
    assert.equal(x.perSide,1);
    assert.equal(x.observed,undefined);
  }
  for(const n of [1,3,11.5,Infinity,241]) assert.throws(()=>rowResults([],n));
});
