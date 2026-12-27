import fs from 'node:fs';
import os from 'node:os';
import {pathToFileURL} from 'node:url';
import {replayRows} from './elements.mjs';
import {loadEstimator,replay,sameForecast} from './replay.mjs';
import {projectCombat,verifyWarmControl} from './carry.mjs';
import {pairedDamage} from './rounds.mjs';

export function rowVariant(source,plan) {
  const next=structuredClone(source);
  delete next.reference;
  const before=[],after=[];
  const original=Object.values(source.world.units);
  const positions=new Map(original.map(u=>[u.id,u.position]));
  const occupied=new Set(positions.values());
  for (const id of new Set([...Object.keys(plan.positions),...Object.keys(plan.elements)])) {
    const unit=next.world.units[id];
    if (!unit) throw new Error('Unknown unit');
    const {position,element}=unit;
    before.push({id,position,element});
    unit.position=plan.positions[id]??position;
    unit.element=plan.elements[id]??element;
    if (!occupied.has(unit.position) || !unit.elementOptions.includes(unit.element)) throw new Error('Invalid assignment');
    positions.set(id,unit.position);
    after.push({id,position:unit.position,element:unit.element});
  }
  if (new Set(positions.values()).size!==original.length) throw new Error('Occupied position');
  next.rows=[...replayRows(original,positions,source.rows,Object.values(next.world.units))];
  if (plan.rows!==next.rows.length) throw new Error('Wrong number of active rows');
  return {before,after,next};
}

export function frameEvidence(seedStart=260,samples=48) {
  if (!Number.isSafeInteger(seedStart) || seedStart<260 ||
      !Number.isSafeInteger(samples) || samples<48 || samples>160 || samples%2 ||
      !Number.isSafeInteger(seedStart+samples)) throw new Error('Expected independent paired samples');
  return {seedStart,samples};
}

// Preserve the untrimmed estimate and identify paired extremes for
// independent reproduction. Never silently drop a bad seed.
export function pairedFrames(before,after,seedStart) {
  const summary=pairedDamage(before,after);
  const ranked=before.map((value,i)=>({seed:seedStart+i,before:Math.round(value),
    after:Math.round(after[i]),delta:Math.round(after[i]-value)})).sort((a,b)=>a.delta-b.delta);
  return {...summary,worst:ranked[0],best:ranked.at(-1)};
}

export async function auditRows(engine,source,plan,options={}) {
  const holdout=frameEvidence(options.seedStart,options.samples);
  const {before,after,next}=rowVariant(source,plan);
  if (!source.reference || !sameForecast(source.reference,await replay(engine.estimateDpsByUnit,source)))
    throw new Error('Native reference mismatch');
  const native=[];
  for (const [seconds,samples] of [[30,40],[10,160],[30,160],[60,160]]) {
    const [a,b]=await Promise.all([source,next].map(s=>replay(engine.estimateDpsByUnit,s,{seconds,samples})));
    native.push({seconds,samples,gain:b.damage/a.damage-1});
  }
  for (const t of [source,next]) await verifyWarmControl(engine,t);
  const [a,b]=[source,next].map(snapshot=>projectCombat(engine,{snapshot},
    {seconds:30,hz:60,...holdout,carry:false,split:true}));
  const frames=['firstTen','results'].map(k=>pairedFrames(a[k],b[k],holdout.seedStart));
  const eligible=native.every(x=>x.gain>0) && frames.every(x=>x.halves.every(v=>v>0) &&
    x.wins>holdout.samples/2 && x.gain>2*x.standardError);
  return {time:source.time,from:source.rows.length,to:next.rows.length,native,holdout,frames,eligible,before,after};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  os.setPriority(0,os.constants.priority.PRIORITY_BELOW_NORMAL);
  const [source,plan]=process.argv.slice(2,4).map(file=>JSON.parse(fs.readFileSync(file,'utf8')));
  const [seedStart,samples]=process.argv.slice(4).map(Number);
  console.log(JSON.stringify(await auditRows(await loadEstimator({combat:true}),source,plan,{seedStart,samples}),null,2));
}
