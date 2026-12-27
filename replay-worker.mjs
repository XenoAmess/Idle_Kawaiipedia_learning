import os from 'node:os';
import {EventEmitter} from 'node:events';
import { Worker, parentPort, workerData, isMainThread } from 'node:worker_threads';
import { changeGear,loadEstimator,replay } from './replay.mjs';
import { cachedStats,projectCombat,verifyWarmControl } from './carry.mjs';

export const speedHoldout={seconds:30,samples:48,hz:60,seedStart:160,split:true,carry:false};

export function speedVariant(data,id,amount=1) {
  if (id===null) return data;
  const stats=data.stats[id];
  if (!Number.isSafeInteger(amount) || amount<1 || !(data.world.itemInventory.speed_up>=amount) ||
      !Number.isFinite(stats?.speed))
    throw new Error('Missing speed candidate or bottle');
  return {...data,stats:{...data.stats,[id]:{...stats,speed:stats.speed+amount}}};
}

// Check the exact trial, including the opening window and per-unit totals,
// against the standard gauge before using the fast path on a long block.
export function checkedFrameEngine(standard,fast,trial,settings,project=projectCombat) {
  if (!fast || fast.frameHz!==60 || settings.hz!==60 || !settings.split || settings.samples!==160)
    return standard;
  const probe={...settings,samples:4,byUnit:true};
  const baseline=project(standard,{snapshot:trial},probe);
  try {
    const direct=project(fast,{snapshot:trial},probe);
    if (JSON.stringify(baseline)===JSON.stringify(direct)) return fast;
  } catch {}
  return standard;
}

export function projectFrames(standard,fast,trial,settings,project=projectCombat) {
  const runner=checkedFrameEngine(standard,fast,trial,settings,project);
  const run=engine=>({...project(engine,{snapshot:trial},settings),
    seedStart:settings.seedStart,directGauge:engine!==standard});
  if (runner===standard) return run(standard);
  try { return run(runner); }
  catch { return run(standard); }
}

// Each worker gets one private roster, an independent VM and no connection to the game.
if (!isMainThread && workerData?.snapshot) {
  const data=workerData.snapshot;
  const engine=await loadEstimator({combat:true});
  let frameEngine;
  parentPort.on('message',async options=>{
    if (options.liveSeal) {
      const {seedStart,samples,liveSeal}=options;
      const fast={...engine,refreshEquipmentStats:cachedStats(engine.refreshEquipmentStats)};
      const {results}=projectCombat(fast,{...liveSeal,snapshot:data},
        {seconds:30,samples,seedStart,hz:60,measured:true,carry:true});
      parentPort.postMessage({seedStart,results});
      return;
    }
    const {speedId,amount,gear}=options;
    const snapshot=speedId!=null ? speedVariant(data,speedId,amount) : data;
    const trial=gear ? changeGear(snapshot,gear) : snapshot;
    if (options.frames) {
      // Check the optimized path against native totals and individual DPS
      // before using it on the same fixed build at 60 Hz.
      const warm={...engine,refreshEquipmentStats:cachedStats(engine.refreshEquipmentStats)};
      await verifyWarmControl(warm,trial);
      const settings=options.seedStart==null ? speedHoldout :
        {...speedHoldout,seedStart:options.seedStart,samples:options.samples};
      let fast;
      if (options.directGauge && settings.samples===160) {
        frameEngine??=loadEstimator({combat:true,frames:true}).then(e=>({
          ...e,refreshEquipmentStats:cachedStats(e.refreshEquipmentStats)
        })).catch(()=>null);
        fast=await frameEngine;
      }
      parentPort.postMessage(projectFrames(warm,fast,trial,settings));
      return;
    }
    const result=await replay(engine.estimateDpsByUnit,trial,{...options,speedId:undefined});
    parentPort.postMessage(speedId || gear || options.swaps?.length ? {damage:result.damage} : result);
  });
}

export function withSpeedWorkers(snapshot,run,settings) {
  return withReplayWorkers(snapshot,(send,count)=>
    run((speedId,seconds,samples,frames=false,seedStart)=>send({speedId,seconds,samples,frames,seedStart}),count),settings);
}

// A shared gate covers every pool in a row comparison. Stop dispatching
// new trials, finish in-flight work and only then acknowledge the handoff.
export class ReplayGate extends EventEmitter {
  active=0;
  hold=0;
  constructor(notify) {
    super();
    this.notify=notify;
  }
  request(token) {
    this.hold=token;
    if (!token) this.emit('resume');
    else if (!this.active) this.notify(token);
  }
  begin() { this.active++; }
  end() {
    if (--this.active===0 && this.hold) this.notify(this.hold);
  }
}

export async function withReplayWorkers(snapshot,run,{
  gate,count=Math.max(1,Math.min(4,Math.floor(os.availableParallelism()/4))),
  spawn=()=>new Worker(import.meta.filename,{workerData:{snapshot},
    execArgv:['--experimental-vm-modules']})
}={}) {
  if (!Number.isInteger(count) || count<1 || count>4) throw new Error('Invalid replay worker count');
  const workers=[],waiting=[];
  let failure;
  function fail(error) {
    failure??=error;
    for (const task of waiting.splice(0)) task.reject(failure);
    for (const lane of workers) lane.current?.reject(failure);
  }
  function dispatch() {
    if (failure || gate?.hold) return;
    for (const lane of workers) {
      if (!waiting.length) break;
      if (lane.current) continue;
      lane.current=waiting.shift();
      gate?.begin();
      try { lane.thread.postMessage(lane.current.options); }
      catch (error) { fail(error);break; }
    }
  }
  gate?.on('resume',dispatch);
  try {
    for (let i=0;i<count;i++) {
      const thread=spawn();
      const lane={thread};
      workers.push(lane);
      thread.on('error',fail);
      thread.on('exit',()=>fail(new Error('Replay worker exited')));
      thread.on('message',result=>{
        lane.current.resolve(result);
        lane.current=null;
        gate?.end();
        dispatch();
      });
    }
    const measure=options=>new Promise((resolve,reject)=>{
      if (failure) return reject(failure);
      waiting.push({options,resolve,reject});
      dispatch();
    });
    return await run(measure,count);
  } finally {
    gate?.off('resume',dispatch);
    await Promise.all(workers.map(({thread})=>thread.terminate()));
    for (const lane of workers) if (lane.current) gate?.end();
  }
}
