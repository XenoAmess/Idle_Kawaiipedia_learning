// Offline only. A row snapshot has a known native control and worn gear,
// but no challenge progress or currency. Model one successful item at a time.
import fs from 'node:fs';
import os from 'node:os';
import {pathToFileURL} from 'node:url';
import {loadEstimator,workerEstimator,sameForecast,replay} from './replay.mjs';

export function challengeCost(q,remaining) {
  if (!Number.isSafeInteger(remaining) || remaining<1 || remaining>q.sure ||
      !Number.isSafeInteger(q.cost) || q.cost<=0 || !(q.chance>0 && q.chance<=1))
    throw Error('Unknown challenge terms');
  // Probability of reaching each attempt, including the forced last one.
  let attempts=0;
  for (let i=0;i<remaining;i++) attempts+=(1-q.chance)**i;
  return {nextChance:remaining===1?1:q.chance,meanCrystals:attempts*q.cost,limit:remaining*q.cost};
}

export function previewUpgrade({equipment,q7},snapshot,id,slot) {
  const world=structuredClone(snapshot.world);
  const owner=world.equipment.byUnit[id],unit=world.units[id];
  const item=owner?.items.find(i=>i.slot===slot && i.instanceId && i.instanceId===owner.equipped[slot]);
  if (!unit || item?.quality!==6 || item.q7 || item.legacy) return;
  owner.inbox??=[];
  world.challengeProgress={stages:{[q7.openStage]:{cleared:true}}};
  world.equipment.reforgeCrystals=q7.cost;
  const status=equipment.q7Status(world,unit,item.instanceId);
  if (status.reason) return;
  const costs=challengeCost(q7,status.left);
  const success=equipment.challengeQ7(world,unit,item.instanceId,{random:()=>0});
  if (!success.ok || !success.success || !success.equipped || item.q7!==true || world.equipment.reforgeCrystals!==0)
    throw Error('Unexpected upgrade result');
  return {variant:{...snapshot,world},costs};
}

export async function compareUpgrades(engine,snapshot,names,samples=40) {
  if (!Number.isSafeInteger(samples) || samples<1 || samples>400 || !names.length) throw Error('Specify names and sample count');
  const estimate=workerEstimator(engine.estimate);
  const reference=await replay(estimate,snapshot);
  if (!snapshot.reference || !sameForecast(snapshot.reference,reference)) throw Error('Native control mismatch');
  const baseline=samples===40?reference:await replay(estimate,snapshot,{samples});
  const results=[];
  for (const name of new Set(names)) {
    const units=Object.values(snapshot.world.units).filter(u=>u.name===name);
    if (units.length!==1) throw Error('Unknown or ambiguous unit '+name);
    for (const slot of ['weapon','jewel']) {
      const entry=previewUpgrade(engine,snapshot,units[0].id,slot);
      if (!entry) continue;
      const test=await replay(estimate,entry.variant,{samples});
      results.push({name,slot,...entry.costs,successGain:test.damage/baseline.damage-1});
    }
  }
  return {time:snapshot.time,seconds:30,samples,control:baseline.damage,results:results.sort((a,b)=>b.successGain-a.successGain)};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  os.setPriority(0,os.constants.priority.PRIORITY_LOW);
  const [, ,file,count,...names]=process.argv;
  const snapshot=JSON.parse(fs.readFileSync(file,'utf8'));
  console.log(JSON.stringify(await compareUpgrades(await loadEstimator({collection:true}),snapshot,names,Number(count)),null,2));
}
