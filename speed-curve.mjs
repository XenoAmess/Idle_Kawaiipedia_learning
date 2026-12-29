import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { local } from './game.mjs';
import { pairedDamage } from './rounds.mjs';
import { sameForecast } from './replay.mjs';
import { withReplayWorkers,speedHoldout } from './replay-worker.mjs';
import { stableSpeed,speedStage,passesFrames } from './speed-scout.mjs';

import {matchesSpeedProof,speedAuditFailure} from './speed-batch.mjs';
export {speedAuditFailure};

// Three ordinary stage-20 supplies, all stock, one dominant recipient.
// Spending below 1% requires stronger evidence on both frame blocks.
function smallStack(snapshot,id,amount) {
  const {reference,world,stats}=snapshot;
  const share=reference?.dps?.[id]*30/reference?.damage;
  return amount>=39 && amount===world.itemInventory.speed_up &&
    amount<=Math.ceil(stats?.[id]?.speed/50) && share>=.99 && share<=1;
}

// Curve and audit reports alone never authorize a dose.
export async function speedCurve(snapshot,names,limit,send,{screen=false,seedStart,nomination=false,rejectedGain}={}) {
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
  const pair=(seconds,samples)=>Promise.all([
    seconds===30 && samples===referenceSamples ? reference : send({seconds,samples}),
    ...active.map(({speedId,amount})=>send({speedId,amount,seconds,samples}))
  ]);
  // Tiny high-speed lots usually miss the mandatory 10-second horizon.
  // Run its prefix first. A pass still needs every original comparison.
  const small=nomination && screen && strict && rows.length===1 &&
    rows[0].amount<=Math.ceil(snapshot.stats?.[rows[0].speedId]?.speed/50);
  const order=small ? ['short','fast','preview','check','long','full','extended'] :
    ['preview','check','short','long','fast','full','extended'];
  const stages={preview:[30,8],check:[30,40],short:[10,24],long:[60,24],
    fast:[10,160],full:[30,160],extended:[60,160]};
  let horizons;
  for (const key of order) {
    const [seconds,samples]=stages[key];
    if (!active.length) break;
    // After all short screens pass for one strong candidate, give the
    // longest job a head start. The same four lanes process 10s then 30s
    // alongside 60s. Apply the original gates in order before frame work.
    if (!small && key==='fast' && screen && strict && active.length===1 && active[0].amount>=20 &&
        Object.values(active[0].gains).every(g=>g>=.02)) {
      const [extended,fast,full]=await Promise.all([pair(60,160),pair(10,160),pair(30,160)]);
      horizons={fast,full,extended};
    }
    // A complete high-speed stack has already passed 10s at 160 and
    // both longer prefixes. Start 60s first to reuse its worker totals.
    // Apply 30s first as before. A weak prefix stays on the serial path.
    if (small && key==='full' && active.length===1 && active[0].subPercent &&
        active[0].gains.fast>=.0055 && active[0].gains.long>=.005 && active[0].gains.check>=.005) {
      const [extended,full]=await Promise.all([pair(60,160),pair(30,160)]);
      horizons={extended,full};
    }
    const [{damage:base},...trials]=horizons?.[key] ?? await pair(seconds,samples);
    active.forEach((row,i)=>{
      row.deltas[key]=trials[i].damage-base;
      row.gains[key]=row.deltas[key]/base;
      if (screen && !speedStage(row.deltas,key)) row.failedAt=key;
      // A batch must pass all three 160-sample horizons in matchesSpeedProof.
      // Shorter screens and diagnostic sweeps do not have this cutoff.
      else if (nomination && ['fast','full','extended'].includes(key) && !(row.gains[key]>=.01)) {
        // One refill-only reprice after both independent opening blocks
        // missed the safety margin. Recompute the native 160 trials even
        // here. Any different gain gets the ordinary full review.
        if (key==='fast' && small && Number.isFinite(rejectedGain) && rejectedGain>=.005 &&
            rejectedGain<=.0055 && row.gains[key]>=.005 && row.gains[key]<=.0055 &&
            smallStack(snapshot,row.speedId,row.amount) && Math.abs(rejectedGain-row.gains[key])<=1e-9) {
          row.repeatMargin=true;
          row.failedAt='fast-below-1pct';
        } else if (row.gains[key]>=.005 && smallStack(snapshot,row.speedId,row.amount)) row.subPercent=true;
        else row.failedAt=key+'-below-1pct';
      }
    });
    if (screen) active=active.filter(row=>!row.failedAt);
  }
  const stable=active.filter(r=>stableSpeed(r.deltas));
  if (stable.length) {
    const options=strict ? {frames:true,seedStart,samples:160,directGauge:true} : {frames:true};
    const control=send(options);
    await Promise.all(stable.map(async row=>{
      const [a,b]=await Promise.all([control,send({...options,speedId:row.speedId,amount:row.amount})]);
      if (a.seedStart!==(seedStart??speedHoldout.seedStart) || b.seedStart!==a.seedStart)
        throw new Error('Mismatched speed seeds');
      row.holdout={seedStart:a.seedStart,firstTen:pairedDamage(a.firstTen,b.firstTen),
        full:pairedDamage(a.results,b.results)};
      if (strict) {
        row.directGauge=!!(a.directGauge && b.directGauge);
        row.failedAt=speedAuditFailure(row.holdout,row.subPercent);
        row.passesFrames=!row.failedAt;
      } else row.passesFrames=passesFrames(row.holdout);
    }));
  }
  return {time:snapshot.time,rows};
}

// Build a single-use nomination only from two strict audits of the same
// captured combat state. Never refresh its lifetime when replayed.
export function nominateSpeed(snapshot,reports,now=Date.now()) {
  const {time,epoch,formation,world,stats}=snapshot;
  const units=Object.values(world.units);
  if (!Array.isArray(reports) || reports.length!==2 || !snapshot.reference ||
      formation!==units.map(u=>u.position+':'+u.element).join('|') ||
      !reports.every(r=>r.time===time && r.rows?.length===1)) return;
  const rows=reports.map(r=>r.rows[0]);
  const {speedId:id,amount,gains}=rows[0];
  const u=world.units[id];
  if (!u || !rows.every(r=>r.speedId===id && r.name===u.name && r.amount===amount &&
      r.passesFrames && !r.failedAt && stableSpeed(r.deltas) &&
      ['fast','full','extended'].every(k=>gains[k]===r.gains[k]))) return;
  const worn=world.equipment.byUnit[id]?.equipped || {};
  const proof={id,amount,position:u.position,used:u.permanentItemUses.speed_up,speed:stats[id].speed,
    boardRevision:world.pinboard?.revision,starRevision:world.stars?.revision,
    worn,epoch,formation,captured:Date.parse(time),blocks:rows.map(r=>r.holdout),
    native:{10:gains.fast,30:gains.full,60:gains.extended}};
  if (Object.values(proof.native).some(g=>g<.01) && smallStack(snapshot,id,amount))
    proof.subPercent=true;
  const collection={revision:world.pinboard?.revision,starRevision:world.stars?.revision};
  const original={epoch,formation,collection,positions:{[id]:u.position},worn:{[id]:worn},items:world.itemInventory};
  if (matchesSpeedProof(proof,original,now)) return proof;
}

export function saveNomination(proof) {
  const file=path.join(local,'speed-batch.json');
  const tmp=file+'.'+process.pid+'.tmp';
  fs.writeFileSync(tmp,JSON.stringify(proof));
  fs.renameSync(tmp,file);
}

export async function evaluateSpeedBatch(snapshot,name,amount,seeds,pool=withReplayWorkers,rejectedGain) {
  if (seeds.length!==2 || Math.abs(seeds[0]-seeds[1])<160 || !Number.isSafeInteger(amount) ||
      amount<2 || amount>snapshot.world.itemInventory.speed_up)
    throw new Error('Expected two disjoint blocks and a dose within inventory');
  const reports=await pool(snapshot,send=>{
    // Reuse identical deterministic comparisons, never the independent frame pairs.
    const cache=new Map();
    const compare=options=>{
      if (options.frames) return send(options);
      const key=JSON.stringify(options);
      if (!cache.has(key)) {
        const prefix=[8,24,40,160].includes(options.samples);
        cache.set(key,send(prefix?{...options,speedPrefix:true}:options));
      }
      return cache.get(key);
    };
    return Promise.all(seeds.map(seedStart=>speedCurve(snapshot,[name],[amount],compare,{screen:true,seedStart,nomination:true,rejectedGain})));
  });
  return {proof:nominateSpeed(snapshot,reports),reports};
}

async function reviewBatch(snapshot,name,amount,seeds) {
  const {proof,reports}=await evaluateSpeedBatch(snapshot,name,amount,seeds);
  if (!proof) throw new Error('No qualifying batch: '+JSON.stringify(reports));
  saveNomination(proof);
  console.log(JSON.stringify({name,amount,native:proof.native,blocks:proof.blocks}));
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  os.setPriority(0,os.constants.priority.PRIORITY_BELOW_NORMAL);
  if (process.argv[2]==='--nominate') {
    const [, , ,file,seeds,amount,name]=process.argv;
    await reviewBatch(JSON.parse(fs.readFileSync(file,'utf8')),name,Number(amount),seeds.split(',').map(Number));
  } else await printCurve();
}

async function printCurve() {
  const audit=process.argv[2]==='--audit';
  const screen=audit || process.argv[2]==='--screen';
  const snapshot=JSON.parse(fs.readFileSync(audit?process.argv[3]:path.join(local,'combat.json'),'utf8'));
  const seedStart=audit?Number(process.argv[4]):undefined;
  const [limit,...names]=process.argv.slice(audit?5:screen?3:2);
  const doses=audit?limit.split(',').map(Number):Number(limit);
  const report=await withReplayWorkers(snapshot,send=>speedCurve(snapshot,names,doses,send,{screen,seedStart}));
  console.log(JSON.stringify(report,null,2));
}
