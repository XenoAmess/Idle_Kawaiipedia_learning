import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { local } from './game.mjs';
import { loadEstimator,replay,sameForecast } from './replay.mjs';
import { projectCombat,verifyWarmControl } from './carry.mjs';
import { median } from './rounds.mjs';

export function gearOptions({pool,world}) {
  if (!pool) throw new Error('Use replay.mjs --verify --gear first');
  const options=[];
  for (const [unitId,items] of Object.entries(pool)) {
    const owner=world.equipment.byUnit[unitId];
    const u=world.units[unitId];
    if (!owner || !(u?.constellation>0)) continue;
    for (const item of items) {
      const {slot,instanceId:to,quality}=item;
      const from=owner.equipped[slot];
      if (!['weapon','jewel'].includes(slot) || !from || !to || from===to ||
          !Number.isInteger(quality) || quality<1 || quality>5) continue;
      const old=owner.items.find(i=>i.instanceId===from);
      if ([old,item].every(i=>i && i.ownerUnitId===unitId && i.slot===slot &&
          i.quality===quality && !i.locked && !i.legacy))
        options.push({unitId,name:u.name,slot,quality,from,to});
    }
  }
  return options;
}

function changeGear(snapshot,{unitId,from,to,slot}) {
  const {world,pool}=snapshot;
  const {equipment}=world;
  const current=equipment.byUnit[unitId];
  const replacement=pool[unitId].find(i=>i.instanceId===to);
  const owner={...current,equipped:{...current.equipped,[slot]:to},
    items:current.items.map(i=>i.instanceId===from?replacement:i)};
  return {...snapshot,world:{...world,equipment:{...equipment,byUnit:{...equipment.byUnit,[unitId]:owner}}}};
}

// Report paired changes rather than comparing a short run to a longer sample
// that includes the same seeds. These are diagnostics, never an equip request.
export function pairedDamage(before,after) {
  const n=before.length;
  if (n!==after.length || n<4 || n%2 || ![...before,...after].every(d=>Number.isFinite(d) && d>0))
    throw new Error('Expected matched positive damage samples in equal halves');
  const mean=values=>values.reduce((a,b)=>a+b,0)/values.length;
  const gains=before.map((value,i)=>after[i]-value);
  const base=mean(before),delta=mean(gains);
  const se=Math.sqrt(gains.reduce((sum,d)=>sum+(d-delta)**2,0)/(n-1)/n);
  const half=n/2;
  return {samples:n,mean:[base,mean(after)].map(Math.round),
    median:[median(before),median(after)].map(Math.round),gain:delta/base,standardError:se/base,
    wins:gains.filter(d=>d>0).length,
    halves:[mean(gains.slice(0,half))/mean(before.slice(0,half)),
      mean(gains.slice(half))/mean(before.slice(half))]};
}

export async function compareGearFrames(engine,snapshot,name,slot,to,holdout=false) {
  const options=gearOptions(snapshot).filter(o=>o.name===name && o.slot===slot && o.to===to);
  if (options.length!==1) throw new Error('Expected one supported replacement from the current gear screen');
  const change=options[0];
  const estimate=engine.estimateDpsByUnit;
  if (!snapshot.reference || !sameForecast(snapshot.reference,await replay(estimate,snapshot)))
    throw new Error('Native gear control mismatch');
  const plans=[snapshot,changeGear(snapshot,change)];
  for (const plan of plans) await verifyWarmControl(engine,plan);
  const seedStart=holdout?160:0;
  const [a,b]=plans.map(plan=>projectCombat(engine,{snapshot:plan},
    {seconds:30,samples:48,carry:false,hz:60,split:true,seedStart}));
  return {time:snapshot.time,change,seedStart,firstTen:pairedDamage(a.firstTen,b.firstTen),
    full:pairedDamage(a.results,b.results)};
}

export async function compareGear(snapshot,measure) {
  const options=gearOptions(snapshot);
  if (!snapshot.reference || !sameForecast(snapshot.reference,await measure(snapshot,30,40)))
    throw new Error('Native gear control mismatch');
  const controls={};
  const score=(entry,n)=>Math.min(entry.gains['10s'+n]/0.05,entry.gains['30s'+n]/0.02);
  let list=options.map(change=>({change,gains:{},delta:{}}));
  for (const n of [8,40,80,160]) {
    if (!list.length) break;
    for (const h of n===160?[10,30,60]:[10,30]) {
      const key=h+'s'+n;
      const base=controls[key]=h===30 && n===40?snapshot.reference.damage:(await measure(snapshot,h,n)).damage;
      for (const entry of list) {
        const trial=changeGear(snapshot,entry.change);
        const delta=(await measure(trial,h,n)).damage-base;
        entry.delta[key]=delta;
        entry.gains[key]=delta/base;
      }
    }
    if (n===8) {
      const best=h=>[...list].sort((a,b)=>b.gains[h+'s8']-a.gains[h+'s8']).slice(0,16);
      list=[...new Set([...best(10),...best(30)])];
    } else {
      list.sort((a,b)=>score(b,n)-score(a,n));
      if (n<160) list=list.slice(0,n===40?12:6);
    }
  }
  for (const entry of list) {
    const d=entry.delta;
    entry.qualifies=score(entry,80)>=1 && score(entry,160)>=1 && d['60s160']>0 &&
      [10,30].every(h=>2*d[h+'s160']>d[h+'s80']);
  }
  return {time:snapshot.time,screened:options.length,controls,results:list};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  os.setPriority(0,os.constants.priority.PRIORITY_BELOW_NORMAL);
  const snapshot=JSON.parse(fs.readFileSync(path.join(local,'combat.json'),'utf8'));
  const frames=process.argv[2]==='--frames';
  const estimate=await loadEstimator({combat:frames});
  const [name,slot,to,flag]=process.argv.slice(3);
  if (frames && (process.argv.length>7 || (flag && flag!=='--holdout')))
    throw new Error('Use --frames NAME SLOT INSTANCE [--holdout]');
  const results=frames ? await compareGearFrames(estimate,snapshot,name,slot,to,flag==='--holdout') :
    await compareGear(snapshot,(s,seconds,samples)=>replay(estimate,s,{seconds,samples}));
  console.log(JSON.stringify(results,null,2));
}
