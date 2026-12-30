import {battleHz} from './battle-clock.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { local } from './game.mjs';
import { changeGear,loadEstimator,replay,sameForecast } from './replay.mjs';
import { withReplayWorkers } from './replay-worker.mjs';
import { projectCombat,verifyWarmControl } from './carry.mjs';
import { pairedDamage } from './rounds.mjs';

export function gearOptions({pool,world}) {
  if (!pool) throw new Error('Use replay.mjs --verify --gear first');
  const options=[];
  for (const [unitId,items] of Object.entries(pool)) {
    const owner=world.equipment.byUnit[unitId];
    const u=world.units[unitId];
    if (!owner || owner.pending || !(u?.constellation>0)) continue;
    for (const item of items) {
      const {slot,instanceId:to,quality}=item;
      const from=owner.equipped[slot];
      if (!['weapon','jewel'].includes(slot) || !from || !to || from===to ||
          !Number.isInteger(quality) || quality<1 || quality>6) continue;
      const old=owner.items.find(i=>i.instanceId===from);
      if ([old,item].every(i=>i && i.ownerUnitId===unitId && i.slot===slot &&
          i.quality===quality && !i.locked && !i.legacy))
        options.push({unitId,name:u.name,slot,quality,from,to});
    }
  }
  return options;
}

function resolveGear(snapshot,name,slot,to) {
  const options=gearOptions(snapshot).filter(o=>o.name===name && o.slot===slot && o.to===to);
  if (options.length!==1) throw new Error('Expected one supported replacement from the current gear screen');
  return options[0];
}

export async function auditGearFrames(snapshot,name,slot,to,workers=withReplayWorkers) {
  const change=resolveGear(snapshot,name,slot,to);
  const seedStart=320,samples=96;
  return workers(snapshot,async send=>{
    if (!snapshot.reference || !sameForecast(snapshot.reference,await send({seconds:30,samples:40})))
      throw new Error('Native gear control mismatch');
    const pairs=await Promise.all([seedStart,seedStart+samples].map(start=>
      Promise.all([null,change].map(gear=>send({frames:true,seedStart:start,samples,gear})))));
    const matched=key=>pairedDamage(...[0,1].map(side=>pairs.flatMap((pair,index)=>{
      if (pair[side]?.seedStart!==seedStart+index*samples) throw new Error('Mismatched gear replay seeds');
      const values=pair[side][key];
      if (!Array.isArray(values) || values.length!==samples) throw new Error('Incomplete gear replay');
      return values;
    })));
    return {time:snapshot.time,change,seedStart,firstTen:matched('firstTen'),full:matched('results')};
  });
}

export async function compareGearFrames(engine,snapshot,name,slot,to,holdout=false) {
  const change=resolveGear(snapshot,name,slot,to);
  const estimate=engine.estimateDpsByUnit;
  if (!snapshot.reference || !sameForecast(snapshot.reference,await replay(estimate,snapshot)))
    throw new Error('Native gear control mismatch');
  const plans=[snapshot,changeGear(snapshot,change)];
  for (const plan of plans) await verifyWarmControl(engine,plan);
  const seedStart=holdout?160:0;
  const [a,b]=plans.map(plan=>projectCombat(engine,{snapshot:plan},
    {seconds:30,samples:48,carry:false,hz:battleHz,split:true,seedStart}));
  return {time:snapshot.time,change,seedStart,firstTen:pairedDamage(a.firstTen,b.firstTen),
    full:pairedDamage(a.results,b.results)};
}

// The ordinary nomination requires 5% and 2% at ten and thirty seconds.
// The alternate nomination needs at least 1% on both. Keep the manual
// comparison exhaustive, including its diagnostics for losing candidates.
export const gearFloor=gain=>Number.isFinite(gain) && gain>=.01;

export async function compareGear(snapshot,measure,{nominateOnly=false}={}) {
  if (measure) return screenGear(snapshot,(change,h,n)=>measure(change?changeGear(snapshot,change):snapshot,h,n),nominateOnly);
  return withReplayWorkers(snapshot,send=>screenGear(snapshot,(gear,seconds,samples)=>send({gear,seconds,samples}),nominateOnly));
}

async function screenGear(snapshot,measure,nominateOnly) {
  const options=gearOptions(snapshot);
  if (!snapshot.reference || !sameForecast(snapshot.reference,await measure(null,30,40)))
    throw new Error('Native gear control mismatch');
  const controls={};
  const score=(entry,n)=>Math.min(entry.gains['10s'+n]/0.05,entry.gains['30s'+n]/0.02);
  let list=options.map(change=>({change,gains:{},delta:{}}));
  let skipped=0;
  for (const n of [8,40,80,160]) {
    if (!list.length) break;
    const horizons=n===160?[10,30,60]:[10,30];
    for (const [index,h] of horizons.entries()) {
      // Preserve the original top six and tie order. Never promote a
      // seventh item or discard one on a noisy eight- or forty-seed rank.
      if (nominateOnly && n===160) {
        const before=list.length;
        const required=index===0?['10s80','30s80']:[horizons[index-1]+'s160'];
        list=list.filter(({gains})=>required.every(k=>gearFloor(gains[k])));
        skipped+=(before-list.length)*(horizons.length-index);
        if (!list.length) break;
      }
      const key=h+'s'+n;
      const base=controls[key]=h===30 && n===40?snapshot.reference.damage:(await measure(null,h,n)).damage;
      await Promise.all(list.map(async entry=>{
        const delta=(await measure(entry.change,h,n)).damage-base;
        entry.delta[key]=delta;
        entry.gains[key]=delta/base;
      }));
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
  return {time:snapshot.time,screened:options.length,controls,results:list,...(skipped?{skipped}:{})};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  os.setPriority(0,os.constants.priority.PRIORITY_BELOW_NORMAL);
  const snapshot=JSON.parse(fs.readFileSync(path.join(local,'combat.json'),'utf8'));
  const frames=process.argv[2]==='--frames';
  const [name,slot,to,flag]=process.argv.slice(3);
  if (frames && (process.argv.length>7 || (flag && !['--holdout','--extended'].includes(flag))))
    throw new Error('Use --frames NAME SLOT INSTANCE [--holdout|--extended]');
  const results=frames && flag==='--extended' ? await auditGearFrames(snapshot,name,slot,to) :
    frames ? await compareGearFrames(await loadEstimator({combat:true}),snapshot,name,slot,to,flag==='--holdout') :
    await compareGear(snapshot);
  console.log(JSON.stringify(results,null,2));
}

// Follow the equipped ability's actual range. A support's own damage
// may be negligible even when its cast timing controls the whole team.
export function gearFocus(snapshot,reach) {
  const {units}=snapshot.world;
  const values=Object.values(units);
  const lead=values.sort((a,b)=>snapshot.reference.dps[b.id]-snapshot.reference.dps[a.id])[0];
  // A support can itself be buffed. Freeze the first layer before
  // expanding so the pool cannot grow transitively with roster order.
  const direct=values.filter(u=>u!==lead && reach(u,u.position,lead.position));
  const keys=new Set([lead.id,...direct.map(u=>u.id)]);
  for (const u of values) {
    if (!keys.has(u.id) && direct.some(target=>reach(u,u.position,target.position))) keys.add(u.id);
  }
  const pool=Object.fromEntries(Object.entries(snapshot.pool).filter(([id])=>keys.has(id)));
  return {...snapshot,pool};
}
