import test from 'node:test';
import assert from 'node:assert/strict';
import { rankRecruits } from '../policy.mjs';
import { Evidence } from '../evidence.mjs';
import { observe } from '../renderer.mjs';

const offers=[{id:'a',level:23},{id:'b',level:35},{id:'c',level:37}];
const preview={baseline:[207555447,204361748],predictions:offers.map((o,i)=>({...o,position:136,
  estimates:[[207638984,204462042],[207731284,204529323],[207779577,204587627]][i]}))};
test('use a predicted roster gain only when the two rankings agree on the current offers',()=>{
  assert.equal(rankRecruits(offers,preview).id,'c');
  for (const estimates of [[207300000,205000000],[207779577,204529324],[207779577,204000000]])
    assert.equal(rankRecruits(offers,{...preview,predictions:[...preview.predictions.slice(0,2),
      {...preview.predictions[2],estimates}]}),undefined);
  assert.equal(rankRecruits([...offers.slice(0,2),{id:'c',level:38}],preview),undefined);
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
  const api=observe(state,()=>[],()=>8,()=>false,()=>null,()=>1,
    async world=>new Map([['x',100],['z',world.units.z.constellation]]),()=>({}),()=>({}),
    ...Array(11).fill(null),(all,u)=>{[u.position,all[1].position]=[all[1].position,u.position];},
    ()=>false,u=>!u.constellation);
  window[Symbol.for('kawaiipedia.background.guard.v1')].idleAt=0;
  const report=await api.recruits(['z']);
  assert.equal(report.predictions[0].position,1);
  assert.equal(report.predictions[0].level,8);
  assert.equal(await api.recruits(['x']),null);
  assert.deepEqual(state,before);
});
