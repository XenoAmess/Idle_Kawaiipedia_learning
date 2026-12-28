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
