import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { createHash } from 'node:crypto';

function owner(file) {
  try { return fs.readFileSync(file,'utf8').trim(); }
  catch (e) { if (e.code!=='ENOENT') throw e; }
}

export function running(directory) {
  const value=owner(path.join(directory,'worker.pid'));
  if (value===undefined) return false;
  const n=Number(value);
  if (!Number.isSafeInteger(n) || n<1) throw new Error('Bad worker.pid');
  try { process.kill(n,0); return true; }
  catch (e) { if (e.code!=='ESRCH') throw e; return false; }
}

// Maintenance is cooperative. The active loop acknowledges a request only at
// a safe observation boundary, before deciding on any more actions.
export function maintenanceWindow(s,job,dosing,speedPending=false,lastEnd,policy,now,study) {
  // A recorded, idle result can cover most of the next worker's startup.
  // Check the next battle's tick before surrendering an early follow-up.
  // The third post-dose round is recorded before the next transaction
  // starts. An explicit reload may use that boundary even if the same
  // item is already due again and would consume the whole result.
  const completed=study?.event==='elixir-study' && study.reason==='complete' &&
    study.after?.count===3 && Number.isSafeInteger(study.endTick) && study.endTick+300===lastEnd;
  const tail=s.phase==='result' && Number.isSafeInteger(lastEnd) && s.endTick===lastEnd &&
    s.resultLeft>=2 && s.resultLeft<=(completed?10:5.5);
  const opening=s.phase==='battle' && s.battleLeft>=9;
  // A live speed audit and an unspent proposal are owned by this process.
  // Explicit stop and game closure do not use the maintenance path.
  const idle=!job && !speedPending && !s.focused && !s.paused && !s.reason && s.view==='home' &&
    s.mode==='normal' && (opening || tail) && !s.skillActive &&
    !s.invites.length && !s.fever.ready && !s.fever.running &&
    !dosing.saved.pending && !dosing.saved.study &&
    !(dosing.followup?.tick===s.endTick+(tail?100:0) && s.items.attack_up>=6 && dosing.saved.attackStreak<3);
  // Reload cannot restore ordinary damage samples. At battle start the
  // challenge button is absent, so check only whether the next result
  // would protect this series. This state cannot launch a challenge.
  return idle && !policy?.advanceWindow({...s,phase:'result',canChallenge:true},now)?.collect;
}

// A supply burst can occupy multiple safe windows. Only an explicit
// reload with a caller waiting for the longer interval can use it.
const maintenanceLifetime=reload=>reload?360000:180000;

export function acceptMaintenance(directory,now=Date.now(),tail=false,finishingAudit=false) {
  const file=path.join(directory,'maintenance');
  if (!fs.existsSync(file) || fs.existsSync(path.join(directory,'stop'))) return false;
  const token=owner(file);
  const [pid,caller,at,reload,requested]=token?.split(' ').map(Number) || [];
  if (tail && reload!==1) return false;
  const extended=reload===1 && requested===maintenanceLifetime(true);
  const lifetime=maintenanceLifetime(extended);
  // Keep the final 90 seconds for finding a safe result or battle start.
  // Explicit stops and short maintenance requests never wait for audits.
  if (extended && finishingAudit && now-at<lifetime-90000) return false;
  if (pid!==process.pid || !(now>=at && now-at<lifetime) || !Number.isSafeInteger(caller) || caller<1) return false;
  try { process.kill(caller,0); } catch { return false; }
  fs.writeFileSync(file+'.accepted',token);
  return true;
}

export async function requestMaintenance(directory,reload=false) {
  const lock=path.join(directory,'worker.pid'),file=path.join(directory,'maintenance');
  const pid=owner(lock);
  if (!pid || !running(directory)) throw new Error('No active pilot to reload');
  const at=Date.now();
  const lifetime=maintenanceLifetime(reload);
  const token=[pid,process.pid,at,reload?1:0,lifetime].join(' ');
  fs.writeFileSync(file,token);
  try {
    while (owner(lock)===pid && Date.now()-at<lifetime+5000) {
      if (owner(file)!==token) throw new Error('Maintenance request superseded');
      await sleep(250);
    }
    if (owner(lock) || owner(file+'.accepted')!==token || fs.existsSync(path.join(directory,'stop')))
      throw new Error('Maintenance not confirmed. No replacement started.');
  } finally {
    for (const f of [file,file+'.accepted']) if (owner(f)===token) fs.rmSync(f,{force:true});
  }
}

// Serialize stale PID recovery and all actions for the same game profile across checkouts.
// The OS releases this pipe on exit. It accepts no commands and sends no data.
export async function withPilotLock(directory,profile,run,{preserveStop=false}={}) {
  const key=createHash('sha256').update(path.resolve(profile).toLowerCase()).digest('hex').slice(0,32);
  const pipe=process.platform==='win32' ? '\\\\.\\pipe\\kawaiipedia-'+key : '\0kawaiipedia-'+key;
  const server=net.createServer(socket=>socket.destroy());
  try { await once(server.listen(pipe),'listening'); }
  catch (e) {
    if (e.code==='EADDRINUSE') throw new Error('Pilot already running');
    throw e;
  }
  const lock=path.join(directory,'worker.pid');
  const pid=String(process.pid);
  try {
    if (running(directory)) throw new Error('Pilot already running');
    const stop=path.join(directory,'stop');
    if (preserveStop && fs.existsSync(stop)) return;
    if (!preserveStop) fs.rmSync(stop,{force:true});
    const temp=lock+'.tmp';
    fs.writeFileSync(temp,pid);
    fs.renameSync(temp,lock);
    try { return await run(); }
    finally {
      if (owner(lock)===pid) fs.rmSync(lock);
    }
  } finally {
    await new Promise(resolve=>server.close(resolve));
  }
}
