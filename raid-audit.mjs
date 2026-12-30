// Offline only. A projected seventh member never counts as a live qualification.
import {expansionSize,freeAdmissionReady,lateParty,lateSize} from './raid-plan.mjs';
import fs from 'node:fs';
import {isDeepStrictEqual} from 'node:util';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {local} from './game.mjs';
import {loadEstimator,replay,sameForecast} from './replay.mjs';
import {compareTraining,qualificationScores} from './raid-training.mjs';
import {permanentStats} from './growth.mjs';

function add(s,id,{rate=0,mult=0,speed=0,attack=0}) {
  const stats=s.stats[id],unit=s.world.units[id],uses=unit?.permanentItemUses;
  if (!uses || !stats || ![rate,mult,speed,attack].every(n=>Number.isSafeInteger(n) && n>=0) ||
      stats.critRate+rate/50>100+1e-9) throw Error('Invalid training amounts');
  for (const [k,n] of Object.entries(permanentStats(unit)))
    if (!Number.isFinite(n) || n!==stats[k]) throw Error('Unmatched permanent stat '+k);
  for (const [field,n] of [['crit_rate_up',rate],['crit_mult_up',mult],['speed_up',speed],['attack_up',attack]]) {
    if (!Number.isSafeInteger(uses[field]) || uses[field]<0 || !Number.isSafeInteger(uses[field]+n))
      throw Error('Missing permanent use counts');
    uses[field]+=n;
  }
  Object.assign(stats,permanentStats(unit));
}

function promote(engine,s,lead,won,need) {
  const {world:w}=s,ids=engine.raidMemberIds(w.satellite);
  const stage=engine.satelliteDefinition().angels[10+won];
  if (w.satellite.raid.best!==won || !stage?.rematch || stage.members!==need ||
      ids.length!==need || !(stage.total>0) || !ids.includes(lead) ||
      !(engine.soloReach(w,w.units[lead],s.stats[lead])>=stage.total*4) ||
      engine.commitRaidResult(w,ids,stage.total,3,engine.raidStageLimit(ids.length))?.best!==won+1 ||
      w.satellite.byUnit[lead].equipped!==11+won) throw Error('Raid projection failed');
}

// Expansion controls also serve zero-cost qualification. Paid training
// still needs a supported ledger and the full route in raid-plan.mjs.
export function expansionParty(p) {
  return !!(p?.expansion===true && !p.projectedSeven && p.need &&
    expansionSize(p.won)===p.need && p.snapshot?.world?.satellite?.raid?.best===p.won);
}

export async function tenControl(engine,source,{samples=40,spent,expansion=false}={}) {
  const snapshot=structuredClone(source),lead=snapshot.rateCapped;
  const measure=s=>replay(engine.estimateDpsByUnit,s,{samples,seconds:30});
  const w=snapshot.world,won=w.satellite?.raid?.best;
  const twenty=won===7,extra=expansion===true && expansionSize(won);
  if ((won!==3 && !lateSize(won) && !extra) || (twenty && engine.satelliteDefinition().angels[17]?.members!==20) || engine.satelliteDefinition().base!==10 ||
      !lead || !source.reference || !sameForecast(source.reference,await measure(snapshot)))
    throw Error('Need a matched late raid forecast and a capped carry');
  if (won===3) {
    const plan=await compareTraining(engine,snapshot,samples,spent);
    if (plan?.need!==7 || plan.lead!==lead || plan.picks.some(x=>x.prep))
      throw Error('Need a verified seven-member route with prerequisites complete');
    for (const pick of plan.picks) {
      add(snapshot,pick.id,pick);
      const u=w.units[pick.id],predicted=Math.round(engine.soloReach(w,u,snapshot.stats[pick.id]));
      if (predicted!==pick.check.native || !engine.commitSatelliteResult(w,pick.id,predicted,2)?.qualified)
        throw Error('Changed seven-member qualification');
    }
    promote(engine,snapshot,lead,3,7);
  }
  const members=engine.raidMemberIds(w.satellite);
  const base=won===3 ? await measure(snapshot) : source.reference;
  const current=won===3?4:won,need=extra || lateSize(current);
  const {angels}=engine.satelliteDefinition(),next=angels[10+current],old=angels[9+current];
  if (!next?.rematch || next.order!==11+current || next.members!==need || !(next.total>0) ||
      !(old?.damage>0 && next.damage>old.damage) || members.length<need-(extra?5:twenty?4:3) || members.length>=need ||
      new Set(members).size!==members.length || !members.includes(lead) ||
      w.satellite.byUnit[lead]?.equipped!==10+current || !(base.dps[lead]*30>=base.damage*.999999 && base.damage>0))
    throw Error(extra?'Need one to five missing allies and the current rematch equipped':current===4?'Need seven to nine members with a dominant carry wearing tier fourteen':
      current===5?'Need ten to twelve members with a dominant carry wearing tier fifteen':
      twenty?'Need sixteen to nineteen members with a dominant carry wearing tier seventeen':
      'Need thirteen to fifteen members with a dominant carry wearing tier sixteen');
  return {snapshot,base:base.damage,lead,won:current,need,missing:need-members.length,projectedSeven:won===3,samples,...(extra?{expansion:true}:{})};
}

export const minimumTenClearRate=963/1024;

const holdoutSeeds=[119000,150000,183000,213000];

function auditStage(engine,s,id,goal,screen=false,twenty=false,blocks) {
  const run=seed=>blocks ? blocks.get(seed) :
    qualificationScores(engine,s.world,s.world.units[id],s.stats[id],goal,seed,2048);
  const first=run(24000);
  if (!first) return;
  // With a mandatory minimum in every block, no second seed panel
  // can rescue this offer. Only shortlist rejection may use fewer rolls.
  const lower=Math.min(...first.hits)/1024;
  if (screen && lower<minimumTenClearRate) return {native:first.native,hits:first.hits,lower};
  const second=run(58000);
  if (first.native!==second?.native) return;
  const hits=[...first.hits,...second.hits];
  const primary=Math.min(...hits)/1024;
  if (!twenty || (screen && primary<minimumTenClearRate)) return {native:first.native,hits,lower:primary};
  // The search ranks many allocations on the first two panels. Never
  // let a lucky ranking spend the same rolls again as confirmation.
  const holdout=[];
  for (const seed of holdoutSeeds) {
    const extra=run(seed);
    if (extra?.native!==first.native) return;
    holdout.push(...extra.hits);
    // Only prune a rejected step. Finish pricing the other allies so
    // the shortlist can exclude every failed allocation when reranking.
    if (screen && Math.min(...extra.hits)/1024<minimumTenClearRate) break;
  }
  const independent=Math.min(...holdout)/1024;
  return {native:first.native,hits,holdout,primary,independent,lower:Math.min(primary,independent)};
}

// Only independent seeds within the current step may overlap. Keep
// the exact committed prefix for the next tier and the next ally.
async function parallelStage(engine,s,id,goal) {
  const {world,stats}=s;
  const native=Math.round(engine.soloReach(world,world.units[id],stats[id]));
  if (!Number.isFinite(native) || native<goal) return;
  const blocks=await Promise.all([24000,58000,...holdoutSeeds].map(async seed=>{
    const reply=await engine.raidBlock({world,id,stats:stats[id],goal,seed});
    const q=reply?.result;
    if (reply?.seed!==seed || q?.native!==native || q.n!==2048 ||
        !Array.isArray(q.hits) || q.hits.length!==2 ||
        ![q.hits[0],q.hits[1]].every(n=>Number.isSafeInteger(n) && n>=0 && n<=1024))
      throw Error('Invalid raid qualification block');
    return [seed,q];
  }));
  return auditStage(engine,s,id,goal,false,true,new Map(blocks));
}

// A projected ninth-tier clear may rely on thousands of future doses.
// Test the current stats separately before proposing a real preparation.
export async function tenPreparation(engine,source,plan) {
  if (!lateParty(plan) || source.world.satellite.raid?.best!==plan.won ||
      !plan.picks?.length || plan.lead!==source.rateCapped || plan.base!==source.reference?.damage ||
      !(plan.expected>=.01 && plan.expected<=plan.upgraded/plan.alternative-1)) return;
  const {angels}=engine.satelliteDefinition(),w=source.world;
  for (const p of plan.picks) {
    const u=w.units[p.id],entry=w.satellite.byUnit[p.id];
    if (p.best>=9 || p.steps?.[0]?.tier!==9 || p.steps[1]?.tier!==10 ||
        !u || u.constellation!==p.rank || (entry?.best??0)!==p.best ||
        (entry?.equipped??0)!==p.best || engine.isAngelUnit(p.id)) continue;
    // The current, untrained snapshot needs its own six panels. Share
    // the existing pool, never the projected pass counts or stats.
    const check=plan.need===20 && engine.raidBlock
      ? await parallelStage(engine,source,p.id,angels[8].total)
      : auditStage(engine,source,p.id,angels[8].total,false,plan.need===20);
    if (check?.lower===1 && check.native<angels[9].total)
      return {id:p.id,prep:{n:plan.need===20?12288:4096,hits:check.hits.concat(check.holdout??[]),native:check.native}};
  }
}

// One memo per immutable search and exact equipped loadout. Include the
// ordered prefix: earlier satellite commitments can affect later checks.
// Direct forecasts, repricing and execution never share this memo.
export function shortlistAuditor(engine,control) {
  const memo=new Map();
  return offers=>auditTen(engine,control,offers,memo);
}

// Each candidate is an additional stock allocation from this snapshot.
// Qualification at tier ten can be direct or require a real ninth-tier
// clear first. Charge misses at either step to the entire party.
export async function auditTen(engine,control,offers,memo) {
  const prefix=[];
  const {snapshot,lead,base,projectedSeven,samples,won,need}=control;
  const built=structuredClone(snapshot),carry=structuredClone(snapshot),w=built.world;
  const members=new Set(engine.raidMemberIds(w.satellite));
  const {angels}=engine.satelliteDefinition();
  const cost={rate:0,mult:0,speed:0,attack:0},allies=[];
  let loss=0;
  const extra=expansionParty(control);
  const twenty=won===7 && need===20 && !projectedSeven;
  const independent=extra || twenty;
  if ((!extra && !lateParty(control)) || (won===7 && !twenty) || w.satellite.raid.best!==won ||
      angels[10+won]?.members!==need || w.satellite.byUnit[lead]?.equipped!==10+won ||
      offers.length!==need-members.size || offers.length!==control.missing || !offers.length || offers.length>(extra?5:twenty?4:3))
    throw Error('Provide exactly the missing members for the current rematch');
  for (const offer of offers) {
    const owners=Object.values(w.units).filter(u=>u.constellation>0 && u.name===offer.name);
    const id=owners[0]?.id,entry=w.satellite.byUnit[id];
    if (!id || owners.length!==1 || members.has(id) || engine.isAngelUnit(id) ||
        (entry?.equipped??0)!==(entry?.best??0)) throw Error('Invalid or duplicate candidate');
    members.add(id);
    add(built,id,offer);
    for (const key of Object.keys(cost)) cost[key]+=offer[key]??0;
    const steps=[],name=offer.name;
    if (memo) prefix.push([id,offer.attack??0,offer.rate??0,offer.mult??0,offer.speed??0]);
    const qualify=async(n,at)=>{
      const key=memo && JSON.stringify([prefix,n]);
      const goal=angels[n-1].total;
      const check=independent && !memo && engine.raidBlock ? await parallelStage(engine,built,id,goal) :
        memo?.get(key) ?? auditStage(engine,built,id,goal,!!memo,independent);
      if (memo && check) memo.set(key,check);
      if (!check) return false;
      steps.push({tier:n,...check});
      loss+=1-check.lower;
      const result=engine.commitSatelliteResult(w,id,check.native,at);
      return n===9 ? result?.equipped===9 : result?.qualified && result.equipped===10+won;
    };
    const native=Math.round(engine.soloReach(w,w.units[id],built.stats[id]));
    if (native<angels[9].total && ((entry?.best??0)>=9 || !await qualify(9,1)))
      return {projectedSeven,name,reason:'prerequisite unavailable'};
    if (!await qualify(10,2)) return {projectedSeven,name,reason:'qualification unavailable'};
    allies.push({name,steps});
  }
  if (memo && allies.some(q=>q.steps.some(t=>t.lower<minimumTenClearRate)))
    return {projectedSeven,cost,allies,base,passes:false,reason:'qualification rate'};
  promote(engine,built,lead,won,need);
  add(carry,lead,{mult:cost.mult,speed:cost.speed,attack:cost.attack});
  const measure=s=>replay(engine.estimateDpsByUnit,s,{samples,seconds:30});
  // tenControl just matched the entire native forecast. A rate-only
  // bill gives the capped lead nothing, so its alternative can be that
  // exact control. Keep every independent qualification and raid trial.
  const identical=independent && engine.raidBlock && !memo && !cost.mult && !cost.attack && !cost.speed &&
    base===snapshot.reference?.damage && isDeepStrictEqual(snapshot,carry);
  const alternative=identical ? base : (await measure(carry)).damage;
  const upgraded=(await measure(built)).damage;
  const margin=miss=>(base+Math.max(0,1-miss)*(upgraded-base))/alternative-1;
  const expected=margin(loss);
  const panel=field=>margin(allies.flatMap(q=>q.steps).reduce((sum,t)=>sum+1-t[field],0));
  const passes=allies.every(q=>q.steps.every(t=>t.lower>=minimumTenClearRate)) &&
    alternative>=base && upgraded>base && expected>=.01;
  const packs=Math.max(Math.ceil(cost.rate/50),Math.ceil(cost.mult/50),Math.ceil(cost.speed/13),Math.ceil(cost.attack/50));
  return {projectedSeven,cost,...(extra?{expansion:true}:{packs}),allies,base,alternative,upgraded,expected,passes,
    ...(independent?{primary:panel('primary'),independent:panel('independent')}: {})};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  os.setPriority(0,os.constants.priority.PRIORITY_BELOW_NORMAL);
  const snapshot=JSON.parse(fs.readFileSync(path.join(local,'combat.json'),'utf8'));
  const ledger=path.join(local,'doses.json');
  const spent=fs.existsSync(ledger)?JSON.parse(fs.readFileSync(ledger,'utf8')).raidSpend?.seven:undefined;
  const engine=await loadEstimator({solo:true});
  const control=await tenControl(engine,snapshot,{spent,expansion:true});
  const offers=process.argv.slice(2).map(value=>{
    const [name,rate,mult,speed,attack='0',...rest]=value.split(',');
    if (!name || !rate || !mult || !speed || !attack || rest.length) throw Error('Expected name,rate,mult,speed[,attack]');
    return {name,rate:Number(rate),mult:Number(mult),speed:Number(speed),attack:Number(attack)};
  });
  console.log(JSON.stringify(await auditTen(engine,control,offers),null,2));
}

// Look beyond the ordinary DPS shortlist. Check one solo at a time
// without projecting a single bottle, gear change or other ally.
export async function freeAdmission(engine,source,samples) {
  const {snapshot:s,lead:leader,won,need}=await tenControl(engine,source,{samples,expansion:true});
  if (expansionSize(won)!==need) return;
  const w=s.world,by=w.satellite.byUnit,members=[...engine.raidMemberIds(w.satellite)].sort();
  const angel=n=>engine.satelliteDefinition().angels[n-1],old=angel(10+won),next=angel(11+won);
  const share=source.reference.dps[leader]*30/source.reference.damage;
  const route={kind:'free',leader,won,need,members,hp:next.total,share,
    upside:share*(next.damage-old.damage)/(1+old.damage)};
  const score=(id,world=w)=>Math.round(engine.soloReach(world,world.units[id],s.stats[id]));
  if (!(route.upside>=.02 && score(leader)>=next.total*4)) return;
  const nine=angel(9).total,cap=angel(10).total,options=[];
  for (const [id,u] of Object.entries(w.units)) {
    const best=by[id]?.best??0;
    if (!u.name || !s.stats[id] || !(u.constellation>0) || engine.isAngelUnit(id) ||
        best>=10 || (by[id]?.equipped??0)!==best) continue;
    const predicted=score(id);
    if (!(predicted>=nine)) continue;
    const tier=predicted>=cap?10:9;
    if (tier<=best) continue;
    const target=tier===9 ? {...w,satellite:structuredClone(w.satellite)} : w;
    if (tier===9 && engine.commitSatelliteResult(target,id,predicted,1)?.equipped!==9) continue;
    const final=score(id,target);
    if (final>=cap) options.push({id,name:u.name,best,rank:u.constellation,predicted,tier,final,target});
  }
  // Fail the final tier cheaply before checking a two-battle candidate.
  const test=(snapshot,id,hp,min)=>{
    const q=auditStage(engine,snapshot,id,hp,true,true);
    if (!(q?.lower>=min)) return;
    return {native:q.native,hits:[...q.hits,...q.holdout]};
  };
  for (const {target,final,...p} of options.sort((a,b)=>b.final-a.final).slice(0,3)) {
    p.ten=test({...s,world:target},p.id,cap,minimumTenClearRate);
    if (!p.ten || p.ten.native!==final) continue;
    if (p.tier===9) p.prep=test(s,p.id,nine,1);
    p.route=route;
    if (!freeAdmissionReady(p,w,angel,score)) continue;
    const copy={...target,satellite:structuredClone(target.satellite)};
    const result=engine.commitSatelliteResult(copy,p.id,final,2);
    if (result?.qualified && result.equipped===10+won &&
        engine.raidMemberIds(copy.satellite).length===members.length+1) return p;
  }
}

// Recheck the largest mixed two-step bill inside its last coarse
// interval. A smaller chance allocation can change the native tier,
// so neither the original promotion nor its odds can be reused.
export function trimWellPair(engine,control,report) {
  if (!expansionParty(control) || !report?.passes || !report.expansion ||
      report.offers?.length!==control.missing || report.allies?.length!==control.missing ||
      report.offers.some(o=>o.weapon || o.outfit || o.speed)) return;
  const stock=control.snapshot.world.itemInventory?.crit_rate_up;
  if (!Number.isSafeInteger(stock) || stock<0 || !(report.cost?.rate>stock)) return;
  const index=report.offers.map((o,i)=>i).filter(i=>{
    const o=report.offers[i],a=report.allies[i];
    return o.name===a?.name && (o.attack>0 || o.mult>0) && Number.isSafeInteger(o.rate) &&
      o.rate>=100 && o.rate<=2500 && a.steps?.length===2 && a.steps[0].tier===9 &&
      a.steps[0].lower===1 && a.steps[1].tier===10 && a.steps[1].lower>=minimumTenClearRate;
  }).sort((i,j)=>report.offers[j].rate-report.offers[i].rate)[0];
  if (index===undefined) return;
  const offer=report.offers[index],{name,rate}=offer;
  for (const cut of [75,50,25]) {
    const q={...offer,rate:rate-cut};
    if (testWellPair(engine,control,q))
      return {name,before:rate,after:q.rate,offers:report.offers.with(index,q)};
  }
}

export function testWellPair(engine,control,offer) {
  const {snapshot:s}=control,{angels}=engine.satelliteDefinition();
  const owners=Object.values(s.world.units).filter(u=>u.name===offer.name && u.constellation>0);
  if (owners.length!==1) return;
  const id=owners[0].id,entry=s.world.satellite.byUnit[id];
  if (engine.isAngelUnit(id) || (entry?.best??0)>=9 || (entry?.best??0)!==(entry?.equipped??0)) return;
  const trial=structuredClone(s);
  add(trial,id,offer);
  const w=trial.world,u=w.units[id],stats=trial.stats[id];
  const first=Math.round(engine.soloReach(w,u,stats));
  if (!(first>=angels[8].total && first<angels[9].total)) return;
  const pass=(tier,floor)=>[271000,310000,350000,400000,430000,470000].every(seed=>
    qualificationScores(engine,w,u,stats,angels[tier-1].total,seed,2048,floor));
  return pass(9,1024) && engine.commitSatelliteResult(w,id,first,1)?.equipped===9 &&
    pass(10,minimumTenClearRate*1024);
}

// Refine a single direct tier-ten chance leg on a fresh seed panel.
// Only a fully successful smaller dose earns a complete party reprice.
// This does not assume monotone combat rolls or authorize a live dose.
export function trimFinalChance(engine,control,report) {
  if (!expansionParty(control) || !report?.passes || !report.expansion ||
      report.offers?.length!==control.missing || report.allies?.length!==control.missing) return;
  const {snapshot:s}=control,goal=engine.satelliteDefinition().angels[9].total;
  for (const [i,offer] of report.offers.entries()) {
    const {name,rate}=offer,ally=report.allies[i],steps=ally?.steps;
    if (offer.attack || offer.mult || offer.speed || offer.weapon || offer.outfit ||
        !Number.isSafeInteger(rate) || rate<=24 || rate>2500 || name!==ally?.name ||
        steps?.length!==1 || steps[0]?.tier!==10 || steps[0].lower!==1) continue;
    const owners=Object.values(s.world.units).filter(u=>u.name===name && u.constellation>0);
    if (owners.length!==1) continue;
    const id=owners[0].id,entry=s.world.satellite.byUnit[id];
    if (entry?.equipped!==9 || entry.best!==9 || engine.isAngelUnit(id)) continue;
    // Stay inside the final coarse interval. At most four smaller
    // multiples of 24, including the usual 96-bottle receipt boundary.
    const first=Math.max(24,24*Math.ceil((rate-96)/24));
    for (let n=first;n<rate;n+=24) {
      const trial=structuredClone(s);
      add(trial,id,{rate:n});
      if (![271000,310000,350000,400000,430000,470000].every(seed=>{
        const q=qualificationScores(engine,trial.world,trial.world.units[id],trial.stats[id],goal,seed,2048,1024);
        return q?.hits.every(k=>k===1024);
      })) continue;
      return {name,before:rate,after:n,offers:report.offers.map((o,j)=>i===j?{...o,rate:n}:o)};
    }
  }
}
