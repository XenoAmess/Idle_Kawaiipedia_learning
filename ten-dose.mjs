import {expansionSize,lateSize} from './raid-plan.mjs';

// Convert a fully repriced route into a bounded, single-use proposal.
// Rate can accumulate early. Divert power only when deferring the
// entire stack would require more packs than the remaining rate deficit.
export function tenTrainingPlan(snapshot,quote) {
  const {world:w,rateCapped:lead}=snapshot,sat=w.satellite;
  const won=sat?.raid?.best,extra=expansionSize(won),need=extra || lateSize(won);
  if (extra && quote?.expansion!==true) return;
  if (!lead || !need || !quote?.passes || quote.projectedSeven ||
      (quote.won??4)!==won || (quote.need??10)!==need ||
      quote.base!==snapshot.reference?.damage || !Number.isSafeInteger(quote.cost?.rate) || quote.cost.rate<0 ||
      quote.cost.speed!==0 || !Array.isArray(quote.offers) ||
      quote.offers.length!==quote.allies?.length) return;
  if (need>=20 && (!(quote.primary>=.01 && quote.independent>=.01 && quote.expected>=.01) ||
      !Array.isArray(quote.members) || !quote.members.includes(lead) || !(quote.hp>0) ||
      quote.offers.length+quote.members.length!==need)) return;
  const picks=[];
  for(const [i,offer] of quote.offers.entries()) {
    const owners=Object.values(w.units).filter(u=>u.name===offer.name && u.constellation>0);
    const u=owners[0],ally=quote.allies[i];
    if (offer.weapon || offer.outfit || owners.length!==1 || ally.name!==offer.name || !u.permanentItemUses) return;
    const best=sat.byUnit[u.id]?.best??0;
    if ((sat.byUnit[u.id]?.equipped??0)!==best) return;
    picks.push({...offer,id:u.id,best,rank:u.constellation,favoriteSeconds:u.favoriteSeconds,
      used:{...u.permanentItemUses},steps:ally.steps});
  }
  const {base,alternative,upgraded,expected,cost}=quote;
  // Prefer an ally whose only remaining cost is otherwise surplus chance.
  picks.sort((a,b)=>Number(b.rate>0)-Number(a.rate>0) || (a.attack+a.mult)-(b.attack+b.mult) || a.rate-b.rate);
  return {need,won,lead,rank:w.units[lead].constellation,picks,
    members:quote.members,base,alternative,upgraded,expected,cost,hp:quote.hp};
}

// Shared by the local planner and the live renderer. Keep self-contained.
export function tenTrainingDose(proof,s,item,now,spent={},report,live) {
  const p=proof?.plan;
  const extra=(p?.won===8 && p.need===25) || (p?.won===9 && p.need===30);
  const large=extra || (p?.won===7 && p.need===20);
  if (extra && (item!=='crit_rate_up' || !s?.well || s.stage20Pack!==false ||
      s.supply20!==false || s.raidBest!==p.won || s.surplusCarry!==p.lead)) return;
  if (!p || !(large || (p.won===4 && p.need===10) || (p.won===5 && p.need===13) ||
      (p.won===6 && p.need===16)) || !['crit_rate_up','attack_up','crit_mult_up'].includes(item) || !s ||
      s.paused || s.focused || s.mode!=='normal' || s.view!=='home' || s.phase!=='result' ||
      s.skillActive || !(s.resultLeft>=4) || s.fever?.running || s.fever?.ready || s.invites?.length ||
      !Number.isSafeInteger(proof.at) || !(now>=proof.at && now-proof.at<120000) ||
      proof.epoch!==s.epoch || ['formation','progress','equipped'].some(k=>!s[k] || proof[k]!==s[k]) ||
      proof.revision!==s.collection?.revision || proof.star!==s.collection?.starRevision ||
      !(p.rank>0 && s.ranks?.[p.lead]===p.rank) || s.rateCapped!==p.lead ||
      !(p.base>0 && p.alternative>=p.base && p.upgraded>p.alternative && Number.isFinite(p.upgraded)) ||
      !(p.hp>0) || !Array.isArray(p.members) || !p.members.includes(p.lead) ||
      !Array.isArray(p.picks) || p.picks.length<1 || p.picks.length>(extra?5:large?4:3) ||
      p.picks.length+p.members.length!==p.need || new Set([...p.members,...p.picks.map(t=>t?.id)]).size!==p.need) return;
  const stock=s.items?.[item];
  if (!Number.isSafeInteger(stock) || stock<1) return;
  let loss=0,rate=0,attack=0,mult=0;
  for (const q of p.picks) {
    if (!q?.id || q.weapon || q.outfit || !q.used || !(q.rank>0 && s.ranks[q.id]===q.rank) ||
        (q.favoriteSeconds??0)!==(s.favoriteTimes?.[q.id]??0) ||
        !Number.isInteger(q.best) || q.best<0 || q.best>=10 ||
        ![q.rate,q.attack,q.mult,q.used.crit_rate_up,q.used.attack_up,q.used.crit_mult_up,q.used.speed_up]
          .every(n=>Number.isSafeInteger(n) && n>=0) ||
        q.speed!==0 || !Array.isArray(q.steps) || ![1,2].includes(q.steps.length)) return;
    for (const [i,step] of q.steps.entries()) {
      if (step?.tier!==11-q.steps.length+i || step.tier<=q.best ||
          !Number.isFinite(step.native) || !(step.native>0) || !Array.isArray(step.hits) ||
          step.hits.length!==4 || !step.hits.every(n=>Number.isInteger(n)&&n>=963&&n<=1024)) return;
      if (large && (!Array.isArray(step.holdout) || step.holdout.length!==8 ||
          !step.holdout.every(n=>Number.isInteger(n) && n>=963 && n<=1024))) return;
      const worst=Math.min(...step.hits,...(large?step.holdout:[]))/1024;
      if (large && step.lower!==worst) return;
      loss+=1-worst;
    }
    if (large && q.rate+(spent.crit_rate_up?.[q.id]??0)>2500) return;
    attack+=q.attack;
    mult+=q.mult;
    rate+=q.rate;
  }
  const expected=(p.base+(1-loss)*(p.upgraded-p.base))/p.alternative-1;
  if (!(expected>=.01 && Math.abs(expected-p.expected)<1e-12) ||
      p.cost?.rate!==rate || p.cost.attack!==attack || p.cost.mult!==mult ||
      p.cost.speed!==0) return;
  const field={crit_rate_up:'rate',attack_up:'attack',crit_mult_up:'mult'}[item];
  const requested=p.cost[field];
  if (!(requested>0)) return;
  for (const [key,need,limit] of [['crit_rate_up',rate,large?5000:4000],['attack_up',attack,300],['crit_mult_up',mult,150]]) {
    let total=need;
    for (const [id,n] of Object.entries(spent[key]??{})) {
      const q=p.picks.find(t=>t.id===id);
      if (!Number.isSafeInteger(n) || n<=0 || (!p.members.includes(id) && !(q?.used[key]>=n))) return;
      total+=n;
    }
    if (total>limit) return;
  }
  if (field!=='rate') {
    const available=s.items.crit_rate_up;
    if (!Number.isSafeInteger(available) || available<0 ||
        Math.ceil(Math.max(0,rate-available,requested-stock)/50)>=Math.ceil(requested/50)) return;
  }
  // In the last two wells, fund only a complete direct qualification
  // on the current equipment. Never start a partial project or reserve
  // power for a team that cannot be completed yet.
  const q=extra ? p.picks.find(t=>t.best===9 && !t.attack && !t.mult && t.rate>0 &&
    t.rate<=192 && t.rate<=stock && t.steps.length===1 && t.steps[0].lower===1 &&
    !(spent.crit_rate_up?.[t.id]>0)) : p.picks.find(t=>t[field]>0);
  if (!q) return;
  // A pure chance leg can span dozens of refills. Keep the first
  // receipt small and accelerate only a freshly repriced repeat with
  // zero misses across every primary and independent block.
  const repeat=large && !extra && field==='rate' && stock>=192 && q.rate>96 && !q.attack && !q.mult &&
    spent.crit_rate_up?.[q.id]>=96 && q.steps.every(t=>t.lower===1);
  // A proven tier-nine repeat has no prerequisite or price simulation
  // left to schedule. Reserve 80 seconds for three ordinary settlements
  // and an additional safety margin before normal FEVER activation.
  const late=repeat && q.best===9 && q.rate>=192 && s.raidBest===7 &&
    s.items.attack_up===0 && s.items.crit_mult_up===0 && s.items.speed_up>=0 &&
    s.items.speed_up<40 && Number.isSafeInteger(s.items.speed_up) && s.resultLeft>=6 &&
    Number.isFinite(s.fever?.charge) && s.fever.charge>=1650 && s.fever.charge<1720 && Array.isArray(s.waiting) &&
    s.waiting.every(([,sec])=>Number.isFinite(sec) && sec>90);
  if (!(s.fever?.charge<1650 || late) || s.waiting?.some(([,sec])=>sec<=35)) {
    if (report && field==='rate' && Number.isFinite(s.fever?.charge)) report.reserveRate=true;
    return;
  }
  if (live) {
    const {state,angel,price,stats}=live,sat=state.satellite;
    if (!angel || !price || !stats || sat?.raid?.best!==p.won || !sat.byUnit ||
        sat.byUnit[p.lead]?.equipped!==10+p.won || state.units[p.lead]?.constellation!==p.rank) return;
    const next=angel(11+p.won),nine=angel(9)?.total,goal=angel(10)?.total;
    if (!next?.rematch || next.members!==p.need || next.order!==11+p.won || next.total!==p.hp || !(goal>nine && nine>0)) return;
    const angels=new Set(Array.from({length:10},(_,i)=>angel(i+1)?.unitId));
    const ids=Object.keys(sat.byUnit).filter(id=>!angels.has(id) && sat.byUnit[id].best===10 &&
      state.units[id]?.constellation>0).sort();
    if (angels.size!==10 || angels.has(undefined) || JSON.stringify(ids)!==JSON.stringify(p.members) ||
        !(price(state,state.units[p.lead],stats(state.units[p.lead]))>=p.hp*4)) return;
    for (const t of p.picks) {
      const u=state.units[t.id],entry=sat.byUnit[t.id];
      if (!u || u.id!==t.id || u.name!==t.name || u.constellation!==t.rank || angels.has(t.id) ||
          (entry?.best??0)!==t.best || (entry?.equipped??0)!==t.best ||
          ['crit_rate_up','crit_mult_up','attack_up','speed_up'].some(k=>u.permanentItemUses?.[k]!==t.used[k])) return;
      const copy={...u,permanentItemUses:{...u.permanentItemUses,attack_up:t.used.attack_up+t.attack,
        crit_mult_up:t.used.crit_mult_up+t.mult,crit_rate_up:t.used.crit_rate_up+t.rate}};
      const future=stats(copy),before=stats(u),first=t.steps[0];
      const attackGain=t.attack*100*(1+100*((u.constellation-1)/998));
      if (!(Math.abs(future.critRate-before.critRate-t.rate/50)<1e-8) ||
          !(Math.abs(future.critMult-before.critMult-t.mult/100)<1e-8) ||
          !(Math.abs(future.attack-before.attack-attackGain)<=1e-8*Math.max(1,attackGain) &&
            future.speed===before.speed) ||
          !(first.tier===9?first.native>=nine && first.native<goal:first.native>=goal) ||
          !(t.steps.at(-1).native>=goal) || Math.round(price(state,copy,future))!==first.native) return;
    }
  }
  const limit=field==='rate'?(repeat || extra?192:96):50;
  return {id:q.id,name:q.name,item,amount:Math.min(limit,stock,q[field]),used:q.used[item],
    training:true,party:p.need,conditionalGain:p.expected,...(late?{trainingCharge:s.fever.charge}:{})};
}
