import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { once } from 'node:events';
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

// Serialize stale PID recovery and all actions for the same game profile across checkouts.
// The OS releases this pipe on exit. It accepts no commands and sends no data.
export async function withPilotLock(directory,profile,run) {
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
    fs.rmSync(path.join(directory,'stop'),{force:true});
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
