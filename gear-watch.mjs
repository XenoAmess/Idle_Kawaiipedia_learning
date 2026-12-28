import {fork} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import os from 'node:os';
import {analysisChild} from './analysis-child.mjs';
import {nearRecruit} from './rounds.mjs';
import {tryGear} from './gear-trial.mjs';
import {reviewGear} from './gear-evidence.mjs';
import {gearFocus,compareGear} from './gear-scout.mjs';
import {equippedReach} from './support.mjs';
import {loadEstimator} from './replay.mjs';

const free=s=>!s.focused && !s.paused && !s.skillActive && s.view==='home' &&
  s.mode==='normal' && !s.invites.length && !s.fever.running && !s.fever.ready && !nearRecruit(s,50);
// The 5% short-window rule still applies without independent evidence.
// A uniform 1% candidate can be nominated for both 160-seed blocks.
export function nominateGear(results) {
  return results.find(p=>p.qualifies)?.change ?? results.find(p=>
    ['10s80','30s80','10s160','30s160','60s160'].every(k=>
      Number.isFinite(p.gains?.[k]) && p.gains[k]>=.01))?.change;
}
export class GearWatch {
  next=0;
  close() {
    this.child?.kill();
    this.child=this.ready=undefined;
  }
  async poll(api,s,now,trial,persist,log,stopped) {
    if (!api.canWear || !free(s) || stopped() || ['active','pending'].includes(trial?.status)) return;
    if (this.ready && (this.ready.epoch!==s.epoch || now-Date.parse(this.ready.time)>=900000))
      this.ready=undefined;
    if (this.ready) {
      if (s.phase!=='result' || s.resultLeft<9 || s.fever.charge>=1650) return;
      const report=this.ready;
      this.ready=undefined;
      const applied=await tryGear(api,s,report.change,false,persist,stopped,false,report);
      log({event:'gear-applied',name:report.change.name,slot:report.change.slot,
        status:applied.status,estimates:applied.estimates});
      return true;
    }
    if (this.child || now<this.next || s.phase!=='battle' || s.battleLeft<7 ||
        s.nextSeal<31 || s.fever.charge>=1550) return;
    const input=JSON.stringify([s.epoch,s.formation,s.equipped,s.gear,s.zenith?.raised]);
    if (input===this.last) return;
    this.next=now+120000;
    const snapshot=await api.capture(true);
    if (!snapshot?.pool) return;
    const sim=await api.simulate([],40);
    const end=await api.read();
    if (!sim || sim.epoch!==s.epoch || !free(end) || stopped() ||
        ['progress','gear','formation','levels','equipped','endTick','epoch'].some(k=>s[k]!==end[k]) ||
        JSON.stringify(snapshot)!==JSON.stringify(await api.capture(true))) return true;
    snapshot.reference={damage:sim.damage,dps:Object.fromEntries(sim.units.map(u=>[u.id,u.dps]))};
    snapshot.epoch=s.epoch;
    snapshot.time=new Date(now).toISOString();
    const child=this.child=fork(import.meta.filename,[],{windowsHide:true,
      execArgv:['--experimental-vm-modules'],stdio:['ignore','ignore','ignore','ipc']});
    child.once('message',msg=>{
      if (child!==this.child) return;
      if (msg.error) return log({event:'gear-scan-error',message:msg.error.slice(0,120)});
      this.last=input;
      this.next=now+3600000;
      if (msg.report?.eligible && msg.report.time===snapshot.time && msg.report.epoch===s.epoch)
        this.ready=msg.report;
      log({event:'gear-scan',checked:msg.checked,best:msg.best,eligible:!!this.ready});
    });
    child.once('error',()=>log({event:'gear-scan-error'}));
    child.once('exit',()=>{if (child===this.child) this.child=undefined;});
    child.send(snapshot);
    return true;
  }
}

if (process.send && import.meta.url===pathToFileURL(process.argv[1]).href) {
  os.setPriority(0,os.constants.priority.PRIORITY_BELOW_NORMAL);
  analysisChild(async data=>{
    const engine=await loadEstimator({combat:true});
    const snapshot=gearFocus(data,equippedReach(data,engine));
    const {screened,results}=await compareGear(snapshot);
    const pick=nominateGear(results);
    const report=pick && await reviewGear(snapshot,pick.name,pick.slot,pick.to,Date.now());
    return {checked:screened,best:results[0]?.gains,report};
  });
}
