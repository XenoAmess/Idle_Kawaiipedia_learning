import {battleHz} from './battle-clock.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { local } from './game.mjs';
import { replayRows } from './elements.mjs';
import { replay,loadEstimator,sameForecast } from './replay.mjs';
import { projectCombat,verifyWarmControl } from './carry.mjs';
import { pairedDamage } from './rounds.mjs';

export function planFormation(snapshot,names) {
  if (!names.length || names.length%2 || new Set(names).size!==names.length)
    throw new Error('Expected distinct pairs of names');
  const units=Object.values(snapshot.world.units);
  const next=structuredClone(snapshot);
  const members=names.map(name=>{
    const matches=Object.values(next.world.units).filter(u=>u.name===name);
    if (matches.length!==1) throw new Error('Unknown or ambiguous unit '+name);
    return matches[0];
  });
  const swaps=[];
  for (let i=0;i<members.length;i+=2) {
    const a=members[i],b=members[i+1];
    swaps.push([a.id,b.id]);
    [a.position,b.position]=[b.position,a.position];
  }
  const positions=new Map(Object.values(next.world.units).map(u=>[u.id,u.position]));
  next.rows=[...replayRows(units,positions,snapshot.rows,units,snapshot.rowRules)];
  delete next.reference;
  return {swaps,next};
}

export async function compareFormationFrames(engine,snapshot,names,holdout=false) {
  const {swaps,next}=planFormation(snapshot,names);
  const estimate=engine.estimateDpsByUnit;
  if (!snapshot.reference || !sameForecast(snapshot.reference,await replay(estimate,snapshot)))
    throw new Error('A matching native reference is required');
  await verifyWarmControl(engine,snapshot);
  await verifyWarmControl(engine,next,snapshot,swaps);
  const seedStart=holdout?160:0;
  const evaluate=plan=>projectCombat(engine,{snapshot:plan},
    {seconds:30,samples:holdout?48:32,carry:false,hz:battleHz,byUnit:true,split:true,seedStart});
  const before=evaluate(snapshot),after=evaluate(next);
  const units=Object.values(snapshot.world.units).map(({id,name})=>{
    const a=Math.round(before.damageByUnit[id]||0),b=Math.round(after.damageByUnit[id]||0);
    return {id,name,before:a,after:b,delta:b-a};
  }).sort((a,b)=>Math.abs(b.delta)-Math.abs(a.delta));
  return {time:snapshot.time,names,samples:before.samples,seconds:before.seconds,
    mean:[before.mean,after.mean],median:[before.median,after.median],
    gain:after.mean/before.mean-1,seedStart,firstTen:pairedDamage(before.firstTen,after.firstTen),
    full:pairedDamage(before.results,after.results),units};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  os.setPriority(0,os.constants.priority.PRIORITY_BELOW_NORMAL);
  const snapshot=JSON.parse(fs.readFileSync(path.join(local,'combat.json')));
  const names=process.argv.slice(2);
  const holdout=names.at(-1)==='--holdout';
  if (holdout) names.pop();
  const report=await compareFormationFrames(await loadEstimator({combat:true}),snapshot,names,holdout);
  console.log(JSON.stringify(report));
}
