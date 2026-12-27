import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { local } from './game.mjs';
import { nextBattle } from './carry.mjs';
import { median } from './rounds.mjs';

const models=['decision','baseline','base50','withCarry','carry50','withSurge','surge50','frame','frame50'];
const positive=n=>Number.isFinite(n) && n>0;
const time=e=>Date.parse(e.time);

function pair(window) {
  const round=window[0],outcome=window.at(-1);
  const starts=window.filter(e=>e.event==='start');
  const predictions=window.filter(e=>e.event==='seal-projection');
  if (round?.event!=='round' || starts.length!==1 || predictions.length!==1) return;
  const [start]=starts,[prediction]=predictions;
  const {stage,endTick,remaining,model}=prediction;
  const epoch=start.receipt?.epoch;
  if (!Number.isInteger(epoch) || !Number.isInteger(endTick) || endTick!==round.endTick ||
      !(stage>0 && stage<=10 && start.target===stage && outcome.target===stage) ||
      outcome.resumed || outcome.forecast!==start.receipt.forecast ||
      !(remaining>1 && remaining<=30) || window.indexOf(start)>window.indexOf(prediction) ||
      !(time(round)<=time(start) && time(start)<time(prediction) && time(prediction)<time(outcome)) ||
      !(time(prediction)-time(start)<26000 && time(outcome)-time(start)<60000)) return;
  const observed=nextBattle({stage,endTick,last:round.damage,time:time(start),epoch},window);
  if (observed?.stage!==stage || !positive(observed.actual) || observed.actual!==outcome.damage) return;
  const estimates={...model,decision:outcome.forecast};
  if (!models.every(k=>positive(estimates[k]))) return;
  return {stage,endTick,leadMs:time(outcome)-time(prediction),actual:observed.actual,
    error:Object.fromEntries(models.map(k=>[k,estimates[k]-observed.actual]))};
}

// Score the recorded live predictions only. A later replay must not become a holdout.
export function auditSeals(events) {
  const rows=[],seen=new Set();
  let window=[];
  for (const e of events) {
    if (e.event==='round') window=[e];
    else if (window.length) window.push(e);
    if (e.event!=='outcome' || e.action!=='start') continue;
    const match=pair(window);
    const key=window[0]?.time+'/'+match?.endTick;
    if (match && !seen.has(key)) {
      seen.add(key);
      rows.push(match);
    }
    window=[];
  }
  const summary=[];
  for (const stage of new Set(rows.map(r=>r.stage))) {
    const group=rows.filter(r=>r.stage===stage);
    const samples=group.length;
    for (const model of models) {
      const errors=group.map(r=>r.error[model]);
      const pct=group.map(r=>100*r.error[model]/r.actual);
      summary.push({stage,model,samples,mae:Math.round(errors.reduce((n,v)=>n+Math.abs(v),0)/samples),
        meanAbsPct:+(pct.reduce((n,v)=>n+Math.abs(v),0)/samples).toFixed(3),
        medianSignedPct:+median(pct).toFixed(3),over:errors.filter(e=>e>0).length});
    }
  }
  return {rows,summary};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const records=fs.readFileSync(path.join(local,'events.jsonl'),'utf8').split(/\r?\n/);
  const events=records.filter(Boolean).map(line=>JSON.parse(line));
  console.log(JSON.stringify(auditSeals(events),null,2));
}
