import test from 'node:test';
import assert from 'node:assert/strict';
import { rankRecruits } from '../policy.mjs';
import { Evidence } from '../evidence.mjs';
import { observe } from '../renderer.mjs';

const offers=[{id:'a',level:23},{id:'b',level:35},{id:'c',level:37}];
const preview={baseline:[207555447,204361748],predictions:offers.map((o,i)=>({...o,position:136,
  estimates:[[207638984,204462042],[207731284,204529323],[207779577,204887627]][i]}))};
test('use a predicted roster gain only when the two rankings agree on the current offers',()=>{
  assert.equal(rankRecruits(offers,preview).id,'c');
  for (const estimates of [[207300000,205000000],[207779577,204529324],[207779577,204000000]])
    assert.equal(rankRecruits(offers,{...preview,predictions:[...preview.predictions.slice(0,2),
      {...preview.predictions[2],estimates}]}),undefined);
  assert.equal(rankRecruits([...offers.slice(0,2),{id:'c',level:38}],preview),undefined);
});

test('the 64-sample reversal in a close race disqualifies the short winner',()=>{
  const report={baseline:[247458927,244370412,248540780],predictions:offers.map((o,i)=>({...o,
    estimates:[[247571091,244516499,248690856],[247570075,244507832,248668861],
      [247694328,244617725,248590610]][i]}))};
  assert.equal(rankRecruits(offers,report),undefined);
  report.predictions[2].estimates[2]=248691000;
  assert.equal(rankRecruits(offers,report),undefined);
  report.predictions[2].estimates[2]=248800000;
  assert.equal(rankRecruits(offers,report).id,'c');
  report.baseline.pop();
  for (const p of report.predictions) p.estimates.pop();
  assert.equal(rankRecruits(offers,report),undefined);
});

test('verify the actual joining character and check the forecast level and seat',()=>{
  const e=new Evidence();
  e.expect({roster:136},{action:'recruit',value:'c',prediction:rankRecruits(offers,preview)},0);
  assert.deepEqual(e.update({roster:137,ranks:{a:1}},250),[]);
  const [result]=e.update({roster:137,ranks:{c:37},positions:{c:136}},500);
  assert.equal(result.matched,true);
});

test('native placement is applied to copies and cannot swap real waiting characters',async t=>{
  globalThis.window={battleStageReady:true,addEventListener(){},gameApi:{onWindowState(fn){fn({focused:false});}}};
  globalThis.document={hasFocus:()=>false,querySelector:()=>null,querySelectorAll:()=>[]};
  t.after(()=>{delete globalThis.window;delete globalThis.document;});
  const units={x:{id:'x',position:0,constellation:1},y:{id:'y',position:1,constellation:0},
    z:{id:'z',position:2,constellation:0}};
  const state={starterSelectionDone:true,endingState:{},battleMode:'normal',fever:{},
    equipment:{byUnit:{}},challengeProgress:{stages:{}},units};
  const before=structuredClone(state);
  let base=100;
  const api=observe(state,()=>[],()=>8,()=>false,()=>null,()=>1,
    async world=>new Map([['x',base],['z',world.units.z.constellation]]),()=>({}),()=>({}),
    ...Array(11).fill(null),(all,u)=>{[u.position,all[1].position]=[all[1].position,u.position];},
    ()=>false,u=>!u.constellation);
  window[Symbol.for('kawaiipedia.background.guard.v1')].idleAt=0;
  const report=await api.recruits(['z']);
  assert.equal(report.predictions[0].position,1);
  assert.equal(report.predictions[0].level,8);
  assert.deepEqual((await api.recruits(['y','z'])).samples,[8,24]);
  base=10000;
  assert.deepEqual((await api.recruits(['y','z'])).samples,[8,24,64]);
  assert.equal(await api.recruits(['x']),null);
  const seeds=[];
  const factory=(world,seconds)=>(positions,max,dealt)=>{
    const indices=[];
    seeds.push(indices);
    return { *steps(i) {
      indices.push(i);
      dealt.set('x',(dealt.get('x') || 0)+base*seconds);
      dealt.set('z',(dealt.get('z') || 0)+world.units.z.constellation*seconds);
      yield;
    }};
  };
  const fast=observe(state,()=>[],()=>8,()=>false,()=>null,()=>1,
    async world=>new Map([['x',base],['z',world.units.z.constellation]]),()=>({}),()=>({}),
    ...Array(11).fill(null),(all,u)=>{[u.position,all[1].position]=[all[1].position,u.position];},
    ()=>false,u=>!u.constellation,...Array(8).fill(null),factory);
  for (const [value,count] of [[10000,64],[100,24]]) {
    base=value;
    seeds.length=0;
    const ids=['y','z'];
    assert.deepEqual(await fast.recruits(ids),await fast.recruits(ids,false));
    assert.deepEqual(seeds,Array(3).fill(Array.from({length:count},(_,i)=>i)));
  }
  // A single outlier in the third group gives y the higher cumulative
  // mean, while z has a clear lead in each of the other seven groups.
  const disputed=(world,seconds)=>(positions,max,dealt)=>({
    *steps(i) {
      const benefit=world.units.z.constellation?300:world.units.y.constellation?(i===16?20000:100):0;
      dealt.set('x',(dealt.get('x')||0)+(100000+benefit)*seconds);
      yield;
    }
  });
  const live=observe(state,()=>[],()=>8,()=>false,()=>null,()=>1,()=>null,()=>({}),()=>({}),
    ...Array(11).fill(null),(all,u)=>{[u.position,all[1].position]=[all[1].position,u.position];},
    ()=>false,u=>!u.constellation,...Array(8).fill(null),disputed);
  const result=await live.recruits(['y','z']);
  assert.deepEqual(result.samples,[8,24,64]);
  assert.deepEqual(result.groups,Array(8).fill(3000000));
  assert.equal(result.predictions[0].groups[2],3000000+30*(20000+7*100)/8);
  assert.ok(result.predictions[0].estimates[2]>result.predictions[1].estimates[2]);
  const choices=['y','z'].map(id=>({id,level:8}));
  const winner=rankRecruits(choices,result);
  assert.equal(winner.id,'z');
  assert.equal(winner.groupWins,7);
  assert.equal(winner.gain,0.003);
  for (const change of [r=>r.groups.pop(),r=>r.samples.reverse(),r=>r.predictions[0].level++,
    r=>r.predictions[0].groups[3]+=100,r=>r.predictions[1].estimates[0]+=10,
    r=>r.predictions[1].groups[1]=NaN]) {
    const broken=structuredClone(result);
    change(broken);
    assert.equal(rankRecruits(choices,broken),undefined);
  }
  const close=structuredClone(result);
  close.predictions[0].groups[3]+=6000;
  close.predictions[0].estimates[2]+=750;
  assert.equal(rankRecruits(choices,close),undefined);
  assert.deepEqual(state,before);
});
