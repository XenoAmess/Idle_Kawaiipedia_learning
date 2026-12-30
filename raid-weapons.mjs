// Pure planning. Compare an ordinary Q6 weapon before buying any new
// qualifications. The scout must start over after every real change.
import {changeGear,replay} from './replay.mjs';
import {auditTen,expansionParty,shortlistAuditor,tenControl,trimFinalChance,trimWellPair} from './raid-audit.mjs';
import {screenAlly,rankTen,tenTiming,auditShortlist,searchTen,repairWellPair} from './raid-search.mjs';

function safeWeapon(item,id,slot='weapon') {
  return item?.instanceId && item.ownerUnitId===id && item.slot===slot && item.quality===6 &&
    !item.locked && !item.legacy && !item.reforge?.pending && !item.autoSalvage;
}

// Only the strongest current solo improvement that also survives the
// training screen is retained for each owner. Never discard the worn path.
export function weaponRows(engine,control,u) {
  const {snapshot:s}=control,{world:w}=s,id=u.id,entry=w.satellite.byUnit[id];
  const owner=w.equipment?.byUnit[id],from=owner?.equipped.weapon;
  if (control.won!==6 || w.satellite.raid.best!==6 || !(u.constellation>0) ||
      id===control.lead || engine.isAngelUnit(id) || (entry?.best??0)>=10 ||
      (entry?.best??0)!==(entry?.equipped??0) || !from || owner.pending ||
      !safeWeapon(owner.items.find(i=>i.instanceId===from),id)) return [];
  const pool=s.pool?.[id]??[],stats=s.stats[id],options=[];
  const before=Math.round(engine.soloReach(w,u,stats));
  if (!Number.isFinite(before) || !(before>0)) return [];
  for (const item of pool) {
    const to=item.instanceId;
    if (!safeWeapon(item,id) || to===from || pool.filter(x=>x.instanceId===to).length!==1) continue;
    const weapon={unitId:id,slot:'weapon',from,to};
    const snapshot=changeGear(s,weapon);
    const after=Math.round(engine.soloReach(snapshot.world,u,stats));
    if (Number.isFinite(after) && after>=before*1.01) options.push({snapshot,weapon,after});
  }
  for (const {snapshot,weapon} of options.sort((a,b)=>b.after-a.after)) {
    const rows=screenAlly(engine,{...control,snapshot},u);
    if (rows.length) return rows.map(row=>({...row,weapon}));
  }
  return [];
}


// Late parties can have four or five vacancies. An owner can need both pieces.
// Consider either order, but require each intermediate solo to improve.
// This is an offline list only. The ordinary team comparison follows.
export function soloFittings(engine,control,u) {
  const {snapshot:s}=control,{world:w}=s,id=u.id,entry=w.satellite.byUnit[id];
  const owner=w.equipment?.byUnit[id],stats=s.stats[id],pool=s.pool?.[id];
  const twenty=control.won===7 && control.need===20 && w.satellite.raid.best===7;
  if ((!twenty && !expansionParty(control)) || !owner?.equipped ||
      owner.pending || !Array.isArray(owner.items) || !Array.isArray(pool) || !stats || id===control.lead ||
      !(u.constellation>0) || engine.isAngelUnit(id) || (entry?.best??0)>=10 ||
      (entry?.best??0)!==(entry?.equipped??0)) return [];
  const price=snapshot=>Math.round(engine.soloReach(snapshot.world,u,stats));
  const base=price(s);
  if (!(base>0 && Number.isFinite(base))) return [];
  function slots(slot) {
    const from=owner.equipped[slot];
    const valid=item=>safeWeapon(item,id,slot);
    const current=owner.items.filter(item=>item.instanceId===from);
    if (current.length!==1 || !valid(current[0])) return [];
    return pool.filter(i=>valid(i) && i.instanceId!==from &&
      pool.filter(t=>t.instanceId===i.instanceId).length===1).map(i=>{
      const change={unitId:id,slot,from,to:i.instanceId};
      return {change,value:price(changeGear(s,change))};
    });
  }
  const weapons=slots('weapon'),jewels=slots('jewel');
  const improves=(a,b)=>Number.isFinite(a) && a>=b*1.01;
  const options=[...weapons,...jewels].filter(t=>improves(t.value,base))
    .map(t=>({value:t.value,outfit:[t.change]}));
  for (const weapon of weapons) for (const jewel of jewels) {
    if (!improves(weapon.value,base) && !improves(jewel.value,base)) continue;
    const value=price(changeGear(changeGear(s,weapon.change),jewel.change));
    const first=[weapon,jewel].find(t=>improves(t.value,base) && improves(value,t.value));
    if (first) options.push({value,outfit:[first.change,(first===weapon?jewel:weapon).change]});
  }
  return options.sort((a,b)=>b.value-a.value || a.outfit.length-b.outfit.length);
}

// Rehearse only the best few loadouts for each owner. An attractive
// single fight cannot excuse an ordinary regression on either step.
// Keep the worn options in the ranking, including zero-cost allies.
async function searchPartyGear(engine,control,{spent,survivors,limit}) {
  if (!control.snapshot.pool || Object.values(spent??{}).some(ledger=>Object.keys(ledger??{}).length)) return;
  const {snapshot}=control,groups=survivors.map(group=>[...group]);
  const {angels}=engine.satelliteDefinition(),previous=angels[9+control.won],next=angels[10+control.won];
  if (!next?.rematch || next.members!==control.need || !(previous?.damage>0 && next.damage>previous.damage)) return;
  const gain=(next.damage-previous.damage)/(1+previous.damage);
  const rank=rows=>rankTen(control,rows,gain,limit,spent,true);
  const compare=fittingComparison(engine,control);
  const units=Object.values(snapshot.world.units);
  for (const u of units) {
    if (!u.name || units.filter(x=>x.constellation>0 && x.name===u.name).length!==1) continue;
    const group=groups.find(g=>g[0].name===u.name);
    if (group?.some(o=>!o.loss && !o.rate && !o.attack && !o.mult)) continue;
    for (const {outfit} of soloFittings(engine,control,u).slice(0,3)) {
      const candidate=outfit.reduce(changeGear,snapshot);
      const rows=screenAlly(engine,{...control,snapshot:candidate},u);
      if (!rows.length || !(await compare([{name:u.name,outfit}])).fittings) continue;
      const fitted=rows.map(row=>({...row,outfit}));
      if (group) group.push(...fitted);
      else groups.push(fitted);
      break;
    }
  }
  const anchor=rank(groups)[0];
  if (!anchor) return;
  if (limit>1) for (const offer of anchor) {
    const u=units.find(u=>u.constellation>0 && u.name===offer.name);
    const candidate=(offer.outfit??[]).reduce(changeGear,snapshot);
    const group=groups.find(g=>g[0].name===offer.name);
    for (const row of screenAlly(engine,{...control,snapshot:candidate},u,offer)) {
      if (!group.some(t=>t.attack===row.attack && t.rate===row.rate && t.mult===row.mult &&
        !!offer.outfit===!!t.outfit)) group.push({...row,...(offer.outfit?{outfit:offer.outfit}:{})});
    }
  }
  const shortlist=rows=>{
    const ranked=rank(rows);
    if (rows!==groups) return ranked;
    return [anchor,...ranked.filter(x=>JSON.stringify(x)!==JSON.stringify(anchor))].slice(0,limit);
  };
  const results=await auditShortlist(groups,shortlist,weaponAudit(engine,control,true,compare));
  const passed=results.filter(r=>r.passes && r.fittings?.length);
  const score=r=>r.expected/tenTiming(control,r.offers).windows;
  const best=passed.toSorted((a,b)=>score(b)-score(a))[0];
  return {candidates:groups.length,tested:results.length,passed:passed.length,best,results};
}

// Reprice the party against the same equipment on both sides. Every
// intermediate state also has to improve the owner's ordinary output.
function fittingComparison(engine,control) {
  const cache=new Map();
  return async offers=>{
    let snapshot=control.snapshot,prior=snapshot.reference;
    const fittings=[],key=[];
    const changes=offers.flatMap(({name,weapon,outfit})=>(outfit??(weapon?[weapon]:[]))
      .map(change=>({name,change})));
    for (const {name,change} of changes) {
      const id=change.unitId,u=snapshot.world.units[id];
      key.push([id,change.slot,change.from,change.to]);
      const prefix=JSON.stringify(key);
      const trial=changeGear(snapshot,change);
      if (!cache.has(prefix)) cache.set(prefix,await replay(engine.estimateDpsByUnit,trial,
        {samples:control.samples,seconds:30}));
      const after=cache.get(prefix),own=prior.dps[id],next=after.dps[id];
      if (!(own>0 && next>=own*1.01 && after.damage>=prior.damage) ||
          !Number.isFinite(next+after.damage)) return {passes:false,reason:'weapon comparison',name};
      fittings.push({name,change,before:prior.damage,after:after.damage,personal:next/own-1,
        original:Math.round(engine.soloReach(snapshot.world,u,snapshot.stats[id])),
        predicted:Math.round(engine.soloReach(trial.world,u,trial.stats[id]))});
      snapshot=trial;
      prior=after;
    }
    return {fitted:{...control,snapshot,base:prior.damage},loadout:JSON.stringify(key),fittings};
  };
}

function weaponAudit(engine,control,screen=false,compare=fittingComparison(engine,control)) {
  const auditors=new Map();
  return async offers=>{
    const priced=await compare(offers);
    if (!priced.fittings) return priced;
    const {fitted,loadout,fittings}=priced;
    if (screen && !auditors.has(loadout)) auditors.set(loadout,shortlistAuditor(engine,fitted));
    const result=screen ? await auditors.get(loadout)(offers) : await auditTen(engine,fitted,offers);
    return {...result,fittings};
  };
}

export async function searchWeapons(engine,control,{limit=6,spent,survivors}={}) {
  if (control.won!==6 || control.need!==16 || !control.snapshot.pool ||
      control.snapshot.world.satellite.raid.best!==6 ||
      Object.values(spent??{}).some(ledger=>Object.keys(ledger??{}).length)) return;
  const {angels}=engine.satelliteDefinition();
  const gain=(angels[16].damage-angels[15].damage)/(1+angels[15].damage);
  const rank=rows=>rankTen(control,rows,gain,limit,{},true);
  const units=Object.values(control.snapshot.world.units);
  const groups=units.map(u=>survivors
    ? [...(survivors.find(g=>g[0]?.name===u.name)??[])] : screenAlly(engine,control,u));
  if (!survivors && rankTen(control,groups.filter(g=>g.length),gain,limit).length) return;
  for (const [i,u] of units.entries()) {
    if (groups[i].some(o=>!o.loss && !o.rate && !o.attack && !o.mult)) continue;
    groups[i].push(...weaponRows(engine,control,u));
  }
  const candidates=groups.filter(g=>g.length);
  const results=await auditShortlist(candidates,rank,weaponAudit(engine,control,true));
  const value=r=>r.expected/tenTiming(control,r.offers).windows;
  const passed=results.filter(r=>r.passes && r.fittings?.length);
  const best=passed.toSorted((a,b)=>value(b)-value(a))[0];
  return {candidates:candidates.length,tested:results.length,passed:passed.length,best,results};
}

export async function scoutRematch(engine,control,spent,limit=6) {
  const gear=survivors=>searchPartyGear(engine,control,{limit,spent,survivors});
  if (expansionParty(control)) {
    const started=Date.now();
    const result=await searchTen(engine,control,{spent,limit,compareOutfits:gear});
    const direct=trimFinalChance(engine,control,result.best);
    const trim=direct || (limit>1 && Date.now()-started<240000 &&
      trimWellPair(engine,control,result.best));
    const compare=async (proposal,field)=>{
      if (!proposal) return;
      const {offers,...saving}=proposal;
      const audit=result.best.fittings?.length ? await weaponAudit(engine,control)(offers) :
        await auditTen(engine,control,offers);
      result.results.push({offers,...audit});
      result.tested++;
      if (!audit.passes) return;
      result.passed++;
      const timing=tenTiming(control,offers);
      // For a mixed bill, require an actual shorter wait and a better
      // return per window on both independent panels and their worst case.
      const better=direct ? audit.expected>=result.best.expected && timing.windows<=result.timing.windows :
        timing.windows<result.timing.windows && ['primary','independent','expected'].every(k=>
          audit[k]>=.01 && audit[k]/timing.windows>result.best[k]/result.timing.windows);
      if (better && audit.allies.find(q=>q.name===proposal.name)?.steps[0]?.lower===1) {
        result.best=result.results.at(-1);
        result.timing=timing;
        result[field]=saving;
      }
    };
    await compare(trim,'saving');
    if (!direct && limit>1 && Date.now()-started<240000)
      await compare(repairWellPair(engine,control,result,spent),'repair');
    return result;
  }
  return searchTen(engine,control,{spent,limit,
    onBlocked:survivors=>control.won===7 ? gear(survivors) :
      searchWeapons(engine,control,{limit,spent,survivors})});
}

// A scout can outlive several battles. Retain only a proposed allocation,
// then repeat the complete comparison on a fresh matched control.
export function weaponRoute(control,result) {
  const twenty=control.won===7 && control.need===20 && !control.projectedSeven;
  if ((!twenty && (control.won!==6 || control.need!==16)) || !result?.passes || !result.fittings?.length ||
      !result.offers?.some(x=>twenty?x.outfit?.length:x.weapon) || result.offers.length!==control.missing) return;
  const units=Object.values(control.snapshot.world.units);
  const owners=result.offers.map(({name})=>({id:units.find(u=>u.name===name && u.constellation>0)?.id}));
  if (!owners.every(x=>x.id)) return;
  return {won:control.won,lead:control.lead,owners,weapons:result.offers};
}

export async function reviewWeapons(engine,snapshot,samples,targets) {
  const offers=targets?.weapons,w=snapshot.world;
  const twenty=targets?.won===7;
  if ((!twenty && targets?.won!==6) || w.satellite.raid.best!==targets.won || snapshot.rateCapped!==targets.lead ||
      !Array.isArray(offers) || !offers.length || offers.length>(twenty?4:3) ||
      !offers.some(x=>twenty?x?.outfit?.length:x?.weapon) || targets.owners?.length!==offers.length || samples!==24 ||
      new Set(targets.owners.map(x=>x?.id)).size!==offers.length) return;
  const checks=[],cost={rate:0,attack:0,mult:0};
  for (const [i,row] of offers.entries()) {
    const id=targets.owners[i].id,u=w.units[id],owner=w.equipment?.byUnit[id];
    if (!id || u?.name!==row.name || !(u.constellation>0) || row.speed!==0) return;
    for (const key of Object.keys(cost)) {
      if (!Number.isSafeInteger(row[key]) || row[key]<0) return;
      cost[key]+=row[key];
    }
    if (twenty ? row.weapon || row.rate>2500 : row.outfit) return;
    const changes=twenty ? row.outfit??[] : row.weapon?[row.weapon]:[];
    if (!Array.isArray(changes) || changes.length>2 ||
        new Set(changes.map(c=>c?.slot)).size!==changes.length) return;
    for (const c of changes) {
      if (!c || c.unitId!==id || !(c.slot==='weapon' || (twenty && c.slot==='jewel')) ||
          !c.from || !c.to || c.from===c.to || owner?.equipped?.[c.slot]!==c.from || owner.pending) return;
      const current=owner.items.filter(item=>item.instanceId===c.from);
      const matches=snapshot.pool?.[id]?.filter(item=>item.instanceId===c.to);
      if (current.length!==1 || matches?.length!==1 || !safeWeapon(current[0],id,c.slot) ||
          !safeWeapon(matches[0],id,c.slot)) return;
    }
    checks.push({id,rank:u.constellation,favoriteSeconds:u.favoriteSeconds,best:w.satellite.byUnit[id]?.best??0});
  }
  if (cost.rate>(twenty?5000:4000) || cost.attack>300 || cost.mult>150) return;
  const control=await tenControl(engine,snapshot,{samples});
  if (control.missing!==offers.length) return;
  const audit=await weaponAudit(engine,control)(offers);
  const first=audit.fittings?.[0];
  if (!audit.passes || !first || !audit.fittings.every(f=>f.original>0 && f.predicted>=f.original*1.01)) return;
  const id=first.change.unitId;
  return {...first,id,rematch:{won:control.won,need:control.need,lead:control.lead,checks,expected:audit.expected,
    ...(twenty?{independent:audit.independent,change:first.change}:{}),
    members:[...engine.raidMemberIds(w.satellite)].sort(),best:w.satellite.byUnit[id]?.best??0,
    lower:Math.min(...audit.allies.flatMap(a=>a.steps.map(t=>t.lower)))}};
}
