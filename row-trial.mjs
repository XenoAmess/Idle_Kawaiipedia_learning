import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';
import {attach,local,profile} from './game.mjs';
import {bind} from './renderer.mjs';
import {hasFrameSignal,rowVariant} from './row-audit.mjs';
import {sameForecast} from './replay.mjs';
import {withReplayWorkers} from './replay-worker.mjs';
import {withPilotLock} from './worker-lock.mjs';

// Keep each application separately. Undo only the most recent change, since
// one of its members may have been moved in a previous formation.
export function trialFile(directory,undo=false) {
  const file=i=>path.join(directory,i===1?'row-trial.json':'row-trial-'+i+'.json');
  const n=fs.readdirSync(directory).filter(f=>/^row-trial(?:-\d+)?\.json$/.test(f)).length;
  if (!n && undo) throw new Error('No row trial to restore');
  for (let i=1;i<=n;i++) {
    const record=JSON.parse(fs.readFileSync(file(i),'utf8'));
    if (record.pending || !record.apply?.verified) throw new Error('Check prior trial');
  }
  return file(undo?n:n+1);
}
const save=(file,record)=>{
  fs.writeFileSync(file+'.tmp',JSON.stringify(record,null,2));
  fs.renameSync(file+'.tmp',file);
};
function safe(s,epoch) {
  return !s.paused && !s.focused && s.epoch===epoch && !s.skillActive && s.mode==='normal' &&
    s.view==='home' && !s.fever.running && !s.fever.ready && s.fever.charge<1750 && !s.invites.length;
}

// A comparison stays valid only within the same uninterrupted control
// period. Check even members outside the proposed swaps and their identities.
export function matchesReview(s,record) {
  const g=record.guard;
  return Number.isSafeInteger(g?.epoch) && g.epoch===s.epoch &&
    typeof g.formation==='string' && g.formation===s.formation &&
    !!g.positions && !!s.positions && Object.keys(g.positions).length===s.roster &&
    Object.keys(s.positions).length===s.roster &&
    Object.entries(g.positions).every(([id,pos])=>s.positions[id]===pos);
}

// A multi-pair support change has no extra row as a safety margin.
// Require the exact final layout, other members and control period to
// agree across two captures, with disjoint independent replay seeds.
function matchingAudits(record,other) {
  const n=record.before?.length;
  const valid=r=>r?.eligible===true && Number.isSafeInteger(r.to) && r.to>=r.from && Number.isSafeInteger(r.from) &&
    Number.isSafeInteger(r.guard?.epoch) && !!r.guard.formation && !!r.guard.positions &&
    r.before?.length===n && r.after?.length===n &&
    Number.isSafeInteger(r.holdout?.seedStart) && r.holdout.seedStart>=260 &&
    Number.isInteger(r.holdout.samples) && r.holdout.samples>=96 && r.holdout.samples<=160 &&
    r.holdout.samples%2===0 && Number.isSafeInteger(r.holdout.seedStart+r.holdout.samples) &&
    r.native?.length===4 && [[30,40],[10,160],[30,160],[60,160]].every(([seconds,samples],i)=>{
      const g=r.native[i];
      return g?.seconds===seconds && g.samples===samples && Number.isFinite(g.gain) && g.gain>0;
    }) && hasFrameSignal(r.frames) && r.frames.every(h=>
      h?.samples===r.holdout.samples && Number.isInteger(h.wins) && h.wins>h.samples/2 && h.wins<=h.samples &&
      Number.isFinite(h.gain) && Number.isFinite(h.standardError) && h.standardError>=0 && h.gain>2*h.standardError &&
      Array.isArray(h.halves) && h.halves.length===2 && h.halves.every(x=>Number.isFinite(x) && x>0));
  if (!valid(record) || !valid(other) || record.from!==other.from || record.to!==other.to ||
      !(Date.parse(record.time)>Date.parse(other.time)) ||
      ['before','after','guard'].some(k=>JSON.stringify(record[k])!==JSON.stringify(other[k]))) return;
  const [a,b]=[record.holdout,other.holdout].sort((x,y)=>x.seedStart-y.seedStart);
  return a.seedStart+a.samples<=b.seedStart;
}

export function confirmedPairs(record,other) {
  const n=record.before?.length;
  if (record.from!==record.to || ![4,6,8].includes(n) || !matchingAudits(record,other)) return;
  const moves=new Map(record.after.map(u=>[u.id,u.position]));
  const owners=new Map(record.before.map(u=>[u.position,u.id]));
  if (moves.size!==n || owners.size!==n || new Set(owners.values()).size!==n) return;
  if (record.before.every(u=>moves.get(u.id)!==u.position &&
      moves.get(owners.get(moves.get(u.id)))===u.position)) return n/2;
}

// One reciprocal exchange plus stationary switches on a single active
// row. The renderer verifies the original and proposed native bonuses.
export function confirmedConversion(record,other) {
  const n=record.before?.length;
  if (record.from!==record.to || !(n>=3 && n<=6) || !matchingAudits(record,other)) return;
  const before=record.before,after=new Map(record.after.map(u=>[u.id,u]));
  if (after.size!==n || new Set(before.map(u=>u.id)).size!==n ||
      new Set(before.map(u=>u.position)).size!==n ||
      !before.every(u=>after.has(u.id) && record.guard.positions[u.id]===u.position)) return;
  const changed=before.filter(u=>after.get(u.id).position===u.position);
  const moves=before.filter(u=>!changed.includes(u));
  if (moves.length!==2 || !moves.every((u,i)=>after.get(u.id).position===moves[1-i].position)) return;
  const row=Math.floor(changed[0].position/5), from=changed[0].element, to=after.get(changed[0].id).element;
  const onRow=u=>Math.floor(u.position/5)===row;
  if (!['fire','water','wind','dark'].includes(from) || !['fire','water','wind','dark'].includes(to) ||
      from===to || !changed.every(u=>onRow(u) && u.element===from && after.get(u.id).element===to) ||
      moves.filter(onRow).length!==1 || !moves.every(u=>onRow(u) ?
        u.element===from && after.get(u.id).element===from : [to,'light'].includes(after.get(u.id).element))) return;
  return {row,from,to};
}

// An invitation that becomes usable during native forecasts invalidates
// the comparison. Leave the entire settlement available for recruiting.
export function invitationDue(s) {
  const untilResult=s.phase==='battle' ? s.battleLeft : 0;
  return !!s.waiting?.some(([,seconds])=>seconds<=untilResult+8);
}

export async function liveComparison(api,first,before,after) {
  if (invitationDue(first)) throw new Error('Upcoming invitation');
  const gains=[];
  for (const [seconds,samples] of [[10,40],[30,80],[60,40]]) {
    const base=await api.previewRows(null,samples,seconds,first.favoriteTimes);
    if (!base || base.epoch!==first.epoch || !before.every(u=>base.units.some(v=>
      u.id===v.id && v.pos===u.position && v.element===u.element))) throw new Error('Original layout changed');
    const proposed=await api.previewRows(after,samples,seconds,first.favoriteTimes);
    const s=await api.read();
    if (!proposed || proposed.epoch!==first.epoch || !safe(s,first.epoch) ||
        ['formation','equipped','levels','progress','endTick','phase'].some(k=>first[k]!==s[k]))
      throw new Error('Interrupted layout comparison');
    gains.push({seconds,samples,damage:[base.damage,proposed.damage],gain:proposed.damage/base.damage-1});
  }
  return gains;
}

// Price the two proposed support layouts from one settlement. The two
// 80-sample native openings must reproduce every unit in both worker
// copies. Never combine horizons across an automatic level-up.
export async function supportComparison(api,s,r,stopped,workers=withReplayWorkers) {
  const deadline=performance.now()+Math.min(7800,(s.resultLeft-2)*1000);
  const valid=end=>!stopped() && safe(end,s.epoch) && end.phase==='result' && end.resultLeft>=2 &&
    !invitationDue(end) && matchesReview(end,r) &&
    ['levels','progress','equipped','endTick'].every(k=>end[k]===s[k]);
  if (!valid(s) || !Number.isFinite(deadline) || !s.favoriteTimes) throw new Error('No support window');
  const data=await api.capture();
  if (!data || !valid(await api.read()) || data.rows.length!==r.from ||
      Object.keys(data.world.units).length!==s.roster ||
      !r.before.every(({id,position,element})=>{
        const u=data.world.units[id];
        return u?.position===position && u.element===element;
      })) throw new Error('Support layout changed');
  for (const u of Object.values(data.world.units)) {
    const t=s.favoriteTimes[u.id]??0;
    if (!(Number.isFinite(t) && t>=0 && t<=(u.favoriteSeconds??0))) throw new Error('Favorite time changed');
    u.favoriteSeconds=t;
  }
  const values=k=>Object.fromEntries(r.after.map(u=>[u.id,u[k]]));
  const {next}=rowVariant(data,{positions:values('position'),elements:values('element'),rows:r.to});
  const windows=[[60,40],[30,80],[10,80]];
  const measure=send=>Promise.all(windows.map(([seconds,samples])=>send({seconds,samples})));
  const controls=async()=>{
    const results=[];
    for (const layout of [null,r.after]) {
      if (stopped() || performance.now()>=deadline) throw new Error('Support control expired');
      const panel=await api.previewRows(layout,80,10,s.favoriteTimes,s.endTick);
      if (!panel || panel.epoch!==s.epoch || !valid(await api.read()) ||
          panel.units.length!==s.roster || !r.before.every(u=>panel.units.some(v=>
            v.id===u.id && v.pos===u.position && v.element===u.element)))
        throw new Error('Interrupted support control');
      results.push({damage:panel.damage,dps:Object.fromEntries(panel.units.map(u=>[u.id,u.dps]))});
    }
    return results;
  };
  // At most one worker per horizon on large machines, leaving at
  // least three quarters of the logical cores outside this comparison.
  const count=Math.max(1,Math.min(3,Math.floor(os.availableParallelism()/8)));
  return workers(data,left=>workers(next,async right=>{
    let timer;
    try {
      const timeout=new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(new Error('Support review timed out')),Math.max(0,deadline-performance.now()));
      });
      const [a,b,[original,proposed]]=await Promise.race([
        Promise.all([measure(left),measure(right),controls()]),timeout]);
      if (!sameForecast(original,a[2]) || !sameForecast(proposed,b[2]) ||
          ![...a,...b].every(t=>Number.isFinite(t.damage) && t.damage>0))
        throw new Error('Live support control mismatch');
      return windows.map(([seconds,samples],i)=>({seconds,samples,damage:[a[i].damage,b[i].damage],
        gain:b[i].damage/a[i].damage-1})).reverse();
    } finally { clearTimeout(timer); }
  },{count}),{count});
}

// The pilot already holds the single-writer lock. Never wait inside a
// settlement or replay an ambiguous write. The normal undo command reads
// the same numbered trial records.
export async function autoRows(api,s,pick,now,stopped,directory=local) {
  const {confirmation, ...r}=pick;
  if (!s.equipped || r.equipped!==s.equipped || confirmation?.equipped!==s.equipped ||
      !matchingAudits(r,confirmation) || !r.before.length || !matchesReview(s,r) ||
      !safe(s,r.guard.epoch) || s.phase!=='result' || !(s.resultLeft>=8) ||
      !(now>=Date.parse(r.time) && now-Date.parse(confirmation.time)<1200000) ||
      invitationDue(s) || stopped()) return;
  const pairs=confirmedPairs(r,confirmation),conversion=confirmedConversion(r,confirmation);
  const support=r.from===r.to;
  if (support && r.before.length!==2 && !pairs && !conversion) return;
  const file=trialFile(directory);
  if (fs.existsSync(file)) throw new Error('Check previous row trial');
  const {before,after}=r;
  const gains=support && (before.length===2 || pairs) ? await supportComparison(api,s,r,stopped) :
    await liveComparison(api,s,before,after);
  const end=await api.read();
  if (stopped() || !safe(end,s.epoch) || end.phase!=='result' || !(end.resultLeft>=2) ||
      invitationDue(end) || !matchesReview(end,r) ||
      ['progress','levels','equipped','endTick'].some(k=>end[k]!==s[k]) ||
      !gains.every(g=>Number.isFinite(g.gain) && g.gain>=.001))
    return {event:'row-deferred',reason:'live verification',gains};
  const {epoch,formation,levels,equipped,progress,roster,endTick}=s;
  const guard={epoch,formation,levels,equipped,progress,roster,endTick};
  const pending={action:'apply',gains,endTick,time:new Date(now).toISOString()};
  const record={...pick,automatic:true};
  save(file,{...record,pending});
  const result=await api.applyRows({before,after,guard,undo:false,support,pairs,conversion});
  // null is the explicit native rejection before any changes.
  if (result===null) {
    fs.renameSync(file,file+'.declined-'+now);
    return {event:'row-deferred',reason:'stale layout'};
  }
  if (!result?.verified || result.from!==r.from || result.to!==r.to)
    throw new Error('Check pending automatic row trial');
  save(file,{...record,apply:{...pending,...result}});
  return {event:'row-applied',gains,...result};
}

async function trial(api,action,record,file) {
  const undo=action==='undo';
  const pairs=confirmedPairs(record,record.confirmation);
  const conversion=confirmedConversion(record,record.confirmation);
  if (action==='apply' && record.from===record.to && record.before.length!==2 && !pairs && !conversion)
    throw new Error('Expected two matching support audits');
  const {before,after}=undo ? {before:record.after,after:record.before} : record;
  const {epoch}=await api.read();
  for (let i=0;i<56;i++) {
    const s=await api.read();
    if (!safe(s,epoch) || fs.existsSync(path.join(local,'stop'))) throw new Error('No safe trial window');
    if (action==='apply' && !matchesReview(s,record)) throw new Error('Stale row audit');
    if (invitationDue(s)) throw new Error('Upcoming invitation');
    if (s.phase==='result' && s.resultLeft>=8) {
      const gains=await liveComparison(api,s,before,after);
      console.log(JSON.stringify(gains));
      if (action==='preview') return;
      if (!undo && !(record.eligible && gains.every(g=>g.gain>0))) throw new Error('No consistent gain');
      if (fs.existsSync(path.join(local,'stop'))) throw new Error('Stopped');
      const {formation,levels,equipped,progress,roster,endTick}=s;
      const guard={epoch,formation,levels,equipped,progress,roster,endTick};
      record.pending={action,gains,endTick,time:new Date().toISOString()};
      save(file,record);
      const support=record.from===record.to && record.eligible;
      const result=await api.applyRows({before,after,guard,undo,support,pairs,conversion});
      if (!result?.verified) throw new Error('Inspect the live layout before continuing');
      record[action]={...record.pending,...result};
      delete record.pending;
      save(file,record);
      console.log(JSON.stringify(result));
      if (undo) fs.renameSync(file,file+'.restored-'+Date.now());
      return;
    }
    await sleep(400);
  }
  throw new Error('No safe settlement');
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const [action,input,confirmation]=process.argv.slice(2);
  if (!['apply','undo','preview'].includes(action)) throw new Error('Use preview REPORT, apply REPORT or undo');
  const run=async()=>{
    const file=action==='preview'?undefined:trialFile(local,action==='undo');
    const record=JSON.parse(fs.readFileSync(action==='undo'?file:input,'utf8'));
    if (record.pending || (action==='apply' && (!record.eligible || record.apply || fs.existsSync(file))))
      throw new Error('Check prior trial and evidence');
    if (action==='apply' && record.from===record.to && record.before.length!==2) {
      if (!confirmation) throw new Error('Supply the older independent audit as a second file');
      record.confirmation=JSON.parse(fs.readFileSync(confirmation,'utf8'));
      if (!confirmedPairs(record,record.confirmation) && !confirmedConversion(record,record.confirmation))
        throw new Error('Inconsistent support audits');
    }
    const {cdp}=await attach();
    try { await trial(await bind(cdp),action,record,file); }
    finally { cdp.close(); }
  };
  if (action==='preview') await run();
  else await withPilotLock(local,profile,run);
}
