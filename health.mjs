import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {local} from './game.mjs';
import {auditElixirs} from './elixir-audit.mjs';
import {running} from './worker-lock.mjs';
import {supervising} from './supervisor.mjs';

const breaks=new Set(['control-change','maintenance','stopped','disconnected','game-closed',
  'game-changed','worker-lost','worker-recovery-ended','log-gap']);
const results=new Set(['round','excluded-round','fever-round']);
const player=e=>e.event==='paused' && ['player','grace','unowned','settings','result-paused','mini'].includes(e.reason);
const activity=e=>results.has(e.event) || ['normal','challenge','solo','paused','attached'].includes(e.event);
const seconds=ms=>Math.max(0,Math.floor(ms/1000));

// A process liveness check alone cannot distinguish a working pilot from a
// frozen game. Bound evidence by actual settlement events and the last read.
// Breaks are never bridged with uptime from an earlier process or takeover.
export function health(events,snapshot,ledger,{worker,monitor,stop=false,now=Date.now()}) {
  const end=Date.parse(snapshot.time);
  if (!Number.isFinite(end)) throw new Error('Missing status time');
  let attached=false,from,reason='no-attachment',last,lastRound,largest=0,count=0;
  let disconnects=0,restores=0,crashes=0,restarts=0,lost=false;
  const reset=(why,at)=>{
    from=last=lastRound=at;
    reason=why;
    count=largest=0;
  };
  for (const e of events) {
    const at=Date.parse(e.time);
    if (e.event==='log-gap') {
      attached=false;
      reset(e.event);
      continue;
    }
    if (!Number.isFinite(at) || at>now) continue;
    if (e.event==='disconnected') disconnects++;
    if (e.event==='connection-restored') restores++;
    if (e.event==='worker-lost') {crashes++;lost=true;}
    if (['maintenance','worker-recovery-ended','game-closed','game-changed','stopped'].includes(e.event)) lost=false;
    // Terminal events can be newer than the final status. Never report
    // that old status as current during a crash or an operator stop.
    if (breaks.has(e.event) || player(e)) {
      if (e.event!=='control-change' && !player(e)) attached=false;
      reset(player(e)?e.reason:e.event);
      continue;
    }
    if (e.event==='attached') {
      if (lost) {restarts++;lost=false;}
      attached=true;
      reset('attached',at);
      continue;
    }
    if (!attached || at>end || !activity(e)) continue;
    if (from===undefined) {
      if (e.event==='paused') continue;
      reset(reason,at);
    }
    if (at<last || at-last>90000 || at-lastRound>120000) reset('observation-gap',at);
    last=at;
    if (results.has(e.event)) {
      if (count) largest=Math.max(largest,at-lastRound);
      count++;
      lastRound=at;
    }
  }
  const issues=[];
  if (stop) issues.push('stopping');
  if (!worker) issues.push('worker-absent');
  if (!monitor) issues.push('monitor-absent');
  if (!attached || from>end) issues.push('no-current-session');
  if (now<end || now-end>30000) issues.push('stale-status');
  if (snapshot.focused || snapshot.paused) issues.push('paused');
  if (ledger.pending) issues.push('unconfirmed-dose');
  if (end-last>90000) issues.push('missing-heartbeat');
  if (end-lastRound>120000 || (reason==='observation-gap' && !count)) issues.push('missing-settlement');
  const observed=Number.isFinite(from) && end>=from;
  const doses=observed?auditElixirs(events,snapshot,Math.min(from,end-1)):undefined;
  if (doses?.invalid || doses?.duplicates) issues.push('receipt-mismatch');
  const elapsed=observed?seconds(end-from):0;
  return {asOf:snapshot.time,statusAge:seconds(now-end),worker,monitor,issues,
    session:{from:observed?new Date(from).toISOString():null,reason,seconds:elapsed,
      settlements:count,longestGap:count>1?largest/1000:null,
      sinceLast:count?seconds(end-lastRound):null,
      twoHours:!issues.length && count>0 && elapsed>=7200,
      day:!issues.length && count>0 && elapsed>=86400},
    elixirs:{pending:!!ledger.pending,spent:doses?.spent,batches:doses?.batches,
      invalid:doses?.invalid,duplicates:doses?.duplicates,stock:doses?.stock},
    retainedEvents:{disconnects,restores,crashes,restarts}};
}

// The last line may be in flight. An incomplete earlier record invalidates
// continuity even when the following lines are still readable.
export function parseEvents(raw) {
  return raw.split(/\r?\n/).slice(0,-1).filter(Boolean).map(line=>{
    try {
      const e=JSON.parse(line);
      if (e?.event && Number.isFinite(Date.parse(e.time))) return e;
    } catch {}
    return {event:'log-gap'};
  });
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const file=name=>path.join(local,name);
  const read=name=>fs.readFileSync(file(name),'utf8');
  const snapshot=JSON.parse(read('status.json'));
  const ledger=fs.existsSync(file('doses.json'))?JSON.parse(read('doses.json')):{};
  const events=['events.jsonl.old','events.jsonl'].flatMap(name=>fs.existsSync(file(name))?parseEvents(read(name)):[]);
  const status=health(events,snapshot,ledger,{worker:running(local),monitor:supervising(local),
    stop:fs.existsSync(file('stop'))});
  console.log(JSON.stringify(status,null,2));
}
