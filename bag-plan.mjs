// Each proposed removal has a strictly stronger, retained witness.
// The collection screen's own protection omits references in saved sets.
export function bagPlan(e,id,owner,reportOnly=false) {
  if (!id || !Array.isArray(owner?.items) || !Array.isArray(owner.inbox) ||
      !Array.isArray(owner.sets) || !owner.equipped || owner.pending) return;
  const state={byUnit:{[id]:owner}};
  const all=e.getEquipmentItems(state,id);
  const cap=e.equipmentFreeSpace(state,id);
  if (!Number.isSafeInteger(cap) || cap<0 || (cap>4 && reportOnly!==true) ||
      all.some(i=>!i?.instanceId || i.ownerUnitId!==id || i.autoSalvage || i.reforge?.pending) ||
      new Set(all.map(i=>i.instanceId)).size!==all.length) return;
  const saved=new Set(owner.sets.flatMap(set=>[set?.weapon,set?.jewel]));
  // The native comparator adds repeated stats together. For a single
  // effect, also compare the main roll and each affix separately.
  const effects={weapon:['echo','heavy','fierce','flurry','rally','prism'],
    jewel:['amplify','concentrate','extend','sustain','quickcast','chorus']};
  const roll=r=>typeof r?.stat==='string' && r.stat.length>0 && Number.isFinite(r.value) && r.value>=0;
  const single=i=>{
    const p=i.effectParameters;
    return effects[i.slot]?.includes(i.specialEffect) && i.firstSpecial===false &&
      i.source==='battle' && !i.legacy && i.legacyBonuses==null && !i.reforge && i.signature==null &&
      i.secondSpecialEffect==null && !Object.keys(i.secondEffectParameters??{}).length &&
      Array.isArray(i.extraSpecialEffects) && !i.extraSpecialEffects.length &&
      Number.isFinite(p?.value) && p.value>0 && (p.target==null || (typeof p.target==='string' && p.target.length>0)) &&
      Object.keys(p).every(k=>k==='value' || k==='target') &&
      roll(i.baseRoll) && Array.isArray(i.affixes) && i.affixes.every(roll);
  };
  const ordered=i=>[i.baseRoll,...i.affixes.toSorted((a,b)=>a.stat.localeCompare(b.stat)||a.value-b.value)];
  const covers=(a,b)=>{
    if (!b.specialEffect) return !a.specialEffect && !a.secondSpecialEffect && !a.extraSpecialEffects?.length;
    if (!single(a) || !single(b) || a.specialEffect!==b.specialEffect ||
        (a.effectParameters.target??null)!==(b.effectParameters.target??null) ||
        a.effectParameters.value<b.effectParameters.value || a.affixes.length!==b.affixes.length) return false;
    const rolls=ordered(a),prior=ordered(b);
    return prior.every((r,i)=>rolls[i].stat===r.stat && rolls[i].value>=r.value) &&
      (a.effectParameters.value>b.effectParameters.value || prior.some((r,i)=>rolls[i].value>r.value));
  };
  // Remove exactly one positive roll from a copy of the retained
  // item. Its extra stat cannot cover a deficit or break a tie.
  const stats={weapon:['attack','speed','critRate','critMult'],jewel:['proc','potency','duration']};
  const plain=i=>!i.specialEffect && !i.secondSpecialEffect && !i.extraSpecialEffects?.length &&
    !i.legacy && i.legacyBonuses==null && !i.firstSpecial && !i.reforge && i.signature==null &&
    i.source==='battle' && !Object.keys(i.secondEffectParameters??{}).length &&
    (i.effectParameters?.value??0)===0 && i.effectParameters?.target==null;
  const native=(a,b)=>covers(a,b) && e.equipmentDominates(a,b) && !e.equipmentDominates(b,a);
  const stronger=(a,b)=>{
    if (a===b || a.slot!==b.slot || a.baseType!==b.baseType || !(a.quality>=b.quality)) return false;
    const n=a.affixes?.length,m=b.affixes?.length;
    if (n===m) return native(a,b);
    if (n!==m+1 || !a.baseType || !Number.isSafeInteger(a.quality) || a.quality>6 ||
        ![a,b].every(i=>Array.isArray(i.affixes) && roll(i.baseRoll) &&
          i.affixes.every(r=>roll(r) && stats[i.slot].includes(r.stat))) ||
        !(b.specialEffect ? single(a) && single(b) : plain(a) && plain(b))) return false;
    const prior=ordered(b);
    return a.affixes.some((extra,index)=>{
      // If a stat repeats, discard its strongest surplus roll. An
      // ambiguous extra cannot manufacture a strict improvement.
      if (!(extra.value>0) || a.affixes.some(r=>r.stat===extra.stat && r.value>extra.value)) return false;
      const reduced={...a,affixes:a.affixes.toSpliced(index,1)},rolls=ordered(reduced);
      return prior.every((r,i)=>rolls[i].stat===r.stat && rolls[i].value>=r.value) &&
        prior.some((r,i)=>rolls[i].value>r.value) && native(reduced,b);
    });
  };
  const pool=e.bulkSalvageCandidates(state,[id],[1,2,3,4,5]).map(x=>x.item)
    .filter(i=>Number.isInteger(i.quality) && i.quality>=1 && i.quality<=5 &&
      ['weapon','jewel'].includes(i.slot) && !saved.has(i.instanceId) && !i.locked && !i.legacy && !i.reforge &&
      i.source==='battle' && (i.specialEffect==null || (i.quality<=4 && single(i))) && !i.secondSpecialEffect &&
      !i.extraSpecialEffects?.length && i.signature==null && !i.firstSpecial &&
      !Object.values(owner.equipped).includes(i.instanceId));
  const pairs=new Map();
  for (const item of pool) {
    const better=all.find(k=>stronger(k,item));
    if (better) pairs.set(item.instanceId,better.instanceId);
  }
  // One extra roll is not transitive. Require a direct replacement
  // outside the whole eligible pool, even if only a subset will go.
  const byId=new Map(all.map(i=>[i.instanceId,i]));
  for (const [key,to] of pairs) {
    if (!pairs.has(to)) continue;
    const retained=all.find(i=>!pairs.has(i.instanceId) && stronger(i,byId.get(key)));
    if (retained) pairs.set(key,retained.instanceId);
    else pairs.delete(key);
  }
  // Signed overflow matters when a signature entered a full inbox.
  const total=e.equipmentFreeSpace({byUnit:{}},id);
  if (!Number.isSafeInteger(total) || total<32 || cap!==Math.max(0,total-all.length)) return;
  const fallback=pool.filter(i=>i.quality===5);
  const coveredQ5=fallback.filter(i=>pairs.has(i.instanceId)).length;
  const singles=pool.filter(i=>i.specialEffect);
  const coveredSingle=singles.filter(i=>pairs.has(i.instanceId)).length;
  const coveredLow=pairs.size-coveredQ5-coveredSingle;
  // A target report never returns item IDs or a committable plan, even
  // under pressure. New drops can change both the count and dominance.
  if (reportOnly===true) {
    const high=all.filter(i=>i.quality>=5).length;
    const ordinary=pool.length-fallback.length-singles.length;
    return {used:all.length,free:cap,high,protectedOrOther:all.length-high-ordinary-singles.length,
      single:singles.length,coveredSingle,
      ordinary,covered:coveredLow,uncovered:ordinary-coveredLow,ordinaryQ5:fallback.length,coveredQ5,
      spaceUpperBound:Math.max(0,total-all.length+pairs.size)};
  }
  const need=32+all.length-total;
  if (need<=0) return;
  // Ordinary Q1–4, ordinary Q5, then single-effect Q1–4 only.
  const ids=pool.filter(i=>pairs.has(i.instanceId))
    .sort((a,b)=>Number(!!a.specialEffect)-Number(!!b.specialEffect) ||
      a.quality-b.quality || a.createdAt-b.createdAt)
    .slice(0,need).map(i=>i.instanceId);
  const removed=new Set(ids);
  const witnesses=ids.map(k=>all.find(i=>!removed.has(i.instanceId) && stronger(i,byId.get(k)))?.instanceId);
  if (witnesses.some((k,index)=>{
    const a=byId.get(k),b=byId.get(ids[index]);
    return !a || removed.has(k) || !stronger(a,b);
  })) throw Error('No retained witness');
  const extraCount=witnesses.filter((k,i)=>byId.get(k).affixes?.length!==byId.get(ids[i]).affixes?.length).length;
  const q5=Math.min(coveredQ5,Math.max(0,ids.length-coveredLow));
  const singleCount=Math.max(0,ids.length-coveredLow-q5);
  return {id,used:all.length,free:cap,suspended:owner.suspended,eligible:pairs.size,
    coveredLow,coveredQ5,coveredSingle,q5,singleCount,extraCount,ids,witnesses};
}

export function bagWindow(s,target) {
  // An almost full tracked bag can lose drops throughout six FEVER
  // battles. Keep at least twelve charge seconds before activation.
  const free=target && s.collection?.bags?.[target]?.free;
  const urgent=target && Number.isSafeInteger(free) && free>=0 && free<=4 &&
    (s.collection.starId===target || s.collection.huntIds?.includes(target));
  return !s.paused && !s.focused && !s.skillActive && !s.fever.running && !s.fever.ready &&
    s.fever.charge<(urgent?1788:1750) && s.view==='home' && s.mode==='normal' && s.phase==='result' &&
    s.resultLeft>=3 && !s.invites.length && !s.waiting?.some(([,n])=>n<=40);
}

// Runs twice in the game. A proposal is read-only. Only the identical,
// locally journalled plan may reach the UI's original mutation callbacks.
export async function bagStep(state,e,req,planFor,allowed) {
  const current=()=>{
    const s=this.snapshot();
    return allowed(s,req.target) && s.epoch===req.epoch && s.endTick===req.endTick && s;
  };
  const s=current();
  if (!s) return null;
  const eq=state.equipment;
  const priority=id=>id===s.collection.starId?2:s.collection.huntIds.includes(id)?1:0;
  let soon=false;
  const unit=Object.values(state.units).filter(u=>{
    if (!(u.constellation>0) || !eq.byUnit[u.id] || req.skip.includes(u.id)) return false;
    if (req.target && (u.id!==req.target || !priority(u.id))) return false;
    const free=e.equipmentFreeSpace(eq,u.id);
    if (free>4 && free<=10) soon=true;
    return free<=4;
  })
    .sort((a,b)=>priority(b.id)-priority(a.id) || eq.byUnit[b.id].suspended-eq.byUnit[a.id].suspended)[0];
  if (!unit) return soon && !req.commit?{soon:true}:null;
  const {id,name}=unit,owner=eq.byUnit[id];
  // Long-lived Q6 trials need room for new drops too. Both the equipped
  // and the rollback item must still be unambiguously above the cutoff.
  for (const c of req.protect??[]) if (c.unitId===id) {
    if (c.quality!==6 || owner.equipped?.[c.slot]!==c.to || c.from===c.to ||
        ![c.from,c.to].every(k=>owner.items.filter(i=>i.instanceId===k && i.quality===6 &&
          i.slot===c.slot && i.ownerUnitId===id).length===1)) return req.commit?null:{id,name,blocked:true};
  }
  const plan=planFor(e,id,owner);
  if (!plan?.ids.length) return req.commit?null:{id,name,blocked:true};
  const {ids,witnesses,used}=plan;
  const same=(x,y)=>JSON.stringify(x)===JSON.stringify(y);
  if (req.commit && !same(plan,req.commit)) return null;
  const items=e.getEquipmentItems(eq,id),drop=new Set(ids);
  const expected=items.filter(i=>!drop.has(i.instanceId));
  const byId=new Map(items.map(i=>[i.instanceId,i]));
  const qualities=ids.map(k=>byId.get(k)?.quality);
  const low=Math.min(plan.coveredLow,ids.length);
  const ordinary=low+Math.min(plan.coveredQ5,ids.length-low);
  if (![plan.coveredLow,plan.coveredQ5,plan.coveredSingle].every(n=>Number.isSafeInteger(n) && n>=0) ||
      plan.q5!==ordinary-low || plan.singleCount!==ids.length-ordinary || plan.singleCount>plan.coveredSingle ||
      qualities.some((q,i)=>!Number.isInteger(q) || (i>=ordinary)!==!!byId.get(ids[i]).specialEffect ||
        (i>=low && i<ordinary ? q!==5 : q<1 || q>4)))
    throw Error('Unexpected bag tiers');
  const trial=structuredClone({byUnit:{[id]:owner},ledger:eq.ledger,reforgeCrystals:eq.reforgeCrystals});
  const preview=e.salvageEquipment(trial,id,ids);
  const freeAfter=e.equipmentFreeSpace(trial,id);
  const left=trial.byUnit[id],mana=preview.mana;
  if (drop.size!==ids.length || preview.count!==ids.length || preview.crystals!==0 || (preview.passed??0)!==0 ||
      !Number.isSafeInteger(mana) || mana<=0 || !same(preview.ids.toSorted(),ids.toSorted()) ||
      !same(e.getEquipmentItems(trial,id),expected) || witnesses.some(w=>!expected.some(i=>i.instanceId===w)) ||
      !same(left.sets,owner.sets) || !same(left.equipped,owner.equipped) ||
      trial.ledger.salvaged!==eq.ledger.salvaged+ids.length || trial.ledger.mana!==eq.ledger.mana+mana ||
      freeAfter<plan.free || freeAfter>32 || used!==expected.length+ids.length) throw Error('Unsafe bag rehearsal');
  const credit=e.collectionManaAmount(mana,state);
  let level=unit.constellation,balance=unit.mana+credit;
  if (!Number.isSafeInteger(level) || !Number.isSafeInteger(e.MAX_LEVEL) || level>e.MAX_LEVEL ||
      !Number.isFinite(balance) || !(credit>0)) throw Error('Unexpected mana input');
  while (level<e.MAX_LEVEL && balance>=e.getManaRequirement(level))
    balance-=e.getManaRequirement(level++);
  // With Asterism, depositMana keeps the entire balance at the
  // summit, even when this credit reaches the cap for the first time.
  if (level===e.MAX_LEVEL) {
    if (state.asterism==null) balance=e.getManaRequirement(level);
    else if (state.asterism.version!==1 || !Number.isFinite(balance)) return null;
  }
  if (req.steady && level!==unit.constellation) return req.commit?null:{id,name,wouldLevel:true};
  const summary={id,name,count:ids.length,used,freeAfter,baseMana:mana,credit,level,
    highest:Math.max(...qualities),extraCount:plan.extraCount,q5:plan.q5,singleCount:plan.singleCount,suspended:owner.suspended};
  if (!req.commit) return {plan,summary};
  if (!same(summary,req.summary) || !current()) return null;

  const receipt=e.salvageEquipment(eq,id,ids);
  e.addMana(unit,receipt.mana);
  e.onChange();
  const matches=()=>same(eq.byUnit[id],left) && same(eq.ledger,trial.ledger) &&
    eq.reforgeCrystals===trial.reforgeCrystals && e.equipmentFreeSpace(eq,id)===freeAfter &&
    unit.constellation===level && unit.mana===balance;
  const after=req.steady?this.snapshot():null;
  const unchanged=!req.steady || ['formation','equipped','progress','levels'].every(k=>after[k]===s[k]);
  const exact=same(receipt,preview) && matches() && unchanged;
  const saved=await e.save();
  return {...summary,saved,verified:saved===true && exact && matches()};
}
