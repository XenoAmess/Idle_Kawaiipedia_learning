import test from 'node:test';
import assert from 'node:assert/strict';
import {auditElixirs} from '../elixir-audit.mjs';

const at=n=>new Date(n).toISOString();
const status={time:at(60000),items:{attack_up:4,crit_rate_up:37,crit_mult_up:119,speed_up:128}};
const e={time:at(10000),event:'elixir',id:'a',item:'attack_up',endTick:2400,amount:132,verified:true,
  elapsed:5407,prescreen:{saved:2},before:{stock:136,used:610,stat:2976907},after:{stock:4,used:742,stat:3515198}};

test('count only unique receipts that reconcile on inventory, uses and stats',()=>{
  const events=[{event:'attached',time:at(-2000)},e,{...e,time:at(14000)},
    {...e,time:at(-1)},{...e,time:at(60001)},
    {...e,verified:false},{...e,before:null},{...e,amount:0},{...e,after:{...e.after,stock:3}},
    {...e,after:{...e.after,used:735}},{...e,after:{...e.after,stat:200000}}];
  const r=auditElixirs(events,status,0);
  assert.equal(r.batches,1);
  assert.equal(r.duplicates,1);
  assert.equal(r.invalid,6);
  assert.equal(r.perMinute,132);
  assert.equal(r.rows.attack_up.screenHits,1);
  assert.equal(r.stock,288);
  assert.equal(r.startsLate,false);
  assert.equal(r.recent,undefined);
  assert.throws(()=>auditElixirs([],status,60000),/before/);
});

test('separate a delayed or abandoned proposal from real consumption',()=>{
  const events=[{event:'elixir-deferred',item:'speed_up',reason:'waiting',time:at(1000)},
    {event:'speed-audit',elapsed:100,accepted:true,time:at(2000)},
    {event:'speed-audit',elapsed:200,accepted:false,time:at(3000)}];
  const r=auditElixirs(events,status,0);
  assert.equal(r.spent,0);
  assert.deepEqual(r.speed,{audits:2,confirmed:1,medianMs:150});
  assert.equal(r.rows.speed_up.skipped,1);
  assert.equal(r.skips.waiting,1);
  assert.equal(r.startsLate,true);
});

test('pair throughput needs two distinct verified debits in a single uninterrupted settlement',()=>{
  const first={...e,before:{...e.before,stock:132},after:{...e.after,stock:0}};
  const second={...first,time:at(14149),item:'crit_mult_up',paired:{item:'attack_up',amount:132}};
  const review=events=>auditElixirs(events,status,0);
  const result=review([first,second,second]);
  assert.equal(result.spent,264);
  assert.equal(result.duplicates,1);
  assert.deepEqual(result.pairs,{confirmed:1,bottles:264,secondBottles:132,
    skipped:{},unmatched:0,medianGapMs:4149});
  for(const records of [[second],[e,second],[first,{...second,id:'b'}],[first,{...second,endTick:2500}],
    [first,{...second,time:at(20000)}],[first,{...second,recovered:true}],
    [first,{event:'paused',time:at(11111)},second],[first,{...second,paired:{...second.paired,amount:128}}]]){
    const r=review(records);
    assert.equal(r.pairs.confirmed,0);
    assert.equal(r.pairs.unmatched,1);
    assert.equal(r.rows.crit_mult_up.spent,132);
  }
  const skipped=review([first,{...second,event:'elixir-pair-skipped',reason:'short settlement'},
    {...second,event:'elixir-deferred',reason:'expired'}]);
  assert.equal(skipped.spent,132);
  assert.deepEqual(skipped.pairs.skipped,{'short settlement':1,expired:1});
});

test('track per-item stalls and count pricing methods only on unique confirmed batches',()=>{
  const deferred=(time,reason)=>({event:'elixir-deferred',time:at(time),item:e.item,reason});
  const paid={...e,amount:50,before:{...e.before,stock:50},after:{...e.after,stock:0,used:660},
    stock:50,used:610,share:.999,observedShare:.999,smallGain:30,secondGain:220,
    gain:500,screen:500,rivalGain:1,batchReview:{perUnitRivals:true},
    curve:{step:3,middle:25,gain:[30,250,500],screen:[30,250,500]}};
  const missed=deferred(12000,'insufficient evidence');
  const report=auditElixirs([deferred(9000,'Elixir settlement expired'),paid,missed,
    {...paid,time:at(13000)},{...paid,time:at(14000),verified:false},
    {...missed,item:'crit_rate_up',time:at(15000)}],status,0);
  const row=report.rows.attack_up;
  assert.equal(row.expired,1);
  assert.equal(row.insufficient,1);
  assert.equal(row.skippedSinceLast,1);
  assert.equal(report.rows.crit_rate_up.skippedSinceLast,1);
  assert.equal(row.perUnitBatches,1);
  assert.equal(row.compactBatches,1);
  const recovery=auditElixirs([{...paid,curve:undefined}],status,0).rows.attack_up;
  assert.equal(recovery.spent,50);
  assert.equal(recovery.perUnitBatches,0);
  assert.equal(recovery.compactBatches,0);
});

test('only attribute a critical batch to matched counters when its three prices still agree',()=>{
  const capped={id:'lead',room:0,rate:80,native:[1000000,999000,300],
    rounds:Array(3).fill([1000000,999000,300])};
  const trials=['a','b','c'].map((id,i)=>({id,amount:48,expectedGain:30,screen:30-i,gain:30-i}));
  const curve={perUnit:true,trials,capped,intervals:[.1,.1,.1]};
  const paid={...e,...trials[0],curve,item:'crit_rate_up',used:610,stock:136,
    share:.0003,observedShare:.0003,after:{...e.after,stock:88,used:658}};
  const count=row=>auditElixirs([row],status,0).rows.crit_rate_up.perUnitBatches;
  assert.equal(count(paid),1);
  assert.equal(count({...paid,curve:{...curve,perUnit:false}}),0);
  assert.equal(count({...paid,curve:{...curve,trials:trials.slice(1)}}),0);
});
