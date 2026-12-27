import test from 'node:test';
import assert from 'node:assert/strict';
import {pairedDamage} from '../rounds.mjs';
import {poolPaired,summarizeRows} from '../row-evidence.mjs';

test('combine damage-weighted gains and within- and between-block uncertainty',()=>{
  const first=Array(4).fill(100),second=Array(6).fill(500);
  const a=[92,98,119,111],b=[620,490,605,610,415,600];
  const raw=pairedDamage(first.concat(second),a.concat(b));
  const pool=poolPaired([pairedDamage(first,a),pairedDamage(second,b)]);
  for (const k of ['samples','wins','gain','standardError']) assert.ok(Math.abs(pool[k]-raw[k])<1e-12);
  assert.throws(()=>poolPaired([]));
  assert.throws(()=>poolPaired([{...raw,standardError:null}]));
  assert.equal(poolPaired([pairedDamage(first,a),pairedDamage(second,Array(6).fill(480))]).positive,false);
});

test('include unsuccessful batches without overlapping seeds or mixing layouts',()=>{
  function report(seedStart,eligible){
    const h=pairedDamage(Array(48).fill(100),Array(48).fill(eligible?120:90));
    return {time:new Date(seedStart).toISOString(),before:[{id:'a',position:0}],after:[{id:'a',position:1}],
      from:2,to:2,guard:{formation:'layout',positions:{a:0},epoch:7},holdout:{seedStart,samples:48},
      frames:[h,h],eligible};
  }
  const a=report(300,false),b=report(348,true);
  const summary=summarizeRows([b,a]);
  assert.deepEqual(summary.blocks.map(v=>v.passed),[false,true]);
  assert.equal(summary.firstTen.positive,false);
  assert.equal(summary.full.samples,96);
  assert.equal(summary.full.gain,0.05);
  for (const edit of [r=>r.guard.epoch++,r=>r.before[0].position++,r=>r.guard.positions.a++,
    r=>r.holdout.seedStart--,r=>r.frames.pop(),r=>r.frames[1].samples--,r=>r.frames[0].wins=49]){
    const c=structuredClone(b);
    edit(c);
    assert.throws(()=>summarizeRows([a,c]));
  }
});
