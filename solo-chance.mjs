import {Worker,isMainThread,parentPort,workerData} from 'node:worker_threads';
import {loadEstimator,replay,sameForecast} from './replay.mjs';
import {soloTrials} from './solo-audit.mjs';

// A failed trial keeps the current tier. Price only the next tier, even
// when simulations reach higher tiers. Budget 25 extra seconds per hour.
export function worthSolo(p) {
  const c=p?.chance;
  if (!c || !Number.isInteger(p.best) || p.best<1 || p.tier!==p.best+1 ||
      !Number.isFinite(p.predicted) || !(p.predicted<c.need && p.predicted>=0.75*c.need) ||
      !(c.share>=0.1 && c.share<=1) || !(c.step>0 && c.step<=1) ||
      c.samples!==1024 || c.seedStart!==512 || !Array.isArray(c.halves) || c.halves.length!==2 ||
      !c.halves.every(n=>Number.isInteger(n) && n>=0 && n<=512)) return false;
  const lower=Math.min(...c.halves)/512*c.share*c.step;
  return lower>=25/3600 && Math.abs(p.gain-lower)<1e-10;
}

async function evaluateSolo(engine,snapshot,watch,samples) {
  if (!snapshot.reference || !sameForecast(snapshot.reference,
    await replay(engine.estimateDpsByUnit,snapshot,{seconds:30,samples}))) throw new Error('Solo forecast mismatch');
  const {angels,base}=engine.satelliteDefinition();
  const evaluated=[];
  for (const {id,best,predicted} of watch.slice(0,2)) {
    const unit=snapshot.world.units[id];
    if (!unit || best<1 || !(best<base)) continue;
    const seedStart=512;
    const result=soloTrials(engine,snapshot,unit,{samples:1024,seedStart});
    if (!result || result.native!==predicted || result.best!==best) continue;
    const {need,share,samples:count,halves}=result;
    const step=(angels[best].damage-angels[best-1].damage)/(1+angels[best-1].damage);
    const gain=Math.min(...halves)/512*share*step;
    const chance={seedStart,samples:count,halves,need,share,step};
    evaluated.push({id,name:unit.name,best,tier:best+1,predicted,gain,chance});
  }
  return evaluated;
}

export async function soloOdds(data) {
  const worker=new Worker(import.meta.filename,{workerData:{...data,soloReview:true},execArgv:['--experimental-vm-modules']});
  let timer;
  try {
    return await new Promise((resolve,reject)=>{
      timer=setTimeout(()=>reject(new Error('Solo replay timed out')),15000);
      worker.once('message',resolve);
      worker.once('error',reject);
      worker.once('exit',()=>reject(new Error('Solo replay exited')));
    });
  } finally {
    clearTimeout(timer);
    await worker.terminate();
  }
}

if (!isMainThread && workerData?.soloReview) {
  const {snapshot,watch,samples}=workerData;
  parentPort.postMessage(await evaluateSolo(await loadEstimator({solo:true}),snapshot,watch,samples));
}
