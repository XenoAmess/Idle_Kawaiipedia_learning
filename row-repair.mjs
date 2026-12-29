import fs from 'node:fs';
import {createHash} from 'node:crypto';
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
export function repairs(units,frozen=new Set(),target,donorRow,limit) {
  const positions=new Map(units.map(u=>[u.id,u.position]));
  const original=elementRows(units,positions);
  const plans=[];
  const lines=Map.groupBy(units,row);
  for (const [i,group] of lines) {
    if (target!=null && i!==target) continue;
    if (group.length!==5 || original.has(i)) continue;
    for (const color of ['fire','water','wind','dark']) {
      if (group.some(u=>frozen.has(u.id) && ![color,'light'].includes(u.element))) continue;
      const gaps=group.filter(u=>!can(u,color));
      const maxGaps=limit ?? (donorRow!=null ? 4 : target==null ? 2 : 3);
      if (!gaps.length || gaps.length>maxGaps) continue;
      const options=gaps.map(u=>units.filter(v=>row(v)!==i && (donorRow==null || row(v)===donorRow) && !frozen.has(v.id) &&
        can(v,color) && (!original.has(row(v)) || can(u,original.get(row(v))))));
      const finish=donors=>{
        if (donors.length<gaps.length) {
          for (const d of options[donors.length]) if (!donors.includes(d)) finish([...donors,d]);
          return;
        }
        const swaps=[],elements={},moved={},replacements=new Map();
        const set=(u,c)=>{if (c && u.element!==c) elements[u.id]=c;};
        for (const u of group) set(u,can(u,color));
        for (const [j,d] of donors.entries()) {
          const g=gaps[j];
          swaps.push([g.id,d.id]);
          replacements.set(g,d);
          replacements.set(d,g);
          moved[g.id]=d.position;
          moved[d.id]=g.position;
          set(d,can(d,color));
          if (original.has(row(d))) set(g,can(g,original.get(row(d))));
        }
        // Only the target and the rows lending a member can change.
        // Apply all exchanges together before checking a shared donor row.
        const after=r=>rowElement(lines.get(r).map(old=>{
          const u=replacements.get(old) || old;
          return elements[u.id] ? {element:elements[u.id]} : u;
        }));
        if (after(i)!==color) return;
        let rows=original.size+1;
        for (const r of new Set(donors.map(row))) {
          const updated=after(r);
          if (original.has(r) && original.get(r)!==updated) return;
          if (updated && !original.has(r)) rows++;
        }
        plans.push({row:i,color,swaps,positions:moved,elements,rows});
      };
      finish([]);
    }
  }
  return plans;
}

// First finish one of two full mixed rows using only the other. Then
// lend one unit from an intact row to close the remaining gap. Express
// both steps as a single layout, with no repeated swaps or live writes.
export function pairedRepairs(units,frozen,left,right) {
  const rows=elementRows(units,new Map(units.map(u=>[u.id,u.position])));
  if (left===right || [left,right].some(i=>rows.has(i) || units.filter(u=>row(u)===i).length!==5)) return [];
  const seen=new Set(),plans=[];
  for (const [a,b] of [[left,right],[right,left]]) {
    for (const first of repairs(units,frozen,a,b,2)) {
      if (first.rows!==rows.size+1) continue;
      const partial=units.map(u=>({...u,position:first.positions[u.id]??u.position,
        element:first.elements[u.id]??u.element}));
      for (const last of repairs(partial,frozen,b,undefined,1)) {
        if (last.swaps[0].some(id=>Object.hasOwn(first.positions,id))) continue;
        const donor=partial.find(u=>u.id===last.swaps[0][1]);
        if (!rows.has(row(donor)) || last.rows!==rows.size+2) continue;
        const positions={...first.positions,...last.positions};
        const elements={...first.elements,...last.elements};
        const key=JSON.stringify([Object.entries(positions).sort(),Object.entries(elements).sort()]);
        if (seen.has(key)) continue;
        seen.add(key);
        plans.push({row:a,color:first.color,secondRow:b,secondColor:last.color,rows:last.rows,
          swaps:[...first.swaps,...last.swaps],positions,elements});
      }
    }
  }
  return plans;
}

// The target row may trade its own former partners. Protect trial
// partners elsewhere before borrowing from intact rows.
export function priorPartners(snapshot,target) {
  const frozen=new Set();
  for (const file of fs.readdirSync(local).filter(f=>/^formation-group(-\d+)?\.json$/.test(f))) {
    const record=JSON.parse(fs.readFileSync(path.join(local,file)));
    if (!Number.isInteger(record.applied) || record.applied<0 || record.applied>record.pairs.length ||
        record.pending) throw new Error('Check prior formation trial');
    for (const u of record.pairs.slice(0,record.applied).flat()) {
      const member=snapshot.world.units[u.id];
      if (!member) throw new Error('Capture a current roster including prior trials');
      if (row(member)!==target) frozen.add(u.id);
    }
  }
  return frozen;
}

// When all leaders rely on one exchange, one timing regression can
// invalidate the entire shortlist. Keep the strongest independent fallback
// for each shared swap, plus one other color, without displacing a leader.
export function shortlist(ranked,limit) {
  if (ranked.length<=limit) return ranked;
  const keep=ranked.slice(0,limit);
  const first=ranked[0];
  if (first.swaps.length<2) return keep;
  const leaders=ranked.slice(0,4);
  const has=(p,[a,b])=>p.swaps.some(([x,y])=>(a===x && b===y) || (a===y && b===x));
  const shared=first.swaps.filter(pair=>leaders.every(p=>has(p,pair)));
  if (!shared.length) return keep;
  const reserve=p=>{if (p && !keep.includes(p)) keep.push(p);};
  for (const pair of shared) reserve(ranked.find(p=>!has(p,pair)));
  reserve(ranked.find(p=>p.color && p.color!==first.color && shared.every(pair=>!has(p,pair))));
  return keep;
}

// Restart only the coarse pass on its original snapshot. Keep the exact
// candidate order (including ties) and recheck both ends of a saved prefix.
// All longer panels below still start at sample zero.
async function coarseSweep(snapshot,candidates,base,measure,{checkpoint,save}) {
  const signature=createHash('sha256').update(JSON.stringify([snapshot,candidates,base])).digest('hex');
  const price=async p=>(await measure(p,30,2)).damage;
  const digest=values=>createHash('sha256').update(JSON.stringify(values)).digest('hex');
  const cached=checkpoint?.damages;
  const total=candidates.length;
  let damages=[];
  if (checkpoint?.signature===signature && checkpoint.total===total &&
      Array.isArray(cached) && cached.length>=1024 && cached.length<=total &&
      cached.every(n=>Number.isFinite(n) && n>0) && digest(cached)===checkpoint.digest &&
      await price(candidates[0])===cached[0] &&
      await price(candidates[cached.length-1])===cached.at(-1)) damages=cached.slice();
  const reused=damages.length;
  while (damages.length<total) {
    const block=candidates.slice(damages.length,damages.length+1024);
    damages.push(...await Promise.all(block.map(price)));
    save({signature,total,reused,damages:damages.slice(),digest:digest(damages)});
  }
  for (const [i,p] of candidates.entries()) p.gains['30s@2']=damages[i]/base.damage-1;
  return reused;
}

export async function screenRepairs(snapshot,plans,send,sweep,checkOpening=false) {
  const measure=(plan,seconds,samples)=>send({swaps:plan.swaps,elements:plan.elements,seconds,samples});
  const baseline=await measure({},30,40);
  if (!sameForecast(snapshot.reference,baseline)) throw new Error('Replay mismatch');
  let candidates=plans.map(p=>({...p,gains:{}}));
  // Short simulations can rank a stable layout just below several noisy
  // ones. For a small review carry all eight finalists into the long runs.
  const keep=plans.length<=32 ? 8 : 4;
  // Use the opening panel that will actually be checked at settlement.
  // A stationary color change outside the pair still uses the ordinary panel.
  const pair=p=>Array.isArray(snapshot.rows) && p.rows===snapshot.rows.length &&
    p.swaps?.length===1 && p.swaps[0].length===2 &&
    [...Object.keys(p.positions??{}),...Object.keys(p.elements??{})].every(id=>p.swaps[0].includes(id));
  const early=checkOpening ? [[10,40,32],[30,40,keep]] : [[30,40,8],[10,40,keep]];
  const stages=[[30,8,32],...early,[30,160,keep],[10,160,keep],[60,160,keep]];
  if (plans.length>500) stages.unshift([30,2,256]);
  for (const [seconds,samples,limit] of stages) {
    if (!candidates.length) break;
    const opening=seconds===10 && samples===40;
    const count=p=>opening && pair(p) ? 80 : samples;
    const key=p=>seconds+'s@'+count(p);
    const bases=new Map(await Promise.all([...new Set(candidates.map(count))].map(async n=>
      [n,seconds===30 && n===40 ? baseline : await measure({},seconds,n)])));
    if (samples===2 && sweep && candidates.length>=1024)
      sweep.reused=await coarseSweep(snapshot,candidates,bases.get(samples),measure,sweep);
    else await Promise.all(candidates.map(async p=>{
      const n=count(p);
      p.gains[key(p)]=(await measure(p,seconds,n)).damage/bases.get(n).damage-1;
    }));
    const gain=p=>p.gains[key(p)];
    const ranked=candidates.filter(p=>opening && (checkOpening || pair(p)) ? gain(p)>=.001 : gain(p)>0)
      .sort((a,b)=>gain(b)-gain(a));
    candidates=shortlist(ranked,limit);
  }
  return candidates.sort((a,b)=>b.gains['30s@160']-a.gains['30s@160']);
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  os.setPriority(0,os.constants.priority.PRIORITY_BELOW_NORMAL);
  const snapshot=JSON.parse(fs.readFileSync(process.argv[2] || path.join(local,'combat.json')));
  const units=Object.values(snapshot.world.units);
  const target=process.argv[3]===undefined ? undefined : Number(process.argv[3])-1;
  if (target!=null && (!Number.isSafeInteger(target) || target<0 || !units.some(u=>row(u)===target)))
    throw new Error('Expected a one-based formation row');
  const leaders=units.toSorted((a,b)=>snapshot.reference.dps[b.id]-snapshot.reference.dps[a.id]).slice(0,2);
  const frozen=new Set(units.filter(u=>['Irise','Shion'].includes(u.name) ||
    leaders.some(l=>Math.abs(row(l)-row(u))<=1)).map(u=>u.id));
  for (const id of priorPartners(snapshot,target)) frozen.add(id);
  const plans=repairs(units,frozen,target);
  console.error('Screening',plans.length,'repairs');
  const finalists=await withReplayWorkers(snapshot,send=>screenRepairs(snapshot,plans,send));
  console.log(JSON.stringify(finalists,null,2));
}
