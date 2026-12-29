import {battleHz} from './battle-clock.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { local } from './game.mjs';
import { archive } from './archive.mjs';
import { loadEstimator,replay,sameForecast } from './replay.mjs';
import { projectCombat,verifyWarmControl } from './carry.mjs';
import { pairedDamage } from './rounds.mjs';

// Isolate one bonus on copies of the same roster. A future recruit's personal
// damage, equipment and formation changes are deliberately excluded.
export function achievementPair(snapshot,catalog,id) {
  const definition=catalog.find(d=>d.id===id);
  const record=snapshot.world?.achievements;
  if (!definition?.reward || !record?.earned) throw new Error('Missing achievement definition or record');
  const earned=!!record.earned[id];
  // The native bonus cache uses the record identity. Never reuse a changed record.
  const variant=structuredClone(snapshot);
  delete variant.reference;
  if (earned) delete variant.world.achievements.earned[id];
  else variant.world.achievements.earned[id]=true;
  return {earned,plans:earned?[variant,snapshot]:[snapshot,variant]};
}

export function coverage(before,after,hp) {
  if (!(Number.isFinite(hp) && hp>0)) throw new Error('Missing stage HP');
  const full=pairedDamage(before,after);
  const wins=[before,after].map(group=>group.filter(n=>n>=hp).length);
  const added=before.filter((n,i)=>n<hp && after[i]>=hp).length;
  const lost=before.filter((n,i)=>n>=hp && after[i]<hp).length;
  return {full,wins,added,lost};
}

export async function achievementImpact(engine,snapshot,catalog,id,stage) {
  const {earned,plans}=achievementPair(snapshot,catalog,id);
  if (!(stage?.hp>0)) throw new Error('Missing stage');
  const estimate=engine.estimateDpsByUnit;
  if (!snapshot.reference || !sameForecast(snapshot.reference,await replay(estimate,snapshot)))
    throw new Error('Native achievement control mismatch');
  const bonuses=plans.map(p=>engine.achievementBonuses(p.world.achievements));
  const report={time:snapshot.time,id,earned,stage:stage.id,hp:stage.hp,bonuses,native:[]};
  for (const [seconds,samples] of [[30,8],[30,40],[10,160],[30,160]]) {
    const damage=[];
    for (const plan of plans) damage.push((await replay(estimate,plan,{seconds,samples})).damage);
    report.native.push({seconds,samples,damage,gain:damage[1]/damage[0]-1});
  }
  for (const plan of plans) await verifyWarmControl(engine,plan);
  const params={seconds:30,samples:48,hz:battleHz,seedStart:160,carry:false,split:true};
  const [a,b]=plans.map(plan=>projectCombat(engine,{snapshot:plan},params));
  report.frames={seedStart:params.seedStart,firstTen:pairedDamage(a.firstTen,b.firstTen),
    ...coverage(a.results,b.results,stage.hp)};
  return report;
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  os.setPriority(0,os.constants.priority.PRIORITY_BELOW_NORMAL);
  const [id,stageId]=process.argv.slice(2);
  const snapshot=JSON.parse(fs.readFileSync(path.join(local,'combat.json'),'utf8'));
  const a=archive();
  let catalog,stage;
  try {
    catalog=JSON.parse(a.get('data/achievements.json')).achievements;
    stage=JSON.parse(a.get('data/challenges.json')).stages.find(o=>o.id===Number(stageId));
  } finally { a.close(); }
  const engine=await loadEstimator({combat:true});
  console.log(JSON.stringify(await achievementImpact(engine,snapshot,catalog,id,stage),null,2));
}
