import fs from 'node:fs';
import os from 'node:os';
import {pathToFileURL} from 'node:url';
import {gearOptions} from './gear-scout.mjs';
import {sameForecast} from './replay.mjs';
import {withReplayWorkers} from './replay-worker.mjs';
import {pairedDamage} from './rounds.mjs';
import {isDeepStrictEqual} from 'node:util';

// Damage is an estimate, not an inventory count. A 1% threshold is
// vastly larger than rounding error above 2^53. Bound the sums as well.
const damage=n=>Number.isInteger(n) && n>0 && Number.isFinite(n*160*2);
function build(snapshot) {
  const w=snapshot.world;
  // Ordinary level-ups are priced again on the live roster before any change.
  return {units:Object.values(w.units).map(u=>[u.id,u.position,u.element,u.baseAttack??null,u.trait?.value??null,u.permanentItemUses,
    w.equipment.byUnit[u.id]?.equipped??null,w.stars.byUnit[u.id]?.count??0,
    w.satellite.byUnit[u.id]?.equipped??0]),board:w.pinboard.placed,
    ...(w.asterism?.units?{asterism:w.asterism.units}:{}),
    relics:w.relics.revision,sacraments:w.sacraments.revision,
    milestones:Object.keys(w.achievements.earned||{}).filter(k=>w.achievements.earned[k]).sort()};
}

// Keep the verdict and its diagnostics on the same checks. Mean gain
// alone cannot explain a losing half or a high-variance rejection.
export function gearPanelIssues({native,blocks}={}) {
  const issues=[];
  if (!Array.isArray(native) || native.length!==3 || !native.every(g=>Number.isFinite(g) && g>=.01))
    issues.push({reason:'native'});
  if (!Array.isArray(blocks) || blocks.length!==2) return [...issues,{reason:'blocks'}];
  let start=256;
  for (const b of blocks) {
    if (!Number.isSafeInteger(b?.seedStart) || b.seedStart<start || !Number.isSafeInteger(b.seedStart+160))
      return [...issues,{reason:'seeds'}];
    start=b.seedStart+160;
    for (const [key,seconds] of [['short',10],['full',30]]) {
      const {samples,gain,standardError,wins,halves}=b[key]??{};
      const failed=[];
      if (samples!==160) failed.push('samples');
      if (!(Number.isFinite(gain) && gain>=.01)) failed.push('gain');
      if (!(Number.isFinite(standardError) && standardError>=0 && gain>2*standardError)) failed.push('error');
      if (!(Number.isInteger(wins) && wins>80 && wins<=160)) failed.push('wins');
      if (!Array.isArray(halves) || halves.length!==2 || !halves.every(v=>Number.isFinite(v) && v>0))
        failed.push('halves');
      if (failed.length) issues.push({seedStart:b.seedStart,seconds,failed,gain,standardError,wins,halves});
    }
  }
  return issues;
}

export function provenGearPanels(data) {
  return gearPanelIssues(data).length===0;
}

export function gearEvidence(data) {
  const {panels,pairs}=data??{};
  if (!Array.isArray(panels) || panels.length!==3 || !Array.isArray(pairs) || pairs.length!==2 ||
      panels.some(p=>!Array.isArray(p) || p.length!==2 ||
      !p.every(damage))) throw new Error('Incomplete equipment panels');
  const native=panels.map(([a,b])=>b/a-1);
  let end=256;
  const blocks=pairs.map(pair=>{
    const seedStart=pair?.[0]?.seedStart;
    if (!Array.isArray(pair) || pair.length!==2 || !Number.isSafeInteger(seedStart) || seedStart<end ||
        !Number.isSafeInteger(seedStart+160) || pair.some(p=>p?.seedStart!==seedStart ||
          p.samples!==160 || p.seconds!==30 || p.carry!==false ||
          !Array.isArray(p.firstTen) || !Array.isArray(p.results) ||
          p.firstTen.length!==160 || p.results.length!==160)) throw new Error('Invalid gear holdout');
    end=seedStart+160;
    return {seedStart,short:pairedDamage(pair[0].firstTen,pair[1].firstTen),
      full:pairedDamage(pair[0].results,pair[1].results)};
  });
  return {native,blocks,eligible:provenGearPanels({native,blocks})};
}

// The game computes only a small live control. The current roster and
// candidate are priced on isolated copies, using the same native estimator.
export function strongSix(change,evidence) {
  return change?.quality===6 && evidence?.eligible===true && provenGearPanels(evidence) &&
    evidence.native.every(gain=>gain>=.2) && evidence.blocks.every(block=>
      [block.short,block.full].every(v=>v.gain>=.2 && v.wins>=144 &&
        v.gain>6*v.standardError && v.halves.every(gain=>gain>=.1)));
}

// Only the final live reprice changes for an overwhelming Q6 result.
// The independent 160-sample panels and two frame blocks are mandatory.
export function confirmsSix(estimates,evidence) {
  return estimates?.length===2 && [10,30].every((seconds,i)=>{
    const row=estimates[i];
    return row?.seconds===seconds && damage(row.before) && damage(row.after) &&
      row.after/row.before-1>=Math.max(.2,evidence.native[i]*.5);
  });
}

export async function priceGear(snapshot,change,control,workers,budgetMs,evidence) {
  const compact=strongSix(change,evidence);
  const estimates=await compareGear(snapshot,change,control,workers,budgetMs,compact?40:160);
  const pass=compact ? confirmsSix(estimates,evidence) : estimates.every(({before,after})=>after>=before*1.01);
  if (!pass) throw new Error('Insufficient current gear gain');
  return estimates;
}

async function timedPrice(deadline,run) {
  const remaining=deadline-performance.now();
  if (!(remaining>0)) throw new Error('Equipment review timed out');
  let timer;
  try {
    const timeout=new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(new Error('Equipment review timed out')),remaining);
    });
    return await Promise.race([run(),timeout]);
  } finally { clearTimeout(timer); }
}

// Keep all seeds of each panel on one worker. The first 40 samples of
// the full worn panel must independently match a fresh live forecast.
async function gearPanels(send,change,samples=160) {
  if (![40,80,160].includes(samples)) throw new Error('Invalid gear panel size');
  const compact=samples===40;
  const reference=Promise.resolve(send({seconds:30,samples,gearPanel:true,...(!compact?{gearControl:true}:{})}));
  return Promise.all([
    ...[30,10].map(async seconds=>{
      const [before,after]=await Promise.all([null,change].map(async gear=>{
        const result=!gear && seconds===30?reference:send({gear,seconds,samples,gearPanel:true});
        return (await result).damage;
      }));
      if (![before,after].every(damage)) throw new Error('Invalid equipment comparison');
      return {seconds,before,after};
    }),
    compact?reference:reference.then(panel=>panel.control)
  ]);
}

function checkedGear([long,short,reference],live) {
  const ids=Object.keys(live?.dps??{});
  if (!ids.length || !reference?.dps || ids.length!==Object.keys(reference.dps).length ||
      !ids.every(id=>Object.hasOwn(reference.dps,id) && Number.isFinite(reference.dps[id])) ||
      !sameForecast(live,reference)) throw new Error('Live gear control mismatch');
  return [short,long];
}

// Retention compares the worn item to its exact prior alternative.
// Keep negative and inconclusive gains so the old veto can expire.
export async function compareGear(snapshot,change,control,workers=withReplayWorkers,budgetMs=8000,samples=160) {
  const deadline=performance.now()+budgetMs;
  return workers(snapshot,send=>timedPrice(deadline,async()=>{
    const [panels,live]=await Promise.all([gearPanels(send,change,samples),control()]);
    return checkedGear(panels,live);
  }));
}

// One read-only job per connection. A later battle must independently
// reproduce the complete replay inputs before it can use the panels.
export class RowGearPrices {
  observe(round) {
    // When consecutive rewards raise levels, a battle snapshot will be
    // obsolete before the next opening. Keep that worker free for payout.
    const last=this.lastRound;
    this.afterRewards=!!last && round.endTick>last.tick && round.levels>last.levels &&
      last.leveled && round.levelReward?.after>round.levelReward?.before;
    this.lastRound={tick:round.endTick,levels:round.levels,
      leveled:round.levelReward?.after>round.levelReward?.before};
  }
  available(phase) {
    if (phase==='battle' && this.job?.settlement) return true;
    return !this.pending && !(phase==='battle' && this.afterRewards && !this.job);
  }
  async poll(snapshot,change,scope,now,control,workers=withReplayWorkers,budgetMs=8000,settlement=false) {
    const deadline=performance.now()+budgetMs;
    if (!this.available(settlement?'result':'battle')) return;
    const {unitId,to}=change;
    const alternatives=snapshot.pool[unitId].filter(i=>i.instanceId===to);
    if (alternatives.length!==1) throw Error('Ambiguous gear reversal');
    // Only the worn set and the one reversal enter changeGear. No dose
    // is being simulated, so unrelated stock drops can be left out.
    const {itemInventory,...world}=snapshot.world;
    const source={world,stats:snapshot.stats,rows:snapshot.rows,pool:{[unitId]:alternatives}};
    const key=JSON.stringify([scope,change,source]);
    const request=JSON.stringify([scope,change]);
    const ready=this.job;
    if (ready && now>=ready.at && now-ready.at<60000 && ready.key===key) {
      if (settlement) return;
      this.job=undefined;
      if (ready.error) throw ready.error;
      // A job started after the preceding reward can overlap this
      // battle's live control. Their combined wait still has the old cap.
      const [,live]=await timedPrice(deadline,()=>Promise.all([this.pending,control()]));
      if (ready.error) throw ready.error;
      return {prices:checkedGear(ready.panels,live),replayMs:ready.replayMs};
    }
    if (this.pending) return;
    const started=performance.now();
    // Favorite minutes can turn over between payout and the next battle.
    // If a recent preparation fit comfortably, spend one opening on a
    // completely new replay and live control. Never re-use stale panels.
    const remaining=deadline-started;
    if (!settlement && ready?.settlement && ready.request===request && !ready.error &&
        now>=ready.at && now-ready.at<15000 && remaining>=7000 && ready.replayMs+300<=remaining &&
        !(now<this.retryAfter)) {
      this.job=undefined;
      this.retryAfter=now+30000;
      try {
        const prices=await compareGear(source,change,control,workers,remaining);
        return {prices,replayMs:Math.round(performance.now()-started),sameBattle:true};
      } catch (error) {
        // A speculative miss must not inhibit the next detached job.
        if (error.message==='Equipment review timed out') throw Error('Same-battle gear comparison timed out');
        throw error;
      }
    }
    if (!settlement && this.afterRewards) {
      // The complete input failed to match and a fresh same-battle
      // comparison did not fit. Do not occupy the following settlement.
      this.job=undefined;
      return;
    }
    const job=this.job={key,request,at:now,settlement};
    this.pending=(async()=>{
      try {
        job.panels=await workers(source,send=>timedPrice(started+25000,()=>gearPanels(send,change)));
      } catch (error) { job.error=error; }
      job.replayMs=Math.round(performance.now()-started);
    })().finally(()=>{ this.pending=undefined; });
  }
}

export async function reviewGear(snapshot,name,slot,to,start,workers=withReplayWorkers) {
  const options=gearOptions(snapshot).filter(c=>c.name===name && c.slot===slot && c.to===to);
  if (options.length!==1 || !Number.isSafeInteger(start) || start<256 || !Number.isSafeInteger(start+320) ||
      !Number.isSafeInteger(snapshot.epoch) || snapshot.epoch<0 || !Number.isFinite(Date.parse(snapshot.time)))
    throw new Error('Expected one available same-quality swap and a new seed range');
  const [change]=options;
  return workers(snapshot,async send=>{
    if (!snapshot.reference || !sameForecast(snapshot.reference,await send({seconds:30,samples:40})))
      throw new Error('Native gear control mismatch');
    const panels=await Promise.all([10,30,60].map(seconds=>Promise.all([null,change].map(async gear=>
      (await send({gear,seconds,samples:160})).damage))));
    const pairs=await Promise.all([start,start+160].map(seedStart=>Promise.all([null,change].map(gear=>
      send({gear,frames:true,seedStart,samples:160})))));
    if (pairs.some((pair,i)=>pair.some(p=>p.seedStart!==start+i*160))) throw new Error('Wrong replay seeds');
    const data={time:snapshot.time,epoch:snapshot.epoch,build:build(snapshot),change,panels,pairs};
    return {...data,...gearEvidence(data)};
  });
}

export function confirmGearEvidence(data,snapshot,epoch,now) {
  const age=now-Date.parse(data?.time);
  if (!snapshot?.pool || !Number.isSafeInteger(epoch) || epoch<0 || data?.epoch!==epoch || !(age>=0 && age<900000) ||
      !isDeepStrictEqual(build(snapshot),data.build) ||
      !gearOptions(snapshot).some(c=>isDeepStrictEqual(c,data.change))) return;
  const evidence=gearEvidence(data);
  if (evidence.eligible) return evidence;
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  os.setPriority(0,os.constants.priority.PRIORITY_BELOW_NORMAL);
  const [file,name,slot,to,start]=process.argv.slice(2);
  const snapshot=JSON.parse(fs.readFileSync(file,'utf8'));
  console.log(JSON.stringify(await reviewGear(snapshot,name,slot,to,Number(start))));
}
