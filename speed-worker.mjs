import os from 'node:os';
import { Worker, parentPort, workerData, isMainThread } from 'node:worker_threads';
import { loadEstimator,replay } from './replay.mjs';

// Each worker gets one private roster, an independent VM and no connection to the game.
if (!isMainThread && workerData?.speedReplay) {
  const data=workerData.speedReplay;
  const estimate=await loadEstimator();
  parentPort.on('message',async options=>{
    const result=await replay(estimate,data,options);
    parentPort.postMessage(options.speedId ? {damage:result.damage} : result);
  });
}

export async function withSpeedWorkers(snapshot,run,{
  count=Math.max(1,Math.min(4,Math.floor(os.availableParallelism()/4))),
  spawn=()=>new Worker(import.meta.filename,{workerData:{speedReplay:snapshot},
    execArgv:['--experimental-vm-modules']})
}={}) {
  if (!Number.isInteger(count) || count<1 || count>4) throw new Error('Invalid speed worker count');
  const workers=[],waiting=[];
  let failure;
  function fail(error) {
    failure??=error;
    for (const task of waiting.splice(0)) task.reject(failure);
    for (const lane of workers) lane.current?.reject(failure);
  }
  function dispatch() {
    if (failure) return;
    for (const lane of workers) {
      if (!waiting.length) break;
      if (lane.current) continue;
      lane.current=waiting.shift();
      try { lane.thread.postMessage(lane.current.options); }
      catch (error) { fail(error);break; }
    }
  }
  try {
    for (let i=0;i<count;i++) {
      const thread=spawn();
      const lane={thread};
      workers.push(lane);
      thread.on('error',fail);
      thread.on('exit',()=>fail(new Error('Speed worker exited')));
      thread.on('message',result=>{
        lane.current.resolve(result);
        lane.current=null;
        dispatch();
      });
    }
    const measure=(speedId,seconds,samples)=>new Promise((resolve,reject)=>{
      if (failure) return reject(failure);
      waiting.push({options:{speedId,seconds,samples},resolve,reject});
      dispatch();
    });
    return await run(measure,count);
  } finally {
    await Promise.all(workers.map(({thread})=>thread.terminate()));
  }
}
