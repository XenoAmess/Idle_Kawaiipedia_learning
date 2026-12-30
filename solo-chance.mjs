import {Worker,isMainThread,parentPort,workerData} from 'node:worker_threads';
import os from 'node:os';
import {changeGear,loadEstimator,replay,sameForecast,workerEstimator} from './replay.mjs';
import {expansionSize,lateSize} from './raid-plan.mjs';
import {reserveForTwenty} from './raid-reserve.mjs';
import {tenTrainingPlan} from './ten-dose.mjs';
import {repriceTen} from './raid-scout.mjs';
import {reviewWeapons} from './raid-weapons.mjs';
import {freeAdmission,tenPreparation,tenControl,shortlistAuditor} from './raid-audit.mjs';
import {permanentStats} from './growth.mjs';
import {compareTraining} from './raid-training.mjs';
import {soloTrials} from './solo-audit.mjs';
import {battleHz} from './battle-clock.mjs';

// If the forecast skipped training only because of the solo cooldown,
// restore the first eligible assessment instead of sleeping five minutes.
export function nextSoloForecast(sim,now,lastSolo) {
  const regular=now+(sim?300000:15000);
  const ready=lastSolo+240000;
  return sim?.trainingPending && now<ready ? Math.min(regular,ready) : regular;
}

// Leave the last few seconds of a normal fight and its first settlement
// tick free. The live estimator spans multiple ticks and cannot price
// a solo route across a change to the party or reward inventory.
export function soloOpeningDelay(s) {
  if (s.phase==='battle' && Number.isFinite(s.battleLeft) && s.battleLeft>=0 && s.battleLeft<3)
    return Math.ceil((1+s.battleLeft)*1000);
  if (s.phase==='result' && Number.isFinite(s.resultLeft) && s.resultLeft>9 && s.resultLeft<=10)
    return Math.ceil((s.resultLeft-9)*1000);
  return 0;
}

// A favorite minute already credited can leave ample time in this
// phase. Return to the normal decision loop first. Reuse no inputs
// and never request two accelerated forecasts on the same end tick.
export function retryFavoriteForecast(s,changed,elapsed,lastTick) {
  const left=s.phase==='battle'?s.battleLeft:s.phase==='result'?s.resultLeft:null;
  return Array.isArray(changed) && changed.length===1 && changed[0]==='favoriteSeconds' &&
    s.mode==='normal' && s.view==='home' && !s.paused && !s.focused && !s.fever?.running &&
    !s.fever?.ready && !s.invites?.length && Number.isSafeInteger(s.endTick) &&
    s.endTick>0 && s.endTick!==lastTick && Number.isFinite(elapsed) && elapsed>0 && elapsed<=2000 &&
    Number.isFinite(left) && left<=10 && left*1000-elapsed>=3250;
}

// A late snapshot can cross the settlement twice if retried exactly
// one normal cycle later. Aim one second into the next battle.
export function soloSnapshotRetry(s) {
  if (s.phase==='battle' && Number.isFinite(s.battleLeft) && s.battleLeft>=0 && s.battleLeft<=5)
    return Math.round(1000*(s.battleLeft+11));
  if (s.phase==='result' && Number.isFinite(s.resultLeft) && s.resultLeft>=0 && s.resultLeft<=10)
    return Math.max(5000,Math.round(1000*(s.resultLeft+1)));
  return 13000;
}

// The live launch requires *every* contender to retain the exact
// reviewed damage. A level or a favorite minute can change it even
// when the expected list of tier-ten winners stays the same.
export function qualificationInputs(route,snapshot) {
  if (route?.kind!=='qualify' || !Array.isArray(route.contenders)) return;
  return route.contenders.map(id=>{
    const unit=snapshot.world.units[id];
    return {id,rank:unit?.constellation,favoriteSeconds:unit?.favoriteSeconds??0};
  });
}

export function staleQualification(raid,s,now) {
  if (raid?.route?.kind!=='qualify' || raid.qualification?.accepted!==true ||
      raid.epoch!==s.epoch || s.paused || s.focused || s.view!=='home' ||
      s.mode!=='normal' || s.fever?.running || !(now>=raid.at && now-raid.at<300000) ||
      !Array.isArray(raid.inputs) || !s.ranks || !s.favoriteTimes) return;
  for (const {id,rank,favoriteSeconds} of raid.inputs) {
    if (Number.isSafeInteger(rank) && rank>0 && s.ranks[id]>rank)
      return {id,field:'rank',from:rank,to:s.ranks[id]};
    const current=s.favoriteTimes[id]??0;
    if (Number.isFinite(favoriteSeconds) && current>favoriteSeconds)
      return {id,field:'favoriteSeconds',from:favoriteSeconds,to:current};
  }
}

// Reprice a first qualification that unlocked tier nine but missed ten.
// Its new damage multiplier and a fresh all-clear are both mandatory.
// A second miss starts a new cooldown and cannot reuse this receipt.
export function qualificationMiss(events,path,at,now,epoch) {
  const id=path?.id;
  if (path?.route?.kind!=='qualify' || path.best!==9 || path.tier!==10 ||
      !Number.isSafeInteger(at) || !(now-at>=240000 && now-at<3600000)) return;
  const launch=events.findLast(e=>e.event==='solo' && e.success && e.target===id);
  const p=launch?.prediction,delta=Date.parse(launch?.time)-at;
  if (!(delta>=0 && delta<2000) || p?.id!==id || p.epoch!==epoch || p.retryAt!==undefined ||
      p.route?.kind!=='qualify' || p.route.won!==path.route.won || p.route.need!==path.route.need ||
      !(p.best>=0 && p.best<9 && p.tier===10) || p.qualification?.accepted!==true) return;
  const result=events.findLast(e=>e.event==='outcome' && e.action==='solo' && e.target===id);
  const elapsed=Date.parse(result?.time)-at;
  if (result?.result==='observed' && result.id===id && result.qualified===false &&
      result.before===p.best && result.best===9 && result.equipped===9 && result.targetTier===10 &&
      result.improved===true && elapsed>=5000 && elapsed<90000) return at;
}

export function retryQualified(raid,at,now) {
  const q=raid?.qualification;
  return Number.isSafeInteger(at) && raid?.retryAt===at && now-at>=240000 && now-at<3600000 &&
    raid.route?.kind==='qualify' && raid.best===9 && raid.tier===10 && raid.route.gain>=.01 &&
    q?.accepted===true && q.samples===512 && q.checks?.[0]?.id===raid.id &&
    q.checks[0].native===raid.predicted && q.checks[0].clears?.length===2 &&
    q.checks[0].clears.every(n=>n===256);
}

// Only a matched, observed miss from the current cooldown may earn a
// second attempt. A retry (even one that failed) cannot authorize another.
export function soloMisses(events,soloAt,now) {
  const pending=new Map(),misses={};
  for (const event of events) {
    if (event.event==='solo' && event.success) {
      const {target:id,prediction:p}=event;
      const at=soloAt[id],delta=Date.parse(event.time)-at;
      delete misses[id];
      pending.delete(id);
      if (p?.id===id && !p.route && p.retryAt===undefined && p.best>=1 && p.tier===p.best+1 &&
          delta>=0 && delta<2000 && now-at>=240000 && now-at<3600000)
        pending.set(id,{at,best:p.best});
    } else if (event.event==='outcome' && event.action==='solo') {
      const id=event.target,miss=pending.get(id);
      pending.delete(id);
      if (!miss || event.result!=='observed' || event.id!==id || event.improved!==false ||
          event.before!==miss.best || event.best!==miss.best || event.equipped!==miss.best ||
          event.targetTier!==miss.best+1) continue;
      const elapsed=Date.parse(event.time)-miss.at;
      if (elapsed>=5000 && elapsed<90000) misses[id]=miss;
    }
  }
  return misses;
}

// A retry must recoup the cost before the original cooldown would expire.
// Only count one tier, using the lower of two independent half-samples.
export function worthSolo(p,now=Date.now()) {
  const c=p?.chance;
  const retry=p?.retryAt!==undefined;
  if (!c || !Number.isInteger(p.best) || p.best<1 || p.tier!==p.best+1 ||
      !Number.isFinite(p.predicted) || !(c.need>0) || !(p.predicted>=0.75*c.need) ||
      (retry && !(Number.isSafeInteger(p.retryAt) && now-p.retryAt>=240000 && p.predicted>=c.need)) ||
      !(c.share>=0.1 && c.share<=1) || !(c.step>0 && c.step<=1) ||
      c.samples!==1024 || c.seedStart!==(retry?2560:512) || !Array.isArray(c.halves) || c.halves.length!==2 ||
      !c.halves.every(n=>Number.isInteger(n) && n>=0 && n<=512)) return false;
  const lower=Math.min(...c.halves)/512*c.share*c.step;
  const horizon=retry ? 3600-(now-p.retryAt)/1000-25 : 3600;
  return lower*horizon>=25 && Math.abs(p.gain-lower)<1e-10;
}

// A 0.1s solo median can include an attack that never fires at the
// actual tick rate. Count full clears, including for allies starting at 0.
export function qualifyOdds(engine,snapshot,path) {
  const route=path?.route,ids=route?.contenders;
  if (route?.kind!=='qualify' || !Array.isArray(ids) || !ids.length || ids.length>5 ||
      new Set(ids).size!==ids.length || ids[0]!==path.id ||
      ids.length+route.members?.length!==route.need ||
      snapshot.world.satellite?.raid?.best!==route.won) return;
  const {angels,base}=engine.satelliteDefinition();
  if (path.tier!==base || base!==10) return;
  const samples=512,seedStart=4096,goal=angels[base-1].total,checks=[];
  for (const id of ids) {
    const u=snapshot.world.units[id];
    if (!u || u.id!==id || !(u.constellation>0)) return;
    const sig=id===path.id && engine.getEquipmentModifiers?.(snapshot.world.equipment,id)?.weaponSignature;
    const periodMs=sig?.kind==='oathsword' && sig.seconds===4 ? 4000 : undefined;
    const result=soloTrials(engine,snapshot,u,{samples,seedStart,periodMs});
    if (!result || !(result.native>=goal) ||
        (id===path.id && (result.native!==path.predicted || result.best!==path.best))) return;
    // Normal ten-second battles alternate two starting phases. A 97%
    // overall clear rate can still be zero at the present settlement.
    const blocked=[];
    if (periodMs && result.clears.every(n=>n>=192)) {
      for (const {phase,total,clears} of result.phases) {
        if (clears || total<6) continue;
        let missed=0;
        for (let i=0;i<32;i++) {
          const d=engine.soloFight(snapshot.world,u,snapshot.stats[id],engine.seededRandom('phase:'+phase+':'+i),
            {seconds:engine.satelliteDefinition().duration,goal,step:1/battleHz,startMs:phase});
          if (!Number.isFinite(d) || d>=goal) break;
          missed++;
        }
        if (missed===32) blocked.push(phase);
      }
    }
    checks.push({id,name:u.name,native:result.native,clears:result.clears,median:result.median,
      ...(blocked.length?{blocked:blocked.sort((a,b)=>a-b)}:{})});
  }
  return {goal,samples,seedStart,checks,accepted:checks.every(c=>c.clears.every(n=>n>=192))};
}

// Only a complete panel for this exact late party can reopen a paid
// route. No evaluation from this step authorizes a battle or a dose.
function paidChecks(snapshot,path,q,ledger) {
  const r=path?.route,w=snapshot?.world,checks=q?.checks;
  if (r?.kind!=='qualify' || path.tier!==10 || !lateSize(r.won) || lateSize(r.won)!==r.need ||
      w?.satellite?.raid?.best!==r.won || !snapshot.rateCapped || r.leader!==snapshot.rateCapped ||
      q?.samples!==512 || q.seedStart!==4096 || !Array.isArray(checks) || !checks.length || checks.length>(r.won===7?4:3) ||
      !Array.isArray(r.members) || !Array.isArray(r.contenders) || checks.length!==r.contenders.length ||
      checks.length+r.members.length!==r.need || r.contenders[0]!==path.id ||
      new Set([...r.members,...r.contenders]).size!==r.need ||
      !checks.every((c,i)=>c?.id===r.contenders[i] && Array.isArray(c.clears) &&
        c.clears.length===2 && c.clears.every(n=>Number.isInteger(n) && n>=0 && n<=256))) return [];
  return checks.filter(c=>(w.satellite.byUnit[c.id]?.best??0)<10 &&
    ['attack_up','crit_mult_up','crit_rate_up'].some(k=>{
      const n=ledger?.[k]?.[c.id];
      return Number.isSafeInteger(n) && n>0 && w.units[c.id]?.permanentItemUses?.[k]>=n;
    }));
}

export function missedTraining(snapshot,path,qualification,spent) {
  return qualification?.accepted===false && paidChecks(snapshot,path,qualification,spent)
    .some(c=>c.clears.some(n=>n<192));
}

// An ally can pass the battle gate but still block the refill comparison.
// Only price surplus chance for one paid bottleneck.
export function rateContender(snapshot,path,q,spent) {
  const stock=snapshot?.world?.itemInventory?.crit_rate_up;
  if (q?.accepted!==true || !(q.goal>0) || !Number.isSafeInteger(stock) || stock<48) return;
  const paid=paidChecks(snapshot,path,q,spent);
  if (!paid.length || q.checks.some(c=>c.clears.some(n=>n<192))) return;
  const weak=q.checks.filter(c=>Math.min(...c.clears)<231);
  if (weak.length===1 && paid.includes(weak[0])) return weak[0].id;
}

export async function priceRateOnly(engine,snapshot,samples,{path,qualification,ledger}) {
  const id=rateContender(snapshot,path,qualification,ledger);
  if (!id) return;
  const control=await tenControl(engine,snapshot,{samples});
  const w=snapshot.world,u=w.units[id],ids=path.route.contenders;
  const members=[...engine.raidMemberIds(w.satellite)].sort();
  if (JSON.stringify(members)!==JSON.stringify(path.route.members) ||
      ids.length!==control.missing || new Set([...members,...ids]).size!==control.need) return;
  const paid=Object.values(ledger.crit_rate_up??{});
  if (paid.some(n=>!Number.isSafeInteger(n) || n<=0)) return;
  const limit=Math.min(400,4000-paid.reduce((sum,n)=>sum+n,0),
    Math.floor((100-snapshot.stats[id].critRate)*50+1e-6));
  const audit=shortlistAuditor(engine,control);
  // Keep the unchanged allies first so only the weak ally needs new
  // frame trials on each larger allocation. Stay on the cumulative grid.
  const fixed=ids.filter(k=>k!==id).map(k=>({name:w.units[k].name,attack:0,rate:0,mult:0,speed:0}));
  const used=u.permanentItemUses.crit_rate_up;
  for(let rate=100-used%100;rate<=limit;rate+=100) {
    const copy=structuredClone(snapshot),unit=copy.world.units[id];
    unit.permanentItemUses.crit_rate_up+=rate;
    Object.assign(copy.stats[id],permanentStats(unit));
    const test=soloTrials(engine,copy,unit,{samples:512,seedStart:4096});
    if (!test || test.native<qualification.goal || !test.clears.every(n=>n>=231)) continue;
    const offers=[...fixed,{name:u.name,attack:0,rate,mult:0,speed:0}];
    const trial=await audit(offers);
    if (!trial.passes) continue;
    const hp=engine.satelliteDefinition().angels[10+control.won].total;
    const training=tenTrainingPlan(snapshot,{...trial,offers,hp,members,won:control.won,need:control.need});
    if (training) return {training,clears:test.clears};
  }
}

async function evaluateSolo(engine,snapshot,watch,samples,path) {
  if (!snapshot.reference || !sameForecast(snapshot.reference,
    await replay(engine.estimateDpsByUnit,snapshot,{seconds:30,samples}))) throw new Error('Solo forecast mismatch');
  const {angels,base}=engine.satelliteDefinition();
  const evaluated=[];
  for (const {id,best,predicted,retryAt} of watch.slice(0,2)) {
    const unit=snapshot.world.units[id];
    if (!unit || best<1 || !(best<base)) continue;
    const seedStart=retryAt===undefined ? 512 : 2560;
    const result=soloTrials(engine,snapshot,unit,{samples:1024,seedStart});
    if (!result || result.native!==predicted || result.best!==best) continue;
    const {need,share,samples:count,halves,median}=result;
    const step=(angels[best].damage-angels[best-1].damage)/(1+angels[best-1].damage);
    const gain=Math.min(...halves)/512*share*step;
    const chance={seedStart,samples:count,halves,need,share,step,median};
    evaluated.push({id,name:unit.name,best,tier:best+1,predicted,gain,chance,retryAt});
  }
  return {evaluated,qualification:qualifyOdds(engine,snapshot,path)};
}

// A targeted late raid price may include both tiers per remaining
// ally plus a separate preparation. Give only this detached job a full
// battle cycle. The live controls and power reservation never extend.
export function soloReviewBudget({training,path,targets,snapshot,rateReview,reserveRate,free}) {
  if (free && !path && !training && [8,9].includes(snapshot?.world?.satellite?.raid?.best)) return 45000;
  if (training && !path && expansionSize(targets?.won) &&
      snapshot?.world?.satellite?.raid?.best===targets.won && targets.lead===snapshot.rateCapped) return 80000;
  if (rateReview) return 20000;
  if ((reserveRate || training) && !path && snapshot?.world?.satellite?.raid?.best===7 &&
      snapshot.rateCapped && targets?.lead===snapshot.rateCapped && targets.won===7 &&
      Array.isArray(targets.owners) && targets.owners.length>0 && targets.owners.length<=4) return 45000;
  return training===true && !path && lateSize(snapshot?.world?.satellite?.raid?.best) &&
    snapshot.rateCapped && targets?.lead===snapshot.rateCapped &&
    Array.isArray(targets.owners) && targets.owners.length>=1 && targets.owners.length<=3
    ? 20000 : 15000;
}

export async function soloOdds(data,signal) {
  signal?.throwIfAborted();
  const serial=os.availableParallelism()<20 || !data.training || data.rateReview || data.path || data.targets?.weapons ||
      data.targets?.won!==7 || data.snapshot?.world?.satellite?.raid?.best!==7 ||
      data.targets.lead!==data.snapshot.rateCapped || ![1,2,3,4].includes(data.targets.owners?.length);
  const entry=serial ? import.meta.filename : new URL('./raid-review.mjs',import.meta.url);
  const worker=new Worker(entry,{workerData:serial ? {...data,soloReview:true} : {review:data},
    execArgv:['--experimental-vm-modules']});
  let timer,cancel,result;
  try {
    result=await new Promise((resolve,reject)=>{
      cancel=()=>reject(signal.reason);
      signal?.addEventListener('abort',cancel,{once:true});
      timer=setTimeout(()=>reject(new Error('Solo replay timed out')),soloReviewBudget(data));
      worker.once('message',resolve);
      worker.once('error',reject);
      worker.once('exit',()=>reject(new Error('Solo replay exited')));
    });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort',cancel);
    await worker.terminate();
  }
  signal?.throwIfAborted();
  return result;
}

// Before committing scarce stock, check compatible inventory on the
// same control. Replacing a weapon must clear every starting phase.
export async function qualificationGear(engine,snapshot,path,samples) {
  const id=path.id,u=snapshot.world.units[id],owner=snapshot.world.equipment?.byUnit?.[id];
  const from=owner?.equipped?.weapon;
  if (!from || path.best!==9 || !snapshot.pool?.[id]?.length) return;
  const current=snapshot.reference;
  for(const item of snapshot.pool[id].filter(t=>t.slot==='weapon' && t.quality===6 &&
      t.ownerUnitId===id && t.instanceId!==from && !t.locked && !t.legacy).slice(0,4)) {
    const change={unitId:id,from,to:item.instanceId,slot:'weapon'};
    const trial=changeGear(snapshot,change);
    const q=qualifyOdds(engine,trial,{...path,predicted:Math.round(engine.soloReach(trial.world,u,trial.stats[id]))});
    if (!q?.accepted || !q.checks[0].clears.every(n=>n===256)) continue;
    const test=soloTrials(engine,trial,u,{seedStart:57800,samples:2048});
    if (!test?.clears.every(n=>n===1024)) continue;
    const next=await replay(engine.estimateDpsByUnit,trial,{seconds:30,samples});
    if (next.damage>=current.damage && current.dps[id]>0 && next.dps[id]>=current.dps[id]*1.01)
      return {id,name:u.name,change,qualification:q,clears:test.clears,median:test.median,
        before:current.damage,after:next.damage,personal:next.dps[id]/current.dps[id]-1};
  }
}

export async function reviewSolo(engine,{snapshot,watch,samples,path,training,spent,targets,rateReview,reserveRate,free}) {
  if (rateReview) return (await priceRateOnly(engine,snapshot,samples,rateReview))??{};
  if (training && !path && expansionSize(snapshot?.world?.satellite?.raid?.best)) {
    const tenQuote=await repriceTen(engine,snapshot,samples,targets);
    return {evaluated:[],tenQuote,training:tenTrainingPlan(snapshot,tenQuote)};
  }
  if (free && !training && !path && !reserveRate) {
    const admission=await freeAdmission(engine,snapshot,samples);
    return {admission,...(watch.length ? await evaluateSolo(engine,snapshot,watch,samples) : {evaluated:[]})};
  }
  const checked=training && !watch.length && !path ? {evaluated:[]} :
    await evaluateSolo(engine,snapshot,watch,samples,path);
  if (reserveRate && !path) {
    checked.reserve=reserveForTwenty(engine,snapshot);
    if (!training) {
      if (targets?.won===7 && targets.weapons)
        checked.gear=await reviewWeapons(engine,snapshot,samples,targets);
      return checked;
    }
  }
  // The nine-roll median can cross the last tier before both 20 Hz
  // groups do. Only a completed negative trial permits fallback. A stale
  // forecast or an incomplete member check must not authorize spending.
  const fallback=checked.qualification?.accepted===false &&
    ((path?.route.won===2 && path.route.need===5) ||
     (path?.route.won===3 && path.route.need===7));
  if (fallback) checked.gear=await qualificationGear(engine,snapshot,path,samples);
  if (training && !path && lateSize(snapshot.world.satellite?.raid?.best)) {
    if (targets?.weapons) {
      checked.gear=await reviewWeapons(engine,snapshot,samples,targets);
    } else if (targets) {
      checked.tenQuote=await repriceTen(engine,snapshot,samples,targets);
      checked.training=tenTrainingPlan(snapshot,checked.tenQuote);
      const prep=await tenPreparation(engine,snapshot,checked.training);
      if (prep) checked.training.preparation=prep;
    }
    return checked;
  }
  if (!checked.gear && ((training && !path) || fallback))
    checked.training=await compareTraining(engine,snapshot,samples,spent);
  return checked;
}

if (!isMainThread && workerData?.soloReview) {
  const engine=await loadEstimator({solo:true});
  parentPort.postMessage(await reviewSolo({...engine,
    estimateDpsByUnit:workerEstimator(engine.estimateDpsByUnit)},workerData));
}
