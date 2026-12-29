import {gearTrials} from './gear-trial.mjs';

// A different Q6 weapon can qualify an ally without taking the
// leader's speed stock. Charge the benefit only after a real solo.
export function canFitWeapon(offer,s,now,trial,previous) {
  const q=offer?.qualification,first=q?.checks?.[0],c=offer?.change;
  return !!(c && c.unitId===offer.id && c.slot==='weapon' && c.from && c.to && c.to!==c.from &&
    s.worn?.[offer.id]?.weapon===c.from && offer.before>0 && offer.after>=offer.before &&
    Number.isFinite(offer.after) && offer.personal>=.01 && Number.isFinite(offer.personal) &&
    q?.accepted && q.samples===512 && first?.id===offer.id && first.native>=q.goal && offer.median>=q.goal &&
    first.clears?.length===2 && first.clears.every(n=>n===256) &&
    offer.clears?.length===2 && offer.clears.every(n=>n===1024) &&
    s.phase==='result' && s.mode==='normal' && s.view==='home' && s.resultLeft>=7 &&
    !s.focused && !s.paused && !s.skillActive && !s.invites.length && !s.angelReady &&
    !s.fever.running && !s.fever.ready && s.fever.charge<1650 &&
    !s.waiting?.some(([,sec])=>sec<=40) && now>=offer.at && now-offer.at<=110000 &&
    // Unrelated members level up on almost every ordinary settlement.
    // Keep the individual solo controls and reprice the whole team live.
    Array.isArray(q.checks) && q.checks.every(c=>c?.id && offer.ranks?.[c.id]>0 &&
      offer.ranks[c.id]===s.ranks?.[c.id]) &&
    ['epoch','formation','progress','equipped'].every(k=>s[k]!==undefined && s[k]===offer[k]) &&
    !gearTrials(trial).some(t=>t.status==='pending' || (t.status==='active' && t.change.unitId===c.unitId)) &&
    !previous?.pending && (!previous || now-previous.at>=3600000));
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
    qualify:qualification.checks[0].native};
  const record={id,name,epoch,change,values,at:now};
  persist({...record,pending:true});
  const worn=!stopped() && await api.wear(change,guard);
  const end=await api.read();
  const verified=worn===true && end.epoch===epoch && end.worn?.[id]?.weapon===change.to &&
    end.equipped!==equipped;
  // A lost or ambiguous reply leaves the hold on disk. Never repeat it.
  const result={...record,verified,pending:!verified && worn!==false};
  persist(result);
  return {event:'qualification-gear-fit',...result};
}
