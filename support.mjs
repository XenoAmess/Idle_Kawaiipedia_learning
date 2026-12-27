import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { local } from './game.mjs';
import { elementRows } from './elements.mjs';
import { loadEstimator, replay, sameForecast } from './replay.mjs';

export function reaches(target,source,destination) {
  const y=Math.floor(destination/5)-Math.floor(source/5), x=destination%5-source%5;
  if (!x && !y) return false;
  const directions=(target || '').split(' ');
  if (!y && directions.includes('row')) return true;
  if (Math.abs(x)>1 || Math.abs(y)>1) return false;
  const direction=[['up','','down'][y+1],['left','','right'][x+1]].filter(Boolean).join('_');
  return directions.includes(direction);
}

// Screen both directions. Exploratory mode may trade a secondary row bonus for stronger support.
export function supportPairs(units,dps,{explore=false,protectedIds=[]}={}) {
  const leads=[...units].sort((a,b)=>dps[b.id]-dps[a.id]).slice(0,2);
  const pos=new Map(units.map(u=>[u.id,u.position]));
  const rows=elementRows(units,pos);
  const fixed=new Set([...protectedIds,...leads.map(u=>u.id)]);
  const protectedRows=[...rows].filter(([i])=>!explore || leads.some(u=>Math.floor(u.position/5)===i));
  const supports=units.filter(u=>leads.some(lead=>reaches(u.trait?.target,u.position,lead.position)));
  const helps=(donor,other)=>{
    const targets=explore && donor.trait?.type==='trait_potency_add' ? [...leads,...supports] : leads;
    return targets.some(u=>u!==donor && u!==other && reaches(donor.trait?.target,other.position,u.position)
      && !reaches(donor.trait?.target,donor.position,u.position));
  };
  const options=[];
  for (const [i,a] of units.entries()) {
    if (fixed.has(a.id)) continue;
    for (const b of units.slice(i+1)) {
      if (fixed.has(b.id) || (!helps(a,b) && !helps(b,a))) continue;
      const proposal=new Map(pos);
      proposal.set(a.id,b.position);
      proposal.set(b.id,a.position);
      const changed=elementRows(units,proposal);
      if (protectedRows.every(([i,element])=>changed.get(i)===element)) options.push([a.id,b.id]);
    }
  }
  return options;
}

export async function compareSupports(estimate,snapshot,options={}) {
  const {reference,world}=snapshot;
  const measure=(pair,samples,seconds=30)=>replay(estimate,snapshot,{samples,seconds,swaps:pair?[pair]:[]});
  if (!reference || !sameForecast(reference,await measure(null,40)))
    throw new Error('A matching native reference is required. Use replay.mjs --verify first.');
  const plans=supportPairs(Object.values(world.units),reference.dps,options);
  let results=plans.map(pair=>({pair,names:pair.map(id=>world.units[id].name),gains:{}}));
  for (const [samples,seconds,keep] of [[6,30,options.explore?30:10],[40,30,3],[80,30,3],[80,10,3],[80,60,3]]) {
    const control=await measure(null,samples,seconds);
    for (const candidate of results) {
      const test=await measure(candidate.pair,samples,seconds);
      candidate.gains[seconds+'s@'+samples]=+((test.damage/control.damage-1)*100).toFixed(4);
    }
    const worst=p=>Math.min(...Object.values(p.gains));
    results=results.sort((a,b)=>worst(b)-worst(a)).slice(0,keep);
  }
  return {time:snapshot.time,screened:plans.length,results};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  os.setPriority(0,os.constants.priority.PRIORITY_BELOW_NORMAL);
  const snapshot=JSON.parse(fs.readFileSync(path.join(local,'combat.json'),'utf8'));
  const explore=process.argv.includes('--explore');
  const protectedIds=fs.readdirSync(local).filter(f=>/^formation-(?:trial|group(?:-\d+)?)\.json$/.test(f))
    .flatMap(f=>{
      const data=JSON.parse(fs.readFileSync(path.join(local,f),'utf8'));
      return (data.pair || data.pairs.flat()).map(u=>u.id);
    });
  console.log(JSON.stringify(await compareSupports(await loadEstimator(),snapshot,{explore,protectedIds}),null,2));
}
