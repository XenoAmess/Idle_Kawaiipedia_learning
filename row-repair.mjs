import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {local} from './game.mjs';
import {rowElement,elementRows} from './elements.mjs';
import {withReplayWorkers} from './replay-worker.mjs';
import {sameForecast} from './replay.mjs';

const row=u=>Math.floor(u.position/5);
const can=(u,element)=>[u.element,...u.elementOptions].find(c=>c===element || c==='light');

// Close gaps in one mixed line by trading with intact rows that can absorb
// the displaced units. Retain the original color of every working row.
export function repairs(units,frozen=new Set()) {
  const positions=new Map(units.map(u=>[u.id,u.position]));
  const original=elementRows(units,positions);
  const plans=[];
  for (const i of new Set(units.map(row))) {
    const group=units.filter(u=>row(u)===i);
    if (group.length!==5 || original.has(i)) continue;
    for (const color of ['fire','water','wind','dark']) {
      if (group.some(u=>frozen.has(u.id) && ![color,'light'].includes(u.element))) continue;
      const gaps=group.filter(u=>!can(u,color));
      if (!gaps.length || gaps.length>2) continue;
      const options=gaps.map(u=>units.filter(v=>row(v)!==i && !frozen.has(v.id) &&
        can(v,color) && (!original.has(row(v)) || can(u,original.get(row(v))))));
      const finish=donors=>{
        if (donors.length<gaps.length) {
          for (const d of options[donors.length]) if (!donors.includes(d)) finish([...donors,d]);
          return;
        }
        const swaps=[],elements={},moved={};
        const set=(u,c)=>{if (c && u.element!==c) elements[u.id]=c;};
        for (const u of group) set(u,can(u,color));
        for (const [j,d] of donors.entries()) {
          const g=gaps[j];
          swaps.push([g.id,d.id]);
          moved[g.id]=d.position;
          moved[d.id]=g.position;
          set(d,can(d,color));
          if (original.has(row(d))) set(g,can(g,original.get(row(d))));
        }
        const arranged=units.map(u=>({...u,position:moved[u.id]??u.position,element:elements[u.id]??u.element}));
        if (rowElement(arranged.filter(u=>row(u)===i))!==color) return;
        const updated=elementRows(arranged,new Map(arranged.map(u=>[u.id,u.position])));
        if ([...original].some(([r,c])=>updated.get(r)!==c)) return;
        plans.push({row:i,color,swaps,positions:moved,elements,rows:updated.size});
      };
      finish([]);
    }
  }
  return plans;
}

export async function screenRepairs(snapshot,plans,send) {
  const measure=(plan,seconds,samples)=>send({swaps:plan.swaps,elements:plan.elements,seconds,samples});
  const baseline=await measure({},30,40);
  if (!sameForecast(snapshot.reference,baseline)) throw new Error('Replay mismatch');
  let candidates=plans.map(p=>({...p,gains:{}}));
  for (const [seconds,samples,limit] of [[30,8,32],[30,40,8],[10,40,4],[30,160,4],[10,160,4],[60,160,4]]) {
    if (!candidates.length) break;
    const key=seconds+'s@'+samples;
    const base=seconds===30 && samples===40 ? baseline : await measure({},seconds,samples);
    await Promise.all(candidates.map(async p=>{
      p.gains[key]=(await measure(p,seconds,samples)).damage/base.damage-1;
    }));
    candidates=candidates.filter(p=>p.gains[key]>0).sort((a,b)=>b.gains[key]-a.gains[key]).slice(0,limit);
  }
  return candidates.sort((a,b)=>b.gains['30s@160']-a.gains['30s@160']);
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  os.setPriority(0,os.constants.priority.PRIORITY_BELOW_NORMAL);
  const snapshot=JSON.parse(fs.readFileSync(process.argv[2] || path.join(local,'combat.json')));
  const units=Object.values(snapshot.world.units);
  const leaders=units.toSorted((a,b)=>snapshot.reference.dps[b.id]-snapshot.reference.dps[a.id]).slice(0,2);
  const frozen=new Set(units.filter(u=>['Irise','Shion'].includes(u.name) ||
    leaders.some(l=>Math.abs(row(l)-row(u))<=1)).map(u=>u.id));
  for (const file of fs.readdirSync(local).filter(f=>/^formation-group(-\d+)?\.json$/.test(f))) {
    const record=JSON.parse(fs.readFileSync(path.join(local,file)));
    for (const u of record.pairs.slice(0,record.applied).flat()) frozen.add(u.id);
  }
  const plans=repairs(units,frozen);
  console.error('Screening',plans.length,'repairs');
  const finalists=await withReplayWorkers(snapshot,send=>screenRepairs(snapshot,plans,send));
  console.log(JSON.stringify(finalists,null,2));
}
