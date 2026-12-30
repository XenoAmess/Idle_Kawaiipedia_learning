import {personalStarCap,selectedCount} from './star-focus.mjs';
import {nearRecruit} from './rounds.mjs';
import {analysisChild} from './analysis-child.mjs';
import {fork} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import os from 'node:os';

const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const roundsPerTurn=6;
const goalOf=x=>x?{id:x.id,kind:x.kind}:null;
const selected=(queue,goal)=>queue.findIndex(x=>x.id===goal?.id && x.kind===goal?.kind);
const emptyPairs=s=>s?.worn && Object.values(s.worn).filter(x=>!x?.weapon && !x?.jewel).length;
// Only a change of focus or the loss of the personal bonus changes this
// part of the quote. Ordinary star drops do not restart a full valuation.
const starQuote=c=>{
  if (!c?.huntIds || !Object.hasOwn(c,'starId')) return;
  const ids=new Set([...c.huntIds,c.starId].filter(Boolean));
  const below=[...ids].filter(id=>{
    const n=id===c.starId ? selectedCount(c) : c.copies?.[id]?.star;
    return Number.isSafeInteger(n) && n>=0 && n<personalStarCap;
  });
  return {id:c.starId,below};
};
const poolChange=(prev,s,roster=s?.roster)=>{
  if (!prev.queue || !Number.isSafeInteger(roster)) return;
  const empty=emptyPairs(s);
  if (empty!==undefined && empty!==(prev.emptyPairs ?? 0)) return 'empty equipment slots changed';
  if (prev.pricedRoster!==roster) return 'candidate pool changed';
  const c=s?.collection;
  if (prev.starQuote && c && Object.hasOwn(c,'starId')) {
    if (prev.starQuote.id!==c.starId) return 'star focus changed';
    if (prev.starQuote.below.some(id=>{
      const n=id===c.starId ? selectedCount(c) : c.copies?.[id]?.star;
      return Number.isSafeInteger(n) && n>=personalStarCap;
    })) return 'personal star cap reached';
  }
  if (!prev.roomChecked && prev.queue.length===prev.capacity && prev.search &&
      prev.queue.some(x=>x.id!==prev.search.id && roomEntry(x))) return 'review inactive room search';
  const owned=c?.q6Jewels;
  if (Array.isArray(owned) && (!prev.q6Pursuit || prev.q6Pursuit.some(id=>owned.includes(id))))
    return 'jewel inventory changed';
};
const sameQueue=(a,b)=>same(a?.map(goalOf),b?.map(goalOf));
const target=c=>c.search ? {id:c.search.id,kind:c.search.kind} : null;
// On full boards neither duplicate inventory nor a read flag changes
// damage or first-copy availability. Preserve both the mounted counts
// and the complete set of owned kinds, including unplaced first copies.
function boardQuote({boards,mounted,free,revision}) {
  if (!boards?.length || !boards.every(b=>b.pin===0 && b.sticker===0) ||
      !mounted || !Array.isArray(free)) return revision;
  const inventory=new Set([...Object.keys(mounted),...free.map(x=>x.kind+'/'+x.id)]);
  return [mounted,[...inventory].sort()];
}
const key=s=>JSON.stringify([s.epoch,s.formation,s.equipped,s.roster,s.zenith?.raised,
  s.collection.huntIds,s.collection.huntLimit,s.collection.starId,s.collection.starRevision,
  boardQuote(s.collection),s.collection.q6Jewels,target(s.collection)]);
const free=(s,limit=1750)=>s.collection?.huntIds && !s.paused && !s.focused && s.mode==='normal' &&
  s.view==='home' && !s.skillActive && !s.fever.ready && s.fever.charge<limit &&
  !s.fever.running && !nearRecruit(s);

// An earned first copy can clear the shared guarantee during FEVER.
// Carry just the next missing identity to the first safe settlement.
// Never let an interruption or a different owner restore that intention.
function validFeverFollow(follow,s,now) {
  const c=s?.collection;
  return !!(c && s.epoch===follow.epoch && !s.focused && !s.paused &&
    s.mode==='normal' && s.view==='home' && !c.search && c.huntLimit===follow.ids.length &&
    same(c.huntIds,follow.ids) && c.copies?.[follow.from.id]?.[follow.from.kind]>0 &&
    c.copies?.[follow.goal.id]?.[follow.goal.kind]===0 &&
    now>=follow.feverAt && now-follow.feverAt<300000);
}

// A passive first copy can arrive one FEVER fight before the active
// owner also finishes. Keep only one still-missing identity and turn
// count. No price, scheduled rotation or write survives the first drop.
function successor(queue,from,c) {
  if (!Array.isArray(queue) || queue.length<2 || queue.length>c.huntLimit ||
      new Set(queue.map(x=>x.id)).size!==queue.length) return;
  const i=selected(queue,from);
  const next=i<0 ? undefined : [...queue.slice(i+1),...queue.slice(0,i)]
    .find(x=>c.huntIds.includes(x.id) && c.copies[x.id]?.[x.kind]===0);
  if (next && Number.isSafeInteger(next.turns) && next.turns>0 && Number.isSafeInteger(next.turns*roundsPerTurn))
    return {goal:goalOf(next),turns:next.turns};
}

function fullBoardSearch(boards,search,queue) {
  return ['sticker','pin'].includes(search?.kind) && Array.isArray(boards) && boards.length>0 &&
    boards.every(b=>b?.[search.kind]===0) && queue?.length===1 && queue[0]?.rate===0 &&
    same(goalOf(queue[0]),search);
}

// Room objects lack a direct damage quote, but a useful rotation must
// not be replaced on that fact alone. Keep the current guarantee and
// check both retained odds and value on every damage panel.
const roomEntry=x=>['cd','lamp','plate'].includes(x?.kind) && x.rate===0 &&
  x.turns===1 && Number.isSafeInteger(x.wins) && x.wins>=0 && x.wins<=roundsPerTurn;
function improvesRoomSlot({current,best},retained,search) {
  const old=current.queue.find(x=>!retained.includes(x.id));
  const added=best.queue.find(x=>!retained.includes(x.id));
  if (!roomEntry(old) || !['star','sacrament','relic'].includes(added?.kind) ||
      !(Number.isFinite(added.rate) && added.rate>0 && added.turns===1) ||
      !Array.isArray(current.targets) || !Array.isArray(best.targets) ||
      selected(best.queue,search)<0 || selected(current.queue,search)<0 ||
      !(current.score>0 && best.score-added.rate>current.score*1.005)) return false;
  const before=id=>current.targets.find(x=>x.id===id);
  const after=id=>best.targets.find(x=>x.id===id);
  const sameOdds=(a,b)=>Number.isFinite(a?.chance) && a.chance>0 && a.chance<=1 &&
    a.chance===b?.chance && Number.isFinite(a.yield) && Number.isFinite(b.yield);
  const a=before(old.id),b=after(added.id);
  return sameOdds(a,b) && b.yield-added.rate>a.yield && retained.every(id=>{
    const q=current.queue.find(x=>x.id===id),r=best.queue.find(x=>x.id===id);
    return q && r && q.kind===r.kind && q.turns===r.turns &&
      sameOdds(before(id),after(id)) && after(id).yield>=before(id).yield;
  });
}

// Filling unlocked slots takes priority over score thresholds. Use the
// central damage estimate for a vacancy. Protect working rotations from
// churn, but a spent queue has no active guarantee to interrupt.
export function huntPlan(reviews,ids,search,boards) {
  if (!Array.isArray(reviews) || reviews.length!==3) return;
  const {best,required,capacity,requiredSearches}=reviews[1];
  if (!Number.isSafeInteger(required) || required<1 || required>capacity || ids.length>required ||
      !reviews.every(r=>same(r.current.ids,ids) && r.capacity===capacity && r.required===required &&
        r.best.ids.length===required && new Set(r.best.ids).size===required &&
        Number.isFinite(r.best.score) && Number.isFinite(r.current.score))) return;
  // Treat missing non-gear assignments like vacancies, with the same
  // central-panel selection. Never trade away coverage on a score tie.
  const coverage=team=>Array.isArray(team.queue) && new Set(team.queue.map(x=>x.id)).size===team.queue.length &&
    team.queue.every(x=>team.ids.includes(x.id) && x.kind);
  if (requiredSearches!==undefined && (!Number.isSafeInteger(requiredSearches) ||
      requiredSearches<0 || requiredSearches>required ||
      !reviews.every(r=>r.requiredSearches===requiredSearches && coverage(r.best) &&
        r.best.queue.length===requiredSearches && same(goalOf(r.best.queue[0]),r.best.search) &&
        coverage(r.current) && r.current.queue.length===reviews[1].current.queue.length))) return;
  const incomplete=reviews[1].current.queue?.length<requiredSearches;
  const retained=ids.filter(id=>best.ids.includes(id));
  const next=[...retained,...best.ids.filter(id=>!ids.includes(id))];
  const goal=best.search || (next.includes(search?.id)?search:null);
  const exhausted=!search && best.search && next.includes(best.search.id) &&
    reviews.every(r=>r.current.queue?.length===0 && !r.current.search &&
      same(goalOf(r.best.queue?.[0]),best.search));
  // A non-gear guarantee can have no immediate use on a full board.
  // Preserve every other slot and demand that even the new roster's
  // natural drops cover the old total before counting its guarantee.
  const blocked=search && retained.length===required-1 &&
    ids.includes(search.id) && !next.includes(search.id) && next.includes(best.search?.id) &&
    ['star','sacrament','relic'].includes(best.search?.kind) && reviews.every(r=>{
      const old=r.current.queue,queue=r.best.queue;
      return fullBoardSearch(boards,search,old) &&
        queue?.length===1 && same(goalOf(queue[0]),best.search) &&
        Number.isFinite(queue[0].rate) && queue[0].rate>0 &&
        r.best.score-queue[0].rate>=r.current.score;
    });
  const upgrade=requiredSearches===required && ids.length===required && !incomplete &&
    retained.length===required-1 && retained.includes(search?.id) &&
    reviews.every(r=>improvesRoomSlot(r,retained,search));
  const threshold=(same(ids,next) && !search) || exhausted || blocked || upgrade ? 1 : 1.03;
  if (same(ids,next) && same(goal,search)) return;
  if (ids.length===required && !incomplete && !reviews.every(r=>same(r.best.ids,best.ids) &&
      same(r.best.search,best.search) && r.current.score>=0 && r.best.score>r.current.score*threshold)) return;
  return {next,goal:upgrade?search:goal};
}

// A roster may be retained by the replacement threshold. Its own
// assignments must still run, including zero-damage room collectibles.
export function searchPlan(reviews,state,boards) {
  const change=huntPlan(reviews,state.ids,state.search,boards);
  const {current,best,required}=reviews[1];
  const next=change?.next || state.ids;
  if (next.length!==required) return;
  const queue=(change?best:current).queue;
  if (reviews[1].requiredSearches!==undefined && queue?.length!==reviews[1].requiredSearches) return;
  if (!queue?.length) return change;
  const keep=(sameQueue(queue,state.queue) || same(change?.goal,state.search)) && selected(queue,state.search)>=0;
  const goal=keep?state.search:goalOf(queue[0]);
  return {next,goal,queue};
}

// Three large improvements can still disagree on the winner. A retry
// may only advance pricing, never choose the names from an old report.
function splitReview(report,state) {
  return !state.manualUntil && !state.pending && state.search &&
    state.ids.length===state.capacity && report?.required===state.capacity &&
    report.capacity===state.capacity && !report.plan && same(report.current?.ids,state.ids) &&
    same(report.current.search,state.search) && report.best?.ids?.length===state.capacity &&
    !same(report.best.ids,state.ids) && report.margins?.length===3 &&
    report.margins.every(m=>Number.isFinite(m) && m>.03);
}

export class HuntController {
  constructor(saved,persist) {
    this.saved=saved;
    this.persist=persist;
    // Old partial rotations could favor natural drops over a missing
    // non-gear choice. Reprice once, preserving manual and pending holds.
    const reprice=!saved?.pending && !saved?.manualUntil && (
      (saved?.queue?.length===0 && !saved.search && !saved.checkedEmpty) ||
      (saved?.queue?.length<saved?.ids?.length && (saved.queue.length>0 || !saved.search) &&
        saved.requiredSearches===undefined));
    this.next=!reprice && (saved?.queue || saved?.manualUntil) ? (saved.next || 0) : 0;
  }
  // On upgrade, reprice a divided older schedule that did not yet
  // compare the same candidate across all three panels.
  resume(s,history,now) {
    const state=this.saved;
    if (!state || state.recheck || !state.queue?.length || !(state.next>now) ||
        !free(s) || !same(state.ids,s.collection.huntIds) || !same(state.search,target(s.collection)) ||
        state.capacity!==s.collection.huntLimit) return;
    const events=history.filter(e=>e.event.startsWith('hunt-'));
    const schedule=events.at(-1),review=events.at(-2);
    const at=state.next-1800000;
    if (schedule?.event!=='hunt-schedule' || review?.event!=='hunt-review' || review.split ||
        !(now>=at && Math.abs(Date.parse(schedule.time)-at)<1000 && Date.parse(review.time)<=at &&
          at-Date.parse(review.time)<600000) || !same(schedule.queue,state.queue) || !splitReview(review,state)) return;
    this.next=at+180000;
    this.record({...state,next:this.next,recheck:true});
    return {event:'hunt-reprice',reason:'split valuation',next:this.next};
  }
  record(state) {
    this.persist(state);
    this.saved=state;
  }
  close() {
    this.child?.kill();
    this.child=this.ready=this.pricing=this.follow=this.spare=undefined;
  }
  spawn() {
    return fork(import.meta.filename,[],{windowsHide:true,
      execArgv:['--experimental-vm-modules'],stdio:['ignore','ignore','ignore','ipc']});
  }
  // The child can only price its copy. A confirmed formation can take
  // a settlement while a full roster still has a working guarantee.
  // A successful move invalidates the old key before poll can save it.
  yieldsToConfirmedSwap(s) {
    if (!this.child) return true;
    const c=s.collection,state=this.saved;
    return !!(free(s) && state?.search && !state.pending && state.remaining!==0 &&
      state.ids.length===c.huntLimit && same(state.ids,c.huntIds) && same(state.search,target(c)));
  }
  // An offline speed replay has no game write path. Give a vacant
  // guarantee or newly unlocked slot one early result read, but never
  // start a review, rotate a working schedule or trust an old quote here.
  needsHandoff(s) {
    const state=this.saved,c=s.collection;
    const fever=s.fever.running && this.follow?.feverAt!=null &&
      this.follow.feverTick===s.endTick && this.follow.feverRound===s.fever.round &&
      Number.isSafeInteger(s.fever.round) && s.fever.round>=1 && s.fever.round<=9 &&
      s.fever.charge===0 && !s.fever.ready && s.resultLeft>=6 &&
      !s.paused && !s.focused && s.mode==='normal' && s.view==='home' && !s.skillActive && !nearRecruit(s);
    if (!(this.follow || this.ready) || !state || state.pending || !(fever || free(s,this.follow?1790:1750)) ||
        s.phase!=='result' || !(s.resultLeft>=5) || s.invites?.length || s.angelReady ||
        state.capacity!==c.huntLimit || !same(state.ids,c.huntIds) || !same(state.search,target(c))) return false;
    const plan=this.ready?.plan;
    return (!state.search && !!(this.follow?.goal || plan?.goal)) ||
      (state.ids.length<state.capacity && plan?.next?.length>state.ids.length);
  }
  // Protect only a live, unchanged quote, including the handoff to the
  // next result. A slow or abandoned worker cannot lock out upgrades.
  holdGear(s,now) {
    const quote=this.ready ?? this.pricing;
    return !!quote && now>=quote.at && now-quote.at<120000 && free(s) && quote.key===key(s);
  }
  observe(c,now=Date.now(),roster,s) {
    if (this.follow?.feverAt!=null && !validFeverFollow(this.follow,s,now)) this.follow=undefined;
    const fever=s?.fever?.running===true && s.mode==='normal' && s.view==='home' &&
      !s.focused && !s.paused && !s.invites?.length;
    const spare=this.spare;
    if (spare && (!fever || spare.epoch!==s.epoch || now<spare.at || now-spare.at>=300000 ||
        c?.huntLimit!==spare.ids.length || !same(c.huntIds,spare.ids) ||
        !same(this.saved?.search,spare.from) || c.copies?.[spare.goal.id]?.[spare.goal.kind]!==0))
      this.spare=undefined;
    if (!c?.huntIds || !c.copies || !Number.isSafeInteger(c.huntLimit) || c.huntLimit<1) return;
    const ids=c.huntIds,search=target(c),prev=this.saved,capacity=c.huntLimit;
    if (!prev) return this.record({ids,search,capacity,roster});
    if (prev.pending) return;
    if (same(ids,prev.ids) && same(search,prev.search)) {
      if (prev.capacity===capacity && (ids.length===capacity || prev.roster===roster)) {
        // A passive drop can retire the schedule while the selected
        // owner keeps earning wins. Count each safe result exactly once
        // through the pending review, without keeping any retired choice.
        const counting=search && (prev.queue?.length>1 || !prev.queue) &&
          Number.isSafeInteger(prev.remaining) && prev.remaining>=0;
        const tick=counting && prev.remaining>0 && s?.mode==='normal' && s.view==='home' &&
          s.phase==='result' && !s.fever.running && !s.focused && !s.paused &&
          Number.isSafeInteger(s.endTick) && s.endTick!==prev.lastTick;
        const clock=tick ? {lastTick:s.endTick,remaining:prev.remaining-1} :
          counting ? {lastTick:prev.lastTick,remaining:prev.remaining} : {};
        // A new recruit can compete even for a full roster. Reprice
        // schedules made before target-only entries were considered too.
        const reason=poolChange(prev,s,roster);
        if (reason && prev.next>now && !(prev.manualUntil>now)) {
          this.close();
          this.next=0;
          this.record({...prev,...clock,next:0});
          return {event:'hunt-reprice',reason,roster,emptyPairs:emptyPairs(s)};
        }
        if (!prev.queue && !prev.manualUntil && prev.next>now && !this.next) {
          this.record({...prev,next:0});
          return {event:'hunt-reprice',reason:'missing per-target schedule'};
        }
        if (prev.queue?.some(x=>c.copies[x.id]?.[x.kind]>0)) {
          this.close();
          this.next=0;
          const retained=search && !c.copies[search.id]?.[search.kind] ? clock : {};
          if (fever && Number.isSafeInteger(s.epoch) && ids.length===capacity && !(prev.manualUntil>now) &&
              search && c.copies[search.id]?.[search.kind]===0) {
            const next=successor(prev.queue,search,c);
            if (next) this.spare={...next,at:now,from:goalOf(search),ids:[...ids],epoch:s.epoch};
          }
          this.record({ids,search,capacity,roster,next:0,...retained});
          return {event:'hunt-reprice',reason:'queued item acquired',...retained};
        }
        const quote=prev.starQuote || (prev.queue && starQuote(c));
        if (tick) this.record({...prev,starQuote:quote,...clock});
        else if (quote && !prev.starQuote) this.record({...prev,starQuote:quote});
        return;
      }
      this.close();
      // Expire a shorter lineup's review timer on unlock or migration.
      // A manual edit still owns its grace period across restarts.
      if (ids.length<capacity) this.next=prev.manualUntil>now?prev.manualUntil:0;
      this.record({ids,search,capacity,roster,next:this.next,manualUntil:prev.manualUntil});
      return {event:'hunt-capacity',capacity,used:ids.length,next:this.next};
    }
    const earned=!!(same(ids,prev.ids) && prev.search && !search &&
      c.copies[prev.search.id]?.[prev.search.kind]>0);
    const fallback=this.spare;
    this.close();
    // A first copy clears the one native guarantee. Keep just the next
    // known missing choice, never the expired prices. Keep the FEVER
    // settlement identity separate from the ordinary fallback tick.
    if (earned && s && (fever || free(s,1790)) && s.phase==='result' && s.resultLeft>=5 &&
        Number.isSafeInteger(s.endTick) && Number.isSafeInteger(s.epoch) &&
        !(prev.manualUntil>now) && ids.length===capacity && prev.capacity===capacity) {
      const next=successor(prev.queue,prev.search,c) ?? fallback;
      if (next) this.follow={from:goalOf(prev.search),goal:next.goal,turns:next.turns,epoch:s.epoch,
        ...(fever?{feverAt:fallback?.at??now,ids:[...ids],feverTick:s.endTick,feverRound:s.fever.round}:{endTick:s.endTick})};
    }
    this.next=earned?0:now+900000;
    this.record({ids,search,capacity,roster,next:this.next,manualUntil:this.next});
    return {event:'hunt-observed',ids,search,earned,next:this.next};
  }
  async poll(api,s,now,log,stopped,formationBusy=false,advance) {
    if (this.follow?.feverAt!=null) {
      if (stopped() || !validFeverFollow(this.follow,s,now) || !Number.isSafeInteger(s.endTick) ||
          (this.follow.endTick!=null && this.follow.endTick!==s.endTick)) this.follow=undefined;
      else {
        if (s.fever.running) {
          // Only the settlement that cleared the previous guarantee.
          // A rejected preflight may still use the ordinary fallback.
          if (advance || !this.needsHandoff(s) || this.saved.manualUntil>now) return;
          const f=this.follow;
          this.follow=undefined;
          const result=await this.apply(api,s,now,{next:this.saved.ids,goal:f.goal,earned:f.from,
            turns:f.turns,feverRound:f.feverRound});
          if (result.event==='hunt-deferred') this.follow={...f,feverTick:undefined};
          log(result);
          return true;
        }
        // Defer pricing by at most one ordinary opening. A missed
        // settlement must never suppress the full review indefinitely.
        this.follow.endTick=s.endTick;
        if (s.phase==='battle') return;
      }
    }
    const follow=this.follow;
    if (follow && (s.paused || s.focused || follow.epoch!==s.epoch || follow.endTick!==s.endTick ||
        s.phase!=='result' || s.fever.ready || s.fever.running)) this.follow=undefined;
    if (!this.saved || this.saved.pending || !free(s,this.follow?1790:1750) || stopped() ||
        !Number.isSafeInteger(s.collection.huntLimit) || this.saved.capacity!==s.collection.huntLimit) return;
    const state=this.saved;
    if (!same(state.ids,s.collection.huntIds) || !same(state.search,target(s.collection))) return;
    // While gathering first-clear samples only the search on the same
    // roster may change. A launchable result always goes to the seal.
    const canSwitch=s.phase==='result' && s.resultLeft>=3 &&
      (!advance || (advance.missing>0 && s.resultLeft>=5));
    if (this.follow) {
      this.follow=undefined;
      if (canSwitch && s.resultLeft>=5 && !state.search && !s.invites?.length && !(state.manualUntil>now) &&
          state.ids.length===state.capacity && state.ids.includes(follow.goal.id) &&
          s.collection.copies?.[follow.goal.id]?.[follow.goal.kind]===0) {
        log(await this.apply(api,s,now,{next:state.ids,goal:follow.goal,earned:follow.from,turns:follow.turns}));
        return true;
      }
      if (!free(s)) return;
    }
    // A full repricing can take several settlements. Rotate the one
    // native guarantee on time, unless a fresh proposal is already ready.
    // Stop the old child first so a late reply cannot undo this rotation.
    const {queue,remaining}=state;
    const rotating=queue?.length>1 && state.ids.length===state.capacity &&
      (queue.length===state.ids.length || queue.length===state.requiredSearches) &&
      !(state.manualUntil>now) && selected(queue,state.search)>=0;
    if (rotating && remaining===0 && !this.ready &&
        now>=(this.retryAt || 0) && canSwitch) {
      if (this.child) this.close();
      const i=selected(queue,state.search);
      const goal=goalOf(queue[(i+1)%queue.length]);
      log(await this.apply(api,s,now,{next:state.ids,goal,queue,rotate:true}));
      return true;
    }
    if (this.child || now<this.next) return;
    if (this.ready) {
      if (this.ready.key!==key(s) || now-this.ready.at>600000) {
        // A fresh formation can invalidate a finished quote while the
        // guarantee is empty. Retry once at the next safe opening. Never
        // reuse a stale target, skip manual grace or loop on repeated drift.
        const {at,epoch,plan}=this.ready;
        const missing=(!state.search && plan.goal) ||
          (state.ids.length<state.capacity && plan.next.length>state.ids.length);
        const urgent=missing && Number.isSafeInteger(epoch) && epoch===s.epoch &&
          now>=at && now-at<120000 && !(state.manualUntil>now) && !(now<this.emptyRetryAt);
        this.ready=undefined;
        this.next=urgent?0:now+60000;
        if (urgent) this.emptyRetryAt=now+120000;
        log({event:'hunt-deferred',reason:'build or control changed',...(urgent?{retryEmpty:true}:{})});
        return;
      }
      const {plan}=this.ready;
      const roster=same(plan.next,state.ids);
      // A local schedule needs no UI time or game save. Consume a fresh
      // unchanged quote in battle so it cannot tie up a gear slot.
      // Leave one second above the renderer's three-second floor for a
      // roster save. Recheck the quote and new tick at the next opening.
      if (!roster && (advance || !(s.resultLeft>=4))) return;
      if (!(roster && same(plan.goal,state.search)) && !canSwitch) return;
      log(await this.apply(api,s,now,plan));
      return true;
    }
    // Do not start a long review just before a scheduled handoff.
    // Keep a failed rotation from blocking a replacement search.
    if (rotating && remaining<=2 && !this.retryAt) return;
    // A formation replay can occupy many battles. Only routine repricing
    // of a functioning full lineup can wait for it. Never delay a vacancy,
    // a spent rotation, a ready save, or a newly acquired first kit.
    // A passive drop retires the queue, not the active owner's clock.
    // Reprice while that owner finishes their turn so a long formation
    // search cannot keep the empty schedule waiting for its last win.
    const retired=!state.queue && state.next===0 && Number.isSafeInteger(state.remaining) &&
      state.remaining>0 && !(state.manualUntil>now);
    if (formationBusy && !retired && !state.recheck && state.ids.length===state.capacity && state.search && state.remaining!==0 &&
        !poolChange(state,s) &&
        !fullBoardSearch(s.collection.boards,state.search,state.queue)) return;
    if (s.phase!=='battle' || !(s.battleLeft>=5)) return;
    this.next=now+60000;
    const p=await api.encounters('economy');
    if (!p || !same(p.hunted,this.saved.ids) || !same(target(p),this.saved.search) ||
        p.capacity!==s.collection.huntLimit || stopped()) return;
    const m=await api.capture();
    if (!m || stopped()) return;
    const r=await api.simulate([],8),end=await api.read();
    if (!r || r.epoch!==s.epoch || !free(end) || end.progress!==s.progress ||
        key(end)!==key(s) || end.levels!==s.levels || end.endTick!==s.endTick || stopped()) return;
    m.reference={damage:r.damage,dps:Object.fromEntries(r.units.map(u=>[u.id,u.dps]))};
    const child=this.child=this.spawn();
    const quote=this.pricing={key:key(s),at:now,epoch:s.epoch};
    log({event:'hunt-review-start',slots:p.hunted.length,capacity:p.capacity,listed:p.listed.length,
      targetOnly:p.listed.filter(u=>u.targetOnly).length,firstGear:p.listed.filter(u=>u.firstGear).length,
      ...(formationBusy?{duringFormation:true}:{})});
    child.once('message',report=>{
      if (this.child!==child) return;
      this.pricing=undefined;
      const at=Date.now();
      if (report.error) {
        this.next=at+300000;
        log({event:'hunt-error',message:report.error.slice(0,120)});
        return;
      }
      const {reviews,tiers,workers,fallback,fever}=report;
      const plan=searchPlan(reviews,this.saved,p.boards);
      const choice=plan && !same(plan.next,this.saved.ids)?reviews[1].best:reviews[1].current;
      const q6Pursuit=(choice.targets ?? []).filter(t=>t.jewel>0).map(t=>t.id);
      const change=plan && (!same(plan.next,this.saved.ids) || !same(plan.goal,this.saved.search));
      const summary={event:'hunt-review',...reviews[1],tiers,workers,fallback,fever,plan:change?plan:undefined,elapsed:at-now,
        margins:reviews.map(x=>x.current.score>0?x.best.score/x.current.score-1:null)};
      const split=plan && splitReview(summary,this.saved);
      const recheck=!!split && !this.saved.recheck;
      log({...summary,...(split?{split:reviews.map(r=>({ids:r.best.ids,search:r.best.search}))}:{})});
      if (plan) {
        this.ready={...quote,plan:{...plan,q6Pursuit,recheck}};
        this.next=0;
      } else {
        this.next=at+1800000;
        this.record({...this.saved,next:this.next,queue:[],checkedEmpty:true,requiredSearches:reviews[1].requiredSearches,recheck:false,
          pricedRoster:s.roster,emptyPairs:emptyPairs(s),starQuote:starQuote(s.collection),q6Pursuit});
      }
    });
    child.once('error',()=>log({event:'hunt-error',message:'worker startup'}));
    child.once('exit',()=>{if (this.child===child) this.child=this.pricing=undefined;});
    child.send({p,m});
    return true;
  }
  async apply(api,s,now,plan) {
    const {next,goal,queue,rotate}=plan,c=s.collection,state=this.saved;
    this.ready=undefined;
    const recheck=rotate?state.recheck:!!(plan.recheck || plan.earned);
    const nextReview=plan.earned?0:rotate?state.next:now+(recheck?180000:1800000);
    const active=queue?.find(x=>x.id===goal?.id && x.kind===goal?.kind);
    const updated={ids:next,search:goal,next:nextReview,recheck,capacity:c.huntLimit,roster:s.roster ?? state.roster,
      pricedRoster:rotate?state.pricedRoster:(s.roster ?? state.roster),
      emptyPairs:rotate?state.emptyPairs:emptyPairs(s),
      starQuote:rotate?state.starQuote:starQuote(c),
      q6Pursuit:rotate?state.q6Pursuit:(plan.q6Pursuit ?? []),
      ...(queue?{requiredSearches:queue.length,roomChecked:rotate?state.roomChecked:true}:{}),
      ...(plan.earned?{remaining:roundsPerTurn*plan.turns,lastTick:s.endTick}:{}),
      ...(active?{queue,remaining:roundsPerTurn*active.turns,lastTick:s.endTick}:{})};
    if (active && same(goal,state.search) &&
        Number.isSafeInteger(state.remaining) && state.remaining>=0)
      updated.remaining=Math.min(updated.remaining,state.remaining);
    if (same(next,state.ids) && same(goal,state.search)) {
      this.next=nextReview;
      this.record(updated);
      return {event:'hunt-schedule',targets:c.hunt,queue,remaining:updated.remaining};
    }
    this.next=now+60000;
    this.record({...state,pending:{next,goal,now}});
    const result=await api.selectSearch({action:'optimize',id:next[0],next,goal,choices:queue?.map(goalOf),q6Pursuit:updated.q6Pursuit,
      ids:state.ids,search:c.search,star:c.starId,capacity:c.huntLimit,epoch:s.epoch,endTick:s.endTick,
      ...(plan.earned?{earned:plan.earned}:{}),...(plan.feverRound?{feverRound:plan.feverRound}:{}),
      boardRevision:c.revision,starRevision:c.starRevision});
    if (result===null) {
      this.retryAt=now+15000;
      this.record(state);
      return {event:'hunt-deferred',reason:'changed',resultLeft:s.resultLeft};
    }
    const last=(await api.read()).collection;
    const verified=result?.verified===true && same(next,last?.huntIds) && same(goal,target(last));
    if (verified) {
      this.retryAt=undefined;
      this.next=nextReview;
      this.record(rotate ? updated : {...updated,starQuote:starQuote(last)});
    }
    return {event:'hunt-selected',previous:c.hunt,targets:last?.hunt,search:last?.search,rotate,queue,
      ...(plan.earned?{earned:plan.earned}:{}),...(plan.feverRound?{feverRound:plan.feverRound}:{}),
      verified,slots:next.length,capacity:c.huntLimit};
  }
}

if (process.send && import.meta.url===pathToFileURL(process.argv[1]).href) {
  os.setPriority(0,os.constants.priority.PRIORITY_BELOW_NORMAL);
  analysisChild(async ({p,m})=>{
    const {loadEstimator}=await import('./replay.mjs');
    const {compareHunts,feverMix}=await import('./hunt-value.mjs');
    const {readEvents}=await import('./event-log.mjs');
    const {local}=await import('./game.mjs');
    const {priceRoster}=await import('./hunt-workers.mjs');
    const engine=await loadEstimator({collection:true});
    const {values,tiers,workers,fallback}=await priceRoster(engine,m,p);
    const fever=feverMix(readEvents(local));
    return {reviews:compareHunts(engine,p,values,m.reference.damage/3,fever.share),tiers,workers,fallback,fever};
  });
}
