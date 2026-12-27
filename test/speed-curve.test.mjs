import {test} from 'node:test';
import assert from 'node:assert/strict';
import {speedCurve} from '../speed-curve.mjs';
import {speedVariant} from '../replay-worker.mjs';

const snapshot={reference:{damage:1000,dps:{a:33}},world:{
  itemInventory:{speed_up:4},units:{a:{id:'a',name:'A'},b:{id:'b',name:'B'}}},stats:{a:{speed:200}}};

test('compare dose sizes against the same control and check independent samples only for stable amounts',async()=>{
  const before=structuredClone(snapshot);
  const frames=[];
  const command=async({speedId,seconds,samples,amount,frames:check})=>{
    if (check) {
      frames.push(amount);
      const firstTen=Array(48).fill(amount===3?90:100);
      return {firstTen,results:Array(48).fill(amount?320:300)};
    }
    if (!speedId) return snapshot.reference;
    const fail=amount===1 && seconds===10 || amount===2 && samples===160 && seconds===60;
    return {damage:fail?990:1000+amount*10};
  };
  const {rows}=await speedCurve(snapshot,['A'],4,command);
  assert.deepEqual(frames,[undefined,3,4]);
  assert.deepEqual(rows.map(r=>r.passesFrames),[undefined,undefined,false,true]);
  assert.equal(rows[1].deltas.extended,-10);
  assert.equal(rows[3].gains.full,0.04);
  assert.equal(speedVariant(snapshot,'a',4).stats.a.speed,204);
  assert.deepEqual(snapshot,before);
});

test('refuse missing stock, invalid amounts, an ambiguous roster or an unmatched baseline',async()=>{
  for (const n of [0,-1,1.5,5,NaN,Infinity]) {
    assert.throws(()=>speedVariant(snapshot,'a',n));
    await assert.rejects(speedCurve(snapshot,['A'],n),/dose/);
  }
  for (const names of [[],['A','A'],['C']])
    await assert.rejects(speedCurve(snapshot,names,1),/distinct|ambiguous/);
  await assert.rejects(speedCurve(snapshot,['A'],1,async()=>({damage:1000,dps:{a:34}})),/mismatch/);
});
