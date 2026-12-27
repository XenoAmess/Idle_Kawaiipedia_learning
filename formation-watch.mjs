import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {fork} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {local} from './game.mjs';
import {rowChoices} from './elements.mjs';
import {supportPlans} from './support.mjs';
import {repairs,screenRepairs} from './row-repair.mjs';
import {withReplayWorkers} from './replay-worker.mjs';
import {writeFormationMap} from './formation-map.mjs';

const line=u=>Math.floor(u.position/5);
export function reviewPlans(data) {
  const all=Object.values(data.world.units);
  const {dps}=data.reference;
  const front=all.toSorted((a,b)=>dps[b.id]-dps[a.id]).slice(0,2);
  const core=all.filter(u=>['Irise','Shion'].includes(u.name)).map(u=>u.id);
  const last=Math.max(...all.map(line));
  // Look beyond the most recent row after a partial row starts. Older
  // pair records remain unchanged, these are read-only comparisons.
  const support=supportPlans(all,dps,core).filter(p=>p.swaps[0].some(id=>line(data.world.units[id])>=last-1));
  const choices=rowChoices(all).filter(p=>!p.before).map(p=>({...p,swaps:[],positions:{},rows:data.rows.length+1}));
  const frozen=new Set([...core,...all.filter(u=>front.some(a=>Math.abs(line(a)-line(u))<=1)).map(u=>u.id)]);
  // An incomplete last row cannot itself activate a bonus. Its members
  // can still finish earlier rows without borrowing from any active row.
  const fill=all.filter(u=>line(u)===last).length<5 ?
    repairs(all,frozen,undefined,last) : repairs(all,frozen,last);
  return {support,choices,fill};
}

export async function analyzeFormation(data) {
  const {support,choices,fill}=reviewPlans(data);
  const plans=[...support,...choices,...fill];
  const results=await withReplayWorkers(data,send=>screenRepairs(data,plans,send),{count:2});
  return {time:data.time,roster:Object.keys(data.world.units).length,active:data.rows.length,
    support:support.length,choices:choices.length,fill:fill.length,results};
}

const identity=s=>JSON.stringify([s.formation,s.positions]);
const free=s=>s && !s.focused && !s.paused && s.view==='home' && s.mode==='normal' &&
  s.phase==='battle' && !s.fever.running && !s.fever.ready && !s.skillActive && !s.invites.length;
const launch=()=>fork(import.meta.filename,[],{windowsHide:true,
  execArgv:['--experimental-vm-modules'],stdio:['ignore','ignore','ignore','ipc']});
const persist=(name,value)=>{
  const file=path.join(local,name+'.json');
  fs.writeFileSync(file+'.tmp',JSON.stringify(value));
  fs.renameSync(file+'.tmp',file);
};

// Observe stable, unattended rounds only. A shortlist has no write path
// to the game. A fresh independent row audit and settlement are required.
export class FormationWatch {
  next=0;
  constructor({spawn=launch,save=persist,map=writeFormationMap}={}) {
    Object.assign(this,{spawn,save,map});
  }
  // A speed scan takes longer than a normal combat cycle. Give the
  // changed formation one opportunity to capture the next battle start.
  deferSpeed(s,now) {
    if (this.child) return true;
    if (this.complete===identity(s)) return false;
    if (!free(s) || now<this.next) return false;
    this.waitingSince??=now;
    return now-this.waitingSince<25000;
  }
  close() {
    const child=this.child;
    this.child=undefined;
    this.pending=undefined;
    child?.kill();
  }
  async poll(api,s,now,log,allow=true) {
    const layout=identity(s);
    if ((this.child || this.pending) && (layout!==this.layout || this.epoch!==s.epoch)) {
      this.close();
      this.next=now+12000;
      log({event:'row-review-discarded',roster:s.roster});
    }
    try {
      if (this.pending && free(s)) {
        const {snapshot,report}=this.pending;
        this.pending=undefined;
        this.save('row-review-snapshot',snapshot);
        this.save('row-review',report);
        this.complete=layout;
        this.next=0;
        this.waitingSince=undefined;
        log({event:'row-review',roster:report.roster,active:report.active,support:report.support,
          choices:report.choices,fill:report.fill,passed:report.results.length,
          gain:report.results[0]?.gains['30s@160']});
      }
      if (!allow || this.child || this.pending || this.complete===layout || now<this.next ||
          !free(s) || s.battleLeft<7) return;
      this.next=now+20000;
      const data=await api.capture();
      if (!data) return;
      const sim=await api.simulate([],40);
      if (!sim || sim.epoch!==s.epoch || JSON.stringify(data)!==JSON.stringify(await api.capture())) return;
      const end=await api.read();
      if (!free(end) || end.epoch!==s.epoch || s.endTick!==end.endTick || identity(end)!==layout) return;
      data.time=new Date(now).toISOString();
      data.reference={damage:sim.damage,dps:Object.fromEntries(sim.units.map(u=>[u.id,u.dps]))};
      this.map(data);
      this.layout=layout;
      this.epoch=s.epoch;
      const child=this.child=this.spawn();
      this.next=now+120000;
      const fail=error=>log({event:'row-review-error',message:String(error).slice(0,120)});
      child.once('message',report=>{
        if (this.child!==child) return;
        if (report.error || report.time!==data.time) return fail(report.error || 'Wrong snapshot');
        this.pending={snapshot:data,report};
      });
      child.on('error',e=>fail(e.message));
      child.once('exit',code=>{
        if (this.child!==child) return;
        this.child=undefined;
        if (code) fail('Exited '+code);
      });
      child.send(data);
      log({event:'row-review-start',roster:s.roster,active:data.rows.length});
    } catch (e) {
      this.close();
      this.next=now+60000;
      log({event:'row-review-error',message:e.message.slice(0,120)});
    }
  }
}

if (process.send && process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  os.setPriority(0,os.constants.priority.PRIORITY_BELOW_NORMAL);
  process.once('message',async data=>{
    try {process.send(await analyzeFormation(data));}
    catch (error) {process.send({error:error.message});}
    finally {process.disconnect();}
  });
}
