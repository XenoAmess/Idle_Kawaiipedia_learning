import { trainingPlan,noteTraining } from './training-dose.mjs';
import { randomUUID } from 'node:crypto';
import { compareElixirs,rivalFor,screenPower,powerWindow,sameOpening } from './elixirs.mjs';
import { beginStudy, observeStudy } from './dose-study.mjs';
import { confirmedPowerBatch } from './power-batch.mjs';
import { confirmedRateBatch } from './rate-batch.mjs';
import { matchesSpeedProof,speedBatchReady } from './speed-batch.mjs';
import {lateParty,raidLedger} from './raid-plan.mjs';
import { CriticalWindow } from './crit-window.mjs';

import { kinds as rotation,observeSupply,recordSpend,supplyRates,pendingPack } from './elixir-flow.mjs';
// One successful dose invalidates all earlier samples. Three fresh normal
// results still take about a minute. Leave a regular opening for gear,
// farming and collection work between accelerated bursts.
function backlog(s,saved,now,collecting=false) {
  const rates=supplyRates(saved.flow,now)?.items;
  const last=saved.recent;
  const item=last?.item;
  const flow=saved.flow;
  const debit=!collecting && rotation.includes(item) && flow && flow.epoch===s.epoch &&
    flow.changes.some(e=>e.item===item && e.at===saved.last && e.count===-last.amount);
  // A reconnect or player handoff resets the intake estimate. Bottles
  // already waiting during another verified dose still need their turn.
  if (debit && now>=saved.last && now-saved.last<300000 && rotation.some(k=>
      k!==item && k!=='speed_up' && s.items[k]>=2 && flow.stock[k]===s.items[k] &&
      !flow.changes.some(e=>e.item===k && e.at>=saved.last))) return true;
  // The first small drop of a different type can arrive during the
  // previous study. Require the entire new stack to be accounted for.
  if (debit && last.after?.stock===0 && rotation.some(k=>k!==item && k!=='speed_up' &&
      s.items[k]>=2 && s.items[k]<=4 && flow.stock[k]===s.items[k] &&
      rotation.every(other=>other===k || !s.items[other]) &&
      flow.changes.filter(e=>e.item===k && e.at>saved.last && e.at<=now && e.at-saved.last<=60000)
        .reduce((n,e)=>n+e.count,0)===s.items[k])) return true;
  // An isolated refill of the same item needs evidence of new loot.
  if (debit && item!=='speed_up' && last.after?.stock===0 &&
      s.items[item]>=2 && s.items[item]<=3 && rates?.[item]?.rate>=1 &&
      rotation.every(k=>k===item || !s.items[k]) && flow.stock[item]===s.items[item] &&
      flow.changes.some(e=>e.item===item && e.at>saved.last && e.at<=now && e.count>0)) return true;
  // Four bottles can fund a full measured trial. Clear verified leftovers
  // and steady small drops sooner, without resetting a first-clear sample
  // or bringing forward an unpriced speed comparison.
  if (!collecting && rotation.some(k=>k!=='speed_up' && s.items[k]>=4 &&
      (rates?.[k].rate>=1 || (saved.recent?.item===k && saved.recent.after?.stock>0)))) return true;
  return rotation.reduce((n,k)=>n+(s.items[k]||0),0)>=48 ||
    rotation.some(item=>s.items[item]>=36 || (s.items[item]>0 && rates?.[item].rate>=2));
}

// Price the two primary stacks first when the current top damage dealer
// can no longer use critical chance. Only one turn from the same verified
// supply bundle may move. Large chance stacks require a matching
// twenty-member reserve covering the entire stack and a dominant carry.
function freshPowerPair(order,s,saved,now,rounds,preview,speedReady,auditingSpeed,reserve) {
  const [first,...rest]=order;
  // A pending full-stack frame audit cannot spend the intervening
  // speed turn. Never bypass a finished proof or a leading speed item.
  const speed=s.items.speed_up;
  const large=s.items[first]>=192;
  const pending=Number.isSafeInteger(speed) && speed>0 && (speed===auditingSpeed ||
    (large && speed===39 && pendingPack(s,saved,now)>now));
  const [a,b]=speedReady || (speed>26 && !pending) ? rest : rest.filter(k=>k!=='speed_up');
  const {flow}=saved,carry=s.rateCapped;
  if (first!=='crit_rate_up' || !(s.items[first]>=24) ||
      (large && (reserveIssue(s,reserve,now) || !Number.isSafeInteger(s.items[first]) ||
        s.items[first]>reserve.rate)) ||
      !carry || !Number.isSafeInteger(s.epoch) || flow?.epoch!==s.epoch || !flow.stock ||
      !Array.isArray(flow.changes) || !(now>=flow.last && now-flow.last<60000) ||
      ![a,b].every(k=>['attack_up','crit_mult_up'].includes(k) && s.items[k]>=24 && s.items[k]<=192) ||
      ![first,a,b].every(k=>s.items[k]===flow.stock[k]) ||
      rounds.length<(preview?2:3) || !rounds.slice(-3).every(r=>r.rateCapped===carry &&
        Number.isFinite(r.damage) && r.damage>0 && r.byUnit?.[carry]>=r.damage*(large ? .999999 : .9999) && r.byUnit[carry]<=r.damage))
    return;
  const {changes}=flow;
  const bundle=changes.findLast(x=>x.item===first && x.count>=24 && now>=x.at && now-x.at<180000);
  if (bundle && [a,b].every(k=>changes.some(x=>x.item===k && x.at===bundle.at && x.count>=24) &&
      !changes.some(x=>x.item===k && x.count<0 && x.at>=bundle.at))) return a;
}

// A long period with no stock should not give two new bottles priority
// over an older power batch. Swap adjacent turns only, and only until
// the next verified receipt. Never move a speed review or an old tail.
function backlogHead(order,s,saved,now) {
  const [first,second]=order;
  const {flow,last}=saved;
  if (!flow || flow.epoch!==s.epoch || !Number.isFinite(last) || first==='speed_up' ||
      !['attack_up','crit_mult_up'].includes(second) || s.items[first]>3 || s.items[second]<4 ||
      [first,second].some(k=>flow.stock[k]!==s.items[k])) return first;
  const changes=flow.changes.filter(x=>x.at>last && x.at<=now && now-x.at<300000);
  const fresh=changes.filter(x=>x.item===first);
  if (!fresh.length || fresh.reduce((n,x)=>n+x.count,0)!==s.items[first]) return first;
  const added=changes.filter(x=>x.item===second && x.at>=fresh[0].at).reduce((n,x)=>n+x.count,0);
  return s.items[second]-added>=4 ? second : first;
}

// A verified drop does not erase the two missed turns. Transfer only
// scheduling priority, never a shortlist, price or dose amount.
function samePowerQueue(previous,s,flow,now) {
  const {item,stock,at,epoch,pid}=previous;
  const current=s.items[item];
  if (stock===current) return true;
  if (!Number.isSafeInteger(current) || current<=stock || !Number.isSafeInteger(pid) ||
      flow?.pid!==pid || flow.epoch!==epoch || flow.stock?.[item]!==current ||
      !(flow.since<=at && flow.last>at && flow.last<=now) || !Array.isArray(flow.changes)) return false;
  const changes=flow.changes.filter(e=>e.item===item && e.at>at);
  return changes.every(e=>e.at<=flow.last && Number.isSafeInteger(e.count) && e.count>0) &&
    changes.reduce((n,e)=>n+e.count,stock)===current;
}

// A battle screen ranks the same three-bottle probes even when the
// settlement adds more stock. Refresh only the ID list's inventory guard
// on a verified credit. compareElixirs still rebuilds the entire live pool,
// quantities, trial prices and curves from the settlement.
function creditScreen(screen,s,prior,flow,now) {
  if (!screen || !prior || !flow || flow===prior || flow.last!==now || prior.pid!==flow.pid ||
      s.phase!=='result' || s.mode!=='normal' || s.view!=='home' || s.focused || s.paused ||
      s.fever?.running || s.fever?.ready || s.skillActive || s.invites?.length ||
      s.epoch!==prior.epoch || s.epoch!==flow.epoch ||
      ['epoch','endTick','roster','formation','equipped','progress'].some(k=>s[k]===undefined || screen[k]!==s[k])) return;
  const {item,stock}=screen,after=s.items[item];
  if (!['attack_up','crit_mult_up'].includes(item) || screen.refill ||
      !Number.isSafeInteger(stock) || stock<24 || !(after>stock && after<=192) ||
      stock!==prior.stock[item] || after!==flow.stock[item] ||
      !flow.changes.some(x=>x.item===item && x.at===now && x.count===after-stock)) return;
  screen.refill=after-stock;
  screen.stock=after;
}

// Only the two speculative ID lists may cross a verified first dose.
// The next live control still has to reproduce the full ranked pool.
// Never transfer an amount to spend, a panel, or a damage estimate.
export function pairedIdentities(prepared,opening,first,s,item) {
  const speed=first.item==='speed_up';
  const next=speed && item===prepared?.item ? prepared : prepared?.pair;
  if (!next || !first.verified || first.id!==next.ids?.[0] || first.item===item || next.item!==item ||
      first.after?.stock!==0 || s.items[first.item]!==0 ||
      next.stock!==s.items[item] || next.stock!==opening.items[item] ||
      opening.progress===s.progress || next.progress!==opening.progress || prepared.progress!==opening.progress ||
      ['epoch','formation','equipped','endTick','roster'].some(k=>
        next[k]!==opening[k] || prepared[k]!==opening[k] || s[k]!==opening[k])) return;
  if (speed) {
    const {speedProof:p,before,after,amount}=first;
    if (!p || !Number.isSafeInteger(p.used) || !Number.isFinite(p.speed) ||
        !['attack_up','crit_mult_up'].includes(item) || !(next.stock>=24) ||
        !Number.isSafeInteger(amount) || amount<20 || amount!==opening.items.speed_up ||
        first.endTick!==opening.endTick || p.id!==first.id || p.epoch!==opening.epoch ||
        p.formation!==opening.formation || p.amount!==amount || before?.stock!==amount ||
        before.used!==p.used || before.stat!==p.speed || after.used!==before.used+amount ||
        after.stat!==before.stat+amount) return;
  } else if (!first.prescreen || !first.batchReview?.parallel?.midpoint ||
      first.id!==prepared.ids[0] || first.item!==prepared.item || first.amount!==prepared.stock) return;
  const {epoch,formation,equipped,endTick,roster,progress}=s;
  return {epoch,formation,equipped,endTick,roster,progress,item,stock:next.stock,
    ids:next.ids,pool:next.pool,elapsed:next.elapsed,...(next.refill?{refill:next.refill}:{}),...(speed?{afterSpeed:true}:{})};
}

// A reduced opening is useful only with an exact post-dose ID screen
// and a recent full-panel time. Never shorten the final write guard.
export function compactPairWindow(first,ids) {
  const p=first?.batchReview?.parallel;
  if (!ids || ids.afterSpeed || !first?.verified || !first.prescreen ||
      !['attack_up','crit_mult_up'].includes(first.item) ||
      ![first.amount,ids.stock].every(n=>Number.isSafeInteger(n) && n>=24 && n<=96) ||
      first.after?.stock!==0 || !first.id || first.id!==ids.ids?.[0] || ids.ids.length!==3 ||
      new Set(ids.ids).size!==3 || ids.item!==(first.item==='attack_up'?'crit_mult_up':'attack_up') ||
      !p?.early || p.status!=='matched' || !p.midpoint || p.checked!==first.amount ||
      ![p.live,p.elapsed].every(n=>Number.isFinite(n) && n>0 && n<=3300)) return false;
  return true;
}

async function settlementExpired(api,s,error) {
  if (error.message==='Elixir settlement expired') return true;
  if (!['Simulation interrupted','Paired simulation interrupted'].includes(error.message)) return false;
  try {
    const end=await api.read();
    return end && !end.focused && !end.paused && end.epoch===s.epoch &&
      (end.phase!=='result' || end.endTick!==s.endTick || end.resultLeft<1.2);
  } catch { return false; }
}

// Restore the rotation for installations that already used elixirs before streak tracking.
export function recoverRotation(saved, events) {
  if (saved.rotationVersion || !saved.last || saved.pending) return saved;
  const verified = events.filter(e=>e.event==='elixir' && e.verified === true &&
    ['attack_up','crit_mult_up','crit_rate_up','speed_up'].includes(e.item) && Number.isFinite(Date.parse(e.time)));
  const end=verified.at(-1);
  if (!end || end.id!==saved.recent?.id || end.item!==saved.recent?.item ||
      Math.abs(Date.parse(end.time)-saved.last)>5000) return saved;
  const usedAt={...saved.usedAt};
  let attackStreak=0;
  for (const entry of verified) {
    usedAt[entry.item]=Date.parse(entry.time);
    attackStreak=entry.item==='attack_up' ? attackStreak+1 : 0;
  }
  return {...saved,rotationVersion:1,usedAt,attackStreak};
}

// A rejected full dose can still contain complete smaller trials. Reuse
// only the measured points from the same control, never interpolations.
function reuseSmaller(original,large) {
  const rate=original.item==='crit_rate_up';
  const amount=large.amount;
  if (original.amount!==3 || !(amount===12 || (rate && amount===24)) ||
      !Number.isSafeInteger(large.stock) || large.stock<amount || original.expansion) return;
  const baseline=original.damage-original.gain;
  // Damage is a rounded native total. Beyond 2^53 it still supports a
  // measured delta if the exact control and the delta both round-trip.
  if (!Number.isInteger(baseline) || baseline<=0 || large.damage-large.gain!==baseline ||
      baseline+original.gain!==original.damage || baseline+large.gain!==large.damage) return;
  const point=n=>{
    const i=[amount/4,amount/2,amount].indexOf(n);
    const screen=large.curve?.screen?.[i],gain=large.curve?.gain?.[i];
    if (![screen,gain].every(x=>Number.isInteger(x) && x>0 && Number.isFinite(x*4)) ||
        baseline+gain-baseline!==gain) return;
    const price={stock:large.stock,amount:n,screen,gain,damage:baseline+gain,
      gainPercent:+(gain/baseline*100).toFixed(3)};
    if (rate) {
      price.expectedGain=original.expectedGain*(n/3);
      price.expectedPercent=+(price.expectedGain/baseline*100).toFixed(4);
    }
    return price;
  };
  original.expansion=point(6);
  if (rate && amount===24 && original.expansion) original.dozen=point(12);
}

// A measured 24 contains 6 and 12. Combine these with the original 3,
// then compute a fresh expectation from the actual twelve-bottle windows.
function cappedDozen(original,large,rounds) {
  const curve=large.curve;
  if (large.amount!==24 || !curve?.capped || curve.step!==6 || original.amount!==3 ||
      ![curve.screen,curve.gain].every(row=>Array.isArray(row) && row.length===3)) return;
  const base=original.damage-original.gain;
  if (!(base>0 && large.damage-large.gain===base)) return;
  const recent=rounds.slice(-3);
  const intervals=recent.map(r=>r.rateCurves?.[original.id]?.slice(0,3));
  if (!intervals.every(row=>row?.length===3)) return;
  const damage=recent.map(r=>r.byUnit[original.id]);
  const ratio=intervals.reduce((n,row,i)=>n+damage[i]*row[2],0)/damage.reduce((a,b)=>a+b,0);
  const expectedGain=Math.round(ratio*original.share*base);
  const screen=[original.screen,...curve.screen.slice(0,2)];
  const gain=[original.gain,...curve.gain.slice(0,2)];
  const plan={...original,amount:12,stock:large.stock,rivalGain:large.rivalGain,
    screen:screen[2],gain:gain[2],smallGain:gain[0],secondGain:gain[1]-gain[0],
    damage:base+gain[2],gainPercent:+(gain[2]/base*100).toFixed(3),
    expectedGain,expectedPercent:+(expectedGain/base*100).toFixed(4),
    curve:{screen,gain,intervals,step:3,capped:curve.capped}};
  if (confirmedRateBatch(plan)) return plan;
}

// A short run of normal battles can be very noisy. Limit its influence over the 40-sample estimate.
export function selectRecipient(finalists, rounds) {
  if (rounds.length < 3) return;
  if (finalists.some(p=>p.curve?.trials)) return finalists.find(p=>p.curve?.trials && confirmedRateBatch(p));
  const contenders = [];
  for (const plan of finalists) {
    if (!(plan.share > 0)) continue;
    const rate = plan.item === 'crit_rate_up';
    if (plan.item === 'speed_up' && !(plan.horizons?.[10] >= 0 && plan.horizons?.[60] > 0)) continue;
    if (rate ? !(plan.screen >= 0 && plan.gain >= 0 && plan.expectedGain > 0) :
        !(plan.screen > 0 && plan.gain > 0)) continue;
    const actual = rounds.map(r=>r.byUnit[plan.id] || 0);
    const observedShare = actual.reduce((a,b)=>a+b,0) / rounds.reduce((n,r)=>n+r.damage,0);
    if (!(observedShare > 0)) continue;
    const weight = Math.max(0.8, Math.min(1.2, 0.8 + 0.2 * observedShare / plan.share));
    const gain = rate ? plan.expectedGain : plan.gain;
    contenders.push({...plan, observedShare, actual, score:gain * weight / plan.amount});
  }
  let best=contenders.sort((a,b)=>b.score-a.score)[0];
  if (best?.largePower) {
    const {largePower,...original}=best;
    const candidate={...original,...largePower};
    if (confirmedPowerBatch(candidate)) return candidate;
    reuseSmaller(original,largePower);
    best=original;
  }
  if (best?.largeRate) {
    const {largeRate, ...original}=best;
    const candidate={...original,...largeRate};
    if (confirmedRateBatch(candidate)) {
      if (Math.abs(candidate.screen-candidate.gain)>candidate.gain*.35)
        candidate.rateReview={...candidate.rateReview,splitSamples:true};
      return candidate;
    }
    original.rateReview={...original.rateReview,declinedLarge:largeRate.curve};
    const dozen=cappedDozen(original,largeRate,rounds);
    if (dozen) return dozen;
    reuseSmaller(original,largeRate);
    best=original;
  }
  if (!best?.expansion) return best;
  const {expansion, dozen, ...small}=best;
  const nextGain=expansion.gain-small.gain;
  const rate=small.item==='crit_rate_up';
  const rival=rivalFor(small,finalists).gain;
  if (rate && small.rateReview) small.rateReview={...small.rateReview,
    screen6:expansion.screen,gain6:expansion.gain,secondGain:nextGain};
  if (rate && small.amount===3 && expansion.amount===6 && expansion.expectedGain===2*small.expectedGain &&
      (small.expectedGain<rival*1.5 || nextGain<rival*1.5)) {
    const candidate={...small,...expansion,smallGain:small.gain,secondGain:nextGain,rivalGain:rival,
      curve:{screen:[small.screen,expansion.screen],gain:[small.gain,expansion.gain]}};
    if (confirmedRateBatch(candidate)) return {...candidate,stableRate:true};
  }
  if (rate && (!(small.screen>0 && small.gain>0 && small.expectedGain>=rival*1.5) ||
      small.observedShare<0.2 || expansion.expectedGain!==2*small.expectedGain)) return small;
  if (rate && small.amount===3 && expansion.amount===6 && dozen?.amount===12 &&
      dozen.expectedGain===4*small.expectedGain) {
    const curve={screen:[small.screen,expansion.screen,dozen.screen],
      gain:[small.gain,expansion.gain,dozen.gain],
      intervals:rounds.slice(-3).map(r=>r.rateCurves?.[small.id]?.slice(0,3))};
    const candidate={...small,...dozen,smallGain:small.gain,secondGain:nextGain,rivalGain:rival,curve};
    if (confirmedRateBatch(candidate)) return {...candidate,intervalRate:true};
  }
  if (!['attack_up','crit_mult_up','crit_rate_up'].includes(small.item) || small.amount!==3 || small.used<9 || small.observedShare<0.03 ||
      expansion.amount!==6 || expansion.screen<small.screen*1.8 ||
      nextGain<Math.max(small.gain*0.85,rival*1.5)) return small;
  const six={...small,...expansion,smallGain:small.gain,secondGain:nextGain,rivalGain:rival,
    score:rate ? small.score : small.score*expansion.gain/(2*small.gain)};
  if (!rate && dozen?.amount===12) {
    const full={...six,...dozen,score:small.score*dozen.gain/(4*small.gain),
      curve:{screen:[small.screen,expansion.screen,dozen.screen],
        gain:[small.gain,expansion.gain,dozen.gain]}};
    if (confirmedPowerBatch(full)) return full;
  }
  if (!rate || !dozen || dozen.expectedGain!==4*small.expectedGain) return six;
  const curve={screen:[small.screen,expansion.screen,dozen.screen],gain:[small.gain,expansion.gain,dozen.gain]};
  const full={...six,...dozen,curve};
  return confirmedRateBatch(full) ? full : {...six,rateReview:{...six.rateReview,declined:curve}};
}

// Tiny team gains can survive all per-unit tests, even on a large lot.
// Preserve stock that a recently verified late raid route could still
// use. This guard can defer an ordinary dose only, never approve one.
function reserveIssue(s,reserve,now) {
  if (!reserve) return 'missing';
  if (s.raidBest!==7 || s.focused || s.paused || s.epoch!==reserve.epoch) return 'control';
  if (!s.rateCapped || reserve.lead!==s.rateCapped || reserve.id===reserve.lead) return 'carry';
  if (!(now>=reserve.at && now-reserve.at<300000)) return 'age';
  for (const k of ['formation','progress','equipped']) if (!s[k] || s[k]!==reserve[k]) return k;
  if (!(reserve.rank>0 && s.ranks?.[reserve.id]===reserve.rank)) return 'rank';
  if (!Number.isSafeInteger(reserve.rate) || reserve.rate<=0 || reserve.rate>2500) return 'amount';
}

// Check the raw contributors as well as the rounded total. A tiny
// residual can otherwise disappear when subtracted from the carry.
export function negligibleAllies(byUnit,lead,total) {
  if (!(total>0 && Number.isFinite(total) && byUnit?.[lead]>=total*(1-1e-11) && byUnit[lead]<=total)) return false;
  let others=0;
  for (const [id,n] of Object.entries(byUnit)) {
    if (!(Number.isFinite(n) && n>=0)) return false;
    if (id!==lead) others+=n;
  }
  return others>0 && others<=total*1e-11;
}

function lateWellCarry(s) {
  return (s.raidBest===8 || s.raidBest===9) && s.well && s.stage20Pack===false &&
    s.supply20===false && s.rateCapped && s.surplusCarry===s.rateCapped;
}

export function secondaryDelay(s,plan,baseline,training,now,spent,qualification,reserve) {
  const stock=s.items?.crit_rate_up;
  if (!s.rateCapped || !(stock>=12 && plan?.share<.001 && plan.expectedGain<baseline*1e-6)) return;
  if (stock>=48 && plan.amount<=3) return 'waiting for measured secondary batch';
  // Only protect a measured individual opportunity from negligible
  // secondary spending. Stock above it and real team gains remain usable.
  const issue=reserveIssue(s,reserve,now);
  if (!issue &&
      plan.expectedGain<baseline*1e-10 && Number.isSafeInteger(stock) && stock>=48 &&
      Number.isSafeInteger(plan.amount) && plan.amount>0 && plan.amount<=stock && stock-plan.amount<reserve.rate)
    return 'preserving rate for twenty-member candidate';
  // A stale qualification estimate does not make a negligible secondary
  // dose worthwhile. Recheck after the next forecast without treating
  // the old rank, loadout or amount as an active reservation.
  // For 25/30 members, 5000 is a search budget, not stock to bank.
  // A verified direct promotion (or its timing hold) already takes
  // precedence in attempt(). No speculative floor after tier eighteen.
  const keep=s.raidBest===7?2500:0;
  if (issue && !s.focused && !s.paused && Number.isSafeInteger(stock) && stock>=48 &&
      Number.isSafeInteger(plan.amount) && plan.amount>0 && plan.amount<=stock && stock-plan.amount<keep &&
      [plan.share,plan.observedShare].every(v=>Number.isFinite(v) && v>=0 && v<1e-6) &&
      Number.isFinite(baseline) && baseline>0 &&
      [plan.gain,plan.expectedGain].every(v=>Number.isFinite(v) && v>=0 && v<baseline*1e-10))
    return 'recheck negligible secondary rate';
  const p=training?.plan;
  const trained=lateParty(p) && p.lead===s.rateCapped && training.epoch===s.epoch &&
    now>=training.at && now-training.at<120000 && p.expected>=.01;
  // A preparation can reach tier ten outright. A native path then
  // replaces training while the remaining contenders await frame checks.
  // This hint may defer a dose. It never grants permission to fight.
  const q=qualification,r=q?.route;
  const qualifying=r?.kind==='qualify' && lateParty(r) && r.leader===s.rateCapped &&
    q.epoch===s.epoch && now>=q.at && now-q.at<120000 &&
    ['formation','progress','equipped'].every(k=>s[k] && q[k]===s[k]) &&
    Number.isFinite(r.gain) && r.gain>=.01 && r.hp>0 && Number.isFinite(r.solo) && r.solo>=4*r.hp &&
    Array.isArray(r.members) && r.members.length>=r.need-(r.need===20?4:3) && r.members.length<r.need && r.members.includes(r.leader) &&
    Array.isArray(r.contenders) && r.contenders.length===r.need-r.members.length &&
    r.contenders[0]===q.id && new Set([...r.members,...r.contenders]).size===r.need;
  if ((!trained && !qualifying) || !Number.isSafeInteger(plan.amount) ||
      !Number.isSafeInteger(stock) || plan.amount>stock) return;
  const ledger=raidLedger((trained?p:r).need);
  let remaining=ledger==='twenty'?5000:4000;
  for (const n of Object.values(spent?.[ledger]?.crit_rate_up??{})) {
    if (!Number.isSafeInteger(n) || n<=0) return;
    remaining-=n;
  }
  // Below a normal large stack reserve only the outstanding measured
  // demand, never the whole party budget or a speculative qualification.
  if (stock<48) {
    if (!trained || !Number.isSafeInteger(p.cost?.rate) || !(p.cost.rate>0 && p.cost.rate<=remaining)) return;
    remaining=p.cost.rate;
  }
  if (stock-plan.amount<remaining)
    return 'preserving rate for '+ledger+'-member '+(trained?'training':'qualification');
}

export class Dosing {
  critical = new CriticalWindow();
  rounds = [];
  hold = {};
  failures = 0;
  next = 0;
  constructor(saved = {}, persist = () => {}) {
    this.saved = saved;
    this.persist = persist;
  }
  recheck=0;
  async reconcile(api,s,now) {
    const p=this.saved.pending;
    if (!p?.token || !api.doseReceipt || s.paused || s.focused || s.view!=='home' ||
        s.mode!=='normal' || now<this.recheck || !(now>=p.now)) return;
    this.recheck=now+15000;
    const cancel=p.ticket && {ticket:p.ticket,id:p.id,item:p.item,amount:p.amount,endTick:p.endTick,epoch:p.epoch};
    const r=await api.doseReceipt(p.token,cancel);
    if (!r || this.saved.pending!==p ||
        ['token','id','item','amount','endTick','epoch'].some(k=>r[k]!==p[k])) return;
    const {id,item,amount,endTick,name}=p;
    const info={id,item,amount,endTick,name,recovered:true,...(p.paired?{paired:p.paired}:{})};
    if (r.result===null) {
      if (r.cancelled && (!p.ticket || r.ticket!==p.ticket)) return;
      delete this.saved.pending;
      this.hold[item]=now+60000;
      this.persist(this.saved);
      return {event:'elixir-deferred',...info,reason:r.cancelled?'cancelled before delivery':'confirmed no mutation'};
    }
    const {before,after,verified,field}=r.result||{};
    if (verified!==true || !rotation.includes(item) ||
        ![amount,p.used,p.stock,after?.stock,after?.used].every(n=>Number.isSafeInteger(n) && n>=0) ||
        amount<1 || before?.used!==p.used || before.stock!==p.stock ||
        after.used-before.used!==amount || before.stock-after.stock!==amount ||
        ![before.stat,after.stat].every(Number.isFinite) || !(after.stat>before.stat)) return;
    // Anchor the cooldown at acknowledgment. A gap is not an observable
    // loot interval and cannot supply a post-dose study.
    delete this.saved.pending;
    delete this.saved.flow;
    delete this.saved.study;
    this.rounds=[];
    this.followup=undefined;
    noteTraining(this.saved,p);
    this.saved.recent={...p,verified:true,field,before,after};
    this.saved.last=now;
    this.saved.quickDoses=0;
    this.saved.rotationVersion=1;
    this.saved.attackStreak=item==='attack_up' ? (this.saved.attackStreak||0)+1 : 0;
    (this.saved.usedAt??={})[item]=now;
    if (p.promoted) this.saved.promotedAt=now;
    this.persist(this.saved);
    return {event:'elixir',...info,...(p.training?{training:true}:{}),verified,field,before,after};
  }
  track(s,pid,now) {
    if (this.saved.pending) return;
    const flow=observeSupply(this.saved.flow,s,pid,now);
    if (flow!==this.saved.flow) {
      creditScreen(this.prepared,s,this.saved.flow,flow,now);
      creditScreen(this.prepared?.pair,s,this.saved.flow,flow,now);
      this.saved.flow=flow;
      this.persist(this.saved);
    }
    return supplyRates(flow,now);
  }
  record(s, sample) {
    if (s.paused || s.focused || s.mode!=='normal' || s.fever?.running) {
      this.powerRetry=undefined;
      this.rateTurn=undefined;
      this.smallerRate=undefined;
    }
    const estimates=this.critical.observe(s,sample);
    if (this.formation !== s.formation || this.equipped !== s.equipped ||
        this.epoch !== s.epoch || this.progress !== s.progress) {
      this.rounds = [];
      this.followup = undefined;
      this.formation = s.formation;
      this.equipped = s.equipped;
      this.epoch = s.epoch;
      this.progress = s.progress;
    }
    let report;
    const study = this.saved.study;
    if (study) {
      const last = study.lastTick;
      report = observeStudy(study,s,sample);
      if (report) delete this.saved.study;
      if (report || study.lastTick !== last) this.persist(this.saved);
    }
    // Only the fourth uninterrupted settlement after a verified six-bottle batch
    // can qualify. Never restore an expedited comparison from disk.
    if (report?.reason==='complete' && report.item==='attack_up' && report.amount===6 &&
        report.after.share>=0.2 && this.rounds.length===2 && sample?.event==='round' &&
        s.endTick===report.endTick+300 && this.saved.recent?.endTick===report.endTick &&
        this.saved.recent.id===report.id && this.saved.recent.after?.used>=15) {
      this.followup={id:report.id,rank:report.rank,tick:report.endTick+400};
    }
    if (this.followup && (s.paused || s.focused || s.mode!=='normal' || s.fever.running ||
        s.ranks?.[this.followup.id]!==this.followup.rank || s.endTick>this.followup.tick ||
        (sample && sample.event!=='round'))) this.followup=undefined;
    if (sample?.event !== 'round' || !s.contributions) return report;
    let critReturns=s.critReturns;
    if (estimates) {
      critReturns={...critReturns};
      for (const [id,value] of Object.entries(estimates)) critReturns[id]=value.weighted;
      // Keep just the two highest contributors for comparing estimates in local logs.
      sample.rateWindows=Object.entries(estimates).sort(([a],[b])=>s.contributions[b]-s.contributions[a])
        .slice(0,2).map(([id,{tails,...v}])=>({id,...v,damage:s.contributions[id],
          tail:tails?.find(t=>t.amount===s.items?.crit_rate_up)}));
    }
    const rateCurves=Object.fromEntries(Object.entries(estimates || {}).filter(([,v])=>v.curve)
      .map(([id,v])=>[id,v.curve]));
    // Settlement prices are distinct from fully covered combat windows.
    // They can nominate equal-stack comparisons, never extrapolate a carry.
    const settledRates=s.rateCapped && s.items?.crit_rate_up>=12 ? s.rateCurves : undefined;
    this.rounds.push({ damage:sample.damage, byUnit:s.contributions, critReturns,rateCurves,settledRates,rateEdges:s.rateEdges,rateSeries:estimates,rateCapped:s.rateCapped,
      combatCounts:s.combatCounts,
      ranks:sample.opening?.ranks ?? s.ranks, favoriteTimes:sample.opening?.favoriteTimes ?? s.favoriteTimes });
    if (this.rounds.length > 6) this.rounds.shift();
    return report;
  }
  burstLimit(s,now) {
    // Don't infer sustained demand from a single first-clear windfall.
    // A slow frame review also needs more time to collect incoming stock.
    const {flow}=this.saved;
    if (!(this.speedElapsed>0 && this.speedElapsed<=220000) || !flow || flow.epoch!==s.epoch ||
        now<flow.last || now-flow.last>=60000 ||
        rotation.some(k=>flow.stock[k]!==s.items[k]) ||
        rotation.reduce((n,k)=>n+s.items[k],0)<96) return 2;
    const {items}=supplyRates(flow,now);
    const busy=rotation.filter(k=>items[k].rate>=48 && flow.changes.filter(e=>
      e.item===k && e.count>0 && now>=e.at && now-e.at<300000).length>=2);
    if (busy.length<3) return 2;
    return this.speedElapsed<=100000 ? 4 : 3;
  }
  finalSpeed(s,now) {
    // A board change in the extra rest period invalidates both frame
    // blocks. Finish one four-type windfall with ordinary batch timing
    // only when all the other large stacks have actually been debited.
    const {flow,last,usedAt,quickDoses}=this.saved;
    const proof=this.speedProof;
    if (quickDoses!==2 || !proof || proof.amount!==s.items.speed_up || proof.amount<20 ||
        !flow || flow.epoch!==s.epoch || now<last || now-last>=90000 ||
        now<this.hold.speed_up || s.waiting?.some(([,sec])=>sec<=30) ||
        usedAt?.speed_up>=proof.captured || !matchesSpeedProof(proof,s,now)) return false;
    const debits=flow.changes.filter(e=>e.count<0).slice(-3);
    const rate=s.items.crit_rate_up;
    const remainder=proof.id===s.rateCapped && Number.isSafeInteger(rate) && rate>0 && rate<=6 &&
      debits.at(-1)?.item==='crit_rate_up';
    return debits.length===3 && debits.at(-1).at===last &&
      rotation.every(k=>flow.stock[k]===s.items[k] && (k==='speed_up' ||
        ((s.items[k]===0 || (k==='crit_rate_up' && remainder)) &&
          debits.some(e=>e.item===k && e.count<=-20 && e.at===usedAt?.[k] &&
          e.at<=last && now-e.at<240000))));
  }
  interval(s,now) {
    if (this.finalSpeed(s,now)) return 50000;
    if (!backlog(s,this.saved,now)) return 120000;
    return this.saved.quickDoses>=this.burstLimit(s,now) ? 90000 : 50000;
  }
  // One earlier live rejection and a newer matched raid quote are
  // required. This can save one repeat comparison, never authorize a dose.
  repeatReserve(s,now) {
    const old=this.secondary,r=this.rateReserve,stock=s.items.crit_rate_up;
    return !!(old?.candidate && r?.id===old.candidate && r.negligible && old.epoch===s.epoch &&
      old.carry===s.rateCapped && s.surplusCarry===s.rateCapped && old.until===this.hold.crit_rate_up &&
      r.at>old.at && now-old.at<300000 && !reserveIssue(s,r,now) &&
      Number.isSafeInteger(stock) && stock>=48 && stock<=r.rate && this.rounds.length>=3 &&
      this.rounds.slice(-3).every(q=>q.rateCapped===r.lead && negligibleAllies(q.byUnit,r.lead,q.damage)));
  }
  due(s, now, lookahead = 0, skipSpeed = false, skipRate = false, trainingRate=false) {
    const elapsed=now-(this.saved.last ?? -Infinity);
    if (this.saved.pending || now < this.next || s.paused || s.focused ||
        s.mode !== 'normal' || s.view !== 'home' || s.phase !== 'result' ||
        s.invites.length || s.fever.running || s.fever.ready || s.skillActive) return;
    const eligible = item=>(!skipSpeed || item!=='speed_up') && (!skipRate || item!=='crit_rate_up') &&
      s.items[item] > 0 && (!(now < this.hold[item]) || (item==='crit_rate_up' &&
        (trainingRate || (this.secondary?.extended && this.secondary.until===this.hold[item] && !this.repeatReserve(s,now))))) &&
      !(item==='crit_rate_up' && now<this.rateWaitUntil) && !(now<this.powerWaitUntil?.[item]);
    const interval=this.interval(s,now);
    if (interval<120000) {
      if (elapsed+lookahead<interval || (!lookahead && this.saved.study)) return;
      const order=rotation.filter(eligible).sort((a,b)=>
        (this.saved.usedAt?.[a]??0)-(this.saved.usedAt?.[b]??0) || s.items[b]-s.items[a]);
      // Two consecutive power timeouts can otherwise take every opening.
      // Offer one turn to an eligible rate batch, never bypass speed,
      // training holds, a different build or any live comparison.
      const turn=this.rateTurn;
      if (turn && order[0]===turn.item && order.includes('crit_rate_up') &&
          s.endTick===turn.tick+100 && now>=turn.at && now-turn.at<30000 &&
          samePowerQueue(turn,s,this.saved.flow,now) && s.items.crit_rate_up>=192 &&
          ['epoch','formation','equipped','progress'].every(k=>s[k]===turn[k]))
        return 'crit_rate_up';
      return freshPowerPair(order,s,this.saved,now,this.rounds,lookahead>0,this.speedProof,this.auditingSpeed,
        trainingRate?undefined:this.rateReserve) ??
        backlogHead(order,s,this.saved,now);
    }
    if (elapsed+lookahead<interval) {
      const f=this.followup;
      if (f && elapsed+lookahead>=70000 && s.fever.charge<=1750 && eligible('attack_up') &&
          s.items.attack_up>=6 && this.saved.attackStreak<3 &&
          ((s.endTick===f.tick && this.rounds.length===4) ||
           (lookahead>0 && s.endTick===f.tick-100 && this.rounds.length===3))) return 'attack_up';
      return;
    }
    const other = ['speed_up','crit_mult_up','crit_rate_up'].filter(eligible)
      .sort((a,b)=>(this.saved.usedAt?.[a] || 0) - (this.saved.usedAt?.[b] || 0));
    if (eligible('attack_up') && (!other.length || (this.saved.attackStreak || 0) < 3)) return 'attack_up';
    return other[0];
  }
  resumeSpeed(s,now,proof) {
    // Only release the missing-nomination timer, never a rejection or
    // a pending write. An already oldest full stack can rejoin the same
    // rotation without displacing any unserved or older item.
    if (!(this.missingSpeedUntil>now) || this.hold.speed_up!==this.missingSpeedUntil ||
        s.focused || s.paused || this.saved.pending || s.invites?.length ||
        s.waiting?.some(([,sec])=>sec<=30) ||
        !matchesSpeedProof(proof,s,now) || this.saved.usedAt?.speed_up>=proof.captured) return;
    const other=rotation.filter(k=>k!=='speed_up' && s.items[k]>0);
    const used=this.saved.usedAt;
    if (other.length && (proof.amount<20 || proof.amount!==s.items.speed_up ||
        !other.every(k=>used?.[k]>(used?.speed_up??0) && used[k]<=now))) return;
    const remaining=this.missingSpeedUntil-now;
    delete this.hold.speed_up;
    delete this.missingSpeedUntil;
    return {event:'speed-audit-ready',amount:proof.amount,remaining,...(other.length?{queued:other.length}:{})};
  }
  pick(s, now) {
    if (this.rounds.length < 3 || s.resultLeft < 6) return;
    const item=this.due(s,now);
    // A single speed dose can invalidate the running frame check even
    // if the remaining stock still covers it. Use the same fallback as
    // the prescreen, without holding the next approved speed turn.
    if (item==='speed_up' && !this.speedProof && Number.isSafeInteger(this.auditingSpeed) &&
        this.auditingSpeed>=20 && s.items.speed_up>=this.auditingSpeed)
      return this.due(s,now,0,true);
    return item;
  }
  protectsAdvance(s,advance,forecast,damage=[],preview=false,item) {
    // Test the median with every missing round set to zero. For a
    // prescreen the current battle also has no known damage yet.
    const k=advance?.missing;
    const left=k-Number(preview);
    if (!(left>=0 && left<=2 && advance.remaining<=left*20000 && s.nextHp>0)) return false;
    const ordered=k<=2 && damage.length===5-k && damage.every(v=>Number.isFinite(v) && v>0)
      ? damage.toSorted((a,b)=>a-b) : null;
    const qualifies=median=>forecast*.7+median*.9>=s.nextHp*.95;
    if (qualifies(ordered?.[2-k]??0)) return true;
    // A previous bundle inflates the 15-minute intake rate long after
    // the bottles are spent. Give a possible fifth result at most two
    // more battles when no item has even a 12-bottle batch. The third
    // known damage is the highest median any future samples can give.
    if (!ordered || !(forecast>=s.nextHp*.95) || !qualifies(ordered[2])) return false;
    if (rotation.every(k=>Number.isSafeInteger(s.items?.[k]) && s.items[k]>=0 && s.items[k]<12)) return true;
    // A capped carry contributes at least 99% of damage here. Hold only
    // the surplus chance turn, never an attack, multiplier or speed dose.
    const {crit_rate_up:rate,attack_up,crit_mult_up,speed_up}=s.items??{};
    return item==='crit_rate_up' && !!s.surplusCarry && s.surplusCarry===s.rateCapped &&
      attack_up===0 && crit_mult_up===0 && Number.isSafeInteger(rate) && rate>6 && rate<=192 &&
      Number.isSafeInteger(speed_up) && speed_up>=0 && speed_up<=26;
  }
  allowDuringCollection(s,now,advance,forecast,damage=[]) {
    if (!advance?.missing || !backlog(s,this.saved,now,true)) return false;
    const item=this.pick(s,now);
    return !!item && !this.protectsAdvance(s,advance,forecast,damage,false,item);
  }
  reserve(s, now) {
    // The next settlement is the remaining result time plus one 10-second normal battle.
    const untilNext = Math.max(0,Math.min(10,s.resultLeft || 0)) * 1000 + 10000;
    if (this.rounds.length===1 && backlog(s,this.saved,now)) {
      // An automatic gear swap here discards the first sample. Only
      // reserve it for a measured batch due at the third settlement.
      const head=this.due(s,now,untilNext+20000);
      if (head!=='speed_up') return !!head && s.items[head]>=4;
      const backup=this.due(s,now,untilNext+20000,true);
      // Preserve a usable first critical-rate window as well. A board
      // or bulk change would discard it before the two matching rounds.
      if (backup==='crit_rate_up' && s.items[backup]>=12) {
        const round=this.rounds[0];
        return Object.entries(round.rateCurves||{}).some(([id,row])=>
          round.damage>0 && round.byUnit[id]>=round.damage*.9 && row.length>=3 &&
          row.slice(0,3).every(n=>Number.isFinite(n) && n>0 && n<1));
      }
      return ['attack_up','crit_mult_up'].includes(backup) && s.items[backup]>=4;
    }
    return this.rounds.length >= 2 && !!this.due(s,now,untilNext);
  }
  speedDuringStudy(s,now) {
    // A pin cannot be placed during the first two post-dose settlements.
    // Begin the independent frame check here only if another sizeable
    // dose can occupy the third. A later board change still cancels it.
    const study=this.saved.study;
    if (!Array.isArray(study?.after) || study.after.length>=2 || s.phase!=='battle' || s.mode!=='normal' ||
        !(s.items.speed_up>=20) || !(s.battleLeft>=6 && s.battleLeft<=10) ||
        s.endTick!==study.lastTick+100 || s.ranks?.[study.id]!==study.rank ||
        ['epoch','formation','equipped','progress'].some(k=>s[k]!==study[k])) return false;
    const ahead=(2-study.after.length)*20000+Math.floor(s.battleLeft*1000);
    const item=this.due({...s,phase:'result'},now,ahead,true);
    return !!item && s.items[item]>=4;
  }
  // Right after a supply challenge, a forecast can take the first
  // two seconds of the only battle available for screening both stacks.
  // The ordinary prepare guards and all settlement prices still apply.
  beforeForecast(s,now) {
    const lead=this.rounds.at(-1)?.rateCapped;
    return !!(lead && this.rounds.length>=3 && s.phase==='battle' && s.battleLeft>=9 &&
      s.raidBest===7 && !this.saved.study && !this.saved.pending && !this.speedProof &&
      !s.focused && !s.paused && !s.skillActive && s.view==='home' && s.mode==='normal' &&
      !s.fever?.ready && !s.fever?.running && s.fever?.charge<1750 &&
      s.endTick!==this.screenTick && this.rounds.slice(-3).every(r=>r.rateCapped===lead &&
        r.damage>0 && r.byUnit?.[lead]>=.99*r.damage && r.byUnit[lead]<=r.damage) &&
      ['attack_up','crit_mult_up'].every(k=>Number.isSafeInteger(s.items[k]) &&
        s.items[k]>=24 && s.items[k]<=96 && !(now<this.hold[k]) && !(now<this.powerWaitUntil?.[k])));
  }
  async prepare(api,s,now,stopped,speedReady=false,policy) {
    if (s.phase!=='battle' || !(s.battleLeft>=7) || !api.canDose || this.rounds.length<2 ||
        !backlog(s,this.saved,now) || s.endTick===this.screenTick ||
        s.waiting?.some(([,seconds])=>seconds<=15) || stopped()) return;
    const result={...s,phase:'result'},ahead=Math.ceil(s.battleLeft*1000)+500;
    // This hypothetical state may only suppress speculative work.
    // The actual settlement always gets its own fresh comparison.
    if (policy && this.protectsAdvance(s,policy.advanceWindow({...result,canChallenge:true},now),
        policy.forecast,policy.damage,true)) return;
    const head=this.due(result,now,ahead);
    // An unfinished frame review can yield to a power comparison at
    // settlement. Screen only the fallback IDs, never change the rotation.
    const behindSpeed=head==='speed_up' && !speedReady;
    let item=behindSpeed ? this.due(result,now,ahead,true) : head;
    // A ready speed batch may finish with enough time for a fresh power
    // quote. Screen the largest stack pairPower would consider, IDs only.
    const speedPair=head==='speed_up' && speedReady && api.previewPower && s.items.speed_up>=20;
    if (speedPair) item=['attack_up','crit_mult_up'].filter(k=>s.items[k]>=24 && !(now+ahead<this.hold[k]) && !(now<this.powerWaitUntil?.[k]))
      .sort((a,b)=>s.items[b]-s.items[a])[0];
    const timing={};
    // Only plan a read-only fallback. The real reservation still has to
    // pass the current training guards after the ordinary round ends.
    if (item==='crit_rate_up' && policy?.training && policy.training.plan?.base===policy.forecast) {
      trainingPlan(policy.training,{...result,resultLeft:10},item,now+ahead,this.saved.raidSpend,timing);
      if (timing.reserveRate) item=this.due(result,now,ahead,!speedReady,true);
    }
    if (!['attack_up','crit_mult_up'].includes(item) || !(s.items[item]>=2)) return;
    this.screenTick=s.endTick;
    this.prepared=undefined;
    try {
      const start=performance.now(),report={};
      this.prepared=await screenPower(api,s,item,stopped,report);
      const other=item==='attack_up'?'crit_mult_up':'attack_up';
      if (!speedPair && this.prepared && api.previewPower && !stopped() &&
          [item,other].every(k=>Number.isSafeInteger(s.items[k]) && s.items[k]>=24) &&
          s.battleLeft-(performance.now()-start)/1000>=5) {
        const pair={};
        try {
          const battle=await api.read();
          if (battle.battleLeft>=4.8 && ['epoch','formation','equipped','progress','endTick','roster','levels']
              .every(k=>s[k]===battle[k]) && !stopped())
            this.prepared.pair=await screenPower(api,battle,other,stopped,pair);
        } catch { pair.reason='interrupted'; }
        report.pair={item:other,ready:!!this.prepared.pair,elapsed:this.prepared.pair?.elapsed,...pair};
      }
      return {event:'elixir-screen',item,endTick:s.endTick,ready:!!this.prepared,...report,
        ...(behindSpeed?{behindSpeed}:{}),...(speedPair?{speedPair:true}:{}),...(timing.reserveRate?{behindTraining:true}:{}),elapsed:this.prepared?.elapsed??Math.round(performance.now()-start)};
    } catch (err) {
      return {event:'elixir-screen',item,endTick:s.endTick,ready:false,reason:err.message.slice(0,120)};
    }
  }
  // A fresh raid quote has its own live receipt and budget. It can
  // use an otherwise idle settlement without clearing a secondary hold
  // or allowing the rejected ordinary three-bottle fallback to run.
  secondaryTraining(s,now,training) {
    const wait=this.secondary;
    if (!wait || this.hold.crit_rate_up!==wait.until || !(now<wait.until) ||
        wait.epoch!==s.epoch || wait.carry!==s.rateCapped || !(training?.at>wait.at) ||
        this.saved.study || this.saved.pending || this.rounds.length<3 || !(s.resultLeft>=6) ||
        this.due(s,now,0,false,false,true)!=='crit_rate_up') return;
    const plan=trainingPlan(training,s,'crit_rate_up',now,this.saved.raidSpend);
    if (plan?.training && plan.amount>=12) return plan;
  }
  // This reservation only yields CPU. The next settlement still picks
  // its own item and builds a new native comparison from scratch.
  powerRetryWindow(s,now) {
    const r=this.powerRetry;
    if (!r || !(r.stock>=24) || !(now>=r.at && now-r.at<25000) || s.endTick!==r.tick+100 ||
        s.phase!=='battle' || !(s.battleLeft>0 && s.battleLeft<=4) ||
        ['epoch','formation','equipped','progress'].some(k=>r[k]!==s[k]) ||
        s.items[r.item]!==r.stock || this.saved.study || s.waiting?.some(([,left])=>left<=15) ||
        this.pick({...s,phase:'result',resultLeft:10},now)!==r.item) return;
    return r.item;
  }
  // Pause a background formation search only for the last ticks before
  // two screened full stacks. The live settlement still owns both quotes.
  powerPairWindow(s,now,fallback) {
    const a=this.prepared,b=a?.pair,id=a?.ids?.[0];
    // A missing speed nomination can take the first poll. Keep the
    // existing pause across that read only if the live pick still agrees.
    const opening=s.phase==='result' && s.resultLeft>=8 && s.resultLeft<=10 && fallback &&
      fallback===a?.item && !this.saved.study && !this.saved.pending;
    if (!b || !id || !(opening || (s.phase==='battle' && s.battleLeft>0 && s.battleLeft<=2)) ||
        this.rounds.length<2 || s.waiting?.some(([,left])=>left<=15) ||
        !this.rounds.slice(-3).every(r=>r.damage>0 && r.byUnit?.[id]>=.99*r.damage) ||
        !['attack_up','crit_mult_up'].every(k=>[a.item,b.item].includes(k) &&
          !(now<this.hold[k]) && !(now<this.powerWaitUntil?.[k])) ||
        ![a,b].every(r=>sameOpening(r,s) && r.stock===s.items[r.item] &&
          Number.isSafeInteger(r.stock) && r.stock>=24 && r.stock<=192 &&
          r.ids?.length===3 && r.ids[0]===id)) return;
    if (opening) return this.pick(s,now)===fallback ? fallback : undefined;
    const result={...s,phase:'result',resultLeft:10},ahead=Math.ceil(s.battleLeft*1000)+500;
    const head=this.due(result,now,ahead);
    if (head===a.item || (head==='speed_up' && !this.speedProof &&
        this.due(result,now,ahead,true)===a.item)) return a.item;
  }
  // A one-bottle speed preview can survive a refill. Give a complete
  // pair screened in this battle the same priority as the pack scheduler.
  // Only the order changes. Both doses still need live prices and receipts.
  beforeSingleSpeed(s,now,hints) {
    const a=this.prepared,b=a?.pair;
    if (!b || this.speedProof || this.auditingSpeed || !hints.length || hints.some(h=>h.blocks) ||
        !(s.resultLeft>=8) || !pendingPack(s,this.saved,now) ||
        !['attack_up','crit_mult_up'].every(k=>[a.item,b.item].includes(k) &&
          !(now<this.hold[k]) && !(now<this.powerWaitUntil?.[k])) ||
        ![a,b].every(r=>sameOpening(r,s) && r.stock===s.items[r.item] && r.stock>=24 &&
          r.ids?.length===3 && r.ids[0]===s.rateCapped) ||
        this.due(s,now,0,true)!==a.item) return;
    return a.item;
  }
  async attempt(api, s, now, stopped = () => false, speedHints = [], training) {
    let item = this.pick(s,now);
    if ((!item && !this.secondary) || !api.canDose || stopped()) return;
    const resumed=!item && this.secondaryTraining(s,now,training);
    if (resumed) item='crit_rate_up';
    if (!item) return;
    const timing={};
    const ready=!this.saved.pending && !this.saved.study && this.rounds.length>=3;
    // A persisted batch can be older than the live single hint. Only
    // usable evidence may reserve this opening ahead of a screened pair.
    speedHints=speedHints.filter(h=>!h.blocks || (matchesSpeedProof(h,s,now) &&
      !s.waiting?.some(([,sec])=>sec<=30) && !(this.saved.usedAt?.speed_up>=h.captured)));
    if (ready && item==='speed_up') item=this.beforeSingleSpeed(s,now,speedHints) ?? item;
    let assist=resumed || (ready && trainingPlan(training,s,item,now,this.saved.raidSpend,timing));
    // The ordinary rotation can lead with surplus chance or the wrong
    // half of a refill. Prefer a fully priced pack-saving dose while the
    // control still matches. Never use an early repeat or a speed turn.
    if (!assist && ready && !timing.reserveRate && [10,13,16,20].includes(training?.plan?.need) &&
        item!=='speed_up' && now-(this.saved.last??-Infinity)>=this.interval(s,now)) {
      for (const key of ['attack_up','crit_mult_up']) {
        if (key===item || now<this.hold[key] || now<this.powerWaitUntil?.[key]) continue;
        const plan=trainingPlan(training,s,key,now,this.saved.raidSpend);
        if (plan) {
          assist=plan;
          item=key;
          break;
        }
      }
    }
    // A looming invitation or FEVER can block an otherwise current quote.
    // Do not let the ordinary fallback spend its stock on a different ally.
    if (timing.reserveRate) {
      this.hold[item]=now+Math.ceil(s.resultLeft*1000);
      return {event:'elixir-deferred',item,reason:'training window',endTick:s.endTick};
    }
    if (assist) {
      this.next=now+12000;
      const event=await this.commitDose(api,s,now,assist,{stock:s.items[item],baseline:training.plan.base},
        {training,accelerated:backlog(s,this.saved,now),stopped});
      if (resumed && event?.verified) {
        event.secondaryHoldRemaining=this.secondary.until-now;
        delete this.hold.crit_rate_up;
        delete this.secondary;
      }
      return event;
    }
    const finalSpeed=this.finalSpeed(s,now);
    if (finalSpeed) speedHints=[this.speedProof];
    const accelerated=finalSpeed || backlog(s,this.saved,now);
    const regular=now-(this.saved.last ?? -Infinity)>=120000;
    // A fully priced stack may take a busy slot after two other doses.
    // Do not repeatedly displace unserved items or an early attack repeat.
    const lastSpeed=this.saved.usedAt?.speed_up ?? 0;
    const waiting=accelerated && now-lastSpeed>=180000 &&
      rotation.filter(k=>k!=='speed_up' && this.saved.usedAt?.[k]>lastSpeed).length>=2 &&
      rotation.every(k=>!s.items[k] || !this.saved.promotedAt ||
        (this.saved.usedAt?.[k]??0)>=this.saved.promotedAt);
    // A qualification hold can expire just before a newly verified
    // speed stack. Do not spend this turn pricing the same negligible
    // chance stock again. Training and the normal interval still win.
    const held=this.secondary;
    const exhausted=ready && item==='crit_rate_up' && s.rateCapped && s.surplusCarry===s.rateCapped &&
      s.items.attack_up===0 && s.items.crit_mult_up===0 && this.due(s,now,0,false,true)==='speed_up';
    // A live full-stack proof is perishable. On the twenty-member path
    // even one small ordinary rate spend can throw away its settlement.
    // This changes the comparison order only, after all training checks.
    const twenty=exhausted && s.raidBest===7 && s.supply20Extra && s.items.crit_rate_up>=48 &&
      Number.isSafeInteger(s.items.crit_rate_up) && s.items.crit_rate_up<=2500 &&
      now-lastSpeed>=180000 && this.rounds.slice(-3).every(r=>r.rateCapped===s.rateCapped &&
        Number.isFinite(r.damage) && r.damage>0 && r.byUnit?.[s.rateCapped]>=r.damage*.999999 && r.byUnit[s.rateCapped]<=r.damage);
    const expired=regular && exhausted && held?.stock>=48 &&
      held.stock===s.items.crit_rate_up && held.epoch===s.epoch && held.carry===s.rateCapped &&
      this.hold.crit_rate_up===held.until && now>=held.until && now-held.at<=180000 && !(this.saved.last>=held.at);
    const afterRate=(expired || twenty) &&
      speedHints.find(h=>h.blocks && h.id===s.rateCapped && h.amount===s.items.speed_up &&
        h.amount>=39 && (twenty || h.captured>held.at) && now-h.captured<120000);
    if (afterRate) {
      item='speed_up';
      speedHints=[afterRate];
    }
    let promoted=false;
    if (item!=='speed_up' && !(now<this.hold.speed_up) && (regular || waiting)) {
      const strong=speedHints.filter(h=>h.blocks && (regular || (h.amount===s.items.speed_up && now-h.captured>=120000)) &&
        [10,30,60].every(k=>h.native[k]>=0.02) &&
        h.blocks.every(t=>t.firstTen.gain>=0.02 && t.full.gain>=0.02));
      if (strong.length) {
        item='speed_up';
        promoted=!regular;
        speedHints=strong;
      }
    }
    if (item==='speed_up' && !speedHints.length) {
      this.missingSpeedUntil=this.hold[item]=now+60000;
      return {event:'elixir-deferred',item,reason:'no current frame-confirmed speed nominee'};
    }
    if (ready && item==='crit_rate_up' && !training && !this.qualification &&
        held?.until<=now && !held.extended && this.repeatReserve(s,now)) {
      const until=Math.min(now+90000,held.at+300000,this.rateReserve.at+300000);
      if (until-now>=20000) {
        this.hold[item]=until;
        this.secondary={...held,until,extended:true};
        return {event:'elixir-rate-recheck-skipped',item,stock:s.items[item],
          name:this.rateReserve.name,age:now-held.at,delay:until-now};
      }
    }
    this.next = now + 12000;
    const prior=this.powerRetry;
    this.powerRetry=undefined;
    this.rateTurn=undefined;
    const trace={};
    let comparison;
    const early=!accelerated && now-this.saved.last<120000;
    // A noisy high tier can repeat indefinitely with fixed seeds. Carry
    // only a smaller ceiling into the next identical opening, no prices.
    const retry=this.smallerRate;
    this.smallerRate=undefined;
    const rateCeiling=item==='crit_rate_up' && retry && s.items[item]===retry.stock &&
      now>retry.at && now-retry.at<30000 && s.endTick===retry.tick+100 &&
      ['epoch','formation','progress','equipped','rateCapped'].every(k=>retry[k]===s[k]) ?
      retry.ceiling : undefined;
    try { comparison = await compareElixirs(api,item,item === 'speed_up' ? 1 : 3,this.rounds,true,speedHints,!early,supplyRates(this.saved.flow,now)?.items[item].rate,this.prepared,false,trace,{state:s,at:now,rateCeiling}); }
    catch (err) {
      // An expired quote has no pending mutation. A longer global cooldown
      // would waste safe openings for the other items.
      if (await settlementExpired(api,s,err)) {
        const {epoch,formation,equipped,progress,endTick:tick}=s,stock=s.items[item];
        // A capped secondary quote can consume the entire result every
        // round. Give it one fresh retry, then leave the next three
        // settlements to other stacks. A new priced training plan can
        // still use the existing secondaryTraining path. In the final
        // well tiers even a two-bottle remainder or unpaid solo can
        // be starved by consecutive full rate comparisons.
        let rateDelay;
        if (item==='crit_rate_up' && s.rateCapped && s.surplusCarry===s.rateCapped &&
            Number.isSafeInteger(stock) && stock>=48 && Number.isSafeInteger(tick) &&
            (s.items.attack_up>=24 || s.items.crit_mult_up>=24 || lateWellCarry(s))) {
          const last=this.rateExpiry;
          if (last?.tick+100===tick && last.epoch===epoch && last.carry===s.rateCapped &&
              last.stock===stock && now>last.at && now-last.at<40000) {
            rateDelay=70000;
            this.hold[item]=now+rateDelay;
            this.secondary={at:now,until:this.hold[item],epoch,carry:s.rateCapped};
            this.rateExpiry=undefined;
          } else this.rateExpiry={tick,at:now,epoch,stock,carry:s.rateCapped};
        }
        const retry=prior?.item===item && prior.tick+100===tick;
        const pid=this.saved.flow?.pid;
        if (retry && !early && s.items.crit_rate_up>=192 && samePowerQueue(prior,s,this.saved.flow,now) &&
            now>prior.at && now-prior.at<30000 &&
            ['epoch','formation','equipped','progress'].every(k=>prior[k]===s[k]))
          this.rateTurn={item,stock,tick,at:now,epoch,formation,equipped,progress,pid};
        if (!retry && !early && ['attack_up','crit_mult_up'].includes(item) &&
            Number.isSafeInteger(stock) && (stock>=24 || (stock>0 && s.items.crit_rate_up>=192)) &&
            Number.isSafeInteger(tick))
          this.powerRetry={item,stock,tick,at:now,epoch,formation,equipped,progress,pid};
        return {event:'elixir-deferred',item,reason:'Elixir settlement expired',endTick:tick,
          stock,opening:s.resultLeft,...(this.rateTurn?{yieldRate:true}:{}),...(rateDelay?{rateDelay}:{}),...(Object.keys(trace).length?{timing:trace}:{})};
      }
      if (++this.failures >= 2) {
        this.next = now + 120000;
        this.failures = 0;
      }
      return {event:'elixir-deferred',item,reason:err.message.slice(0,140)};
    }
    this.failures = 0;
    if (stopped()) return;
    const plan = selectRecipient(comparison.finalists || [],this.rounds);
    if (early && (!plan || plan.id!==this.followup?.id || plan.item!=='attack_up' ||
        plan.amount!==6 || plan.used!==this.saved.recent.after.used || plan.observedShare<0.2 ||
        !(plan.gainPercent>=1))) {
      this.followup=undefined;
      return {event:'elixir-deferred',item,reason:'early repeat not confirmed'};
    }
    const secondary=item==='crit_rate_up' &&
      secondaryDelay(s,plan,comparison.baseline,training,now,this.saved.raidSpend,this.qualification,this.rateReserve);
    if (secondary) {
      const recheck=secondary==='recheck negligible secondary rate';
      this.hold[item]=recheck ? now+90000 : secondary.endsWith('-member qualification') ?
        this.qualification.at+120000 : secondary==='preserving rate for twenty-member candidate' ?
          Math.min(now+180000,this.rateReserve.at+300000) : now+180000;
      this.secondary={at:now,until:this.hold[item],epoch:s.epoch,carry:s.rateCapped,
        ...(secondary==='preserving rate for twenty-member candidate' &&
          [plan.share,plan.observedShare].every(v=>v>0 && v<1e-10) &&
          Number.isFinite(comparison.baseline) && comparison.baseline>0 &&
          [plan.gain,plan.expectedGain].every(n=>n>=0 && n<comparison.baseline*1e-10)
          ? {candidate:this.rateReserve.id}:{}),
        ...(secondary.endsWith('-member qualification')?{stock:s.items.crit_rate_up}:{})};
      return {event:'elixir-deferred',item,reason:secondary,...(trace.rate?{timing:trace}:{}),...(recheck?{
        reserveIssue:reserveIssue(s,this.rateReserve,now),stock:s.items[item],amount:plan.amount,
        expectedShare:plan.expectedGain/comparison.baseline,observedShare:plan.observedShare}: {})};
    }
    const rejection={reason:'insufficient evidence'};
    if (!plan || (item==='speed_up' && plan.amount>1 && !speedBatchReady(plan,rejection))) {
      const top=comparison.finalists?.[0];
      if (!rateCeiling && !plan && item==='crit_rate_up' && s.rateCapped &&
          top?.curve?.perUnit && top.curve.trials?.length===3 && top.amount>192 &&
          top.screen>0 && top.gain>0 && (top.screen*2<top.gain || top.gain*2<top.screen)) {
        const {epoch,formation,progress,equipped,rateCapped}=s;
        const ceiling=Math.floor(top.amount/2);
        this.smallerRate={epoch,formation,progress,equipped,rateCapped,stock:s.items[item],
          tick:s.endTick,at:now,ceiling};
        return {event:'elixir-deferred',item,reason:'unstable rate comparison',amount:top.amount,
          ceiling,screen:top.screen,gain:top.gain,timing:trace};
      }
      this.hold[item] = now + 300000;
      return {event:'elixir-deferred',item,...rejection,...(trace.rateStart?{timing:trace}:{})};
    }
    const result=await this.commitDose(api,s,now,plan,comparison,{early,promoted,accelerated,stopped});
    if (trace.rateStart || rateCeiling) result.timing={...trace,...(rateCeiling?{rateCeiling}:{})};
    if (afterRate && result.verified) {
      if (twenty) result.beforeSurplusRate=s.items.crit_rate_up;
      else result.afterRateHold=held.stock;
      delete this.secondary;
    }
    if (finalSpeed) result.finalSpeed=true;
    return result;
  }
  // The previous three battles identify the carry for the whole pair.
  // Price the second item from scratch *after* the first verified dose.
  // Only an attack or multiplier curve can follow. Never reuse critical
  // windows, speed proofs or prices from before the change.
  async pairPower(api,opening,first,rounds,stopped,training) {
    const {study,recent,flow,last}=this.saved;
    const now=Date.now();
    // Reprice after the attack dose rather than spending reserved
    // multiplier bottles in the second half of a same-owner pair.
    if (first?.verified && first.item==='attack_up' &&
        trainingPlan(training,opening,'crit_mult_up',now,this.saved.raidSpend)) return;
    if (!api.canDose || !first?.verified || first.training || !first.backlog || first.paired || first.after?.stock!==0 ||
        !(first.amount>=20 && first.observedShare>=.98 && first.share>=.98) ||
        this.saved.pending || !study || study.after.length || study.pair ||
        !flow || flow.epoch!==opening.epoch || !(now>=last && now-last<1000) ||
        !flow.changes.some(e=>e.at===last && e.item===first.item && e.count===-first.amount) ||
        !['item','id','amount','endTick'].every(k=>first[k]===recent?.[k] && first[k]===study[k]) ||
        rounds.length<3 || !rounds.slice(-3).every(r=>r.damage>0 && r.byUnit[first.id]>=.98*r.damage) ||
        stopped()) return;
    const item=['attack_up','crit_mult_up'].filter(k=>k!==first.item && flow.stock[k]>=24 &&
      !(now<this.hold[k]) && !(now<this.powerWaitUntil?.[k])).sort((a,b)=>flow.stock[b]-flow.stock[a])[0];
    if (!item) return;
    if ([10,13,16,20].includes(training?.plan?.need) && trainingPlan(training,opening,item,now,this.saved.raidSpend)) return;
    const s=await api.read();
    const observed=Date.now();
    if (stopped() || s.focused || s.paused || s.phase!=='result' || s.mode!=='normal' || s.view!=='home' ||
        s.skillActive || s.fever.ready || s.fever.running || s.invites.length ||
        s.waiting?.some(([,sec])=>sec<=15) || s.progress!==study.progress ||
        s.progress===opening.progress || s.ranks?.[first.id]!==study.rank ||
        ['epoch','formation','equipped','levels','endTick','roster'].some(k=>s[k]!==opening[k]) ||
        rotation.some(k=>s.items[k]!==flow.stock[k])) return;
    const paired={item:first.item,amount:first.amount},timing={};
    const skip=(reason,review)=>({event:'elixir-pair-skipped',item,paired,reason,endTick:s.endTick,
      resultLeft:s.resultLeft,...(review?{review}:{}),...(timing.opening!=null?{timing}:{})});
    let comparison,identities;
    try {
      identities=pairedIdentities(this.prepared,opening,first,s,item);
      const panels=api.elixirControl && api.elixirPanels;
      // The opening is eligible for reuse only while this poll is fresh.
      if (panels && api.previewPower && compactPairWindow(first,identities)) identities.compact=true;
      if (!powerWindow(s.resultLeft,identities?.compact ? 5.4 : panels ? 5.8 : 6)) return skip('short settlement');
      comparison=await compareElixirs(api,item,3,rounds,true,[],true,supplyRates(flow,now).items[item].rate,identities,true,timing,{state:s,at:observed});
    } catch (err) { return skip(err.message.slice(0,120)); }
    const plan=selectRecipient(comparison.finalists || [],rounds);
    const review=comparison.finalists?.find(p=>p.id===first.id)?.batchReview;
    if (stopped() || this.saved.study!==study || this.saved.pending) return skip('interrupted',review);
    if (!review?.ready || !review.rivalGain) return skip('no qualifying curve',review);
    if (!review.started) return skip('curve window closed',review);
    if (timing.shortPair && !review.parallel?.shortPair) return skip('unconfirmed short pair',review);
    if (plan?.id!==first.id) return skip('recipient changed',review);
    if (!(plan.amount>=24 && plan.share>=.98 && plan.gainPercent>0) || !confirmedPowerBatch(plan))
      return skip('unconfirmed second batch',review);
    return this.commitDose(api,s,now,plan,comparison,{paired,accelerated:true,stopped});
  }
  async commitDose(api,s,now,plan,comparison,{early,promoted=false,accelerated,paired,stopped,training}) {
    const {item}=plan;
    const {epoch, endTick, formation, equipped, levels} = s;
    const {stock, baseline} = comparison;
    const pending = {id:plan.id, item, amount:plan.amount, used:plan.used, stock, endTick, now,
      token:randomUUID(),epoch,name:plan.name,promoted,...(training?{training:true}:{}),...(raidLedger(plan.party)?{party:plan.party}:{}),
      ...(s.doseTicket?{ticket:s.doseTicket}:{}),...(paired?{paired}:{})};
    // Any lost reply leaves a durable hold, even across reconnects. Never blindly repeat a dose.
    this.saved.pending = pending;
    this.recheck=0;
    this.persist(this.saved);
    if (stopped?.()) {
      delete this.saved.pending;
      this.persist(this.saved);
      return {event:'elixir-deferred',item,endTick,reason:'stopped before submission'};
    }
    const result = await api.dose({...pending,epoch,formation,equipped,levels,progress:s.progress,
      ...(training?{proof:training}:{}),...([10,13,16,20,25,30].includes(plan.party)?
        {tenSpent:this.saved.raidSpend?.[raidLedger(plan.party)]}:{}),
      expectedGain:plan.expectedGain,observedShare:plan.observedShare,share:plan.share,curve:plan.curve,
      ...(plan.amount>=12 || plan.curve?.step?{screen:plan.screen,gain:plan.gain}:{}),
      ...(plan.speedProof?{speedProof:plan.speedProof,screen:plan.screen,gain:plan.gain,
        gainPercent:plan.gainPercent,horizons:plan.horizons}:{}),
      smallGain:plan.smallGain,secondGain:plan.secondGain,rivalGain:plan.rivalGain});
    if (!result || result.verified) delete this.saved.pending;
    if (!result) this.hold[item] = now + 60000;
    if (result?.verified) {
      this.followup=undefined;
      if (!paired) this.saved.quickDoses=accelerated && now-this.saved.last<90000 ? (this.saved.quickDoses||0)+1 : 0;
      this.saved.last = Date.now();
      if (promoted) this.saved.promotedAt=this.saved.last;
      if (this.saved.flow) this.saved.flow=recordSpend(this.saved.flow,item,result,this.saved.last);
      this.saved.rotationVersion = 1;
      this.saved.attackStreak = item==='attack_up' ? (this.saved.attackStreak || 0)+1 : 0;
      (this.saved.usedAt ??= {})[item] = this.saved.last;
      noteTraining(this.saved,pending);
      this.saved.recent = {...pending,name:plan.name,beforeShare:plan.observedShare,
        verified:true,field:result.field,before:result.before,after:result.after};
      if (paired) {
        this.saved.study.progress=result.progress;
        this.saved.study.pair={item,amount:plan.amount};
      } else this.saved.study = beginStudy(s,plan,result.progress,this.rounds);
      this.rounds = [];
    }
    this.persist(this.saved);
    const {progress, ...receipt} = result || {};
    return {event:result ? 'elixir' : 'elixir-deferred',...plan,baseline,endTick, ...receipt,
      ...(comparison.prescreen?{prescreen:comparison.prescreen}:{}),
      ...(paired?{paired}:{}),
      ...(early?{early:true}:{}),
      ...(promoted?{promoted:true}:{}),
      ...(accelerated?{backlog:true}:{}),
      reason:result ? undefined : 'stale or interrupted'};
  }
}
