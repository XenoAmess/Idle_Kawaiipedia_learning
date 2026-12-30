// Rematches add three or four allies. Keep receipts and goals
// tied to one completed tier, including during partial qualifications.
const sizes=new Map([[4,10],[5,13],[6,16],[7,20]]);
const ledgers=new Map([[7,'seven'],[10,'ten'],[13,'thirteen'],[16,'sixteen'],[20,'twenty'],[25,'twentyFive'],[30,'thirty']]);
export const lateSize=won=>sizes.get(won);
// Only consumers with explicit expansion checks may accept five vacancies.
export const expansionSize=won=>won===8?25:won===9?30:undefined;
export const raidLedger=need=>ledgers.get(need);
export function lateParty(p) {
  return sizes.has(p?.won) && p.need===lateSize(p.won);
}

// A takeover invalidates search goals and prices. Actual paid owners
// are still worth examining, especially direct tier-ten contenders
// outside the ordinary top 24. Supply identities only, never doses.
export function soloTrainingIds(won,targets,spent) {
  if (targets?.won===won && Array.isArray(targets.owners) && targets.owners.length)
    return {won,ids:targets.owners.map(q=>q.id)};
  if (won!==7) return;
  const ledger=spent?.[raidLedger(lateSize(won))],ids=new Set();
  for (const key of ['attack_up','crit_mult_up','crit_rate_up']) {
    const rows=ledger?.[key];
    if (!rows || typeof rows!=='object' || Array.isArray(rows)) continue;
    for (const [id,count] of Object.entries(rows)) {
      if (id && Number.isSafeInteger(count) && count>0) ids.add(id);
    }
  }
  if (ids.size && ids.size<=4) return {won,ids:[...ids]};
}

// Ordinary damage is not a qualification ranking. Preserve the leader
// order, then also examine ninth-tier owners and the current training
// candidates, including those that can skip straight to tier ten.
export function soloRoster(ranked,sat,training) {
  const targets=training?.won===sat?.raid?.best && [4,5,6,7].includes(training?.won) &&
    Array.isArray(training.ids) && training.ids.length<=(training.won===7?4:3) ? new Set(training.ids) : new Set();
  return ranked.filter(({id},i)=>{
    if (i<24) return true;
    const entry=sat?.byUnit?.[id],best=entry?.best??0;
    return best===(entry?.equipped??0) && (best===9 || (best<9 && targets.has(id)));
  });
}

// Shared with the live renderer. Qualification and a rematch are distinct
// battles. Never count the projected rematch bonus as a solo reward.
export function raidPath(state,angel,lead,options,reach) {
  const sat=state.satellite,base=10,won=sat?.raid?.best;
  if (!sat?.byUnit || !Number.isSafeInteger(won) || won<0 || won>=base || !lead?.id ||
      !(lead.share>=.99 && lead.share<=1.000001)) return;
  const ids=new Set();
  for (let n=1;n<=base;n++) {
    const a=angel(n);
    if (a?.rematch!==false || a.order!==n || !a.unitId || ids.has(a.unitId)) return;
    ids.add(a.unitId);
  }
  const cap=angel(base),old=angel(base+won),next=angel(base+won+1);
  if (!next?.rematch || next.order!==base+won+1 || !Number.isSafeInteger(next.members) ||
      next.members<2 || !(next.total>0 && cap.total>0) ||
      !Number.isFinite(next.total) || !(old?.damage>0 && next.damage>old.damage)) return;
  const gain=lead.share*(next.damage-old.damage)/(1+old.damage);
  if (!(gain>=.002 && Number.isFinite(gain))) return;
  const active=id=>!ids.has(id) && state.units?.[id]?.constellation>0;
  const members=Object.keys(sat.byUnit).filter(id=>active(id) && sat.byUnit[id]?.best===base).sort();
  if (!members.includes(lead.id) || sat.byUnit[lead.id].equipped!==base+won) return;
  const missing=Math.max(0,next.members-members.length);
  const playable=options.filter(x=>x?.tier===base && x.best<base && active(x.id) &&
    x.best===(sat.byUnit[x.id]?.best||0) && x.best===(sat.byUnit[x.id]?.equipped||0) &&
    x.predicted>=cap.total && Number.isFinite(x.predicted)).sort((a,b)=>b.predicted-a.predicted);
  if (missing>new Set(playable.map(x=>x.id)).size) return;
  // The leader alone must exceed the entire cumulative raid threshold
  // by a wide margin in its native solo. This is not a raid simulation.
  const solo=reach(lead.id);
  if (!(Number.isFinite(solo) && solo>=next.total*4)) return;
  const route={leader:lead.id,share:lead.share,solo,won,need:next.members,members,
    hp:next.total,gain,kind:missing?'qualify':'rematch'};
  if (missing) return {...playable[0],route:{...route,contenders:playable.slice(0,missing).map(x=>x.id)}};
  return {id:lead.id,name:lead.name,best:won,tier:won+1,route};
}

// The renderer must still see the precise tier, party and pre-battle
// estimate. Never project an elixir into the fight being launched.
export function trainingReady(p,state,angel,price) {
  const r=p?.route,q=p?.prep,sat=state.satellite;
  const need=r?.won===2?5:r?.won===3?7:r?.won===4?10:r?.won===5?13:r?.won===6?16:r?.won===7?20:0,blocks=need===20?12:need>=10?4:2;
  if (r?.kind!=='train' || p.tier!==9 || !(p.best>=0 && p.best<9) ||
      !need || sat?.raid?.best!==r.won || r.need!==need || !(r.gain>=.01) ||
      !Number.isFinite(r.gain) || q?.native!==p.predicted ||
      q?.n!==1024*blocks || !Array.isArray(q.hits) || q.hits.length!==blocks ||
      !q.hits.every(n=>Number.isInteger(n)&&n>=922&&n<=1024)) return false;
  if (need>=10 && (!(p.rank>0) || state.units[p.id]?.constellation!==p.rank)) return false;
  if (need>=7 && (!(r.expected>=.01 && r.expected<=r.gain) || q.hits.some(n=>n!==1024))) return false;
  const next=angel(11+r.won);
  if (next?.members!==need || !next.rematch || next.total!==r.hp) return false;
  const angels=new Set(Array.from({length:10},(_,i)=>angel(i+1)?.unitId));
  const ids=Object.keys(sat.byUnit).filter(id=>!angels.has(id) && sat.byUnit[id].best===10 &&
    state.units[id]?.constellation>0).sort();
  const entry=sat.byUnit[p.id];
  return !angels.has(p.id) && !angels.has(undefined) && angels.size===10 &&
    ids.length>=need-(need===20?4:need>=10?3:2) && ids.length<need && JSON.stringify(ids)===JSON.stringify(r.members) &&
    ids.includes(r.leader) && sat.byUnit[r.leader].equipped===10+r.won &&
    (entry?.best??0)===p.best && (entry?.equipped??0)===p.best &&
    price(r.leader)>=4*r.hp && Math.round(price(p.id))===p.predicted &&
    p.predicted>=angel(9)?.total && p.predicted<angel(10)?.total;
}

// Use the actual combat clock. The ordinary settlement key rounds a
// pair of 50 ms ticks to one number and cannot distinguish these starts.
export function soloPhaseReady(p,clock) {
  const first=p?.qualification?.checks?.[0];
  if (first?.blocked===undefined) return true;
  return p.route?.kind==='qualify' && p.id===first.id && p.qualification.accepted===true &&
    Number.isSafeInteger(clock) && clock>=0 && clock%50===0 && Array.isArray(first.blocked) &&
    first.blocked.every(ms=>Number.isSafeInteger(ms) && ms>=0 && ms<4000 && ms%50===0) &&
    !first.blocked.includes(clock%4000);
}

// A late solo can fill one of five vacancies without buying a single
// permanent stat. Recompute the roster and the price at the live click.
// A projected second battle grants no permission to start it.
export function freeAdmissionReady(p,state,angel,price) {
  const r=p?.route,sat=state.satellite,won=sat?.raid?.best;
  const need=won===8?25:won===9?30:0;
  if (!need || r?.kind!=='free' || r.won!==won || r.need!==need ||
      !sat.byUnit || !p.id || !Number.isSafeInteger(p.best) || p.best<0 || p.best>=p.tier ||
      ![9,10].includes(p.tier) || !(p.rank>0) || state.units?.[p.id]?.constellation!==p.rank ||
      !(r.share>=.999999 && r.share<=1.000001) || r.contenders || p.qualification) return false;
  const next=angel(11+won),old=angel(10+won),cap=angel(10),nine=angel(9);
  if (!next?.rematch || next.order!==11+won || next.members!==need || next.total!==r.hp ||
      !(r.hp>0 && Number.isFinite(r.hp) && old?.damage>0 && next.damage>old.damage) ||
      r.upside!==r.share*(next.damage-old.damage)/(1+old.damage) || !(r.upside>=.02 && Number.isFinite(r.upside)) ||
      !(cap?.total>nine?.total && nine.total>0)) return false;
  const angels=new Set(Array.from({length:10},(_,i)=>angel(i+1)?.unitId));
  const members=Object.keys(sat.byUnit).filter(id=>!angels.has(id) && sat.byUnit[id]?.best===10 &&
    state.units[id]?.constellation>0).sort();
  const entry=sat.byUnit[p.id];
  if (angels.size!==10 || angels.has(undefined) || angels.has(p.id) ||
      members.length<need-5 || members.length>=need || JSON.stringify(members)!==JSON.stringify(r.members) ||
      !members.includes(r.leader) || sat.byUnit[r.leader].equipped!==10+won ||
      (entry?.best??0)!==p.best || (entry?.equipped??0)!==p.best) return false;
  const passes=(q,min)=>Number.isSafeInteger(q?.native) && Array.isArray(q.hits) && q.hits.length===12 &&
    Array.from(q.hits).every(n=>Number.isInteger(n) && n>=min && n<=1024);
  if (!passes(p.ten,963) || p.ten.native<cap.total) return false;
  if (p.tier===9 ? !passes(p.prep,1024) || p.prep.native!==p.predicted ||
      p.predicted<nine.total || p.predicted>=cap.total : p.prep || p.ten.native!==p.predicted) return false;
  const solo=price(r.leader);
  return Number.isFinite(solo) && solo>=4*r.hp && Math.round(price(p.id))===p.predicted;
}
