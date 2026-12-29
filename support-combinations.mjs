import fs from 'node:fs';
import path from 'node:path';
import {local} from './game.mjs';
import {combinedSupports,equippedReach,supportPlans} from './support.mjs';
import {screenRepairs} from './row-repair.mjs';
import {elementRows} from './elements.mjs';
import {confirmedPairs,trialFile} from './row-trial.mjs';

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

// Reconsider individual pairs from the last automatic group only after
// its ordinary cooldown. Require the entire post-swap layout, even for
// units outside the group. An old receipt can only nominate a proposal.
export function supportRechecks(data,record,partners,settled,guarded) {
  if (record?.automatic!==true || record.apply?.action!=='apply' || record.apply.verified!==true || record.pending || record.undo ||
      record.guard?.epoch!==data.epoch || record.to!==data.rows.length ||
      !(Date.parse(data.time)-Date.parse(record.apply.time)>=1800000) ||
      !confirmedPairs(record,record.confirmation)) return [];
  const units=Object.values(data.world.units);
  const before=new Map(record.before.map(u=>[u.id,u])),after=new Map(record.after.map(u=>[u.id,u]));
  if (units.length!==Object.keys(record.guard.positions).length ||
      record.after.some(u=>data.world.units[u.id]?.position!==u.position ||
        data.world.units[u.id]?.element!==u.element) ||
      units.some(u=>record.guard.positions[u.id] !== (before.get(u.id)??u).position) ||
      units.map(u=>before.get(u.id)??u).map(u=>u.position+':'+u.element).join('|')!==record.guard.formation) return [];
  const pos=new Map(units.map(u=>[u.id,u.position])),rows=elementRows(units,pos);
  if (rows.size!==data.rows.length) return [];
  const plans=[];
  for (const a of record.before) {
    const b=record.before.find(u=>u.position===after.get(a.id).position);
    if (a.position>=b.position) continue;
    const pair=[a.id,b.id];
    if (pair.some(id=>guarded.includes(id) || partners.has(id) && !settled.has(id) ||
        ['Irise','Shion'].includes(data.world.units[id].name) ||
        before.get(id).element!==after.get(id).element)) continue;
    const positions={[a.id]:a.position,[b.id]:b.position};
    const next=elementRows(units,new Map([...pos,...Object.entries(positions)]));
    if (next.size!==rows.size || [...rows].some(([i,color])=>next.get(i)!==color)) continue;
    plans.push({swaps:[pair],positions,elements:{},rows:rows.size,recheck:true});
  }
  return plans;
}

export function recentSupports(data,partners,settled,guarded,directory=local) {
  if (!fs.existsSync(path.join(directory,'row-trial.json'))) return [];
  let file;
  try { file=trialFile(directory,true); }
  catch (error) {
    if (error.message==='Check prior trial') return [];
    throw error;
  }
  return supportRechecks(data,JSON.parse(fs.readFileSync(file,'utf8')),partners,settled,guarded);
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
    if (strong!==1 || top.length<3) return;
    // Four good isolated scores can hide a bad interaction. Keep the
    // strongest single and try dropping each of its three neighbours.
    const replace=top.length===4;
    const anchors=replace?[1,2,3].map(i=>top.filter((_,j)=>j!==i)):[top];
    const extra=[];
    for (const {p,damage} of ranked) {
      if (!(damage>=base*.95 && damage<base*1.01)) continue;
      const [a,b]=p.swaps[0];
      const type=data.world.units[a]?.trait?.type;
      if (!type || type!==data.world.units[b]?.trait?.type || used.has(a) || used.has(b)) continue;
      for (const anchor of anchors) {
        const full=combinedSupports(units,[...anchor,p]).find(q=>q.swaps.length===4);
        if (full) extra.push(full);
        if (extra.length===8) break;
      }
      if (extra.length===8) break;
    }
    const shortlist=(await rank(extra)).sort((a,b)=>b.damage-a.damage)
      .filter(r=>replace ? r.damage>=best.damage*.99 && r.damage>ranked[0].damage*1.02 :
        r.damage>best.damage && r.damage>ranked[0].damage*1.03).slice(0,replace?3:1);
    if (!shortlist.length) return;
    // The eight-sample order can reverse on forty. A replacement also
    // has to beat both the best subset and the original four together.
    const longer=async p=>({p,damage:(await send({seconds:30,samples:40,swaps:p.swaps,elements:p.elements})).damage});
    const original=replace && options.find(p=>p.swaps.length===4);
    if (replace && !original) return;
    const controls=replace?[ranked[0].p,best.p,...(original===best.p?[]:[original])]:[ranked[0].p];
    const prices=await Promise.all([...controls,...shortlist.map(r=>r.p)].map(longer));
    if (prices.some(r=>!Number.isFinite(r.damage) || r.damage<=0)) return;
    const winner=prices.slice(controls.length).sort((a,b)=>b.damage-a.damage)[0];
    if (!(winner.damage>prices[0].damage*1.05) ||
        prices.slice(1,controls.length).some(r=>r.damage>=winner.damage)) return;
    best=winner;
  }
  // screenRepairs copies the plan shallowly. Reuse only this call's
  // exact winner, never its control or an independent audit.
  const [candidate]=await screenRepairs(data,[best.p],opts=>
    opts.swaps===best.p.swaps && opts.elements===best.p.elements && opts.seconds===30 &&
    opts.samples===(extend?40:8) ? {damage:best.damage} : send(opts));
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
    // If a fourth pair was replaced, its forty-sample price already
    // beat both controls. A larger opening lead can trade half a point
    // of relative stress margin, never the 3% absolute minimum.
    const stress=top.length===4 && wins(10,.20,.15) ? .005 : .01;
    if (!(candidate.gains['10s@40']>=.15 && wins(10,.20,.10) &&
        wins(30,.12,.08) && wins(60,.03,stress))) return;
    return {...candidate,joint:true,conditional:true};
  }
  if (![10,30,60].every(h=>wins(h,.10,.05))) {
    if (strong!==1 || candidate.swaps.length<3 ||
        !wins(10,.15,.08) || !wins(30,.12,.08) || !wins(60,.05,.02)) return;
    return {...candidate,joint:true,shortLead:true};
  }
  return {...candidate,joint:true};
}
