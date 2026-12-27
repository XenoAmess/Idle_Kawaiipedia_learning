import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { local } from './game.mjs';
import { elementRows, reaches } from './elements.mjs';
import { loadEstimator, replay, sameForecast } from './replay.mjs';
import { withReplayWorkers } from './replay-worker.mjs';
import { screenRepairs } from './row-repair.mjs';

export { reaches };

// Use the equipped ability for geometry only. Its cooldown, potency and
// conditional effects still have to pass the native combat simulation.
export function equippedReach(snapshot,engine) {
  const {equipment,units}=snapshot.world;
  const profiles=new Map();
  for (const u of Object.values(units)) {
    const modifiers=engine.getEquipmentModifiers(equipment,u.id);
    const profile=engine.getEquipmentAbilityProfile(u,modifiers);
    const tokens=engine.abilityReachTokens(profile);
    if (!Array.isArray(tokens) || tokens.some(k=>typeof k!=='string')) throw new Error('Invalid ability reach');
    profiles.set(u.id,{tokens,positions:new Map()});
  }
  return (u,from,to)=>{
    if (from===to) return false;
    const {tokens,positions}=profiles.get(u.id);
    if (!positions.has(from)) positions.set(from,new Set(engine.equipmentTargetPositions(from,tokens)));
    return positions.get(from).has(to);
  };
}

const basicReach=(unit,from,to)=>reaches(unit.trait?.target,from,to);

// Screen both directions before deciding whether elements can change.
function* placements(units,dps,{explore=false,protectedIds=[],reach=basicReach}={}) {
  const leads=[...units].sort((a,b)=>dps[b.id]-dps[a.id]).slice(0,2);
  const pos=new Map(units.map(u=>[u.id,u.position]));
  const rows=elementRows(units,pos);
  const fixed=new Set([...protectedIds,...leads.map(u=>u.id)]);
  const protectedRows=[...rows].filter(([i])=>!explore || leads.some(u=>Math.floor(u.position/5)===i));
  const supports=units.filter(u=>leads.some(lead=>reach(u,u.position,lead.position)));
  const helps=(donor,other)=>{
    const potency=donor.trait?.type==='trait_potency_add';
    const targets=explore && potency ? [...leads,...supports] : leads;
    return targets.some(u=>u!==donor && u!==other && reach(donor,other.position,u.position)
      && !(potency && u.trait?.type==='trait_potency_add')
      && !reach(donor,donor.position,u.position));
  };
  for (const [i,a] of units.entries()) {
    if (fixed.has(a.id)) continue;
    for (const b of units.slice(i+1)) {
      if (fixed.has(b.id) || (!helps(a,b) && !helps(b,a))) continue;
      const proposal=new Map(pos);
      proposal.set(a.id,b.position);
      proposal.set(b.id,a.position);
      yield {a,b,proposal,protectedRows,rows};
    }
  }
}

// Exploratory mode may trade a secondary row bonus for stronger support.
export function supportPairs(units,dps,options) {
  const result=[];
  for (const {a,b,proposal,protectedRows} of placements(units,dps,options)) {
    const changed=elementRows(units,proposal);
    if (protectedRows.every(([i,element])=>changed.get(i)===element)) result.push([a.id,b.id]);
  }
  return result;
}

// Consider the actual choices of both travelers, including a change on
// the way out of the lead row. Always keep every existing row bonus.
export function supportPlans(units,dps,protectedIds=[],reach=basicReach) {
  return elementPlans(units,placements(units,dps,{explore:true,protectedIds,reach}));
}

// Keep the additional candidates in their own screen so a large new
// search cannot push an existing candidate below the shortlist cutoff.
export function extraSupports(snapshot,engine,protectedIds=[],original) {
  const units=Object.values(snapshot.world.units),dps=snapshot.reference.dps;
  const known=original ?? supportPlans(units,dps,protectedIds);
  const key=p=>JSON.stringify([p.swaps,p.elements]);
  const seen=new Set(known.map(key));
  const reach=equippedReach(snapshot,engine);
  return supportPlans(units,dps,protectedIds,reach).filter(p=>!seen.has(key(p)));
}

function elementPlans(units,candidates) {
  const plans=[];
  for (const {a,b,proposal,rows,helps} of candidates) {
    for (const x of a.elementOptions) for (const y of b.elementOptions) {
      const elements={};
      if (a.element!==x) elements[a.id]=x;
      if (b.element!==y) elements[b.id]=y;
      const proposed=units.map(u=>elements[u.id]?{...u,element:elements[u.id]}:u);
      const changed=elementRows(proposed,proposal);
      if ([...rows].some(([i,c])=>changed.get(i)!==c)) continue;
      plans.push({names:[a.name,b.name],...(helps?{helps}:{}),swaps:[[a.id,b.id]],elements,rows:changed.size,
        positions:{[a.id]:b.position,[b.id]:a.position}});
    }
  }
  return plans;
}

// Give an existing support more opportunities to cast without moving
// either damage leader or anyone currently buffing the primary leader.
export function indirectSpeedPlans(units,dps,reach=basicReach) {
  const leaders=units.toSorted((a,b)=>dps[b.id]-dps[a.id]).slice(0,2);
  if (leaders.length<2) return [];
  const lead=leaders[0];
  const supports=units.filter(u=>reach(u,u.position,lead.position));
  const fixed=new Set([...leaders,...supports]);
  const pos=new Map(units.map(u=>[u.id,u.position]));
  const rows=elementRows(units,pos);
  const candidates=[],seen=new Set();
  for (const a of units) {
    if (fixed.has(a) || !['speed_mult','speed_share','all_share'].includes(a.trait?.type)) continue;
    for (const b of units) {
      if (a===b || fixed.has(b) || reach(a,b.position,lead.position)) continue;
      const helps=supports.filter(u=>reach(a,b.position,u.position) &&
        !reach(a,a.position,u.position)).map(u=>u.name);
      if (!helps.length) continue;
      const key=JSON.stringify([a.id,b.id].sort());
      if (seen.has(key)) continue;
      seen.add(key);
      const proposal=new Map(pos).set(a.id,b.position).set(b.id,a.position);
      candidates.push({a,b,proposal,rows,helps});
    }
  }
  return elementPlans(units,candidates).filter(p=>p.rows===rows.size);
}

// A few high-scoring supports can compete for the same target. Evaluate
// the actual joint layout, not a sum of individual gains. Keep the search
// small and reject collisions and rows losing their original element.
export function combinedSupports(units,finalists) {
  if (finalists.length>4) throw new Error('Expected at most four support finalists');
  const start=new Map(units.map(u=>[u.id,u.position]));
  const rows=elementRows(units,start);
  const result=[];
  const seen=new Set();
  for (let mask=1;mask<1<<finalists.length;mask++) {
    const group=finalists.filter((_,i)=>mask&(1<<i));
    if (group.length<2 || group.some(p=>p.swaps.length!==1)) continue;
    const swaps=group.map(p=>p.swaps[0]);
    const ids=swaps.flat();
    if (new Set(ids).size!==ids.length || ids.some(id=>!start.has(id))) continue;
    const positions={},elements={};
    for (const [i,[a,b]] of swaps.entries()) {
      positions[a]=start.get(b);
      positions[b]=start.get(a);
      for (const id of [a,b]) {
        const color=group[i].elements[id];
        if (color!==undefined) elements[id]=color;
      }
    }
    const changed=units.map(u=>({...u,element:elements[u.id]??u.element}));
    if (!changed.every(u=>u.elementOptions.includes(u.element))) continue;
    const after=elementRows(changed,new Map(units.map(u=>[u.id,positions[u.id]??u.position])));
    if (after.size!==rows.size || [...rows].some(([i,c])=>after.get(i)!==c)) continue;
    const key=JSON.stringify([Object.entries(positions).sort(),Object.entries(elements).sort()]);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({swaps,positions,elements,rows:rows.size,names:group.map(p=>p.names)});
  }
  return result;
}

// Reconsider past support assignments on a copy. Keep the ordinary
// protected search separate so historical candidates cannot crowd it out.
export async function revisitSupports(snapshot,protectedIds,workers=withReplayWorkers) {
  if (!snapshot.reference) throw new Error('Expected verified roster');
  const units=Object.values(snapshot.world.units);
  const locked=new Set(protectedIds);
  const plans=supportPlans(units,snapshot.reference.dps).filter(p=>
    p.rows===snapshot.rows.length && p.swaps[0].some(id=>locked.has(id)));
  return workers(snapshot,async send=>{
    const singles=await screenRepairs(snapshot,plans,send);
    const combinations=combinedSupports(units,singles.slice(0,4));
    const joint=combinations.length ? await screenRepairs(snapshot,combinations,send) : [];
    const results=[...singles,...joint].sort((a,b)=>b.gains['30s@160']-a.gains['30s@160']);
    return {time:snapshot.time,screened:plans.length,combined:combinations.length,results};
  },{count:2});
}

// Two swaps can each preserve a row while jointly removing its last non-light member.
export function jointOptions(units,dps,pairs,{explore=false}={}) {
  const leads=[...units].sort((a,b)=>dps[b.id]-dps[a.id]).slice(0,2);
  const start=new Map(units.map(u=>[u.id,u.position]));
  const required=[...elementRows(units,start)].filter(([row])=>
    !explore || leads.some(u=>Math.floor(u.position/5)===row));
  const out=[];
  function append(group,index,positions) {
    if (group.length===3) { out.push(group); return; }
    for (let i=index;i<pairs.length;i++) {
      const [a,b]=pairs[i];
      if (a===b || !start.has(a) || !start.has(b) ||
          positions.get(a)!==start.get(a) || positions.get(b)!==start.get(b)) continue;
      const next=new Map(positions);
      next.set(a,start.get(b));
      next.set(b,start.get(a));
      const rows=elementRows(units,next);
      if (required.every(([row,color])=>rows.get(row)===color)) append([...group,pairs[i]],i+1,next);
    }
  }
  append([],0,start);
  return out;
}

// Recompute directions on the proposed layout. A potency donor might only become useful
// when another support has already moved into range of a lead.
export function extensions(units,dps,names,options={}) {
  if (![2,4,6].includes(names.length) || new Set(names).size!==names.length)
    throw new Error('Expected one to three distinct pairs to extend');
  const fixed=new Set(options.protectedIds);
  const leads=[...units].sort((a,b)=>dps[b.id]-dps[a.id]).slice(0,2);
  const pos=new Map(units.map(u=>[u.id,u.position]));
  const rows=[...elementRows(units,pos)].filter(([row])=>
    !options.explore || leads.some(u=>Math.floor(u.position/5)===row));
  const ids=names.map(name=>{
    const found=units.filter(u=>u.name===name);
    if (found.length!==1 || fixed.has(found[0].id) || leads.includes(found[0]))
      throw new Error('Unknown, ambiguous or protected unit '+name);
    fixed.add(found[0].id);
    return found[0].id;
  });
  const swaps=[];
  for (let i=0;i<ids.length;i+=2) {
    const [a,b]=ids.slice(i,i+2);
    const saved=pos.get(a);
    pos.set(a,pos.get(b));
    pos.set(b,saved);
    const current=elementRows(units,pos);
    if (rows.some(([row,color])=>current.get(row)!==color))
      throw new Error('A planned exchange breaks a protected row');
    swaps.push([a,b]);
  }
  const proposed=units.map(u=>({...u,position:pos.get(u.id)}));
  return supportPairs(proposed,dps,{...options,protectedIds:[...fixed]}).map(pair=>[...swaps,pair]);
}

export async function compareJoint(snapshot,options,measure) {
  const {reference,world}=snapshot;
  if (!reference || !sameForecast(reference,await measure([],40,30)))
    throw new Error('A matching native reference is required. Use replay.mjs --verify first.');
  const units=Object.values(world.units);
  const cache=new Map();
  function damage(swaps,n,h=30) {
    const key=JSON.stringify([swaps,n,h]);
    // Save the in-flight promise. Groups often share their first two steps.
    if (!cache.has(key)) cache.set(key,Promise.resolve(measure(swaps,n,h)).then(r=>r.damage));
    return cache.get(key);
  }
  async function top(groups,n,limit) {
    const scores=await Promise.all(groups.map(async swaps=>({swaps,total:await damage(swaps,n)})));
    return scores.sort((a,b)=>b.total-a.total).slice(0,limit).map(x=>x.swaps);
  }
  let groups,screened,shortlist;
  if (options.extend) {
    groups=extensions(units,reference.dps,options.extend,options);
    screened=groups.length;
    shortlist=await top(await top(groups,8,30),40,12);
  } else {
    const plans=supportPairs(units,reference.dps,options);
    screened=plans.length;
    const pairs=(await top(await top(plans.map(p=>[p]),8,40),40,14)).flat();
    groups=jointOptions(units,reference.dps,pairs,options);
    shortlist=await top(groups,8,12);
  }
  const best=await top(shortlist,80,3);
  async function gain(pairs,n,h) {
    const [trial,base]=await Promise.all([damage(pairs,n,h),damage([],n,h)]);
    return trial/base-1;
  }
  async function horizons(pairs,n) {
    const [short,full,long]=await Promise.all([10,30,60].map(h=>gain(pairs,n,h)));
    return {short,full,long};
  }
  const results=await Promise.all(best.map(async swaps=>{
    const [gains,short,extended]=await Promise.all([
      Promise.all(swaps.map((_,i)=>horizons(swaps.slice(0,i+1),80))),
      gain(swaps,40,10),horizons(swaps,160)
    ]);
    const qualifies=gains.every(g=>Math.min(g.short,g.full,g.long)>0) &&
      short>=0.10 && gains.at(-1).short>=0.10 && gains.at(-1).full>=0.15 &&
      extended.short>=0.10 && extended.full>=0.15 && extended.long>0;
    return {names:swaps.map(pair=>pair.map(id=>world.units[id].name)),gains,short,extended,qualifies};
  }));
  return {time:snapshot.time,screened,groups:groups.length,results};
}

export async function compareSupports(estimate,snapshot,options={}) {
  if (!snapshot.reference) throw new Error('A matching native reference is required. Use replay.mjs --verify first.');
  if (options.elements) {
    if (options.joint || options.explore || estimate) throw new Error('Use --elements independently');
    const plans=supportPlans(Object.values(snapshot.world.units),snapshot.reference.dps,options.protectedIds);
    const results=await withReplayWorkers(snapshot,send=>screenRepairs(snapshot,plans,send));
    return {time:snapshot.time,screened:plans.length,
      recolored:plans.filter(p=>Object.keys(p.elements).length).length,results};
  }
  if (!estimate) return withReplayWorkers(snapshot,send=>screenSupports(snapshot,options,
    (swaps,samples,seconds)=>send({swaps,samples,seconds})));
  // An injected estimator has just one VM. Queue its calls in order.
  let pending=Promise.resolve();
  return screenSupports(snapshot,options,(swaps,samples,seconds)=>{
    pending=pending.then(()=>replay(estimate,snapshot,{swaps,samples,seconds}));
    return pending;
  });
}

async function screenSupports(snapshot,options,simulate) {
  const {reference,world}=snapshot;
  if (options.joint) return compareJoint(snapshot,options,simulate);
  const measure=(pair,samples,seconds=30)=>simulate(pair?[pair]:[],samples,seconds);
  if (!reference || !sameForecast(reference,await measure(null,40)))
    throw new Error('A matching native reference is required. Use replay.mjs --verify first.');
  const plans=supportPairs(Object.values(world.units),reference.dps,options);
  let results=plans.map(pair=>({pair,names:pair.map(id=>world.units[id].name),gains:{}}));
  for (const [samples,seconds,keep] of [[6,30,options.explore?30:10],[40,30,3],[80,30,3],[80,10,3],[80,60,3]]) {
    const control=await measure(null,samples,seconds);
    await Promise.all(results.map(async candidate=>{
      const test=await measure(candidate.pair,samples,seconds);
      candidate.gains[seconds+'s@'+samples]=+((test.damage/control.damage-1)*100).toFixed(4);
    }));
    const worst=p=>Math.min(...Object.values(p.gains));
    results=results.sort((a,b)=>worst(b)-worst(a)).slice(0,keep);
  }
  return {time:snapshot.time,screened:plans.length,results};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  os.setPriority(0,os.constants.priority.PRIORITY_BELOW_NORMAL);
  const revisit=process.argv[2]==='--revisit';
  const indirect=process.argv[2]==='--indirect-speed';
  const equipped=process.argv[2]==='--equipped';
  if ((revisit || indirect || equipped) && process.argv.length>4) throw new Error('Expected one optional snapshot');
  const file=(revisit || indirect || equipped) && process.argv[3] || path.join(local,'combat.json');
  const snapshot=JSON.parse(fs.readFileSync(file,'utf8'));
  const explore=process.argv.includes('--explore');
  const protectedIds=fs.readdirSync(local).filter(f=>/^formation-(?:trial|group(?:-\d+)?)\.json$/.test(f))
    .flatMap(f=>{
      const data=JSON.parse(fs.readFileSync(path.join(local,f),'utf8'));
      if (revisit && (data.pending || (data.pairs && data.applied!==data.pairs.length)))
        throw new Error('Check earlier support trial');
      return (data.pair || data.pairs.flat()).map(u=>u.id);
    });
  const index=process.argv.indexOf('--extend');
  const extend=index<0 ? undefined : process.argv.slice(index+1);
  const joint=!!extend || process.argv.includes('--joint');
  const elements=process.argv.includes('--elements');
  let result;
  if (indirect || equipped) {
    if (!snapshot.reference) throw new Error('Expected verified roster');
    const engine=await loadEstimator({combat:true});
    const plans=equipped ? extraSupports(snapshot,engine) :
      indirectSpeedPlans(Object.values(snapshot.world.units),snapshot.reference.dps,equippedReach(snapshot,engine));
    const results=await withReplayWorkers(snapshot,send=>screenRepairs(snapshot,plans,send),{count:2});
    result={time:snapshot.time,screened:plans.length,
      recolored:plans.filter(p=>Object.keys(p.elements).length).length,results};
  } else result=revisit ? await revisitSupports(snapshot,protectedIds) :
    await compareSupports(null,snapshot,{explore,protectedIds,joint,extend,elements});
  console.log(JSON.stringify(result,null,2));
}
