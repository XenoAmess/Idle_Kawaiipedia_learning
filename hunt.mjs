import {nearRecruit} from './rounds.mjs';

const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const target=c=>c.search ? {id:c.search.id,kind:c.search.kind} : null;

// Only count a Zenith opportunity when the game currently permits that
// tier to drop. Among comparable encounters prefer marginal star damage.
export function huntPlan(profile,sim,allowAppend=true) {
  if (!profile || !(sim?.damage>0)) return;
  const {hunted,capacity,options,search,active}=profile;
  const dps=new Map(sim.units.map(u=>[u.id,u.dps]));
  const share=id=>(dps.get(id) || 0)*30/sim.damage;
  if (allowAppend && hunted.length<capacity) {
    const candidates=options.filter(u=>!hunted.includes(u.id) && u.after>u.before &&
      (!search || u.searchChance>=.8*profile.searchChance)).map(u=>({
        ...u,opportunity:u.tierAfter-u.tierBefore,
        personal:u.stars<200?(u.after-u.before)*share(u.id)/(20+u.stars):0
      }));
    candidates.sort((a,b)=>Math.round((b.opportunity-a.opportunity)*1e9) ||
      b.personal-a.personal || b.after-a.after || a.id.localeCompare(b.id));
    const choice=candidates[0];
    if (choice && (choice.personal>0 || choice.opportunity>0))
      return {...choice,kind:'',action:'append'};
  }
  if (search) return;
  // One first-copy guarantee across all equipped targets. Leave repeated
  // copies to normal drops. Carry over partially completed guarantees.
  const priority=['star','sacrament','relic','sticker','pin','plate','lamp','cd'];
  const queue=active.flatMap(({id,name,chance,missing})=>missing
    .filter(({kind,wins})=>priority.includes(kind) && Number.isInteger(wins) && wins>=0 && wins<=600)
    .map(({kind,wins})=>({id,name,chance,kind,wins,action:'search'})));
  return queue.sort((a,b)=>priority.indexOf(a.kind)-priority.indexOf(b.kind) ||
    b.wins-a.wins || share(b.id)-share(a.id) || b.chance-a.chance)[0];
}

export class HuntController {
  constructor(saved,persist) {
    this.saved=saved;
    this.persist=persist;
    this.next=0;
  }
  record(state) {
    this.persist(state);
    this.saved=state;
  }
  observe(c) {
    if (!c?.huntIds || !c.copies) return;
    const ids=c.huntIds,search=target(c),prev=this.saved;
    if (!prev) return this.record({ids,search});
    if (prev.pending || (same(ids,prev.ids) && same(search,prev.search))) return;
    const removed=prev.ids.some(id=>!ids.includes(id));
    const cancelled=prev.search && !search && !(c.copies[prev.search.id]?.[prev.search.kind]>0);
    this.record({ids,search,holdSlots:prev.holdSlots || removed,
      holdSearch:!search && !!(prev.holdSearch || cancelled)});
    this.next=0;
    return {event:'hunt-observed',ids,search,removed,cancelled:!!cancelled};
  }
  async attempt(api,s,now,stopped) {
    const c=s.collection,state=this.saved;
    if (!state || state.pending || !c || !same(state.ids,c.huntIds) || !same(state.search,target(c)) ||
        now<this.next || s.focused || s.paused || s.mode!=='normal' || s.view!=='home' ||
        s.phase!=='result' || !(s.resultLeft>=3) || s.skillActive || s.fever.ready ||
        s.fever.charge>=1750 || s.fever.running || nearRecruit(s) || stopped()) return;
    const append=!state.holdSlots && state.ids.length<c.huntLimit;
    if (!append && (state.holdSearch || c.search || !state.ids.length)) return;
    this.next=now+15000;
    const profile=await api.encounters('hunt');
    if (!profile || !same(profile.hunted,state.ids) || profile.capacity!==c.huntLimit ||
        !same(profile.search,c.search) || stopped()) return;
    if (!append && !profile.active.some(u=>u.missing.length)) {
      this.next=now+900000;
      return;
    }
    const sim=await api.simulate([],8);
    if (sim?.epoch!==s.epoch || stopped()) return;
    const plan=huntPlan(profile,sim,append);
    if (!plan || (plan.action==='search' && state.holdSearch)) {
      this.next=now+900000;
      return;
    }
    const {id,kind,action}=plan;
    this.record({...state,pending:{id,kind,action,now}});
    const result=await api.selectSearch({action,id,kind,ids:state.ids,search:c.search,
      star:c.starId,capacity:c.huntLimit,epoch:s.epoch,endTick:s.endTick});
    if (result===null) {
      this.record(state);
      return {event:'hunt-deferred',reason:'changed'};
    }
    const ids=action==='append'?[...state.ids,id]:state.ids;
    const search=action==='search'?{id,kind}:state.search;
    const last=(await api.read()).collection;
    const verified=result?.verified===true && same(ids,last?.huntIds) && same(search,target(last));
    if (verified) this.record({...state,ids,search});
    return {event:'hunt-selected',...plan,verified,slots:ids.length,capacity:c.huntLimit,
      oldSearchChance:profile.searchChance,oldFirst:profile.first};
  }
}
