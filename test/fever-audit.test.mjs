import test from 'node:test';
import assert from 'node:assert/strict';
import { feverAudit, overkillAudit } from '../fever-audit.mjs';

const time=i=>new Date(20000*i).toISOString();
const start={time:time(0),event:'fever',success:true};
const confirmed={event:'outcome',action:'fever',result:'observed'};
const regular=i=>({event:'round',endTick:i*100,damage:100,feverRound:0});
const boosted=i=>({time:time(i),event:'fever-round',endTick:i*100,damage:300,feverRound:i});
const run=[start,confirmed,regular(0),...Array.from({length:6},(_,i)=>boosted(i+1))];

test('separate enough raw damage for common enemies from the actual enemy threshold',()=>{
  const hits=[{rare:1,damage:7109961016,feverRound:4},{rare:4,damage:2e10},{rare:2,damage:3e10},
    {rare:5,damage:Infinity},{rare:3,damage:150000000001},{damage:9e9}];
  const result=overkillAudit(hits);
  assert.deepEqual([result.known,result.common,result.enoughForCommon,result.above,result.boundary],[4,1,3,1,1]);
  assert.equal(result.best.rare,3);
  assert.deepEqual(overkillAudit(hits.slice(0,2)).best,
    {rare:1,damage:7109961016,feverRound:4,hp:100,multiple:71099610.16,remaining:2890038984});
  assert.equal(overkillAudit([{rare:0,damage:1e10},{damage:5e9}]).best,null);
  const late=overkillAudit([1.6e16,2**53,3.5,NaN,Infinity,-1].map(damage=>({rare:5,damage})));
  assert.equal(late.known,2);
  assert.equal(late.above,2);
  assert.equal(late.best.damage,1.6e16);
});

test('only attribute overkill to complete boosted rounds, including their build changes',()=>{
  const events=[...run,{...boosted(7),event:'excluded-round',reason:'build',rare:1,damage:1e10+1}];
  assert.equal(feverAudit(events).rows[0].overkill,undefined);
  const row=feverAudit([...events,regular(8)]).rows[0];
  assert.equal(row.overkill.known,1);
  assert.equal(row.overkill.above,1);
  assert.equal(row.overkill.best.feverRound,7);
});

test('include build-changing drops and extensions once, never the current unboosted battle',()=>{
  const events=[...Array.from({length:6},(_,i)=>regular(i-6)),...run,
    {...boosted(7),event:'excluded-round',reason:'build'},regular(8)];
  const d=feverAudit(events);
  assert.equal(d.complete,1);
  assert.equal(d.rounds,7);
  assert.equal(d.rows[0].total,2100);
  assert.equal(d.rows[0].buildChanges,1);
  assert.equal(d.medianMultiple,3);
});

test('a recharging gauge may close the sample only on the same settlement',()=>{
  const close={event:'normal',lastDamage:300,charge:5,time:new Date(125000).toISOString()};
  assert.equal(feverAudit([...run,close]).complete,1);
  for (const delta of [{lastDamage:299},{charge:0},{time:time(7)},{time:time(5)}])
    assert.equal(feverAudit([...run,{...close,...delta}]).rows[0].reason,'pending');
});

test('reject missing rounds, conflicting results, interrupted chains and unverified activations',()=>{
  for (const events of [run,[...run,regular(8)],[...run.slice(0,-1),regular(6)],
    [...run,boosted(6),regular(7)],[...run,boosted(8),regular(9)],
    [...run.slice(0,-1),{...boosted(6),event:'excluded-round',reason:'late'},regular(7)],
    [...run,{event:'control-change'},regular(7)],[start,...run.slice(2),regular(7)],
    [...run,{event:'stopped'},regular(7)]]) {
    const d=feverAudit(events);
    assert.equal(d.complete,0);
    assert.equal(d.rows[0].total,undefined);
  }
});
