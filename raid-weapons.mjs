// Pure planning. Compare an ordinary Q6 weapon before buying any new
// qualifications. The scout must start over after every real change.
import {changeGear,replay} from './replay.mjs';
import {auditTen,shortlistAuditor,tenControl} from './raid-audit.mjs';
import {screenAlly,rankTen,tenTiming,auditShortlist,searchTen} from './raid-search.mjs';

function safeWeapon(item,id) {
  return item?.instanceId && item.ownerUnitId===id && item.slot==='weapon' && item.quality===6 &&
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

// Reprice the party against the same equipment on both sides. Every
// intermediate state also has to improve the owner's ordinary output.
function weaponAudit(engine,control,screen=false) {
  const cache=new Map(),auditors=new Map();
  return async offers=>{
    let snapshot=control.snapshot,prior=snapshot.reference;
    const fittings=[],key=[];
    for (const {name,weapon} of offers) {
      if (!weapon) continue;
      const id=weapon.unitId,u=snapshot.world.units[id];
      key.push([id,weapon.to]);
      const prefix=JSON.stringify(key);
      const trial=changeGear(snapshot,weapon);
      if (!cache.has(prefix)) cache.set(prefix,await replay(engine.estimateDpsByUnit,trial,
        {samples:control.samples,seconds:30}));
      const after=cache.get(prefix),own=prior.dps[id],next=after.dps[id];
      if (!(own>0 && next>=own*1.01 && after.damage>=prior.damage) ||
          !Number.isFinite(next+after.damage)) return {passes:false,reason:'weapon comparison',name};
      fittings.push({name,change:weapon,before:prior.damage,after:after.damage,personal:next/own-1,
        original:Math.round(engine.soloReach(snapshot.world,u,snapshot.stats[id])),
        predicted:Math.round(engine.soloReach(trial.world,u,trial.stats[id]))});
      snapshot=trial;
      prior=after;
    }
    const fitted={...control,snapshot,base:prior.damage};
    const loadout=JSON.stringify(key);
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

export function scoutRematch(engine,control,spent,limit=6) {
  return searchTen(engine,control,{spent,limit,
    onBlocked:survivors=>searchWeapons(engine,control,{limit,spent,survivors})});
}

// A scout can outlive several battles. Retain only a proposed allocation,
// then repeat the complete comparison on a fresh matched control.
export function weaponRoute(control,result) {
  if (control.won!==6 || control.need!==16 || !result?.passes || !result.fittings?.length ||
      !result.offers?.some(x=>x.weapon) || result.offers.length!==control.missing) return;
  const units=Object.values(control.snapshot.world.units);
  const owners=result.offers.map(({name})=>({id:units.find(u=>u.name===name && u.constellation>0)?.id}));
  if (!owners.every(x=>x.id)) return;
  return {won:6,lead:control.lead,owners,weapons:result.offers};
}

export async function reviewWeapons(engine,snapshot,samples,targets) {
  const offers=targets?.weapons,w=snapshot.world;
  if (w.satellite.raid.best!==6 || targets?.won!==6 || snapshot.rateCapped!==targets.lead ||
      !Array.isArray(offers) || !offers.length || offers.length>3 ||
      !offers.some(x=>x.weapon) || targets.owners?.length!==offers.length || samples!==24) return;
  const checks=[],cost={rate:0,attack:0,mult:0};
  for (const [i,row] of offers.entries()) {
    const id=targets.owners[i].id,u=w.units[id],owner=w.equipment?.byUnit[id];
    if (!id || u?.name!==row.name || !(u.constellation>0) || row.speed!==0) return;
    for (const key of Object.keys(cost)) {
      if (!Number.isSafeInteger(row[key]) || row[key]<0) return;
      cost[key]+=row[key];
    }
    const c=row.weapon;
    if (c) {
      const matches=snapshot.pool?.[id]?.filter(item=>item.instanceId===c.to);
      if (c.unitId!==id || c.slot!=='weapon' || !c.from || c.from===c.to ||
          owner?.equipped.weapon!==c.from || owner.pending || matches?.length!==1 ||
          !safeWeapon(owner.items.find(item=>item.instanceId===c.from),id) ||
          !safeWeapon(matches[0],id)) return;
    }
    checks.push({id,rank:u.constellation,favoriteSeconds:u.favoriteSeconds,best:w.satellite.byUnit[id]?.best??0});
  }
  if (cost.rate>4000 || cost.attack>300 || cost.mult>150) return;
  const control=await tenControl(engine,snapshot,{samples});
  if (control.missing!==offers.length) return;
  const audit=await weaponAudit(engine,control)(offers);
  const first=audit.fittings?.[0];
  if (!audit.passes || !first || !(first.predicted>=first.original*1.01 && first.original>0)) return;
  const id=first.change.unitId;
  return {...first,id,rematch:{won:6,need:16,lead:control.lead,checks,expected:audit.expected,
    members:[...engine.raidMemberIds(w.satellite)].sort(),best:w.satellite.byUnit[id]?.best??0,
    lower:Math.min(...audit.allies.flatMap(a=>a.steps.map(t=>t.lower)))}};
}
