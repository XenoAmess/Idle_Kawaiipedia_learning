import { choices, priority } from './elixirs.mjs';

// Price the listed drop on success. Ignore random overkill bonuses.
export function repeatTargets(s, estimate, ratios = [], forecast) {
  const history = ratios.filter(x => Number.isFinite(x) && x > 0).slice(-12);
  const observed = [...history].sort((a,b)=>a-b);
  const margin = observed.length >= 4 ?
    Math.min(0.65, observed[Math.floor(observed.length * 0.2)] * 0.9) : 0.5;
  const best = new Map();
  for (const stage of s.repeat || []) {
    if (stage.id > 10 || !(s.seals[stage.id-1]?.[0] > 0) || !(estimate*margin >= stage.hp)) continue;
    if ((best.get(stage.item)?.count || 0) < stage.count) best.set(stage.item,stage);
  }
  const targets=[...best.values()];
  // Keep the safe fallback. For a larger award replay recent forecast errors with a haircut.
  // Two extra misses penalize small windows. This weight ranks alternatives, not win odds.
  const control=Math.min(forecast,estimate);
  // Stage 20 is the cheapest source of the full four-item award. Check the
  // entire drop again before quoting it and at settlement.
  if (s.supply20 && s.nextSeal>20 && s.seals[19]?.[0]>0 && s.seals[19][1]>=2e15 &&
      history.length>=8 && Number.isFinite(control) && control>=6e15 &&
      observed[0]*.9*control>=2e15 && s.fever?.charge<1660)
    targets.push({id:20,hp:2e15,item:'attack_up',count:50,bundle:true});
  if (history.length<8 || !Number.isFinite(control)) return targets;
  for (const stage of s.repeat || []) {
    const fallback=best.get(stage.item);
    if (!fallback || stage.id>10 || stage.count<=fallback.count || !(stage.hp>0) ||
        !(s.seals[stage.id-1]?.[0]>0 && s.seals[stage.id-1][1]>=stage.hp) ||
        control<stage.hp*1.2) continue;
    const covers=ratio=>control*ratio*0.9>=stage.hp;
    const covered=history.filter(covers).length;
    const weight=covered/(history.length+2);
    if (covers(history.at(-1)) && covered>=history.length*0.75 && weight*stage.count>=2*fallback.count)
      targets.push({...stage,stress:{control,covered,total:history.length,weight,fallback:fallback.id}});
  }
  return targets;
}

// Budget 40 seconds of ordinary drops. Exclude simultaneous supply packs
// (including first clears) so repeats do not inflate their own opportunity cost.
export function lostPower(flow,now) {
  const ms=Math.min(900000,now-flow?.since);
  if (!(ms>=300000) || now<flow.last || now-flow.last>=60000) return;
  const changes=flow.changes.filter(x=>x.at<=now && now-x.at<ms && x.count>0);
  const packs=new Set(changes.filter(x=>x.item==='crit_rate_up' && x.count>=50 &&
    ['attack_up','crit_mult_up'].every(k=>changes.some(y=>y.at===x.at && y.item===k && y.count>=50)))
    .map(x=>x.at));
  return Math.max(...['attack_up','crit_mult_up'].map(k=>changes.reduce((sum,x)=>
    sum+(x.item===k && !packs.has(x.at)?x.count:0),0)))*40000/ms;
}

// Also serialized for the renderer. Price reliable power only. Future speed
// breakpoints and the usable part of the rate award are reported separately.
export function worthPack(p) {
  if (p?.bundle!==true || p.id!==20 || p.item!=='attack_up' || p.count!==50 ||
      !Number.isFinite(p.gain) || !(p.gain>0)) return false;
  if (p.powerGain===undefined) return p.gain>=.01;
  if (!Number.isFinite(p.fullGain) || !Number.isFinite(p.powerGain)) return false;
  const cost=p.lostPower;
  if (cost==null) return p.gain===p.powerGain && p.gain>=.01;
  return Number.isFinite(cost) && cost>=0 && cost<50 &&
    p.gain===p.powerGain*(1-cost/50) && p.gain>=.001;
}

export async function valueRewards(api, s, targets, cost) {
  if (!targets.length) return [];
  const baseline = await api.simulate([],8,null,null,30,null,s.favoriteTimes);
  if (!baseline || baseline.epoch !== s.epoch) return [];
  const values = [];
  for (const {item,count,id,stress,bundle} of targets) {
    const shortlist = choices(baseline.units,{[item]:count},item);
    const candidates = [...new Set([...shortlist.slice(0,2),shortlist.at(-1)])].filter(Boolean);
    let best;
    for (const plan of candidates) {
      if (plan.amount !== count) continue;
      let gain;
      if (item === 'crit_rate_up') {
        // Small probability increments often cross no random roll in eight fixed seeds.
        const unit = baseline.units.find(u=>u.id === plan.id);
        gain = priority(unit,item) * count * 30 / baseline.damage;
      } else {
        const sim = await api.simulate([],8,{...plan,rewardStage:id,...(bundle?{pack:'power'}:{})},null,30,null,s.favoriteTimes);
        if (!sim || sim.epoch !== s.epoch) return [];
        gain = sim.damage / baseline.damage - 1;
      }
      if (gain > (best?.gain || 0)) best = {id,item,count,gain,recipient:plan.name};
    }
    if (bundle && best) {
      const plan=candidates.find(x=>x.name===best.recipient && x.amount===count);
      const full=await api.simulate([],8,{...plan,rewardStage:id,pack:'full'},null,30,null,s.favoriteTimes);
      if (!full || full.epoch!==s.epoch) return [];
      best={...best,bundle:true,powerGain:best.gain,fullGain:full.damage/baseline.damage-1,
        lostPower:cost,gain:best.gain*(1-(cost??0)/50)};
      if (!worthPack(best)) continue;
    }
    if (best) values.push(stress?{...best,stress,winGain:best.gain,gain:best.gain*stress.weight}:best);
  }
  const end = await api.read();
  if (end.epoch !== s.epoch || end.paused || end.focused || end.view !== 'home' ||
      end.mode !== 'normal' || end.fever.running || end.skillActive ||
      end.levels !== s.levels || end.formation !== s.formation || end.equipped !== s.equipped ||
      end.endTick !== s.endTick || end.phase !== s.phase || end.progress !== s.progress) return [];
  return values.sort((a,b)=>b.gain-a.gain);
}
