import {gearTrials} from './gear-trial.mjs';

// Also serialized in the renderer. A forward-looking weapon does not
// authorize a dose or count as a clear. Match the native party, tier and
// both solo prices again at the last possible instant.
export function raidFitReady(change,proof,s,live) {
  const id=change?.unitId,r=proof?.rematch;
  const twenty=r?.won===7 && r.need===20;
  if (twenty && (!(r.independent>=r.expected && Number.isFinite(r.independent)) ||
      !['unitId','slot','from','to'].every(k=>r.change?.[k]===change?.[k]))) return false;
  if (!id || !(change.slot==='weapon' || (twenty && change.slot==='jewel')) ||
      !change.from || !change.to || change.to===change.from ||
      s.worn?.[id]?.[change.slot]!==change.from || (!twenty && (r?.won!==6 || r.need!==16)) ||
      !r.lead || s.rateCapped!==r.lead ||
      !(r.lower>=963/1024 && r.lower<=1 && r.expected>=.01 && Number.isFinite(r.expected)) ||
      !(proof.original>0 && proof.predicted>=proof.original*1.01 && Number.isFinite(proof.predicted)) ||
      !Array.isArray(r.members) || !r.members.includes(r.lead) || !Array.isArray(r.checks) ||
      r.checks.length<1 || r.checks.length>(twenty?4:3) || r.checks.length+r.members.length!==r.need ||
      !r.checks.some(q=>q?.id===id && q.best===r.best) ||
      !r.checks.every(q=>q?.id && q.rank>0 && q.rank===s.ranks?.[q.id] &&
        Number.isInteger(q.best) && q.best>=0 && q.best<10 && q.favoriteSeconds>=0 &&
        q.favoriteSeconds===(s.favoriteTimes?.[q.id]??0)) ||
      new Set([...r.members,...r.checks.map(q=>q.id)]).size!==r.need) return false;
  if (!live) return true;
  const {state,angel,price,stats}=live,sat=state.satellite,owner=state.equipment?.byUnit?.[id];
  if (!angel || !price || !stats || sat?.raid?.best!==r.won || sat.byUnit[r.lead]?.equipped!==10+r.won ||
      !owner || owner.pending || owner.equipped[change.slot]!==change.from ||
      ![change.from,change.to].every(key=>owner.items.some(x=>x.instanceId===key && x.ownerUnitId===id &&
        x.quality===6 && x.slot===change.slot && !x.locked && !x.legacy && !x.reforge?.pending && !x.autoSalvage))) return false;
  const next=angel(11+r.won),angels=new Set(Array.from({length:10},(_,i)=>angel(i+1)?.unitId));
  const members=Object.keys(sat.byUnit).filter(k=>!angels.has(k) && sat.byUnit[k].best===10 &&
    state.units[k]?.constellation>0).sort();
  if (!next?.rematch || next.members!==r.need || next.order!==11+r.won || !(next.total>0) ||
      angels.has(undefined) || angels.size!==10 || JSON.stringify(members)!==JSON.stringify(r.members) ||
      !r.checks.every(q=>!angels.has(q.id) && state.units[q.id]?.constellation===q.rank &&
        (sat.byUnit[q.id]?.best??0)===q.best && (sat.byUnit[q.id]?.equipped??0)===q.best)) return false;
  const equipped={...owner.equipped,[change.slot]:change.to},unit=state.units[id],base=stats(unit);
  const equipment={...state.equipment,byUnit:{...state.equipment.byUnit,[id]:{...owner,equipped}}};
  return Math.round(price(state,unit,base))===proof.original &&
    Math.round(price({...state,equipment},unit,base))===proof.predicted;
}

// A standing favorite may earn a minute during the parallel review.
// Withdraw the whole offer once, then rebuild from a new native control.
// A build change or takeover already invalidates the ordinary forecast.
export function staleRaidFit(offer,s,now) {
  const r=offer?.rematch;
  if (!r || !Array.isArray(r.checks) || !(now>=offer.at && now-offer.at<=110000) ||
      s.paused || s.focused || s.view!=='home' || s.mode!=='normal' || s.fever?.running || s.fever?.ready ||
      s.invites?.length || s.rateCapped!==r.lead ||
      ['epoch','formation','equipped','progress'].some(k=>s[k]===undefined || s[k]!==offer[k])) return;
  for (const q of r.checks) {
    for (const [field,from,to] of [['rank',q.rank,s.ranks?.[q.id]],
      ['favoriteSeconds',q.favoriteSeconds,s.favoriteTimes?.[q.id]]]) {
      if (Number.isSafeInteger(from) && from>=0 && Number.isSafeInteger(to) && to>from)
        return {field,from,to};
    }
  }
}

// A different Q6 weapon can qualify an ally without taking the
// leader's speed stock. Charge the benefit only after a real solo.
export function canFitWeapon(offer,s,now,trial,previous) {
  const q=offer?.qualification,first=q?.checks?.[0],c=offer?.change;
  const future=!!offer?.rematch;
  const reviewed=future ? !q && raidFitReady(c,offer,s) :
    q?.accepted && q.samples===512 && first?.id===offer.id && first.native>=q.goal && offer.median>=q.goal &&
    first.clears?.length===2 && first.clears.every(n=>n===256) &&
    offer.clears?.length===2 && offer.clears.every(n=>n===1024);
  const paired=offer?.rematch?.won===7;
  return !!(c && c.unitId===offer.id && (c.slot==='weapon' || (paired && c.slot==='jewel')) &&
    c.from && c.to && c.to!==c.from && s.worn?.[offer.id]?.[c.slot]===c.from && offer.before>0 && offer.after>=offer.before &&
    Number.isFinite(offer.after) && offer.personal>=.01 && Number.isFinite(offer.personal) &&
    reviewed &&
    s.phase==='result' && s.mode==='normal' && s.view==='home' && s.resultLeft>=7 &&
    !s.focused && !s.paused && !s.skillActive && !s.invites.length && !s.angelReady &&
    !s.fever.running && !s.fever.ready && s.fever.charge<1650 &&
    !s.waiting?.some(([,sec])=>sec<=40) && now>=offer.at && now-offer.at<=110000 &&
    // Unrelated members level up on almost every ordinary settlement.
    // Keep the individual solo controls and reprice the whole team live.
    (future || (Array.isArray(q.checks) && q.checks.every(c=>c?.id && offer.ranks?.[c.id]>0 &&
      offer.ranks[c.id]===s.ranks?.[c.id]))) &&
    ['epoch','formation','progress','equipped'].every(k=>s[k]!==undefined && s[k]===offer[k]) &&
    !gearTrials(trial).some(t=>t.status==='pending' || (t.status==='active' && t.change.unitId===c.unitId)) &&
    !previous?.pending && (!previous || now-previous.at>=3600000 ||
      (future && previous.verified && previous.fitted && now-previous.at>=60000 &&
        !previous.fitted.includes(offer.id) && !previous.fitted.includes(JSON.stringify([offer.id,c.slot])))));
}

export async function fitWeapon(api,s,offer,now,trial,previous,persist,stopped) {
  if (!api.canWear || !canFitWeapon(offer,s,now,trial,previous) || stopped()) return;
  const {id,name,change,qualification}=offer;
  const defer=reason=>({event:'qualification-gear-deferred',id,name,reason});
  const valid=end=>!stopped() && !end.paused && !end.focused && !end.skillActive &&
    !end.invites.length && !end.fever.running && !end.fever.ready && end.resultLeft>=2 &&
    ['epoch','formation','equipped','progress','levels','gear','phase','endTick','view','mode']
      .every(k=>end[k]===s[k]);
  const values=[];
  for (const candidate of [null,change]) {
    const quote=await api.simulate([],24,null,null,30,candidate,s.favoriteTimes,s.endTick);
    const own=quote?.units?.find(u=>u.id===id)?.dps;
    if (quote?.epoch!==s.epoch || !(own>0 && quote.damage>0) ||
        !Number.isFinite(own+quote.damage) || !valid(await api.read())) return defer('interrupted');
    values.push({own,damage:quote.damage});
  }
  const [base,next]=values;
  if (next.damage<base.damage || next.own<base.own*1.01) return defer('live comparison');
  const {epoch,formation,equipped,progress,levels,gear,endTick}=s;
  const guard={epoch,formation,equipped,progress,levels,gear,endTick,reviewedSix:true,
    ...(offer.rematch ? {raid:{rematch:offer.rematch,original:offer.original,predicted:offer.predicted}} :
      {qualify:qualification.checks[0].native})};
  // One owner can improve both slots. Suppress repeats of the same
  // slot, retaining the owner-wide cooldown for old weapon-only plans.
  const key=offer.rematch?.won===7 ? JSON.stringify([id,change.slot]) : id;
  const fitted=offer.rematch ? [...(previous?.fitted??[]),key] : undefined;
  const record={id,name,epoch,change,values,at:now,...(fitted?{fitted}:{})};
  persist({...record,pending:true});
  const worn=!stopped() && await api.wear(change,guard);
  const end=await api.read();
  const verified=worn===true && end.epoch===epoch && end.worn?.[id]?.[change.slot]===change.to &&
    end.equipped!==equipped;
  // A lost or ambiguous reply leaves the hold on disk. Never repeat it.
  const result={...record,verified,pending:!verified && worn!==false};
  persist(result);
  return {event:'qualification-gear-fit',...result};
}
