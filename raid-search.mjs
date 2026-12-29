// Bounded offline search. Cheap native and frame estimates only select
// finalists. No search result is a dose ticket or a substitute for combat.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {local} from './game.mjs';
import {permanentStats} from './growth.mjs';
import {loadEstimator} from './replay.mjs';
import {qualificationScores} from './raid-training.mjs';
import {tenControl,auditTen} from './raid-audit.mjs';

function grid(limit,spacing) {
  const values=[];
  for (let n=0;n<limit;n+=spacing) values.push(n);
  return [...values,limit];
}

// The native median is discontinuous. Passing the last tier directly
// also removes the ninth-tier promotion from the path. Avoid binary search.
export function screenAlly(engine,control,u) {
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
      const q=qualificationScores(engine,world,copy,stats,hp,20000,64);
      if (!q || Math.min(...q.hits)<30) return false;
      loss+=1-Math.min(...q.hits)/32;
      return true;
    };
    if (first<goal) {
      if (best>=9 || (screen && !check(w,nine))) return;
      if (!promoted) {
        const h={...w,satellite:structuredClone(w.satellite)};
        if (engine.commitSatelliteResult(h,id,first,1)?.equipped!==9) return;
        promoted=h;
      }
      target=promoted;
    }
    if (!screen) return Math.round(engine.soloReach(target,copy,stats))>=goal;
    if (!check(target,goal)) return;
    return {name:u.name,attack,mult,rate,loss};
  }
  const options=[];
  const rates=grid(max,100);
  // The endpoints probe two kinds of investment, not a proof that an
  // excluded unit cannot qualify with a different allocation.
  const axes=[[200,0],[0,150]].filter(([a,b])=>trial(a,b,max,false));
  if (!axes.length && !trial(0,0,0,false)) return [];
  const budgets=[[0,0],...axes.flatMap(([a,b])=>grid(a+b,25).slice(1).map(n=>a?[n,0]:[0,n]))];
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

// Sort approximate costs only to decide what deserves a full comparison.
// A candidate can occur at most once, irrespective of dose variants.
export function rankTen(control,groups,gain,limit=6) {
  const {snapshot,lead,missing=3}=control,unit=snapshot.world.units[lead],base=snapshot.stats[lead];
  const shortlist=[],names=new Set();
  const byValue=(a,b)=>b.score-a.score || a.packs-b.packs;
  let fastest;
  if (![1,2,3].includes(missing)) throw Error('Invalid missing count');
  if (!(base.attack>0 && base.critMult>0 && gain>0) || !Number.isSafeInteger(limit) || limit<1)
    throw Error('Invalid search settings');
  const uses=unit.permanentItemUses;
  const attackUnit=permanentStats({...unit,permanentItemUses:{...uses,attack_up:uses.attack_up+1}}).attack/base.attack-1;
  const line=[];
  function visit(from,rate,attack,mult,loss) {
    const alt=(1+attackUnit*attack)*(1+mult/(100*base.critMult));
    const margin=(1+Math.max(0,1-loss)*gain)/alt-1;
    if (margin<.01) return;
    if (line.length===missing) {
      const packs=Math.ceil(Math.max(rate,attack,mult)/50);
      const score=margin/Math.max(1,packs);
      const offers=line.map(({name,rate,attack,mult})=>({name,rate,attack,mult,speed:0}));
      const choice={offers,score,packs};
      if (!fastest || packs<fastest.packs || (packs===fastest.packs && score>fastest.score))
        fastest=choice;
      shortlist.push(choice);
      shortlist.sort(byValue);
      if (shortlist.length>limit) shortlist.pop();
      return;
    }
    for(let i=from;i<=groups.length-(missing-line.length);i++) {
      for(const row of groups[i]) {
        if (names.has(row.name)) continue;
        names.add(row.name);
        line.push(row);
        visit(i+1,rate+row.rate,attack+row.attack,mult+row.mult,loss+row.loss);
        line.pop();
        names.delete(row.name);
      }
    }
  }
  visit(0,0,0,0,0);
  if (!fastest) return [];
  if (limit>1 && !shortlist.includes(fastest)) shortlist[limit-1]=fastest;
  return shortlist.map(row=>row.offers);
}

export async function searchTen(engine,control,{limit=6}={}) {
  const {world:w}=control.snapshot,{angels}=engine.satelliteDefinition();
  const gain=(angels[14].damage-angels[13].damage)/(1+angels[13].damage);
  const groups=Object.values(w.units).map(u=>screenAlly(engine,control,u)).filter(g=>g.length);
  const shortlist=rankTen(control,groups,gain,limit),results=[];
  for (const offers of shortlist) {
    const result=await auditTen(engine,control,offers);
    results.push({offers,...result});
  }
  const passed=results.filter(r=>r.passes);
  const best=passed.toSorted((a,b)=>b.expected/Math.max(1,b.packs)-a.expected/Math.max(1,a.packs))[0];
  return {candidates:groups.length,screened:groups.reduce((n,g)=>n+g.length,0),
    tested:results.length,passed:passed.length,best,results};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  os.setPriority(0,os.constants.priority.PRIORITY_BELOW_NORMAL);
  const source=JSON.parse(fs.readFileSync(path.join(local,'combat.json'),'utf8'));
  const ledger=path.join(local,'doses.json');
  const spent=fs.existsSync(ledger)?JSON.parse(fs.readFileSync(ledger,'utf8')).raidSpend?.seven:undefined;
  const engine=await loadEstimator({solo:true});
  const control=await tenControl(engine,source,{spent});
  const {results,...summary}=await searchTen(engine,control);
  console.log(JSON.stringify({...summary,alternatives:results.map(r=>({
    offers:r.offers,passes:r.passes,reason:r.reason,expected:r.expected,packs:r.packs
  }))},null,2));
}
