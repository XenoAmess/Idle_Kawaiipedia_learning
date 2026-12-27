import test from 'node:test';
import assert from 'node:assert/strict';
import { feverAudit } from '../fever-audit.mjs';

const time=i=>new Date(20000*i).toISOString();
const start={time:time(0),event:'fever',success:true};
const confirmed={event:'outcome',action:'fever',result:'observed'};
const regular=i=>({event:'round',endTick:i*100,damage:100,feverRound:0});
const boosted=i=>({time:time(i),event:'fever-round',endTick:i*100,damage:300,feverRound:i});
const run=[start,confirmed,regular(0),...Array.from({length:6},(_,i)=>boosted(i+1))];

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
