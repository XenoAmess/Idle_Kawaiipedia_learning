import {replay,sameForecast} from './replay.mjs';
import {scenario} from './growth.mjs';
import {stickerFloor} from './board-layout.mjs';

function extra(m,id,key) {
  const old=m.world[key],row=old.byUnit[id];
  const byUnit={...old.byUnit,[id]:{...row,count:(row?.count || 0)+1}};
  return {...m,world:{...m.world,[key]:{...old,byUnit,revision:old.revision+1}}};
}

function mounted(m,id,board,kind) {
  const old=m.world.pinboard,placed=[...old.placed,{board,kind,unitId:id}];
  return {...m,world:{...m.world,pinboard:{...old,placed,revision:old.revision+1}}};
}

// Value only the first, automatically worn pair. Both native drop
// chances must already be certain at the low damage case with no boosts.
// Sample equipment on private containers, never on the live RNG stream.
export async function firstKitValue(e,m,p,u,delta) {
  const id=u.id,owner=m.world.equipment.byUnit[id];
  if (!u.firstGear || !u.targetOnly || !u.eligible || owner?.items?.length!==0 ||
      !owner.equipped || owner.equipped.weapon || owner.equipped.jewel) return 0;
  const overkill=m.reference.damage*.65/3/u.hp,matches=p.star===id;
  const slots=['jewel','weapon'];
  if (!(overkill>=1) || slots.some(slot=>e.stars.starAdjustedDropRate(
    e.gear.equipmentDropRate(slot,overkill,p.targetMultiplier),matches)!==1)) return 0;
  const qualityBonus=e.stars.starQualityBonus(p.quality,matches),trials=[];
  for (let i=1;i<=12;i++) {
    const equipment=e.equipment.createEquipmentState(),unit=m.world.units[id];
    let seed=Math.imul(i,0x9e3779b9);
    const random=()=>((seed=(Math.imul(1664525,seed)+1013904223)>>>0)/4294967296);
    for (const slot of slots) {
      const item=e.equipment.generateEquipment(equipment,unit,slot,{random,overkill,qualityBonus,now:1});
      if (!e.equipment.receiveEquipment(equipment,unit,item).equipped) return 0;
    }
    const byUnit={...m.world.equipment.byUnit,[id]:equipment.byUnit[id]};
    const trial={...m,world:{...m.world,equipment:{...m.world.equipment,byUnit}}};
    const gain=await delta(trial,8);
    if (!Number.isFinite(gain) || gain<-.001) return 0;
    trials.push({gain,trial});
    if (i===3 && trials.every(t=>t.gain<.001)) return 0;
  }
  trials.sort((a,b)=>a.gain-b.gain);
  // Ignore the lucrative upper tail. Reject a harmful low roll and
  // reconfirm the lower quartile at higher sample count.
  const q=trials[3];
  if (!(q.gain>=.001) || !(await delta(trials[0].trial,40)>=0)) return 0;
  const gain=Math.min(q.gain,await delta(q.trial,40));
  return gain>=.001?gain:0;
}

// At most one payout before the 30-minute review (~90 ordinary rounds).
// An earlier first drop wakes a new quote instead of earning this again.
export const firstKitRate=(u,chance)=>u.targetOnly && u.kit>0 ?
  u.kit*(-Math.expm1(90*Math.log1p(-chance)))/90 : 0;

// Simulate a first Q6 jewel only where a lower-quality jewel is already
// worn. Generated items belong to private copies with distinct IDs.
export async function priceJewels(e,m,units,values,delta) {
  const eligible=units.filter(u=>u.eligible && u.seekJewel && !u.firstGear);
  const trials=[];
  const probe=(id,index,n)=>{
    const owner=m.world.equipment.byUnit[id];
    const equipment=e.equipment.createEquipmentState();
    let seed=Math.imul(index,0x9e3779b9);
    const random=()=>((seed=(Math.imul(1664525,seed)+1013904223)>>>0)/4294967296);
    const item=e.equipment.generateEquipment(equipment,m.world.units[id],'jewel',{quality:6,random,now:1});
    item.instanceId='trial-jewel-'+id;
    const worn={...owner,equipped:{...owner.equipped,jewel:item.instanceId},
      items:owner.items.map(i=>i.instanceId===owner.equipped.jewel?item:i)};
    const byUnit={...m.world.equipment.byUnit,[id]:worn};
    return delta({...m,world:{...m.world,equipment:{...m.world.equipment,byUnit}}},n);
  };
  for (const {id} of eligible) {
    const owner=m.world.equipment.byUnit[id];
    const old=owner?.items.find(i=>i.instanceId===owner.equipped.jewel);
    if (!old || old.slot!=='jewel' || old.locked || old.legacy || !(old.quality>=1 && old.quality<6)) continue;
    const first=await probe(id,2,2);
    if (!(first>.01)) continue;
    const floor=Math.min(first,await probe(id,7,2));
    if (floor>.01) trials.push({id,floor});
  }
  // A single finalist per rarity bounds the CPU cost. Screen for a
  // consistent team effect, independent of the owner's personal damage.
  for (const {id} of trials.sort((a,b)=>b.floor-a.floor).slice(0,1)) {
    const rolls=[];
    for (let k=1;k<=8;k++) rolls.push({k,gain:await probe(id,k,8)});
    if (rolls.some(r=>!Number.isFinite(r.gain) || r.gain<=0)) continue;
    rolls.sort((a,b)=>a.gain-b.gain);
    if (!(rolls[2].gain>.01) || !(await probe(id,rolls[0].k,40)>0)) continue;
    const gain=Math.min(rolls[2].gain,await probe(id,rolls[2].k,40));
    if (gain>.01) values[id].upgrade=gain;
  }
}

export function jewelRate(u,probability,active) {
  if (!(u.upgrade>0)) return 0;
  const chance=probability*(active?u.onJewel:u.offJewel);
  return u.upgrade*(-Math.expm1(90*Math.log1p(-chance)))/90;
}

// Use the smaller magnitude only when both panels agree on direction.
export function confirmedStar(short,long) {
  return short*long>0 ? Math.sign(short)*Math.min(Math.abs(short),Math.abs(long)) : 0;
}

// The native estimates share a prefix of draws. Agreement on 8 and 40
// can still be driven by the same few battles. Resolve material outliers
// on a longer panel before charging a penalty or crediting a large gain.
const material=.003;
export function resolvedStar({value,chosen,global},long) {
  // A reversal earns no personal premium. If the longer panel supports
  // a gain, count at most the known increase in shared attack.
  const final=value<0 && long>0 ? Math.min(global,long) : confirmedStar(value,long);
  return chosen ? final : Math.min(final,global);
}

export async function priceStar(first,probe,{chosen,priority,review,global},defer) {
  if (!chosen && first>=-material) return Math.min(first,global);
  if (!chosen && !review) return 0;
  const short=await probe(8);
  if (chosen && !priority && Math.abs(short)<=material) return short;
  const value=confirmedStar(short,await probe(40));
  if (Math.abs(value)>material) {
    const job={value,chosen,global};
    return defer ? defer(job) : resolvedStar(job,await probe(160));
  }
  return chosen ? value : Math.min(value,global);
}

// Marginal log team damage on private combat snapshots. Screen every
// first or repeat star, including support traits with negligible own DPS.
export async function longStarDamage(estimate,m,id) {
  return (await replay(estimate,id==null?m:extra(m,id,'stars'),{samples:160})).damage;
}

export async function measureValues(engine,m,p,defer) {
  const base=new Map(),values={},tiers={};
  const measure=(snapshot,samples)=>replay(engine.estimate,snapshot,{samples});
  for (const n of [2,8,40]) base.set(n,await measure(m,n));
  if (!sameForecast(m.reference,base.get(8))) throw Error('Hunt replay mismatch');
  const delta=async (v,n)=>{
    if (!base.has(n)) base.set(n,await measure(m,n));
    return Math.log((await measure(v,n)).damage/base.get(n).damage);
  };
  const confirmed=async v=>Math.min(await delta(v,8),await delta(v,40));
  const groups=Map.groupBy(p.listed.filter(u=>m.world.units[u.id]),u=>u.rare);
  for (const group of groups.values()) {
    const attack=engine.sacraments.collectionBonuses(m.world).attack;
    const first=group[0].id;
    const relic=await confirmed(extra(m,first,'relics'));
    const sacrament=await confirmed(extra(m,first,'sacraments'));
    const upgrades=[];
    for (const u of group) {
      const {id,tier,raised}=u;
      const star=await delta(extra(m,id,'stars'),2);
      values[id]={star,relic,sacrament};
      if (u.firstGear) values[id].kit=await firstKitValue(engine,m,p,u,delta);
      if (tier && !raised && engine.zenithTable[id]) {
        const trial=scenario(m,id,{zenith:engine.zenithTable[id]});
        upgrades.push({id,tier,gain:await delta(trial,2)});
      }
    }
    for (const {id,tier} of upgrades.sort((a,b)=>b.gain-a.gain).slice(0,3)) {
      const trial=scenario(m,id,{zenith:engine.zenithTable[id]});
      const gain=await delta(trial,8);
      if (gain<=(tiers[tier]?.gain || 0)) continue;
      const verified=Math.min(gain,await delta(trial,40));
      if (verified>(tiers[tier]?.gain || 0)) tiers[tier]={id,gain:verified};
    }
    await priceJewels(engine,m,group,values,delta);
    const top=fn=>group.toSorted((a,b)=>fn(b.id)-fn(a.id)).slice(0,4).map(u=>u.id);
    const chosen=new Set([...top(id=>values[id].star),...top(id=>m.reference.dps[id]),
      ...group.filter(u=>p.hunted.includes(u.id) || u.id===p.star || values[u.id].upgrade).map(u=>u.id)]);
    // Bound extra reviews outside the shortlist. Do not debit a large
    // unverified two-draw loss even if the review budget is exhausted.
    const worst=new Set(group.filter(u=>!chosen.has(u.id) && values[u.id].star < -material)
      .sort((a,b)=>values[a.id].star-values[b.id].star).slice(0,4).map(u=>u.id));
    for (const {id} of group) {
      const count=m.world.stars.byUnit[id]?.count || 0;
      const global=engine.stars.starGlobalAttack;
      const shared=Math.log1p((global(count+1)-global(count))/(1+attack));
      const first=values[id].star;
      let copy;
      values[id].star=await priceStar(first,n=>delta(copy??=extra(m,id,'stars'),n),{
        chosen:chosen.has(id),review:worst.has(id),global:shared,
        priority:p.hunted.includes(id) || p.star===id || values[id].upgrade
      },defer && (job=>defer({id,...job})));
      if (!chosen.has(id)) continue;
      for (const kind of ['sticker','pin']) {
        let best=0;
        for (const b of p.boards) if (b[kind]>0) {
          const trial=mounted(m,id,b.board,kind),floor=Math.log1p(stickerFloor(p.boards,b.board,kind));
          const screen=await delta(trial,8);
          if (screen<=best || screen<floor) continue;
          const v=Math.min(screen,await delta(trial,40));
          if (v>=floor) best=Math.max(best,v);
        }
        values[id][kind]=best;
      }
    }
  }
  for (const u of p.listed) if (values[u.id]) values[u.id].zenith=tiers[u.tier]?.gain || 0;
  return {values,tiers};
}

// The guarantee truncates a geometric wait at N remaining wins.
// 1/E[min(T,N)] - p is the increment above natural repeated drops.
export function pityBonus(p,n) {
  if (p===0) return 1/n;
  return p/(-Math.expm1(n*Math.log1p(-p)))-p;
}

// Long-run ordinary battles. Pacing can postpone reel wins; the
// unboosted and bonus draws are priced before mixing, never afterwards.
export function huntRolls(enemyBoost,reel) {
  const chance=n=>Number.isFinite(n) && n>=0 && n<=1;
  const multiplier=n=>Number.isFinite(n) && n>=1;
  if (!Array.isArray(enemyBoost) || enemyBoost.length!==2 ||
      !enemyBoost.every(b=>chance(b?.chance) && multiplier(b.multiplier)) ||
      !reel || ![reel.trinityShare,reel.bonusSeven,reel.trinityBonusSeven].every(chance))
    throw Error('Unknown hunt boost distribution');
  const enemies=[[1,1-enemyBoost[0].chance-enemyBoost[1].chance],
    ...enemyBoost.map(b=>[b.multiplier,b.chance])];
  const {odds,boost}=reel,tiers=['element','prism','double','pickup','seven'];
  const jackpot=odds.seven*((1-reel.trinityShare)*reel.bonusSeven+reel.trinityShare*reel.trinityBonusSeven);
  const draws=[[1,1-tiers.reduce((sum,k)=>sum+odds[k],0)],
    ...tiers.map(k=>[boost[k],odds[k]-(k==='seven'?jackpot:0)]),[boost.jackpot,jackpot]];
  if (![...enemies,...draws].every(([value,weight])=>multiplier(value)&&chance(weight)))
    throw Error('Invalid hunt boost odds');
  return enemies.flatMap(([enemy,p])=>draws.map(([boost,q])=>({enemy,boost,weight:p*q})))
    .filter(x=>x.weight>0);
}

// The spawn pool still uses the selected party during FEVER. Only the
// drop-side target bonus disappears. Learn the fraction of encounters,
// including extensions, from the same kind of battles being valued.
export function feverMix(events) {
  let observed=0,count=0;
  for (let i=events.length-1;i>=0 && observed<1200;i--) {
    const e=events[i];
    if (e.event==='log-gap') break;
    if (!['round','excluded-round','fever-round'].includes(e.event) ||
        !Number.isSafeInteger(e.feverRound) || e.feverRound<0 || e.feverRound>9 ||
        !Number.isFinite(e.damage) || e.damage<=0) continue;
    observed++;
    if (e.feverRound>0) count++;
  }
  return {observed,count,share:observed>=300 ? count/observed : 0};
}

export function feverDraws(e,p,share) {
  if (!(Number.isFinite(share) && share>=0 && share<=1)) throw Error('Invalid FEVER share');
  if (!share) return;
  const {damageMultiplier,dropMultiplier}=e.fever;
  if (![damageMultiplier,dropMultiplier].every(n=>Number.isFinite(n) && n>=1))
    throw Error('Unknown FEVER multipliers');
  const rolls=huntRolls(p.enemyBoost,{...e.reel,odds:e.reel.feverOdds,boost:e.reel.feverBoost})
    .map(row=>({...row,boost:row.boost*dropMultiplier}));
  return {share,damageMultiplier,rolls};
}

export function dropValues(e,p,values,damage,rolls=[{enemy:1,boost:1,weight:1}],fever) {
  if (!(Number.isFinite(damage) && damage>0 && Number.isFinite(p.quality) && p.targetMultiplier>=1))
    throw Error('Invalid hunt inputs');
  return p.listed.map(u=>{
    const v=values[u.id] || {};
    const matches=u.id===p.star,qualityBonus=e.stars.starQualityBonus(p.quality,matches);
    const overkill=damage/u.hp;
    const upgrade=u.seekJewel && v.upgrade>0 && overkill>=1?v.upgrade:0;
    function rates(target,overkill,draws) {
      const q6=upgrade?e.gear.equipmentQualityWeights(e.gear.equipmentQualityProgress(overkill)*
        (1+Math.max(0,qualityBonus)))[5]/100:0;
      if (!(q6>=0 && q6<=1)) throw Error('Invalid jewel quality odds');
      const mean={star:0,relic:0,sacrament:0,pin:0,sticker:0,zenith:0};
      for (const {enemy,boost,weight} of draws) {
        const acquisition=target*enemy;
        const common={overkill,acquisition,qualityBonus,matches};
        const boosted=value=>Math.min(1,value*boost);
        const star=boosted(e.stars.starFinalDropRate(common));
        const adjust=rate=>boosted(e.stars.starAdjustedDropRate(rate(overkill,acquisition,qualityBonus),matches));
        const rates={star,relic:adjust(e.relics.relicDropRate),sacrament:adjust(e.sacraments.sacramentDropRate),
          pin:e.pinboard.pinDropChance(star),sticker:boosted(e.pinboard.stickerDropChance(common)),
          zenith:u.tier?e.zenith.zenithDropChance({overkill,acquisition:enemy,qualityBonus,boost:target*boost}):0};
        if (upgrade) {
          const drop=e.gear.equipmentDropRate('jewel',overkill,acquisition);
          rates.jewel=q6*boosted(e.stars.starAdjustedDropRate(drop,matches));
          mean.jewel ??= 0;
        }
        for (const [k,n] of Object.entries(rates)) {
          if (!Number.isFinite(n) || n<0 || n>1) throw Error('Invalid drop odds');
          mean[k]+=weight*n;
        }
      }
      for (const k of Object.keys(mean)) mean[k]=Math.min(1,mean[k]);
      return mean;
    }
    const off=rates(1,overkill,rolls),on=rates(p.targetMultiplier,overkill,rolls);
    const price=r=>overkill>=1?Object.keys(r).reduce((sum,k)=>sum+(v[k] || 0)*r[k],0):0;
    if (fever && overkill>=1) {
      // Price each curve and cap it before averaging. A single FEVER
      // quote is shared by targeted and untargeted drops. Do not assume
      // occasional FEVER victories sustain a normal farming target.
      const hot=rates(1,overkill*fever.damageMultiplier,fever.rolls);
      for (const r of [off,on]) for (const k of Object.keys(r))
        r[k]=r[k]*(1-fever.share)+hot[k]*fever.share;
    }
    // Native availability, not estimated damage, determines whether a
    // non-gear search can run. Keep room objects and full boards eligible.
    const searches=u.missing.map(({kind,wins})=>{
      const bonus=v[kind]>0 && overkill>=1 && Object.hasOwn(on,kind) ?
        v[kind]*pityBonus(on[kind],Math.max(1,600-wins)) : 0;
      return {id:u.id,kind,wins,bonus};
    });
    return {...u,off:price(off),on:price(on),kit:u.firstGear?v.kit:0,
      upgrade,onJewel:on.jewel,offJewel:off.jewel,searches,rates:on};
  });
}

const sameGoal=(a,b)=>a?.id===b?.id && a?.kind===b?.kind;
const extraTurns=3;

// One last-bit difference in team damage can otherwise nominate three
// different owners for the same return. Use a transitive rank key, not
// pairwise tolerances. Always price the chosen roster at full precision.
const rank=value=>Number(value.toPrecision(10));

// Give every incomplete target one block. Spend the remaining blocks
// on the highest incremental return per ordinary encounter.
function queueFor(all,list,a) {
  const queue=all.filter(u=>u.pick && list.includes(u.id)).map(u=>({
    ...u.pick,name:u.name,rate:a[u.i]*u.pick.bonus
  })).sort((x,y)=>rank(y.rate)-rank(x.rate) || y.wins-x.wins || list.indexOf(x.id)-list.indexOf(y.id));
  return queue.map(({id,name,kind,wins,rate},i)=>({id,name,kind,wins,rate,
    turns:1+(i===0 && rate>0?extraTurns:0)}));
}

// Also split groups by whether they need a search block. A fixed
// composition fixes the denominator of the time shares and the native
// encounter probabilities. Select the top k margins, then allow a
// single substitution for the target that earns extra turns.
export function optimizeHunts(rows,capacity,odds,{ids,search,star,cd,preferred}) {
  if (!Number.isSafeInteger(capacity) || capacity<1 || ids.length>capacity ||
      !rows.length || new Set(rows.map(r=>r.id)).size!==rows.length) throw Error('Invalid hunt dimensions');
  const all=rows.map((u,i)=>({...u,i,pick:u.searches.toSorted((a,b)=>rank(b.bonus)-rank(a.bonus) ||
    b.wins-a.wins || Number(sameGoal(b,search))-Number(sameGoal(a,search)))[0]}));
  const eligible=all.filter(u=>u.eligible);
  const required=Math.min(capacity,eligible.length);
  if (!required || ids.length>required) throw Error('Missing eligible hunt targets');
  // Fill slots first, then maximize distinct owners with a native
  // non-equipment choice, even when the estimated bonus is zero.
  const requiredSearches=Math.min(required,eligible.filter(u=>u.pick).length);
  const groups=[...Map.groupBy(eligible,u=>
    u.id===star || u.id===cd ? 'id/'+u.id : 'rare/'+u.rare+'/'+!!u.pick+'/'+!!u.targetOnly).values()];
  const checked=list=>{
    const a=odds(list);
    if (a.length!==rows.length || a.some(x=>!(x>=0 && x<=1)) ||
        Math.abs(a.reduce((x,y)=>x+y,0)-1)>1e-9) throw Error('Invalid encounter odds');
    return a;
  };
  const price=list=>{
    const a=checked(list),queue=queueFor(all,list,a);
    const total=queue.reduce((sum,x)=>sum+x.turns,0);
    const goal=queue[0],targets=[];
    let score=0;
    for (const u of all) {
      const active=list.includes(u.id);
      const choice=active && queue.find(x=>x.id===u.id);
      const bonus=choice?u.pick.bonus*choice.turns/total:0;
      const first=active?firstKitRate(u,a[u.i]):0;
      const jewel=jewelRate(u,a[u.i],active);
      score+=a[u.i]*((active?u.on:u.off)+bonus)+first+jewel;
      if (active) targets.push({id:u.id,name:u.name,chance:a[u.i],yield:a[u.i]*(u.on+bonus)+first+jewel,
        ...(first>0?{first,kit:u.kit}:{}),...(jewel>0?{jewel,upgrade:u.upgrade,chanceQ6:u.onJewel}:{})});
    }
    return {ids:list,search:goal?{id:goal.id,kind:goal.kind}:null,score,targets,queue};
  };
  const current=price(ids);
  let patterns=0,combinations=0;
  const bySize={};
  function evaluate(parts,size) {
    const searches=parts.reduce((sum,{group,n})=>sum+(group[0].pick?n:0),0);
    if (searches!==Math.min(size,requiredSearches)) return;
    const selected=parts.flatMap(({group,n})=>group.slice(0,n).map(u=>u.id));
    const a=checked(selected);
    patterns++;
    let ways=1;
    const blocks=extraTurns+searches;
    for (const part of parts) {
      const {group,n}=part;
      for (let i=1;i<=n;i++) ways=ways*(group.length-i+1)/i;
      const on=a[group[0].i],off=n<group.length?a[group[n].i]:0;
      const ranked=group.map(u=>{
        const share=(u.pick?.bonus || 0)*on/blocks;
        const jewel=jewelRate(u,on,true)-jewelRate(u,off,false);
        return {u,margin:on*u.on-off*u.off+share+firstKitRate(u,on)+jewel,extra:share*extraTurns};
      }).sort((x,y)=>rank(y.margin)-rank(x.margin) ||
        Number(ids.includes(y.u.id))-Number(ids.includes(x.u.id)) || x.u.i-y.u.i);
      part.ranked=ranked;
    }
    combinations+=Math.round(ways);
    let gain=0,replace;
    for (const {ranked,n} of parts) {
      for (const [i,x] of ranked.entries()) {
        const extra=x.extra+(i<n?0:x.margin-ranked[n-1].margin);
        if (rank(extra)>rank(gain)) {
          gain=extra;
          replace=i<n?null:[ranked[n-1].u.id,x.u.id];
        }
      }
    }
    const list=parts.flatMap(({ranked,n})=>ranked.slice(0,n).map(x=>x.u.id));
    if (replace) list[list.indexOf(replace[0])]=replace[1];
    const candidate=price(list);
    const prior=bySize[size];
    const kept=team=>team.ids.filter(id=>ids.includes(id)).length;
    if (!prior || rank(candidate.score)>rank(prior.score) ||
        (rank(candidate.score)===rank(prior.score) && kept(candidate)>kept(prior)))
      bySize[size]=candidate;
  }
  function enumerate(start,parts,size) {
    if (size) evaluate(parts,size);
    for (let i=start;i<groups.length && size<required;i++) {
      const group=groups[i];
      for (let n=1;n<=Math.min(group.length,required-size);n++)
        enumerate(i+1,[...parts,{group,n}],size+n);
    }
  }
  enumerate(0,[],0);
  // Shorter lists are diagnostics only, even if they score higher.
  // Different sums can give tied owners different last bits. Reprice
  // the central lineup with this panel's own odds and guarantee choices.
  // Use a fixed reference, never a tolerance in the sort comparator.
  const top=bySize[required];
  if (Array.isArray(preferred) && preferred.length===required && new Set(preferred).size===required &&
      preferred.every(id=>eligible.some(u=>u.id===id)) && preferred.some((id,i)=>id!==top.ids[i])) {
    const other=price(preferred);
    const gap=Math.abs(top.score-other.score);
    if (other.queue.length===requiredSearches && gap<=8*Number.EPSILON*Math.abs(top.score)) bySize[required]=other;
  }
  return {current,best:bySize[required],bySize,patterns,combinations,capacity,required,requiredSearches};
}

export function huntOdds(e,p,ids) {
  const included=u=>!u.targetOnly || ids.includes(u.id);
  const pool=p.listed.filter(included);
  const odds=e.stars.starEncounterProbabilities(pool,p.weights,ids,p.star,p.cd);
  if (odds.length!==pool.length) throw Error('Invalid native encounter pool');
  let i=0;
  return p.listed.map(u=>included(u)?odds[i++]:0);
}

export function compareHunts(e,p,values,damage,share=0) {
  const odds=ids=>huntOdds(e,p,ids);
  const native=odds(p.hunted);
  if (native.length!==p.baseline.length || native.some((n,i)=>Math.abs(n-p.baseline[i])>1e-12))
    throw Error('Live encounter mismatch');
  const rolls=huntRolls(p.enemyBoost,e.reel);
  const fever=feverDraws(e,p,share);
  const panel=(k,preferred)=>optimizeHunts(dropValues(e,p,values,k*damage,rolls,fever),p.capacity,odds,
    {ids:p.hunted,search:p.search,star:p.star,cd:p.cd?.id,preferred});
  const central=panel(1);
  return [panel(.65,central.best.ids),central,panel(1.35,central.best.ids)];
}
