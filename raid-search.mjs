// Bounded offline search. Cheap native and frame estimates only select
// finalists. No search result is a dose ticket or a substitute for combat.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {local} from './game.mjs';
import {raidLedger} from './raid-plan.mjs';
import {permanentStats} from './growth.mjs';
import {loadEstimator} from './replay.mjs';
import {qualificationScores} from './raid-training.mjs';
import {tenControl,shortlistAuditor,minimumTenClearRate,expansionParty,testWellPair} from './raid-audit.mjs';

function grid(limit,spacing,used=0) {
  // Align interior probes to cumulative consumption. Always include both
  // remaining endpoints, even immediately after a partial receipt.
  const values=limit>0?[0]:[];
  for (let n=spacing-used%spacing;n<limit;n+=spacing) values.push(n);
  return [...values,limit];
}

// The native median is discontinuous. Passing the last tier directly
// also removes the ninth-tier promotion from the path. Avoid binary search.
export function screenAlly(engine,control,u,center) {
  const {world:w}=control.snapshot,id=u.id,entry=w.satellite.byUnit[id];
  const best=entry?.best??0;
  if (!u.name || !u.permanentItemUses || !(u.constellation>0) || engine.isAngelUnit(id) ||
      best>=10 || (entry?.equipped??0)!==best) return [];
  const {angels}=engine.satelliteDefinition(),nine=angels[8].total,goal=angels[9].total;
  const cap=Math.floor((100-control.snapshot.stats[id]?.critRate)*50+1e-6);
  if (!Number.isSafeInteger(cap) || cap<0) return [];
  const max=Math.min(2500,cap),uses=u.permanentItemUses;
  let promoted;
  function trial(attack,mult,rate,screen) {
    const copy={...u,permanentItemUses:{...uses,attack_up:uses.attack_up+attack,
      crit_mult_up:uses.crit_mult_up+mult,crit_rate_up:uses.crit_rate_up+rate}};
    const stats=permanentStats(copy);
    const first=Math.round(engine.soloReach(w,copy,stats));
    if (!(first>=nine)) return;
    let target=w,loss=0;
    const check=(world,hp)=>{
      const q=qualificationScores(engine,world,copy,stats,hp,20000,64,30);
      if (!q || Math.min(...q.hits)<30) return false;
      loss+=1-Math.min(...q.hits)/32;
      return true;
    };
    if (first<goal) {
      if (best>=9) return;
      if (!promoted) {
        const h={...w,satellite:structuredClone(w.satellite)};
        if (engine.commitSatelliteResult(h,id,first,1)?.equipped!==9) return;
        promoted=h;
      }
      target=promoted;
    }
    if (!screen) return Math.round(engine.soloReach(target,copy,stats))>=goal;
    // Rehearse the final tier first. A failed ten cannot benefit from
    // a successful preparation. Accepted paths still need both panels.
    if (!check(target,goal) || (target!==w && !check(w,nine))) return;
    return {name:u.name,attack,mult,rate,loss};
  }
  const options=[];
  if (![uses.crit_rate_up,uses.attack_up,uses.crit_mult_up].every(n=>Number.isSafeInteger(n)&&n>=0)) return [];
  let rates,budgets;
  if (center) {
    // Probe one coarse interval on the same power axis and two on
    // chance. Align to cumulative uses even after a partial receipt.
    const a=center.attack;
    if (center.name!==u.name || !(a || center.mult || center.rate)) return [];
    rates=grid(max,25,uses.crit_rate_up).filter(n=>Math.abs(n-center.rate)<=200);
    // An ally with all power already paid can still save a partial
    // rate stack. Keep both power axes closed in that case.
    budgets=!(a || center.mult) ? [[0,0]] : grid(a?200:150,5,a?uses.attack_up:uses.crit_mult_up)
      .filter(n=>Math.abs(n-(a||center.mult))<25).map(n=>a?[n,0]:[0,n]);
  } else {
    rates=grid(max,100,uses.crit_rate_up);
    // The endpoints probe two kinds of investment, not a proof that an
    // excluded unit cannot qualify with a different allocation.
    const axes=[[200,0],[0,150]].filter(([a,b])=>trial(a,b,max,false));
    if (!axes.length && !trial(0,0,0,false)) return [];
    budgets=[[0,0],...axes.flatMap(([a,b])=>
      grid(a+b,25,a?uses.attack_up:uses.crit_mult_up).slice(1).map(n=>a?[n,0]:[0,n]))];
  }
  for (const [attack,mult] of budgets) {
    for (const rate of rates) {
      const row=trial(attack,mult,rate,true);
      if (!row) continue;
      options.push(row);
      if (row.loss===0) break;
    }
  }
  return options.filter(q=>!options.some(t=>t!==q && t.attack<=q.attack &&
    t.mult<=q.mult && t.rate<=q.rate && t.loss<=q.loss));
}

function tierEighteen(control) {
  return control.won===7 && control.need===20 && !control.projectedSeven &&
    control.snapshot.world.satellite?.raid?.best===7;
}

// A paid ally occupies a slot until actually qualified. Spending on the
// same ally across items only binds one slot, even after a partial dose.
function tenBudget(control,spent={}) {
  const {snapshot,missing=3}=control,units=Object.values(snapshot.world.units);
  // The extra slot can save scarce power at the cost of surplus chance.
  // Rank by time to finish, not by exhausting the higher ceiling.
  const remaining={crit_rate_up:(tierEighteen(control) || expansionParty(control))?5000:4000,attack_up:300,crit_mult_up:150},required=new Set();
  for (const key of Object.keys(remaining)) {
    for (const [id,n] of Object.entries(spent[key]??{})) {
      if (!Number.isSafeInteger(n) || n<=0 || (remaining[key]-=n)<0) return;
      if (snapshot.world.satellite.byUnit[id]?.best===10) continue;
      const owner=snapshot.world.units[id];
      if (!owner?.name || !(owner.permanentItemUses?.[key]>=n)) return;
      if (!required.has(owner.name) &&
          units.filter(u=>u.constellation>0 && u.name===owner.name).length!==1) return;
      if (owner.id!==id || !(owner.constellation>0)) return;
      required.add(owner.name);
    }
  }
  if (required.size<=missing) return {remaining,required};
}

// A pack supplies all three items together. A partially used stack in
// another slot cannot satisfy an ally's dose. Count the per-ally receipts
// at the live caps, allowing stock accumulation and dosing to overlap.
export function tenTiming(control,offers) {
  const inventory=control.snapshot.world.itemInventory;
  let packs=0,refills=0,doses=0,shortfall=0;
  for (const [field,item,limit] of [['rate','crit_rate_up',96],['attack','attack_up',50],['mult','crit_mult_up',50]]) {
    let total=0;
    for (const offer of offers) {
      const n=offer[field]??0;
      total+=n;
      doses+=Math.ceil(n/limit);
    }
    // A projected seven-member promotion can spend this same inventory.
    const have=inventory?.[item];
    const stock=!control.projectedSeven && Number.isSafeInteger(have) && have>=0 ? have : 0;
    shortfall=Math.max(shortfall,total-stock);
    packs=Math.max(packs,Math.ceil(total/50));
    refills=Math.max(refills,Math.ceil((total-stock)/50));
  }
  // Offline 40-seal reference scenario. All three items accrue at
  // 2775/day in parallel. One dose study occupies about a minute.
  // Unclaimed stock and random drops are omitted from the comparison.
  if (expansionParty(control)) {
    const wellMinutes=Math.ceil(shortfall*1440/2775);
    return {doses,shortfall,wellMinutes,windows:Math.max(1,wellMinutes,doses)};
  }
  // A ranking proxy, not a promised arrival time. One ordinary training
  // observation takes three battles, a repeat stage-20 opening about nine.
  const windows=Math.max(doses,1+3*refills);
  return {packs,refills,doses,windows};
}

// Sort approximate costs only to decide what deserves a full comparison.
// A candidate can occur at most once, irrespective of dose variants.
export function rankTen(control,groups,gain,limit=6,spent={},requireWeapon=false) {
  const {snapshot,lead,missing=3}=control,unit=snapshot.world.units[lead],base=snapshot.stats[lead];
  const shortlist=[],names=new Set();
  const byValue=(a,b)=>b.score-a.score || a.refills-b.refills;
  let leastRefills;
  const extra=expansionParty(control);
  if (![1,2,3].includes(missing) && !(missing===4 && tierEighteen(control)) && !(extra && [4,5].includes(missing))) throw Error('Invalid missing count');
  if (!(base.attack>0 && base.critMult>0 && gain>0) || !Number.isSafeInteger(limit) || limit<1)
    throw Error('Invalid search settings');
  const uses=unit.permanentItemUses;
  const attackUnit=permanentStats({...unit,permanentItemUses:{...uses,attack_up:uses.attack_up+1}}).attack/base.attack-1;
  const budget=tenBudget(control,spent);
  if (!budget) return [];
  const {remaining,required}=budget;
  const paid=tierEighteen(control) && new Map(Object.values(snapshot.world.units)
    .filter(u=>u.constellation>0).map(u=>[u.name,spent.crit_rate_up?.[u.id]??0]));
  const line=[];
  function visit(from,rate,attack,mult,loss) {
    if (rate>remaining.crit_rate_up || attack>remaining.attack_up || mult>remaining.crit_mult_up) return;
    const alt=(1+attackUnit*attack)*(1+mult/(100*base.critMult));
    const margin=(1+Math.max(0,1-loss)*gain)/alt-1;
    if (margin<.01) return;
    if (line.length===missing) {
      if (requireWeapon && !line.some(o=>o.weapon || o.outfit?.length)) return;
      for (const name of required) if (!names.has(name)) return;
      const timing=tenTiming(control,line),windows=timing.windows;
      const refills=timing.refills??timing.wellMinutes;
      const score=margin/windows;
      const offers=line.map(({name,rate,attack,mult,weapon,outfit})=>({name,rate,attack,mult,speed:0,
        ...(weapon?{weapon}:{}),...(outfit?{outfit}:{})}));
      const choice={offers,score,refills};
      if (!leastRefills || refills<leastRefills.refills ||
          (refills===leastRefills.refills && score>leastRefills.score))
        leastRefills=choice;
      shortlist.push(choice);
      shortlist.sort(byValue);
      if (shortlist.length>limit) shortlist.pop();
      return;
    }
    for(let i=from;i<=groups.length-(missing-line.length);i++) {
      for(const row of groups[i]) {
        if (names.has(row.name) || (paid && row.rate+(paid.get(row.name)??0)>2500)) continue;
        names.add(row.name);
        line.push(row);
        visit(i+1,rate+row.rate,attack+row.attack,mult+row.mult,loss+row.loss);
        line.pop();
        names.delete(row.name);
      }
    }
  }
  visit(0,0,0,0,0);
  if (!leastRefills) return [];
  if (limit>1 && !shortlist.includes(leastRefills)) shortlist[limit-1]=leastRefills;
  return shortlist.map(row=>row.offers);
}

// A single optimistic 64-sample dose can occupy every finalist. When
// the full qualification check rejects it, prefer a fresh allocation
// within the same audit budget. Keep the original list as a fallback.
const variant=({name,attack=0,mult=0,rate=0,speed=0,weapon,outfit})=>
  JSON.stringify([name,attack,mult,rate,speed,weapon?.to,outfit?.map(c=>c.to)]);
export async function auditShortlist(groups,rank,audit) {
  const initial=rank(groups),results=[],failed=new Set(),seen=new Set();
  const key=offers=>JSON.stringify(offers.map(variant).sort());
  const fresh=offers=>!seen.has(key(offers));
  let preferred=initial;
  while (results.length<initial.length) {
    const offers=preferred.find(fresh) ?? initial.find(fresh);
    if (!offers) break;
    seen.add(key(offers));
    const result=await audit(offers);
    results.push({offers,...result});
    const before=failed.size;
    for (const ally of result.allies ?? []) {
      if (!ally.steps?.some(t=>Number.isFinite(t.lower) && t.lower<minimumTenClearRate)) continue;
      const match=offers.find(o=>o.name===ally.name);
      if (match) failed.add(variant(match));
    }
    if (failed.size>before && results.length<initial.length) {
      const alternatives=groups.map(g=>g.filter(o=>!failed.has(variant(o)))).filter(g=>g.length);
      preferred=rank(alternatives);
    }
  }
  return results;
}

// A 64-roll finalist can look perfect even though one independent
// block barely clears. Try one rate-saving exchange on that same ally.
// Existing receipts, party order and all other allocations stay fixed.
export function twentyExchange(control,best,spent,screen) {
  if (!tierEighteen(control) || !best?.passes || !best.offers?.length ||
      !best.allies || best.allies.length!==best.offers.length) return;
  const budget=tenBudget(control,spent);
  const before=tenTiming(control,best.offers);
  if (!budget || before.refills<4) return;
  const ranked=best.offers.map((o,i)=>({o,i,ally:best.allies[i]}))
    .filter(({o,ally})=>o.rate>=100 && o.mult>0 && !o.attack && !o.speed && !o.outfit && !o.weapon &&
      ally?.name===o.name && ally.steps?.length)
    .map(q=>({...q,lower:Math.min(...q.ally.steps.map(t=>t.lower))}))
    .filter(q=>q.lower>=minimumTenClearRate && q.lower<1)
    .sort((a,b)=>a.lower-b.lower);
  const anchor=ranked[0];
  if (!anchor) return;
  const {o,i,lower}=anchor;
  const owners=Object.values(control.snapshot.world.units).filter(u=>u.constellation>0 && u.name===o.name);
  if (owners.length!==1) return;
  let selected;
  for (const row of screen(owners[0],o)) {
    if (row.name!==o.name || row.attack!==0 || row.speed || row.weapon || row.outfit ||
        !Number.isSafeInteger(row.rate) || row.rate<0 || row.rate>o.rate-100 ||
        !Number.isSafeInteger(row.mult) || row.mult<=o.mult || row.mult-o.mult>20 ||
        !(row.loss>=0 && row.loss<=1-lower) ||
        best.cost.mult+row.mult-o.mult>budget.remaining.crit_mult_up) continue;
    const offers=best.offers.map((p,j)=>j===i?{...p,rate:row.rate,mult:row.mult}:p);
    const after=tenTiming(control,offers);
    if (after.refills>before.refills-2 || after.windows>=before.windows) continue;
    if (!selected || after.windows<selected.windows ||
        (after.windows===selected.windows && row.mult<selected.mult))
      selected={offers,windows:after.windows,mult:row.mult};
  }
  return selected?.offers;
}

// An independent miss can eliminate an entire coarse power/crit pair.
// Retry the next 100 chance only if it still beats the chosen waiting
// time. Vary one bill, keeping its owner, order and every other receipt.
export function repairWellPair(engine,control,result,spent) {
  const {best,results,timing}=result;
  if (!expansionParty(control) || !best?.passes || !best.expansion || !(timing?.wellMinutes>0) ||
      best.offers.length!==control.missing || best.offers.some(o=>o.speed || o.weapon || o.outfit)) return;
  const budget=tenBudget(control,spent);
  if (!budget) return;
  const choices=[];
  for (const failed of results) {
    if (failed.passes!==false || failed.offers.some(o=>o.speed || o.outfit || o.weapon)) continue;
    for (const [i,ally] of (failed.allies??[]).entries()) {
      const prev=failed.offers[i],steps=ally.steps;
      if (steps?.length!==2 || steps[0].tier!==9 || steps[0].lower!==1 || steps[1].tier!==10 ||
          !(steps[1].lower>=minimumTenClearRate-16/1024 && steps[1].lower<minimumTenClearRate) ||
          !prev || prev.name!==ally.name || !(prev.attack>0) || prev.mult || !Number.isSafeInteger(prev.rate) ||
          prev.rate<0) continue;
      const index=best.offers.findIndex(o=>o.name===ally.name),old=best.offers[index];
      if (!old || old.mult || !(old.attack>0)) continue;
      const rate=prev.rate+100,extra=prev.attack-old.attack;
      if (rate>old.rate-100 || ![0,25].includes(extra) ||
          best.cost.attack+extra>budget.remaining.attack_up) continue;
      const offer={...old,attack:prev.attack,rate},offers=best.offers.with(index,offer);
      const windows=tenTiming(control,offers).windows;
      if (windows<timing.windows) choices.push({windows,offer,offers,extra,before:old.rate});
    }
  }
  const pick=choices.sort((a,b)=>a.windows-b.windows || a.extra-b.extra)[0];
  if (!pick || !testWellPair(engine,control,pick.offer)) return;
  return {name:pick.offer.name,before:pick.before,after:pick.offer.rate,extraAttack:pick.extra,offers:pick.offers};
}

export async function searchTen(engine,control,{limit=6,spent,onBlocked,compareOutfits}={}) {
  const started=Date.now();
  const {world:w}=control.snapshot,{angels}=engine.satelliteDefinition();
  const next=angels[10+control.won],old=angels[9+control.won];
  const gain=(next.damage-old.damage)/(1+old.damage);
  // Preserve roster order for tied scores. When every slot is already
  // bound, an outsider cannot appear in any admissible shortlist.
  const budget=tenBudget(control,spent);
  const pool=budget ? Object.values(w.units).filter(u=>
    budget.required.size<(control.missing??3) || budget.required.has(u.name)) : [];
  const groups=pool.map(u=>screenAlly(engine,control,u)).filter(g=>g.length);
  const rank=rows=>rankTen(control,rows,gain,limit,spent);
  const anchor=([5,6].includes(control.won) || tierEighteen(control)) && limit>1 && rank(groups)[0];
  let refined=0;
  // A restart near the end of a paid route can otherwise round every
  // remaining dose up to the coarse grid, adding a whole extra refill.
  if (anchor && (budget.required.size || tenTiming(control,anchor).refills>=4)) {
    for (const offer of anchor) {
      const owners=pool.filter(u=>u.name===offer.name && u.constellation>0);
      if (owners.length!==1) continue;
      const group=groups.find(g=>g[0].name===offer.name);
      const seen=new Set(group.map(variant));
      for (const row of screenAlly(engine,control,owners[0],offer)) {
        if (seen.has(variant(row))) continue;
        group.push(row);
        refined++;
      }
    }
  }
  // Reserve one of the existing audits for the coarse winner. After a
  // failed qualification the ordinary reranker can still replace a dose.
  const shortlist=rows=>{
    const choices=rank(rows);
    if (!refined || rows!==groups) return choices;
    const key=JSON.stringify(anchor);
    return [anchor,...choices.filter(c=>JSON.stringify(c)!==key)].slice(0,limit);
  };
  const audit=shortlistAuditor(engine,control);
  const results=await auditShortlist(groups,shortlist,audit);
  const passed=results.filter(r=>r.passes);
  const value=r=>r.expected/tenTiming(control,r.offers).windows;
  let best=passed.toSorted((a,b)=>value(b)-value(a))[0],exchange;
  if (best && limit>1 && tierEighteen(control) && Date.now()-started<130000) {
    const offers=twentyExchange(control,best,spent,(owner,center)=>screenAlly(engine,control,owner,center));
    if (offers && !results.some(r=>r.offers.every((o,i)=>variant(o)===variant(offers[i])))) {
      const proposal={offers,...await audit(offers)};
      results.push(proposal);
      if (proposal.passes) passed.push(proposal);
      const accepted=proposal.passes && proposal.expected>=best.expected &&
        proposal.independent>=best.independent && proposal.primary>=best.primary;
      exchange={accepted,before:tenTiming(control,best.offers).refills,after:tenTiming(control,offers).refills};
      if (accepted) best=proposal;
    }
  }
  // In the final two wells a feasible route can still be hours away.
  // Keep the worn result in the race. A fitting must win on the same
  // conservative gain per window, including the slowest missing stock.
  const compare=expansionParty(control) && compareOutfits;
  const fallback=!best && (control.won===6 || tierEighteen(control)) && onBlocked;
  if ((compare || fallback) && budget && !budget.required.size) {
    // A failed coarse winner can still outrank every weapon candidate.
    // Exclude the individual doses disproved by the full frame trials.
    const failed=new Set(results.flatMap(r=>(r.allies??[])
      .filter(a=>a.steps.some(t=>t.lower<minimumTenClearRate))
      .map(a=>variant(r.offers.find(o=>o.name===a.name)))));
    const survivors=groups.map(g=>g.filter(o=>!failed.has(variant(o)))).filter(g=>g.length);
    const weapon=await (compare || fallback)(survivors);
    if (weapon && fallback) return {...weapon,ordinaryTests:results.length};
    if (weapon?.results?.length) {
      results.push(...weapon.results);
      for (const r of weapon.results) {
        if (!r.passes || !r.fittings?.length) continue;
        passed.push(r);
        if (!best || value(r)>value(best)) best=r;
      }
    }
  }
  return {candidates:groups.length,screened:groups.reduce((n,g)=>n+g.length,0),
    ...(refined?{refined,coarseTiming:tenTiming(control,anchor)}:{}),
    ...(best?{timing:tenTiming(control,best.offers)}:{}),...(exchange?{exchange}:{}),
    tested:results.length,passed:passed.length,best,results};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  os.setPriority(0,os.constants.priority.PRIORITY_BELOW_NORMAL);
  const source=JSON.parse(fs.readFileSync(path.join(local,'combat.json'),'utf8'));
  const ledger=path.join(local,'doses.json');
  const spent=fs.existsSync(ledger)?JSON.parse(fs.readFileSync(ledger,'utf8')).raidSpend:undefined;
  const engine=await loadEstimator({solo:true});
  const control=await tenControl(engine,source,{spent:spent?.seven,expansion:true});
  const {results,...summary}=await searchTen(engine,control,{spent:spent?.[raidLedger(control.need)]});
  console.log(JSON.stringify({...summary,alternatives:results.map(r=>({
    offers:r.offers,passes:r.passes,reason:r.reason,expected:r.expected,packs:r.packs
  }))},null,2));
}
