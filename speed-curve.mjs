import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { local } from './game.mjs';
import { pairedDamage } from './rounds.mjs';
import { sameForecast } from './replay.mjs';
import { withReplayWorkers,speedHoldout } from './replay-worker.mjs';
import { stableSpeed,speedStage,passesFrames } from './speed-scout.mjs';

// A single low-frequency attack can reverse a small average. For large
// doses require evidence on a separate 160-pair block at both horizons.
export function speedAuditFailure(holdout) {
  for (const key of ['firstTen','full']) {
    const h=holdout?.[key];
    if (h?.samples!==160 || !Number.isFinite(h.gain) || !Number.isFinite(h.standardError) ||
        h.standardError<0 || !Number.isSafeInteger(h.wins) || h.wins<0 || h.wins>160 ||
        !Array.isArray(h.halves) || h.halves.length!==2 || !h.halves.every(Number.isFinite)) return key+'-incomplete';
    if (!h.halves.every(n=>n>0)) return key+'-split';
    if (h.wins<=80) return key+'-wins';
    if (!(h.gain>2*h.standardError)) return key+'-uncertain';
  }
}

// Explore the whole range for specific units without feeding multi-bottle
// plans to the live single-bottle controller.
export async function speedCurve(snapshot,names,limit,send,{screen=false,seedStart}={}) {
  const {reference,world,referenceSamples=40}=snapshot;
  const strict=seedStart!==undefined;
  if (strict && (!Number.isSafeInteger(seedStart) || seedStart<256 || !Number.isSafeInteger(seedStart+160)))
    throw new Error('Expected a fresh speed audit seed');
  const valid=n=>Number.isSafeInteger(n) && n>0 && n<=world.itemInventory.speed_up;
  if (Array.isArray(limit) ? (!limit.length || new Set(limit).size!==limit.length || !limit.every(valid)) : !valid(limit))
    throw new Error('Choose a positive dose within the captured speed inventory');
  const amounts=Array.isArray(limit)?limit:Array.from({length:limit},(_,i)=>i+1);
  if (!names.length || new Set(names).size!==names.length) throw new Error('Expected distinct unit names');
  const rows=names.flatMap(name=>{
    const matches=Object.values(world.units).filter(u=>u.name===name);
    if (matches.length!==1) throw new Error('Missing or ambiguous unit '+name);
    return amounts.map(amount=>({name,speedId:matches[0].id,amount,deltas:{},gains:{}}));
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
    const options=strict ? {frames:true,seedStart,samples:160} : {frames:true};
    const control=send(options);
    await Promise.all(stable.map(async row=>{
      const [a,b]=await Promise.all([control,send({...options,speedId:row.speedId,amount:row.amount})]);
      if (a.seedStart!==(seedStart??speedHoldout.seedStart) || b.seedStart!==a.seedStart)
        throw new Error('Mismatched speed seeds');
      row.holdout={seedStart:a.seedStart,firstTen:pairedDamage(a.firstTen,b.firstTen),
        full:pairedDamage(a.results,b.results)};
      if (strict) {
        row.failedAt=speedAuditFailure(row.holdout);
        row.passesFrames=!row.failedAt;
      } else row.passesFrames=passesFrames(row.holdout);
    }));
  }
  return {time:snapshot.time,rows};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  os.setPriority(0,os.constants.priority.PRIORITY_BELOW_NORMAL);
  const audit=process.argv[2]==='--audit';
  const screen=audit || process.argv[2]==='--screen';
  const snapshot=JSON.parse(fs.readFileSync(audit?process.argv[3]:path.join(local,'combat.json'),'utf8'));
  const seedStart=audit?Number(process.argv[4]):undefined;
  const [limit,...names]=process.argv.slice(audit?5:screen?3:2);
  const doses=audit?limit.split(',').map(Number):Number(limit);
  const report=await withReplayWorkers(snapshot,send=>speedCurve(snapshot,names,doses,send,{screen,seedStart}));
  console.log(JSON.stringify(report,null,2));
}
