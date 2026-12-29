import {analysisChild} from './analysis-child.mjs';
import { fork } from 'node:child_process';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { compareCarry } from './carry.mjs';
import { loadEstimator } from './replay.mjs';
import { withReplayWorkers } from './replay-worker.mjs';
import { median } from './rounds.mjs';

// Only the live-start samples have independent copies of the timed combat
// state. The native warm-up control retains state and stays sequential.
export function combineSealFrames(chunks,includeSamples=false) {
  const size=24/chunks.length;
  if (![2,4].includes(chunks.length) || chunks.some(({seedStart,results},i)=>seedStart!==i*size ||
      !Array.isArray(results) || results.length!==size || !results.every(n=>Number.isFinite(n) && n>0)))
    throw new Error('Incomplete or mismatched live seal samples');
  const results=chunks.flatMap(c=>c.results);
  return {mean:Math.round(results.reduce((sum,n)=>sum+n,0)/24),median:Math.round(median(results)),
    ...(includeSamples?{results}:{})};
}

export async function liveSealFrames(data,count=os.availableParallelism()>=16?4:2,workers=withReplayWorkers) {
  if (![2,4].includes(count)) throw new Error('Invalid live seal worker count');
  const {snapshot,clock,dynamic,surgeReadyAt}=data;
  const samples=24/count;
  return workers(snapshot,async send=>{
    const chunks=await Promise.all(Array.from({length:count},(_,i)=>send({
      liveSeal:{clock,dynamic,surgeReadyAt},seedStart:i*samples,samples
    })));
    return combineSealFrames(chunks,true);
  },{count});
}

export async function predictSeal(engine,data,parallel=os.availableParallelism()>=8,onValidated) {
  if (!parallel) return compareCarry(engine,data,30,24,true);
  const live=liveSealFrames(data);
  const prediction=compareCarry(engine,data,30,24,true,()=>live,onValidated);
  const [report]=await Promise.all([prediction,live]);
  return report;
}

// Compute only on a detached copy. A prediction counts only when the next observation
// confirms the same live challenge is still in progress.
export class SealProjection {
  constructor(spawn=()=>fork(import.meta.filename,[],{windowsHide:true,
    execArgv:['--experimental-vm-modules'],stdio:['ignore','ignore','ignore','ipc']}),clock=Date.now) {
    this.spawn=spawn;
    this.clock=clock;
  }
  // This is post-launch telemetry only. Never substitute an earlier
  // prediction for a price, a preflight, or the outcome of a new battle.
  afterLaunch(data,s,req,now) {
    const big=n=>Number.isFinite(n) && n>=2e17;
    const supply=data.stage===20 && req.value===20 && !req.advance && req.prediction?.bundle===true &&
      s.stage20Pack===true && s.nextSeal>20 && s.seals?.[19]?.[0]>=5 && big(s.seals[19][1]) &&
      big(req.launchForecast) && s.formation && data.epoch===s.epoch && data.endTick===s.endTick &&
      !s.focused && !s.paused;
    const r=this.supply;
    if (supply && r?.paid && r.epoch===s.epoch && r.formation===s.formation &&
        now>=r.at && now-r.at<1800000) {
      r.paid=false;
      return {event:'seal-projection-omitted',stage:20,endTick:s.endTick,sampleAge:now-r.at};
    }
    this.start(data);
    if (supply) this.pending.supply={epoch:s.epoch,formation:s.formation};
  }
  settle(outcome) {
    if (!this.supply || outcome.action!=='start' || outcome.target!==20) return;
    if (outcome.stage!==20 || outcome.result!=='observed' || outcome.resumed ||
        outcome.won!==true || outcome.inventoryConfirmed!==true ||
        !Number.isFinite(outcome.damage) || outcome.damage<2e17) this.supply=undefined;
    else this.supply.paid=true;
  }
  start(data,preflight=false) {
    if (data.stage===20) this.supply=undefined;
    this.close();
    const {stage,endTick,time,epoch,hp}=data;
    const pending=this.pending={stage,endTick,time,epoch,hp,launched:this.clock()};
    try {
      const child=pending.child=this.spawn();
      child.once('error',()=>{pending.error=true;});
      child.on('message',msg=>{
        if (msg?.early) {
          if (preflight && !pending.early && !pending.report) {
            pending.early=msg.early;
            pending.priced=this.clock();
          }
          return;
        }
        pending.received=this.clock();
        pending.report=msg;
      });
      child.once('exit',()=>{if (!pending.report) pending.error=true;});
      child.send(preflight?{...data,preflight:true}:data,error=>{if (error) pending.error=true;});
    } catch { pending.error=true; }
  }
  // One ordinary cycle at most per retry interval. Never use a report
  // obtained after a launch to decide whether that launch should occur.
  held(s,now) {
    const h=this.hold;
    return !!h && h.epoch===s.epoch && h.stage===s.nextSeal && h.endTick===s.endTick &&
      now>=h.at && now-h.at<30000;
  }
  async preflight(data,s,forecast,now) {
    const h=this.hold;
    if (!data || data.stage<21 || data.stage!==s.nextSeal || data.epoch!==s.epoch ||
        data.endTick!==s.endTick || !(data.hp===s.nextHp && data.hp>0) || s.focused || s.paused ||
        !(forecast>=data.hp*.95 && forecast<data.hp*1.25) || !(s.resultLeft>=8) ||
        (h?.stage===data.stage && h.epoch===s.epoch && now-h.at<900000)) return;
    this.start(data,true);
    const p=this.pending;
    const ms=Math.min(3500,Math.floor((s.resultLeft-5)*1000));
    if (p.child && !p.error && !p.report && !p.early) await new Promise(resolve=>{
      const finish=()=>{clearTimeout(timer);resolve();};
      const timer=setTimeout(finish,ms);
      p.child.once('message',finish);
      p.child.once('exit',finish);
      p.child.once('error',finish);
    });
    const r=p.early??p.report;
    const valid=!p.error && r?.frameHp===data.hp && r.frameSamples===24 &&
      Number.isInteger(r.frameClears) && r.frameClears>=0 && r.frameClears<=24 &&
      Number.isFinite(r.frame50) && r.frame50>0;
    const defer=!!valid && r.frameClears<=6 && r.frame50<data.hp;
    if (defer) {
      this.hold={at:now,epoch:data.epoch,stage:data.stage,endTick:s.endTick};
      this.close();
    }
    return {event:'seal-preflight',stage:data.stage,endTick:data.endTick,defer,
      clears:valid?r.frameClears:undefined,median:valid?r.frame50:undefined,
      ...(p.early?{early:true,elapsed:p.priced-p.launched}:{}),
      status:valid?'priced':p.error || r?'invalid':'deadline'};
  }
  poll(s,now) {
    if (this.supply && (s.focused || s.paused || this.supply.epoch!==s.epoch ||
        this.supply.formation!==s.formation)) this.supply=undefined;
    const p=this.pending;
    if (!p) return;
    const elapsed=now-p.time;
    let reason;
    if (s.epoch!==p.epoch || s.focused || s.paused) reason='interrupted';
    else if (s.mode!=='challenge' || s.phase!=='battle' || s.battleStage!==p.stage ||
        !(s.battleLeft>1) || s.challengeResult || !(elapsed>=0 && elapsed<26000)) reason='late-or-changed';
    else if (p.error || p.report?.error) reason='simulation-failed';
    else if (!p.report) return;
    else if (p.early && ['frame','frame50','frameHp','frameSamples','frameClears']
      .some(k=>p.early[k]!==p.report[k])) reason='invalid-forecast';
    else if (p.hp!==undefined && (p.report.frameHp!==p.hp || p.report.frameSamples!==24 ||
        !Number.isInteger(p.report.frameClears) || p.report.frameClears<0 || p.report.frameClears>24))
      reason='invalid-forecast';
    else if (!['baseline','base50','frame','frame50','withCarry','carry50','withSurge','surge50'].every(k=>
      Number.isFinite(p.report[k]) && p.report[k]>0)) reason='invalid-forecast';
    if (!reason && p.supply && p.supply.formation===s.formation && p.report.frame50>=2e17)
      this.supply={...p.supply,at:now,paid:false};
    this.close();
    const info={stage:p.stage,endTick:p.endTick,elapsed};
    // A worker may finish well before the next matching live poll.
    if (p.time<=p.launched && p.launched<=p.received && p.received<=now)
      info.timing={toLaunch:p.launched-p.time,worker:p.received-p.launched,toPoll:now-p.received};
    return reason?{event:'seal-projection-skipped',...info,reason}:
      {event:'seal-projection',...info,remaining:s.battleLeft,model:p.report};
  }
  close() {
    const child=this.pending?.child;
    this.pending=null;
    if (child && child.exitCode===null && !child.killed) child.kill();
  }
}

if (process.send && process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  os.setPriority(0,os.constants.priority.PRIORITY_BELOW_NORMAL);
  analysisChild(async data=>predictSeal(await loadEstimator({combat:true}),data,undefined,
    data.preflight ? early=>process.send({early}) : undefined));
}
