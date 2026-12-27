import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { attach,local,profile } from './game.mjs';
import { bind } from './renderer.mjs';
import { withPilotLock } from './worker-lock.mjs';

function safe(s,epoch) {
  return !s.paused && !s.focused && s.view==='home' && s.epoch===epoch && s.mode==='normal' &&
    !s.skillActive && !s.fever.running && !s.fever.ready && s.fever.charge<1780 && !s.invites.length;
}

function check(s,first,positions) {
  if (!safe(s,first.epoch) || s.phase!=='result' || s.resultLeft<1.2 ||
      ['levels','equipped','progress','endTick','roster'].some(k=>s[k]!==first[k]) ||
      !Object.entries(positions).every(([id,pos])=>s.positions[id]===pos))
    throw new Error('Trial interrupted. Check recorded positions before continuing.');
}

export async function preview(api,first,names,prior=[]) {
  if (![4,6,8].includes(names.length) || new Set(names).size!==names.length)
    throw new Error('Expected two to four distinct pairs');
  const control=await api.simulate([],80,null,null,30,null,first.favoriteTimes);
  if (!control || control.epoch!==first.epoch) throw new Error('Interrupted');
  const units=names.map(name=>{
    const found=control.units.filter(u=>u.name===name);
    if (found.length!==1 || prior.some(p=>p.id===found[0].id)) throw new Error('Unknown, ambiguous or protected unit '+name);
    const {id,pos}=found[0];
    if (first.positions[id]!==pos) throw new Error('Position changed');
    return {id,pos,name};
  });
  const pairs=[];
  for (let i=0;i<units.length;i+=2) pairs.push(units.slice(i,i+2));
  const swaps=pairs.map(pair=>pair.map(u=>u.id));
  const changed=await api.simulate(swaps,80,null,null,30,null,first.favoriteTimes);
  const short=await api.simulate([],40,null,null,10,null,first.favoriteTimes);
  const test=await api.simulate(swaps,40,null,null,10,null,first.favoriteTimes);
  check(await api.read(),first,first.positions);
  if (![changed,short,test].every(r=>r && r.epoch===first.epoch && r.damage>0) ||
      !(changed.damage>=control.damage*1.15 && test.damage>=short.damage*1.10))
    throw new Error('Insufficient or interrupted 30s or 10s forecast');
  return {time:new Date().toISOString(),pairs,roster:first.roster,levels:first.levels,
    full:[control.damage,changed.damage],short:[short.damage,test.damage],applied:0};
}

export async function applyGroup(api,first,record,undo,persist,stopped=()=>false) {
  const {pairs}=record;
  if (record.pending) throw new Error('Unknown previous swap outcome. Inspect actual positions first.');
  const positions={...first.positions};
  for (const [i,pair] of pairs.entries()) {
    if (!pair.every((u,j)=>u.pos===positions[pair[i<record.applied ? 1-j : j].id]))
      throw new Error('A trial position changed. Preserve the new layout.');
  }
  while (undo ? record.applied>0 : record.applied<pairs.length) {
    const i=undo ? record.applied-1 : record.applied;
    const pair=pairs[i].map(u=>({...u,pos:positions[u.id]}));
    const s=await api.read();
    check(s,first,positions);
    if (stopped()) throw new Error('Stopped');
    const {levels,formation,progress,equipped,endTick}=s;
    record.pending={index:i,undo};
    persist(record);
    const ok=await api.swap(pair,s.epoch,{levels,formation,progress,equipped,endTick});
    if (!ok) throw new Error('Swap unconfirmed. Inspect recorded pair before retrying.');
    const [a,b]=pair;
    positions[a.id]=b.pos;
    positions[b.id]=a.pos;
    record.applied+=undo?-1:1;
    delete record.pending;
    persist(record);
  }
  check(await api.read(),first,positions);
}

export function groupHistory(directory,action,positions) {
  const index=name=>Number(/^formation-group(?:-(\d+))?\.json$/.exec(name)?.[1] || 1);
  const files=fs.readdirSync(directory).filter(n=>/^formation-group(?:-\d+)?\.json$/.test(n))
    .sort((a,b)=>index(a)-index(b));
  const needExisting=action==='append' || action==='undo';
  if (files.some((n,i)=>index(n)!==i+1) || needExisting!==(files.length>0))
    throw new Error('Check active groups. Append a disjoint group or undo the newest first.');
  if (action==='undo') return {backup:path.join(directory,files.at(-1)),protectedUnits:[]};
  const protectedUnits=[];
  for (const file of files) {
    const record=JSON.parse(fs.readFileSync(path.join(directory,file)));
    if (record.pending || record.applied!==record.pairs.length || record.pairs.some(pair=>
        pair.some((u,j)=>positions[u.id]!==pair[1-j].pos)))
      throw new Error('Earlier group is incomplete or has changed. Preserve the live layout.');
    protectedUnits.push(...record.pairs.flat());
  }
  const suffix=files.length?'-'+(files.length+1):'';
  return {backup:path.join(directory,'formation-group'+suffix+'.json'),protectedUnits};
}

async function trial(api,args) {
  const single=path.join(local,'formation-trial.json');
  const undo=args.length===1 && args[0]==='undo';
  const append=args[0]==='--append';
  const {epoch,positions}=await api.read();
  const {backup,protectedUnits}=groupHistory(local,undo?'undo':append?'append':'new',positions);
  const prior=fs.existsSync(single)?JSON.parse(fs.readFileSync(single)).pair:[];
  prior.push(...protectedUnits);
  const stopped=()=>fs.existsSync(path.join(local,'stop'));
  const persist=record=>{
    fs.writeFileSync(backup+'.tmp',JSON.stringify(record,null,2));
    fs.renameSync(backup+'.tmp',backup);
  };
  for (let i=0;i<58;i++) {
    const s=await api.read();
    if (stopped() || !safe(s,epoch)) throw new Error('Game busy or control changed');
    if (s.phase==='result' && s.resultLeft>=8) {
      const record=undo?JSON.parse(fs.readFileSync(backup)):await preview(api,s,append?args.slice(1):args,prior);
      await applyGroup(api,s,record,undo,persist,stopped);
      if (undo) fs.renameSync(backup,backup+'.restored-'+Date.now());
      console.log(JSON.stringify(record));
      return;
    }
    await sleep(400);
  }
  throw new Error('No safe settlement');
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  await withPilotLock(local,profile,async()=>{
    const {cdp}=await attach();
    try { await trial(await bind(cdp),process.argv.slice(2)); }
    finally { cdp.close(); }
  });
}
