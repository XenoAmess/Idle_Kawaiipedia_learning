import fs from 'node:fs';
import os from 'node:os';
import {pathToFileURL} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {sameForecast} from './replay.mjs';
import {withReplayWorkers} from './replay-worker.mjs';

// Hold the latest roster, levels, positions, and gear fixed. The earlier
// snapshot supplies only the prior star count and unchanged placements.
export function collectionVariants(old,current,copies=1) {
  const prior=old.world.stars,now=current.world.stars,id=now.selectedUnitId;
  if (!Number.isSafeInteger(copies) || copies<1 || !(Date.parse(old.time)<Date.parse(current.time)) || !current.reference ||
      !id || prior.selectedUnitId!==id || !current.world.units[id] ||
      !Number.isSafeInteger(prior.byUnit[id]?.count) || prior.byUnit[id].count<1 ||
      !Number.isSafeInteger(now.byUnit[id]?.count) || now.byUnit[id].count!==prior.byUnit[id].count+copies ||
      [...new Set([...Object.keys(prior.byUnit),...Object.keys(now.byUnit)])].some(k=>
        k!==id && prior.byUnit[k]?.count!==now.byUnit[k]?.count))
    throw new Error('Expected exactly the requested additional stars on the same target');
  const prev=old.world.pinboard.placed,p=current.world.pinboard;
  const placed=new Map(p.placed.map(v=>[v.id,v]));
  if (placed.size!==p.placed.length || prev.length>=placed.size || new Set(prev.map(v=>v.id)).size!==prev.length ||
      prev.some(v=>!isDeepStrictEqual(placed.get(v.id),v)) ||
      ![p.revision,now.revision].every(n=>Number.isSafeInteger(n) && Number.isSafeInteger(n+1)))
    throw new Error('Expected only new placements, with prior pieces intact');
  const variant=(priorStar,priorBoard)=>{
    const copy=structuredClone(current);
    delete copy.reference;
    delete copy.encounter;
    if (priorStar) {
      copy.world.stars.byUnit[id].count-=copies;
      copy.world.stars.revision++;
    }
    if (priorBoard) {
      copy.world.pinboard.placed=structuredClone(prev);
      copy.world.pinboard.revision++;
    }
    return copy;
  };
  return {current,prior:variant(true,true),noStar:variant(true,false),noPins:variant(false,true)};
}

async function totals(s) {
  return withReplayWorkers(s,async send=>{
    const result=[];
    for (const [seconds,samples] of [[30,40],[10,80],[30,80],[60,40]]) {
      const trial=await send({seconds,samples});
      if (!result.length && s.reference && !sameForecast(s.reference,trial)) throw new Error('Native control mismatch');
      result.push(trial.damage);
    }
    return result;
  },{count:1});
}

export async function collectionImpact(old,current,measure=totals,copies=1) {
  const variants=collectionVariants(old,current,copies);
  const [live,noPins]=await Promise.all([measure(current),measure(variants.noPins)]);
  const [noStar,prior]=await Promise.all([measure(variants.noStar),measure(variants.prior)]);
  if (![live,noPins,noStar,prior].every(a=>Array.isArray(a) && a.length===4 &&
      a.every(v=>Number.isFinite(v) && v>0)) || live[0]!==current.reference.damage)
    throw new Error('Incomplete or invalid collection comparison');
  const stars=current.world.stars,id=stars.selectedUnitId;
  const gains=[10,30,60].map((seconds,i)=>{
    const j=i+1;
    return {seconds,samples:seconds===60?40:80,damage:live[j],star:live[j]/noStar[j]-1,
      placements:live[j]/noPins[j]-1,combined:live[j]/prior[j]-1,starOnPriorBoard:noPins[j]/prior[j]-1};
  });
  return {time:current.time,name:current.world.units[id].name,count:stars.byUnit[id].count,copies,
    added:current.world.pinboard.placed.length-old.world.pinboard.placed.length,gains};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  os.setPriority(0,os.constants.priority.PRIORITY_BELOW_NORMAL);
  const [before,after,copies='1',...rest]=process.argv.slice(2);
  if (!after || rest.length || !/^[1-9]\d*$/.test(copies)) throw new Error('Use BEFORE AFTER [COPIES]');
  const [old,current]=[before,after].map(f=>JSON.parse(fs.readFileSync(f,'utf8')));
  console.log(JSON.stringify(await collectionImpact(old,current,totals,Number(copies)),null,2));
}
