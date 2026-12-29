import {pathToFileURL} from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {archive} from './archive.mjs';
import {local} from './game.mjs';
import {loadEstimator,replay} from './replay.mjs';

export function permanentStats(u) {
  const x=u.permanentItemUses;
  return {attack:(u.baseAttack+x.attack_up*100)*(1+100*((u.constellation-1)/998)),
    speed:u.baseSpeed+x.speed_up,critMult:u.baseCritMult+x.crit_mult_up/100,
    critRate:Math.min(100,u.baseCritRate+x.crit_rate_up/50)};
}

// Counterfactual only. No renderer handles, unit mutations or saves.
export function scenario(snapshot,id,change) {
  const {world}=snapshot,original=world.units[id];
  const u={...original,permanentItemUses:{...original.permanentItemUses}};
  for (const [k,n] of Object.entries(permanentStats(u)))
    if (!Number.isFinite(n) || !Number.isFinite(snapshot.stats[id][k]) || Math.abs(n-snapshot.stats[id][k])>1e-10*n)
      throw new Error('Unrecognized base stat '+k);
  const z=change.zenith;
  let stars=world.stars;
  if (z) {
    if (!['attack','speed','critRate','critMult','ability'].every(k=>Number.isFinite(z[k]) && z[k]>=0))
      throw new Error('Incomplete Zenith table');
    Object.assign(u,{baseAttack:z.attack,baseSpeed:z.speed,baseCritRate:z.critRate,baseCritMult:z.critMult});
    if (u.trait) u.trait={...u.trait,value:z.ability};
    u.permanentItemUses.crit_rate_up=Math.min(u.permanentItemUses.crit_rate_up,
      Math.max(0,Math.ceil(+((100-z.critRate)*50).toFixed(6))));
  }
  if (change.stars) {
    const row=stars.byUnit[id];
    stars={...stars,byUnit:{...stars.byUnit,[id]:{...row,count:Math.min(200,row.count+change.stars)}}};
  }
  if (change.packs) for (const k of ['attack_up','crit_mult_up']) u.permanentItemUses[k]+=50*change.packs;
  if (change.level) u.constellation=change.level;
  if (change.hours) u.favoriteSeconds+=3600*change.hours;
  return {...snapshot,world:{...world,stars,units:{...world.units,[id]:u}},
    stats:{...snapshot.stats,[id]:permanentStats(u)}};
}

export async function researchGrowth(snapshot,rare=1) {
  const a=archive();
  let table;
  try { table=JSON.parse(a.get('data/zenith.json')).units; } finally { a.close(); }
  const estimate=await loadEstimator();
  const price=async (m,samples)=>replay(estimate,m,{samples});
  if (snapshot.reference && (await price(snapshot,40)).damage!==snapshot.reference.damage)
    throw new Error('Stale native baseline');
  const control=await price(snapshot,24);
  const [id]=Object.entries(control.dps).sort((a,b)=>b[1]-a[1])[0];
  const units=snapshot.world.units;
  const gain=async (id,change)=> (await price(scenario(snapshot,id,change),24)).damage/control.damage-1;
  const growth={};
  for (const [key,change] of Object.entries({oneStar:{stars:1},favoriteDay:{hours:24},tenPacks:{packs:10},
      levelCap:{level:999},starCap:{stars:200},bothCaps:{level:999,stars:200},futureZenith:{zenith:table[id]}}))
    growth[key]=await gain(id,change);
  const screen=await price(snapshot,8);
  const candidates=[];
  for (const u of Object.values(units)) {
    const z=table[u.id];
    if (u.rare!==rare || !z || z.attack===u.baseAttack) continue;
    const preview=await price(scenario(snapshot,u.id,{zenith:z}),8);
    candidates.push({id:u.id,name:u.name,screen:preview.damage/screen.damage-1});
  }
  const top=candidates.sort((a,b)=>b.screen-a.screen).slice(0,5);
  for (const c of top) c.gain=await gain(c.id,{zenith:table[c.id]});
  return {carry:units[id].name,baseline:control.damage,growth,rare,screened:candidates.length,
    top:top.sort((a,b)=>b.gain-a.gain)};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  os.setPriority(0,os.constants.priority.PRIORITY_BELOW_NORMAL);
  const file=process.argv[2]||'row-review-snapshot';
  if (!/^[a-z0-9-]+$/.test(file)) throw new Error('Expected local snapshot name');
  const data=JSON.parse(fs.readFileSync(path.join(local,file+'.json'),'utf8'));
  console.log(JSON.stringify(await researchGrowth(data.snapshot??data,Number(process.argv[3]||1)),null,2));
}
