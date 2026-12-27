import test from 'node:test';
import assert from 'node:assert/strict';
import {rowPhase} from '../row-phase.mjs';

function fixture() {
  const before=['a','b'].map((id,position)=>({id,position,element:'water'}));
  const units=Object.fromEntries(before.map(u=>[u.id,{...u,elementOptions:['water']}]));
  const data={epoch:2,snapshot:{world:{units},rows:[]},time:1000,last:600,endTick:70,
    dynamic:{a:{atkGauge:.4},b:{atkGauge:.2}},clock:7000,surgeReadyAt:7200};
  const guard={epoch:2,formation:'0:water|1:water',positions:{a:0,b:1}};
  const audit={guard,from:0,to:0,before,after:before.map(u=>({...u,position:1-u.position}))};
  const events=[{event:'round',time:new Date(900).toISOString(),damage:600,endTick:70},
    {event:'round',time:new Date(21000).toISOString(),damage:910,endTick:170}];
  return {data,audit,events};
}

test('keep current gauges and cooldowns while replaying an uncommitted formation',async()=>{
  const {data,audit,events}=fixture();
  const original=structuredClone(data);
  const checks=[];
  const verify=(_,s)=>checks.push(s.world.units.a.position);
  const measure=(_,phase,settings)=>{
    assert.deepEqual(checks.slice(-2),[0,1]);
    assert.deepEqual(settings,{samples:24,seconds:30,hz:60,carry:true,measured:true,seedStart:1234,split:true});
    assert.deepEqual(phase.dynamic,original.dynamic);
    assert.equal(phase.clock,7000);
    const damage=900+phase.snapshot.world.units.a.position;
    return {firstTen:Array(24).fill(damage),results:Array(24).fill(damage*3)};
  };
  const run=log=>rowPhase({},data,audit,1234,log,verify,measure);
  const r=await run(events);
  assert.equal(r.firstTen.wins,24);
  assert.equal(r.full.gain,1/900);
  assert.equal(r.surgeIn,200);
  assert.equal(r.actual,910);
  assert.equal(r.eligible,undefined);
  const interrupted=[events[0],{event:'gear-change',time:new Date(1500).toISOString()},events[1]];
  assert.equal((await run(interrupted)).actual,undefined);
  assert.deepEqual(data,original);
});

test('reject a new control period, different members, mismatched swaps and incomplete samples',async()=>{
  const {data,audit}=fixture();
  const run=(d,r,seed=1000)=>rowPhase({},d,r,seed,[],()=>{},()=>({results:[10]}));
  await assert.rejects(run({...data,epoch:3},audit),/formation/);
  await assert.rejects(run(data,{...audit,guard:{...audit.guard,positions:{a:0,x:1}}}),/formation/);
  await assert.rejects(run(data,{...audit,after:[audit.after[1],audit.after[1]]}),/formation/);
  await assert.rejects(run(data,{...audit,before:audit.after}),/swap/);
  await assert.rejects(run(data,audit,100),/seeds/);
  await assert.rejects(run(data,audit),/Incomplete/);
});

test('minute replay subtracts cumulative damage per seed for each interval',async()=>{
  const {data,audit,events}=fixture();
  const run=edit=>rowPhase({},data,audit,39000,events,()=>{},(_,phase,settings)=>{
    assert.equal(settings.seconds,60);
    assert.equal(settings.carry,true);
    const changed=phase.snapshot.world.units.a.position===1;
    const out={firstTen:Array(24).fill(changed?90:100),
      firstThirty:Array(24).fill(changed?310:300),results:Array(24).fill(changed?670:600)};
    edit?.(out);
    return out;
  },true);
  const r=await run();
  assert.equal(r.firstTen.gain,-.1);
  assert.equal(r.middle.gain,.1);
  assert.equal(r.last.gain,.2);
  assert.equal(r.full.gain,70/600);
  assert.equal(r.actual,910);
  await assert.rejects(run(a=>a.firstThirty.pop()),/Incomplete/);
  await assert.rejects(run(a=>a.firstThirty[4]=999),/positive/);
});
