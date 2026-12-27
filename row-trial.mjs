import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';
import {attach,local,profile} from './game.mjs';
import {bind} from './renderer.mjs';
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
    const base=await api.previewRows(null,samples,seconds);
    if (!base || base.epoch!==first.epoch || !before.every(u=>base.units.some(v=>
      u.id===v.id && v.pos===u.position && v.element===u.element))) throw new Error('Original layout changed');
    const proposed=await api.previewRows(after,samples,seconds);
    const s=await api.read();
    if (!proposed || proposed.epoch!==first.epoch || !safe(s,first.epoch) ||
        ['formation','equipped','levels','progress','endTick','phase'].some(k=>first[k]!==s[k]))
      throw new Error('Interrupted layout comparison');
    gains.push({seconds,samples,damage:[base.damage,proposed.damage],gain:proposed.damage/base.damage-1});
  }
  return gains;
}

async function trial(api,action,record,file) {
  const undo=action==='undo';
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
      const result=await api.applyRows({before,after,guard,undo,support});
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
  const [action,input]=process.argv.slice(2);
  if (!['apply','undo','preview'].includes(action)) throw new Error('Use preview REPORT, apply REPORT or undo');
  const run=async()=>{
    const file=action==='preview'?undefined:trialFile(local,action==='undo');
    const record=JSON.parse(fs.readFileSync(action==='undo'?file:input,'utf8'));
    if (record.pending || (action==='apply' && (!record.eligible || record.apply || fs.existsSync(file))))
      throw new Error('Check prior trial and evidence');
    const {cdp}=await attach();
    try { await trial(await bind(cdp),action,record,file); }
    finally { cdp.close(); }
  };
  if (action==='preview') await run();
  else await withPilotLock(local,profile,run);
}
