import { fork } from 'node:child_process';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { compareCarry } from './carry.mjs';
import { loadEstimator } from './replay.mjs';
import { withReplayWorkers } from './replay-worker.mjs';
import { median } from './rounds.mjs';

// Only the live-start samples have independent copies of the timed combat
// state. The native warm-up control retains state and stays sequential.
export function combineSealFrames(chunks) {
  if (chunks.length!==2 || chunks.some(({seedStart,results},i)=>seedStart!==i*12 ||
      !Array.isArray(results) || results.length!==12 || !results.every(n=>Number.isFinite(n) && n>0)))
    throw new Error('Incomplete or mismatched live seal samples');
  const results=chunks.flatMap(c=>c.results);
  return {mean:Math.round(results.reduce((sum,n)=>sum+n,0)/24),median:Math.round(median(results))};
}

export async function predictSeal(engine,data,parallel=os.availableParallelism()>=8) {
  if (!parallel) return compareCarry(engine,data,30,24,true);
  const {snapshot,clock,dynamic,surgeReadyAt}=data;
  return withReplayWorkers(snapshot,async send=>{
    const live=Promise.all([0,12].map(seedStart=>send({
      liveSeal:{clock,dynamic,surgeReadyAt},seedStart,samples:12
    }))).then(combineSealFrames);
    const prediction=compareCarry(engine,data,30,24,true,()=>live);
    const [report]=await Promise.all([prediction,live]);
    return report;
  },{count:2});
}

// Compute only on a detached copy. A prediction counts only when the next observation
// confirms the same live challenge is still in progress.
export class SealProjection {
  constructor(spawn=()=>fork(import.meta.filename,[],{windowsHide:true,
    execArgv:['--experimental-vm-modules'],stdio:['ignore','ignore','ignore','ipc']}),clock=Date.now) {
    this.spawn=spawn;
    this.clock=clock;
  }
  start(data) {
    this.close();
    const {stage,endTick,time,epoch}=data;
    const pending=this.pending={stage,endTick,time,epoch,launched:this.clock()};
    try {
      const child=pending.child=this.spawn();
      child.once('error',()=>{pending.error=true;});
      child.once('message',msg=>{
        pending.received=this.clock();
        pending.report=msg;
      });
      child.once('exit',()=>{if (!pending.report) pending.error=true;});
      child.send(data,error=>{if (error) pending.error=true;});
    } catch { pending.error=true; }
  }
  poll(s,now) {
    const p=this.pending;
    if (!p) return;
    const elapsed=now-p.time;
    let reason;
    if (s.epoch!==p.epoch || s.focused || s.paused) reason='interrupted';
    else if (s.mode!=='challenge' || s.phase!=='battle' || s.battleStage!==p.stage ||
        !(s.battleLeft>1) || s.challengeResult || !(elapsed>=0 && elapsed<26000)) reason='late-or-changed';
    else if (p.error || p.report?.error) reason='simulation-failed';
    else if (!p.report) return;
    else if (!['baseline','base50','frame','frame50','withCarry','carry50','withSurge','surge50'].every(k=>
      Number.isFinite(p.report[k]) && p.report[k]>0)) reason='invalid-forecast';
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
  process.once('message',async data=>{
    try {
      const engine=await loadEstimator({combat:true});
      process.send(await predictSeal(engine,data));
    } catch { process.send({error:true}); }
    finally { process.disconnect(); }
  });
}
