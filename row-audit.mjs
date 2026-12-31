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
  next.rows=[...replayRows(original,positions,source.rows,Object.values(next.world.units),source.rowRules)];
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

const minSignal=.0001;

// Small consistent round-off errors can win most pairs and exceed 2 SE.
export function hasFrameSignal(frames) {
  return Array.isArray(frames) && frames.length===2 &&
    frames.some(h=>Number.isFinite(h?.gain) && h.gain>=minSignal);
}

const layoutKey=p=>JSON.stringify([Object.entries(p.positions).sort(),Object.entries(p.elements).sort()]);

// Only a layout that passed the first audit can pair with an identical
// result on the second one. Keep the original list for a future reprice
// after gear changes. Incomplete or ambiguous metadata takes the full path.
export function confirmationPlans(plans,passed) {
  if (!passed?.length || !Array.isArray(plans)) return plans;
  const found=new Set();
  for (const r of passed) {
    const before=r?.before,after=r?.after;
    if (!r?.eligible || !Array.isArray(before) || !before.length || !Array.isArray(after) ||
        after.length!==before.length || new Set(before.map(u=>u?.id)).size!==before.length) return plans;
    const positions={},elements={};
    for (const [i,u] of before.entries()) {
      const v=after[i];
      if (!u?.id || v?.id!==u.id || !u.element || !v.element ||
          !Number.isSafeInteger(u.position) || !Number.isSafeInteger(v.position)) return plans;
      if (u.position!==v.position) positions[u.id]=v.position;
      if (u.element!==v.element) elements[u.id]=v.element;
    }
    const key=layoutKey({positions,elements});
    const matches=plans.filter(p=>p?.positions && p.elements && layoutKey(p)===key);
    if (matches.length!==1 || found.has(matches[0])) return plans;
    found.add(matches[0]);
  }
  return plans.filter(p=>found.has(p));
}

// Divide a native shortlist into independent frame comparisons. If the
// leaders share a donor pair, reserve one place for the strongest plan
// that avoids it. Then prefer an unrelated exchange and a different color.
export function auditCandidates(results) {
  const score=p=>p.gains['30s@160'];
  const seen=new Set();
  // Live application later requires 0.1% at every comparison. Still
  // allow a tenfold improvement on recheck, or a single strong horizon.
  const ranked=results.filter(p=>[10,30,60].every(n=>Number.isFinite(p.gains?.[n+'s@160']) &&
    p.gains[n+'s@160']>0) && [10,30,60].some(n=>p.gains[n+'s@160']>=minSignal)).sort((a,b)=>score(b)-score(a)).filter(p=>{
      const key=layoutKey(p);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  if (ranked.length<=2) return ranked;
  const pairs=p=>p.swaps.map(pair=>JSON.stringify(pair.toSorted()));
  const selected=[ranked[0]];
  const leaders=ranked.slice(0,4);
  const count=pair=>leaders.filter(p=>pairs(p).includes(pair)).length;
  const common=pairs(ranked[0]).sort((a,b)=>count(b)-count(a)).find(k=>count(k)>=3);
  if (common) {
    const alternative=ranked.find(p=>!pairs(p).includes(common));
    if (alternative) selected.push(alternative);
  }
  while (selected.length<3) {
    const used=new Set(selected.flatMap(pairs));
    const rest=ranked.filter(p=>!selected.includes(p));
    const different=p=>!selected.some(q=>q.color===p.color);
    const distinct=p=>pairs(p).every(pair=>!used.has(pair));
    selected.push(rest.find(p=>distinct(p) && different(p)) ??
      rest.find(distinct) ?? rest.find(different) ?? rest[0]);
  }
  return selected;
}

// One group at a time. A second group is useful only when every
// candidate in the first failed. Each report carries its own seed block.
export async function auditShortlist(source,plans,seedStart,run=auditRowGroup) {
  const reports=[];
  for (let batch=0;batch<2;batch++) {
    const selected=auditCandidates(plans);
    if (!selected.length) break;
    const results=await run(source,selected,{samples:96,seedStart:seedStart+batch*96});
    if (results.length!==selected.length) throw new Error('Incomplete row audit');
    reports.push(...results);
    if (results.some(r=>r.eligible)) break;
    const used=new Set(selected.map(layoutKey));
    plans=plans.filter(p=>!used.has(layoutKey(p)));
  }
  return reports;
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
  if (options.spreadWarmup===true) {
    if (holdout.samples!==96) throw new Error('Expected 96 phase samples');
    holdout.spreadWarmup=true;
  }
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
  // Hold one lane per layout across all stages. A live shortlist can
  // stop a layout on its first losing or numerically flat panel. Manual
  // diagnostics retain their full comparisons even on a loss.
  const snapshots=[source,...variants.map(v=>v.next)];
  const nativePanels=plans.map(()=>[]);
  const withLanes=(run,lanes=[])=>lanes.length===snapshots.length ? run(lanes) :
    workers(snapshots[lanes.length],send=>withLanes(run,[...lanes,send]),{count:1});
  const compared=await withLanes(async lanes=>{
    let active=plans.map((_,i)=>i+1);
    for (const [seconds,samples] of horizons) {
      const [base,...trials]=await Promise.all([0,...active].map(i=>lanes[i]({seconds,samples})));
      if (samples===40 && !sameForecast(source.reference,base)) throw new Error('Native reference mismatch');
      if (![base,...trials].every(r=>Number.isFinite(r?.damage) && r.damage>0))
        throw new Error('Invalid row comparison');
      active=active.filter((lane,i)=>{
        const gain=trials[i].damage/base.damage-1;
        nativePanels[lane-1].push({seconds,samples,gain});
        return options.screen!==true || gain>1e-12;
      });
      if (!active.length) return [];
    }
    // Frame tasks in replay-worker also verify the native warm control.
    return Promise.all(lanes.map(async (send,i)=>{
      if (i!==0 && !active.includes(i)) return;
      const frames=await send({frames:true,...holdout});
      if (frames?.seedStart!==holdout.seedStart) throw new Error('Mismatched row replay seeds');
      if (frames.spreadWarmup!==holdout.spreadWarmup) throw new Error('Mismatched row warmup');
      if ([frames.firstTen,frames.results].some(h=>!Array.isArray(h) || h.length!==holdout.samples))
        throw new Error('Incomplete paired holdout');
      return frames;
    }));
  });
  return variants.map(({next,before,after},index)=>{
    const native=nativePanels[index],a=compared[0],b=compared[index+1];
    if (!b) return {time:source.time,guard,from:source.rows.length,to:next.rows.length,native,
      skippedFrames:true,eligible:false,before,after};
    const frames=['firstTen','results'].map(k=>pairedFrames(a[k],b[k],holdout.seedStart));
    const eligible=native.every(x=>x.gain>0) && hasFrameSignal(frames) && frames.every(x=>x.halves.every(v=>v>0) &&
      x.wins>holdout.samples/2 && x.gain>2*x.standardError);
    // Carry the screening category only on the matching layout. It
    // affects scheduling, never eligibility or frame measurements.
    const plan=plans[index];
    const conditional=plan.joint===true && plan.conditional===true && plan.swaps?.length===4 && before.length===8;
    return {time:source.time,guard,from:source.rows.length,to:next.rows.length,native,holdout,frames,eligible,before,after,
      ...(conditional?{conditional:true}:{})};
  });
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  os.setPriority(0,os.constants.priority.PRIORITY_BELOW_NORMAL);
  const [source,plan]=process.argv.slice(2,4).map(file=>JSON.parse(fs.readFileSync(file,'utf8')));
  const [seedStart,samples]=process.argv.slice(4).map(Number);
  const audit=Array.isArray(plan)?auditRowGroup:auditRows;
  console.log(JSON.stringify(await audit(source,plan,{seedStart,samples}),null,2));
}
