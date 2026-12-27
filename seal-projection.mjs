import { fork } from 'node:child_process';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { compareCarry } from './carry.mjs';
import { loadEstimator } from './replay.mjs';

// Compute only on a detached copy. A prediction counts only when the next observation
// confirms the same live challenge is still in progress.
export class SealProjection {
  constructor(spawn=()=>fork(import.meta.filename,[],{windowsHide:true,
    execArgv:['--experimental-vm-modules'],stdio:['ignore','ignore','ignore','ipc']})) {
    this.spawn=spawn;
  }
  start(data) {
    this.close();
    const {stage,endTick,time,epoch}=data;
    const pending=this.pending={stage,endTick,time,epoch};
    try {
      const child=pending.child=this.spawn();
      child.once('error',()=>{pending.error=true;});
      child.once('message',msg=>{pending.report=msg;});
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
    else if (!['baseline','frame','frame50','withCarry','withSurge','surge50'].every(k=>
      Number.isFinite(p.report[k]) && p.report[k]>0)) reason='invalid-forecast';
    this.close();
    const info={stage:p.stage,endTick:p.endTick,elapsed};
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
      process.send(await compareCarry(engine,data,30,24,true));
    } catch { process.send({error:true}); }
    finally { process.disconnect(); }
  });
}
