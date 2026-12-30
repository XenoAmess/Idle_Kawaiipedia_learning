import {recentEvents} from './event-log.mjs';
import {writeState} from './state-file.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { attach,local,profile } from './game.mjs';
import { bind } from './renderer.mjs';
import { withPilotLock } from './worker-lock.mjs';
import { rowVariant } from './row-audit.mjs';
import { confirmedPairs } from './row-trial.mjs';
import { nearRecruit } from './rounds.mjs';
import { compareGear, confirmGearEvidence, priceGear, provenGearPanels, strongSix, confirmsSix } from './gear-evidence.mjs';

const file=path.join(local,'gear-trial.json');
export const readTrial=()=>fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):null;
export function saveTrial(data) {
  writeState(file,data);
}

const reverse=({unitId,slot,from,to})=>({unitId,slot,from:to,to:from});

// Two renewed support terms can coexist with both slots on the carry.
// Keep receipts flat, with one undo target and at most one pending write.
export const gearTrials=trial=>[trial,trial?.partner,trial?.third,trial?.fourth].filter(Boolean);
function flatTrial({partner,third,fourth,retained,...proof}) { return proof; }
function companions(others) {
  return Object.fromEntries(others.map((t,i)=>[['partner','third','fourth'][i],flatTrial(t)]));
}

export function carriesTeam({damage,dps},id) {
  return Number.isFinite(damage) && damage>0 && Number.isFinite(dps?.[id]) && dps[id]*30>=damage*.9;
}

function reviewedPrice(trial) {
  return trial.samples===160 || (trial.samples===40 && strongSix(trial.change,trial.evidence) &&
    confirmsSix(trial.estimates,trial.evidence));
}

// A carry may occupy both protected slots indefinitely. Rolling one
// of them forward must not introduce another owner or abandon a receipt.
export function doubleCarry(active) {
  if (active.length<2 || active.length>4) return;
  const ids=active.map(t=>t.change?.unitId);
  if (new Set(ids).size!==ids.length-1) return;
  const unitId=ids.find((id,i)=>id && ids.indexOf(id)!==i);
  if (!unitId) return;
  const pair=active.filter(t=>t.change?.unitId===unitId);
  if (pair.some(t=>t.excluded!==undefined && !Array.isArray(t.excluded))) return;
  if (!['weapon','jewel'].every(slot=>pair.some(t=>t.change.slot===slot && t.change.quality===6 &&
      t.change.from && t.change.to && t.change.from!==t.change.to))) return;
  return {unitId,exclude:pair.flatMap(t=>[t.change.from,...(t.excluded??[])])};
}

function successorEvidence(evidence) {
  return evidence?.eligible===true && provenGearPanels(evidence) &&
    evidence.native.every(g=>g>=.03) && evidence.blocks.every(b=>
      [b.short,b.full].every(h=>h.gain>=.03 && h.wins>=120 && h.gain>4*h.standardError));
}

export function canPairGear(trial,s,now,change) {
  const records=gearTrials(trial);
  if (records.some(t=>t.status==='pending')) return false;
  const active=records.filter(t=>t.status==='active');
  if (!active.length) return true;
  const carry=doubleCarry(active);
  if (!carry && (active.length>3 || new Set(active.map(t=>t.change?.unitId)).size!==active.length)) return false;
  if (carry && change && (!change.to || carry.exclude.includes(change.to) || active.some(t=>t.change.to===change.to) ||
      change.unitId!==carry.unitId || change.from===change.to || !active.some(t=>
        t.change.unitId===carry.unitId && t.change.slot===change.slot && t.change.to===change.from))) return false;
  if (active.length>=2 && change && change.quality!==6) return false;
  // After the carry wins a decisive Q6 trial only its opposite slot can
  // join. Older receipts without epoch need a preceding uninterrupted
  // renewal in this epoch. A weak or failed renewal closes the window.
  const anchor=!carry && active.length===3 ? active[0] : undefined;
  if (anchor) {
    const c=anchor.change;
    if (!strongSix(c,anchor.evidence) || !confirmsSix(anchor.estimates,anchor.evidence) ||
        !['weapon','jewel'].includes(c.slot) ||
        (anchor.epoch===undefined ? !active.slice(1).some(t=>t.review?.at<anchor.at) : anchor.epoch!==s.epoch) ||
        (!anchor.review && anchor.until!==anchor.at+1800000) ||
        (change && (change.unitId!==c.unitId || change.slot!==(c.slot==='weapon'?'jewel':'weapon') ||
          !change.from || change.from!==s.worn?.[c.unitId]?.[change.slot]))) return false;
  }
  return active.every(other=>{
    const c=other.change,r=other.review;
    if (active.length>=2 && (other!==anchor || r) && !(r?.renew===true && strongReview(r) &&
        [80,160].includes(r.samples) && r.epoch===s.epoch && Number.isSafeInteger(s.epoch) &&
        r.at>other.at && r.at<=now && other.until===r.at+1800000)) return false;
    return !!c?.unitId && (!!carry || other===anchor || c.unitId!==change?.unitId) &&
      !!c.to && s.worn?.[c.unitId]?.[c.slot]===c.to && !other.recovered && !other.undo &&
      reviewedPrice(other) && other.evidence?.eligible===true && provenGearPanels(other.evidence) &&
      now>=other.at+180000 && other.until-now>180000;
  });
}

// After full protection lapses, a single exact reverse may still be
// harmful to the team. This only nominates a comparison with the live
// row. No owner-wide hold, new trial or automatic re-equip is allowed.
function measuredPair(trial,s,now) {
  const r=trial?.review,c=trial?.change,fresh=trial?.recheck;
  if (trial?.status!=='expired' || trial.undo || trial.recovered || !c ||
      s.worn?.[c.unitId]?.[c.slot]!==c.to ||
      !Number.isSafeInteger(r?.epoch) || s.epoch!==r.epoch ||
      (fresh && (fresh.samples!==160 || fresh.epoch!==s.epoch || fresh.estimates?.length!==2 ||
        !(fresh.at>=trial.until && fresh.at<=now))) ||
      r.until!==trial.until || r.renew!==false || r.samples!==80 || r.confirmed!==false ||
      !(now>=trial.until && trial.until>r.at && trial.until-r.at<=180000) ||
      !reviewedPrice(trial) || !trial.evidence?.eligible || !provenGearPanels(trial.evidence) ||
      trial.estimates?.length!==2 || r.estimates?.length!==2) return;
  const gains=[];
  for (const [i,seconds] of [10,30].entries()) {
    const a=trial.estimates[i],b=r.estimates[i];
    if (a?.seconds!==seconds || b?.seconds!==seconds || !(a.before>0 && b.prior>0) ||
        !Number.isFinite(a.after) || !Number.isFinite(b.current) ||
        !(a.after>=1.01*a.before && b.current>=1.01*b.prior)) return;
    const actual=fresh ? fresh.estimates[i] : b;
    if (actual?.seconds!==seconds || !(actual.prior>0) || !Number.isFinite(actual.current) ||
        !(actual.current>=1.01*actual.prior)) return;
    gains.push(actual.current/actual.prior-1);
  }
  return {...reverse(c),retention:gains,expires:(fresh??r).at+1800000};
}

// A new trial occupies the single undo slot. Keep at most one other
// owner's still-valid reverse comparison, never its undo or a new term.
export function priorRetention(previous,change,s,now) {
  for (const t of [...gearTrials(previous),previous?.retained]) {
    if (!t?.change || t.change.unitId===change.unitId) continue;
    const pair=measuredPair(t,s,now);
    if (pair && pair.expires>now) {
      return flatTrial(t);
    }
  }
}

export function measuredReversal(trial,request,s,now) {
  if (request?.action!=='equip' || !Array.isArray(request.bestUnits) || s.epoch!==request.epoch) return;
  for (const t of [...gearTrials(trial),trial?.retained]) {
    const c=t?.change;
    if (!c || request.bestUnits.filter(id=>id===c.unitId).length!==1 ||
        request.omitInactive?.includes(c.unitId) || request.omitOwner===c.unitId || request.omitPartner===c.unitId) continue;
    const pair=measuredPair(t,s,now);
    if (pair && now<pair.expires) return pair;
  }
}

export function heldPair(trial,event) {
  return event?.success && event.checks?.some(c=>c.hold && c.retention &&
    c.id===trial?.change?.unitId && c.slot===trial?.change?.slot);
}

// The first renewal of a frame-tested item can use its original margin.
// The ordinary protection returns on the next cycle, or if any record
// is missing. This comparison never equips an item.
function retentionMargin(trial) {
  return trial?.status==='active' && reviewedPrice(trial) && trial.at+1800000===trial.until &&
    trial.review?.samples===80 && trial.evidence?.eligible && provenGearPanels(trial.evidence) &&
    trial.estimates?.length===2 && [10,30].every((seconds,i)=>{
      const p=trial.estimates[i];
      return p?.seconds===seconds && Number.isFinite(p.after) && p.before>0 && p.after>=1.01*p.before;
    }) ? 1.01 : 1.02;
}

// A short-field gain below the entry threshold can still justify keeping
// the equipped item. Permit one larger check only after two positive margins.
export function confirmRetention(trial,now) {
  const r=trial?.review;
  const margin=retentionMargin(trial);
  return !!(r && ['active','expired'].includes(trial.status) && r.until===trial.until &&
    now>=r.at && now<trial.until+180000 && r.renew===false && !r.confirmed &&
    r.estimates?.length===2 && [10,30].every((seconds,i)=>{
      const e=r.estimates[i];
      return e?.seconds===seconds && Number.isFinite(e.current) && e.prior>0 &&
        e.current>=margin*e.prior;
    }));
}

// A confirmed renewal protects the worn item, but need not freeze the
// rest of the formation. Both independent audits must have priced the
// exact current loadout after the item was equipped. Never move its owner.
export function permitsRowReview(trial,s,pick,now) {
  return gearTrials(trial).every(t=>rowCheck(t,s,pick,now)===true);
}

// An 80-sample renewal can keep a good item indefinitely. Only if a
// real, independent swap is otherwise ready do we pay for a 160-sample
// comparison. It cannot renew, expire, or change the protected item.
export function rowCheckNeeded(trial,s,pick,now) {
  if (!pick?.eligible || !pick.confirmation?.eligible || !pick.time || !s.formation ||
      [pick,pick.confirmation].some(p=>p.guard?.formation!==s.formation) ||
      Date.parse(pick.time)>now || now-Date.parse(pick.time)>600000 ||
      !(Date.parse(pick.time)>Date.parse(pick.confirmation.time))) return;
  const items=gearTrials(trial);
  const checks=items.map(t=>rowCheck(t,s,pick,now));
  if (checks.includes(false)) return;
  return items[checks.findIndex(k=>k==='control' || k==='compare')];
}

// A completed check can buy time for the remaining slots. Only count
// evidence actually accepted for this pick by rowCheck, never a worker
// start, an old quote, a failed comparison or an expired trial.
export function recentRowPrice(trial,s,pick,now) {
  return gearTrials(trial).some(t=>{
    if (t.status!=='active') return false;
    const state=rowCheck(t,s,pick,now);
    const proof=state===true?t.rowReview:
      state==='compare' && t.review?.epoch<s.epoch?t.rowControl:null;
    return proof?.pick===pick.time && proof.epoch===s.epoch &&
      proof.renewedAt===(t.review?.at??t.at) && now>=proof.at && now-proof.at<90000;
  });
}

function strongReview(r) {
  return r?.estimates?.length===2 && [10,30].every((seconds,i)=>{
    const e=r.estimates[i];
    return e?.seconds===seconds && e.pass===true && e.prior>0 &&
      Number.isFinite(e.current) && e.current>=1.01*e.prior;
  });
}

function rowCheck(trial,s,pick,now) {
  if (trial?.status==='pending') return false;
  if (trial?.status!=='active') return true;
  const c=trial.change,r=trial.review;
  if (!c?.to || s.worn?.[c.unitId]?.[c.slot]!==c.to || trial.undo || trial.recovered ||
      !reviewedPrice(trial) || !trial.evidence?.eligible || !provenGearPanels(trial.evidence) ||
      !(trial.until-now>180000)) return false;
  // Before the first renewal we need a verified original 160-panel
  // trial AND a fresh reversal comparison on the proposed layout.
  if (!r) {
    if (trial.until!==trial.at+1800000 || trial.estimates?.length!==2 ||
        ![10,30].every((seconds,i)=>{
          const v=trial.estimates[i];
          return v?.seconds===seconds && v.before>0 && Number.isFinite(v.after) && v.after>=v.before*1.01;
        })) return false;
  } else if (r.renew!==true || !Number.isSafeInteger(r.epoch) || r.epoch<0 ||
      !(trial.at<r.at && r.at<=now) || trial.until!==r.at+1800000 || !strongReview(r)) return false;
  const joint=pick?.before?.length>2;
  if (joint && !confirmedPairs(pick,pick.confirmation)) return false;
  const matching=!!s.equipped && [pick,pick?.confirmation].every(a=>
    a?.equipped===s.equipped && a.guard?.epoch===s.epoch &&
    Date.parse(a.time)>=trial.at && Date.parse(a.time)<=now &&
    a.from===a.to && (joint ? a.native.every(h=>h.gain>=.01) && a.frames.every(h=>h.gain>=.02) :
      a.before?.length===2 && a.after?.length===2) &&
    [...a.before,...a.after].every(u=>u.id!==c.unitId));
  if (!matching) return false;
  const confirmed=r?.samples===160 && r.confirmed===true;
  const freshControl=r && r.epoch!==s.epoch;
  if (freshControl && (!joint || !(r.epoch<s.epoch))) return false;
  if (!joint && confirmed) return true;
  if ((r && !confirmed && (r.samples!==80 || r.confirmed!==false)) || !pick.eligible || !pick.confirmation?.eligible) return false;
  const v=trial.rowReview,anchor=r?.at??trial.at;
  // A renewal from before a takeover cannot authorize a move. A
  // double-audited joint layout may earn two new comparisons without
  // changing the expiry or the recorded renewal of the worn item.
  if (freshControl) {
    const base=trial.rowControl;
    if (base?.renewedAt!==anchor || base.pick!==pick.time) return 'control';
    if (base.epoch!==s.epoch || base.samples!==160 || base.parallel!==true ||
        !Number.isSafeInteger(base.endTick) ||
        !(base.at>=Date.parse(pick.time) && base.at>anchor && base.at<=now) ||
        !strongReview(base) || base.estimates.some(v=>v.current<v.prior*1.02)) return false;
    if (v?.pick===pick.time && (!(v.at>base.at) || !Number.isSafeInteger(v.endTick) ||
        v.endTick<=base.endTick || v.parallel!==true)) return false;
  }
  if (v?.renewedAt!==anchor || v.pick!==pick.time) return 'compare';
  if ((joint || !r || v.layout) && v.layout!==JSON.stringify(pick.after)) return false;
  return v.epoch===s.epoch && v.samples===160 && v.at>=Date.parse(pick.time) &&
    v.at>anchor && v.at<=now && strongReview(v);
}

export function monitorTrial(trial,s,now) {
  if (trial?.status!=='active' && !confirmRetention(trial,now)) return;
  const {unitId,slot,to}=trial.change;
  if (s.worn[unitId]?.[slot]!==to) return 'slot-changed';
  // Keep only a still-active, measured trial through its single confirmation
  // window. Once released, never resurrect protection on a stale receipt.
  if (trial.status==='active' && now>=trial.until &&
      !(trial.review?.samples===80 && confirmRetention(trial,now))) return 'expired';
}

// Only omit the exact reversal. A newly recommended item in this slot remains eligible.
export function filterTrial(req,trial,s) {
  if (req.action!=='equip') return req;
  const records=gearTrials(trial);
  if (records.some(t=>t.status==='pending')) return {...req,action:'cancel'};
  const active=records.filter(t=>t.status==='active');
  // The 1.1.3 dialog exposes selected owners but no trustworthy slot IDs.
  const omitIds=[...new Set(active.map(t=>t.change.unitId))].filter(id=>s.bestUnits?.includes(id));
  if (omitIds.length) {
    if (omitIds.length>2 || !s.bestUnits.some(id=>!omitIds.includes(id) && !req.omitInactive?.includes(id)) ||
        !Array.isArray(req.bestUnits) ||
        req.bestUnits.length!==s.bestUnits.length || req.bestUnits.some((id,i)=>id!==s.bestUnits[i]))
      return {...req,action:'cancel'};
    return {...req,omitOwner:omitIds[0],...(omitIds.length>1?{omitPartner:omitIds[1]}:{})};
  }
  if (!Array.isArray(s.recommendations)) return req;
  const omitted=active.map(t=>reverse(t.change)).filter(omit=>
    s.recommendations.some(p=>Object.keys(omit).every(k=>p[k]===omit[k])));
  if (!omitted.length) return req;
  return s.recommendations.length===1 || omitted.length>1
    ? {...req,action:'cancel'} : {...req,omit:omitted[0]};
}

function safe(s,epoch) {
  return !s.paused && !s.focused && s.mode==='normal' && s.view==='home' && !s.skillActive &&
    s.epoch===epoch && !s.fever.ready && !s.fever.running && s.fever.charge<1750 && !s.invites.length;
}

async function liveGearControl(api,first,snapshot,check,favoriteTimes,layout) {
  const live=layout ? await api.previewRows(layout,40,30,favoriteTimes) :
    await api.simulate([],40,undefined,undefined,30,undefined,favoriteTimes);
  check(await api.read());
  if (live?.epoch!==first.epoch || !Array.isArray(live.units) ||
      live.units.length!==Object.keys(snapshot.world.units).length ||
      new Set(live.units.map(u=>u.id)).size!==live.units.length ||
      !live.units.every(u=>Object.hasOwn(snapshot.world.units,u.id) && Number.isFinite(u.dps)))
    throw new Error('Incomplete live gear control');
  return {damage:live.damage,dps:Object.fromEntries(live.units.map(u=>[u.id,u.dps]))};
}

// Re-evaluate an exact reversal near expiry without wearing either
// item. A conclusive failure leaves the original expiry in force.
export async function reviewRetention(trial,api,first,now,stopped,clock=Date.now,lastHeld=0,workers,log=()=>{},pick,retries,rowPrices) {
  const confirm=confirmRetention(trial,now);
  const intent=pick && rowCheck(trial,first,pick,now);
  const control=intent==='control',forRow=control || intent==='compare';
  // Demand must recur on each new price. An expired quote cannot veto a
  // recommendation, even during the short window for a fresh comparison.
  const pair=lastHeld && measuredPair(trial,first,now);
  const reprice=pair && now>=pair.expires-180000 && now<pair.expires+180000 &&
    lastHeld>pair.expires-1800000 && lastHeld<pair.expires && lastHeld<=now;
  if (!forRow && !reprice && !confirm && (trial?.status!=='active' || !(trial.until>now && trial.until-now<=180000) ||
      trial.review?.until===trial.until)) return;
  if (!api.canWear || stopped()) return;
  // A retained 80-sample trial has one last confirmation window after
  // its original expiry. Yield one opening there too, without extending
  // either deadline or delaying the last minute before either one.
  const deadline=now>=trial.until && trial.review?.samples===80 ? trial.until+180000 : trial.until;
  const ordinary=confirm && !forRow && !reprice && trial.status==='active' && deadline-now>60000;
  const delay=ordinary && retries?.get(trial);
  if (delay && delay.review===trial.review && delay.change===trial.change &&
      delay.epoch===first.epoch && delay.equipped===first.equipped &&
      now>=delay.at && now<delay.until) return;
  const change=reverse(trial.change);
  const settlement=!!(forRow && rowPrices && api.capture && first.phase==='result');
  const left=s=>settlement?s.resultLeft:s.battleLeft;
  const valid=s=>safe(s,first.epoch) && s.phase===(settlement?'result':'battle') && !nearRecruit(s) &&
    s.worn[change.unitId]?.[change.slot]===change.from &&
    ['levels','formation','progress','equipped','gear','endTick'].every(k=>s[k]===first[k]);
  if (!valid(first) || !(left(first)>=8) || ((confirm || forRow) && first.endTick===(trial.review?.endTick??trial.endTick))) return;
  const estimates=[];
  const samples=confirm || reprice || forRow ? 160 : 80;
  const margin=control ? 1.02 : reprice || forRow ? 1.01 : confirm ? retentionMargin(trial) : 1.02;
  const minimumFor=seconds=>samples===80 && seconds===10 ? 1.05 : margin;
  if (!forRow && margin===1.01 && trial.review?.epoch!==first.epoch) return;
  const parallel=api.capture && (workers || os.availableParallelism()>=16) &&
    (samples===160 || (trial.change.quality===6 && first.roster>=250));
  if (settlement && !parallel) return;
  if (control && (!parallel || !api.previewRows)) return;
  if (!control && forRow && trial.rowControl?.pick===pick.time &&
      trial.rowControl.endTick===first.endTick) return;
  const layout=forRow && !control && parallel && api.previewRows ? pick.after : undefined;
  if (forRow && !control && (!trial.review || pick.before.length>2) && !layout) return;
  let replayMs,sameBattle;
  if (parallel) {
    if (forRow && rowPrices && !rowPrices.available(first.phase)) return;
    const started=performance.now();
    const check=s=>{
      if (stopped() || !valid(s) || !(left(s)>=1)) throw new Error('Gear review interrupted');
    };
    try {
      const snapshot=await api.capture(true,settlement);
      check(await api.read());
      const {unitId,slot,from,to}=change;
      if (snapshot?.world?.equipment?.byUnit[unitId]?.equipped[slot]!==from ||
          !snapshot.pool?.[unitId]?.some(i=>i.instanceId===to && i.slot===slot) || !first.favoriteTimes) return;
      for (const u of Object.values(snapshot.world.units)) {
        const value=first.favoriteTimes[u.id]??0;
        if (!Number.isFinite(value) || value<0 || !(value<=(u.favoriteSeconds??0))) return;
        // Settlement polls run on a copy, never returning usable prices.
        // On battle polls always restore the actual live opening times.
        u.favoriteSeconds=settlement ? snapshot.openingTimes?.[u.id]??value : value;
      }
      const values=k=>Object.fromEntries(layout.map(u=>[u.id,u[k]]));
      const source=layout ? rowVariant(snapshot,{positions:values('position'),elements:values('element'),rows:pick.to}).next : snapshot;
      const budget=Math.min(8000,(left(first)-1)*1000)-(performance.now()-started);
      const live=()=>liveGearControl(api,first,source,check,first.favoriteTimes,layout);
      let prices;
      if (forRow && rowPrices) {
        const scope=[first.epoch,pick.time,pick.confirmation.time,trial.at,trial.review?.at,intent,first.progress];
        const previous=rowPrices.pending;
        const prepared=await rowPrices.poll(source,change,scope,now,live,workers,budget,settlement);
        if (!prepared) {
          if (rowPrices.pending && !previous)
            log({event:'gear-row-prepare',id:unitId,slot,pick:pick.time,intent,settlement});
          return;
        }
        ({prices,replayMs,sameBattle}=prepared);
      } else {
        // The four prices need one alternative only. Do not clone every
        // inventory into every worker during a short combat opening.
        const pool={[unitId]:source.pool[unitId].filter(i=>i.instanceId===to)};
        prices=await compareGear({...source,pool},change,live,workers,budget,samples);
      }
      check(await api.read());
      for (const {seconds,before:current,after:prior} of prices)
        estimates.push({seconds,current,prior,pass:current>=minimumFor(seconds)*prior});
    } catch (error) {
      const event={event:'gear-review-deferred',id:change.unitId,slot:change.slot,
        reason:error.message.slice(0,100),elapsed:Math.round(performance.now()-started)};
      if (ordinary && retries && event.reason==='Equipment review timed out') {
        const at=clock(),until=Math.min(at+30000,deadline-60000);
        if (at>=now && until>at) {
          retries.set(trial,{at,until,review:trial.review,change:trial.change,
            epoch:first.epoch,equipped:first.equipped});
          event.retryMs=until-at;
        }
      }
      log(event);
      return;
    }
  } else for (const seconds of [10,30]) {
    const damage=[];
    for (const gear of [null,change]) {
      const result=await api.simulate([],samples,null,null,seconds,gear,first.favoriteTimes);
      if (result?.epoch!==first.epoch || !(Number.isFinite(result?.damage) && result.damage>0) ||
          stopped() || !valid(await api.read())) return;
      damage.push(result.damage);
    }
    const [current,prior]=damage;
    estimates.push({seconds,current,prior,pass:current>=minimumFor(seconds)*prior});
  }
  const at=clock();
  if (stopped() || !(at>=now)) return;
  const timing=parallel?{parallel:true,elapsed:at-now}:{};
  if (forRow) {
    const renewedAt=trial.review?.at??trial.at;
    if (at>renewedAt && trial.until-at>180000 && at-Date.parse(pick.time)<=600000)
      return {[control?'rowControl':'rowReview']:{at,pick:pick.time,renewedAt,estimates,samples,
        ...(layout?{layout:JSON.stringify(layout)}:{}),
        endTick:first.endTick,epoch:first.epoch,...timing,...(replayMs!=null?{replayMs}:{}),...(sameBattle?{sameBattle}:{})}};
    return;
  }
  if (reprice) {
    if (at<pair.expires+180000) return {recheck:{at,estimates,samples,endTick:first.endTick,epoch:first.epoch,...timing}};
    return;
  }
  if (!(at<trial.until+(confirm?180000:0))) return;
  const renew=estimates.every(t=>t.pass);
  const until=renew?at+1800000:trial.until;
  return {until,...(renew?{status:'active'}:{}),
    review:{at,until:trial.until,renew,estimates,samples,confirmed:confirm,endTick:first.endTick,epoch:first.epoch,...timing}};
}

// Manual research command only. Require evidence that a recent automatic
// bulk recommendation reversed this trial, with no intervening takeover.
export function automaticReversal(previous,events,now) {
  if (previous?.status!=='slot-changed' || previous.recovered || previous.undo ||
      !previous.change || !previous.review?.estimates?.length ||
      ![10,30].every((seconds,i)=>{
        const e=previous.review.estimates[i];
        return e?.seconds===seconds && e.prior>0 && e.current>=1.02*e.prior;
      })) return false;
  const i=events.findLastIndex(e=>e.event==='gear-release');
  const release=events[i],outcome=events[i+1],equip=events[i-1];
  const at=Date.parse(release?.time);
  return release?.reason==='slot-changed' && equip?.event==='equip' && equip.success===true &&
    at>=previous.until && now>=at && now-at<600000 &&
    at>=Date.parse(equip.time) && at-Date.parse(equip.time)<5000 &&
    outcome?.event==='outcome' && outcome.action==='equip' && outcome.result==='observed' &&
    outcome.equipmentChanged===true && !events.slice(i+2).some(e=>
      ['control-change','attached','disconnected','equip'].includes(e.event) ||
      (e.event==='paused' && ['player','grace'].includes(e.reason)));
}

export async function tryGear(api,first,change,undo,persist,stopped,recovered=false,report,workers,previous) {
  const keys=['levels','formation','equipped','progress','gear','endTick','epoch'];
  const guard=Object.fromEntries(keys.map(k=>[k,first[k]]));
  const check=s=>{
    if (stopped() || !api.canWear || !safe(s,first.epoch) || s.phase!=='result' || s.resultLeft<1.6 ||
        ((recovered || report) && nearRecruit(s,20)) ||
        keys.some(k=>s[k]!==guard[k]) || s.worn[change.unitId]?.[change.slot]!==change.from)
      throw new Error('Gear trial interrupted or slot changed');
  };
  check(first);
  let evidence;
  const estimates=[];
  let others=gearTrials(previous).filter(t=>t.status==='active' && (!undo || t!==previous));
  const rolling=!undo && doubleCarry(others);
  const prior=undo && previous?.priorSlot;
  if (prior && (prior.status!=='active' || prior.change.unitId!==change.unitId ||
      prior.change.slot!==change.slot || prior.change.to!==change.to ||
      previous.change.to!==change.from || previous.change.from!==change.to))
    throw new Error('Wrong prior slot');
  if (rolling && (!report || !canPairGear(previous,first,Date.now(),report.change)))
    throw new Error('Another equipment trial is protected');
  let samples=recovered || report?160:80;
  if (report) {
    if (undo || recovered || ['unitId','slot','from','to'].some(k=>report.change?.[k]!==change[k]))
      throw new Error('Wrong equipment proposal');
    const started=performance.now();
    const snapshot=await api.capture(true);
    evidence=confirmGearEvidence(report,snapshot,first.epoch,Date.now());
    if (!evidence) throw new Error('Stale or inconclusive equipment review');
    check(await api.read());
    if (rolling && !successorEvidence(evidence)) throw new Error('Insufficient successor evidence');
    if (!rolling && strongSix(change,evidence)) samples=40;
    const control=async()=>{
      const current=await liveGearControl(api,first,snapshot,check);
      if ((rolling || others.length===3) && !carriesTeam(current,change.unitId)) throw new Error('Carry changed before wear');
      return current;
    };
    estimates.push(...await priceGear(snapshot,change,control,workers,
      (first.resultLeft-1.8)*1000-(performance.now()-started),rolling?undefined:evidence));
    if (rolling && !estimates.every(v=>v.after>=v.before*1.03))
      throw new Error('Insufficient current successor gain');
    check(await api.read());
    if (!confirmGearEvidence(report,snapshot,first.epoch,Date.now())) throw new Error('Expired equipment review');
  } else if (!undo && api.capture) {
    const inventory=await api.capture(true);
    check(await api.read());
    const item=inventory?.pool?.[change.unitId]?.find(i=>i.instanceId===change.to && i.slot===change.slot);
    if (!item || item.quality>5) throw new Error('Ordinary gear trial requires an eligible Q1-Q5 item');
  }
  if (!report && !undo) for (const [seconds,threshold] of [[10,recovered?1.02:1.05],[30,1.02]]) {
    const sim=gear=>api.simulate([],samples,null,null,seconds,gear,first.favoriteTimes);
    const before=await sim();
    check(await api.read());
    const after=await sim(change);
    check(await api.read());
    if (![before,after].every(x=>x?.epoch===first.epoch && Number.isFinite(x.damage) && x.damage>0) ||
        after.damage<before.damage*threshold) throw new Error('Insufficient gear gain or interrupted forecast');
    estimates.push({seconds,before:before.damage,after:after.damage});
  }
  const now=Date.now();
  const record={change,undo,estimates,samples,recovered,at:now,until:now+1800000,endTick:first.endTick,epoch:first.epoch,status:'pending',
    ...(evidence?{evidence}:{})};
  if (rolling) {
    const old=others.find(t=>t.change.unitId===change.unitId && t.change.slot===change.slot);
    const {priorSlot,...receipt}=flatTrial(old);
    record.priorSlot=receipt;
    record.excluded=[...new Set([...(old.excluded??[]),old.change.from])];
    others=others.filter(t=>t!==old);
  }
  if (others.length>3 || (!undo && (!canPairGear(previous,first,now,report?.change??change) ||
      (others.length && !evidence?.eligible)))) throw new Error('Another equipment trial is protected');
  Object.assign(record,companions(others));
  const retained=priorRetention(previous,change,first,now);
  if (retained) record.retained=retained;
  // Q6 is deliberately excluded from the ordinary CLI and recovery
  // shortcuts. Only a fully checked trial or its explicit undo may wear it.
  if (undo || (evidence?.eligible && report.change.quality===6)) guard.reviewedSix=true;
  persist(record);
  if (stopped() || !await api.wear(change,guard) ||
      (await api.read()).worn[change.unitId]?.[change.slot]!==change.to)
    throw new Error('Unconfirmed change, inspect current equipment before retrying');
  record.status=undo?'restored':'active';
  // An explicit undo returns the old term with its original expiry.
  // Never use a reversal as a renewal or rebuild a chain of undos.
  if (prior) {
    const status=Date.now()<prior.until?'active':'expired';
    persist({...prior,status,...companions(others),...(retained?{retained}:{}),
      reverted:{at:now,change}});
  } else persist(record);
  return record;
}

async function trial(args) {
  let previous=readTrial();
  const undo=args.length===1 && args[0]==='undo';
  const recover=args.length===2 && args[0]==='recover';
  const reviewed=args.length===2 && args[0]==='reviewed';
  if (previous?.status!=='active' && !gearTrials(previous).some(t=>t.status==='pending')) {
    const active=gearTrials(previous).filter(t=>t.status==='active').map(flatTrial);
    if (active.length) previous={...active[0],...companions(active.slice(1))};
  }
  if (gearTrials(previous).some(t=>t.status==='pending') || undo!==(previous?.status==='active'))
    throw new Error('Check the local trial and current slot');
  if (!reviewed && !recover && !undo && args.length!==4) throw new Error('Supply unit ID, slot, old instance and new instance');
  const [unitId,slot,from,to]=args;
  if (recover) {
    const events=recentEvents(local);
    if (!automaticReversal(previous,events,Date.now())) throw new Error('No confirmed automatic reversal');
  }
  if (reviewed) os.setPriority(0,os.constants.priority.PRIORITY_BELOW_NORMAL);
  const report=reviewed?JSON.parse(fs.readFileSync(args[1],'utf8').replace(/^\uFEFF/,'')):undefined;
  const change=undo?reverse(previous.change):recover?previous.change:reviewed?report.change:{unitId,slot,from,to};
  const stopped=()=>fs.existsSync(path.join(local,'stop'));
  const {cdp}=await attach();
  try {
    const api=await bind(cdp);
    const {epoch}=await api.read();
    if (recover && Number(args[1])!==epoch) throw new Error('Control changed after audit');
    for (let i=0;i<60;i++) {
      const s=await api.read();
      if (stopped() || !safe(s,epoch) || ((recover || reviewed) && nearRecruit(s,20))) throw new Error('Game busy or control changed');
      if (s.phase==='result' && s.resultLeft>=8.5) {
        console.log(JSON.stringify(await tryGear(api,s,change,undo,saveTrial,stopped,recover,report,undefined,previous)));
        return;
      }
      await sleep(375);
    }
    throw new Error('No safe settlement');
  } finally { cdp.close(); }
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)
  await withPilotLock(local,profile,()=>trial(process.argv.slice(2)));
