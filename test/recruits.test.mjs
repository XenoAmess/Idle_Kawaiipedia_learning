import test from 'node:test';
import assert from 'node:assert/strict';
import { rankRecruits } from '../policy.mjs';
import { Evidence } from '../evidence.mjs';
import { observe } from '../renderer.mjs';
import { assembleRecruitReport,previewRecruits,recruitSeries } from '../recruit-preview.mjs';

const offers=[{id:'a',level:23},{id:'b',level:35},{id:'c',level:37}];
const preview={baseline:[207555447,204361748],predictions:offers.map((o,i)=>({...o,position:136,
  estimates:[[207638984,204462042],[207731284,204529323],[207779577,204887627]][i]}))};
test('recruit replay retains native sample order, validates every prefix and rejects a stale first group',()=>{
  const data={world:{units:{a:{id:'a',position:9}}},stats:{a:20},rows:[[1,10]]};
  const factory=(world,seconds,helpers)=>(positions,count,dealt)=>{
    assert.equal(positions.get('a'),9);
    assert.equal(helpers.getBaseStats(world.units.a),20);
    assert.equal(helpers.getRowBonuses().get(1),10);
    assert.equal(count,64);
    let next=0;
    return {*steps(i) {
      assert.equal(i,next++);
      yield;
      dealt.set('a',(dealt.get('a')||0)+seconds*(100+Math.floor(i/8)));
    }};
  };
  assert.deepEqual(recruitSeries(factory,data,3000),{
    estimates:[3000,3030,3105],groups:[3000,3030,3060,3090,3120,3150,3180,3210]});
  assert.throws(()=>recruitSeries(factory,data,2999),/mismatch/);
});

test('very large recruitment damage preserves the native prefix and finite disjoint groups',()=>{
  const value=2**60;
  const factory=()=> (_p,_n,dealt)=>({*steps(i){dealt.set('a',(i+1)*value);}});
  const snapshot={world:{units:{a:{id:'a',position:1}}}};
  const series=recruitSeries(factory,snapshot,value);
  assert.deepEqual(series.groups,Array(8).fill(value));
  assert.throws(()=>recruitSeries(factory,snapshot,value+256),/mismatch/);
  const reference={samples:[8],baseline:[value],
    predictions:offers.slice(0,2).map(o=>({...o,estimates:[value]}))};
  assert.deepEqual(assembleRecruitReport(reference,[series,series,series]).baseline,[value,value,value]);
  for(const damage of [Infinity,Number.MAX_VALUE,2.5]) {
    const invalid={...series,estimates:[value,damage,damage]};
    assert.equal(assembleRecruitReport(reference,[series,invalid,series]),null);
  }
});

test('parallel recruit comparisons keep the exact short, close and disputed ranking rules',async()=>{
  const reference={samples:[8],baseline:[100000],predictions:offers.slice(0,2).map((o,i)=>
    ({...o,estimates:[100100+i*300]}))};
  const series=[100000,100100,100400].map(n=>({estimates:[n,n,n],groups:Array(8).fill(n)}));
  const result=()=>assembleRecruitReport(reference,series);
  assert.deepEqual(result().samples,[8,24]);
  assert.equal(rankRecruits(offers.slice(0,2),result()).id,'b');
  series[1].estimates[1]=100350;
  assert.deepEqual(result().samples,[8,24,64]);
  assert.equal(result().groups,undefined);
  series[1].estimates[1]=100500;
  assert.deepEqual(result().groups,series[0].groups);
  assert.equal(rankRecruits(offers.slice(0,2),result()),undefined);
  series[2].estimates[0]++;
  assert.equal(result(),null);
  const api={recruitInputs:async()=>({reference,snapshots:[{},{},{}]}),recruits:async()=>null};
  assert.equal(await previewRecruits(api,['a','b'],0),null);
  assert.equal(await previewRecruits(api,['b','a']),null);
});

test('while comparing cards, reject takeover, stale offers, changed progress and a new round',t=>{
  const units={a:{id:'a',rare:1,constellation:0},b:{id:'b',rare:1,constellation:0}};
  const state={starterSelectionDone:true,endingState:{},battleMode:'normal',fever:{},
    equipment:{byUnit:{}},challengeProgress:{stages:{}},units,battleTimer:0,damageClockSeconds:10,
    invitations:{rares:{1:{offer:['a','b']}}}};
  let clicked=0,focused=false;
  const el={checkVisibility:()=>true,closest:()=>null,click(){clicked++;},dataset:{stage:'cards'}};
  const cards=Object.keys(units).map(id=>({...el,id:'invite-pick-'+id}));
  globalThis.window={battleStageReady:true,addEventListener(){},gameApi:{onWindowState(fn){fn({focused:false});}}};
  globalThis.CSS={escape:String};
  globalThis.document={hasFocus:()=>focused,querySelector:k=>k.startsWith('.invite-screen')?el:null,
    querySelectorAll:k=>k.startsWith('.invite-screen')?cards:[]};
  t.after(()=>{delete globalThis.window;delete globalThis.document;delete globalThis.CSS;});
  const api=observe(state,()=>[],()=>8,()=>false,()=>null,()=>1);
  window[Symbol.for('kawaiipedia.background.guard.v1')].idleAt=0;
  const guard=api.snapshot();
  const req={action:'recruit',view:'invite',epoch:0,value:'a',guard};
  for (const change of [{offers:guard.offers.slice(0,1)},{progress:'changed'},{endTick:200},{levels:1}])
    assert.equal(api.click({...req,guard:{...guard,...change}}),false);
  focused=true;
  assert.equal(api.click(req),false);
  focused=false;
  assert.ok(api.click(req));
  assert.equal(clicked,1);
});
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
  const big=structuredClone(result),factor=2**45;
  for (const row of [big,...big.predictions]) {
    row.groups=row.groups.map(x=>x*factor);
    const key=row===big?'baseline':'estimates';
    // Scale the groups before rounding each prefix. Scaling an old
    // rounded average would also magnify its half-point error.
    row[key]=[1,3,8].map(n=>Math.round(row.groups.slice(0,n).reduce((a,b)=>a+b,0)/n));
  }
  big.predictions[1].groups[3]+=16384;
  assert.equal(rankRecruits(choices,big).id,'z');
  big.predictions[1].groups[3]+=factor;
  assert.equal(rankRecruits(choices,big),undefined);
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
