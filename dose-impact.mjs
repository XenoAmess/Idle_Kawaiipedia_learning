import {battleHz} from './battle-clock.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { local } from './game.mjs';
import { replay,loadEstimator,sameForecast } from './replay.mjs';
import { projectCombat,verifyWarmControl } from './carry.mjs';
import { pairedDamage } from './rounds.mjs';

const fields={
  attack_up:['attack',(u,n)=>(u.baseAttack+n*100)*(1+100*((u.constellation-1)/998))],
  speed_up:['speed',(u,n)=>u.baseSpeed+n],
  crit_rate_up:['critRate',(u,n)=>Math.min(100,u.baseCritRate+n/50)],
  crit_mult_up:['critMult',(u,n)=>u.baseCritMult+n/100]
};

// Remove only the requested contribution on a local copy. Keep the current
// level, other permanent bonuses, equipment and positions identical.
export function withoutDose(snapshot,name,item,amount) {
  if (!Object.hasOwn(fields,item) || !Number.isSafeInteger(amount) || amount<1)
    throw new Error('Expected an elixir type and a positive integer');
  const matches=Object.values(snapshot.world.units).filter(u=>u.name===name);
  if (matches.length!==1) throw new Error('Expected one matching unit');
  const [unit]=matches;
  const used=unit.permanentItemUses?.[item];
  const [field,value]=fields[item];
  if (!Number.isSafeInteger(used) || amount>used) throw new Error('Insufficient verified uses');
  const current=snapshot.stats[unit.id][field],next=value(unit,used-amount);
  if (!Number.isFinite(current) || current!==value(unit,used) || !(next>=0 && next<current))
    throw new Error('Unexpected base stat, recapture and check game rules');
  const before=structuredClone(snapshot);
  before.world.units[unit.id].permanentItemUses[item]=used-amount;
  before.stats[unit.id][field]=next;
  delete before.reference;
  return {before,id:unit.id,stat:[next,current]};
}

function contribution(snapshot,id,prior,after) {
  const differences=Object.values(snapshot.world.units).map(u=>({
    name:u.name,id:u.id,delta:(after[u.id]||0)-(prior[u.id]||0)
  }));
  const others=differences.filter(u=>u.id!==id).sort((a,b)=>Math.abs(b.delta)-Math.abs(a.delta));
  return {personal:differences.find(u=>u.id===id).delta,otherUnits:others.reduce((n,v)=>n+v.delta,0),
    largestChanges:others.filter(u=>u.delta!==0).slice(0,5)};
}

export async function doseImpact(engine,snapshot,name,item,amount,frames=false) {
  const {before,id,stat}=withoutDose(snapshot,name,item,amount);
  const estimate=engine.estimateDpsByUnit;
  if (!snapshot.reference || !sameForecast(snapshot.reference,await replay(estimate,snapshot)))
    throw new Error('Native dose control mismatch');
  const report={time:snapshot.time,name,item,amount,stat,horizons:[]};
  for (const seconds of [10,30,60]) {
    const params={seconds,samples:160};
    const a=await replay(estimate,before,params),b=await replay(estimate,snapshot,params);
    report.horizons.push({...params,damage:[a.damage,b.damage],gain:b.damage/a.damage-1,
      dps:contribution(snapshot,id,a.dps,b.dps)});
  }
  if (!frames) return report;
  for (const plan of [before,snapshot]) await verifyWarmControl(engine,plan);
  report.frames=[];
  for (const seedStart of [0,160]) {
    const [a,b]=[before,snapshot].map(plan=>projectCombat(engine,{snapshot:plan},
      {seconds:30,samples:48,hz:battleHz,seedStart,split:true,carry:false,byUnit:true}));
    report.frames.push({seedStart,firstTen:pairedDamage(a.firstTen,b.firstTen),
      full:pairedDamage(a.results,b.results),damage:contribution(snapshot,id,a.damageByUnit,b.damageByUnit)});
  }
  return report;
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  os.setPriority(0,os.constants.priority.PRIORITY_BELOW_NORMAL);
  const [name,item,amount,flag]=process.argv.slice(2);
  if ((flag && flag!=='--frames') || process.argv.length>6) throw new Error('Use NAME ITEM COUNT [--frames]');
  const snapshot=JSON.parse(fs.readFileSync(path.join(local,'combat.json')));
  const engine=await loadEstimator({combat:true});
  console.log(JSON.stringify(await doseImpact(engine,snapshot,name,item,Number(amount),flag==='--frames'),null,2));
}
