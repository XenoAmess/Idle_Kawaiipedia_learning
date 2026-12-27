import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { local } from './game.mjs';
import { median } from './rounds.mjs';

// Ordinary opponent HP by rarity in this build. Older logs may omit rarity.
// A rounded settlement cannot establish whether a boundary hit unlocked it.
const hpByRarity=[0,100,300,1500,24000,2000000];
export function overkillAudit(rounds) {
  let best=null,known=0,common=0,enoughForCommon=0,above=0,boundary=0;
  for (const {rare,damage,feverRound} of rounds) {
    if (!Number.isSafeInteger(damage) || damage<=0) continue;
    if (damage>hpByRarity[1]*1e8) enoughForCommon++;
    const hp=hpByRarity[rare];
    if (!Number.isInteger(rare) || !(hp>0)) continue;
    known++;
    if (rare===1) common++;
    const target=hp*1e8;
    if (damage===target) boundary++;
    if (damage>target) above++;
    const multiple=Math.max(1,damage/hp);
    if (!best || multiple>best.multiple)
      best={feverRound,rare,hp,damage,multiple,remaining:Math.max(0,target-damage)};
  }
  return {known,common,enoughForCommon,above,boundary,best};
}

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
      row.total=run.hits.reduce((a,b)=>a+b.damage,0);
      row.overkill=overkillAudit(run.hits);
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
    if (run?.hits.length && e.event==='normal' && e.charge>0 && e.lastDamage===run.hits.at(-1).damage &&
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
    run.hits.push(e);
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
