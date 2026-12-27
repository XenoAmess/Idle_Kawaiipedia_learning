import test from 'node:test';
import assert from 'node:assert/strict';
import {rowControls,compareBonuses} from '../row-impact.mjs';

function fixture() {
  const colors=['fire','water','dark'];
  const units=colors.flatMap((element,i)=>Array.from({length:5},(_,j)=>({
    position:i*5+j,id:String(i*5+j),favoriteSeconds:0,element:j?element:'light'
  })));
  return {world:{units},rows:colors.map((c,i)=>[i,{multipliers:{[c]:2}}]),
    reference:{damage:3000,dps:{0:100}},stats:{}};
}

test('disable only the requested row multipliers, preserving colors, wildcards and positions',()=>{
  const s=fixture(),saved=structuredClone(s);
  const variants=rowControls(s,[1,2]);
  assert.deepEqual(variants.map(v=>v.key),['water-2','dark-3','selected','all']);
  assert.deepEqual(variants.map(v=>v.snapshot.rows.map(r=>r[0])),[[0,2],[0,1],[0],[]]);
  for (const v of variants) {
    assert.equal(v.snapshot.world,s.world);
    assert.equal(v.snapshot.reference,undefined);
  }
  assert.deepEqual(s,saved);
  assert.throws(()=>rowControls(s,[3]),/active/);
  s.rows.pop();
  assert.throws(()=>rowControls(s,[1]),/bonuses/);
});

test('removal and restoration have different denominators, reject a failed control',async()=>{
  const s=fixture();
  const estimate=async (world,seconds,settings,helpers)=>new Map([['0',helpers.getRowBonuses().size===3?100:80]]);
  const report=await compareBonuses(s,[0,1],estimate);
  const rows=report.scenarios[0].comparisons;
  assert.deepEqual(rows.map(r=>r.seconds),[10,30,60]);
  assert.ok(Math.abs(rows[1].lossIfRemoved-0.20)<1e-8);
  assert.equal(rows[1].gainFromBonus,0.25);
  s.reference.damage++;
  await assert.rejects(compareBonuses(s,[0,1],estimate),/mismatch/);
});
