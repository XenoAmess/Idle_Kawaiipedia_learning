import {battleHz} from './battle-clock.mjs';
import {recentEvents} from './event-log.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { median } from './rounds.mjs';
import { loadEstimator, replay, sameForecast } from './replay.mjs';
import { attach, local } from './game.mjs';
import { bind } from './renderer.mjs';

// Collect evidence only when the ordinary result has time left for the guarded native start.
export async function sealSnapshot(api,s,request) {
  if (request.action!=='start' || request.view!=='home' || s.view!=='home' || s.mode!=='normal' ||
      s.phase!=='result' || s.focused || s.paused || s.resultLeft<(request.advance?5:3) ||
      request.epoch!==s.epoch || !api.carry) return;
  const data=await api.carry();
  if (!data || data.epoch!==s.epoch || data.endTick!==s.endTick || data.last!==s.lastDamage ||
      !Number.isFinite(data.surgeReadyAt)) return;
  return {...data,stage:request.value,...(request.advance && s.nextSeal===request.value &&
    // Generated stage 23 already exceeds 2^53. Compare the same Number
    // as the game's damage >= hp check, without rounding or conversion.
    Number.isInteger(s.nextHp) && s.nextHp>0?{hp:s.nextHp}:{})};
}

// Keep a bounded local history without touching manually recorded warm-<time> files.
export function saveSealSnapshot(data,directory=local) {
  let file,oldest=Infinity;
  for (let i=0;i<24;i++) {
    const name=path.join(directory,'warm-seal-'+i+'.json');
    const stat=fs.statSync(name,{throwIfNoEntry:false});
    if (!stat) {file=name;break;}
    if (stat.mtimeMs<oldest) {oldest=stat.mtimeMs;file=name;}
  }
  fs.writeFileSync(file+'.tmp',JSON.stringify(data));
  fs.renameSync(file+'.tmp',file);
}

export function nextBattle(data,events) {
  const index=events.findIndex(e=>e.event==='round' && e.endTick===data.endTick && e.damage===data.last &&
    Math.abs(Date.parse(e.time)-data.time)<11000);
  if (index<0) return;
  let stage,dialogTime;
  for (const e of events.slice(index+1)) {
    if (Date.parse(e.time)-data.time>60000) return;
    if (e.event==='paused' && e.reason==='dialog' && stage) {
      dialogTime=Date.parse(e.time);
      continue;
    }
    if (dialogTime!==undefined && !(e.action==='start' && Math.abs(Date.parse(e.time)-dialogTime)<1000)) return;
    if (['control-change','progress-change','gear-change','roster-or-formation-change','paused',
         'attached','stopped','disconnected','excluded-round','fever-round','solo','fever','recruit','pin','equip','elixir'].includes(e.event)) return;
    if (e.event==='start' && e.success) {
      if (stage || (data.stage && (data.stage!==e.target || e.receipt?.epoch!==data.epoch ||
          !(Date.parse(e.time)>=data.time)))) return;
      stage=e.target;
    }
    if (e.event==='outcome' && e.action==='start') {
      if (stage && e.stage===stage && e.result==='observed') return {seconds:30,actual:e.damage,stage};
      return;
    }
    if (e.event==='round') {
      if (!stage && !data.stage && e.endTick-data.endTick===100) return {seconds:10,actual:e.damage};
      return;
    }
  }
}

export function initialSurge(engine,data,random,carry,measured) {
  const start=carry?data.clock:0;
  const fallback=engine.nextAbilitySurgeAt(start,random);
  if (!measured) return fallback;
  if (!carry || !Number.isFinite(data.surgeReadyAt) || data.surgeReadyAt>start+14000)
    throw new Error('No valid live surge timer');
  // Consume the same initial draw in both variants to align later random intervals.
  return data.surgeReadyAt;
}

// Only the gauge advance is proportional to elapsed time. Preserve full currentSpeed
// for stat-sharing abilities and consume whole attacks normally on the local copy.
export function frameGauge(unit,hz) {
  let value=unit.atkGauge;
  Object.defineProperty(unit,'atkGauge',{
    get:()=>value,
    set(next) {
      if (next>value) {
        const increment=unit.currentSpeed/1000;
        if (Math.abs(next-(value+increment))>1e-9) throw new Error('Unexpected gauge increment');
        value+=increment/hz;
      } else value=next;
    }
  });
}

// A projection has fixed bases, equipment and row bonuses. A new sample
// replaces activeBuffs even on reused units. Timed effects and incoming
// buffs still need a native refresh on every tick. Existing buffs can be
// rewritten in place, so neither identity nor array length is sufficient.
export function cachedStats(refresh,steadyWeapons) {
  const cache=new WeakMap();
  return (unit,base,favorite,row,clock)=>{
    const buffs=unit.activeBuffs;
    const prior=cache.get(unit);
    const signature=unit.equipmentCombat?.weaponSignature;
    if ((signature && !steadyWeapons?.has(signature.kind)) || unit.comingBuffs?.length) {
      if (prior) cache.delete(unit);
      return refresh(unit,base,favorite,row,clock);
    }
    if (prior && prior.signature===signature && prior.buffs===buffs && buffs.length===prior.values.length) {
      let i=0;
      for (;i<buffs.length;i++) {
        const b=buffs[i],v=prior.values[i];
        if ((signature && b.own==='weapon') || b.moves || !(b.expiresAt>clock) || v.type!==b.type ||
            v.value!==b.value || v.source!==b.sourceTraitType) break;
      }
      if (i===buffs.length) return prior.stats;
    }
    const stats=refresh(unit,base,favorite,row,clock);
    cache.set(unit,{signature,stats,buffs:unit.activeBuffs,values:unit.activeBuffs.map(b=>({
      type:b.type,value:b.value,source:b.sourceTraitType
    }))});
    return stats;
  };
}

// Native estimates divide each unit's accumulated damage by samples and
// seconds before summing unrounded DPS in first-damage order. Summing the
// per-tick totals first can round differently at the half-unit boundary.
export function forecastFromTotals(dealt,samples,seconds) {
  const dps={};
  let total=0;
  for (const [id,amount] of dealt) {
    const value=amount/samples/seconds;
    total+=value;
    dps[id]=Math.round(value);
  }
  return {damage:Math.round(total*seconds),dps};
}

// For carried combat use a new copy for every seed. The control follows the game's reset behavior.
export function projectCombat(engine,data,{seconds=10,samples=24,carry=true,measured=false,hz=1,byUnit=false,
                                          split=false,seedStart=0,spreadWarmup=false}={}) {
  if (![1,battleHz].includes(hz) || (engine?.frameHz!=null && engine.frameHz!==hz))
    throw new Error('Invalid replay tick rate');
  // Confirmation uses 48 distinct offsets in each half. The four
  // sample engine check must reproduce the same prefix on both paths.
  if (spreadWarmup && (carry || hz!==battleHz || seconds!==30 || !split || ![4,96].includes(samples)))
    throw new Error('Invalid row confirmation warmup');
  const minute=carry && split && seconds===60;
  if (split && seconds!==30 && !minute) throw new Error('Invalid combat split');
  if (!Number.isSafeInteger(seedStart) || seedStart<0 || !Number.isSafeInteger(seedStart+samples))
    throw new Error('Invalid replay seed offset');
  const {snapshot:{world,stats,rows},dynamic,clock}=data;
  if ((!minute && ![10,30].includes(seconds)) || !Number.isInteger(samples) || samples<1 || samples>160)
    throw new Error('Invalid combat horizon');
  const roster=Object.values(world.units);
  if (!roster.length || (carry && (!Number.isFinite(clock) || roster.some(u=>
      !Number.isFinite(dynamic?.[u.id]?.atkGauge) || !Array.isArray(dynamic[u.id].activeBuffs)))))
    throw new Error('Missing live combat data');
  const bonuses=new Map(rows);
  const relicBonuses=engine.collectionBonuses(world);
  const achievementBonuses=engine.achievementBonuses(world.achievements);
  if (Object.keys(world.asterism?.units??{}).length && !engine.asterismBonuses)
    throw new Error('Missing constellation rules for lit units');
  const template=roster.map(u=>({...u,relicBonuses,achievementBonuses,
    lightBonuses:engine.asterismBonuses?.(world,u),
    starMultiplier:engine.starStatMultiplier(world.stars,u.id),
    pinBonuses:engine.pinUnitBonuses(world.pinboard,u.id),
    satelliteDamage:engine.satelliteDamageMultiplier(world.satellite,u.id),
    equipmentCombat:engine.getEquipmentModifiers(world.equipment,u.id)}));
  // Base stats and row multipliers are fixed for this formation. Store
  // them on the private copies only. The live buffs and clock still go
  // through the same refresh on every tick and after every ability.
  const fixed=Symbol('precomputed');
  for (const u of template) u[fixed]={base:stats[u.id],
    row:bonuses.get(Math.floor(u.position/5))?.multipliers || {}};
  const update=(u,t)=>engine.refreshEquipmentStats(u,u[fixed].base,{},u[fixed].row,t);
  const results=[];
  const firstTen=[],firstThirty=[];
  const dealt=byUnit?new Map():undefined;
  const direct=hz===battleHz && engine.simulateFrame;
  const step=direct || engine.simulateCombatSecond;
  const control=carry ? null : template.map(u=>({...u}));
  for (let sample=0;sample<samples;sample++) {
    // 19 and 48 are coprime. Each step is exactly 15 game ticks.
    const warmup=carry?0:15+(spreadWarmup?(sample*19%48)*.75:0);
    engine.checkpoint?.();
    const units=control || template.map(u=>({...u,...structuredClone(dynamic[u.id])}));
    if (control) for (const u of units) Object.assign(engine.resetEquipmentSpecials(u),
      {activeBuffs:[],atkGauge:0,traitReadyAtMs:0,abilityUntilMs:0,traitPotencyBonus:0});
    if (hz!==1 && !direct && !engine.frameHz && (!control || sample===0)) for (const u of units) frameGauge(u,hz);
    const positions=new Map(units.map(u=>[u.position,u]));
    const index=seedStart+sample;
    const random=engine.seededRandom('formation:'+index);
    const start=carry?clock:0;
    const surge={readyAt:initialSurge(engine,data,random,carry,measured)};
    const dice=engine.comparisonDice(units,index);
    let damage=0;
    for (let i=1;i<=(warmup+seconds)*hz;i++) {
      const total=step(units,positions,update,random,start+i*1000/hz,surge,dice,
        i>warmup*hz?dealt:undefined);
      if (i>warmup*hz) damage+=total;
      if (split && i===(warmup+10)*hz) firstTen.push(damage);
      if (minute && i===30*hz) firstThirty.push(damage);
    }
    if (!(damage>0 && Number.isFinite(damage))) throw new Error('Invalid combat simulation');
    results.push(damage);
  }
  return {mean:Math.round(results.reduce((a,b)=>a+b,0)/samples),
    median:Math.round(median(results)),samples,seconds,carry,results,...(spreadWarmup?{spreadWarmup:true}:{}),
    ...(split?{firstTen}:{}),...(minute?{firstThirty}:{}),
    ...(byUnit?{damageByUnit:Object.fromEntries([...dealt].map(([id,total])=>[id,total/samples])),
      forecast:forecastFromTotals(dealt,samples,seconds)}:{})};
}

export async function verifyWarmControl(engine,plan,source=plan,swaps=[]) {
  const options={seconds:30,samples:24};
  const reference=await replay(engine.estimateDpsByUnit,source,{...options,swaps});
  const control=projectCombat(engine,{snapshot:plan},{...options,carry:false,byUnit:true});
  if (!sameForecast(reference,control.forecast)) throw new Error('Warm control mismatch');
}

async function capture(seconds) {
  if (!Number.isInteger(seconds) || seconds<1 || seconds>900) throw new Error('Use 1 to 900 seconds');
  const {cdp}=await attach();
  try {
    const api=await bind(cdp);
    const until=Date.now()+seconds*1000;
    let last;
    while (Date.now()<until) {
      const s=await api.read();
      if (!s.paused && !s.focused && s.view==='home' && s.phase==='result' &&
          s.mode==='normal' && !s.fever.running && s.endTick!==last) {
        const data=await api.carry();
        if (data && data.endTick===s.endTick) {
          fs.writeFileSync(path.join(local,'warm-'+data.time+'.json'),JSON.stringify(data),{flag:'wx'});
          last=data.endTick;
        }
      }
      await sleep(1600);
    }
  } finally { cdp.close(); }
}

export function frameMetrics(frame,hp,samples) {
  const metrics={frame:frame.mean,frame50:frame.median,frameHz:battleHz};
  if (samples===24) {
    const values=frame.results;
    if (!Array.isArray(values) || values.length!==24 ||
        !values.every(n=>Number.isFinite(n) && n>0))
      throw new Error('Invalid seal frame distribution');
    const sorted=values.toSorted((a,b)=>a-b);
    // Record only the extremes and middle 20 order statistics before
    // the outcome. This is a sample range, not a confidence guarantee.
    metrics.frameRange=[sorted[0],sorted[2],sorted[21],sorted[23]];
  }
  if (hp!==undefined) {
    if (!Number.isInteger(hp) || hp<=0 || frame.results?.length!==samples)
      throw new Error('Invalid seal threshold or frame samples');
    metrics.frameClears=frame.results.filter(n=>n>=hp).length;
    metrics.frameSamples=samples;
    metrics.frameHp=hp;
  }
  return metrics;
}

export async function compareCarry(engine,data,seconds,samples=24,frames=false,frameSummary,onValidated) {
  const reference=await replay(engine.estimateDpsByUnit,data.snapshot,{seconds,samples});
  const control=projectCombat(engine,data,{seconds,samples,carry:false,byUnit:true});
  if (!sameForecast(reference,control.forecast)) throw new Error('Control does not match native forecast');
  // Only a validated control can release the frame decision. The two
  // one-second models below are used exclusively for later comparison.
  let early;
  if (frames && frameSummary && onValidated) {
    early=frameMetrics(await frameSummary(),data.hp,samples);
    onValidated(early);
  }
  const live=projectCombat(engine,data,{seconds,samples});
  const timed=Number.isFinite(data.surgeReadyAt) ?
    projectCombat(engine,data,{seconds,samples,measured:true}) : undefined;
  const model={baseline:control.forecast.damage,withCarry:live.mean,withSurge:timed?.mean};
  if (!frames) return model;
  const metrics=early ?? frameMetrics(frameSummary ? await frameSummary() :
    projectCombat(engine,data,{seconds,samples,measured:true,hz:battleHz}),data.hp,samples);
  return {...model,base50:control.median,carry50:live.median,surge50:timed.median,...metrics};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  os.setPriority(0,os.constants.priority.PRIORITY_BELOW_NORMAL);
  if (process.argv[2]==='--record') await capture(Number(process.argv[3]));
  const engine=await loadEstimator({combat:true});
  const events=recentEvents(local);
  const seen=new Set();
  const frames=process.argv.includes('--frames');
  const files=fs.readdirSync(local).filter(f=>/^warm-(?:seal-)?\d+\.json$/.test(f));
  // Prefer the launch-time copy if a periodic recording captured the same result.
  files.sort((a,b)=>Number(b.startsWith('warm-seal-'))-Number(a.startsWith('warm-seal-')) || a.localeCompare(b));
  for (const file of files) {
    const data=JSON.parse(fs.readFileSync(path.join(local,file)));
    if ((frames || process.argv.includes('--timers')) && !Number.isFinite(data.surgeReadyAt)) continue;
    const outcome=nextBattle(data,events);
    const key=data.endTick+'/'+data.last;
    if (!outcome || seen.has(key)) continue;
    seen.add(key);
    const model=await compareCarry(engine,data,outcome.seconds,24,frames);
    console.log(JSON.stringify({tick:data.endTick,previous:data.last,...outcome,...model}));
  }
}
