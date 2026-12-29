import test from 'node:test';
import assert from 'node:assert/strict';
import {bagPlan,auditBag} from '../bag-audit.mjs';

function example(n=224) {
  const list=Array.from({length:n},(_,i)=>({instanceId:String(i),slot:'weapon',quality:4,ownerUnitId:'a',
    baseType:'haste',source:'battle',createdAt:i,score:i}));
  const owner={items:list.slice(0,192),inbox:list.slice(192),sets:[null],equipped:{weapon:'111'},suspended:16};
  const all=({byUnit},id)=>byUnit[id]?[...byUnit[id].items,...byUnit[id].inbox]:[];
  const e={
    getEquipmentItems:all,createEquipmentState:()=>({byUnit:{}}),
    equipmentFreeSpace:(s,id)=>Math.max(0,224-all(s,id).length),
    equipmentDominates:(a,b)=>a.score>=b.score,
    bulkSalvageCandidates:(s,[id])=>all(s,id).map(item=>({item})),
    salvageEquipment(s,id,ids){
      const kept=all(s,id).filter(i=>!ids.includes(i.instanceId));
      Object.assign(s.byUnit[id],{items:kept.slice(0,192),inbox:kept.slice(192)});
      return {ids,count:ids.length,mana:ids.length*5,crystals:0};
    }
  };
  return {owner,e};
}

test('rehearsal drains an overflowing inbox without changing originals, each witness survives',()=>{
  for (const n of [220,224,225]) {
    const {owner,e}=example(n),before=structuredClone(owner);
    const plan=bagPlan(e,'a',owner),report=auditBag(e,'a',owner);
    assert.equal(report.simulated,n-192);
    assert.equal(report.freeAfter,32);
    assert.ok(plan.witnesses.every(k=>!plan.ids.includes(k)));
    assert.deepEqual(before,owner);
  }
});

test('reject protected, special, saved, unidentified and non-strict alternatives',()=>{
  const {owner,e}=example();
  const exclusions=[{locked:true},{quality:5},{quality:6},{legacy:true},{reforge:{}},
    {signature:0},{specialEffect:'x'},{secondSpecialEffect:'x'},{extraSpecialEffects:['x']},
    {firstSpecial:true},{source:'reel'},{baseType:'other'},{slot:'jewel'},{score:223}];
  exclusions.forEach((diff,i)=>Object.assign(owner.items[i],diff));
  owner.sets=[null,{weapon:'14',jewel:'15'}];
  owner.equipped.weapon='16';
  const plan=bagPlan(e,'a',owner);
  assert.ok(plan.ids.every(k=>Number(k)>16));
  assert.equal(plan.ids.length,32);
  const other=example(219);
  assert.equal(bagPlan(e,'a',other.owner),undefined);
  for (const diff of [{pending:{}},{sets:null},{items:[...owner.items,owner.items[0]]}])
    assert.equal(bagPlan(e,'a',{...owner,...diff}),undefined);
  for (const diff of [{reforge:{pending:true}},{autoSalvage:true},{ownerUnitId:'other'}]) {
    const {e,owner}=example();
    Object.assign(owner.items[0],diff);
    assert.equal(bagPlan(e,'a',owner),undefined);
  }
});

test('stop a rehearsal if an unrelated item or a saved set changes',()=>{
  const {e,owner}=example(),salvage=e.salvageEquipment;
  e.salvageEquipment=(s,id,ids)=>{
    const receipt=salvage(s,id,ids);
    s.byUnit[id].sets=[];
    return receipt;
  };
  assert.throws(()=>auditBag(e,'a',owner),/Unexpected bag/);
  assert.deepEqual(owner.sets,[null]);
});
