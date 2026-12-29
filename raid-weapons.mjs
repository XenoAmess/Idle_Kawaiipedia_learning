// Pure planning. Compare an ordinary Q6 weapon before buying any new
// qualifications. The scout must start over after every real change.
import {changeGear,replay} from './replay.mjs';
import {auditTen} from './raid-audit.mjs';
import {screenAlly,rankTen,tenTiming,auditShortlist} from './raid-search.mjs';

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
function weaponAudit(engine,control) {
  const cache=new Map();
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
    const result=await auditTen(engine,{...control,snapshot,base:prior.damage},offers);
    return {...result,fittings};
  };
}

export async function searchWeapons(engine,control,{limit=6,spent}={}) {
  if (control.won!==6 || control.need!==16 || !control.snapshot.pool ||
      control.snapshot.world.satellite.raid.best!==6 ||
      Object.values(spent??{}).some(ledger=>Object.keys(ledger??{}).length)) return;
  const {angels}=engine.satelliteDefinition();
  const gain=(angels[16].damage-angels[15].damage)/(1+angels[15].damage);
  const rank=rows=>rankTen(control,rows,gain,limit);
  const units=Object.values(control.snapshot.world.units);
  const groups=units.map(u=>screenAlly(engine,control,u));
  if (rank(groups.filter(g=>g.length)).length) return;
  for (const [i,u] of units.entries()) groups[i].push(...weaponRows(engine,control,u));
  const candidates=groups.filter(g=>g.length);
  const results=await auditShortlist(candidates,rank,weaponAudit(engine,control));
  const value=r=>r.expected/tenTiming(control,r.offers).windows;
  const passed=results.filter(r=>r.passes && r.fittings?.length);
  const best=passed.toSorted((a,b)=>value(b)-value(a))[0];
  return {candidates:candidates.length,tested:results.length,passed:passed.length,best,results};
}
