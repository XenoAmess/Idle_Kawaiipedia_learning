import fs from 'node:fs';
import os from 'node:os';
import {pathToFileURL} from 'node:url';
import {elementRows} from './elements.mjs';
import {screenRepairs} from './row-repair.mjs';
import {withReplayWorkers} from './replay-worker.mjs';

// A full active row may be one incompatible member away from a different
// bonus. Exchange that member once and switch the stationary teammates
// together. Neither leader moves, and no other row may change its bonus.
export function conversions(snapshot,row,color) {
  const units=Object.values(snapshot.world.units);
  const positions=new Map(units.map(u=>[u.id,u.position]));
  const rows=elementRows(units,positions);
  const front=new Set(units.toSorted((a,b)=>snapshot.reference.dps[b.id]-snapshot.reference.dps[a.id]).slice(0,2));
  if (!Number.isSafeInteger(row) || !rows.has(row) || ![...rows.values()].includes(color) ||
      rows.get(row)===color) return [];
  const group=units.filter(u=>Math.floor(u.position/5)===row);
  const options=u=>u.elementOptions.filter(e=>e===color || e==='light');
  const blocked=group.filter(u=>!options(u).length);
  if (blocked.length!==1 || front.has(blocked[0])) return [];
  const [out]=blocked;
  const switches=group.filter(u=>u!==out && !options(u).includes(u.element));
  if (!switches.length || switches.some(u=>!options(u).includes(color))) return [];
  const plans=[];
  for (const incoming of units) {
    if (front.has(incoming) || group.includes(incoming)) continue;
    for (const entry of options(incoming)) {
      const proposed=new Map(positions).set(incoming.id,out.position).set(out.id,incoming.position);
      const elements=Object.fromEntries(switches.map(u=>[u.id,color]));
      if (entry!==incoming.element) elements[incoming.id]=entry;
      const next=elementRows(units.map(u=>({...u,element:elements[u.id]??u.element})),proposed);
      if (next.size!==rows.size || [...rows].some(([r,c])=>next.get(r)!==(r===row?color:c))) continue;
      plans.push({names:[incoming.name,out.name],swaps:[[incoming.id,out.id]],elements,
        positions:{[incoming.id]:out.position,[out.id]:incoming.position},rows:rows.size});
    }
  }
  return plans;
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  os.setPriority(0,os.constants.priority.PRIORITY_BELOW_NORMAL);
  const [file,line,color]=process.argv.slice(2);
  const snapshot=JSON.parse(fs.readFileSync(file,'utf8'));
  const plans=conversions(snapshot,Number(line)-1,color);
  const results=await withReplayWorkers(snapshot,send=>screenRepairs(snapshot,plans,send),{count:2});
  console.log(JSON.stringify({time:snapshot.time,screened:plans.length,results},null,2));
}
