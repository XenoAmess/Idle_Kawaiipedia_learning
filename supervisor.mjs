import fs from 'node:fs';
import path from 'node:path';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { running,withPilotLock } from './worker-lock.mjs';

const watchDir=dir=>path.join(dir,'watch');
export const supervising=dir=>running(watchDir(dir));
const stopped=dir=>fs.existsSync(path.join(dir,'stop'));
const draining=dir=>fs.existsSync(path.join(dir,'maintenance'));

// A monitor holds its own lock, not the game lock. Only a worker that
// holds the game lock can attach. It stays exclusive even if orphaned.
export async function watchPilot(dir,profile,entry,log,{reload=false,delay=sleep,clock=Date.now,checkMs=10000}={}) {
  const monitor=watchDir(dir);
  fs.mkdirSync(monitor,{recursive:true});
  const starts=[];
  let expected;
  await withPilotLock(monitor,path.join(profile,'watch'),async()=>{
    if (running(dir) || draining(dir)) throw new Error('Pilot busy');
    if (!reload) fs.rmSync(path.join(dir,'stop'),{force:true});
    while (!stopped(dir) && !draining(dir) && !running(dir)) {
      const child=fork(entry,['managed'],{windowsHide:true,execArgv:[],
        stdio:['ignore','ignore','inherit','ipc']});
      let ready=false,silent=0;
      child.on('message',m=>{
        if (ready && m?.progress===true) silent=0;
        if (m?.ready!==true || !Number.isSafeInteger(m.pid) || m.pid<1 ||
            typeof m.browser!=='string' || !m.browser ||
            (expected && (m.pid!==expected.pid || m.browser!==expected.browser))) return;
        expected??={pid:m.pid,browser:m.browser};
        ready=true;
      });
      const exit=once(child,'exit');
      child.send({expected},err=>{if (err) log({event:'worker-ipc-error'});});
      // Count consecutive timer firings instead of wall time so that
      // resuming Windows after sleep never trips a twelve-tick timeout.
      // Heartbeats originate at actual reads or reconnect attempts.
      const timer=setInterval(()=>{
        if (!ready || stopped(dir) || draining(dir)) { silent=0; return; }
        if (++silent<13 || child.exitCode!==null || child.killed) return;
        if (child.kill()) log({event:'worker-stalled',checks:silent});
      },checkMs);
      const [code,signal]=await exit.finally(()=>clearInterval(timer));
      if (code===0 || stopped(dir) || draining(dir)) return;
      // Fail closed on deliberate errors and startup failures. Repeated
      // crashes have a rolling budget even if each startup succeeded.
      const now=clock();
      while (starts.length && now-starts[0]>=600000) starts.shift();
      if (!ready || code===70 || starts.length>=3) {
        log({event:'worker-recovery-ended',code,signal,ready,restarts:starts.length});
        throw new Error('Worker cannot be safely restarted');
      }
      const wait=3000*2**starts.length;
      log({event:'worker-lost',code,signal,attempt:starts.length+1,retry:wait});
      starts.push(now);
      for (let left=wait;left>0;left-=250) {
        if (stopped(dir) || draining(dir) || running(dir)) return;
        await delay(250);
      }
    }
  });
}

export async function managedPilot(dir,profile,run) {
  if (!process.send || !process.connected) throw new Error('Missing supervisor');
  const [{expected}]=await once(process,'message');
  if (stopped(dir) || draining(dir)) return;
  let announced=false,last=-Infinity;
  function progress() {
    const now=performance.now();
    if (!announced || !process.connected || now-last<5000) return;
    last=now;
    process.send({progress:true},()=>{});
  }
  await withPilotLock(dir,profile,()=>run(expected,session=>{
    if (announced || !process.connected) return;
    announced=true;
    process.send({ready:true,pid:session.pid,browser:session.browser},()=>{});
  },progress),{preserveStop:true});
}

// Wait until a cooperative handoff has also released the monitor lock.
// Previous workers can release the game lock while finishing a 45s
// replay. Never start the replacement while that monitor owns its lock.
export async function waitForMonitor(dir,delay=sleep) {
  for (let n=0;n<600 && supervising(dir);n++) await delay(100);
  if (supervising(dir)) throw new Error('Supervisor still running');
}
