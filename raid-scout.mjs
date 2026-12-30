import {expansionSize,lateParty,lateSize} from './raid-plan.mjs';
import {fork} from 'node:child_process';
import os from 'node:os';
import {pathToFileURL} from 'node:url';
import {analysisChild} from './analysis-child.mjs';
import {tenControl,auditTen,minimumTenClearRate} from './raid-audit.mjs';
import {screenAlly,tenTiming} from './raid-search.mjs';
import {scoutRematch,weaponRoute} from './raid-weapons.mjs';
import {loadEstimator,workerEstimator} from './replay.mjs';

const fields={attack:'attack_up',rate:'crit_rate_up',mult:'crit_mult_up',speed:'speed_up'};

// Keep cumulative targets, never the original additional amounts. A later
// ordinary dose or completed qualification can only shrink the request.
export function tenTargets(control,result) {
  if (control.projectedSeven || !result?.passes || result.projectedSeven ||
      !Array.isArray(result.offers) || result.offers.length!==control.missing) return;
  const units=Object.values(control.snapshot.world.units),owners=[];
  for (const offer of result.offers) {
    // A projection assuming even one unfitted weapon is never a dose target.
    if (offer.weapon || offer.outfit) return;
    const matches=units.filter(u=>u.name===offer.name && u.constellation>0);
    const u=matches[0],goal={};
    if (matches.length!==1 || !u.id || owners.some(p=>p.id===u.id)) return;
    for (const [field,key] of Object.entries(fields)) {
      const used=u.permanentItemUses?.[key],n=offer[field]??0;
      if (![used,n,used+n].every(v=>Number.isSafeInteger(v)&&v>=0)) return;
      goal[field]=used+n;
    }
    owners.push({id:u.id,name:u.name,goal});
  }
  return {lead:control.lead,won:control.won,owners};
}

export function remainingTen(source,targets) {
  const w=source.world;
  const extra=expansionSize(w.satellite.raid?.best);
  if (targets?.weapons || !(extra || lateSize(w.satellite.raid?.best)) || w.satellite.raid.best!==(targets?.won??4) ||
      !source.rateCapped || source.rateCapped!==targets?.lead ||
      !targets.owners?.length || targets.owners.length>(extra?5:targets.won===7?4:3)) return;
  const remaining=[];
  for (const {name,id,goal} of targets.owners) {
    const unit=w.units[id],entry=w.satellite.byUnit[id];
    if (!unit || !(unit.constellation>0) || unit.name!==name) return;
    if (entry?.best===10) continue;
    if ((entry?.best??0)!==(entry?.equipped??0)) return;
    const offer={name};
    for (const [field,key] of Object.entries(fields)) {
      const used=unit.permanentItemUses?.[key],total=goal?.[field];
      if (![used,total].every(n=>Number.isSafeInteger(n)&&n>=0)) return;
      offer[field]=Math.max(0,total-used);
    }
    remaining.push(offer);
  }
  return remaining.length?remaining:undefined;
}

// Between full searches, a more developed ally may clear the same
// sequence with less. Screen only one owner's cheaper offers and spend
// at most one extra full audit. Never move any part of the bill to a peer.
export async function trimTen(engine,control,offers,original,screen=screenAlly,audit=auditTen) {
  if (![5,6].includes(control.won) || !original?.passes) return;
  const before=tenTiming(control,offers);
  if (before.refills<4) return;
  const anchor=offers.filter(o=>o.attack || o.mult).toSorted((a,b)=>b.rate-a.rate)[0];
  if (!anchor || anchor.rate<100) return;
  const owners=Object.values(control.snapshot.world.units).filter(u=>u.name===anchor.name && u.constellation>0);
  if (owners.length!==1) return;
  let best;
  for (const row of screen(engine,control,owners[0],anchor)) {
    if (row.name!==anchor.name || row.loss!==0 || !['rate','attack','mult'].every(k=>
        Number.isSafeInteger(row[k]) && row[k]>=0 && row[k]<=anchor[k])) continue;
    const next=offers.map(o=>o===anchor?{...o,rate:row.rate,attack:row.attack,mult:row.mult}:o);
    const {refills,windows}=tenTiming(control,next);
    if (refills>=before.refills || windows>=before.windows) continue;
    const power=row.attack+row.mult;
    if (!best || refills<best.refills || (refills===best.refills &&
        (power<best.power || (power===best.power && row.rate<best.rate))))
      best={next,refills,power,rate:row.rate};
  }
  if (!best) return;
  const check=await audit(engine,control,best.next);
  if (!check.passes || !(check.expected>=original.expected) ||
      check.allies?.length!==offers.length || !check.allies.every(a=>a.steps?.length && a.steps.every(t=>t.lower===1))) return;
  const trimmed={offers:best.next,...check};
  const reduced=tenTargets(control,trimmed);
  if (reduced) return {...trimmed,reduced,trim:{before:before.refills,after:best.refills,
    rate:original.cost.rate-check.cost.rate,attack:original.cost.attack-check.cost.attack,
    mult:original.cost.mult-check.cost.mult}};
}

function paidRate(spent) {
  const amounts=Object.values(spent?.crit_rate_up??{});
  if (amounts.every(n=>Number.isSafeInteger(n) && n>0)) return amounts.reduce((a,b)=>a+b,0);
}

export async function repriceTen(engine,source,samples,targets) {
  const offers=remainingTen(source,targets);
  if (!offers) return;
  const control=await tenControl(engine,source,{samples,expansion:!!expansionSize(targets.won)});
  if (control.missing!==offers.length) return;
  const original=await auditTen(engine,control,offers);
  const trimmed=targets.tryTrim && await trimTen(engine,control,offers,original);
  const result=trimmed || original;
  return {offers,...result,members:[...engine.raidMemberIds(source.world.satellite)].sort(),
    won:control.won,need:control.need,hp:engine.satelliteDefinition().angels[10+control.won].total};
}

const launch=()=>fork(import.meta.filename,[],{
  windowsHide:true,execArgv:['--experimental-vm-modules'],stdio:['ignore','ignore','ignore','ipc']
});

// A single low-priority child explores a detached copy. A late result
// never owns a forecast or writes into the dosing ledger.
export class TenScout {
  constructor(spawn=launch) { this.spawn=spawn; }
  next=0;
  close() {
    const child=this.child;
    this.child=undefined;
    child?.kill();
    this.targets=this.trimBase=this.confirmed=this.repricing=this.savedRoute=undefined;
    this.won=undefined;
    this.wake=false;
    this.refreshedAt=this.collectionRefresh=this.failedAt=undefined;
    this.powerReview=this.powerWindow=undefined;
    this.waitUntil=0;
    this.next=0;
  }
  // A cooperative handoff may keep cumulative goals, never an old
  // qualification, spending decision, or the search's original prices.
  handoff(s,pid,now) {
    const t=this.targets;
    if (!t || this.confirmed!==t || t.weapons || t.tryTrim || this.child ||
        t.won!==7 || s.raidBest!==7 || s.epoch!==this.epoch || s.focused || s.paused ||
        !(this.next>now+60000 && this.next<=now+1800000)) return;
    return {pid,epoch:this.epoch,at:now,until:this.next,lead:t.lead,owners:t.owners};
  }
  resume(s,pid,now,history) {
    const last=history.findLast(e=>['maintenance','attached','control-change','paused','disconnected'].includes(e.event));
    const r=last?.event==='maintenance' && last.raidGoals;
    if (!r || this.targets || this.child || s.focused || s.paused || s.mode!=='normal' || s.view!=='home' ||
        !Number.isSafeInteger(pid) || pid<=0 || pid!==r.pid || !Number.isSafeInteger(s.epoch) ||
        s.epoch!==r.epoch || s.raidBest!==7 || !r.lead || !Number.isSafeInteger(r.at) ||
        !Number.isSafeInteger(r.until) || !(now>=r.at && now-r.at<90000 && r.until>now+45000 &&
          r.until<=r.at+1800000) || !Array.isArray(r.owners) || ![1,2,3,4].includes(r.owners.length) ||
        new Set([r.lead,...r.owners.map(o=>o?.id)]).size!==1+r.owners.length ||
        !r.owners.every(o=>o?.id && o.name && Object.keys(fields).every(k=>
          Number.isSafeInteger(o.goal?.[k]) && o.goal[k]>=0))) return;
    this.epoch=s.epoch;
    this.savedRoute=r;
  }
  observe(s,now) {
    if (s.epoch!==this.epoch || s.paused || s.focused) {
      this.close();
      this.epoch=s.epoch;
    } else if (this.child && now-this.started>=(expansionSize(this.won)?360000:180000)) {
      this.close();
      this.next=now+60000;
      this.log({event:'raid-search-error',reason:'timeout'});
    } else if (this.wake && (this.targets || now>=this.next) && s.mode==='normal' && s.view==='home' && !s.fever?.running) {
      this.wake=false;
      return true;
    }
  }
  // A search may briefly defer ordinary surplus spending. This confers no
  // permission to dose. A failed or stale review cannot lock the rotation.
  refreshTraining(s,now,proof) {
    const p=proof?.plan;
    const rate=p?.cost?.rate>0 && s.items?.crit_rate_up>0;
    const power=!expansionSize(p?.won) && ((p?.cost?.attack>0 && s.items?.attack_up>0) ||
      (p?.cost?.mult>0 && s.items?.crit_mult_up>0));
    if (!this.targets || !(lateParty(p) || (expansionSize(p?.won) && expansionSize(p.won)===p.need)) || p.won!==(this.targets.won??4) || (!rate && !power) ||
        this.refreshedAt===proof.at || !(now>=proof.at && now-proof.at<120000) ||
        this.epoch!==s.epoch || proof.epoch!==s.epoch || s.paused || s.focused ||
        s.view!=='home' || s.mode!=='normal' || s.fever?.running || s.fever?.ready ||
        s.invites?.length ||
        this.lead!==p.lead || s.rateCapped!==p.lead ||
        ['formation','progress','equipped'].some(k=>!s[k] || proof[k]!==s[k])) return;
    const changed=[{id:p.lead,rank:p.rank},...p.picks].filter(q=>
      Number.isSafeInteger(q.rank) && q.rank>0 && Number.isSafeInteger(s.ranks?.[q.id]) &&
      s.ranks[q.id]>q.rank).map(q=>({id:q.id,from:q.rank,to:s.ranks[q.id]}));
    // A room stand can advance one ally's solo damage between two
    // settlements. It invalidates the entire route, including
    // doses intended for someone else. Never adjust the old price by hand.
    for (const q of p.picks) {
      const from=q.favoriteSeconds,to=s.favoriteTimes?.[q.id];
      if (Number.isSafeInteger(from) && from>=0 && Number.isSafeInteger(to) && to>from)
        changed.push({id:q.id,field:'favoriteSeconds',from,to});
    }
    // Even an unmounted drop can invalidate the strict write receipt.
    // A new quote must observe both revisions itself. Bound extra work
    // from frequent drops without throttling rank or favorite changes.
    // A paid route can have only power left. Its receipt still binds
    // both collection revisions, even with a zero chance requirement.
    if (!changed.length && (this.collectionRefresh==null || now-this.collectionRefresh>=60000)) {
      for (const [field,from] of [['revision',proof.revision],['starRevision',proof.star]]) {
        const to=s.collection?.[field];
        if (Number.isSafeInteger(from) && from>=0 && Number.isSafeInteger(to) && to>from)
          changed.push({field,from,to});
      }
      if (changed.length) {
        // Don't pay for another review just to defer non-urgent power.
        if (!rate && !this.reservePower(s,now,proof,p.cost,true)) return;
        this.collectionRefresh=now;
      }
    }
    if (!changed.length) return;
    this.refreshedAt=proof.at;
    if (rate) this.waitUntil=now+30000;
    if (power && this.powerReview?.proof!==proof) this.reservePower(s,now,proof,p.cost);
    return changed;
  }
  // An unfinished price may briefly delay a normal dose, never authorize
  // one. Rank changes and fresh quotes share the same per-minute limit.
  reservePower(s,now,proof,cost,pricing=false) {
    const available=s.items?.crit_rate_up,need=cost.rate;
    const valid=n=>Number.isSafeInteger(n) && n>=0;
    const late=lateParty(proof?.plan) && proof.plan.won>=5 && this.targets?.won===proof.plan.won;
    if (valid(available) && valid(need) && (s.fever?.charge<1650 || (late && s.fever?.charge<1800)) &&
        !s.fever.running && !s.fever.ready && !s.invites?.length &&
        !s.waiting?.some(([,left])=>left<=35)) {
      const items={};
      for (const field of ['attack','mult']) {
        const key=fields[field],stock=s.items[key],requested=cost[field];
        if (valid(stock) && stock>0 && valid(requested) && requested>0 &&
            Math.ceil(Math.max(0,need-available,requested-stock)/50)<Math.ceil(requested/50)) items[key]=stock;
      }
      if (Object.keys(items).length) {
        if (this.powerWindow==null || now-this.powerWindow>=60000) this.powerWindow=now;
        const until=Math.min(now+20000,this.powerWindow+30000);
        if (now>=this.powerWindow && now<until) {
          this.powerReview={items,until,proof,targets:this.targets,pricing};
          if (pricing) this.waitUntil=Math.max(this.waitUntil??0,until);
          return until;
        }
      }
    }
  }
  powerWait(s,now,proof) {
    const r=this.powerReview;
    // The dose guard closes before FEVER. Keep only stacks whose loss
    // would add a full stage-20 run, including the other power deficit.
    // A revision refresh may bridge that boundary only inside its
    // original short hold. It can never extend an expired price.
    if (s.fever?.charge>=1650) {
      const refreshing=r && r.targets===this.targets && now>=this.powerWindow && now<r.until;
      const price=proof || (refreshing && r.proof),p=price?.plan;
      if (!lateParty(p) || p.won<5 || this.targets?.won!==p.won || this.epoch!==s.epoch ||
          s.paused || s.focused || s.mode!=='normal' || s.view!=='home' || s.invites?.length ||
          s.fever.ready || s.fever.running || !(s.fever.charge<1800) ||
          this.lead!==p.lead || s.rateCapped!==p.lead || !Number.isSafeInteger(price.at) ||
          !(now>=price.at && now-price.at<120000) ||
          ['epoch','formation','equipped','progress'].some(k=>s[k]==null || price[k]!==s[k]) ||
          (proof && (price.revision!==s.collection?.revision || price.star!==s.collection?.starRevision))) return;
      const keys=['rate','attack','mult'];
      const valid=n=>Number.isSafeInteger(n) && n>=0;
      if (!keys.every(k=>valid(s.items?.[fields[k]]) && valid(p.cost?.[k]))) return;
      const refills=Math.ceil(Math.max(0,...keys.map(k=>p.cost[k]-s.items[fields[k]]))/50);
      const until=Math.min(price.at+120000,proof?Infinity:r.until);
      const held={};
      for (const k of ['attack','mult']) {
        const item=fields[k];
        if (Math.ceil(p.cost[k]/50)>refills && (proof || r.items[item]===s.items[item])) held[item]=until;
      }
      return Object.keys(held).length ? held : undefined;
    }
    if (!r || r.targets!==this.targets || !(now>=this.powerWindow && now<r.until) ||
        s.paused || s.focused || s.mode!=='normal' || s.view!=='home' ||
        s.fever?.ready || s.fever?.running || !(s.fever?.charge<1650) ||
        s.rateCapped!==this.lead || ['epoch','formation','equipped','progress'].some(k=>r.proof[k]!==s[k]))
      return;
    const held=Object.fromEntries(Object.entries(r.items).filter(([k,v])=>s.items[k]===v)
      .map(([k])=>[k,r.until]));
    // Spending the other half of a new refill would invalidate the
    // in-flight control before the pack-saving dose can be evaluated.
    if (r.pricing && Object.keys(held).length)
      for (const key of ['attack_up','crit_mult_up']) if (s.items[key]>0) held[key]=r.until;
    return held;
  }
  rateWait(s,now) {
    if (this.epoch===s.epoch && !s.paused && !s.focused && s.rateCapped &&
        s.rateCapped===this.lead && now>=this.started && now<this.waitUntil) return this.waitUntil;
    return 0;
  }
  reviewed(targets,quote,now=Date.now()) {
    if (targets && targets===this.targets) {
      // Growth can remove a planned tier-nine bonus. A weapon change
      // can also destroy the odds while the native forecast still clears.
      // Retire only a fully sampled miss for this party and owner.
      const extra=expansionSize(targets.won);
      const route=extra ? quote?.expansion===true && quote.need===extra :
        targets.won===7 && quote?.need===20;
      if (route && !targets.weapons && quote.won===targets.won &&
          quote.passes===false && !this.child && Number.isFinite(quote.expected)) {
        for (const ally of quote.allies??[]) for (const step of ally.steps??[]) {
          if (![9,10].includes(step.tier) || step.hits?.length!==4 || step.holdout?.length!==8 ||
              !targets.owners?.some(o=>o.name===ally.name)) continue;
          const hits=[...step.hits,...step.holdout],worst=Math.min(...hits);
          if (!hits.every(n=>Number.isSafeInteger(n) && n>=0 && n<=1024) ||
              step.lower!==worst/1024 || step.lower>=minimumTenClearRate) continue;
          const delay=Math.max(0,(this.failedAt??-Infinity)+300000-now);
          this.close();
          this.failedAt=now;
          this.next=delay ? now+delay : 0;
          this.wake=true;
          return {name:ally.name,tier:step.tier,worst,delay};
        }
      }
      if (this.repricing===targets) {
        if (!quote?.passes) {
          this.close();
          this.wake=true;
          return;
        }
        this.next=this.previousExpiry;
        this.repricing=undefined;
      }
      if (targets.tryTrim && quote?.passes && quote.reduced) this.targets=quote.reduced;
      this.confirmed=quote?.passes ? this.targets : undefined;
      this.waitUntil=0;
      this.powerReview=undefined;
    }
  }
  request(snapshot,samples,s,now,log,spent) {
    if (s.paused || s.focused || s.epoch!==this.epoch || s.mode!=='normal' ||
        s.view!=='home' || !snapshot.rateCapped) return;
    const won=snapshot.world.satellite.raid?.best;
    const extra=expansionSize(won);
    if (!lateSize(won) && !extra) return;
    if ((this.won!==undefined && this.won!==won) || (this.targets && (this.targets.won??4)!==won))
      this.close();
    this.won=won;
    if (this.savedRoute) {
      const {lead,owners,until,at}=this.savedRoute;
      this.savedRoute=undefined;
      const targets={lead,owners,won};
      if (won===7 && now>=at && now-at<120000 && until>now+45000 &&
          snapshot.rateCapped===lead && s.rateCapped===lead && remainingTen(snapshot,targets)) {
        this.lead=lead;
        this.trimBase={paid:paidRate(spent),at:now};
        this.previousExpiry=until;
        this.next=Math.min(until,now+60000);
        this.repricing=this.targets=targets;
        log({event:'raid-search-resumed',owners:owners.length,age:now-at,remaining:until-now});
        return targets;
      }
    }
    if (now<this.next) {
      if (extra) return this.lead===snapshot.rateCapped ? this.targets : undefined;
      if (this.repricing) return this.lead===snapshot.rateCapped ? this.targets : undefined;
      if (this.targets?.weapons) {
        // No dose reservation during an equipment review. A new tier,
        // paid stock or a change of carry invalidates the whole route.
        if ((won!==6 && won!==7) || this.lead!==snapshot.rateCapped ||
            Object.values(spent??{}).some(q=>Object.keys(q??{}).length)) {
          this.close();
          return;
        }
        return this.targets;
      }
      if (this.targets && this.lead===snapshot.rateCapped) {
        // An idle forecast can revisit the cost after a full rate batch.
        // Keep both the ordinary 30-minute search and the next power
        // receipt independent of this opportunistic check.
        if (this.targets.tryTrim) {
          const {tryTrim,...plain}=this.targets;
          this.targets=plain;
        }
        const paid=paidRate(spent);
        if (won>=5 && this.trimBase && now-this.trimBase.at>=300000 && paid-this.trimBase.paid>=96 &&
            s.rateCapped===this.lead && !s.fever?.running && !s.fever?.ready &&
            s.items?.crit_rate_up===0 && [s.items.attack_up,s.items.crit_mult_up].every(n=>
              Number.isSafeInteger(n) && n>=0 && n<6)) {
          this.trimBase={paid,at:now};
          this.targets={...this.targets,tryTrim:true};
        }
        this.wake=false;
        if (!this.waitUntil || now>=this.waitUntil) this.waitUntil=now+15000;
        if (s.rateCapped===this.lead && (s.items?.attack_up>0 || s.items?.crit_mult_up>0)) {
          const offers=remainingTen(snapshot,this.targets);
          if (offers) {
            const total=k=>offers.reduce((sum,row)=>sum+row[k],0);
            const cost={rate:total('rate'),attack:total('attack'),mult:total('mult')};
            const {epoch,formation,progress,equipped}=s;
            const until=this.reservePower(s,now,{epoch,formation,progress,equipped},cost,true);
            if (until) log({event:'raid-power-wait',cost,remaining:until-now});
          }
        }
      }
      return this.targets;
    }
    if (this.child) return;
    this.targets=this.repricing=this.confirmed=undefined;
    this.started=now;
    this.lead=snapshot.rateCapped;
    this.waitUntil=won>=7?0:now+90000;
    this.log=log;
    let child;
    const fail=error=>{
      if (child!==this.child) return;
      this.close();
      this.next=Date.now()+60000;
      log({event:'raid-search-error',reason:String(error).slice(0,120)});
    };
    try { child=this.child=this.spawn(); }
    catch (error) { return fail(error); }
    child.once('error',fail);
    child.once('exit',code=>fail('exit '+code));
    child.once('message',msg=>{
      if (child!==this.child) return;
      const at=Date.now();
      if (msg.targets && (msg.targets.won??4)!==won)
        return fail('wrong rematch');
      if (msg.error || at<now || at-now>=(extra?360000:180000)) return fail(msg.error || 'stale');
      this.child=undefined;
      this.targets=msg.targets;
      this.trimBase={paid:paidRate(spent),at:now};
      this.wake=!!this.targets;
      this.waitUntil=this.targets && !this.targets.weapons ? Math.min(this.waitUntil,at+20000):0;
      this.next=at+(this.targets?.weapons?300000:this.targets?1800000:600000);
      log({event:'raid-search',elapsed:at-now,loaded:!!this.targets,summary:msg.summary});
    });
    try { child.send({snapshot,samples,spent}); }
    catch (error) { return fail(error); }
    log({event:'raid-search-start'});
  }
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href && process.send) {
  os.setPriority(0,os.constants.priority.PRIORITY_BELOW_NORMAL);
  analysisChild(async ({snapshot,samples,spent})=>{
    const extra=expansionSize(snapshot.world.satellite.raid.best);
    if (!extra && !lateSize(snapshot.world.satellite.raid.best)) throw Error('Need a supported late rematch');
    const native=await loadEstimator({solo:true});
    const engine={...native,estimateDpsByUnit:workerEstimator(native.estimateDpsByUnit)};
    const control=await tenControl(engine,snapshot,{samples,expansion:!!extra});
    const {best,results,...counts}=await scoutRematch(engine,control,spent,control.won===6?4:6);
    // A late search only nominates cumulative goals on worn gear. A
    // new control and a complete rerun still have to price the entire party.
    const direct=!extra || best?.offers.some(o=>!o.attack && !o.mult && o.rate>0 && o.rate<=192 &&
      Object.values(snapshot.world.units).some(u=>u.name===o.name && snapshot.world.satellite.byUnit[u.id]?.best===9));
    const targets=direct ? tenTargets(control,best) ?? weaponRoute(control,best) : undefined;
    return {targets,summary:{...counts,need:control.need,offers:best?.offers?.map(({weapon,outfit,...row})=>
      outfit?{...row,slots:outfit.map(c=>c.slot)}:weapon?{...row,change:'weapon'}:row),packs:best?.packs,expected:best?.expected}};
  });
}
