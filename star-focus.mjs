import {nearRecruit} from './rounds.mjs';

export const personalStarCap=200;
export const selectedCount=c=>c?.starCount ?? c?.copies?.[c?.starId]?.star;
function trackCap(state,c) {
  const count=selectedCount(c);
  if (!Number.isSafeInteger(count) || count<0) return state;
  const belowCap=count<personalStarCap;
  return state.belowCap===belowCap ? state : {...state,belowCap};
}

// Only a complete live roster with a matching collectible can
// invalidate an earlier review. Rotating the search within it cannot.
function huntingStar(c) {
  const ids=c?.huntIds;
  if (!c?.starId || !Number.isSafeInteger(c.huntLimit) || c.huntLimit<=0 ||
      !Array.isArray(ids) || ids.length!==c.huntLimit || !ids.every(Boolean) ||
      new Set(ids).size!==ids.length || !ids.includes(c.search?.id) || !c.search.kind) return;
  return ids.includes(c.starId);
}

function trackStar(state,c) {
  const tracked=trackCap(state,c),hunted=huntingStar(c);
  return hunted===undefined || tracked.hunted===hunted ? tracked : {...tracked,hunted};
}

// Compare opportunities to earn personal star bonuses. This is a
// relative score, not a drop rate or an estimate of realized damage.
// Avoid trading away progress on an ongoing collection search.
export function rankStars(profile,sim,scenario=1,measured) {
  const {listed,cases,search,active}=profile;
  const current=cases.find(c=>c.id===active);
  const target=search ? listed.findIndex(u=>u.id===search.id) : -1;
  if (!current || (search && target<0) || !(Number.isFinite(sim?.damage) && sim.damage>0)) return [];
  const dps=new Map(sim.units.map(u=>[u.id,u.dps]));
  const modeled=profile.damageLevels!==undefined;
  const observed=scenario==='observed';
  if (observed && (!modeled || !listed.every(u=>Array.isArray(u.observed) && u.observed.length===2 &&
      u.observed.every(n=>Number.isFinite(n) && n>=0 && n<=1)))) return [];
  if (modeled && (!Array.isArray(profile.damageLevels) || profile.damageLevels.length!==3 ||
      !profile.damageLevels.every(n=>Number.isInteger(n) && n>0) ||
      !listed.every(u=>Number.isFinite(u.global) && u.global>=0 && u.drops?.length===3 &&
        u.drops.every(pair=>Array.isArray(pair) && pair.length===2 &&
          pair.every(n=>Number.isFinite(n) && n>=0 && n<=1))))) return [];
  // Offline one-copy counterfactuals already include the global bonus.
  // Preserve the cheap estimate for first drops and live comparisons.
  if (measured && cases.some(c=>!Number.isFinite(measured.get(c.id)))) return [];
  const values=listed.map(({id,count,global})=>{
    if (measured?.has(id)) return measured.get(id);
    const personal=count>=personalStarCap ? 0 : (dps.get(id) || 0)*30/sim.damage/(20+count);
    return personal+(modeled?global:0);
  });
  const options=[];
  for (const c of cases) {
    const pos=listed.findIndex(u=>u.id===c.id);
    if (pos<0 || !(listed[pos].count>0) || c.odds.length!==listed.length ||
        !c.odds.every(n=>Number.isFinite(n) && n>=0 && n<=1) ||
        Math.abs(c.odds.reduce((a,b)=>a+b,0)-1)>1e-9) return [];
    const score=c.odds.reduce((a,p,i)=>{
      const rate=modeled ? (observed?listed[i].observed:listed[i].drops[scenario])[Number(i===pos)] :
        (i===pos?1.3:1);
      return a+p*values[i]*rate;
    },0);
    options.push({id:c.id,name:listed[pos].name,score,chance:c.odds[pos],
      searchChance:target<0 ? null : c.odds[target]});
  }
  return options.sort((a,b)=>b.score-a.score);
}

// Personal contributions are rounded separately by the renderer. Require
// the total to agree within the rounding bound before using a normal fight.
export function observedStars(rounds) {
  if (!Array.isArray(rounds) || rounds.length<3 || rounds.length>6) return;
  const totals=new Map(),observed=[];
  let total=0;
  for (const {damage,byUnit} of rounds) {
    const entries=Object.entries(byUnit || {});
    if (!Number.isInteger(damage) || damage<=0 || !entries.length ||
        !entries.every(([,n])=>Number.isInteger(n) && n>=0)) return;
    // Beyond 2^53, summing rounded per-unit damage adds floating point
    // error. Keep the original half-point bound for smaller battles.
    const error=Number.isSafeInteger(damage) ? 0 : Number.EPSILON*damage;
    const sum=entries.reduce((sum,[,n])=>sum+n,0);
    if (!Number.isFinite(sum) || Math.abs(sum-damage)>(entries.length+1)*(.5+error) ||
        !Number.isFinite(total+damage)) return;
    for (const [id,n] of entries) totals.set(id,(totals.get(id)||0)+n);
    total+=damage;
    observed.push(damage);
  }
  if (![...totals.values()].every(Number.isFinite)) return;
  return {observed,damage:total,units:Array.from(totals,([id,n])=>({id,dps:n/30}))};
}

export function observedRanking(profile,sample) {
  if (!sample || !profile.damageLevels || JSON.stringify(profile.observed)!==JSON.stringify(sample.observed))
    return [];
  return rankStars(profile,sample,'observed');
}

// When our selection has left a multi-unit hunt, first exclude
// choices that slow the active guarantee. Only switch to its exact
// owner if the combined chance of the whole hunt improves as well.
function searchAlternative(profile,list,current) {
  const {active,hunted,search,listed,cases}=profile;
  if (!profile.damageLevels || !Array.isArray(hunted) || hunted.length<2 ||
      new Set(hunted).size!==hunted.length || hunted.includes(active) ||
      !hunted.includes(search?.id) || !search.kind || !(current.searchChance>0)) return;
  const [best,next]=list.filter(q=>q.searchChance>=current.searchChance);
  if (best?.id!==search.id || !next || !(best.score>next.score*1.1) ||
      !(best.searchChance>current.searchChance)) return;
  const indexes=hunted.map(id=>listed.findIndex(u=>u.id===id));
  if (indexes.some(i=>i<0)) return;
  const total=id=>{
    const odds=cases.find(c=>c.id===id)?.odds;
    return indexes.reduce((sum,i)=>sum+odds?.[i],0);
  };
  if (total(best.id)>total(active)+1e-12) return best;
}

// Equal global increments can put every hunted unit at the top. Odds
// are summed in roster order, so resolve floating-point ties as a group.
// Only break one for a strict improvement to the active collectible.
function preferredStar(profile,list) {
  const current=list.find(x=>x.id===profile.active),[leader,runner]=list;
  if (!current || !runner || !(leader.score>current.score*1.1)) return;
  const tied=list.filter(x=>leader.score-x.score<=leader.score*1e-12);
  if (tied.length===1 && profile.search && leader.searchChance<current.searchChance)
    return searchAlternative(profile,list,current);
  let winner=leader;
  if (tied.length>1) {
    winner=tied.find(x=>x.id===profile.search?.id);
    if (!winner || !tied.every(x=>x===winner || winner.searchChance>x.searchChance) ||
        !(winner.searchChance>current.searchChance)) return;
  }
  const rival=list[tied.length];
  if (!rival || !(winner.score>rival.score*1.1) ||
      (profile.search && winner.searchChance<current.searchChance)) return;
  return winner;
}

export function starPlan(profile,sims) {
  if (sims.length!==2) return;
  const b=rankStars(profile,sims[1]);
  const to=preferredStar(profile,b);
  if (!to) return;
  const scenarios=profile.damageLevels ? [0,1,2] : [1];
  for (const sim of sims) for (const index of scenarios) {
    const list=rankStars(profile,sim,index);
    if (preferredStar(profile,list)?.id!==to.id) return;
  }
  return {from:b.find(p=>p.id===profile.active),to,checked:b.length};
}

function ready(s,battle=false,opening=false) {
  return !s.paused && !s.focused && s.mode==='normal' && s.view==='home' &&
    (battle ? s.phase==='battle' && s.battleLeft>=(opening?8:3) :
      s.phase==='result' && s.resultLeft>=5) && !nearRecruit(s) && !s.skillActive &&
    !s.fever.ready && !s.fever.running && s.fever.charge<1750;
}

export class StarFocus {
  next=0;
  nextBattle=0;
  constructor(saved,persist) {
    this.saved=saved;
    for (const at of [saved?.changed,saved?.reviewed]) {
      if (Number.isFinite(at)) this.next=Math.max(this.next,at+900000);
    }
    if (saved?.capDue) this.next=0;
    this.persist=persist;
  }
  observe(c) {
    const state=this.saved;
    if (!state || state.manual || state.pending || !c || !Object.hasOwn(c,'starId')) return;
    if (state.expected!==c.starId) {
      this.persist(this.saved={...state,manual:true});
      return {event:'star-preserved',selected:c.star};
    }
    // Persist the edge, including the time between observing it and the
    // next safe settlement. Extra copies cannot keep cancelling backoff.
    const tracked=trackStar(state,c);
    if (tracked===state) return;
    if (state.belowCap && !tracked.belowCap) {
      this.next=this.nextBattle=0;
      this.persist(this.saved={...tracked,capDue:true,capAt:Date.now()});
      return {event:'star-reprice',reason:'personal star cap reached',selected:c.star};
    }
    if (state.hunted && tracked.hunted===false && Number.isFinite(state.reviewed)) {
      // A previous decision to keep the star was priced on the old
      // boost. Preserve the cooldown for a real change across restarts.
      const {reviewed,...withoutReview}=tracked;
      this.next=tracked.capDue || !Number.isFinite(state.changed)?0:state.changed+900000;
      this.nextBattle=0;
      this.persist(this.saved=withoutReview);
      return {event:'star-reprice',reason:'selection left full hunt',selected:c.star};
    }
    this.persist(this.saved=tracked);
  }
  // Use an already idle cooldown or the start of a low-priority
  // critical quote. Protect large stacks and imminent restocks.
  opening(s,now,rounds,item,waitMs,protectPower=false,rejectedSpeed) {
    const state=this.saved;
    if (!state?.expected || state.manual || state.pending || state.expected!==s.collection?.starId ||
        now<this.next || !ready(s) || !(rounds?.length>=3)) return;
    if (waitMs!==undefined) {
      if (item && Number.isFinite(waitMs) && waitMs>=4000 && s.resultLeft>=7.5) return 'supply-wait';
      return;
    }
    // At the personal cap three fresh rounds can otherwise be consumed
    // by a new dose every time. Changing the star resets those rounds.
    // Yield only small leftovers, once per crossing, at a fresh settlement.
    const small=(key,limit)=>Number.isSafeInteger(s.items?.[key]) && s.items[key]>=0 && s.items[key]<=limit;
    const carry=s.rateCapped;
    // Reservation for a future dose can also hide an idle settlement.
    // A small unpriced remainder must not strand an out-of-roster star.
    const idle=!item || (['attack_up','crit_mult_up'].includes(item) && s.items?.[item]>0);
    const outside=idle && state.hunted===false && small('attack_up',3) && small('crit_mult_up',3);
    const rate=item==='crit_rate_up' && small('attack_up',0) && small('crit_mult_up',0);
    // A well can leave both stacks above three for several cooldowns.
    // Give an out-of-hunt incumbent one review after two intervals,
    // without competing with large batches, speed or paid training.
    const last=Math.max(state.changed??0,state.reviewed??0);
    // A weak speed stack can persist across several well collections.
    // The prior rejection only schedules a fresh star comparison. It
    // must not replace an active speed audit or a verified nomination.
    const weak=!!rejectedSpeed && rejectedSpeed.epoch===s.epoch &&
      now>=rejectedSpeed.at && now-rejectedSpeed.at<120000 &&
      rejectedSpeed.amount===s.items?.speed_up && small('speed_up',51) && rejectedSpeed.amount>13 &&
      rejectedSpeed.gain>0 && rejectedSpeed.gain<=.005;
    const wellGap=s.well && s.stage20Pack===false && s.supply20===false &&
      state.hunted===false && Number.isSafeInteger(last) && last>0 && now-last>=1800000 &&
      (idle || item==='crit_rate_up' || (weak && item==='speed_up')) &&
      small('attack_up',96) && small('crit_mult_up',96) && (small('speed_up',0) || weak);
    const lateWell=wellGap && [7,8,9,10].includes(s.raidBest);
    if ((lateWell || (s.raidBest===7 && (outside || rate) && small('speed_up',38))) &&
        !protectPower && s.resultLeft>=9 && s.fever.charge<1650 && Number.isSafeInteger(s.items.crit_rate_up) &&
        s.items.crit_rate_up>=192 && huntingStar(s.collection)===false && carry &&
        s.surplusCarry===carry && observedStars(rounds) &&
        rounds.slice(-3).every(r=>r.rateCapped===carry && r.byUnit[carry]>=r.damage*.999999 &&
          r.byUnit[carry]<=r.damage))
      return rate?'outside-hunt-before-rate':outside?'outside-hunt-gap':'outside-hunt-well';
    if (!item) return;
    const count=selectedCount(s.collection);
    if (state.capDue && Number.isSafeInteger(count) && count>=personalStarCap &&
        small('crit_rate_up',95) && small('speed_up',51) && observedStars(rounds)) {
      if (s.resultLeft>=9.4 && s.fever.charge<1650 && small('attack_up',13) &&
          small('crit_mult_up',13)) return 'star-cap';
      // The last pack can consume every low-stock opening. After a full
      // review interval allow one remaining stack, never a pair or raid
      // stock. Older saved cap notices only record the last review.
      const since=state.capAt??state.reviewed;
      if (!protectPower && Number.isSafeInteger(since) && since>0 && now-since>=900000 &&
          s.resultLeft>=9 && s.fever.charge<1400 && small('attack_up',56) && small('crit_mult_up',56) &&
          (s.items.attack_up===0)!==(s.items.crit_mult_up===0)) return 'star-cap-after-pack';
    }
    if (item==='crit_rate_up' && s.resultLeft>=9 && s.items?.crit_rate_up>=12 &&
        s.items.crit_rate_up<192 && s.items.attack_up===0 && s.items.crit_mult_up===0 &&
        carry && rounds.slice(-3).every(r=>r.rateCapped===carry && r.damage>0 &&
          r.byUnit?.[carry]>=r.damage*.9999 && r.byUnit[carry]<=r.damage)) return 'before-rate';
  }
  async attempt(api,s,now,stopped,rounds,{holdOnly=false}={}) {
    const state=this.saved;
    if (!state || state.manual || state.pending || !state.expected ||
        state.expected!==s.collection?.starId || now<this.next || !ready(s,holdOnly,true) || stopped()) return;
    if (holdOnly && (now<this.nextBattle || !api.elixirControl || !rounds || rounds.length<3)) return;
    const sample=observedStars(rounds);
    // A build change can clear the normal-round tracker just before a
    // review. Don't consume a 15-minute interval on a simulation-only hold.
    if (rounds!==undefined && !sample) {
      if (holdOnly) return;
      this.next=now+10000;
      return {event:'star-deferred',reason:'normal samples'};
    }
    // A spare battle opening can confirm the incumbent. It must never
    // delay a settlement review or reuse a proposed change at settlement.
    if (holdOnly) this.nextBattle=now+60000;
    else this.next=now+60000;
    const sims=[];
    if (api.elixirControl) {
      const both=await api.elixirControl(s.favoriteTimes,holdOnly?undefined:s.endTick);
      if (!both || both.epoch!==s.epoch || ![both.screen,both.damage].every(n=>Number.isInteger(n) && n>0) ||
          !Array.isArray(both.units) || !both.units.length || !Array.isArray(both.prefixDps) ||
          both.prefixDps.length!==both.units.length ||
          !both.prefixDps.every(n=>Number.isInteger(n) && n>=0) ||
          !both.units.every(u=>Number.isInteger(u.dps) && u.dps>=0)) return;
      sims.push({damage:both.screen,units:both.units.map((u,i)=>({id:u.id,dps:both.prefixDps[i]}))},both);
    } else for (const count of [8,40]) {
      if (stopped()) return;
      const sim=await api.simulate([],count);
      if (!sim || sim.epoch!==s.epoch) return;
      sims.push(sim);
    }
    if (stopped()) return;
    const profile=await api.encounters(true,sims[1].damage,sample?.observed);
    if (profile?.active!==state.expected || profile.revision!==s.collection.starRevision) return;
    const plan=starPlan(profile,sims);
    const observed=observedRanking(profile,sample);
    const choice=preferredStar(profile,observed);
    const first=choice??observed[0],next=observed.find(x=>x!==first);
    const actual=first && next ? {rounds:sample.observed.length,winner:first.name,score:first.score,
      runner:next.name,second:next.score} : undefined;
    const end=await api.read();
    const guard={};
    for (const key of ['epoch','endTick','formation','progress','equipped','levels']) {
      if (end[key]!==s[key]) return;
      guard[key]=s[key];
    }
    if (!ready(end,holdOnly) || end.collection?.starId!==state.expected ||
        end.collection.starRevision!==profile.revision || stopped() ||
        JSON.stringify(profile.search)!==JSON.stringify(s.collection.search) ||
        JSON.stringify(profile.search)!==JSON.stringify(end.collection.search) ||
        JSON.stringify(s.collection.hunt)!==JSON.stringify(end.collection.hunt) ||
        (s.collection.huntIds && (JSON.stringify(s.collection.huntIds)!==JSON.stringify(profile.hunted) ||
          JSON.stringify(s.collection.huntIds)!==JSON.stringify(end.collection.huntIds)))) return;
    if (holdOnly && (plan || !actual || first.id!==state.expected ||
        !sims.every(sim=>[0,1,2].every(i=>rankStars(profile,sim,i)[0]?.id===state.expected)))) return;
    if (rounds!==undefined && !actual) return {event:'star-deferred',reason:'observed data'};
    if (!plan) {
      const [winner,runner]=rankStars(profile,sims[1]);
      if (!winner) return;
      this.persist(this.saved=trackStar({...state,reviewed:now,capDue:false},end.collection));
      this.next=now+900000;
      return {event:'star-review',checked:profile.cases.length,selected:s.collection.star,
        ...(holdOnly?{holdOnly:true}:{}),
        damageLevels:profile.damageLevels,actual,winner:winner.name,score:winner.score,
        runner:runner?.name,second:runner?.score};
    }
    if ((profile.damageLevels || rounds!==undefined) && (!actual || choice?.id!==plan.to.id))
      return {event:'star-deferred',reason:actual?'observed ranking':'normal samples',actual};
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
    if (verified) {
      this.next=now+900000;
      this.persist(this.saved=trackStar({expected:pending.to,changed:now},last.collection));
    }
    return {event:'star-focus',...plan,actual,verified};
  }
}
