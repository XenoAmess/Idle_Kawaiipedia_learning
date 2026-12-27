import assert from 'node:assert/strict';
import {test} from 'node:test';
import {CriticalWindow} from '../crit-window.mjs';

const battle={mode:'normal',phase:'battle',view:'home',endTick:100,epoch:1,
  equipped:'one',formation:'A',progress:'two'};
const done={...battle,phase:'result',critReturns:{a:0.003,b:0},contributions:{a:100,b:200}};
const sample={event:'round',endTick:100};
function opening(change={}) {
  const w=new CriticalWindow();
  for (const [battleLeft,damage,delta] of [[8,10,0.001],[6,30,0],[4,70,0.002],[2,90,0.001]]) {
    w.observe({...battle,battleLeft,rateWindow:{a:[damage,delta],b:[damage*2,0]},
      ...(battleLeft===6 ? change : {})});
  }
  return w;
}
test('weight only new damage and include the last fraction of a battle once',()=>{
  const w=opening();
  const r=w.observe(done,sample);
  assert.ok(Math.abs(r.a.weighted-0.0014)<1e-12);
  assert.equal(r.a.last,0.003);
  assert.equal(r.a.windows,4);
  assert.equal(r.a.coverage,0.9);
  assert.equal(r.b.weighted,0);
  assert.equal(w.observe(done,sample),undefined);
});
test('a focus change, missed poll or build change invalidates intervals',()=>{
  for (const changed of [{focused:true},{paused:true},{epoch:2},{endTick:90},{equipped:'new'},
    {progress:'new'},{formation:'B'},{fever:{running:true}},{view:'invite'},{rateWindow:null}])
    assert.equal(opening(changed).observe(done,sample),undefined);
  assert.equal(opening().observe({...done,epoch:2},sample),undefined);
  assert.equal(opening().observe(done,{...sample,event:'excluded-round'}),undefined);
  assert.equal(opening().observe(done,{...sample,endTick:200}),undefined);
});
test('reject decreases, incomplete coverage and missing modifiers independently',()=>{
  for (const bad of [[9,0.001],[120,0.001],[30,null],[30,-1],[30,Infinity]]) {
    const r=opening({rateWindow:{a:bad,b:[60,0.001]}}).observe(done,sample);
    assert.deepEqual(Object.keys(r),['b']);
  }
  for (const a of [80,151,0]) {
    const r=opening().observe({...done,contributions:{a,b:200}},sample);
    assert.deepEqual(Object.keys(r),['b']);
  }
});

import {Dosing} from '../dosing.mjs';
import {publicStatus} from '../journal.mjs';
import {measuredCritical} from '../elixirs.mjs';

test('per-unit fallback uses the original settlement, never leaks cumulative data into status',()=>{
  const d=new Dosing();
  d.critical=opening({rateWindow:{a:[30,0]}});
  const s={...done,critReturns:{a:0.003,b:0.005}};
  const end={...sample,damage:300};
  d.record(s,end);
  const [a,b]=measuredCritical([{id:'a'},{id:'b'}],d.rounds);
  assert.ok(Math.abs(a.critMarginal-0.0014)<1e-12);
  assert.equal(b.critMarginal,0.005);
  assert.equal(s.critReturns.a,0.003);
  assert.deepEqual(end.rateWindows.map(u=>u.id),['a']);
  assert.ok(!Object.hasOwn(publicStatus({...battle,rateWindow:{a:[10,0]}}),'rateWindow'));
});

test('weight each critical dose size by interval damage and exclude incomplete curves',()=>{
  function measure(change) {
    const w=new CriticalWindow();
    for (const [battleLeft,damage,curve] of [[8,20,[.1,.2,.4]],[6,20,null],
         [4,60,change],[2,80,[.2,.4,.6]]])
      w.observe({...battle,battleLeft,rateWindow:{a:[damage,.01,curve]}});
    return w.observe({...done,rateCurves:{a:[.3,.6,.9]}},sample).a;
  }
  const good=measure([.2,.3,.4]);
  assert.equal(good.windows,3);
  for (const [i,v] of [.2,.36,.54].entries()) assert.ok(Math.abs(good.curve[i]-v)<1e-10);
  for (const bad of [null,undefined,[.1,.2],[.2,.1,.3],[.1,NaN,.4],[.1,.3,Infinity]]) {
    const partial=measure(bad);
    assert.equal(partial.curve,undefined);
    assert.equal(partial.weighted,good.weighted);
  }
  assert.equal('rateCurves' in publicStatus({...done,rateCurves:{a:[.1,.2,.3]}}),false);
});

test('retain large intervals only with matching coverage, preserving the original smaller doses',()=>{
  const series=[.001,.002,.004,.008,.016];
  for (const length of [3,4,5]) {
    const w=new CriticalWindow();
    for (const [battleLeft,damage] of [[8,10],[6,30],[4,60],[2,80]])
      w.observe({...battle,battleLeft,rateWindow:{a:[damage,.001,battleLeft===6?series.slice(0,length):series]}});
    const r=w.observe({...done,rateCurves:{a:series}},sample);
    assert.equal(r.a.curve.length,length);
    r.a.curve.forEach((x,i)=>assert.ok(Math.abs(x-series[i])<1e-12));
  }
});

test('changing a capped contributor invalidates any in-progress rate series',()=>{
  assert.equal(opening({rateCapped:'b'}).observe(done,sample),undefined);
  assert.equal(opening().observe({...done,rateCapped:'a'},sample),undefined);
});
