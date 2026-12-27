import {nearRecruit} from './rounds.mjs';

// Compare opportunities to earn personal star bonuses. This is a
// relative score, not a drop rate or an estimate of realized damage.
// Avoid trading away progress on an ongoing collection search.
export function rankStars(profile,sim) {
  const {listed,cases,search,active}=profile;
  const current=cases.find(c=>c.id===active);
  const target=search ? listed.findIndex(u=>u.id===search.id) : -1;
  if (!current || (search && target<0) || !(sim?.damage>0)) return [];
  const dps=new Map(sim.units.map(u=>[u.id,u.dps]));
  const values=listed.map(({id,count})=>count>=200 ? 0 : (dps.get(id) || 0)*30/sim.damage/(20+count));
  const options=[];
  for (const c of cases) {
    const pos=listed.findIndex(u=>u.id===c.id);
    if (pos<0 || !(listed[pos].count>0) || c.odds.length!==listed.length ||
        !c.odds.every(n=>Number.isFinite(n) && n>=0 && n<=1) ||
        Math.abs(c.odds.reduce((a,b)=>a+b,0)-1)>1e-9) return [];
    const score=c.odds.reduce((a,p,i)=>a+p*values[i]*(i===pos?1.3:1),0);
    options.push({id:c.id,name:listed[pos].name,score,chance:c.odds[pos],
      searchChance:target<0 ? null : c.odds[target]});
  }
  return options.sort((a,b)=>b.score-a.score);
}

export function starPlan(profile,sims) {
  if (sims.length!==2) return;
  const [a,b]=sims.map(sim=>rankStars(profile,sim));
  if (!a.length || a[0].id!==b[0]?.id || a[0].id===profile.active) return;
  for (const list of [a,b]) {
    const [winner,runner]=list;
    const current=list.find(p=>p.id===profile.active);
    if (!current || !runner || !(winner.score>runner.score*1.1) ||
        (profile.search && winner.searchChance<current.searchChance)) return;
  }
  return {from:b.find(p=>p.id===profile.active),to:b[0],checked:b.length};
}

function ready(s) {
  return !s.paused && !s.focused && s.mode==='normal' && s.view==='home' &&
    s.phase==='result' && s.resultLeft>=5 && !nearRecruit(s) && !s.skillActive &&
    !s.fever.ready && !s.fever.running && s.fever.charge<1750;
}

export class StarFocus {
  next=0;
  constructor(saved,persist) {
    this.saved=saved;
    if (Number.isFinite(saved?.changed)) this.next=saved.changed+900000;
    this.persist=persist;
  }
  observe(c) {
    const state=this.saved;
    if (!state || state.manual || state.pending || !c || !Object.hasOwn(c,'starId')) return;
    if (state.expected!==c.starId) {
      this.persist(this.saved={...state,manual:true});
      return {event:'star-preserved',selected:c.star};
    }
  }
  async attempt(api,s,now,stopped) {
    const state=this.saved;
    if (!state || state.manual || state.pending || !state.expected ||
        state.expected!==s.collection?.starId || now<this.next || !ready(s) || stopped()) return;
    this.next=now+60000;
    const profile=await api.encounters(true);
    if (profile?.active!==state.expected || profile.revision!==s.collection.starRevision) return;
    const sims=[];
    for (const count of [8,40]) {
      if (stopped()) return;
      const sim=await api.simulate([],count);
      if (!sim || sim.epoch!==s.epoch) return;
      sims.push(sim);
    }
    const plan=starPlan(profile,sims);
    this.next=now+900000;
    if (!plan) return {event:'star-review',checked:profile.cases.length,selected:s.collection.star};
    const end=await api.read();
    const guard={};
    for (const key of ['epoch','endTick','formation','progress','equipped','levels']) {
      if (end[key]!==s[key]) return;
      guard[key]=s[key];
    }
    if (!ready(end) || end.collection?.starId!==state.expected ||
        end.collection.starRevision!==profile.revision || stopped()) return;
    const pending={from:state.expected,to:plan.to.id,now};
    this.persist(this.saved={...state,pending});
    const result=await api.selectStar({...pending,guard,revision:profile.revision,
      hunt:profile.hunted,search:profile.search});
    if (result===null) {
      this.persist(this.saved=state);
      return {event:'star-deferred',reason:'changed'};
    }
    const last=await api.read();
    const verified=result?.verified===true && last.collection?.starId===pending.to;
    if (verified) this.persist(this.saved={expected:pending.to,changed:now});
    return {event:'star-focus',...plan,verified};
  }
}
