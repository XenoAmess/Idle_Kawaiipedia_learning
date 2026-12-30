import { lateParty,soloPhaseReady } from './raid-plan.mjs';
import { median,nearRecruit } from './rounds.mjs';
import { repeatTargets,worthPack } from './rewards.mjs';
import { retryQualified,worthSolo } from './solo-chance.mjs';
import { battleSeal,firstClear } from './seals.mjs';
import { matchSealPrediction } from './seal-audit.mjs';

// A small automatic drop after an empty attack stack should not let a
// stage 7 quote displace a waiting multiplier batch. Require the actual
// debit and every subsequent credit on one continuous observation ledger.
function attackRemainder(s,{flow,last,recent},now) {
  const stock=s.items.attack_up;
  if (stock===0) return true;
  if (!(Number.isSafeInteger(stock) && stock>0 && stock<6 && Number.isSafeInteger(s.epoch) &&
      flow?.epoch===s.epoch && flow.stock?.attack_up===stock && Array.isArray(flow.changes) &&
      last>=flow.since && last<=flow.last && flow.last<=now && now-last<300000 &&
      Number.isSafeInteger(recent.amount) && recent.amount>0)) return false;
  const [debit,...drops]=flow.changes.filter(e=>e.item==='attack_up' && e.at>=last);
  return debit?.at===last && debit.count===-recent.amount &&
    drops.every(e=>e.at>last && e.at<=flow.last && Number.isSafeInteger(e.count) && e.count>0) &&
    drops.reduce((n,e)=>n+e.count,0)===stock;
}

const sealDamage=(native,observed,weight)=>Math.round(native*(1-weight)+observed*weight);

// Estimate shared progress per remaining fight, including the rematch.
// Charge every contender's worse half against the route without assuming
// independent wins. The current selector and the live click recheck the team.
export function qualificationValue(raid) {
  const r=raid?.route,q=raid?.qualification,ids=r?.contenders;
  if (r?.kind!=='qualify' || raid.tier!==10 || !Array.isArray(ids) || !ids.length || ids.length>5 ||
      ids[0]!==raid.id || !Array.isArray(r.members) || ids.length+r.members.length!==r.need ||
      new Set([...r.members,...ids]).size!==r.need || !(r.solo>=r.hp && r.hp>0) ||
      !Number.isFinite(r.gain) || r.gain<.01 || q?.accepted!==true || q.samples!==512 ||
      !(q.goal>0) || !Array.isArray(q.checks) || q.checks.length!==ids.length ||
      q.checks[0]?.native!==raid.predicted) return 0;
  let misses=0;
  for (const [i,id] of ids.entries()) {
    const c=q.checks[i];
    if (c?.id!==id || !(c.native>=q.goal) || !Array.isArray(c.clears) || c.clears.length!==2 ||
        !c.clears.every(n=>Number.isSafeInteger(n) && n>=231 && n<=256)) return 0;
    misses+=256-Math.min(...c.clears);
  }
  return r.gain*(1-misses/256)/(ids.length+1);
}

// There is no repeatable supply fight in the well build. At twenty
// members, charge the worst half of every contender against the whole
// route. Keep the 231/256 floor in qualificationValue even when the
// per-fight value of four qualifications plus a rematch is below .8%.
function wellQualification(raid,s,value) {
  const r=raid?.route,n=r?.contenders?.length;
  return !!(s.well && s.stage20Pack===false && s.supply20===false && s.raidBest===7 &&
    r?.kind==='qualify' && r.won===7 && r.need===20 && n>=1 && n<=4 &&
    value*(n+1)>=.02 && s.resultLeft>=7);
}

// After a tier-nine preparation, a second idle settlement may be the
// first one with a fresh price for all remaining contenders.
// Never compete with a quoted refill or bypass the live qualification.
export function tenQualificationOpening(raid,s,now) {
  const r=raid?.route,value=qualificationValue(raid);
  // Even a perfect three- or four-ally route may miss .8% per fight.
  // Require the full two-ally margin and zero misses in an idle opening.
  const n=r?.contenders?.length;
  const perfect=(n===3 || (n===4 && r.won===7 && r.need===20)) && value*(n+1)>=.008*3 &&
    raid.qualification.checks.every(q=>q.clears.every(n=>n===256));
  return !!(r?.kind==='qualify' && lateParty(r) && r.solo>=4*r.hp &&
    now>=raid.at && now-raid.at<60000 && raid.epoch===s.epoch &&
    (value>=.008 || perfect || wellQualification(raid,s,value)) && r.members.includes(r.leader) &&
    Array.isArray(raid.inputs) && raid.inputs.length===r.contenders.length &&
    raid.inputs.every(({id,rank,favoriteSeconds},i)=>id===r.contenders[i] &&
      Number.isSafeInteger(rank) && rank>0 && rank===s.ranks?.[id] && s.favoriteTimes &&
      Number.isFinite(favoriteSeconds) && favoriteSeconds===(s.favoriteTimes[id]??0)));
}

// On the well build, power inventory can stay above six indefinitely.
// A fully unlocked late rematch still needs a fresh native path. The
// click re-derives its threshold, roster and leader reach from the game.
export function wellRematchOpening(raid,s,now) {
  const r=raid?.route;
  if (r?.kind!=='rematch' || !s.well || s.stage20Pack!==false || s.supply20!==false ||
      s.raidBest!==r.won || raid.best!==r.won || raid.tier!==r.won+1 ||
      ![7,8,9].includes(r.won) || r.need!==20+5*(r.won-7) ||
      raid.epoch!==s.epoch || !(now>=raid.at && now-raid.at<60000 && s.resultLeft>=7)) return false;
  return !!(raid.id && raid.id===r.leader && r.leader===s.rateCapped &&
    r.share>=.99 && r.share<=1.000001 && Number.isFinite(r.gain) && r.gain>=.02 &&
    Number.isFinite(r.solo) && r.hp>0 && r.solo>=4*r.hp &&
    Array.isArray(r.members) && r.members.length>=r.need && !r.contenders &&
    new Set(r.members).size===r.members.length && r.members.includes(raid.id) &&
    r.members.every(id=>typeof id==='string' && id));
}

// A clock or favorite refresh can finish after the second settlement.
// Defer only an unpriced chance/short speed check, never power or a
// verified speed batch. The post-dose study must already be complete.
function finishAfterStudy(raid,s,now,saved,slot) {
  const r=raid?.route;
  if (!slot || !saved || saved.study || saved.pending || !r?.leader ||
      r.leader!==s.rateCapped || s.surplusCarry!==r.leader ||
      !Array.isArray(slot.rounds) || !qualifySupply(s,{saved,rounds:slot.rounds}) ||
      !(s.resultLeft>=8 && s.phase==='result' && s.fever.charge<1500) ||
      (slot.item!==undefined && slot.item!=='crit_rate_up' &&
       !(slot.item==='speed_up' && s.items?.speed_up>0 && s.items.speed_up<=39))) return false;
  if (wellRematchOpening(raid,s,now)) return true;
  const value=qualificationValue(raid);
  return r.contenders?.length===1 && value>=.012 && wellQualification(raid,s,value) &&
    tenQualificationOpening(raid,s,now);
}

// A normal ten-second battle moves the four-second skill clock by
// two seconds. Only the current safe phase can be used to start a fight.
export function followsBlockedPhase(raid,clock) {
  const first=raid?.qualification?.checks?.[0];
  return raid?.route?.kind==='qualify' && raid.route.won===3 && raid.route.need===7 &&
    Number.isSafeInteger(clock) && clock>=10000 && soloPhaseReady(raid,clock) &&
    Array.isArray(first?.blocked) && first.blocked.includes((clock-10000)%4000);
}

// Well stock can exceed the former two-pack limit for many minutes.
// A fully paid power bill cannot benefit from waiting for its removal.
// Borrow only the first idle result, with the same live training proof.
function wellPreparation(s,raid,proof,forecast,ledger,now) {
  const p=proof?.plan,c=p?.cost;
  return !!(s.well && s.stage20Pack===false && s.supply20===false &&
    s.raidBest===7 && raid.route.need===20 && s.resultLeft>=7 && now-raid.at<60000 &&
    ledger && !ledger.pending && !ledger.study && proof?.at===raid.at && proof.epoch===s.epoch &&
    ['formation','progress','equipped'].every(k=>proof[k] && proof[k]===s[k]) &&
    p?.base===forecast && p.preparation?.id===raid.id && p.preparation.prep?.native===raid.predicted &&
    p.won===7 && p.need===20 && p.lead===raid.route.leader && p.expected===raid.route.expected &&
    c?.attack===0 && c.mult===0 && c.speed===0 && Number.isSafeInteger(c.rate) && c.rate>=0 &&
    Number.isSafeInteger(s.items.crit_rate_up) && s.items.crit_rate_up>=c.rate &&
    Array.isArray(p.picks) && p.picks.length && p.picks.some(q=>q.id===raid.id) &&
    p.picks.every(q=>q.rank===s.ranks[q.id] &&
      (q.favoriteSeconds??0)===(s.favoriteTimes?.[q.id]??0)));
}

// Two maximum attack doses. Check again as soon as the reserve shrinks.
export const attackReserve=12;

// A stock of critical bottles can outlast the other three items after
// the carry exhausts overflow. Rebuild this evidence on every attach.
export function qualifySupply(s,{saved,rounds}) {
  if (saved.pending) return false;
  const id=s.surplusCarry;
  if (!id) return true;
  return !saved.study && id===s.rateCapped && rounds.length>=3 &&
    rounds.slice(-3).every(r=>r.rateCapped===id && Number.isFinite(r.damage) && r.damage>0 &&
      r.byUnit?.[id]>=.99*r.damage && r.byUnit[id]<=r.damage);
}

export function directChallenge(request,s) {
  const {levels,formation,progress,equipped,endTick}=s;
  const guard={levels,formation,progress,equipped,endTick};
  if (request.value===20 && s.surplusCarry) guard.surplusCarry=s.surplusCarry;
  if (request.value===20 && s.speedRefill) guard.speedRefill=s.speedRefill;
  return {...request,action:'start',guard};
}

// Prefer immediate expected damage. A modest bonus breaks ties for useful team buffs.
export function score(o) {
  const crit = Math.min(100, o.crit) / 100;
  const support = /share|potency|speed_mult/.test(o.trait) ? 1.15 : 1;
  return o.attack * o.speed * (1 + (o.level - 1) * 100 / 998) * (1 + crit * (o.mult - 1)) * support;
}

// A single extreme seed can reverse the 8- and 24-sample leaders. Require
// seven decisive wins across disjoint groups, including both early and
// late groups, and verify their totals against all three native prefixes.
function disputedRecruit({samples,groups,baseline,predictions}) {
  if (!Array.isArray(samples) || samples.join()!=='8,24,64' || baseline.length!==3) return;
  const matches=(parts,totals)=>Array.isArray(parts) && parts.length===8 &&
    parts.every(x=>Number.isInteger(x) && x>0 && Number.isFinite(x*8)) &&
    [1,3,8].every((n,i)=>{
      const mean=parts.slice(0,n).reduce((a,b)=>a+b,0)/n;
      const total=totals[i];
      return Number.isInteger(total) && total>0 && Number.isFinite(total*8) &&
        Math.abs(mean-total)<=1+n*Number.EPSILON*total;
    });
  if (!matches(groups,baseline) || predictions.some(p=>!matches(p.groups,p.estimates))) return;
  const second=predictions.toSorted((a,b)=>b.estimates[1]-a.estimates[1])[0];
  if (!predictions.some(p=>p.estimates[0]>second.estimates[0])) return;
  for (const p of predictions) {
    if (p.estimates.some((total,i)=>total<=baseline[i])) continue;
    const groupWins=p.groups.filter((value,i)=>value>groups[i] &&
      predictions.every(q=>q===p || value-q.groups[i]>=groups[i]*0.0001)).length;
    if (groupWins>=7) return {...p,groupWins,gain:(p.estimates[2]-baseline[2])/baseline[2]};
  }
}

export function rankRecruits(offers, report) {
  const {predictions,baseline}=report || {};
  if (!predictions || offers.length<2 || predictions.length!==offers.length ||
      !offers.every(o=>predictions.some(p=>p.id===o.id && p.level===o.level))) return;
  if (!Array.isArray(baseline) || baseline.length<2 || !baseline.every(n=>Number.isFinite(n) && n>0) ||
      predictions.some(p=>p.estimates?.length!==baseline.length || !p.estimates.every(Number.isFinite))) return;
  if (report.groups) return disputedRecruit(report);
  const last=baseline.length-1;
  const ranked=[...predictions].sort((a,b)=>b.estimates[last]-a.estimates[last]);
  const best=ranked[0];
  if (baseline.some((base,i)=>!(best.estimates[i]>base) ||
      ranked.slice(1).some(p=>!(p.estimates[i]<best.estimates[i])))) return;
  if (last===1 && best.estimates[last]-ranked[1].estimates[last]<baseline[last]*0.001) return;
  if (best.estimates[last]-ranked[1].estimates[last]<baseline[last]*0.0001) return;
  return {...best,gain:(best.estimates[last]-baseline[last])/baseline[last]};
}

export class Policy {
  job = null;
  lastGear = -Infinity;
  lastSeal = -Infinity;
  lastAdvance = -Infinity;
  lastSolo = -Infinity;
  soloAt = {};
  candidates = [];
  gearId = -1;
  damage = [];
  next = 0;
  failures = 0;
  forecast = null;
  ratios = [];
  review;
  observeChallenge({damage,forecast}) {
    const ratio = damage / forecast;
    if (Number.isFinite(ratio) && ratio > 0) this.ratios = [...this.ratios,ratio].slice(-12);
  }
  // A direct launch can succeed even if the game never delivers its
  // reply. Recover cooldowns only from the original renderer witness.
  recoverLaunch(s,pid,now) {
    const r=s.lastLaunch;
    if (!r || !Number.isSafeInteger(pid) || pid<=0 || !Number.isSafeInteger(r.at) ||
        !(r.at>this.lastSeal && now>=r.at && now-r.at<900000) ||
        !Number.isSafeInteger(r.epoch) || s.epoch!==r.epoch || !Number.isSafeInteger(r.play) ||
        !(s.play>=r.play && s.play-r.play<900) || !battleSeal(r.stage) ||
        typeof r.advance!=='boolean' || (!r.advance && r.stage>10 && r.stage!==20) ||
        !r.items || !(Number.isFinite(r.forecast) && r.forecast>0)) return;
    this.lastSeal=r.at;
    if (r.advance) this.lastAdvance=Math.max(this.lastAdvance,r.at);
    this.miss=undefined;
    const {epoch,play,items,forecast}=r;
    return {time:new Date(r.at).toISOString(),event:'start',success:true,recovered:true,
      target:r.stage,earlyRetry:r.earlyRetry,receipt:{pid,epoch,play,items,forecast}};
  }
  // One earlier second attempt after a confirmed near miss. All three
  // records must describe the last automatic launch in this game.
  reviewMiss(events,pid) {
    this.miss=undefined;
    if (!Number.isFinite(this.lastAdvance) || this.lastAdvance!==this.lastSeal) return;
    const i=events.findLastIndex(e=>e.event==='start' && e.success);
    const start=events[i], stage=start?.target;
    if (!start || start.recovered || start.earlyRetry || !(stage>=21 && stage<=45) || start.receipt?.pid!==pid ||
        !Number.isSafeInteger(start.receipt?.epoch) ||
        !(Math.abs(Date.parse(start.time)-this.lastAdvance)<2000)) return;
    const later=events.slice(i+1);
    if (later.some(e=>e.event==='game-closed' || e.event==='control-change')) return;
    const runs=later.filter(e=>e.event==='outcome' && e.action==='start');
    const frames=later.filter(e=>e.event==='seal-projection' && e.stage===stage);
    const r=runs[0],m=frames[0]?.model,hp=m?.frameHp;
    // A reconstructed outcome, a different settlement or an interrupted
    // launch cannot justify shortening a replay cooldown.
    const opening=events.slice(0,i).findLastIndex(e=>e.event==='round');
    if (runs.length!==1 || frames.length!==1 || opening<0 ||
        !matchSealPrediction(events.slice(opening,events.indexOf(r,i+1)+1)) ||
        r.won!==false || !(r.damage>=hp*.90 && r.damage<hp && r.forecast>=hp*1.1) ||
        !Number.isInteger(hp) || hp<=0 || m.frameSamples!==24 ||
        !Number.isInteger(m.frameClears) || m.frameClears<12 || m.frameClears>24) return;
    this.miss={stage,hp,damage:r.damage,epoch:start.receipt.epoch,at:this.lastAdvance};
    this.damage=[];
  }
  advanceDelay(s) {
    const m=this.miss;
    return m && m.at===this.lastAdvance && m.stage===s.nextSeal && m.hp===s.nextHp &&
      m.epoch===s.epoch && s.seals[m.stage-1]?.[1]===m.damage &&
      this.forecast>=m.hp*1.1 && (this.damage.length<5 || this.estimate()>=m.hp*1.1)
      ? 180000 : 900000;
  }
  readyToAdvance(s,now) {
    return this.damage.length>=5 && now-this.lastSeal>=180000 && now-this.lastAdvance>=this.advanceDelay(s) &&
      s.canChallenge && !s.fever.running && s.fever.charge<=1750 && s.resultLeft>=4 &&
      firstClear(s) &&
      this.estimate()>=s.nextHp*0.95;
  }
  advanceWindow(s,now) {
    if (this.job || s.paused || s.focused || s.mode!=='normal' || s.view!=='home' ||
        s.phase!=='result' || !s.canChallenge || s.fever.running || s.fever.ready ||
        s.fever.charge>1750 || s.invites.length || s.skillActive || !this.damage.length ||
        !firstClear(s)) return;
    const remaining=Math.max(0,this.lastAdvance+this.advanceDelay(s)-now,this.lastSeal+180000-now);
    const missing=Math.max(0,5-this.damage.length);
    // The same session clock fills FEVER during both the result and
    // the next ten-second battle. A pending first clear cannot use
    // these samples before our 1750 cutoff if even the earliest possible
    // fifth result is too late. Ignore random charges and UI delays.
    if (missing && s.fever.charge>0 && s.resultLeft>=0 && s.resultLeft<=10 &&
        s.fever.charge+Math.floor(s.resultLeft+10+20*(missing-1))>1750) return;
    // Once all five rounds are present use exactly the same eligibility
    // threshold as readyToAdvance, including during a delayed UI refresh.
    if (!((missing?this.forecast:this.estimate())>=s.nextHp*0.95)) return;
    // With three or four completed rounds, even unlimited future hits
    // cannot lift the median of five above the third smallest known hit.
    // Release the reservation only. Do not reset the samples or start a run.
    if (missing>0 && missing<=2) {
      const ceiling=this.damage.toSorted((a,b)=>a-b)[2];
      if (sealDamage(this.forecast,3*ceiling,.3)<s.nextHp*.95) return;
    }
    // A repeat would lock out any new challenge for the next three minutes.
    if (remaining>180000) return;
    // Gear and consumables reset all samples, including the ones already
    // gathered. Keep them if a fresh set of five could not finish sooner.
    return {missing,remaining,collect:remaining<=5*20000};
  }
  repeats(s) {
    if (!this.damage.length) return [];
    const targets=repeatTargets(s,this.estimate(),this.ratios,this.damage.length>=3?this.forecast:undefined);
    if (this.damage.length>=(this.forecast?3:5)) return targets;
    // For scarce drops only, require even one normal 10s round to greatly exceed the full boss HP.
    return targets.filter(t=>s.items?.[t.item]<=6 && s.seals[t.id-1]?.[0]>=2 &&
      s.seals[t.id-1]?.[1]>=2*t.hp && this.forecast>=6*t.hp && this.damage.every(d=>d>=2*t.hp));
  }
  // The normal result can arrive one UI refresh before the challenge button.
  // Only schedule a new read here. Never pass the hypothetical state to decide().
  challengeRecheck(s,now,ledger,mayRefill) {
    if (s.canChallenge!==false || !(s.resultLeft>=8) || now<this.next) return;
    const enabled={...s,canChallenge:true};
    if (this.advanceWindow(enabled,now)?.collect) return 'advance';
    if (mayRefill && this.refillWindow(enabled,now,ledger)) return 'refill';
    if (mayRefill && this.pairedSupply(enabled,now,ledger) && this.supplyWindow(enabled,now,ledger)) return 'supply';
    if (mayRefill && this.supplySoon(enabled,now,ledger)) return 'supply';
    if (s.supply20 && !ledger?.pending && !ledger?.study && !nearRecruit(s,55) &&
        this.pricing(enabled,now).some(t=>t.bundle)) return 'supply';
  }
  // Only a completed ordinary round may start this short wait. A slow UI
  // refresh can span the first read, but never extend the wait indefinitely.
  challengePoll(s,now,ledger,mayRefill,sample,previous) {
    const fresh=sample?.event==='round';
    if (!fresh && !(previous?.attempt===1 && previous.epoch===s.epoch &&
        previous.endTick===s.endTick && now>=previous.at && now-previous.at<1000)) return;
    const reason=this.challengeRecheck(s,now,ledger,mayRefill);
    if (!reason || (!fresh && previous.reason!==reason)) return;
    return {reason,endTick:s.endTick,epoch:s.epoch,at:fresh?now:previous.at,
      attempt:fresh?1:2,delay:fresh?550:700};
  }
  // An early check must have a current income estimate and clear triple
  // the ordinary threshold. A weak check yields this turn to other work.
  strongPack(pick) {
    return pick?.id===20 && pick.bundle===true && Number.isFinite(pick.lostPower) &&
      pick.gain>=.003 && worthPack(pick);
  }
  // A 13-speed remainder identifies the first pack after draining speed.
  // Require the full receipt and both verified debits on one ledger. This
  // can advance one stage-20 comparison, never another seal or first clear.
  pairedSupply(s,now,ledger) {
    const age=now-this.lastSeal;
    if (!(age>=120000 && age<180000 && this.lastAdvance<this.lastSeal) ||
        !ledger || ledger.study || ledger.pending || this.training || this.raid?.route ||
        s.nextSeal!==41 || s.raidBest!==7 || !s.supply20 || !s.stage20Pack || !s.rateCapped ||
        s.surplusCarry!==s.rateCapped || !(s.fever?.charge<1500) || this.damage.length<3 ||
        !(this.forecast>0 && s.nextHp>this.forecast*10) || nearRecruit(s,100)) return false;
    const {flow,recent,last,usedAt}=ledger,stock=s.items;
    if (!Number.isSafeInteger(s.epoch) || flow?.epoch!==s.epoch || !Array.isArray(flow.changes) ||
        !(flow.since<=this.lastSeal && now>=flow.last && now-flow.last<60000) ||
        stock?.speed_up!==13 || stock.attack_up!==0 || stock.crit_mult_up!==0 ||
        !Number.isSafeInteger(stock.crit_rate_up) || stock.crit_rate_up<192 || recent?.verified!==true || recent.epoch!==s.epoch ||
        recent.id!==s.rateCapped || recent.after?.stock!==0 || last!==usedAt?.[recent.item] ||
        !(last<=flow.last && last-this.lastSeal<=90000 && s.endTick-recent.endTick>=300)) return false;
    if (!['attack_up','crit_mult_up'].includes(recent.item) || recent.item===recent.paired?.item) return false;
    const entries=flow.changes.filter(e=>e.at>this.lastSeal && e.at<=now);
    const credit=entries.find(e=>e.item==='speed_up');
    if (credit?.count!==13 || credit.at>last || !['attack_up','crit_mult_up','crit_rate_up','speed_up']
        .every(k=>stock[k]===flow.stock?.[k] && entries.some(e=>e.at===credit.at &&
          e.item===k && e.count===(k==='speed_up'?13:50)))) return false;
    return ['attack_up','crit_mult_up'].every(item=>{
      const dose=item===recent.item ? recent : recent.paired,at=usedAt?.[item];
      return dose?.item===item && Number.isSafeInteger(dose.amount) && dose.amount>=50 &&
        at>credit.at && at<=last && last-at<10000 &&
        entries.some(e=>e.item===item && e.at===at && e.count===-dose.amount);
    });
  }
  // An unpriced speed remainder and a tiny power drop can otherwise
  // spend the third sample just before the full stage 20 restock.
  supplyWindow(s,now,ledger) {
    const stock=s.items.speed_up;
    if (!s.supply20 || ledger.pending || ledger.study || !Number.isSafeInteger(stock) ||
        stock<0 || (stock>13 && s.speedRefill?.amount!==stock) ||
        ![s.items.attack_up,s.items.crit_rate_up,s.items.crit_mult_up].every(n=>Number.isSafeInteger(n) && n>=0) ||
        s.items.attack_up+(s.surplusCarry ? 0 : s.items.crit_rate_up)+s.items.crit_mult_up>6 || nearRecruit(s,55) ||
        this.damage.length<3 || this.job || now<this.next || !s.canChallenge ||
        s.paused || s.focused || s.skillActive || s.mode!=='normal' || s.view!=='home' ||
        s.phase!=='result' || s.invites.length || s.fever.running || s.fever.ready ||
        (now-this.lastSeal<180000 && !this.pairedSupply(s,now,ledger)) || this.advanceWindow(s,now)) return false;
    if (this.review?.endTick===s.endTick)
      return s.resultLeft>=3 && this.review.values?.[0]?.bundle===true &&
        (now-this.lastSeal>=180000 || this.strongPack(this.review.values[0]));
    return s.resultLeft>=7 && this.pricing(s,now,'supply',ledger).some(t=>t.bundle);
  }
  // Keep three measured rounds for at most one more settlement if the
  // repeat cooldown expires before it. This can only defer a small dose.
  // A new read and a real quote are always required for a challenge.
  supplySoon(s,now,ledger) {
    const wait=this.lastSeal+180000-now;
    const seconds=Math.ceil(s.resultLeft+10);
    if (!(s.resultLeft>=6 && s.resultLeft<=10 && wait>0 && wait<=(s.resultLeft+10)*1000) ||
        !s.canChallenge || !(s.fever.charge+seconds<1660) || nearRecruit(s,55+seconds) ||
        this.deferForLR(s,{bundle:true,item:'attack_up',gain:.01})) return false;
    return this.supplyWindow({...s,resultLeft:10},now+seconds*1000,ledger);
  }
  refillTarget(s,t) {
    return !t.bundle && t.item==='attack_up' && t.count>=6 && !t.stress &&
      this.forecast>=t.hp*2 && s.seals[t.id-1]?.[0]>=2 && s.seals[t.id-1]?.[1]>=2*t.hp;
  }
  // One review before a partial attack batch or an unintended switch at zero stock.
  // Never borrow a first-clear window or use a speculative higher-stage reward.
  refillWindow(s,now,ledger) {
    if (ledger.pending || ledger.study || ledger.recent?.item!=='attack_up' ||
        !(ledger.attackStreak>=1 && ledger.attackStreak<3) ||
        !(s.items?.attack_up>=0 && s.items.attack_up<6) || this.damage.length<3 ||
        this.job || !s.canChallenge || !this.forecast || this.advanceWindow(s,now) ||
        s.paused || s.focused || s.skillActive || s.mode!=='normal' || s.view!=='home' ||
        s.phase!=='result' || s.invites.length || s.fever.ready || s.fever.running || s.fever.charge>1750 ||
        now-this.lastSeal<180000 || now<this.next || s.resultLeft<3) return false;
    if (this.review?.endTick!==s.endTick &&
        (s.resultLeft<7 || now-this.review?.at<120000)) return false;
    // After a verified attack stockout, use the next settlement for
    // the matching multiplier stack. Stage 20 still has its own window.
    if (s.seals[19]?.[0]>0 && s.items.crit_mult_up>=24 && ledger.recent.verified &&
        ledger.recent.after?.stock===0 && attackRemainder(s,ledger,now)) return false;
    return this.repeats(s).some(t=>this.refillTarget(s,t));
  }
  pricing(s, now, refill=false, ledger) {
    if (this.job || now < this.next || s.paused || s.focused || s.view !== 'home' ||
        s.mode !== 'normal' || s.phase !== 'result' || s.resultLeft < 5 || s.skillActive ||
        !s.canChallenge || s.fever.running || s.fever.ready || s.fever.charge > 1750 ||
        s.invites.length || (now-this.lastSeal < 180000 &&
          !(refill==='supply' && this.pairedSupply(s,now,ledger))) ||
        this.review?.endTick === s.endTick || this.advanceWindow(s,now)) return [];
    const targets = this.repeats(s);
    // A one-round quote for the small seals cannot have priced the
    // four-item supply. Give it one comparison once three rounds exist.
    const freshBundle=this.review?.bundleChecked===false && targets.some(t=>t.bundle);
    const ordinaryDue=this.review?.pairedSupply && now-this.lastSeal>=180000;
    if (!ordinaryDue && !freshBundle && (now-this.lastSeal < 900000 || this.deferForStock(s,this.review?.values?.[0])) &&
        (this.review?.at ?? -Infinity) > now-120000) return [];
    if (now-this.lastSeal < 900000 && !targets.some(t=>s.items[t.item] <= 6)) return [];
    if (refill==='supply') return targets.filter(t=>t.bundle);
    if (refill) return targets.filter(t=>this.refillTarget(s,t));
    return targets;
  }
  sealEstimate() {
    const native=this.forecast,rounds=this.damage.length;
    if (!rounds) return {native,rounds,estimate:native};
    const observed=3*median(this.damage);
    if (!native) return {native,rounds,observed,weight:1,estimate:observed};
    const weight=Math.min(5,rounds)*0.06;
    return {native,rounds,observed,weight,
      estimate:sealDamage(native,observed,weight),
      fixedWeight:sealDamage(native,observed,.3)};
  }
  estimate() {
    return this.sealEstimate().estimate;
  }
  deferForStock(s,pick) {
    return pick?.id===7 && pick.item==='attack_up' && s.items?.attack_up>=attackReserve;
  }
  // A stage 7 repeat displaces about 32 seconds on top of the 20-second
  // normal cycle. Keep the remaining ordinary samples ahead of an invite
  // if there is still a full three-bottle dose on hand.
  studyInvite(s,pick,holdBuild,refill) {
    if (!holdBuild || refill || pick?.id!==7 || pick.item!=='attack_up' || !(s.items?.attack_up>=3)) return;
    const nearest=Math.min(...(s.waiting || []).map(([,t])=>t).filter(t=>Number.isFinite(t) && t>0));
    if (nearest<=52) return nearest;
  }
  // Normal damage fills LR, seal damage does not. Even immediate use of the
  // full reward cannot recover 30 seconds when its gain times the horizon
  // is smaller than that. Protect at most one normal 3-minute repeat interval.
  deferForLR(s,pick) {
    if ((pick.id!==7 && !pick.bundle) || pick.item!=='attack_up' || !(pick.gain>0) || !this.damage.length ||
        !Number.isFinite(s.lrRemaining) || s.lrRemaining<0 || !(this.estimate()>0)) return false;
    const seconds=60*s.lrRemaining/this.estimate();
    return seconds<=180 && seconds*pick.gain<30;
  }

  // Restore only a page continuously witnessed by this renderer. A
  // half-completed equipment review is dismissed without applying a plan.
  resumeMenu(s,now) {
    const tag=s.ownMenu;
    const valid=tag && Number.isSafeInteger(tag.at) && now>=tag.at && now-tag.at<90000 &&
      tag.epoch===s.epoch && !s.focused && !s.paused && !s.skillActive && s.mode==='normal' &&
      (tag.type==='gear'?['gear','bulk'].includes(s.view):tag.type==='invite' && s.view==='invite');
    if (this.job?.restored && (!valid || this.job.since!==tag.at)) this.job=null;
    if (this.job || !valid) return;
    this.job={type:tag.type,epoch:s.epoch,since:tag.at,restored:true,opened:true};
    return {event:'menu-resumed',view:s.view,age:now-tag.at};
  }

  decide(s, now, reserveDose = false, holdBuild = false, refill = false, holdGear = false, prepWindow = false, ledger, finishSlot) {
    if (s.paused || s.focused || s.mode !== 'normal' || (this.job && this.job.epoch !== s.epoch)) {
      this.job = null;
      return;
    }
    if (now < this.next) return;
    const job = this.job;
    const act = (action, value, after = 700) => ({ action, value, after, view: s.view, epoch: s.epoch,
      ...(job?.restored?{resumeMenu:job.since}:{}) });
    if (!job && s.view==='seals' && s.ownSelector && s.phase==='result' && !s.skillActive) {
      const {endTick,selected,resultLeft}=s;
      return {...act('close',null,2000),recovery:{endTick,selected,resultLeft}};
    }
    if (job) {
      if (s.view === 'home') {
        this.job = null;
        this.next = now + 2000;
        return;
      }
      const age = now - job.since;
      if (job.type === 'invite' && s.view === 'invite') {
        if (s.stage === 'chosen' || s.stage === 'breaking') return;
        if (age > 90000 || s.stage === 'none') return act('leave');
        if (s.stage === 'sealed') return act('letter', null, 1400);
        if (s.stage === 'cards' && s.offers.length) {
          const [best] = [...s.offers].sort((a,b) => score(b) - score(a));
          return act('recruit', best.id, 3500);
        }
      }
      if (job.type === 'gear') {
        if (s.view === 'gear') return act(job.opened || age > 15000 ? 'back' : 'recommend');
        if (s.view === 'bulk' && job.opened) {
          if (job.restored) return act('cancel');
          if (s.bulkReady) {
            if (s.bestUnits===undefined) return act('equip');
            if (s.bestUnits===null) return age>9000?act('cancel'):undefined;
            const omitInactive=s.bestUnits.filter(id=>!(s.ranks?.[id]>0));
            if (omitInactive.length===s.bestUnits.length) return act('cancel');
            return {...act('equip'),bestUnits:s.bestUnits,...(omitInactive.length?{omitInactive}:{})};
          }
          if (age > 9000 || (s.changes && !s.changes.includes('…'))) return act('cancel');
        }
      }
      if (job.type === 'challenge' && s.view === 'seals') {
        if (!s.ownSelector) {
          this.job=null;
          return;
        }
        if (age > 12000) return act('close');
        if (job.value>10 && (!job.advance || job.value!==s.nextSeal || !firstClear(s))) return act('close');
        return {...act(s.selected === job.value ? 'start' : 'select', job.value),advance:job.advance,
          ...(job.earlyRetry?{earlyRetry:true}:{})};
      }
      if (age > 90000) this.job = null;
      return;
    }

    if (s.view === 'welcome') return act('collect', null, 2500);
    if (s.view !== 'home') return;
    if (s.fever.ready && !s.fever.running) return act('fever', null, 4000);
    // Preserve a clean round and leave time for the multi-step dialog during normal results.
    if (s.phase !== 'result' || s.skillActive) return;
    const gearDue = !holdBuild && !holdGear && !refill && now-this.lastGear > 300000 && this.gearId !== s.gear;
    if (s.resultLeft < 5 && (s.invites.length || gearDue)) return;
    if (s.invites.length) return act('invite', Math.max(...s.invites));
    if (s.angelReady && !holdBuild && !s.fever.running && s.fever.charge<1750 &&
        s.resultLeft>=5 && !nearRecruit(s,15)) {
      const {formation,roster,levels,progress,endTick,angelReady:a}=s;
      return {...act('angel',a.id,2500),guard:{formation,roster,levels,progress,endTick,
        tier:a.tier,best:a.best,position:a.position}};
    }
    // A farming run must not reset the first-clear retry clock or discard a qualifying window.
    if (this.readyToAdvance(s,now)) return { ...act('challenge',s.nextSeal), advance:true,
      ...(now-this.lastAdvance<900000?{earlyRetry:true}:{}) };
    if (this.advanceWindow(s,now)?.collect) return;
    // One real solo can qualify a support for the next shared tier.
    // The rematch itself requires a new forecast and fresh member list.
    const raid=this.raid,route=raid?.route;
    // Rare, already-unlocked rematches can be worth several full refills.
    // Only displace an actually priced supply, never a pending dose or study.
    const rematch=route?.kind==='rematch',train=route?.kind==='train',review=this.review;
    // A vacancy is progress towards a future rematch. Do not price it
    // as current income or displace a due dose, study or quoted refill.
    if (route?.kind==='free' && prepWindow && this.forecast && !holdBuild && !refill && ledger &&
        !ledger.study && !ledger.pending && !this.training && !s.fever.running && s.fever.charge<1650 &&
        s.resultLeft>=7 && !nearRecruit(s,45) && s.well && s.stage20Pack===false && s.supply20===false &&
        raid.epoch===s.epoch && raid.rank>0 && s.ranks?.[raid.id]===raid.rank && route.leader===s.rateCapped &&
        route.won===s.raidBest && ((route.won===8 && route.need===25) || (route.won===9 && route.need===30)) &&
        route.upside>=.02 && route.share>=.999999 && raid.ten?.hits?.length===12 &&
        raid.ten.hits.every(n=>n>=963 && n<=1024) && (raid.tier===10 || (raid.tier===9 &&
          raid.prep?.hits?.length===12 && raid.prep.hits.every(n=>n===1024))) &&
        now>=raid.at && now-raid.at<120000 && now-this.lastSolo>=240000 &&
        now-(this.soloAt[raid.tier===9?'train/'+raid.id:raid.id]??-Infinity)>=3600000) {
      const {formation,equipped,progress,levels,endTick}=s;
      return {...act('solo',raid.id,2500),prediction:raid,
        guard:{formation,equipped,progress,levels,endTick,leader:route.leader}};
    }
    const pack=refill==='supply' && review?.bundleChecked && review.epoch===s.epoch &&
      review.endTick===s.endTick && review.levels===s.levels && now>=review.at && now-review.at<=10000 &&
      review.values?.[0];
    const perFight=qualificationValue(raid);
    const preferRaid=pack?.id===20 && pack.bundle && pack.gain>0 &&
      ((rematch && pack.gain*2<route.gain) || pack.gain*1.25<perFight);
    // A FEVER drop can leave 1–6 power bottles just before the pack
    // comparison. The supply window itself admits this remainder.
    const power=[s.items?.attack_up,s.items?.crit_mult_up];
    // A refill needs three samples and can occupy every low-stock window.
    // A verified free preparation can use the first settlement of the
    // next cycle, before an elixir is due. Never displace a quoted refill.
    const prepared=train && route.expected>=.01 && route.expected<=route.gain && raid.tier===9 &&
      raid.prep?.native===raid.predicted && raid.prep?.n===2048 &&
      raid.prep.hits?.length===2 && raid.prep.hits.every(n=>n===1024);
    // A few residual bottles can block both qualified allies through
    // an entire FEVER. An idle second settlement can recover a blocked phase.
    const finish=route?.hp>0 && route.solo>=4*route.hp && now-raid.at<120000 &&
      (perFight>=.008 || (rematch && raid.id===route.leader && raid.tier===4 &&
        route.gain>=.02 && route.members?.length===7 && new Set(route.members).size===7 &&
        route.members.includes(raid.id)));
    const tenPrep=train && lateParty(route) && route.hp>0 &&
      route.expected>=.01 && route.expected<=route.gain && now-raid.at<120000 &&
      route.members?.length>=route.need-(route.need===20?4:3) && route.members.length<route.need && route.members.includes(route.leader) &&
      new Set(route.members).size===route.members.length && !route.members.includes(raid.id) &&
      raid.tier===9 && raid.best<9 && raid.rank>0 && s.ranks?.[raid.id]===raid.rank &&
      raid.prep?.native===raid.predicted && raid.prep?.n===(route.need===20?12288:4096) &&
      raid.prep.hits?.length===(route.need===20?12:4) && raid.prep.hits.every(n=>n===1024);
    const qualifier=prepWindow && !refill && !ledger?.study && !ledger?.pending &&
      this.damage.length<=2 && tenQualificationOpening(raid,s,now);
    const wellRematch=prepWindow && !refill && !!ledger && !ledger.study && !ledger.pending &&
      this.damage.length<=2 && wellRematchOpening(raid,s,now);
    const early=prepWindow && !refill && ((tenPrep && this.damage.length<=1) || qualifier || wellRematch ||
      (route?.won===3 && route.need===7 && (prepared || finish) && (this.damage.length<=1 ||
        (this.damage.length===2 && finish && followsBlockedPhase(raid,s.soloClock)))));
    const wellPrep=early && tenPrep && power[0]+power[1]>110 &&
      wellPreparation(s,raid,this.training,this.forecast,ledger,now);
    const wellQual=qualifier && !!ledger && wellQualification(raid,s,perFight);
    const afterStudy=!refill && !this.training && !early && finishAfterStudy(raid,s,now,ledger,finishSlot);
    const stockOk=power.every(n=>Number.isSafeInteger(n) && n>=0) &&
      (wellPrep || wellQual || wellRematch || afterStudy || power[0]+power[1]<=(early?110:(rematch||train||perFight>0)?6:0));
    if (route && route.kind!=='free' && this.forecast && !holdBuild && (early || afterStudy || preferRaid || (!reserveDose && !refill)) && !s.skillActive &&
        !s.fever.running && s.fever.charge<1650 && s.resultLeft>=5 && !nearRecruit(s,45) &&
        stockOk && raid.epoch===s.epoch && soloPhaseReady(raid,s.soloClock) &&
        now>=raid.at && now-raid.at<300000 && route.gain>=.002 &&
        now-this.lastSolo>=(rematch?15000:240000) &&
        (now-(this.soloAt[rematch?'raid/'+raid.tier:train?'train/'+raid.id:raid.id]??-Infinity)>=3600000 ||
         retryQualified(raid,this.soloAt[raid.id],now))) {
      const {formation,equipped,progress,levels,endTick}=s;
      return {...act('solo',raid.id,2500),prediction:preferRaid?
        {...raid,deferredPackGain:pack.gain,...(perFight?{perFight}:{})}:
        afterStudy?{...raid,afterStudy:true,delayedCheck:finishSlot.item,...(perFight?{perFight}:{})}:
        early && (finish || tenPrep || qualifier || wellRematch)?{...raid,idleOpening:true,
          ...(wellPrep?{wellPrep:true}:{}),...(wellQual?{wellQual:true}:{}),
          ...(wellRematch?{wellRematch:true}:{}),...(perFight?{perFight}:{})}:raid,
        guard:{formation,equipped,progress,levels,endTick,leader:route.leader}};
    }
    if (reserveDose && !refill) return;
    if (gearDue) {
      // A bulk change would discard all three results and the fresh price.
      const supply=s.supply20 && !nearRecruit(s,55) && s.canChallenge;
      if (supply && this.pricing(s,now).some(t=>t.bundle)) return;
      if (!supply || this.review?.endTick!==s.endTick || !this.review?.values?.[0]?.bundle)
        return act('gear');
    }
    // Spend a normal result on a solo only when the expected personal buff is material to the team.
    if (!holdBuild && !refill && this.forecast && !s.fever.running && s.fever.charge <= 1750 && !s.skillActive &&
        s.phase === 'result' && s.resultLeft >= 1.5 && now - this.lastSolo >= 240000) {
      const pick = this.candidates.find(c => c.gain >= 0.002 && c.tier > c.best &&
        (!c.chance || (!nearRecruit(s) && s.resultLeft>=5 && c.epoch===s.epoch &&
          s.ranks?.[c.id]===c.rank && now>=c.at && now-c.at<300000)) &&
        (c.retryAt!==undefined ? c.retryAt===this.soloAt[c.id] && worthSolo(c,now) :
          now - (this.soloAt[c.id] ?? -Infinity) >= 3600000));
      if (pick) {
        const {formation,equipped,progress,endTick}=s;
        return { ...act('solo',pick.id,2500),prediction:pick,
          ...(pick.chance?{guard:{formation,equipped,progress,endTick}}:{}) };
      }
    }
    // Normal rounds grow the rarity meter. Sample challenges only with enough normal damage.
    if (!s.canChallenge || s.fever.running || s.fever.charge > 1750 || s.skillActive ||
        s.resultLeft < 2 || !this.damage.length ||
        this.advanceWindow(s,now)) return;
    const earlyPack=now-this.lastSeal<180000;
    if (earlyPack && !(refill==='supply' && this.pairedSupply(s,now,ledger) && this.strongPack(pack))) return;
    if (!review || review.epoch !== s.epoch || review.endTick !== s.endTick ||
        review.levels !== s.levels) return;
    const pick = review.values[0];
    if (!pick || !this.repeats(s).some(t=>t.id===pick.id && t.item===pick.item)) return;
    if (refill==='supply' && !pick.bundle) return;
    const profitable=pick.id===20?worthPack(pick):pick.gain>=.01;
    if (pick.id===20 && (!profitable ||
        holdBuild || (refill && refill!=='supply') || s.resultLeft<3 || nearRecruit(s,55))) return;
    if (this.deferForStock(s,pick) || this.deferForLR(s,pick) || this.studyInvite(s,pick,holdBuild,refill)) return;
    if (refill && (pick.item!=='attack_up' || pick.stress || !(pick.count>=6 && profitable))) return;
    if ((now-this.lastSeal < 900000 || this.damage.length < 3) &&
        (!profitable || !(s.items[pick.item]<=6))) return;
    return { ...act('challenge',pick.id), prediction:refill?{...pick,refill:true,...(earlyPack?{pairedAfter:now-this.lastSeal}:{})}:pick };
  }

  done(s, request, success, now) {
    this.next = now + request.after;
    if (!success) {
      if (request.prediction?.route) this.raid=undefined;
      if (++this.failures >= 3) {
        this.job = null;
        this.next = now + 60000;
        this.failures = 0;
      }
      return;
    }
    this.failures = 0;
    const {action, value} = request;
    if (['gear','challenge','invite'].includes(action))
      this.job = { type: action, value, epoch: s.epoch, since: now, advance:request.advance,
        ...(request.earlyRetry?{earlyRetry:true}:{}) };
    if (action === 'recommend') this.job.opened = true;
    if (action==='close' && request.recovery) {
      this.review=null;
      this.damage=[];
      this.forecast=null;
      this.candidates=[];
    }
    if (action === 'back') { this.lastGear = now; this.gearId = s.gear; }
    if (action === 'start') {
      this.lastSeal = now;
        if ((request.view==='home' && request.advance) ||
            (this.job?.advance && this.job.value===value)) this.lastAdvance=now;
    }
    if (action==='angel') {
      this.damage=[];
      this.forecast=null;
      this.raid=undefined;
      this.candidates=[];
      this.review=null;
    }
    if (action === 'solo') {
      this.lastSolo = now;
      const kind=request.prediction?.route?.kind;
      const prep=kind==='train' || (kind==='free' && request.prediction.tier===9);
      const key=kind==='rematch'?'raid/'+request.prediction.tier:prep?'train/'+value:value;
      this.soloAt[key] = now;
      this.raid=undefined;
      this.forecast = null;
      this.candidates = [];
    }
    if (['back','start','close','leave'].includes(action)) this.job = null;
  }
}
