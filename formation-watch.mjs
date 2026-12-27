import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {fork} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {local} from './game.mjs';
import {rowChoices} from './elements.mjs';
import {supportPlans} from './support.mjs';
import {repairs,screenRepairs,priorPartners} from './row-repair.mjs';
import {withReplayWorkers} from './replay-worker.mjs';
import {writeFormationMap} from './formation-map.mjs';

const line=u=>Math.floor(u.position/5);
const arrangement=p=>JSON.stringify([Object.entries(p.positions).sort(),Object.entries(p.elements).sort()]);
// A newly filled active row can sit between a gap and a new partial
// row. Limit the background search to the nearest of the two older rows.
function recentGap(data,last) {
  return [last-1,last-2].find(i=>i>=0 && !data.rows.some(([r])=>r===i));
}

export function reviewPlans(data,partners=[]) {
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
  const full=all.filter(u=>line(u)===last).length===5;
  const fill=full ? repairs(all,frozen,last) : repairs(all,frozen,undefined,last);
  // Receiving the fifth member doesn't remove the option to supply
  // earlier rows. A two-row repair may be found from either direction.
  const donors=[];
  if (full && !data.rows.some(([i])=>i===last)) {
    const known=new Set(fill.map(arrangement));
    for (const p of repairs(all,frozen,undefined,last)) {
      const key=arrangement(p);
      if (!known.has(key)) donors.push(p);
      known.add(key);
    }
  }
  // A new member may fill one gap, while active rows capable of
  // receiving the outgoing members supply the other missing colors.
  const mixed=[],earlier=[];
  const gap=recentGap(data,last);
  if (gap!=null) {
    const fixed=new Set([...frozen,...partners]);
    const known=new Set([...fill,...donors].map(arrangement));
    for (const p of repairs(all,fixed,gap)) {
      if (known.has(arrangement(p))) continue;
      const sources=p.swaps.map(([,id])=>line(data.world.units[id]));
      // Keep older-only repairs in a separate shortlist. A new member
      // of an incompatible color must not veto a viable three-way repair.
      if (!sources.includes(last)) earlier.push(p);
      else if (sources.some(i=>i!==last)) mixed.push(p);
    }
  }
  return {support,choices,fill,donors,mixed,earlier};
}

export async function analyzeFormation(data) {
  const last=Math.max(...Object.values(data.world.units).map(line));
  const gap=recentGap(data,last);
  const {support,choices,fill,donors,mixed,earlier}=reviewPlans(data,gap==null ? [] : priorPartners(data,gap));
  const plans=[...support,...choices,...fill];
  const results=await withReplayWorkers(data,async send=>{
    const passed=[];
    for (const group of [plans,donors,mixed,earlier]) {
      if (group.length) passed.push(...await screenRepairs(data,group,send));
    }
    return passed.sort((a,b)=>b.gains['30s@160']-a.gains['30s@160']);
  },{count:2});
  return {time:data.time,roster:Object.keys(data.world.units).length,active:data.rows.length,
    support:support.length,choices:choices.length,fill:fill.length,donors:donors.length,mixed:mixed.length,earlier:earlier.length,results};
}

const identity=s=>JSON.stringify([s.formation,s.positions]);
const free=s=>s && !s.focused && !s.paused && s.view==='home' && s.mode==='normal' &&
  s.phase==='battle' && !s.fever.running && !s.fever.ready && !s.skillActive && !s.invites.length;
// An invitation can invalidate a multi-round scan before it finishes.
// Preserve completed evidence and don't reserve a scan slot while waiting.
const nearRecruit=s=>s.waiting?.some(([,seconds])=>Number.isFinite(seconds) && seconds>0 && seconds<=40);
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
    if (this.child || nearRecruit(s)) return true;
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
          choices:report.choices,fill:report.fill,donors:report.donors,mixed:report.mixed,earlier:report.earlier,passed:report.results.length,
          gain:report.results[0]?.gains['30s@160']});
      }
      if (!allow || this.child || this.pending || this.complete===layout || now<this.next ||
          !free(s) || nearRecruit(s) || s.battleLeft<7) return;
      this.next=now+20000;
      const data=await api.capture();
      if (!data) return;
      const sim=await api.simulate([],40);
      if (!sim || sim.epoch!==s.epoch || JSON.stringify(data)!==JSON.stringify(await api.capture())) return;
      const end=await api.read();
      if (!free(end) || nearRecruit(end) || end.epoch!==s.epoch || s.endTick!==end.endTick || identity(end)!==layout) return;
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
