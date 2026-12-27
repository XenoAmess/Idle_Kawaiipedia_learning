import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { local } from './game.mjs';
import { pairedDamage } from './rounds.mjs';
import { sameForecast } from './replay.mjs';
import { withReplayWorkers,speedHoldout } from './replay-worker.mjs';
import { stableSpeed,speedStage,passesFrames } from './speed-scout.mjs';

// Explore the whole range for specific units without feeding multi-bottle
// plans to the live single-bottle controller.
export async function speedCurve(snapshot,names,limit,send,{screen=false}={}) {
  const {reference,world,referenceSamples=40}=snapshot;
  if (!Number.isSafeInteger(limit) || limit<1 || !(limit<=world.itemInventory.speed_up))
    throw new Error('Choose a positive dose within the captured speed inventory');
  if (!names.length || new Set(names).size!==names.length) throw new Error('Expected distinct unit names');
  const rows=names.flatMap(name=>{
    const matches=Object.values(world.units).filter(u=>u.name===name);
    if (matches.length!==1) throw new Error('Missing or ambiguous unit '+name);
    return Array.from({length:limit},(_,i)=>({name,speedId:matches[0].id,amount:i+1,deltas:{},gains:{}}));
  });
  if (!reference || !sameForecast(reference,await send({seconds:30,samples:referenceSamples})))
    throw new Error('Speed replay mismatch');
  let active=rows;
  for (const [key,seconds,samples] of [['preview',30,8],['check',30,40],['short',10,24],
      ['long',60,24],['fast',10,160],['full',30,160],['extended',60,160]]) {
    if (!active.length) break;
    const base=seconds===30 && samples===referenceSamples ? reference.damage :
      (await send({seconds,samples})).damage;
    await Promise.all(active.map(async row=>{
      const {speedId,amount}=row;
      const trial=await send({speedId,amount,seconds,samples});
      row.deltas[key]=trial.damage-base;
      row.gains[key]=row.deltas[key]/base;
      if (screen && !speedStage(row.deltas,key)) row.failedAt=key;
    }));
    if (screen) active=active.filter(row=>!row.failedAt);
  }
  const stable=active.filter(r=>stableSpeed(r.deltas));
  if (stable.length) {
    const control=send({frames:true});
    await Promise.all(stable.map(async row=>{
      const [a,b]=await Promise.all([control,send({frames:true,speedId:row.speedId,amount:row.amount})]);
      if (a.seedStart!==speedHoldout.seedStart || b.seedStart!==a.seedStart)
        throw new Error('Mismatched speed seeds');
      row.holdout={seedStart:a.seedStart,firstTen:pairedDamage(a.firstTen,b.firstTen),
        full:pairedDamage(a.results,b.results)};
      row.passesFrames=passesFrames(row.holdout);
    }));
  }
  return {time:snapshot.time,rows};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  os.setPriority(0,os.constants.priority.PRIORITY_BELOW_NORMAL);
  const snapshot=JSON.parse(fs.readFileSync(path.join(local,'combat.json'),'utf8'));
  const screen=process.argv[2]==='--screen';
  const [limit,...names]=process.argv.slice(screen?3:2);
  const report=await withReplayWorkers(snapshot,send=>speedCurve(snapshot,names,Number(limit),send,{screen}));
  console.log(JSON.stringify(report,null,2));
}
