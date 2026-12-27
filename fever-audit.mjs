import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { local } from './game.mjs';
import { median } from './rounds.mjs';

// FEVER can start while an ordinary battle is already running. Use the
// game's battle index and verify the end from the next normal result or a
// recharging gauge on the same settlement. Build changes count towards LR.
export function feverAudit(events) {
  const rows=[],ordinary=[];
  let run;
  const finish=reason=>{
    if (!run) return;
    const rounds=run.hits.length;
    const cause=reason || (!run.confirmed?'unconfirmed':rounds<6?'short':null);
    const row={time:run.time,rounds,reason:cause};
    if (!cause) {
      row.total=run.hits.reduce((a,b)=>a+b,0);
      row.buildChanges=run.changed;
      if (run.before.length===6) {
        row.recentMedian=median(run.before);
        row.multiple=row.total/rounds/row.recentMedian;
      }
    }
    rows.push(row);
    run=undefined;
  };
  for (const e of events) {
    if (['control-change','attached','stopped','disconnected','game-closed'].includes(e.event) ||
        e.event==='paused' && ['player','grace','mini'].includes(e.reason)) {
      finish('interrupted');
      ordinary.length=0;
      continue;
    }
    if (e.event==='fever' && e.success) {
      finish('next-activation');
      run={time:e.time,before:ordinary.slice(-6),hits:[],changed:0};
      ordinary.length=0;
      continue;
    }
    if (run && e.event==='outcome' && e.action==='fever') {
      if (e.result!=='observed' || run.confirmed) finish('unconfirmed');
      else run.confirmed=true;
      continue;
    }
    if (run?.hits.length && e.event==='normal' && e.charge>0 && e.lastDamage===run.hits.at(-1) &&
        Date.parse(e.time)-run.lastAt>=0 && Date.parse(e.time)-run.lastAt<20000) {
      finish();
      continue;
    }
    if (!['round','excluded-round','fever-round'].includes(e.event)) continue;
    if (e.feverRound===0 && e.event!=='fever-round') {
      if (run?.hits.length) finish([100,101].includes(e.endTick-run.tick)?null:'sequence');
      else if (run?.ordinaryStart) finish('sequence');
      else if (run) run.ordinaryStart=true;
      if (!run && e.event==='round' && e.damage>0) {
        ordinary.push(e.damage);
        if (ordinary.length>6) ordinary.shift();
      }
      continue;
    }
    if (!run) continue;
    if (e.feverRound!==run.hits.length+1 || e.feverRound>9 || !Number.isFinite(e.endTick) ||
        (run.hits.length && ![100,101].includes(e.endTick-run.tick))) {
      finish('sequence');
      continue;
    }
    const changed=e.event==='excluded-round' && e.reason==='build';
    if ((!changed && e.event!=='fever-round') || !Number.isFinite(e.damage) || e.damage<=0) {
      finish('invalid');
      continue;
    }
    run.tick=e.endTick;
    run.lastAt=Date.parse(e.time);
    run.changed+=Number(changed);
    run.hits.push(e.damage);
  }
  finish('pending');
  const complete=rows.filter(r=>!r.reason);
  const ratios=complete.flatMap(r=>r.multiple?[r.multiple]:[]);
  return {activations:rows.length,complete:complete.length,compared:ratios.length,
    rounds:complete.reduce((a,r)=>a+r.rounds,0),
    medianMultiple:median(ratios),rows};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const lines=fs.readFileSync(path.join(local,'events.jsonl'),'utf8').trim().split(/\r?\n/);
  console.log(JSON.stringify(feverAudit(lines.filter(Boolean).map(line=>JSON.parse(line))),null,2));
}
