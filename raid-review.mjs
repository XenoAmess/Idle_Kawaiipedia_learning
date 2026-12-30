import {Worker,isMainThread,parentPort,workerData} from 'node:worker_threads';
import {withReplayWorkers} from './replay-worker.mjs';
import {loadEstimator,workerEstimator} from './replay.mjs';
import {qualificationScores} from './raid-training.mjs';
import {reserveForTwenty} from './raid-reserve.mjs';
import {reviewSolo} from './solo-chance.mjs';

// Only a live twenty-person reprice owns this short-lived pool. No
// shared estimator state, prior search scores, or game connection.
async function liveReview(engine,data) {
  return withReplayWorkers(null,async send=>{
    const [checked,reserve]=await Promise.all([
      reviewSolo({...engine,raidBlock:send},{...data,reserveRate:false}),
      data.reserveRate ? send({reserve:data.snapshot}) : undefined
    ]);
    if (data.reserveRate) checked.reserve=reserve;
    return checked;
  },{count:4,spawn:()=>new Worker(import.meta.filename,{workerData:{raidPanel:true},
    execArgv:['--experimental-vm-modules','--no-warnings']})});
}

if (!isMainThread && workerData?.raidPanel) {
  const engine=await loadEstimator({solo:true});
  parentPort.on('message',({world,id,stats,goal,seed,reserve})=>{
    if (reserve) return parentPort.postMessage(reserveForTwenty(engine,reserve));
    const result=qualificationScores(engine,world,world.units[id],stats,goal,seed,2048);
    parentPort.postMessage({seed,result});
  });
}

if (!isMainThread && workerData?.review) {
  const engine=await loadEstimator({solo:true});
  parentPort.postMessage(await liveReview({...engine,
    estimateDpsByUnit:workerEstimator(engine.estimateDpsByUnit)},workerData.review));
}
