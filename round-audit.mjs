import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {local} from './game.mjs';
import {nextBattle,projectCombat,verifyWarmControl} from './carry.mjs';
import {loadEstimator,replay} from './replay.mjs';
import {median} from './rounds.mjs';

// Compare the same actual fight to two predictions. The interval refers
// to individual damage rolls, not uncertainty in their mean.
export function scoreRolls(actual,values) {
  if (!Number.isFinite(actual) || actual<=0 || !Array.isArray(values) || values.length<10 ||
      !values.every(x=>Number.isFinite(x) && x>0)) throw new Error('Invalid damage sample');
  const sorted=values.toSorted((a,b)=>a-b),n=sorted.length;
  const p10=sorted[Math.ceil(n*.1)-1],p90=sorted[Math.ceil(n*.9)-1];
  const centre=median(sorted),mean=sorted.reduce((a,b)=>a+b,0)/n;
  const rank=sorted.reduce((count,x)=>count+(x<actual?1:x===actual ? 0.5 : 0),0)/n;
  return {mean:Math.round(mean),median:Math.round(centre),rank,
    p10:Math.round(p10),p90:Math.round(p90),inside:actual>=p10 && actual<=p90,
    absoluteError:Math.round(Math.abs(actual-centre))};
}

export function roundInputs(captures,events) {
  const used=new Set(),matches=[];
  for (const d of captures.toSorted((a,b)=>a.time-b.time)) {
    if (d.stage || !Number.isFinite(d.surgeReadyAt) || !Number.isSafeInteger(d.endTick)) continue;
    const next=nextBattle(d,events);
    if (next?.seconds!==10) continue;
    const key=d.endTick+'/'+d.last;
    if (used.has(key)) continue;
    used.add(key);
    matches.push({data:d,actual:next.actual});
  }
  return matches;
}

export async function compareRound(engine,{data,actual},seedStart) {
  const samples=48,seconds=10;
  if (!Number.isSafeInteger(seedStart) || seedStart<260) throw new Error('Expected independent seeds');
  await verifyWarmControl(engine,data.snapshot);
  const reference=await replay(engine.estimateDpsByUnit,data.snapshot,{samples,seconds});
  const control=projectCombat(engine,data,{seconds,samples,carry:false});
  if (control.mean!==reference.damage) throw new Error('10 second native mismatch');
  const frames=projectCombat(engine,data,{seconds,samples,carry:true,measured:true,hz:60,seedStart});
  return {endTick:data.endTick,actual,seedStart,samples,
    native:scoreRolls(actual,control.results),frames:scoreRolls(actual,frames.results)};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  os.setPriority(0,os.constants.priority.PRIORITY_BELOW_NORMAL);
  const [first,...files]=process.argv.slice(2);
  if (!files.length) throw new Error('Use FIRST_SEED PHASE_FILE ...');
  const events=fs.readFileSync(path.join(local,'events.jsonl'),'utf8').trim().split(/\r?\n/).map(JSON.parse);
  const inputs=roundInputs(files.map(f=>JSON.parse(fs.readFileSync(f,'utf8'))),events);
  const engine=await loadEstimator({combat:true});
  let seedStart=Number(first);
  for (const input of inputs) {
    const comparison=await compareRound(engine,input,seedStart);
    console.log(JSON.stringify(comparison));
    seedStart+=comparison.samples;
  }
  console.error('Matched '+inputs.length+' of '+files.length+' snapshots');
}
