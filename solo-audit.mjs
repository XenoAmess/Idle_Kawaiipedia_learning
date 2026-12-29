import {recentEvents} from './event-log.mjs';
import {battleHz,soloStartMs} from './battle-clock.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {local} from './game.mjs';
import {median} from './rounds.mjs';
import {loadEstimator,replay,sameForecast} from './replay.mjs';
import {auditFarm} from './seal-economy.mjs';

export function soloCost(events) {
  const {normal}=auditFarm(events);
  const gaps=[];
  let prev;
  for (const [i,b] of events.entries()) {
    if (!['round','excluded-round','fever-round'].includes(b.event)) continue;
    const a=events[prev];
    const actions=events.slice((prev ?? -1)+1,i);
    prev=i;
    if (a?.event!=='round' || b.event!=='round' || ![300,301].includes(b.endTick-a.endTick)) continue;
    if (actions.some(e=>['control-change','attached','disconnected','stopped','paused','start','invite','fever'].includes(e.event))) continue;
    const starts=actions.filter(e=>e.event==='solo' && e.success);
    const ends=actions.filter(e=>e.event==='outcome' && e.action==='solo');
    const [start]=starts,[end]=ends;
    if (starts.length!==1 || ends.length!==1 || !start.target || end.result!=='observed' ||
        start.target!==end.target || end.id!==start.target || actions.indexOf(start)>=actions.indexOf(end)) continue;
    const times=[a,start,end,b].map(e=>Date.parse(e.time));
    if (times.every((t,j)=>Number.isFinite(t) && (!j || t>times[j-1]))) gaps.push((times[3]-times[0])/1000);
  }
  const gap=median(gaps);
  return {normal,observed:gaps.length,gap,cost:normal>0 && gap>normal ? gap-normal : null};
}

export function soloTrials(engine,snapshot,unit,{samples=512,step=1/battleHz,cost,seedStart=0,periodMs}={}) {
  if (!Number.isSafeInteger(seedStart) || seedStart<0 || !Number.isSafeInteger(samples+seedStart) || samples<2 || samples%2 || !(step>0 && Number.isFinite(step)))
    throw new Error('Expected two equal sample groups and a positive time step');
  const {world,stats,reference}=snapshot;
  const {angels,base,duration}=engine.satelliteDefinition();
  const entry=world.satellite?.byUnit?.[unit.id];
  const best=entry?.best ?? 0;
  if ((entry?.equipped ?? 0)!==best || best>=base || !(reference.dps[unit.id]>0)) return;
  const share=30*reference.dps[unit.id]/reference.damage;
  const bonus=tier=>tier ? angels[tier-1].damage : 0;
  const old=bonus(best);
  const need=angels[best].total,goal=angels[base-1].total;
  const native=Math.round(engine.soloReach(world,unit,stats[unit.id]));
  const halves=[0,0],clears=[0,0],damages=[];
  const phases=new Map();
  let sum=0;
  for (let i=0;i<samples;i++) {
    const rng=engine.seededRandom('audit:solo:'+(seedStart+i));
    const startMs=soloStartMs(seedStart+i);
    const damage=engine.soloFight(world,unit,stats[unit.id],rng,{seconds:duration,goal,step,startMs});
    if (!Number.isFinite(damage) || damage<0) throw new Error('Invalid solo damage');
    damages.push(damage);
    const tier=engine.satelliteProgress(damage).defeated;
    if (periodMs) {
      const phase=startMs%periodMs;
      const row=phases.get(phase)??{phase,total:0,clears:0};
      row.total++;
      if (tier>=base) row.clears++;
      phases.set(phase,row);
    }
    if (tier>=base) clears[i<samples/2 ? 0 : 1]++;
    if (tier<=best) continue;
    halves[i<samples/2 ? 0 : 1]++;
    sum+=share*(bonus(Math.min(tier,base))-old)/(1+old);
  }
  const gain=sum/samples;
  return {name:unit.name,best,need,share,native,median:Math.round(median(damages)),
    ...(periodMs?{phases:[...phases.values()]}:{}),
    max:Math.round(Math.max(...damages)),samples,halves,clears,hits:halves[0]+halves[1],
    gain,paybackSeconds:gain>0 && cost>0 ? Math.round(cost/gain) : null};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  os.setPriority(0,os.constants.priority.PRIORITY_BELOW_NORMAL);
  const s=JSON.parse(fs.readFileSync(path.join(local,'combat.json'),'utf8'));
  const engine=await loadEstimator({solo:true});
  if (!s.reference || !sameForecast(s.reference,await replay(engine.estimateDpsByUnit,s)))
    throw new Error('Verify the combat snapshot before estimating solo odds');
  const timing=soloCost(recentEvents(local));
  const units=Object.values(s.world.units).sort((a,b)=>s.reference.dps[b.id]-s.reference.dps[a.id]);
  const top=process.argv[2] ? units.filter(u=>u.name===process.argv[2]) : units.slice(0,24);
  if (!top.length) throw new Error('Unknown unit');
  const trials=top.map(u=>soloTrials(engine,s,u,timing)).filter(Boolean).sort((a,b)=>b.gain-a.gain);
  console.log(JSON.stringify({roster:units.length,timing,trials},null,2));
}
