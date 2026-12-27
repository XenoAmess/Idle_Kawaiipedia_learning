import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {local} from './game.mjs';
import {loadEstimator} from './replay.mjs';
import {nextBattle,projectCombat,verifyWarmControl} from './carry.mjs';
import {withoutDose} from './dose-impact.mjs';
import {pairedDamage} from './rounds.mjs';

// Conditional on the exact same initial gauges, active buffs and cooldowns.
// Removing the attribute on a copy cannot reconstruct pre-dose combat history.
export async function dosePhase(engine,data,name,item,amount,seedStart,events,
    verify=verifyWarmControl,measure=projectCombat) {
  if (!Number.isSafeInteger(seedStart) || seedStart<256 || !Number.isSafeInteger(seedStart+24))
    throw new Error('Expected an unused phase seed range');
  const {snapshot,dynamic,clock,surgeReadyAt,endTick}=data;
  const {before,id,stat}=withoutDose(snapshot,name,item,amount);
  const gauge=dynamic?.[id]?.atkGauge;
  if (!Number.isFinite(clock) || !Number.isFinite(surgeReadyAt) ||
      !Number.isSafeInteger(endTick) || !Number.isFinite(gauge) || gauge<0)
    throw new Error('Missing combat phase');
  const settings={samples:24,seconds:30,carry:true,measured:true,hz:60,seedStart,split:true};
  for (const state of [before,snapshot]) await verify(engine,state);
  const [a,b]=[before,snapshot].map(state=>measure(engine,{...data,snapshot:state},settings));
  if ([a,b].some(t=>t?.firstTen?.length!==24 || t.results?.length!==24))
    throw new Error('Incomplete carried pairs');
  const firstTen=pairedDamage(a.firstTen,b.firstTen),full=pairedDamage(a.results,b.results);
  const next=nextBattle(data,events);
  const observed=next?.seconds===10 && next.actual>0 ?
    {damage:next.actual,predicted:firstTen.mean[1]} : undefined;
  return {endTick,name,item,amount,stat,seedStart,gauge,surgeIn:surgeReadyAt-clock,firstTen,full,observed};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  os.setPriority(0,os.constants.priority.PRIORITY_BELOW_NORMAL);
  const [, ,name,item,count,firstSeed,...files]=process.argv;
  if (!files.length) throw new Error('Use NAME ITEM COUNT SEED FILE ...');
  const engine=await loadEstimator({combat:true});
  const events=fs.readFileSync(path.join(local,'events.jsonl'),'utf8').trim().split(/\r?\n/).map(JSON.parse);
  const seen=new Set();
  for (const [i,file] of files.entries()) {
    const data=JSON.parse(fs.readFileSync(file,'utf8'));
    if (seen.has(data.endTick)) throw new Error('Duplicate settlement');
    seen.add(data.endTick);
    const result=await dosePhase(engine,data,name,item,Number(count),Number(firstSeed)+i*24,events);
    console.log(JSON.stringify(result));
  }
}
