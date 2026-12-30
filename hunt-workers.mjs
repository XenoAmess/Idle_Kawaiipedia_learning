import os from 'node:os';
import {isMainThread,parentPort,workerData,Worker} from 'node:worker_threads';
import {loadEstimator,workerEstimator} from './replay.mjs';
import {withReplayWorkers} from './replay-worker.mjs';
import {measureValues} from './hunt-value.mjs';

// Keep the shortlist and the Zenith maximum local to a single worker.
// The same tier crossing rarity boundaries needs the serial search.
export function huntPartitions(listed,cores=os.availableParallelism()) {
  const groups=Map.groupBy(listed,u=>u.rare);
  const count=Math.min(groups.size,3,Math.floor(cores/8));
  if (count<2 || new Set(listed.map(u=>u.id)).size!==listed.length) return;
  const tiers=new Map(),jobs=[];
  for (const [rare,units] of groups) {
    let candidates=0;
    for (const {tier,raised} of units) if (tier) {
      if (tiers.has(tier) && tiers.get(tier)!==rare) return;
      tiers.set(tier,rare);
      if (!raised) candidates++;
    }
    // Sample cost: two relics, up to eight shortlisted stars, all
    // opening screens and the three best Zenith candidates per rarity.
    const cost=2*48+8*Math.min(8,units.length)+2*(units.length+candidates)+48*Math.min(3,candidates)+
      12*8*units.filter(u=>u.firstGear).length+2*units.filter(u=>u.seekJewel).length+
      (units.some(u=>u.seekJewel)?8*8+2*40:0);
    jobs.push({rare,cost});
  }
  const parts=Array.from({length:count},()=>({cost:0,rares:[]}));
  for (const job of jobs.sort((a,b)=>b.cost-a.cost)) {
    const part=parts.reduce((a,b)=>a.cost<=b.cost?a:b);
    part.cost+=job.cost;
    part.rares.push(job.rare);
  }
  return parts.map(part=>part.rares);
}

// Both paths run outside the pilot. Yield to pending work between
// native slices without waiting for the next timer tick.
function measureDetached(engine,m,p) {
  return measureValues({...engine,estimate:workerEstimator(engine.estimate)},m,p);
}

if (!isMainThread && workerData?.huntQuote) {
  const {m,p}=workerData.huntQuote;
  const engine=await loadEstimator({collection:true});
  parentPort.on('message',async rares=>{
    const listed=p.listed.filter(u=>rares.includes(u.rare));
    parentPort.postMessage(await measureDetached(engine,m,{...p,listed}));
  });
}

function parallel(m,p,parts) {
  return withReplayWorkers(null,send=>Promise.all(parts.map(send)),{
    count:parts.length,
    spawn:()=>new Worker(import.meta.filename,{workerData:{huntQuote:{m,p}},
      execArgv:['--experimental-vm-modules']})
  });
}

export async function priceRoster(engine,m,p,cores,run=parallel,price=measureDetached) {
  const listed=p.listed.filter(u=>m.world.units[u.id]);
  const parts=huntPartitions(listed,cores);
  let fallback=false;
  if (parts) {
    try {
      const results=await run(m,p,parts);
      const merged={values:{},tiers:{},workers:parts.length};
      if (results.length!==parts.length) throw Error('Missing hunt partition');
      for (const [i,{values,tiers}] of results.entries()) {
        const units=listed.filter(u=>parts[i].includes(u.rare));
        if (Object.keys(values).length!==units.length || units.some(u=>!Object.hasOwn(values,u.id)) ||
            Object.entries(tiers).some(([tier,v])=>!units.some(u=>u.id===v.id && u.tier===tier)))
          throw Error('Invalid hunt partition');
        Object.assign(merged.values,values);
        Object.assign(merged.tiers,tiers);
      }
      return merged;
    } catch {
      fallback=true;
    }
  }
  return {...await price(engine,m,p),workers:1,fallback};
}
