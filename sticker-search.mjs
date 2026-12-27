import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';
import {attach,local,profile} from './game.mjs';
import {bind} from './renderer.mjs';
import {withPilotLock} from './worker-lock.mjs';
import {loadEstimator,replay,sameForecast} from './replay.mjs';
import {nextSlot} from './board-layout.mjs';

// This is a one-off decision, never a loop that could re-enable a
// player's cancelled search. Discard the measurement on a control change.
const report=path.join(local,'sticker-search.json');
export function eligible(s,plan,pid,now) {
  const {id,name,epoch,revision,time}=plan;
  const c=s.collection;
  return plan.pid===pid && now>=time && now-time<600000 && !s.focused && !s.paused &&
    s.epoch===epoch && !s.skillActive && !s.fever.running && !s.fever.ready && s.view==='home' &&
    s.mode==='normal' && !s.invites.length && c?.search===null && c.revision===revision &&
    c.hunt.length===1 && c.hunt[0]===name && c.mounted['pin/'+id]>0 &&
    s.formation===plan.formation && plan.gains.some(g=>g.short>0 && g.long>0 &&
      c.boards.some(b=>b.board===g.board && b.sticker>0));
}

async function preview(name) {
  os.setPriority(0,os.constants.priority.PRIORITY_BELOW_NORMAL);
  const {cdp,pid}=await attach();
  try {
    const api=await bind(cdp);
    const first=await api.read();
    const data=await api.capture();
    if (!data || first.paused || first.focused || first.collection?.search!==null ||
        first.collection.hunt.length!==1 || first.collection.hunt[0]!==name)
      throw new Error('Check the current equipment target');
    const unit=Object.values(data.world.units).find(u=>u.name===name);
    if (!unit || !data.world.pinboard.pins[unit.id] || data.world.pinboard.stickers[unit.id])
      throw new Error('Need a collected pin and an uncollected sticker');
    const sim=await api.simulate([],40);
    if (!sim || sim.epoch!==first.epoch || JSON.stringify(data)!==JSON.stringify(await api.capture()))
      throw new Error('Interrupted native comparison');
    const reference={damage:sim.damage,dps:Object.fromEntries(sim.units.map(u=>[u.id,u.dps]))};
    const estimate=await loadEstimator();
    if (!sameForecast(reference,await replay(estimate,data))) throw new Error('Replay mismatch');
    const layouts=JSON.parse(fs.readFileSync(path.join(local,'pins.json'),'utf8')).layouts;
    const plan={pid,time:Date.now(),id:unit.id,name,epoch:first.epoch,formation:first.formation,
      revision:first.collection.revision,gains:[]};
    const controls=await Promise.all([10,30].map(seconds=>replay(estimate,data,{seconds,samples:80})));
    for (const b of first.collection.boards) {
      if (!b.sticker) continue;
      const spot=nextSlot(layouts[b.board] || [],b.placed,'sticker');
      if (!spot || spot.overlap) continue;
      const copy=structuredClone(data);
      copy.world.pinboard.placed.push({board:b.board,unitId:unit.id,kind:'sticker'});
      copy.world.pinboard.revision++;
      const [short,long]=await Promise.all([10,30].map(async (seconds,i)=>
        (await replay(estimate,copy,{seconds,samples:80})).damage/controls[i].damage-1));
      plan.gains.push({board:b.board,slot:spot.slot,short,long});
    }
    if (!eligible(await api.read(),plan,pid,Date.now())) throw new Error('Search not supported by current evidence');
    fs.writeFileSync(report,JSON.stringify(plan));
    console.log(plan.gains);
  } finally {cdp.close();}
}

async function start() {
  const plan=JSON.parse(fs.readFileSync(report,'utf8'));
  const {id,epoch}=plan;
  const {cdp,pid}=await attach();
  try {
    const api=await bind(cdp);
    for (let i=0;i<50;i++) {
      const s=await api.read();
      if (!eligible(s,plan,pid,Date.now()) || fs.existsSync(path.join(local,'stop')))
        throw new Error('No uninterrupted search window');
      if (s.phase==='result' && s.resultLeft>=4) {
        fs.renameSync(report,report+'.attempted');
        const result=await api.selectSearch({id,kind:'sticker',epoch,endTick:s.endTick});
        const {search}= (await api.read()).collection;
        if (!result?.verified || search?.id!==id || search.kind!=='sticker')
          throw new Error('No confirmed change, inspect search status');
        console.log(search);
        return;
      }
      await sleep(400);
    }
    throw new Error('No settlement');
  } finally {cdp.close();}
}

// Expected target victories to obtain both drops. The second object can
// drop naturally throughout the first search, before its own guarantee.
export function expectedPairWins(first,second,cap=600) {
  if (![first,second].every(p=>Number.isFinite(p) && p>=0 && p<=1) ||
      !Number.isInteger(cap) || cap<1 || cap>600) throw new Error('Invalid collection probabilities');
  const additional=second===0?cap:-Math.expm1(cap*Math.log1p(-second))/second;
  let total=0;
  for (let t=1;t<=cap;t++) {
    const probability=(1-first)**(t-1)*(t===cap?1:first);
    total+=probability*(t+(1-second)**t*additional);
  }
  return total;
}

async function completeSet(name,kind,epoch) {
  if (!name || !['sacrament','relic'].includes(kind) || !Number.isSafeInteger(epoch))
    throw new Error('Specify the audited favorite, missing item and control epoch');
  const {cdp}=await attach();
  try {
    const api=await bind(cdp);
    for (let i=0;i<50;i++) {
      const s=await api.read();
      const c=s.collection;
      if (s.epoch!==epoch || s.paused || s.focused || s.skillActive || s.invites.length ||
          s.fever.running || s.fever.ready || s.mode!=='normal' || s.view!=='home' ||
          c?.search!==null || c.star!==name || c.hunt.length!==1 || c.hunt[0]!==name ||
          fs.existsSync(path.join(local,'stop'))) throw new Error('Search interrupted');
      if (s.phase==='result' && s.resultLeft>=4) {
        const id=c.starId;
        const result=await api.selectSearch({id,kind,epoch,endTick:s.endTick});
        const search=(await api.read()).collection?.search;
        if (!result?.verified || search?.id!==id || search.kind!==kind)
          throw new Error('Unconfirmed search, inspect the current target before retrying');
        console.log(search);
        return;
      }
      await sleep(400);
    }
    throw new Error('No settlement');
  } finally { cdp.close(); }
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  if (process.argv[2]==='preview') await preview(process.argv[3]);
  else if (process.argv[2]==='apply') await withPilotLock(local,profile,start);
  else if (process.argv[2]==='set' && process.argv.length===6)
    await withPilotLock(local,profile,()=>completeSet(process.argv[3],process.argv[4],Number(process.argv[5])));
  else throw new Error('Use preview NAME, apply or set NAME KIND EPOCH');
}
