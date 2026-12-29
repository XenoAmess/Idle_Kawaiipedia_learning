import fs from 'node:fs';
import path from 'node:path';
import {local} from './game.mjs';
import {combinedSupports,equippedReach,supportPlans} from './support.mjs';
import {screenRepairs} from './row-repair.mjs';

// A prior group is not a vacancy. Allow its member into joint trials only
// if the last recorded swap (including later row corrections) still fits.
export function settledSupports(units,directory=local) {
  const places=new Map(),members=new Set();
  const record=(id,pos,at)=>{
    if (Number.isSafeInteger(pos) && Number.isFinite(at) && at>(places.get(id)?.at??0))
      places.set(id,{pos,at});
  };
  for (const name of fs.readdirSync(directory)) {
    if (!/^(formation-group|row-trial)(-\d+)?\.json$/.test(name)) continue;
    const r=JSON.parse(fs.readFileSync(path.join(directory,name),'utf8'));
    if (r.pending) return new Set();
    if (name.startsWith('formation')) {
      if (!Array.isArray(r.pairs) || r.applied!==r.pairs.length) return new Set();
      for (const [a,b] of r.pairs) {
        for (const [u,v] of [[a,b],[b,a]]) {
          members.add(u.id);
          if (units[u.id]?.name===u.name) record(u.id,v.pos,Date.parse(r.time));
        }
      }
    } else {
      if (!r.apply?.verified || r.undo) continue;
      for (const u of r.after) record(u.id,u.position,Date.parse(r.apply.time));
    }
  }
  return new Set([...members].filter(id=>places.has(id) && units[id]?.position===places.get(id).pos));
}

// Keep the historical group out of the ordinary single-swap shortlist.
// Two distinct donors may strengthen one another or cancel a bonus.
export function jointPool(data,engine,partners,settled,protectedIds) {
  const units=Object.values(data.world.units),{dps,damage}=data.reference;
  if (units.length<250 || !(damage>0 && Math.max(...Object.values(dps))*30>=.9*damage)) return [];
  const fixed=[...protectedIds,...[...partners].filter(id=>!settled.has(id)),
    ...units.filter(u=>['Irise','Shion'].includes(u.name)).map(u=>u.id)];
  return supportPlans(units,dps,fixed,equippedReach(data,engine)).filter(p=>
    p.rows===data.rows.length && p.swaps[0].some(id=>partners.has(id)));
}

export async function jointSupport(data,current,historical,send,protectedIds=[]) {
  const rows=data.rows.length;
  const admissible=p=>p.rows===rows && p.swaps?.length===1 && p.swaps[0].length===2 &&
    Object.keys(p.elements).every(id=>p.swaps[0].includes(id)) &&
    p.swaps[0].every(id=>!protectedIds.includes(id));
  const singles=current.filter(admissible);
  const pool=historical.filter(admissible);
  if (singles.length+pool.length<2) return;
  // Rank every proposed swap against a common eight-sample baseline.
  // Use only disjoint pairs, then test the complete resulting layout.
  const price=async p=>(await send({seconds:30,samples:8,swaps:p?.swaps,elements:p?.elements})).damage;
  const base=await price();
  if (!(base>0 && Number.isFinite(base))) return;
  const rank=async plans=>Promise.all(plans.map(async p=>({p,damage:await price(p)})));
  const ranked=await rank([...singles,...pool]);
  const top=[],used=new Set();
  for (const {p,damage} of ranked.sort((a,b)=>b.damage-a.damage)) {
    const pair=p.swaps[0];
    if (!(damage>=base*1.05) || pair.some(id=>used.has(id))) continue;
    top.push(p);
    for (const id of pair) used.add(id);
    if (top.length===4) break;
  }
  if (top.length<2) return;
  const options=combinedSupports(Object.values(data.world.units),top);
  const best=(await rank(options)).sort((a,b)=>b.damage-a.damage)[0];
  if (!best || !(best.damage>ranked[0].damage*1.05)) return;
  const [candidate]=await screenRepairs(data,[best.p],send);
  if (!candidate || ![10,30,60].every(h=>{
    const key=h+'s@160',gain=candidate.gains[key];
    const alternative=Math.max(0,...singles.map(p=>p.gains[key]));
    return Number.isFinite(gain) && gain>=.10 && 1+gain>=(1+alternative)*1.05;
  })) return;
  return {...candidate,joint:true};
}
