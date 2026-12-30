import {writeState} from './state-file.mjs';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {analysisChild} from './analysis-child.mjs';
import {fork} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {local} from './game.mjs';
import {autoRows,confirmedPairs} from './row-trial.mjs';
import {permitsRowReview,rowCheckNeeded,recentRowPrice,gearTrials,readTrial} from './gear-trial.mjs';
import {settledSupports,jointPool,jointSupport,recentSupports} from './support-combinations.mjs';
import {nearRecruit} from './rounds.mjs';
import {protectStudy} from './dose-study.mjs';
import {rowChoices} from './elements.mjs';
import {supportPlans,indirectSpeedPlans,equippedReach} from './support.mjs';
import {loadEstimator} from './replay.mjs';
import {repairs,screenRepairs,priorPartners,pairedRepairs} from './row-repair.mjs';
import {ReplayGate,withReplayWorkers} from './replay-worker.mjs';
import {auditCandidates,auditShortlist,auditRowGroup,hasFrameSignal,confirmationPlans} from './row-audit.mjs';
import {writeFormationMap} from './formation-map.mjs';

const swapInterval=30*60*1000;
const line=u=>Math.floor(u.position/5);
const arrangement=p=>JSON.stringify([Object.entries(p.positions).sort(),Object.entries(p.elements).sort()]);
// A newly filled active row can sit between a gap and a new partial
// row. Limit the background search to the nearest of the two older rows.
function recentGap(data,last) {
  return [last-1,last-2].find(i=>i>=0 && !data.rows.some(([r])=>r===i));
}

// After recruitment slows, several older gaps can be left behind. A
// single exchange or a double repair can beat another three-way search.
// Round-robin the target rows so one large donor pool cannot fill the cap.
export function olderRepairs(all,rows,forTarget,skip,known) {
  const seen=new Set(known.map(arrangement));
  const groups=[];
  for (const [target,group] of Map.groupBy(all,line)) {
    if (group.length!==5 || skip.includes(target) || rows.some(([r])=>r===target)) continue;
    const options=[];
    for (const p of repairs(all,forTarget(target),target,undefined,2)) {
      if (p.swaps.length>1 && p.rows<rows.length+2) continue;
      const key=arrangement(p);
      if (seen.has(key)) continue;
      seen.add(key);
      options.push(p);
    }
    if (options.length) groups.push(options.sort((a,b)=>b.rows-a.rows || a.swaps.length-b.swaps.length));
  }
  const selected=[];
  for (let i=0;groups.some(g=>i<g.length);i++) {
    for (const group of groups) {
      if (group[i]) selected.push(group[i]);
      if (selected.length===64) return selected;
    }
  }
  return selected;
}

export function reviewPlans(data,partners=[],engine) {
  const all=Object.values(data.world.units);
  const {dps}=data.reference;
  const front=all.toSorted((a,b)=>dps[b.id]-dps[a.id]).slice(0,2);
  const core=all.filter(u=>['Irise','Shion'].includes(u.name)).map(u=>u.id);
  const last=Math.max(...all.map(line));
  // Look beyond the most recent row after a partial row starts. Older
  // pair records remain unchanged, these are read-only comparisons.
  const protectedIds=new Set(partners);
  const fixed=[...core,...protectedIds];
  const recent=p=>p.swaps[0].some(id=>line(data.world.units[id])>=last-1);
  const basic=supportPlans(all,dps,fixed);
  const support=basic.filter(recent);
  // Basic plans are screened only for recent arrivals. An older plan
  // that still reaches a leader with the worn kit must not disappear
  // simply because its base skill reaches that leader too.
  const reach=engine && equippedReach(data,engine);
  const equipped=[],established=[];
  if (reach) {
    const ordinary=new Set(basic.map(arrangement));
    const seen=new Set(support.map(arrangement));
    for (const p of supportPlans(all,dps,fixed,reach)) {
      const key=arrangement(p);
      if (seen.has(key)) continue;
      seen.add(key);
      (ordinary.has(key)?established:equipped).push(p);
    }
  }
  if (engine && all.length>=250) {
    const known=new Set([...support,...equipped,...established].map(arrangement));
    // Include secondary buffers that accelerate casts on the lead row.
    const extra=indirectSpeedPlans(all,dps,reach)
      .filter(p=>p.swaps.flat().every(id=>!fixed.includes(id)) && !known.has(arrangement(p)))
      .sort((a,b)=>b.helps.length-a.helps.length);
    equipped.push(...extra.slice(0,24));
  }
  const choices=rowChoices(all).filter(p=>!p.before).map(p=>({...p,swaps:[],positions:{},rows:data.rows.length+1}));
  const frozen=new Set([...core,...all.filter(u=>front.some(a=>Math.abs(line(a)-line(u))<=1)).map(u=>u.id)]);
  // An incomplete last row cannot itself activate a bonus. Its members
  // can still finish earlier rows without borrowing from any active row.
  const full=all.filter(u=>line(u)===last).length===5;
  // A past trial can only release members of the row being repaired.
  // Apply this before ranking, so invalid donors cannot displace finalists.
  const forTarget=target=>new Set([...frozen,...all.filter(u=>
    protectedIds.has(u.id) && line(u)!==target).map(u=>u.id)]);
  const supply=()=>repairs(all,frozen,undefined,last)
    .filter(p=>p.swaps.every(([,id])=>!protectedIds.has(id)));
  const fill=full ? repairs(all,forTarget(last),last) : supply();
  // Receiving the fifth member doesn't remove the option to supply
  // earlier rows. A two-row repair may be found from either direction.
  const donors=[];
  if (full && !data.rows.some(([i])=>i===last)) {
    const known=new Set(fill.map(arrangement));
    for (const p of supply()) {
      const key=arrangement(p);
      if (!known.has(key)) donors.push(p);
      known.add(key);
    }
  }
  // A new member may fill one gap, while active rows capable of
  // receiving the outgoing members supply the other missing colors.
  const mixed=[],earlier=[];
  const gap=recentGap(data,last);
  if (gap!=null) {
    const fixed=forTarget(gap);
    const known=new Set([...fill,...donors].map(arrangement));
    for (const p of repairs(all,fixed,gap)) {
      if (known.has(arrangement(p))) continue;
      const sources=p.swaps.map(([,id])=>line(data.world.units[id]));
      // Keep older-only repairs in a separate shortlist. A new member
      // of an incompatible color must not veto a viable three-way repair.
      if (!sources.includes(last)) earlier.push(p);
      else mixed.push(p);
    }
  }
  // After the first recruit of a new row, the last two full rows
  // can still be completed together. Keep all older partners fixed.
  const end=full ? last : last-1;
  const paired=end>0 ? pairedRepairs(all,new Set([...frozen,...protectedIds]),end-1,end) : [];
  const older=all.length>=250 && full ? olderRepairs(all,data.rows,forTarget,[last,gap],
    [...fill,...donors,...mixed,...earlier,...paired]) : [];
  return {support,equipped,established,choices,fill,donors,mixed,earlier,paired,older};
}

export function splitRepairs(fill) {
  // Don't let the two-sample cut for large pools eliminate all
  // single swaps. Rank these separately when there are alternatives.
  const split=fill.length>32 && fill.some(p=>p.swaps.length>1);
  const singles=split ? fill.filter(p=>p.swaps.length===1) : [];
  const others=split ? fill.filter(p=>p.swaps.length!==1) : fill;
  // A large three-pair search can monopolize the two-sample shortlist.
  // Finish the smaller two-pair search once, with its own cutoff.
  if (others.length>500 && others.some(p=>p.swaps.length===3)) {
    const doubles=others.filter(p=>p.swaps.length===2);
    if (doubles.length && doubles.length<=1000)
      return {singles,doubles,others:others.filter(p=>p.swaps.length!==2)};
  }
  return {singles,others};
}

// Only widen the expensive two-sample sweep on machines that can spare
// a worker per eight logical CPUs. Keep a single gate across all lanes.
export function formationWorkers(groups,cpus=os.availableParallelism()) {
  if (!groups.some(group=>group.length>500) || cpus<32) return 2;
  return 4;
}

// Finish the cheap groups before a large older-row sweep. A strong
// support nominee can then take fresh independent audits immediately.
export function earlySupport(results,rows,minimum=.01) {
  return auditCandidates(results).some(p=>p.rows===rows && p.swaps?.length===1 &&
    Object.keys(p.positions).length===2 && Object.keys(p.elements).every(id=>p.swaps[0].includes(id)) &&
    [10,30,60].every(seconds=>p.gains[seconds+'s@160']>=minimum) && p.gains['10s@80']>=.001);
}

// Native panels start at the same deterministic seed on one immutable
// snapshot. Only unmodified controls from this search share the result.
// Do not cache even an empty proposal, a frame check or a different build.
export function formationControls(measure) {
  const panels=new Map();
  return options=>{
    const {seconds,samples,swaps,elements,...other}=options;
    if (swaps!==undefined || elements!==undefined || Object.keys(other).length ||
        ![10,30,60].includes(seconds) || ![2,8,40,80,160].includes(samples)) return measure(options);
    const key=seconds+'s@'+samples;
    if (!panels.has(key)) panels.set(key,measure(options));
    return panels.get(key);
  };
}

// A full last row can generate tens of thousands of repairs. Screen
// recent supports independently so they can join the equipped and
// historical support search before the two-sample repair sweep.
// A previous mixed prefix retains its exact signature, order and ties.
export function formationOrder({support,choices,others,paired,singles,doubles,equipped,established,
  donors,mixed,older,earlier},checkpoint,earlierOnly=false) {
  const quick=[...support,...choices];
  const split=others.length>=1024 && quick.length<=500;
  const legacy=split && quick.length>0 && checkpoint?.total===others.length+quick.length;
  const bulk=legacy?[...quick,...others]:others;
  const secondary=[donors,mixed,older];
  const deferred=split?[...secondary,bulk,earlier]:[earlier];
  const first=[paired,singles,doubles,split?quick:[...quick,...others],equipped,established];
  if (!split) first.push(...secondary);
  return {groups:earlierOnly?deferred:[...first,...deferred],deferred,legacy};
}

// Retain the original single-group file format at the top level. A
// shorter sibling can finish before the primary group starts. Match
// lengths only to route a block, never as proof of matching inputs.
export function repairSweeps(groups,checkpoint,save) {
  const ordered=groups.filter(g=>g.length>=1024).sort((a,b)=>b.length-a.length);
  const {additional,...first}=checkpoint??{};
  const prior=[first,...(Array.isArray(additional)?additional:[])];
  const blocks=ordered.map(g=>{
    const i=prior.findIndex(p=>p?.total===g.length);
    return i>=0 ? prior.splice(i,1)[0] : undefined;
  });
  return new Map(ordered.map((g,i)=>[g,{checkpoint:blocks[i],save:progress=>{
    blocks[i]=progress;
    const [primary,...rest]=blocks.filter(Boolean);
    save(rest.length ? {...primary,additional:rest} : primary);
  }}]));
}

export async function analyzeFormation(data,notify,gate,checkpoint,earlierOnly=false) {
  const engine=await loadEstimator({combat:true});
  const partners=priorPartners(data);
  const {support,equipped,established,choices,fill,donors,mixed,earlier,paired,older}=reviewPlans(data,partners,engine);
  const {singles,doubles=[],others}=splitRepairs(fill);
  const {groups,deferred,legacy}=formationOrder({support,choices,others,paired,singles,doubles,
    equipped,established,donors,mixed,older,earlier},checkpoint,earlierOnly);
  let deferredEarlier=false,jointChecked=0,jointPairs=0,reconsidered=0;
  const workers=formationWorkers(groups);
  const largest=groups.reduce((a,b)=>a.length>=b.length?a:b);
  const sweeps=notify ? repairSweeps(groups,checkpoint,progress=>notify({time:data.time,progress})) : new Map();
  const sweep=sweeps.get(largest);
  const results=await withReplayWorkers(data,async measure=>{
    const send=formationControls(measure);
    const passed=[];
    for (const group of groups) {
      if (!group.length) continue;
      // A large, consistent gain may also preempt a resumed coarse
      // sweep. Only the nomination goes to fresh independent audits.
      if (group===deferred.find(g=>g.length) && deferred.includes(largest) && sweep && !earlierOnly &&
          (jointPairs || earlySupport(passed,data.rows.length,checkpoint?.damages?.length ? .10 : .01))) {
        deferredEarlier=true;
        break;
      }
      const results=await screenRepairs(data,group,send,sweeps.get(group),group===older);
      passed.push(...results);
      if (group===established && notify && data.rows.length && Object.keys(data.world.units).length>=250) {
        const trials=gearTrials(readTrial());
        if (!trials.some(t=>t.status==='pending')) {
          const guarded=trials.filter(t=>t.status==='active').map(t=>t.change.unitId);
          const settled=settledSupports(data.world.units);
          const pool=jointPool(data,engine,partners,settled,guarded);
          jointChecked=pool.length;
          const joint=await jointSupport(data,passed,pool,send,guarded);
          if (joint) {
            jointPairs=joint.swaps.length;
            passed.push(joint);
          }
          const known=new Set(passed.map(arrangement));
          const repeats=recentSupports(data,partners,settled,guarded).filter(p=>!known.has(arrangement(p)));
          reconsidered=repeats.length;
          if (reconsidered) passed.push(...await screenRepairs(data,repeats,send));
        }
      }
      if (group===doubles) notify?.({partial:true,time:data.time,roster:Object.keys(data.world.units).length,
        doubles:doubles.length,fill:fill.length,results});
    }
    const ranked=passed.sort((a,b)=>b.gains['30s@160']-a.gains['30s@160']);
    if (!legacy || earlierOnly) return ranked;
    const seen=new Set();
    return ranked.filter(p=>{
      const key=arrangement(p);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  },{count:workers,gate});
  const coarse=sweeps.size>1 ? [...sweeps].map(([g,s])=>({total:g.length,reused:s.reused})) : undefined;
  return {time:data.time,workers,reused:sweep?.reused,coarse,deferredEarlier,earlierOnly,jointChecked,jointPairs,reconsidered,roster:Object.keys(data.world.units).length,active:data.rows.length,
    support:support.length,equipped:equipped.length,established:established.length,choices:choices.length,fill:fill.length,singles:singles.length,doubles:doubles.length,
    donors:donors.length,mixed:mixed.length,earlier:earlier.length,older:older.length,paired:paired.length,results};
}

const conditionalMinimum=[.20,.12,.03];
const identity=s=>JSON.stringify([s.formation,s.positions]);
const freeHome=s=>s && !s.focused && !s.paused && s.view==='home' && s.mode==='normal' &&
  !s.fever.running && !s.fever.ready && !s.skillActive && !s.invites.length;
const free=s=>freeHome(s) && s.phase==='battle';
const launch=()=>fork(import.meta.filename,[],{windowsHide:true,
  execArgv:['--experimental-vm-modules'],stdio:['ignore','ignore','ignore','ipc']});
const persist=(name,value)=>{
  const file=path.join(local,name+'.json');
  writeState(file,value);
};
const readLocal=name=>{
  const file=path.join(local,name+'.json');
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file,'utf8'));
};

// A material support swap can lose every opening to routine restocking.
// Admit one final live comparison, never a write based on these scores alone.
export function strongSwap(r) {
  return !!(r?.eligible===true && Number.isSafeInteger(r.from) && r.from===r.to && [2,4,6,8].includes(r.before?.length) && r.after?.length===r.before.length &&
    r.holdout?.samples>=96 && Array.isArray(r.frames) && r.frames.length===2 &&
    r.frames.every(h=>Number.isFinite(h?.gain) && h.gain>=.02) &&
    // Keep the small screening panel above the final live minimum.
    // Reserve the higher priority threshold for all three full comparisons.
    Array.isArray(r.native) && r.native.length===4 &&
    [[30,40,.001],[10,160,.01],[30,160,.01],[60,160,.01]].every(([seconds,samples,min],i)=>{
      const h=r.native[i];
      return h?.seconds===seconds && h.samples===samples && Number.isFinite(h.gain) && h.gain>=min;
    }));
}

// A slow gear scan can consume the entire original shortlist window.
// A recent, independently measured joint layout can still nominate
// one last pair of fresh audits. Never fall back to the whole old list.
function lateGearPlans(source,passed,now) {
  const age=now-Date.parse(source?.time);
  if (!(age>1800000 && age<=3600000) || source.finalGear || !source.results?.length) return;
  const recent=passed?.filter(r=>strongSwap(r) && r.before.length>=4 &&
    r.frames.every(h=>h.gain>=.1) && Date.parse(r.time)>=Date.parse(source.time) &&
    now>=Date.parse(r.time) && now-Date.parse(r.time)<600000);
  if (!recent?.length) return;
  const plans=confirmationPlans(source.results,recent);
  if (plans!==source.results && plans.length===recent.length) return plans;
}

function conditionalPriority(pass) {
  return pass.conditional===true && pass.before.length===8 && pass.native[0].gain>=.10 &&
    pass.native.slice(1).every((h,i)=>h.gain>=conditionalMinimum[i]) && pass.frames.every(h=>h.gain>=.10);
}

// During a study only prepare detached prices after a measured round.
// RowGearPrices still requires an exact match and a live battle control.
export function canPriceSwap(s,pick,study) {
  if (!study) return true;
  if (!strongSwap(pick) || !strongSwap(pick.confirmation) || !freeHome(s) ||
      !['epoch','formation','equipped','progress'].every(k=>s[k]!==undefined && s[k]===study[k])) return false;
  if (s.phase==='result') return s.resultLeft>=8 && study.before?.count===3 &&
    [1,2].includes(study.after?.length) && protectStudy(study,s);
  return s.phase==='battle' && s.battleLeft>=8 && s.endTick>study.lastTick;
}

function validSweepBlock(b) {
  return Number.isSafeInteger(b?.total) && b.total>=1024 &&
    Array.isArray(b.damages) && b.damages.length>=1024 && b.damages.length<=b.total &&
    (b.damages.length%1024===0 || b.damages.length===b.total) &&
    [b.signature,b.digest].every(key=>typeof key==='string' && /^[a-f0-9]{64}$/.test(key));
}

// The shorter repair group often finishes before the large one starts.
// Credit a single completed group only, never a duplicate or partial list.
function majoritySweep(progress) {
  const first=progress.checkpoint;
  if (first.damages.length>=first.total/2) return true;
  if (progress.earlierOnly!==false || first.damages.length<first.total/4 ||
      !validSweepBlock(first) || !Array.isArray(first.additional) || first.additional.length!==1) return false;
  const [other]=first.additional;
  return validSweepBlock(other) && other.signature!==first.signature && other.total<first.total &&
    other.damages.length===other.total && 2*first.damages.length+other.total>=first.total;
}

// A finished medium group can reach the deadline during FEVER. Preserve
// its offline work briefly, leaving all live review deadlines unchanged.
function finishedMain(progress) {
  const b=progress.checkpoint;
  return progress.earlierOnly===false && validSweepBlock(b) && b.total>=8192 &&
    b.total<32768 && b.damages.length===b.total;
}

// Large sweeps may take longer than the shortlist's lifetime.
// Only its offline prices can survive longer, never an audit or a write.
// coarseSweep revalidates the digest, plan signature and two prices.
function resumableSweep(progress,now) {
  const age=now-Date.parse(progress.time);
  if (!(age>=0 && age<=75*60000)) return false;
  if (age<=15*60000) return true;
  const first=progress.checkpoint;
  const active=Number.isSafeInteger(progress.savedAt) && progress.savedAt<=now && now-progress.savedAt<=300000;
  if (finishedMain(progress)) return active && age<=20*60000;
  if (!validSweepBlock(first) || first.total<32768 || first.damages.length<first.total/4) return false;
  // The main search can enter the same expensive repairs without a
  // prior nomination. Allow one extra 15-minute window for an active
  // majority prefix. Recheck at dispatch after any battle wait.
  if (progress.earlierOnly===false) {
    if (!active) return false;
    if (age<=30*60000) return majoritySweep(progress);
    // A completed sibling and a two-thirds main prefix can span multiple
    // maintenance stops. Only the original offline search gets 45 minutes.
    return age<=45*60000 && first.damages.length*3>=first.total*2 &&
      Array.isArray(first.additional) && first.additional.some(b=>validSweepBlock(b) &&
        b.signature!==first.signature && b.damages.length===b.total);
  }
  if (progress.earlierOnly!==true) return false;
  if (age<=45*60000) return true;
  // Only an active second large sweep may extend recovery beyond 45
  // minutes. Never refresh the original snapshot's absolute deadline.
  return active && first.damages.length===first.total && Array.isArray(first.additional) &&
    first.additional.some(b=>validSweepBlock(b) && b.signature!==first.signature && b.total>=8192);
}

// Observe stable, unattended rounds only. A shortlist has no write path
// to the game. A fresh independent row audit and settlement are required.
export class FormationWatch {
  next=0;
  constructor({spawn=launch,save=persist,map=writeFormationMap}={}) {
    Object.assign(this,{spawn,save,map});
  }
  // An interrupted sweep can finish its original offline nominations.
  // A finished shortlist takes a fresh live control for every audit.
  resume(pid,s,now,log,read=readLocal,history=[]) {
    this.pid=pid;
    // A takeover prevents resuming work but must not erase the last
    // verified write. Older receipts only have the completion clock.
    const last=history.findLast(e=>e.event==='row-applied' && e.verified===true);
    const at=Date.parse(last?.time);
    if (at<=now && now-at<swapInterval) {
      const saved=last.cooldownUntil;
      const until=Number.isSafeInteger(saved) && saved>=at && saved<=at+swapInterval ? saved : at+swapInterval;
      if (until>now) this.cooldown=Math.max(this.cooldown??0,until);
    }
    if (!Number.isSafeInteger(pid) || pid<1 || this.child || this.queue || s.focused || s.paused) return;
    try {
      const report=read('row-review');
      const progress=read('row-progress');
      const parked=progress?.time===report?.time && report?.deferredEarlier===true;
      if (progress?.pid===pid && progress.layout===identity(s) && progress.epoch===s.epoch &&
          progress.roster===s.roster && (!report || parked || Date.parse(progress.time)>Date.parse(report.time)) &&
          resumableSweep(progress,now) &&
          progress.snapshot?.time===progress.time && progress.snapshot.epoch===s.epoch &&
          progress.snapshot.formation===s.formation && progress.snapshot.reference &&
          Array.isArray(progress.checkpoint?.damages) && progress.checkpoint.damages.length>=1024) {
        this.sweep=progress;
        this.earlierOnly=parked || progress.earlierOnly===true;
        this.layout=progress.layout;
        this.epoch=s.epoch;
        // A parked fallback sweep can continue after a more recent
        // high-margin nomination receives its final two fresh audits.
        if (!this.earlierOnly || !report) return;
      }
      const key=report?.resume;
      if (key?.pid!==pid || key.epoch!==s.epoch || key.layout!==identity(s) ||
          report.roster!==s.roster || !Array.isArray(report.results) || !report.results.length) return;
      const age=now-Date.parse(report.time);
      if (!(age>=0 && age<=3600000) || !auditCandidates(report.results).length) return;
      const audit=read('row-audit');
      const audited=audit?.source===report.time;
      // A first pass can be on disk while the second pass is interrupted.
      // Recover nominations only. Both audits need fresh controls and seeds.
      // A restart after a pair's equipment checks but before its final
      // comparison also loses the in-memory nomination. Never restore a write.
      const checked=audited && audit.confirmationDue===false &&
        Array.isArray(audit.results) && audit.results.some(strongSwap) &&
        history.findLast(e=>['gear-row-check','gear-row-control','row-deferred','row-applied'].includes(e.event))?.pick===audit.time;
      // If maintenance follows a second gear change, a strong joint
      // finalist may still justify two *new* passes. Recover no prices
      // and do not restart the same exhausted shortlist twice.
      const last=history.findLastIndex(e=>['row-audit','row-confirmation-restarted',
        'row-applied','row-deferred','control-change'].includes(e.event));
      const lastAudit=history[last],change=history[last-1];
      // If a final pair was interrupted *between* passes, a restart
      // can still take the one exact nomination. Never stack restarts.
      const interrupted=age>1800000 && audited && audit.finalGear===true && audit.confirmationDue===true &&
        !audit.interrupted && last>=0 && !history.slice(last+1).some(e=>e.event==='row-audit-start');
      const stopped=!audit?.finalGear && audit?.confirmationDue===false &&
        change?.event==='row-gear-change' && change.scheduled===false && !change.finalGear;
      const finalists=audited && (interrupted || stopped) && now-Date.parse(audit.time)<600000 &&
        lastAudit?.event==='row-audit' && lastAudit.source===report.time && lastAudit.passed>0 &&
        Date.parse(lastAudit.time)>=Date.parse(audit.time) && Date.parse(lastAudit.time)<=now &&
        Array.isArray(audit.results) && audit.results.filter(r=>strongSwap(r) && r.before.length>=4 &&
          r.time===audit.time && r.guard?.epoch===s.epoch && r.guard.formation===s.formation);
      const retryGear=finalists?.length>0;
      if (this.sweep && !retryGear && !parked) return;
      const retry=audited && (audit.confirmationDue===true || checked || retryGear) &&
        Date.parse(audit.time)>=Date.parse(report.time) && Date.parse(audit.time)<=now &&
        Array.isArray(audit.results) && audit.results.some(r=>r?.eligible===true && hasFrameSignal(r.frames) &&
          r.time===audit.time && r.guard?.epoch===s.epoch && r.guard.formation===s.formation &&
          r.before?.length && r.holdout?.samples>=96);
      // A long interrupted sweep or a recheck after new gear can outlive
      // the shortlist TTL. Require a recent audit to restart after 15
      // minutes. The restarted shortlist still needs two new audits.
      const fresh=retry && now-Date.parse(audit.time)<=600000 && (checked || retryGear ||
        (audit.confirmationDue===true && audit.results.some(r=>strongSwap(r) &&
          r.time===audit.time && r.guard?.epoch===s.epoch && r.guard?.formation===s.formation)));
      if (age>900000 && !fresh) return;
      const late=retryGear && lateGearPlans(report,finalists,now);
      if (age>1800000 && !late) return;
      if (audited && !retry && !report.deferredEarlier) return;
      this.earlierOnly=report.deferredEarlier===true;
      if (retryGear && retry) this.queue={time:report.time,results:late || confirmationPlans(report.results,finalists),
        rechecked:true,finalGear:true,...(late?{prioritizeUntil:now+180000}:{}),
        ...(interrupted?{interrupted:true}:{})};
      else if (!audited || retry) this.queue={time:report.time,results:report.results,
        ...(audited && audit.finalGear?{rechecked:true,finalGear:true}:{})};
      this.layout=this.complete=key.layout;
      // Use the sweep clock, not the restart or audit. Old snapshots
      // lack a build signature, so refresh once at the normal deadline.
      this.checked=Date.parse(report.time);
      this.effects=typeof key.effects==='string'?key.effects:undefined;
      this.epoch=s.epoch;
      this.next=0;
      log({event:retry?'row-confirmation-restarted':audited?'row-remainder-resumed':'row-audit-resumed',roster:s.roster,
        source:report.time,candidates:this.queue?.results.length??report.results.length,
        ...(this.queue?.finalGear?{finalGear:true}:{})});
    } catch (error) {
      log({event:'row-resume-error',message:error.message.slice(0,120)});
    }
  }
  // A speed scan takes longer than a normal combat cycle. Give the
  // changed formation one opportunity to capture the next battle start.
  deferSpeed(s,now,trial) {
    if (this.child || nearRecruit(s)) return true;
    // A just-published first pass deliberately waits a second before
    // recapturing. A minutes-long scout must not take that same poll,
    // nor the opening reserved for the finalist's equipment comparisons.
    if (free(s) && this.epoch===s.epoch && this.layout===identity(s) &&
        (this.holdEquipment(s,trial,now) ||
         (this.queue?.finalGear && now<this.queue.prioritizeUntil && s.fever.charge<1680))) return true;
    if (this.complete===identity(s) && !this.queue) return false;
    if (!free(s) || now<this.next) return false;
    this.waitingSince??=now;
    return now-this.waitingSince<25000;
  }
  // A long sweep can outlive the nomination recovery window before
  // the first live audit even starts. Give an active audit time to
  // publish its result. No price or authorization survives a reload.
  finishingAudit(s,now) {
    const age=now-this.auditStarted;
    return !!(age>=0 && age<150000 && !s.focused && !s.paused &&
      this.epoch===s.epoch && this.layout===identity(s) &&
      ((this.child && !this.finished) || this.audited));
  }
  // Let a high-gain joint audit take one opening from a succession of
  // speed reservations. Never preempt a running audit. The usual gate
  // pauses this child for speed again on the next battle.
  auditOpening(s,now) {
    if (!free(s) || !Number.isSafeInteger(s.endTick) || this.epoch!==s.epoch ||
        this.layout!==identity(s) || nearRecruit(s,120) || !(s.fever.charge<1680)) return false;
    const last=this.auditPriority;
    if (last && now-last.at<60000)
      return last.tick===s.endTick && now>=last.at && now-last.at<10000 && !!this.child && !this.finished;
    const q=this.queue;
    if (!q || this.child || this.pending || this.audited || now<this.next || !(s.battleLeft>=7) ||
        !(now-Date.parse(q.time)>=60000) || !q.results?.some(p=>{
          const minimum=p.conditional===true && p.swaps?.length===4 ? conditionalMinimum :
            p.shortLead===true ? [.15,.12,.05] : [.10,.10,.10];
          return p.joint===true && [10,30,60].every((h,i)=>Number.isFinite(p.gains?.[h+'s@160']) &&
            p.gains[h+'s@160']>=minimum[i]);
        })) return false;
    this.auditPriority={tick:s.endTick,at:now};
    return true;
  }
  // The first strong result is evidence for prioritization only. A new
  // loadout or a different control period releases the worker immediately.
  jointConfirmation(s,now) {
    const pass=this.confirming,age=now-Date.parse(pass?.time),run=now-this.confirmationStarted;
    return !!(this.child && !this.finished && strongSwap(pass) && pass.before.length>=4 &&
      age>=run && age<240000 && run>=0 && run<100000 &&
      pass.equipped && pass.equipped===s.equipped && pass.guard?.epoch===s.epoch &&
      pass.guard?.formation===s.formation && !s.focused && !s.paused &&
      (pass.conditional===true && pass.before.length===8 ? conditionalPriority(pass) :
        pass.native.slice(1).every((h,i)=>h.gain>=(i===2 ? .05 : .10)) && pass.frames.every(h=>h.gain>=.10)));
  }
  deferRepeat(s,now,low,log) {
    if (!this.jointConfirmation(s,now) || !low || low.epoch!==s.epoch ||
        !(Number.isFinite(low.gain) && low.gain>0 && low.gain<.01) || !(now>=low.at && now-low.at<300000) ||
        !Number.isSafeInteger(low.amount) || low.amount<=13 || low.amount!==s.items?.speed_up ||
        s.mode!=='normal' || s.view!=='home' || s.invites?.length || nearRecruit(s,120) ||
        s.fever?.ready || s.fever?.running || !(s.fever?.charge<1550)) return false;
    if (this.deferredAt!==this.confirmationStarted) {
      this.deferredAt=this.confirmationStarted;
      log({event:'row-confirming',stock:low.amount,priorGain:low.gain});
    }
    return true;
  }
  serial=0;
  reserveSpeed(wanted,log,early=false) {
    const child=this.child;
    if (!child || this.finished) return true;
    if (wanted!==!!this.hold && child.connected!==false) {
      this.hold=wanted?++this.serial:0;
      this.yielded=false;
      // A worker closes its channel immediately after writing the report.
      // A crossing pause is not an audit failure if that report arrives.
      child.send({hold:this.hold},error=>{
        if (!error || child!==this.child || this.finished) return;
        if (['EPIPE','ERR_IPC_CHANNEL_CLOSED'].includes(error.code)) this.channelError=error;
        else log({event:'row-control-error',message:error.message.slice(0,120)});
      });
      log({event:wanted?'row-pause-request':'row-resume',...(wanted && early?{early:true}:{})});
    }
    return wanted && !!this.yielded;
  }
  // Acknowledgements may arrive after only a few milliseconds. Wake the
  // main loop for a fresh read instead of spending the battle opening asleep.
  async waitForSpeed(delay) {
    if (!this.child || this.finished || !this.hold || this.yielded) return;
    let timer;
    try {
      await new Promise(resolve=>{
        this.wake=resolve;
        timer=setTimeout(resolve,delay);
      });
    } finally {
      clearTimeout(timer);
      this.wake=undefined;
    }
  }
  close() {
    this.wake?.();
    const child=this.child;
    this.child=undefined;
    this.pending=undefined;
    this.partial=undefined;
    this.sweep=undefined;
    this.queue=undefined;
    this.audited=undefined;
    this.candidate=undefined;
    this.nomination=undefined;
    this.auditPriority=undefined;
    this.auditStarted=undefined;
    this.confirming=undefined;
    this.complete=undefined;
    this.earlierOnly=false;
    child?.kill();
  }
  // Keep at most one fresh first pass, never a mixed pair. Limit churn
  // when multiple bulk upgrades land while the same shortlist is running.
  refreshGear(prior,passed,now,log,audited) {
    const age=now-Date.parse(prior?.time);
    const late=lateGearPlans(prior,audited,now);
    if (late) {
      this.queue={time:prior.time,results:late,rechecked:true,finalGear:true,prioritizeUntil:now+180000};
      this.next=now+1000;
      log({event:'row-gear-change',scheduled:true,retained:0,finalGear:true,nominations:late.length});
      return;
    }
    // A second change *between* passes can leave one valid new
    // measurement. Allow exactly one confirmation on that same build.
    const finalGear=prior?.rechecked && !prior.finalGear && prior.confirmations?.length &&
      passed.some(r=>strongSwap(r) && r.before.length>=4);
    const scheduled=!!prior && (!prior.rechecked || !!finalGear) && age>=0 && age<=1800000;
    if (scheduled) {
      this.queue={time:prior.time,results:prior.results,rechecked:true,
        ...(finalGear?{finalGear:true}:{}),...(passed.length?{confirmations:passed}:{})};
      this.next=now+1000;
    }
    log({event:'row-gear-change',scheduled,retained:scheduled?passed.length:0,
      ...(finalGear || prior?.finalGear?{finalGear:true}:{})});
  }
  // Do not throw away both audits halfway through checking four slots.
  // This only delays a routine recommendation. Manual changes invalidate
  // the pick as usual, and failed checks release the reservation early.
  holdEquipment(s,trial,now) {
    if (s.focused || s.paused || !s.equipped) return false;
    const pick=this.candidate,age=now-Date.parse(pick?.time);
    // A routine upgrade during the second audit loses both passes.
    // Use the original snapshot clock so a delayed audit cannot extend
    // this reservation. A single pass still cannot authorize a move.
    if (!pick) {
      const pass=this.queue?.confirmations?.find(strongSwap) ??
        ((this.child || this.audited) && this.confirming);
      const elapsed=now-Date.parse(pass?.time);
      return !!(pass && elapsed>=0 && (elapsed<180000 || this.jointConfirmation(s,now)) && pass.equipped===s.equipped &&
        pass.guard?.epoch===s.epoch && pass.guard?.formation===s.formation &&
        !gearTrials(trial).some(t=>t.status==='pending'));
    }
    if (!(age>=0 && age<300000) || !strongSwap(pick) || !strongSwap(pick.confirmation) ||
        !(Date.parse(pick.confirmation.time)<Date.parse(pick.time)) ||
        [pick,pick.confirmation].some(a=>a.guard?.formation!==s.formation ||
          a.guard?.epoch!==s.epoch || a.equipped!==s.equipped)) return false;
    const firstAge=now-Date.parse(pick.confirmation.time);
    // Two renewed jewels after a takeover can require four distinct
    // battles. Keep both reservations bounded by the snapshot clocks.
    const outstanding=rowCheckNeeded(trial,s,pick,now);
    if (age>=180000 || firstAge>=300000) {
      if (firstAge>=420000 || pick.before.length<4) return false;
      // The first clock can already be past five minutes when the second
      // audit returns. Give a proven four-pair swap its first price window
      // within the existing seven-minute ceiling. Never renew on attempts.
      const delayed=age<180000 && outstanding && conditionalPriority(pick) &&
        conditionalPriority(pick.confirmation) && confirmedPairs(pick,pick.confirmation)===4;
      if (!delayed && !recentRowPrice(trial,s,pick,now)) return false;
    }
    return !!outstanding || permitsRowReview(trial,s,pick,now);
  }
  // Only throttle the timed-out read. Never postpone an item's renewal,
  // or transfer a delay to a different slot or independent nomination.
  priceReady(slot,now) {
    const retry=this.priceRetry;
    return !retry || retry.pick!==this.candidate || retry.slot!==slot || now>=retry.until;
  }
  priceTimeout(slot,now) {
    const prior=this.priceRetry;
    const delay=prior?.pick===this.candidate && prior?.slot===slot ?
      Math.min(prior.delay*2,90000) : 30000;
    this.priceRetry={pick:this.candidate,slot,delay,until:now+delay};
    return delay;
  }
  async apply(api,s,now,log,stopped,trial) {
    if (!this.candidate) return;
    if (this.epoch!==s.epoch || this.layout!==identity(s) || s.paused || s.focused ||
        now-Date.parse(this.candidate.time)>600000) this.candidate=this.nomination=undefined;
    if (!this.candidate || this.candidate.equipped!==s.equipped || s.phase!=='result' || s.resultLeft<8 || s.invites.length ||
        s.fever.running || s.fever.ready || nearRecruit(s,35) || s.skillActive || s.mode!=='normal' ||
        s.view!=='home' || this.child || now<this.cooldown || !permitsRowReview(trial,s,this.candidate,now)) return;
    const record=this.candidate;
    this.candidate=undefined;
    this.nomination=undefined;
    try {
      const result=await autoRows(api,s,record,now,stopped);
      if (result?.verified) this.cooldown=now+swapInterval;
      if (result) log(result.verified ? {...result,cooldownUntil:this.cooldown} : result);
    } catch (e) { log({event:'row-deferred',reason:e.message.slice(0,100)}); }
    return true;
  }
  // A new inventory sweep can occupy the entire five-minute window for
  // resuming a large saved search. Let its original offline work start
  // first. A gear nomination or a live confirmation still takes priority.
  beforeGearScan(s,now,gear) {
    // A routine inventory sweep just cost this finalist its first
    // window. Allow one bounded head start, never over an actual offer.
    if (this.queue?.finalGear && now<this.queue.prioritizeUntil &&
        !gear.nominee && !gear.review && !gear.ready && !gear.child &&
        this.epoch===s.epoch && this.layout===identity(s) && free(s)) return true;
    const progress=this.sweep,block=progress?.checkpoint;
    return !!(block && !gear.nominee && !gear.review && !gear.ready && !gear.child &&
      !this.queue && !this.candidate && !this.child && !this.pending &&
      this.layout===identity(s) && this.epoch===s.epoch && progress.roster===s.roster &&
      (finishedMain(progress) || (block.total>=32768 && majoritySweep(progress))) &&
      resumableSweep(progress,now) && now>=this.next && free(s) && s.battleLeft>=7 &&
      !nearRecruit(s,40));
  }
  async poll(api,s,now,log,allow=true) {
    const layout=identity(s);
    // Late rosters stop changing size. New equipment or a Zenith raise
    // can change support reach even if every position stays the same.
    const effects=JSON.stringify([s.equipped,s.zenith?.raised]);
    if (this.complete===layout && !this.queue && !this.child && !this.candidate && !this.audited &&
        now-this.checked>=1800000 && effects!==this.effects) this.complete=undefined;
    if ((this.child || this.pending || this.partial || this.sweep || this.queue || this.audited || this.candidate || this.earlierOnly) && (layout!==this.layout || this.epoch!==s.epoch)) {
      this.close();
      // Wait for a fresh poll, not a fixed delay that can give the next
      // battle to a two-minute speed scan. free() still gates player grace.
      this.next=now;
      this.waitingSince=undefined;
      log({event:'row-review-discarded',roster:s.roster});
      return;
    }
    try {
      if (this.candidate && free(s) && this.candidate.equipped!==s.equipped) {
        this.refreshGear(this.nomination,[],now,log);
        this.candidate=this.nomination=undefined;
      }
      if (this.partial && free(s)) {
        const {snapshot,report}=this.partial;
        this.partial=undefined;
        this.save('row-first-snapshot',snapshot);
        this.save('row-first',report);
        log({event:'row-first',roster:report.roster,fill:report.fill,doubles:report.doubles,
          passed:report.results.length,gain:report.results[0]?.gains['30s@160']});
      }
      if (this.pending && free(s)) {
        const {snapshot,report}=this.pending;
        this.pending=undefined;
        this.save('row-review-snapshot',snapshot);
        this.save('row-review',this.pid ? {...report,resume:{pid:this.pid,epoch:s.epoch,layout,effects:this.effects}} : report);
        this.complete=layout;
        this.earlierOnly=report.deferredEarlier===true;
        const finalists=auditCandidates(report.results);
        if (finalists.length) this.queue=report;
        this.next=0;
        this.waitingSince=undefined;
        log({event:'row-review',roster:report.roster,active:report.active,support:report.support,equipped:report.equipped,
          established:report.established,jointChecked:report.jointChecked,jointPairs:report.jointPairs,
          reconsidered:report.reconsidered,
          workers:report.workers,reused:report.reused,coarse:report.coarse,elapsed:now-Date.parse(report.time),
          deferredEarlier:report.deferredEarlier,earlierOnly:report.earlierOnly,
          choices:report.choices,fill:report.fill,singles:report.singles,doubles:report.doubles,donors:report.donors,
          mixed:report.mixed,earlier:report.earlier,older:report.older,paired:report.paired,passed:report.results.length,shortlisted:finalists.length,
          gain:report.results[0]?.gains['30s@160']});
      }
      if (this.audited && free(s)) {
        const {snapshot,report,queue:prior,equipped}=this.audited;
        this.audited=this.confirming=undefined;
        this.save('row-audit-snapshot',snapshot);
        const passed=report.results.filter(r=>r.eligible && r.before?.length && r.holdout?.samples>=96)
          .map(r=>({...r,equipped}));
        if (passed.length && prior && (equipped!==s.equipped ||
            prior.confirmations?.some(p=>p.equipped!==equipped))) {
          this.refreshGear(prior,equipped===s.equipped?passed:[],now,log,passed);
        } else if (passed.length && prior) {
          if (!prior.confirmations) {
            this.queue={...prior,confirmations:passed};
            this.next=now+1000;
          } else for (const r of passed) {
            const confirmation=prior.confirmations.find(p=>['before','after','guard'].every(k=>
              JSON.stringify(r[k])===JSON.stringify(p[k])));
            if (confirmation) {
              this.candidate={...r,confirmation};
              this.nomination=prior;
              break;
            }
          }
        }
        this.save('row-audit',{...report,confirmationDue:!!this.queue,
          ...(prior?.interrupted?{interrupted:true}:{}),
          ...(this.queue?.finalGear || prior?.finalGear?{finalGear:true}:{})});
        log({event:'row-audit',roster:s.roster,checked:report.results.length,
          passed:report.results.filter(r=>r.eligible).length,skippedFrames:report.results.filter(r=>r.skippedFrames).length,source:report.source});
      }
      const queue=this.queue;
      const earlierOnly=!!this.earlierOnly && !queue && !this.candidate;
      if (!allow || this.child || this.pending || (this.complete===layout && !queue && !earlierOnly) || now<this.next ||
          !free(s) || nearRecruit(s,queue?120:40) || s.battleLeft<7 || (queue && s.fever.charge>=1680)) return;
      this.next=now+20000;
      const sweep=!queue && this.sweep;
      if (!queue) this.sweep=undefined;
      const resume=sweep && resumableSweep(sweep,now);
      const data=resume ? sweep.snapshot : await api.capture();
      if (!data) return;
      if (!resume) {
        const sim=await api.simulate([],40);
        if (!sim || sim.epoch!==s.epoch || JSON.stringify(data)!==JSON.stringify(await api.capture())) return;
        const end=await api.read();
        if (!free(end) || nearRecruit(end,queue?120:40) || (queue && end.fever.charge>=1680) ||
            end.epoch!==s.epoch || s.endTick!==end.endTick || s.equipped!==end.equipped || identity(end)!==layout) return;
        data.time=new Date(now).toISOString();
        data.epoch=s.epoch;
        data.formation=s.formation;
        data.reference={damage:sim.damage,dps:Object.fromEntries(sim.units.map(u=>[u.id,u.dps]))};
        if (!queue) this.map(data);
      }
      this.layout=layout;
      if (!queue) {
        this.effects=resume ? sweep.effects : effects;
        this.checked=Date.parse(data.time);
      }
      this.epoch=s.epoch;
      this.hold=0;
      this.yielded=false;
      this.finished=false;
      this.channelError=undefined;
      const equipped=s.equipped;
      const child=this.child=this.spawn();
      this.next=now+120000;
      const fail=error=>log({event:queue?'row-audit-error':'row-review-error',message:String(error).slice(0,120)});
      child.on('message',report=>{
        if (this.child!==child) return;
        if (report.yielded!=null) {
          if (this.hold && report.yielded===this.hold) {
            this.yielded=true;
            this.wake?.();
            log({event:'row-paused'});
          }
          return;
        }
        if (report.error || report.time!==data.time) return fail(report.error || 'Wrong snapshot');
        if (queue) {
          if (report.source!==queue.time || !Array.isArray(report.results) || !report.results.length ||
              !report.results.every(r=>r.time===data.time && r.guard?.epoch===s.epoch &&
                r.guard.formation===s.formation)) return fail('Invalid frame review');
          this.audited={snapshot:data,report,queue,equipped};
          this.finished=true;
          this.wake?.();
          return;
        }
        if (report.progress) {
          if (this.pid) try {
            this.save('row-progress',{time:data.time,savedAt:Date.now(),pid:this.pid,epoch:s.epoch,roster:s.roster,
              layout,effects:this.effects,snapshot:data,checkpoint:report.progress,earlierOnly});
          } catch (e) { log({event:'row-checkpoint-error',message:e.message.slice(0,120)}); }
          return;
        }
        if (report.partial) {
          if (report.roster!==s.roster || !Array.isArray(report.results) ||
              !report.results.every(p=>p.swaps?.length===2 && p.gains?.['60s@160']>0))
            return fail('Invalid partial row review');
          this.partial={snapshot:data,report};
        } else {
          // Keep a verified coarse prefix parked while a resumed search
          // sends a joint nomination through independent live checks.
          if (resume && report.deferredEarlier && !earlierOnly)
            this.sweep={...sweep,earlierOnly:true};
          this.pending={snapshot:data,report};
          this.finished=true;
          this.wake?.();
        }
      });
      child.on('error',e=>fail(e.message));
      child.once('exit',code=>{
        if (this.child!==child) return;
        this.wake?.();
        this.child=undefined;
        if (code) fail('Exited '+code);
        else if (!this.finished && this.channelError) fail(this.channelError.message);
      });
      this.queue=undefined;
      this.confirming=queue?.confirmations?.find(strongSwap);
      this.confirmationStarted=this.confirming?now:undefined;
      this.auditStarted=queue?now:undefined;
      if (queue) {
        const plans=confirmationPlans(queue.results,queue.confirmations);
        const spreadWarmup=!!queue.confirmations?.length;
        child.send({snapshot:data,source:queue.time,plans,seedStart:now,spreadWarmup});
        log({event:'row-audit-start',roster:s.roster,source:queue.time,candidates:plans.length,
          ...(queue.confirmations?{confirming:queue.confirmations.length,spreadWarmup}:{}),
          ...(this.auditPriority?.at===now?{priority:true}:{})});
      } else {
        const request=resume?{frozen:data,checkpoint:sweep.checkpoint}:{frozen:data};
        child.send(earlierOnly ? {...request,earlierOnly} : resume ? request : data);
        log({event:'row-review-start',roster:s.roster,active:data.rows.length,earlierOnly,
          ...(resume?{checkpoint:sweep.checkpoint.damages.length,source:data.time}:{})});
      }
    } catch (e) {
      this.close();
      this.next=now+60000;
      log({event:'row-review-error',message:e.message.slice(0,120)});
    }
  }
}

if (process.send && process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  os.setPriority(0,os.constants.priority.PRIORITY_BELOW_NORMAL);
  analysisChild(async data=>{
    const gate=new ReplayGate(yielded=>process.send({yielded}));
    process.on('message',({hold})=>{
      if (Number.isSafeInteger(hold) && hold>=0) gate.request(hold);
    });
    if (!data.plans) return analyzeFormation(data.frozen??data,report=>process.send(report),gate,data.checkpoint,data.earlierOnly);
    const {snapshot,source,plans,seedStart}=data;
    const workers=(source,run,options)=>withReplayWorkers(source,run,{...options,gate});
    const results=await auditShortlist(snapshot,plans,seedStart,(source,group,opts)=>
      auditRowGroup(source,group,{...opts,screen:true,spreadWarmup:data.spreadWarmup},workers));
    return {source,time:snapshot.time,results};
  });
}
