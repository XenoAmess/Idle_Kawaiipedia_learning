import { choices, priority } from './elixirs.mjs';

// Predict only the guaranteed drop. A 100x overkill bonus is random.
export function repeatTargets(s, estimate, ratios = []) {
  const observed = ratios.filter(x => Number.isFinite(x) && x > 0).slice(-12).sort((a,b)=>a-b);
  const margin = observed.length >= 4 ?
    Math.min(0.65, observed[Math.floor(observed.length * 0.2)] * 0.9) : 0.5;
  const best = new Map();
  for (const stage of s.repeat || []) {
    if (stage.id > 10 || !(s.seals[stage.id-1]?.[0] > 0) || !(estimate*margin >= stage.hp)) continue;
    if ((best.get(stage.item)?.count || 0) < stage.count) best.set(stage.item,stage);
  }
  return [...best.values()];
}

export async function valueRewards(api, s, targets) {
  if (!targets.length) return [];
  const baseline = await api.simulate([],8);
  if (!baseline || baseline.epoch !== s.epoch) return [];
  const values = [];
  for (const {item,count,id} of targets) {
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
        const sim = await api.simulate([],8,{...plan,rewardStage:id});
        if (!sim || sim.epoch !== s.epoch) return [];
        gain = sim.damage / baseline.damage - 1;
      }
      if (gain > (best?.gain || 0)) best = {id,item,count,gain,recipient:plan.name};
    }
    if (best) values.push(best);
  }
  const end = await api.read();
  if (end.epoch !== s.epoch || end.paused || end.focused || end.view !== 'home' ||
      end.mode !== 'normal' || end.fever.running || end.skillActive ||
      end.levels !== s.levels || end.formation !== s.formation || end.equipped !== s.equipped ||
      end.endTick !== s.endTick || end.phase !== s.phase || end.progress !== s.progress) return [];
  return values.sort((a,b)=>b.gain-a.gain);
}
