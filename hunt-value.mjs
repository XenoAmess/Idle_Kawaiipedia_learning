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

// Marginal log team damage on private combat snapshots. Screen every
// first or repeat star, including support traits with negligible own DPS.
export async function measureValues(engine,m,p) {
  const base=new Map(),values={},tiers={};
  const measure=(snapshot,samples)=>replay(engine.estimate,snapshot,{samples});
  for (const n of [2,8,40]) base.set(n,await measure(m,n));
  if (!sameForecast(m.reference,base.get(8))) throw Error('Hunt replay mismatch');
  const delta=async (v,n)=>Math.log((await measure(v,n)).damage/base.get(n).damage);
  const confirmed=async v=>Math.min(await delta(v,8),await delta(v,40));
  const groups=Map.groupBy(p.listed.filter(u=>m.world.units[u.id]),u=>u.rare);
  for (const group of groups.values()) {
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
    const top=fn=>group.toSorted((a,b)=>fn(b.id)-fn(a.id)).slice(0,4).map(u=>u.id);
    const chosen=new Set([...top(id=>values[id].star),...top(id=>m.reference.dps[id]),
      ...group.filter(u=>p.hunted.includes(u.id) || u.id===p.star).map(u=>u.id)]);
    for (const {id} of group) if (!chosen.has(id)) {
      // A two-sample outlier alone cannot earn a personal bonus.
      const count=m.world.stars.byUnit[id]?.count || 0;
      const global=engine.stars.starGlobalAttack;
      const attack=engine.sacraments.collectionBonuses(m.world).attack;
      const floor=Math.log1p((global(count+1)-global(count))/(1+attack));
      values[id].star=Math.min(floor,values[id].star);
    }
    for (const id of chosen) {
      const copy=extra(m,id,'stars');
      const screen=await delta(copy,8);
      values[id].star=screen>.003 || p.hunted.includes(id) || p.star===id ?
        Math.min(screen,await delta(copy,40)) : screen;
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

export function dropValues(e,p,values,damage,rolls=[{enemy:1,boost:1,weight:1}]) {
  if (!(Number.isFinite(damage) && damage>0 && Number.isFinite(p.quality) && p.targetMultiplier>=1))
    throw Error('Invalid hunt inputs');
  return p.listed.map(u=>{
    const v=values[u.id] || {};
    const matches=u.id===p.star,qualityBonus=e.stars.starQualityBonus(p.quality,matches);
    const overkill=damage/u.hp;
    function rates(target) {
      const mean={star:0,relic:0,sacrament:0,pin:0,sticker:0,zenith:0};
      for (const {enemy,boost,weight} of rolls) {
        const acquisition=target*enemy;
        const common={overkill,acquisition,qualityBonus,matches};
        const boosted=value=>Math.min(1,value*boost);
        const star=boosted(e.stars.starFinalDropRate(common));
        const adjust=rate=>boosted(e.stars.starAdjustedDropRate(rate(overkill,acquisition,qualityBonus),matches));
        const rates={star,relic:adjust(e.relics.relicDropRate),sacrament:adjust(e.sacraments.sacramentDropRate),
          pin:e.pinboard.pinDropChance(star),sticker:boosted(e.pinboard.stickerDropChance(common)),
          zenith:u.tier?e.zenith.zenithDropChance({overkill,acquisition:enemy,qualityBonus,boost:target*boost}):0};
        for (const [k,n] of Object.entries(rates)) {
          if (!Number.isFinite(n) || n<0 || n>1) throw Error('Invalid drop odds');
          mean[k]+=weight*n;
        }
      }
      for (const k of Object.keys(mean)) mean[k]=Math.min(1,mean[k]);
      return mean;
    }
    const off=rates(1),on=rates(p.targetMultiplier);
    const price=r=>overkill>=1?Object.keys(r).reduce((sum,k)=>sum+(v[k] || 0)*r[k],0):0;
    // Native availability, not estimated damage, determines whether a
    // non-gear search can run. Keep room objects and full boards eligible.
    const searches=u.missing.map(({kind,wins})=>{
      const bonus=v[kind]>0 && overkill>=1 && Object.hasOwn(on,kind) ?
        v[kind]*pityBonus(on[kind],Math.max(1,600-wins)) : 0;
      return {id:u.id,kind,wins,bonus};
    });
    return {...u,off:price(off),on:price(on),kit:u.firstGear?v.kit:0,searches,rates:on};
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
export function optimizeHunts(rows,capacity,odds,{ids,search,star,cd}) {
  if (!Number.isSafeInteger(capacity) || capacity<1 || ids.length>capacity ||
      !rows.length || new Set(rows.map(r=>r.id)).size!==rows.length) throw Error('Invalid hunt dimensions');
  const all=rows.map((u,i)=>({...u,i,pick:u.searches.toSorted((a,b)=>rank(b.bonus)-rank(a.bonus) ||
    b.wins-a.wins || Number(sameGoal(b,search))-Number(sameGoal(a,search)))[0]}));
  const eligible=all.filter(u=>u.eligible);
  const required=Math.min(capacity,eligible.length);
  if (!required || ids.length>required) throw Error('Missing eligible hunt targets');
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
      score+=a[u.i]*((active?u.on:u.off)+bonus)+first;
      if (active) targets.push({id:u.id,name:u.name,chance:a[u.i],yield:a[u.i]*(u.on+bonus)+first,
        ...(first>0?{first,kit:u.kit}:{})});
    }
    return {ids:list,search:goal?{id:goal.id,kind:goal.kind}:null,score,targets,queue};
  };
  const current=price(ids);
  let patterns=0,combinations=0;
  const bySize={};
  function evaluate(parts,size) {
    const selected=parts.flatMap(({group,n})=>group.slice(0,n).map(u=>u.id));
    const a=checked(selected);
    patterns++;
    let ways=1;
    const blocks=extraTurns+parts.reduce((sum,{group,n})=>sum+(group[0].pick?n:0),0);
    for (const part of parts) {
      const {group,n}=part;
      for (let i=1;i<=n;i++) ways=ways*(group.length-i+1)/i;
      const on=a[group[0].i],off=n<group.length?a[group[n].i]:0;
      const ranked=group.map(u=>{
        const share=(u.pick?.bonus || 0)*on/blocks;
        return {u,margin:on*u.on-off*u.off+share+firstKitRate(u,on),extra:share*extraTurns};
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
  const best=bySize[required];
  return {current,best,bySize,patterns,combinations,capacity,required};
}

export function huntOdds(e,p,ids) {
  const included=u=>!u.targetOnly || ids.includes(u.id);
  const pool=p.listed.filter(included);
  const odds=e.stars.starEncounterProbabilities(pool,p.weights,ids,p.star,p.cd);
  if (odds.length!==pool.length) throw Error('Invalid native encounter pool');
  let i=0;
  return p.listed.map(u=>included(u)?odds[i++]:0);
}

export function compareHunts(e,p,values,damage) {
  const odds=ids=>huntOdds(e,p,ids);
  const native=odds(p.hunted);
  if (native.length!==p.baseline.length || native.some((n,i)=>Math.abs(n-p.baseline[i])>1e-12))
    throw Error('Live encounter mismatch');
  const rolls=huntRolls(p.enemyBoost,e.reel);
  return [.65,1,1.35].map(k=>optimizeHunts(dropValues(e,p,values,k*damage,rolls),p.capacity,odds,
    {ids:p.hunted,search:p.search,star:p.star,cd:p.cd?.id}));
}
