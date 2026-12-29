import os from 'node:os';
import { Worker, parentPort, workerData, isMainThread } from 'node:worker_threads';
import { withReplayWorkers } from './replay-worker.mjs';
import { loadEstimator } from './replay.mjs';

// Run a full native series per variant. Splitting the seeds across
// workers would reset warm state and change the floating-point sums.
export function powerSeries(factory,{world,stats,rows},id,base) {
  const positions=new Map(Object.values(world.units).map(u=>[u.id,u.position]));
  const dealt=new Map();
  const {steps}=factory(world,30,{getBaseStats:u=>u.id===id?base:stats[u.id],
    getRowBonuses:()=>new Map(rows)})(positions,40,dealt);
  const counters={};
  let screen,damage;
  for (let n=1;n<=40;n++) {
    for (const _ of steps(n-1)) { /* native generator */ }
    if (n!==8 && n!==40) continue;
    counters[n]=[...dealt].map(([key,v])=>[String(key),v]);
    const total=Math.round([...dealt.values()].reduce((dps,v)=>dps+v/n/30,0)*30);
    if (n===8) screen=total;
    else damage=total;
  }
  return {screen,damage,counters};
}

if (!isMainThread && workerData?.power) {
  const {formationEstimator}=await loadEstimator({recruit:true});
  parentPort.on('message',({id,base})=>
    parentPort.postMessage(powerSeries(formationEstimator,workerData.power,id,base)));
}

export function parallelPanels(snapshot,variants) {
  const count=Math.min(variants.length,4,Math.floor(os.availableParallelism()/4));
  return withReplayWorkers(null,async send=>{
    let timer;
    try {
      return await Promise.race([Promise.all(variants.map(send)),new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(Error('Power preview timeout')),3000);
      })]);
    } finally { clearTimeout(timer); }
  },{
    count,spawn:()=>new Worker(import.meta.filename,{workerData:{power:snapshot},
      execArgv:['--experimental-vm-modules','--no-warnings']})
  });
}

// The live small carry dose is also computed offline. An exact match
// of both complete panels is required before using any other prices.
export function samePanels(expected,actual,size) {
  if (!Number.isSafeInteger(size) || size<3) return false;
  return [8,40].every(n=>{
    const key=n===8?'screen':'damage',a=expected?.counters?.[n],b=actual?.counters?.[n];
    return Number.isInteger(expected?.[key]) && expected[key]>0 && expected[key]===actual?.[key] &&
      Array.isArray(a) && a.length===size && Array.isArray(b) && b.length===size &&
      new Set(a.map(entry=>entry?.[0])).size===size &&
      a.every((entry,i)=>Array.isArray(entry) && entry.length===2 && typeof entry[0]==='string' &&
        Number.isFinite(entry[1]) && entry[1]>=0 && Array.isArray(b[i]) && b[i].length===2 &&
        entry[0]===b[i][0] && entry[1]===b[i][1]);
  });
}

export async function previewPower(capture,first,plans,stock,run=parallelPanels) {
  const {epoch,endTick,favoriteTimes,roster}=first;
  const tick=performance.now();
  if (run===parallelPanels && os.availableParallelism()<16) return;
  try {
    const input=await capture({epoch,endTick,favoriteTimes,plans,stock});
    if (!input?.snapshot || input.variants?.length!==4 || plans.length!==4 ||
        !plans.every((p,i)=>['id','item','amount'].every(k=>p[k]===input.variants[i][k]))) return;
    const panels=await run(input.snapshot,input.variants);
    if (panels?.length!==4 || !panels.every(p=>p?.screen>0 && p.damage>0 &&
        Number.isInteger(p.screen) && Number.isInteger(p.damage) &&
        [8,40].every(n=>p.counters?.[n]?.length===roster))) return;
    return {panels,elapsed:Math.round(performance.now()-tick)};
  } catch {
    return;
  }
}
