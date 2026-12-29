import {pathToFileURL} from 'node:url';
import {attach} from './game.mjs';
import {bind} from './renderer.mjs';
import {loadEstimator} from './replay.mjs';

// Each proposed removal has a strictly stronger, retained witness.
// The collection screen's own protection omits references in saved sets.
export function bagPlan(e,id,owner) {
  if (!id || !Array.isArray(owner?.items) || !Array.isArray(owner.inbox) ||
      !Array.isArray(owner.sets) || !owner.equipped || owner.pending) return;
  const state={byUnit:{[id]:owner}};
  const all=e.getEquipmentItems(state,id);
  const cap=e.equipmentFreeSpace(state,id);
  if (!Number.isSafeInteger(cap) || cap<0 || cap>4 ||
      all.some(i=>!i?.instanceId || i.ownerUnitId!==id || i.autoSalvage || i.reforge?.pending) ||
      new Set(all.map(i=>i.instanceId)).size!==all.length) return;
  const saved=new Set(owner.sets.flatMap(set=>[set?.weapon,set?.jewel]));
  const pool=e.bulkSalvageCandidates(state,[id],[1,2,3,4]).map(x=>x.item)
    .filter(i=>Number.isInteger(i.quality) && i.quality>=1 && i.quality<=4 &&
      ['weapon','jewel'].includes(i.slot) && !saved.has(i.instanceId) && !i.locked && !i.legacy && !i.reforge &&
      i.source==='battle' && !i.specialEffect && !i.secondSpecialEffect &&
      !i.extraSpecialEffects?.length && i.signature==null && !i.firstSpecial &&
      !Object.values(owner.equipped).includes(i.instanceId));
  const pairs=new Map();
  for (const item of pool) {
    const better=all.find(k=>k!==item && k.slot===item.slot && k.quality>=item.quality &&
      k.baseType===item.baseType && e.equipmentDominates(k,item) && !e.equipmentDominates(item,k));
    if (better) pairs.set(item.instanceId,better.instanceId);
  }
  // Signed overflow matters when a signature entered a full inbox.
  const total=e.equipmentFreeSpace({byUnit:{}},id);
  if (!Number.isSafeInteger(total) || total<32 || cap!==Math.max(0,total-all.length)) return;
  const need=32+all.length-total;
  if (need<=0) return;
  const ids=pool.filter(i=>pairs.has(i.instanceId))
    .sort((a,b)=>a.quality-b.quality || a.createdAt-b.createdAt)
    .slice(0,need).map(i=>i.instanceId);
  const removed=new Set(ids);
  const witnesses=ids.map(k=>{
    let to=pairs.get(k);
    for (let n=0;removed.has(to) && n<ids.length;n++) to=pairs.get(to);
    return to;
  });
  const byId=new Map(all.map(i=>[i.instanceId,i]));
  if (witnesses.some((k,index)=>{
    const a=byId.get(k),b=byId.get(ids[index]);
    return !a || removed.has(k) || !e.equipmentDominates(a,b) || e.equipmentDominates(b,a);
  })) throw Error('No retained witness');
  return {id,used:all.length,free:cap,suspended:owner.suspended,eligible:pairs.size,ids,witnesses};
}

// Only ever run the full mutation on a private rehearsal copy here.
export function auditBag(e,id,owner) {
  const plan=bagPlan(e,id,owner);
  if (!plan) return;
  const {ids,witnesses,...report}=plan;
  const state=e.createEquipmentState();
  state.byUnit[id]=structuredClone(owner);
  const all=e.getEquipmentItems(state,id),expected=all.filter(i=>!ids.includes(i.instanceId));
  const receipt=e.salvageEquipment(state,id,ids);
  const left=e.getEquipmentItems(state,id);
  const same=(x,y)=>JSON.stringify(x)===JSON.stringify(y);
  if (receipt.count!==ids.length || receipt.crystals!==0 ||
      !same(receipt.ids.toSorted(),ids.toSorted()) || !same(left,expected) ||
      !same(state.byUnit[id].equipped,owner.equipped) || !same(state.byUnit[id].sets,owner.sets) ||
      witnesses.some(k=>!left.some(i=>i.instanceId===k))) throw Error('Unexpected bag rehearsal');
  return {...report,simulated:receipt.count,freeAfter:e.equipmentFreeSpace(state,id),baseMana:receipt.mana};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const {cdp}=await attach();
  let bags;
  try { bags=await (await bind(cdp)).fullBags(); }
  finally { cdp.close(); }
  if (!bags) throw Error('Need unattended normal play');
  const {equipment}=await loadEstimator({collection:true});
  console.table(bags.map(({id,name,owner})=>({name,...auditBag(equipment,id,owner)})));
}
