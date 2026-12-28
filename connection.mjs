import { setTimeout as sleep } from 'node:timers/promises';
import { ConnectionLost } from './cdp.mjs';

function alive(pid) {
  try { process.kill(pid,0); return true; }
  catch (err) { return err.code!=='ESRCH'; }
}

// Retry only the transport for an already observed game. Never relaunch,
// follow a replacement process, replay an action or ignore a stop request.
export async function superviseConnection({attach,bind,ended,stopped,log,
  isAlive=alive,delay=sleep,clock=Date.now,expected,onReady},run) {
  let session=expected,firstFailure,failures=0,errors=0;
  const closed=()=>session && (ended(session.pid) || !isAlive(session.pid));
  while (!stopped()) {
    if (closed()) return log({event:'game-closed'});
    let client,retry;
    try {
      client=await attach();
      if (stopped()) return;
      if (session && (client.pid!==session.pid || client.browser!==session.browser))
        return log({event:'game-changed'});
      const api=await bind(client.cdp);
      const initial=await api.read();
      if (stopped()) return;
      if (closed()) return log({event:'game-closed'});
      session??={pid:client.pid,browser:client.browser};
      onReady?.(session);
      // Reset the counter only after a complete iteration. A connection
      // which repeatedly dies just after the first read is not healthy.
      const healthy=()=>{
        if (!failures) return;
        log({event:'connection-restored',attempts:failures,elapsed:clock()-firstFailure});
        failures=errors=0;
        firstFailure=undefined;
      };
      return await run(api,initial,session.pid,healthy);
    } catch (err) {
      if (stopped()) return;
      if (closed()) return log({event:'game-closed'});
      const temporary=!!session && err instanceof ConnectionLost;
      firstFailure??=clock();
      failures++;
      if (!temporary) errors++;
      retry=temporary ? Math.min(30000,3500*2**Math.min(failures-1,4)) : 3500;
      log({event:'disconnected',attempt:failures,temporary,retry:errors>=4?0:retry,
        message:String(err.message).slice(0,240)});
      if (errors>=4) throw err;
    } finally {
      client?.cdp.close();
    }
    for (let left=retry;left>0 && !stopped();left-=250) await delay(Math.min(250,left));
  }
}
