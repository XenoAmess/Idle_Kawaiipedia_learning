import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {local} from './game.mjs';
import {loadEstimator} from './replay.mjs';
import {nextBattle,projectCombat,verifyWarmControl} from './carry.mjs';
import {rowVariant} from './row-audit.mjs';
import {matchesReview} from './row-trial.mjs';
import {pairedDamage} from './rounds.mjs';

// The same gauges, buffs, cooldowns and surge timer enter both layouts.
// These are conditional estimates, never independent approval to swap.
export async function rowPhase(engine,data,audit,seedStart,events,
    verify=verifyWarmControl,measure=projectCombat,minute=false) {
  const {snapshot,epoch,endTick,clock,surgeReadyAt}=data;
  const units=Object.values(snapshot.world.units);
  const identity={epoch,roster:units.length,formation:units.map(u=>u.position+':'+u.element).join('|'),
    positions:Object.fromEntries(units.map(u=>[u.id,u.position]))};
  if (!matchesReview(identity,audit) || snapshot.rows.length!==audit.from ||
      !audit.before?.length || audit.before.length!==audit.after?.length ||
      new Set(audit.after.map(u=>u.id)).size!==audit.after.length)
    throw new Error('Different starting formation');
  if (!Number.isSafeInteger(endTick) || !Number.isFinite(clock) || !Number.isFinite(surgeReadyAt) ||
      !Number.isSafeInteger(seedStart) || seedStart<260 || !Number.isSafeInteger(seedStart+24))
    throw new Error('Invalid phase or seeds');
  const positions={},elements={};
  for (const u of audit.after) {
    const base=snapshot.world.units[u.id];
    if (!base || !audit.before.some(b=>b.id===u.id && b.element===base.element && b.position===base.position))
      throw new Error('Mismatched swap');
    positions[u.id]=u.position;
    elements[u.id]=u.element;
  }
  const {next}=rowVariant(snapshot,{positions,elements,rows:audit.to});
  const settings={samples:24,seconds:minute?60:30,carry:true,measured:true,hz:60,seedStart,split:true};
  for (const state of [snapshot,next]) await verify(engine,state);
  const [a,b]=[snapshot,next].map(state=>measure(engine,{...data,snapshot:state},settings));
  if ([a,b].some(t=>t?.firstTen?.length!==24 || t.results?.length!==24))
    throw new Error('Incomplete carried pairs');
  const firstTen=pairedDamage(a.firstTen,b.firstTen),full=pairedDamage(a.results,b.results);
  let intervals;
  if (minute) {
    if ([a,b].some(t=>!Array.isArray(t.firstThirty) || t.firstThirty.length!==24))
      throw new Error('Incomplete first half of minute');
    const middle=t=>t.firstThirty.map((v,i)=>v-t.firstTen[i]);
    const last=t=>t.results.map((v,i)=>v-t.firstThirty[i]);
    intervals={seconds:60,middle:pairedDamage(middle(a),middle(b)),last:pairedDamage(last(a),last(b))};
  }
  const observed=nextBattle(data,events);
  return {endTick,seedStart,surgeIn:surgeReadyAt-clock,firstTen,full,...intervals,
    actual:observed?.seconds===10 ? observed.actual : undefined};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  os.setPriority(0,os.constants.priority.PRIORITY_BELOW_NORMAL);
  const minute=process.argv[2]==='--minute';
  const [input,first,...files]=process.argv.slice(minute?3:2);
  if (!files.length) throw new Error('Use AUDIT FIRST_SEED PHASE_FILE ...');
  const engine=await loadEstimator({combat:true});
  const events=fs.readFileSync(path.join(local,'events.jsonl'),'utf8').trim().split(/\r?\n/).map(JSON.parse);
  const audit=JSON.parse(fs.readFileSync(input,'utf8'));
  const seen=new Set();
  for (const [i,file] of files.entries()) {
    const data=JSON.parse(fs.readFileSync(file,'utf8'));
    if (seen.has(data.endTick)) throw new Error('Duplicate settlement');
    seen.add(data.endTick);
    console.log(JSON.stringify(await rowPhase(engine,data,audit,Number(first)+24*i,events,verifyWarmControl,projectCombat,minute)));
  }
}
