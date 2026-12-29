import test from 'node:test';
import assert from 'node:assert/strict';
import {soloCost,soloTrials} from '../solo-audit.mjs';

const event=(sec,event,data={})=>({event,time:new Date(sec*1000).toISOString(),...data});
const history=[event(0,'round',{endTick:0}),event(20,'round',{endTick:100}),
  event(21,'solo',{target:'a',success:true}),event(22,'solo',{view:'home'}),
  event(41,'outcome',{action:'solo',target:'a',id:'a',result:'observed',improved:false}),
  event(64,'round',{endTick:401})];

test('time cost includes a failed advance and excludes duplicate status reports',()=>{
  assert.deepEqual(soloCost(history),{normal:20,observed:1,gap:44,cost:24});
  assert.equal(soloCost(history.slice(1)).cost,null);
});
test('reject incomplete, interrupted or mismatched solo attempts',()=>{
  for (const e of ['paused','stopped','attached','control-change','disconnected','invite','fever','start','excluded-round','fever-round']) {
    assert.equal(soloCost(history.toSpliced(3,0,event(24,e))).observed,0,e);
  }
  for (const changes of [{id:'b'},{target:'b'},{result:'unknown'},{time:history[1].time}]) {
    assert.equal(soloCost(history.with(4,{...history[4],...changes})).observed,0);
  }
  for (const events of [history.toSpliced(4,1),history.toSpliced(2,1),history.toSpliced(4,0,history[4]),
    history.toSpliced(2,0,history[2]),history.with(5,event(65,'round',{endTick:402}))]) {
    assert.equal(soloCost(events).cost,null);
  }
});

const unit={id:'a',name:'A'};
const snapshot=entry=>({world:{satellite:{byUnit:{a:entry}}},reference:{damage:300,dps:{a:2}},stats:{a:{}}});
const engine={
  satelliteDefinition:()=>({base:3,duration:20,angels:[1,2,3].map(i=>({total:i*10,damage:i*.1}))}),
  soloReach:()=>18,seededRandom:key=>Number(key.split(':').at(-1)),
  soloFight:(world,u,stats,i,options)=>{
    assert.deepEqual(options,{seconds:20,goal:30,step:1/20});
    return [30,10,20,21][i];
  },
  satelliteProgress:value=>({defeated:Math.floor(value/10)})
};
test('expected gain weights each attained tier, including no change and jumps',()=>{
  const s=snapshot({best:1,equipped:1});
  const a=soloTrials(engine,s,unit,{samples:4,cost:20});
  assert.deepEqual(a.halves,[1,2]);
  assert.deepEqual(a.clears,[1,0]);
  assert.equal(a.hits,3);
  assert.equal(a.need,20);
  assert.equal(a.native,18);
  assert.equal(a.paybackSeconds,1100);
  assert.equal(soloTrials(engine,snapshot(),unit,{samples:4}).hits,4);
  assert.throws(()=>soloTrials(engine,s,unit,{samples:3}));
});
test('manual choice, completed progression and empty hit samples cannot justify an attempt',()=>{
  for (const entry of [{best:2,equipped:1},{best:3,equipped:3}])
    assert.equal(soloTrials(engine,snapshot(entry),unit),undefined);
  const a=soloTrials({...engine,soloFight:()=>20},snapshot({best:2,equipped:2}),unit,{samples:4,cost:20});
  assert.equal(a.gain,0);
  assert.equal(a.paybackSeconds,null);
});

test('offset the live candidate audit away from exploratory seeds',()=>{
  const keys=[];
  const capture={...engine,seededRandom:key=>{keys.push(key);return 2;}};
  soloTrials(capture,snapshot({best:1,equipped:1}),unit,{samples:4,seedStart:512});
  assert.deepEqual(keys,['audit:solo:512','audit:solo:513','audit:solo:514','audit:solo:515']);
  assert.throws(()=>soloTrials(engine,snapshot(),unit,{seedStart:-2}));
});
