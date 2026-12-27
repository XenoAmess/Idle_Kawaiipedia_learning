import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {local} from './game.mjs';
import {loadEstimator,replay,sameForecast} from './replay.mjs';
import {rankStars} from './star-focus.mjs';

export function extraStar(snapshot,id) {
  const current=snapshot.world.stars.byUnit[id];
  if (!Number.isSafeInteger(current?.count) || current.count<1 ||
      !snapshot.world.units[id] || !Number.isSafeInteger(snapshot.world.stars.revision))
    throw new Error('Expected a recruited star holder');
  const variant=structuredClone(snapshot);
  delete variant.reference;
  delete variant.encounter;
  variant.world.stars.byUnit[id].count++;
  variant.world.stars.revision++;
  return variant;
}

// Keep encounters and drop rates fixed at the time of the decision. Only
// the combat value of earning another copy is measured in each variant.
export async function starImpact(snapshot,measure) {
  const {encounter:p,reference:r,world}=snapshot;
  if (!r || !p?.damageLevels || p.active!==world.stars.selectedUnitId ||
      p.revision!==world.stars.revision || p.listed.some(u=>
        u.count!==(world.stars.byUnit[u.id]?.count ?? 0)) ||
      new Set(p.cases.map(c=>c.id)).size!==p.cases.length ||
      !sameForecast(r,await measure(snapshot,30,40))) throw new Error('Stale star snapshot');
  const sim={damage:r.damage,units:Object.entries(r.dps).map(([id,dps])=>({id,dps}))};
  const baseline=rankStars(p,sim);
  if (!baseline.length) throw new Error('Invalid encounter evidence');
  const comparisons=[];
  for (const [seconds,samples] of [[30,80],[10,40],[60,40]]) {
    const base=await measure(snapshot,seconds,samples);
    const gains=new Map();
    for (const {id} of p.cases) {
      const trial=await measure(extraStar(snapshot,id),seconds,samples);
      gains.set(id,trial.damage/base.damage-1);
    }
    const scenarios=[0,1,2].map(i=>rankStars(p,sim,i,gains));
    if (scenarios.some(s=>!s.length)) throw new Error('Incomplete star comparison');
    comparisons.push({seconds,samples,winners:scenarios.map(s=>s[0].name),
      ranking:scenarios[1].map(c=>({...c,extraCopyGain:gains.get(c.id)}))});
  }
  return {time:snapshot.time,active:p.active,checked:baseline.length,baseline,comparisons};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  os.setPriority(0,os.constants.priority.PRIORITY_BELOW_NORMAL);
  const snapshot=JSON.parse(fs.readFileSync(process.argv[2] || path.join(local,'combat.json'),'utf8'));
  const estimate=await loadEstimator();
  const report=await starImpact(snapshot,(s,seconds,samples)=>replay(estimate,s,{seconds,samples}));
  console.log(JSON.stringify(report,null,2));
}
