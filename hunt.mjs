import {nearRecruit} from './rounds.mjs';
import {analysisChild} from './analysis-child.mjs';
import {fork} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import os from 'node:os';

const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const target=c=>c.search ? {id:c.search.id,kind:c.search.kind} : null;
const key=s=>JSON.stringify([s.epoch,s.formation,s.equipped,s.roster,s.zenith?.raised,
  s.collection.huntIds,s.collection.huntLimit,s.collection.starId,s.collection.starRevision,
  s.collection.revision,target(s.collection)]);
const free=s=>s.collection?.huntIds && !s.paused && !s.focused && s.mode==='normal' &&
  s.view==='home' && !s.skillActive && !s.fever.ready && s.fever.charge<1750 &&
  !s.fever.running && !nearRecruit(s);

// Filling unlocked slots takes priority over score thresholds. Use the
// central damage estimate for a vacancy. Once full, require consensus
// and material improvement before replacing an existing lineup.
export function huntPlan(reviews,ids,search) {
  if (!Array.isArray(reviews) || reviews.length!==3) return;
  const {best,required,capacity}=reviews[1];
  if (!Number.isSafeInteger(required) || required<1 || required>capacity || ids.length>required ||
      !reviews.every(r=>same(r.current.ids,ids) && r.capacity===capacity && r.required===required &&
        r.best.ids.length===required && new Set(r.best.ids).size===required &&
        Number.isFinite(r.best.score) && Number.isFinite(r.current.score))) return;
  const retained=ids.filter(id=>best.ids.includes(id));
  const next=[...retained,...best.ids.filter(id=>!ids.includes(id))];
  const goal=best.search || (next.includes(search?.id)?search:null);
  const threshold=same(ids,next) && !search ? 1 : 1.03;
  if (same(ids,next) && same(goal,search)) return;
  if (ids.length===required && !reviews.every(r=>same(r.best.ids,best.ids) &&
      same(r.best.search,best.search) && r.current.score>=0 && r.best.score>r.current.score*threshold)) return;
  return {next,goal};
}

export class HuntController {
  constructor(saved,persist) {
    this.saved=saved;
    this.persist=persist;
    this.next=saved?.next || 0;
  }
  record(state) {
    this.persist(state);
    this.saved=state;
  }
  close() {
    this.child?.kill();
    this.child=this.ready=undefined;
  }
  observe(c,now=Date.now(),roster) {
    if (!c?.huntIds || !c.copies || !Number.isSafeInteger(c.huntLimit) || c.huntLimit<1) return;
    const ids=c.huntIds,search=target(c),prev=this.saved,capacity=c.huntLimit;
    if (!prev) return this.record({ids,search,capacity,roster});
    if (prev.pending) return;
    if (same(ids,prev.ids) && same(search,prev.search)) {
      if (prev.capacity===capacity && (ids.length===capacity || prev.roster===roster)) return;
      this.close();
      // Expire a shorter lineup's review timer on unlock or migration.
      // A manual edit still owns its grace period across restarts.
      if (ids.length<capacity) this.next=prev.manualUntil>now?prev.manualUntil:0;
      this.record({...prev,capacity,roster,next:this.next});
      return {event:'hunt-capacity',capacity,used:ids.length,next:this.next};
    }
    const earned=!!(same(ids,prev.ids) && prev.search && !search &&
      c.copies[prev.search.id]?.[prev.search.kind]>0);
    this.close();
    this.next=earned?0:now+900000;
    this.record({ids,search,capacity,roster,next:this.next,manualUntil:this.next});
    return {event:'hunt-observed',ids,search,earned,next:this.next};
  }
  async poll(api,s,now,log,stopped) {
    if (!this.saved || this.saved.pending || this.child || !free(s) || now<this.next || stopped() ||
        !Number.isSafeInteger(s.collection.huntLimit) || this.saved.capacity!==s.collection.huntLimit) return;
    if (this.ready) {
      if (this.ready.key!==key(s) || now-this.ready.at>600000) {
        this.ready=undefined;
        this.next=now+60000;
        log({event:'hunt-deferred',reason:'build or control changed'});
        return;
      }
      if (s.phase!=='result' || !(s.resultLeft>=3)) return;
      log(await this.apply(api,s,now,this.ready.plan));
      return true;
    }
    if (s.phase!=='battle' || !(s.battleLeft>=5)) return;
    this.next=now+60000;
    const p=await api.encounters('economy');
    if (!p || !same(p.hunted,this.saved.ids) || !same(target(p),this.saved.search) ||
        p.capacity!==s.collection.huntLimit || stopped()) return;
    const m=await api.capture();
    if (!m || stopped()) return;
    const r=await api.simulate([],8),end=await api.read();
    if (!r || r.epoch!==s.epoch || !free(end) || end.progress!==s.progress ||
        key(end)!==key(s) || end.levels!==s.levels || end.endTick!==s.endTick || stopped()) return;
    m.reference={damage:r.damage,dps:Object.fromEntries(r.units.map(u=>[u.id,u.dps]))};
    const child=this.child=fork(import.meta.filename,[],{windowsHide:true,
      execArgv:['--experimental-vm-modules'],stdio:['ignore','ignore','ignore','ipc']});
    log({event:'hunt-review-start',slots:p.hunted.length,capacity:p.capacity,listed:p.listed.length});
    child.once('message',report=>{
      if (this.child!==child) return;
      const at=Date.now();
      if (report.error) {
        this.next=at+300000;
        log({event:'hunt-error',message:report.error.slice(0,120)});
        return;
      }
      const {reviews,tiers}=report;
      const plan=huntPlan(reviews,this.saved.ids,this.saved.search);
      log({event:'hunt-review',...reviews[1],tiers,plan,elapsed:at-now,
        margins:reviews.map(x=>x.current.score>0?x.best.score/x.current.score-1:null)});
      if (plan) {
        this.ready={key:key(s),at:now,plan};
        this.next=0;
      } else {
        this.next=at+1800000;
        this.record({...this.saved,next:this.next});
      }
    });
    child.once('error',()=>log({event:'hunt-error',message:'worker startup'}));
    child.once('exit',()=>{if (this.child===child) this.child=undefined;});
    child.send({p,m});
    return true;
  }
  async apply(api,s,now,plan) {
    const {next,goal}=plan,c=s.collection,state=this.saved;
    this.ready=undefined;
    this.next=now+60000;
    this.record({...state,pending:{next,goal,now}});
    const result=await api.selectSearch({action:'optimize',id:next[0],next,goal,
      ids:state.ids,search:c.search,star:c.starId,capacity:c.huntLimit,epoch:s.epoch,endTick:s.endTick,
      boardRevision:c.revision,starRevision:c.starRevision});
    if (result===null) {
      this.record(state);
      return {event:'hunt-deferred',reason:'changed'};
    }
    const last=(await api.read()).collection;
    const verified=result?.verified===true && same(next,last?.huntIds) && same(goal,target(last));
    if (verified) {
      this.next=now+1800000;
      this.record({ids:next,search:goal,next:this.next,capacity:c.huntLimit,roster:s.roster});
    }
    return {event:'hunt-selected',previous:c.hunt,targets:last?.hunt,search:last?.search,
      verified,slots:next.length,capacity:c.huntLimit};
  }
}

if (process.send && import.meta.url===pathToFileURL(process.argv[1]).href) {
  os.setPriority(0,os.constants.priority.PRIORITY_BELOW_NORMAL);
  analysisChild(async ({p,m})=>{
    const {loadEstimator}=await import('./replay.mjs');
    const {measureValues,compareHunts}=await import('./hunt-value.mjs');
    const engine=await loadEstimator({collection:true});
    const {values,tiers}=await measureValues(engine,m,p);
    return {reviews:compareHunts(engine,p,values,m.reference.damage/3),tiers};
  });
}
