import os from 'node:os';
import { Worker,isMainThread,parentPort,workerData } from 'node:worker_threads';
import { loadEstimator } from './replay.mjs';
import { withReplayWorkers } from './replay-worker.mjs';

// One native estimator per lineup. Reuse its units across prefixes, including
// the game's support cooldowns, and reproduce its per-unit rounding order.
export function recruitSeries(factory,{world,stats,rows},reference) {
  const positions=new Map(Object.values(world.units).map(u=>[u.id,u.position]));
  const dealt=new Map();
  const {steps}=factory(world,30,{getBaseStats:u=>stats[u.id],getRowBonuses:()=>new Map(rows)})
    (positions,64,dealt);
  const estimates=[],groups=[];
  let previous=0;
  for (let n=1;n<=64;n++) {
    for (const _ of steps(n-1)) { /* exhaust the native sample */ }
    if (n%8) continue;
    const values=[...dealt.values()];
    // Follow the native per-unit DPS order before taking differences.
    // Summing raw damage first already loses whole points at stage 21.
    const mean=values.reduce((a,b)=>a+b/n/30,0)*30;
    const sum=mean*(n/8);
    const group=Math.round(sum-previous);
    if (!Number.isInteger(group) || group<=0) throw new Error('Recruit group mismatch');
    groups.push(group);
    previous=sum;
    if (n===8 || n===24 || n===64) {
      const total=Math.round(mean);
      if (!(Number.isInteger(total) && total>0) || (n===8 && total!==reference))
        throw new Error('Recruit forecast mismatch');
      estimates.push(total);
    }
  }
  return {estimates,groups};
}

if (!isMainThread && workerData?.recruit) {
  const {formationEstimator}=await loadEstimator({recruit:true});
  parentPort.on('message',({snapshot,reference})=>
    parentPort.postMessage(recruitSeries(formationEstimator,snapshot,reference)));
}

export function assembleRecruitReport(reference,series) {
  const [base,...cases]=series;
  if (reference.samples?.join()!=='8' || cases.length!==reference.predictions.length ||
      cases.length<2 || cases.length>3 || series.some((s,i)=>
        s.estimates.length!==3 || s.groups.length!==8 || !s.estimates.every(n=>Number.isInteger(n) && n>0 && Number.isFinite(n*8)) ||
        s.estimates[0] !== (i?reference.predictions[i-1].estimates[0]:reference.baseline[0]))) return null;
  const ranked=cases.toSorted((a,b)=>b.estimates[1]-a.estimates[1]);
  const reversal=ranked.some(p=>p.estimates[0]>ranked[0].estimates[0]);
  const full=reversal || ranked[0].estimates[1]-ranked[1].estimates[1]<base.estimates[1]*0.001;
  const samples=full?[8,24,64]:[8,24];
  const prefix=s=>s.estimates.slice(0,samples.length);
  const groups=s=>reversal?{groups:s.groups}:{};
  return {samples,baseline:prefix(base),...groups(base),predictions:reference.predictions.map((p,i)=>
    ({...p,estimates:prefix(cases[i]),...groups(cases[i])}))};
}

export async function previewRecruits(api,ids,budget=5500) {
  const start=performance.now();
  if (os.availableParallelism()<8 || !api.recruitInputs) return api.recruits(ids);
  const input=await api.recruitInputs(ids);
  if (!input) return null;
  const {reference,snapshots}=input;
  if (reference.predictions.length!==ids.length || snapshots.length!==ids.length+1 ||
      ids.some((id,i)=>reference.predictions[i].id!==id)) return null;
  const expected=[reference.baseline[0],...reference.predictions.map(p=>p.estimates[0])];
  if (performance.now()-start>=budget) return null;
  return withReplayWorkers(null,async send=>{
    let timer;
    try {
      const remaining=budget-(performance.now()-start);
      if (remaining<=0) return null;
      const results=await Promise.race([
        Promise.all(snapshots.map((snapshot,i)=>send({snapshot,reference:expected[i]}))),
        new Promise(resolve=>{timer=setTimeout(()=>resolve(null),remaining);})
      ]);
      if (!results || performance.now()-start>budget) return null;
      return assembleRecruitReport(reference,results);
    } finally { clearTimeout(timer); }
  },{count:snapshots.length,spawn:()=>new Worker(import.meta.filename,{
    workerData:{recruit:true},execArgv:['--experimental-vm-modules']})});
}
