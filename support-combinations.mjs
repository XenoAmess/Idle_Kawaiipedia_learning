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
  let strong=0;
  // Once the high-gain singles compete for the same position, check
  // smaller independent moves alongside one strong lead. Never displace
  // the original multi-pair shortlist, or enlarge the four-pair cap.
  for (const {p,damage} of ranked.sort((a,b)=>b.damage-a.damage)) {
    const pair=p.swaps[0];
    if (!(damage>=base*1.01) || pair.some(id=>used.has(id))) continue;
    if (damage>=base*1.05) strong++;
    else if (!strong || strong>=2) break;
    top.push(p);
    for (const id of pair) used.add(id);
    if (top.length===4) break;
  }
  if (top.length<2) return;
  const units=Object.values(data.world.units);
  const options=combinedSupports(units,top);
  let best=(await rank(options)).sort((a,b)=>b.damage-a.damage)[0];
  if (!best) return;
  const extend=!(best.damage>ranked[0].damage*1.05);
  if (extend) {
    // Two supports with the same trait can redistribute a buff to a
    // new neighbour. Price that fourth pair on the actual three-pair
    // layout even if it narrowly lost its isolated eight-sample test.
    if (strong!==1 || top.length!==3) return;
    const extra=[];
    for (const {p,damage} of ranked) {
      if (!(damage>=base*.95 && damage<base*1.01)) continue;
      const [a,b]=p.swaps[0];
      const type=data.world.units[a]?.trait?.type;
      if (!type || type!==data.world.units[b]?.trait?.type || used.has(a) || used.has(b)) continue;
      const full=combinedSupports(units,[...top,p]).find(q=>q.swaps.length===4);
      if (full) extra.push(full);
      if (extra.length===8) break;
    }
    const fourth=(await rank(extra)).sort((a,b)=>b.damage-a.damage)[0];
    if (!fourth || !(fourth.damage>best.damage && fourth.damage>ranked[0].damage*1.03)) return;
    const longer=p=>send({seconds:30,samples:40,swaps:p.swaps,elements:p.elements});
    const [joint,alone]=await Promise.all([longer(fourth.p),longer(ranked[0].p)]);
    if (!(alone.damage>0 && Number.isFinite(joint.damage) && joint.damage>alone.damage*1.05)) return;
    best=fourth;
  }
  const [candidate]=await screenRepairs(data,[best.p],send);
  if (!candidate) return;
  const wins=(h,min,margin)=>{
    const key=h+'s@160',gain=candidate.gains[key];
    const alternative=Math.max(0,...singles.map(p=>p.gains[key]));
    return Number.isFinite(gain) && gain>=min && 1+gain>=(1+alternative)*(1+margin);
  };
  // Ordinary battles last 10 seconds and seals last 30. A strong
  // improvement at both horizons may justify a smaller gain at 60.
  // Still require an edge over the best single on every panel.
  if (extend) {
    // Both playable horizons must beat every surviving single. Keep
    // the longer stress test positive and ahead as well. This only
    // nominates a layout for two fresh independent frame audits.
    if (!(candidate.gains['10s@40']>=.15 && wins(10,.20,.10) &&
        wins(30,.12,.08) && wins(60,.03,.01))) return;
    return {...candidate,joint:true,conditional:true};
  }
  if (![10,30,60].every(h=>wins(h,.10,.05))) {
    if (strong!==1 || candidate.swaps.length<3 ||
        !wins(10,.15,.08) || !wins(30,.12,.08) || !wins(60,.05,.02)) return;
    return {...candidate,joint:true,shortLead:true};
  }
  return {...candidate,joint:true};
}
