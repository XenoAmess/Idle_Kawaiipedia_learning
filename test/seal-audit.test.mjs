import { test } from 'node:test';
import assert from 'node:assert/strict';
import { auditSeals } from '../seal-audit.mjs';

const at=sec=>new Date(sec*1000).toISOString();
const model={baseline:114,base50:101,withCarry:100,carry50:112,withSurge:103,surge50:107,frame:98,frame50:102};
function events(stage=7,base=0) {
  return [
    {time:at(base),event:'round',endTick:300,damage:40},
    {time:at(base+1),event:'start',success:true,target:stage,receipt:{epoch:2,forecast:110}},
    {time:at(base+10),event:'seal-projection',stage,endTick:300,remaining:21,model},
    {time:at(base+31),event:'outcome',action:'start',result:'observed',target:stage,stage,forecast:110,damage:100}
  ];
}

test('score observed launches once, keep stages separate and count actual forecast errors',()=>{
  const first=events(),second=events(7,70);
  second[3].damage=200;
  const {rows,summary}=auditSeals([...first,...first,...second,...events(6,160)]);
  assert.equal(rows.length,3);
  assert.equal(rows[0].leadMs,21000);
  assert.equal(rows[0].error.frame,-2);
  assert.deepEqual(summary.find(s=>s.stage===7 && s.model==='decision'),
    {stage:7,model:'decision',samples:2,mae:50,meanAbsPct:27.5,medianSignedPct:-17.5,over:1});
  assert.equal(summary.find(s=>s.stage===6 && s.model==='frame').meanAbsPct,2);
});

test('exclude interrupted, late, incomplete, mismatched, or reconstructed forecasts',()=>{
  const [r,s,p,o]=events();
  for (const diff of [{endTick:301},{time:o.time},{time:r.time},{time:at(28)},{remaining:1},
    {stage:6},{model:{...model,frame:NaN}},{event:'seal-projection-skipped'}])
    assert.deepEqual(auditSeals([r,s,{...p,...diff},o]).rows,[]);
  for (const diff of [{result:'interrupted'},{forecast:90},{stage:2},{target:4},{damage:0},{resumed:true}])
    assert.deepEqual(auditSeals([r,s,p,{...o,...diff}]).rows,[]);
  for (const event of ['round','roster-or-formation-change','control-change','gear-change','paused','attached','stopped'])
    assert.deepEqual(auditSeals([r,s,p,{event,time:at(15)},o]).rows,[]);
  for (const seq of [[s,p,o],[r,s,p],[r,p,s,o],[r,s,p,p,o],[r,s,p,s,o],[r,s,o,p],[r,{...s,success:false},p,o]])
    assert.deepEqual(auditSeals(seq).rows,[]);
});

test('the result dialog does not suppress a verified loss on the same observation',()=>{
  const [r,s,p,o]=events();
  const dialog={time:o.time,event:'paused',reason:'dialog'};
  assert.equal(auditSeals([r,s,p,dialog,{...o,won:false}]).rows.length,1);
  assert.equal(auditSeals([r,s,p,{...dialog,time:at(18)},o]).rows.length,0);
});

test('score pre-recorded weights on the same battles only, retaining older base reports',()=>{
  const old=events(),fresh=events(7,60),bad=events(7,120);
  fresh[1].sealEstimate={native:104,observed:204,rounds:1,weight:0.06,estimate:110,fixedWeight:134};
  bad[1].sealEstimate={...fresh[1].sealEstimate,fixedWeight:100};
  bad[2].model={...model,scaledWeight:100,fixedWeight:100};
  const {summary}=auditSeals([...old,...fresh,...bad]);
  const results=Object.fromEntries(summary.map(r=>[r.model,[r.samples,r.mae]]));
  assert.deepEqual(results.decision,[3,10]);
  assert.deepEqual(results.nativeAtDecision,[1,4]);
  assert.deepEqual(results.fixedWeight,[1,34]);
  assert.deepEqual(results.scaledWeight,[1,10]);
});

test('include verified later first clears but exclude the story and unknown stages',()=>{
  for (const id of [11,12,13,14,20,21,30,40,45,46])
    assert.equal(auditSeals(events(id)).rows.length,id>=12 && id<=45?1:0);
});

test('freeze the forecast range before settlement and separate legacy and clocked predictions',async()=>{
  const {frameMetrics}=await import('../carry.mjs');
  const values=Array.from({length:24},(_,i)=>111-i);
  const stats=frameMetrics({results:values,mean:100,median:100},100,24);
  assert.deepEqual(stats.frameRange,[88,90,109,111]);
  assert.equal(stats.frameHz,20);
  assert.equal(stats.frameClears,12);
  assert.equal(values[0],111);
  for (const results of [values.slice(1),[NaN,...values.slice(1)],[],null])
    assert.throws(()=>frameMetrics({results},undefined,24),/distribution/);
  const group=[...events()];
  for (const [i,damage] of [77,89,90,109,110,112].entries()) {
    const batch=events(7,70*(i+1));
    batch[2].model={...model,...stats};
    batch[3].damage=damage;
    group.push(...batch);
  }
  const broken=events(7,700);
  broken[2].model={...model,...stats,frameRange:[80,91,90,100]};
  const {rows,summary,coverage}=auditSeals([...group,...broken]);
  assert.equal(rows.length,8);
  assert.equal(rows.at(-1).frameRange,undefined);
  assert.deepEqual(coverage,[{stage:7,frameHz:20,samples:6,belowMin:1,belowMiddle:2,
    insideMiddle:2,aboveMiddle:2,aboveMax:1}]);
  assert.deepEqual(summary.filter(x=>x.model==='frame').map(r=>[r.frameHz,r.samples]),[[undefined,1],[20,7]]);
});
