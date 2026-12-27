import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';
import {attach,local,profile} from './game.mjs';
import {bind} from './renderer.mjs';
import {withPilotLock} from './worker-lock.mjs';

const file=path.join(local,'row-trial.json');
const save=record=>{
  fs.writeFileSync(file+'.tmp',JSON.stringify(record,null,2));
  fs.renameSync(file+'.tmp',file);
};
function safe(s,epoch) {
  return !s.paused && !s.focused && s.epoch===epoch && !s.skillActive && s.mode==='normal' &&
    s.view==='home' && !s.fever.running && !s.fever.ready && s.fever.charge<1750 && !s.invites.length;
}

export async function liveComparison(api,first,before,after) {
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

async function trial(api,action,record) {
  const undo=action==='undo';
  const {before,after}=undo ? {before:record.after,after:record.before} : record;
  const {epoch}=await api.read();
  for (let i=0;i<56;i++) {
    const s=await api.read();
    if (!safe(s,epoch) || fs.existsSync(path.join(local,'stop'))) throw new Error('No safe trial window');
    if (s.phase==='result' && s.resultLeft>=8) {
      const gains=await liveComparison(api,s,before,after);
      console.log(JSON.stringify(gains));
      if (action==='preview') return;
      if (!undo && !(record.eligible && gains.every(g=>g.gain>0))) throw new Error('No consistent gain');
      if (fs.existsSync(path.join(local,'stop'))) throw new Error('Stopped');
      const {formation,levels,equipped,progress,roster,endTick}=s;
      const guard={epoch,formation,levels,equipped,progress,roster,endTick};
      record.pending={action,gains,endTick,time:new Date().toISOString()};
      save(record);
      const result=await api.applyRows({before,after,guard,undo});
      if (!result?.verified) throw new Error('Inspect the live layout before continuing');
      record[action]={...record.pending,...result};
      delete record.pending;
      save(record);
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
  const record=JSON.parse(fs.readFileSync(action==='undo'?file:input,'utf8'));
  if (record.pending || (action==='undo' && !record.apply?.verified) ||
      (action==='apply' && (!record.eligible || fs.existsSync(file)))) throw new Error('Check prior trial and evidence');
  const run=async()=>{
    const {cdp}=await attach();
    try { await trial(await bind(cdp),action,record); }
    finally { cdp.close(); }
  };
  if (action==='preview') await run();
  else await withPilotLock(local,profile,run);
}
