import {fork} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import os from 'node:os';
import {analysisChild} from './analysis-child.mjs';
import {nearRecruit} from './rounds.mjs';

const key=s=>JSON.stringify([s.epoch,s.roster,s.formation,s.positions,s.equipped,s.zenith.raised,s.zenith.stock]);
const free=s=>s.zenith && !s.paused && !s.focused && !s.skillActive && s.view==='home' &&
  s.mode==='normal' && !s.invites.length && !s.fever.ready && !s.fever.running && !nearRecruit(s,30);

export class Zenith {
  next=0;
  constructor(ledger,persist) {
    this.ledger=ledger;
    this.persist=persist;
  }
  close() {
    this.child?.kill();
    this.child=this.ready=undefined;
  }
  async poll(api,s,now,log,stopped) {
    if (this.ledger?.pending || !free(s) || !Object.values(s.zenith.stock).some(n=>n>0) || stopped()) return;
    if (this.ready && (now-this.ready.at>600000 || key(s)!==this.ready.key)) this.ready=undefined;
    if (this.child || now<this.next) return;
    if (this.ready) {
      if (s.phase!=='result' || s.resultLeft<7) return;
      const pick=this.ready;
      this.ready=undefined;
      this.next=now+120000;
      const {id,tier}=pick;
      const {epoch,endTick,progress,formation,levels,equipped,roster,favoriteTimes}=s;
      const request={id,tier,stock:s.zenith.stock[tier],epoch,endTick,progress,formation,levels,equipped,roster,favoriteTimes};
      const panels=[];
      for (const samples of [8,40]) {
        const base=await api.simulate([],samples,null,null,30,null,favoriteTimes,endTick);
        if (!base || base.epoch!==epoch || stopped()) return true;
        const sim=await api.zenith({...request,action:'preview',samples});
        if (!sim || sim.epoch!==epoch || !(sim.damage>base.damage*(1+1e-10))) {
          log({event:'zenith-deferred',id,tier,samples});
          return true;
        }
        panels.push({samples,base:base.damage,damage:sim.damage});
      }
      const end=await api.read();
      if (stopped() || !free(end) || key(end)!==pick.key || end.progress!==progress ||
          end.endTick!==endTick || end.levels!==levels || end.phase!=='result' || end.resultLeft<2) return true;
      this.ledger={pending:true,id,tier,stock:request.stock,now,panels};
      this.persist(this.ledger);
      if (stopped()) {
        this.persist(this.ledger={pending:false});
        return true;
      }
      const receipt=await api.zenith({...request,action:'apply',panels});
      if (receipt===null || receipt?.verified) this.persist(this.ledger={...this.ledger,pending:false,receipt});
      log({event:receipt?'zenith':'zenith-deferred',id,tier,panels,...receipt});
      return true;
    }
    if (s.phase!=='battle' || !(s.battleLeft>=5)) return;
    this.next=now+60000;
    const pool=await api.zenith({action:'list',epoch:s.epoch});
    if (!pool?.length || stopped()) return;
    const snapshot=await api.capture();
    const end=await api.read();
    if (!snapshot || !free(end) || key(s)!==key(end) || end.progress!==s.progress || stopped()) return;
    const child=this.child=fork(import.meta.filename,[],{windowsHide:true,
      execArgv:['--experimental-vm-modules'],stdio:['ignore','ignore','ignore','ipc']});
    child.once('message',report=>{
      if (this.child!==child) return;
      log({event:'zenith-screen',...report});
      if (report.id && pool.some(p=>p.id===report.id && p.tier===report.tier)) {
        this.ready={...report,key:key(s),at:now};
        this.next=0;
      } else this.next=now+900000;
    });
    child.once('error',()=>log({event:'zenith-screen-error'}));
    child.once('exit',()=>{if (this.child===child) this.child=undefined;});
    child.send({snapshot,pool});
    return true;
  }
}

export async function rankZenith(snapshot,pool,table,estimate,replay,scenario) {
  const price=(m,samples)=>replay(estimate,m,{samples}).then(r=>r.damage);
  const control=await price(snapshot,8),ranked=[];
  for (const candidate of pool) {
    const {id}=candidate;
    if (!table[id] || !snapshot.world.units[id]) continue;
    const damage=await price(scenario(snapshot,id,{zenith:table[id]}),8);
    if (damage>control*(1+1e-10)) ranked.push({...candidate,screen:damage/control-1});
  }
  const base=await price(snapshot,24);
  let best={checked:pool.length,gain:0};
  for (const p of ranked.sort((a,b)=>b.screen-a.screen).slice(0,5)) {
    const damage=await price(scenario(snapshot,p.id,{zenith:table[p.id]}),24);
    const gain=damage/base-1;
    if (gain>Math.max(1e-10,best.gain)) best={...p,gain,checked:pool.length};
  }
  return best;
}

if (process.send && import.meta.url===pathToFileURL(process.argv[1]).href) {
  os.setPriority(0,os.constants.priority.PRIORITY_BELOW_NORMAL);
  analysisChild(async ({snapshot,pool})=>{
    const {archive}=await import('./archive.mjs');
    const {loadEstimator,replay}=await import('./replay.mjs');
    const {scenario}=await import('./growth.mjs');
    const a=archive();
    try { return await rankZenith(snapshot,pool,JSON.parse(a.get('data/zenith.json')).units,
      await loadEstimator(),replay,scenario); } finally { a.close(); }
  });
}
