import fs from 'node:fs';
import os from 'node:os';
import {pathToFileURL} from 'node:url';
import {replayRows} from './elements.mjs';
import {sameForecast} from './replay.mjs';
import {withReplayWorkers} from './replay-worker.mjs';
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

// Keep one private estimator per side. Neither the seed stream nor
// the warm-up is split across threads, including long paired holdouts.
export async function auditRows(source,plan,options={},workers=withReplayWorkers) {
  return (await auditRowGroup(source,[plan],options,workers))[0];
}

// Compare up to three finalists against one identical control. Keep the
// same worker budget as other replays and a fresh VM per layout.
export async function auditRowGroup(source,plans,options={},workers=withReplayWorkers) {
  const holdout=frameEvidence(options.seedStart,options.samples);
  if (!Array.isArray(plans) || !plans.length || plans.length>3) throw new Error('Expected 1 to 3 plans');
  const units=Object.values(source.world.units);
  if (source.formation!==undefined && source.formation!==units.map(u=>u.position+':'+u.element).join('|'))
    throw new Error('Source formation mismatch');
  const guard={epoch:source.epoch,formation:source.formation,
    positions:Object.fromEntries(units.map(u=>[u.id,u.position]))};
  const variants=plans.map(plan=>rowVariant(source,plan));
  const layouts=variants.map(v=>JSON.stringify(Object.values(v.next.world.units).map(u=>[u.position,u.element])));
  if (new Set(layouts).size!==plans.length) throw new Error('Duplicate layout');
  if (!source.reference) throw new Error('Missing native reference');
  const horizons=[[30,40],[10,160],[30,160],[60,160]];
  const measure=snapshot=>workers(snapshot,async send=>{
    const damage=[];
    for (const [seconds,samples] of horizons) {
      const result=await send({seconds,samples});
      if (snapshot===source && !damage.length && !sameForecast(source.reference,result))
        throw new Error('Native reference mismatch');
      damage.push(result.damage);
    }
    // Frame tasks in replay-worker also verify the native warm control.
    const frames=await send({frames:true,...holdout});
    if (frames?.seedStart!==holdout.seedStart) throw new Error('Mismatched row replay seeds');
    if ([frames.firstTen,frames.results].some(h=>!Array.isArray(h) || h.length!==holdout.samples))
      throw new Error('Incomplete paired holdout');
    return {damage,...frames};
  },{count:1});
  const [a,...trials]=await Promise.all([measure(source),...variants.map(v=>measure(v.next))]);
  return trials.map((b,index)=>{
    const {next,before,after}=variants[index];
    const native=horizons.map(([seconds,samples],i)=>({seconds,samples,gain:b.damage[i]/a.damage[i]-1}));
    const frames=['firstTen','results'].map(k=>pairedFrames(a[k],b[k],holdout.seedStart));
    const eligible=native.every(x=>x.gain>0) && frames.every(x=>x.halves.every(v=>v>0) &&
      x.wins>holdout.samples/2 && x.gain>2*x.standardError);
    return {time:source.time,guard,from:source.rows.length,to:next.rows.length,native,holdout,frames,eligible,before,after};
  });
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  os.setPriority(0,os.constants.priority.PRIORITY_BELOW_NORMAL);
  const [source,plan]=process.argv.slice(2,4).map(file=>JSON.parse(fs.readFileSync(file,'utf8')));
  const [seedStart,samples]=process.argv.slice(4).map(Number);
  const audit=Array.isArray(plan)?auditRowGroup:auditRows;
  console.log(JSON.stringify(await audit(source,plan,{seedStart,samples}),null,2));
}
