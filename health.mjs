import {writeState} from './state-file.mjs';
import {readEvents} from './event-log.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {local} from './game.mjs';
import {auditElixirs} from './elixir-audit.mjs';
import {running} from './worker-lock.mjs';
import {supervising} from './supervisor.mjs';

const breaks=new Set(['control-change','maintenance','stopped','disconnected','game-closed',
  'game-changed','worker-stalled','worker-lost','worker-recovery-ended','log-gap']);
const results=new Set(['round','excluded-round','fever-round']);
const player=e=>e.event==='paused' && ['player','grace','unowned','settings','result-paused','mini'].includes(e.reason);
const activity=e=>results.has(e.event) || ['normal','challenge','solo','paused','attached'].includes(e.event);
const seconds=ms=>Math.max(0,Math.floor(ms/1000));

// A process liveness check alone cannot distinguish a working pilot from a
// frozen game. Bound evidence by actual settlement events and the last read.
// Breaks are never bridged with uptime from an earlier process or takeover.
export function health(events,snapshot,ledger,{worker,monitor,stop=false,now=Date.now(),unresolved=[]}) {
  const end=Date.parse(snapshot.time);
  if (!Number.isFinite(end)) throw new Error('Missing status time');
  let attached=false,from,reason='no-attachment',last,lastRound,largest=0,count=0;
  let disconnects=0,restores=0,crashes=0,restarts=0,lost=false;
  const reset=(why,at)=>{
    from=last=lastRound=at;
    reason=why;
    count=largest=0;
  };
  // A long-lived pilot can outlast both log files. A normal heartbeat
  // carrying the current session identity can start a conservative suffix.
  // Do not use an event beyond an unreadable line or a terminal event.
  let retained=Number.isSafeInteger(snapshot.connectedAt) && snapshot.connectedAt<Date.parse(events[0]?.time);
  for (const e of events) {
    const at=Date.parse(e.time);
    if (retained && (breaks.has(e.event) || player(e) || e.event==='attached')) retained=false;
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
    if (retained && e.event==='normal' && e.connectedAt===snapshot.connectedAt && at<=end) {
      retained=false;
      attached=true;
      reset('retained-window',at);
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
  issues.push(...unresolved);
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

// A live process cannot prove that an irreversible application completed.
// Check only local receipts. Never turn an uncertain write into a retry.
export function pendingActions(directory) {
  const issues=new Set();
  for (const name of fs.readdirSync(directory)) {
    const type=name==='zenith.json'?'zenith':name==='gear-trial.json'?'gear':
      /^row-trial(?:-\d+)?\.json$/.test(name)?'rows':null;
    if (!type) continue;
    try {
      const entry=JSON.parse(fs.readFileSync(path.join(directory,name),'utf8'));
      if (entry.pending || entry.status==='pending' || (type==='rows' && entry.apply?.verified!==true))
        issues.add('unconfirmed-'+type);
    } catch { issues.add('unreadable-'+type); }
  }
  return [...issues];
}

export function localHealth(directory=local) {
  const file=name=>path.join(directory,name);
  const read=name=>fs.readFileSync(file(name),'utf8');
  const snapshot=JSON.parse(read('status.json'));
  const ledger=fs.existsSync(file('doses.json'))?JSON.parse(read('doses.json')):{};
  return health(readEvents(directory),snapshot,ledger,{worker:running(directory),monitor:supervising(directory),
    stop:fs.existsSync(file('stop')),unresolved:pendingActions(directory)});
}

// The monitor is the only writer. Never carry elapsed time across a gap.
// Preserve a completed checkpoint with its own range after later takeovers.
export function recordHealth(directory=local,current=localHealth(directory)) {
  const file=path.join(directory,'health.json');
  const {twoHours,day}=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):{};
  const milestone=key=>current.session[key] && !current.issues.length;
  writeState(file,{current,twoHours:milestone('twoHours')?current:twoHours,
    day:milestone('day')?current:day});
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(localHealth(),null,2));
