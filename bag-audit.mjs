import {pathToFileURL} from 'node:url';
import {attach} from './game.mjs';
import {bind} from './renderer.mjs';
import {loadEstimator} from './replay.mjs';

import {bagPlan} from './bag-plan.mjs';
export {bagPlan};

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
  const targets=process.argv.includes('--targets');
  const {cdp}=await attach();
  let bags;
  try { bags=await (await bind(cdp)).fullBags(targets); }
  finally { cdp.close(); }
  if (!bags) throw Error('Need unattended normal play');
  const {equipment}=await loadEstimator({collection:true});
  console.table(bags.map(({id,name,owner})=>({name,...(targets?
    bagPlan(equipment,id,owner,true)??{unavailable:true}:auditBag(equipment,id,owner))})));
}
