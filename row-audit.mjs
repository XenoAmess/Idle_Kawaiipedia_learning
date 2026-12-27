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

export async function auditRows(engine,source,plan) {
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
    {seconds:30,hz:60,samples:48,seedStart:260,carry:false,split:true}));
  const frames=[pairedDamage(a.firstTen,b.firstTen),pairedDamage(a.results,b.results)];
  const eligible=native.every(x=>x.gain>0) && frames.every(x=>x.halves.every(v=>v>0) &&
    x.wins>24 && x.gain>2*x.standardError);
  return {time:source.time,from:source.rows.length,to:next.rows.length,native,frames,eligible,before,after};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  os.setPriority(0,os.constants.priority.PRIORITY_BELOW_NORMAL);
  const [source,plan]=process.argv.slice(2,4).map(file=>JSON.parse(fs.readFileSync(file,'utf8')));
  console.log(JSON.stringify(await auditRows(await loadEstimator({combat:true}),source,plan),null,2));
}
