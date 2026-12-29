import {battleHz} from './battle-clock.mjs';
import fs from 'node:fs';
import os from 'node:os';
import {pathToFileURL} from 'node:url';
import {loadEstimator,replay,sameForecast} from './replay.mjs';
import {projectCombat} from './carry.mjs';
import {frameEvidence,rowVariant} from './row-audit.mjs';

// Observe the game's chosen surge without drawing additional random numbers.
// A separate counterfactual disables only the surge parameter in both arms.
export function traceEngine(engine,history,totals,seed,seconds,suppress=false) {
  let active=false;
  const inWindow=ms=>active && ms<=(15+seconds)*1000;
  return {...engine,
    comparisonDice(units,index) {
      active=index===seed;
      const dice=engine.comparisonDice(units,index);
      return {...dice,pick(candidates,time) {
        const choice=dice.pick(candidates,time);
        if (inWindow(time)) history.push({ms:Math.round(time),unit:choice[0].name,candidates:candidates.length});
        return choice;
      }};
    },
    simulateCombatSecond(units,positions,update,random,time,surge,dice,dealt) {
      return engine.simulateCombatSecond(units,positions,update,random,time,
        active && suppress ? null : surge,dice,dealt && inWindow(time) ? totals : undefined);
    }
  };
}

export function selectOutlier(source,report,seconds,side) {
  if (![10,30].includes(seconds) || !['worst','best'].includes(side) ||
      !source.time || source.time!==report.time || !source.reference ||
      !report.holdout) throw new Error('Expected a matching snapshot and audit');
  const {seedStart,samples}=frameEvidence(report.holdout.seedStart,report.holdout.samples);
  const pair=report.frames[seconds===10?0:1][side];
  if (!Number.isSafeInteger(pair.seed) || pair.seed<seedStart || pair.seed>=seedStart+samples)
    throw new Error('Seed outside the audited sample');
  const positions={},elements={};
  for (const u of report.after) {
    positions[u.id]=u.position;
    elements[u.id]=u.element;
  }
  const {next,before}=rowVariant(source,{positions,elements,rows:report.to});
  if (source.rows.length!==report.from || before.length!==report.before.length ||
      !before.every(u=>report.before.some(v=>u.id===v.id && u.position===v.position && u.element===v.element)))
    throw new Error('Audit layout changed');
  return {next,pair};
}

export async function inspectOutlier(source,report,seconds=30,side='worst') {
  const {next,pair}=selectOutlier(source,report,seconds,side);
  const engine=await loadEstimator({combat:true});
  if (!sameForecast(source.reference,await replay(engine.estimateDpsByUnit,source)))
    throw new Error('Native baseline mismatch');
  // Controls reuse units across seeds. Replay the preceding 30 s battle
  // even for a 10 s split, and fall back to the entire prefix if needed.
  const start=report.holdout.seedStart;
  let seedStart=Math.max(start,pair.seed-1);
  const run=(snapshot,suppress)=>{
    const history=[],totals=new Map();
    const trace=traceEngine(engine,history,totals,pair.seed,seconds,suppress);
    const result=projectCombat(trace,{snapshot},{seconds:30,hz:battleHz,samples:pair.seed-seedStart+1,
      seedStart,carry:false,byUnit:true,split:true});
    const mean=Math.round((seconds===10 ? result.firstTen : result.results).at(-1));
    return {mean,history,damageByUnit:Object.fromEntries(totals)};
  };
  let a=run(source,false),b=run(next,false);
  const matches=()=>a.mean===pair.before && b.mean===pair.after;
  if (!matches() && seedStart!==start) {
    seedStart=start;
    a=run(source,false);
    b=run(next,false);
  }
  if (!matches()) throw new Error('Paired damage mismatch');
  const changes=Object.values(source.world.units).map(({name,id})=>({
    name,delta:Math.round((b.damageByUnit[id]??0)-(a.damageByUnit[id]??0))
  })).sort((x,y)=>Math.abs(y.delta)-Math.abs(x.delta)).slice(0,5);
  const disabled=[run(source,true).mean,run(next,true).mean];
  return {seconds,side,pair,seedStart,changes,surges:[a.history,b.history],withoutSurges:disabled,
    deltaWithoutSurges:disabled[1]-disabled[0]};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  os.setPriority(0,os.constants.priority.PRIORITY_BELOW_NORMAL);
  const [source,report]=process.argv.slice(2,4).map(p=>JSON.parse(fs.readFileSync(p,'utf8')));
  const seconds=Number(process.argv[4]??30);
  console.log(JSON.stringify(await inspectOutlier(source,report,seconds,process.argv[5]),null,2));
}
