import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fork } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { local } from './game.mjs';
import { sameForecast } from './replay.mjs';
import { withSpeedWorkers,speedHoldout } from './replay-worker.mjs';
import { nearRecruit,pairedDamage } from './rounds.mjs';

// Prefix and full estimates have different baselines. Subtract absolute damage sums.
function laterPositive(d) {
  return d.full*160>d.check*40;
}

function stableShort(d) {
  return d.short>=0 && d.fast>=0 && d.fast*160>=d.short*24;
}

// The dose sweep can reject a candidate as soon as one mandatory comparison
// fails. Its prefix checks and the single-bottle gate share the same rules.
export function speedStage(d,key) {
  switch (key) {
    case 'short': return d.short>=0;
    case 'fast': return stableShort(d);
    case 'full': return d.full>0 && laterPositive(d);
    case 'extended': return d.extended>0 && d.extended*160>d.long*24;
    case 'preview': case 'check': case 'long': return d[key]>0;
    default: throw new Error('Unknown speed comparison');
  }
}

export function stableSpeed(d) {
  return ['preview','check','short','long','fast','full','extended'].every(key=>speedStage(d,key));
}

const nextSeed=speedHoldout.seedStart+speedHoldout.samples;

export function passesFrames(test,seedStart=speedHoldout.seedStart) {
  return Number.isFinite(test?.firstTen?.gain) && Number.isFinite(test?.full?.gain) &&
    test.firstTen.gain>=0 && test.full.gain>0 &&
    test.seedStart===seedStart && test.full.samples===speedHoldout.samples &&
    test.firstTen.samples===speedHoldout.samples;
}

export function confirmedSpeed(p) {
  return passesFrames(p.holdout) && passesFrames(p.confirmation,nextSeed);
}

export async function scout(snapshot,measure,frames) {
  const {reference,world,referenceSamples=40}=snapshot;
  const control=reference && await measure(null,30,referenceSamples);
  if (!reference || !sameForecast(reference,control))
    throw new Error('Speed replay mismatch: reference '+reference?.damage+', replay '+control?.damage);
  const roster=Object.values(world.units);
  const bases=new Map();
  if (referenceSamples===8) bases.set('preview',control.damage);
  if (referenceSamples===40) bases.set('check',control.damage);
  const run=async (list,key,seconds,n)=>{
    if (!list.length) return list;
    // Queue the control and variants in the same bounded worker pool.
    // Waiting for a 160-sample control first leaves the other lanes idle.
    const [{damage:base},...variants]=await Promise.all([
      bases.has(key) ? {damage:bases.get(key)} : measure(null,seconds,n),
      ...list.map(entry=>measure(entry.id,seconds,n))
    ]);
    bases.set(key,base);
    list.forEach((entry,i)=>{
      entry.deltas[key]=variants[i].damage-base;
      entry.gains[key]=entry.deltas[key]/base;
    });
    return list.sort((a,b)=>b.gains[key]-a.gains[key]);
  };
  const all=roster.map(({id,name})=>({id,name,gains:{},deltas:{}}));
  const initial=await run(all,'preview',30,8);
  const pool=initial.filter(e=>e.gains.preview>0).slice(0,28);
  const checked=[];
  const waiting=[];
  const finalists=[];
  let qualified=[],screened=0;
  const controls=new Map();
  const verify=async (entries,key,seedStart)=>{
    if (!entries.length) return;
    if (!controls.has(seedStart)) controls.set(seedStart,frames(null,seedStart));
    await Promise.all(entries.map(async entry=>{
      const [base,test]=await Promise.all([controls.get(seedStart),frames(entry.id,seedStart)]);
      if (base.seedStart!==seedStart || test.seedStart!==seedStart) throw new Error('Mismatched speed seeds');
      entry[key]={seedStart,firstTen:pairedDamage(base.firstTen,test.firstTen),
        full:pairedDamage(base.results,test.results)};
    }));
  };
  // Keep the fast path. Only when the strongest 30s estimates all fail, try
  // both the runners-up and the next 14 nominees against the same controls.
  for (let i=0;i<2 && !qualified.length;i++) {
    const extra=await run(pool.slice(i*14,(i+1)*14),'check',30,40);
    checked.push(...extra);
    waiting.push(...extra.filter(e=>e.gains.check>0));
    const shortlist=waiting.sort((a,b)=>b.deltas.check-a.deltas.check).splice(0,7);
    if (!shortlist.length) continue;
    screened+=shortlist.length;
    await run(shortlist,'short',10,24);
    // Keep the original shortlist cutoffs, but don't run the 60s forecast
    // on a candidate that already failed the required short field test.
    const survivors=shortlist.filter(e=>e.deltas.short>=0);
    await run(survivors,'long',60,24);
    const batch=survivors.filter(e=>e.gains.long>0)
      .sort((a,b)=>b.gains.check-a.gains.check).slice(0,5);
    await run(batch,'full',30,160);
    finalists.push(...batch);
    const robust=batch.filter(e=>laterPositive(e.deltas)).slice(0,3);
    await run(robust,'fast',10,160);
    const stable=robust.filter(e=>stableShort(e.deltas));
    await run(stable,'extended',60,160);
    qualified=stable.filter(e=>stableSpeed(e.deltas));
    if (qualified.length && frames) {
      await verify(qualified,'holdout',speedHoldout.seedStart);
      qualified=qualified.filter(e=>passesFrames(e.holdout));
      await verify(qualified,'confirmation',nextSeed);
      qualified=qualified.filter(confirmedSpeed);
    }
  }
  const picks=qualified.sort((a,b)=>b.gains.full-a.gains.full).map(e=>{
    const unit=world.units[e.id];
    return {...e,position:unit.position,speed:snapshot.stats[e.id].speed,used:unit.permanentItemUses.speed_up || 0,
      worn:world.equipment.byUnit[e.id]?.equipped || {}};
  });
  return {time:snapshot.time,roster:roster.length,checked:checked.length,screened,finalists,picks};
}

export async function analyze(data) {
  const start=performance.now();
  return withSpeedWorkers(data,async (measure,workers)=>{
    const report=await scout(data,measure,(id,seed)=>measure(id,speedHoldout.seconds,speedHoldout.samples,true,seed));
    return {...report,workers,elapsed:Math.round(performance.now()-start)};
  });
}

// Equipment, support links and element changes anywhere on the team can
// invalidate the independent frame check, even if the recipient is untouched.
const teamKeys=['formation','equipped','progress','epoch'];
const sameTeam=(a,b)=>teamKeys.every(k=>a?.[k]!=null && a[k]===b[k]);

export function currentHints(report,state,now) {
  const age=now-Date.parse(report?.time);
  if (!(age>=0 && age<900000) || !report?.picks?.length || !sameTeam(report.team,state)) return [];
  return report.picks.filter(p=>confirmedSpeed(p) && p.position===state.positions[p.id] &&
    ['weapon','jewel'].every(slot=>p.worn[slot]===state.worn[p.id]?.[slot]));
}

// Any successful attack dose changes progress and invalidates a speed
// report. Prefer the interval AFTER the last attack in the rotation.
export function speedWindow(s,dosing,now) {
  const saved=dosing.saved;
  return !(saved.pending || s.fever.ready || s.fever.charge>=1680 ||
    (s.items.attack_up>0 && !(now<dosing.hold.attack_up) && (saved.attackStreak||0)<3));
}

// Large rosters take roughly 96 seconds to scan. Reserve two minutes
// before the next invitation and discard work that cannot be consumed.
const launch=()=>fork(import.meta.filename,[],{
  windowsHide:true,execArgv:['--experimental-vm-modules'],stdio:['ignore','ignore','ignore','ipc']
});
export class SpeedScout {
  constructor(spawn=launch) { this.spawn=spawn; }
  observeFormation(s,now,log) {
    if (!this.child || !this.scanning || s.formation==null) return;
    const reason=teamKeys.find(k=>s[k]!=null && this.scanning[k]!==s[k]);
    if (!reason || (reason==='epoch' && (s.paused || s.focused))) return;
    this.scanning=undefined;
    // Formation changes already have a separate 40-second recruitment
    // guard. For equipment churn keep the original two-minute backoff.
    if (reason==='formation') this.next=now;
    this.report=undefined;
    this.child.kill();
    log({event:'speed-preview-discarded',reason,roster:s.roster});
  }
  // A one-bottle search cannot price a new windfall. Stop only when the
  // batch reviewer has a safe opening and an entire new lot has arrived.
  async yieldForBatch(s,log) {
    const child=this.child;
    if (!child || !this.scanning || !(s.items.speed_up-this.openingStock>=20)) return;
    this.scanning=undefined;
    this.report=undefined;
    log({event:'speed-preview-discarded',reason:'batch arrival',roster:s.roster,
      before:this.openingStock,stock:s.items.speed_up});
    // Keep the lane occupied until exit. If the OS is slow, let the pilot
    // resume polling without launching a concurrent replay worker.
    await new Promise(resolve=>{
      const done=()=>{
        clearTimeout(timer);
        child.removeListener('exit',done);
        resolve();
      };
      const timer=setTimeout(done,180);
      child.once('exit',done);
      child.kill();
    });
  }
  next=0;
  child;
  report;
  refreshIfStale(s,now) {
    if (!this.child && this.report && !sameTeam(this.report.team,s)) {
      this.report=undefined;
      this.next=Math.min(this.next,now);
    }
  }
  async start(api,s,now,log) {
    if (this.child || now<this.next || !s.items.speed_up || s.view!=='home' ||
        s.mode!=='normal' || s.phase!=='battle' || s.paused || s.focused || s.fever.running ||
        s.skillActive || nearRecruit(s,120) || s.battleLeft<4) return;
    this.next=now+30000;
    const data=await api.capture();
    if (!data) return;
    const baseline=await api.simulate([],8);
    if (!baseline || baseline.epoch!==s.epoch) return;
    // Favorite time and other combat inputs can change within a tick
    // without invalidating the long-lived team identity.
    const after=await api.capture();
    if (!after) return;
    if (JSON.stringify(data)!==JSON.stringify(after)) {
      this.next=now+15000;
      log({event:'speed-preview-discarded',reason:'snapshot',roster:s.roster});
      return;
    }
    const end=await api.read();
    if (end.paused || end.focused || end.view!=='home' || end.phase!=='battle' ||
        end.mode!=='normal' || end.fever.running || end.skillActive || nearRecruit(end,120) ||
        s.endTick!==end.endTick || !sameTeam(s,end)) return;
    const team=Object.fromEntries(teamKeys.map(k=>[k,s[k]]));
    data.reference={damage:baseline.damage,dps:Object.fromEntries(baseline.units.map(u=>[u.id,u.dps]))};
    data.referenceSamples=8;
    data.time=new Date(now).toISOString();
    const child=this.child=this.spawn();
    this.scanning=team;
    this.openingStock=s.items.speed_up;
    const fail=message=>log({event:'speed-preview-error',message:String(message).slice(0,120)});
    child.on('error',error=>fail(error.message));
    child.on('message',msg=>{
      if (this.child!==child || this.scanning!==team) return;
      if (msg.error) return fail(msg.error);
      this.report={...msg,team};
      this.next=Date.now()+300000;
      log({event:'speed-preview',roster:msg.roster,checked:msg.checked,screened:msg.screened,
        workers:msg.workers,elapsed:msg.elapsed,picks:msg.picks.map(p=>p.name),
        frames:msg.finalists.filter(p=>p.holdout).map(p=>({
          name:p.name,firstTen:p.holdout.firstTen.gain,full:p.holdout.full.gain,wins:p.holdout.full.wins,
          ...(p.confirmation?{confirmation:{seedStart:p.confirmation.seedStart,firstTen:p.confirmation.firstTen.gain,
            full:p.confirmation.full.gain,wins:p.confirmation.full.wins}}:{}),accepted:confirmedSpeed(p)
        }))});
    });
    child.on('exit',()=>{
      if (this.child===child) {
        this.child=null;
        this.scanning=undefined;
      }
    });
    child.send(data);
    this.next=now+120000;
  }
  close() { this.scanning=undefined;this.child?.kill(); }
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  os.setPriority(0,os.constants.priority.PRIORITY_BELOW_NORMAL);
  if (process.send) {
    process.once('message',async data=>{
      try { process.send(await analyze(data)); }
      catch (e) { process.send({error:e.message}); }
      finally { process.disconnect(); }
    });
  } else console.log(JSON.stringify(await analyze(JSON.parse(fs.readFileSync(path.join(local,'combat.json'))))));
}
