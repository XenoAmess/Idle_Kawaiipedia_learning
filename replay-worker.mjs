import {battleHz} from './battle-clock.mjs';
import os from 'node:os';
import {EventEmitter} from 'node:events';
import { Worker, parentPort, workerData, isMainThread } from 'node:worker_threads';
import { changeGear,loadEstimator,replay,workerEstimator } from './replay.mjs';
import { cachedStats,projectCombat,verifyWarmControl } from './carry.mjs';

export const speedHoldout={seconds:30,samples:48,hz:battleHz,seedStart:160,split:true,carry:false};

export function speedVariant(data,id,amount=1) {
  if (id===null) return data;
  const stats=data.stats[id];
  if (!Number.isSafeInteger(amount) || amount<1 || !(data.world.itemInventory.speed_up>=amount) ||
      !Number.isFinite(stats?.speed))
    throw new Error('Missing speed candidate or bottle');
  return {...data,stats:{...data.stats,[id]:{...stats,speed:stats.speed+amount}}};
}

// A speed audit owns one immutable snapshot. Within a worker, extend the
// native per-unit totals instead of replaying samples 0..n for each gate.
// A different worker simply starts at zero. Frame blocks never use this.
export function speedPrefixes(factory,data) {
  const series=new Map();
  return ({seconds,samples,speedId,amount})=>{
    if (![10,30,60].includes(seconds) || ![8,24,40,80,160].includes(samples) ||
        (speedId==null ? amount!=null : typeof speedId!=='string' || !Number.isSafeInteger(amount)))
      throw new Error('Invalid speed prefix');
    const trial=speedId==null ? data : speedVariant(data,speedId,amount);
    const key=JSON.stringify([seconds,speedId,amount]);
    return replay((world,horizon,{positions},helpers)=>{
      let run=series.get(key);
      if (!run || samples<run.n) {
        const dealt=new Map();
        const {steps}=factory(world,horizon,helpers)(positions,160,dealt);
        run={steps,dealt,n:0};
      }
      for (;run.n<samples;run.n++)
        for (const _ of run.steps(run.n)) { /* finish one native sample */ }
      if (samples===160) series.delete(key);
      else series.set(key,run);
      return new Map([...run.dealt].map(([id,total])=>[String(id),total/samples/horizon]));
    },trial,{seconds,samples});
  };
}

// Check the exact trial, including the opening window and per-unit totals,
// against the standard gauge before using the fast path on a long block.
export function checkedFrameEngine(standard,fast,trial,settings,project=projectCombat) {
  const long=settings.samples===160 || (standard.simulateFrame && settings.samples===96);
  if (!fast || fast.frameHz!==battleHz || settings.hz!==battleHz || !settings.split || !long)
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

// Only row replay threads receive the shared signal. Park at an existing
// native slice or between complete frame samples, retaining the local VM
// and random sequence. A wake-up can race the next request.
export function pauseRowReplay(signal,ack) {
  if (isMainThread) throw Error('Only a replay thread may block');
  for (;;) {
    const token=Atomics.load(signal,0);
    if (!token) return;
    ack(Number(token));
    Atomics.wait(signal,0,token);
  }
}

// Each worker gets one private roster, an independent VM and no connection to the game.
if (!isMainThread && workerData?.snapshot) {
  const data=workerData.snapshot;
  const loaded=await loadEstimator({combat:true,recruit:true});
  const signal=workerData.rowSignal;
  const checkpoint=signal?()=>pauseRowReplay(signal,parked=>parentPort.postMessage({parked})):undefined;
  const engine=signal?{...loaded,checkpoint,
    estimateDpsByUnit:(world,seconds,input,helpers,budget)=>
      loaded.estimateDpsByUnit(world,seconds,input,helpers,{...budget,yieldControl:()=>{
        checkpoint();
        return new Promise(resolve=>setImmediate(resolve));
      }})}:loaded;
  const prefix=speedPrefixes(engine.formationEstimator,data);
  const gearEstimate=workerEstimator(engine.estimateDpsByUnit);
  let frameEngine;
  parentPort.on('message',async options=>{
    if (options.liveSeal) {
      const {seedStart,samples,liveSeal}=options;
      const fast={...engine,refreshEquipmentStats:cachedStats(engine.refreshEquipmentStats)};
      const {results}=projectCombat(fast,{...liveSeal,snapshot:data},
        {seconds:30,samples,seedStart,hz:battleHz,measured:true,carry:true});
      parentPort.postMessage({seedStart,results});
      return;
    }
    if (options.gearControl) {
      if (!options.gearPanel || options.seconds!==30 || ![80,160].includes(options.samples) ||
          options.gear || options.speedId || options.swaps || options.elements)
        throw Error('Invalid gear control');
      // Both prices are on the unmodified snapshot. A fresh series
      // preserves the complete native warm state across seeds 39/40.
      const series=speedPrefixes(engine.formationEstimator,data);
      const control=await series({seconds:30,samples:40});
      const {damage}=await series({seconds:30,samples:options.samples});
      parentPort.postMessage({damage,control});
      return;
    }
    if (options.speedPrefix) {
      const result=await prefix(options);
      parentPort.postMessage(options.speedId?{damage:result.damage}:result);
      return;
    }
    if (options.light) {
      const {id,lights}=options.light;
      const prior=data.world.asterism.units;
      const units={...prior,[id]:{...prior[id],lights}};
      const trial={...data,world:{...data.world,asterism:{...data.world.asterism,units}}};
      parentPort.postMessage(await replay(gearEstimate,trial,options));
      return;
    }
    const {speedId,amount,gear}=options;
    const snapshot=speedId!=null ? speedVariant(data,speedId,amount) : data;
    const trial=gear ? changeGear(snapshot,gear) : snapshot;
    if (options.frames) {
      // Check the optimized path against native totals and individual DPS
      // before using it on the same fixed build at the game tick rate.
      const warm={...engine,refreshEquipmentStats:cachedStats(engine.refreshEquipmentStats)};
      await verifyWarmControl(warm,trial);
      const settings={...speedHoldout,
        ...(options.seedStart==null?{}:{seedStart:options.seedStart,samples:options.samples}),
        ...(options.spreadWarmup===true?{spreadWarmup:true}:{})};
      // Both paths use the same simulation clock. Only the signature stat
      // cache changes. Compare four seeds before a long frame block.
      if (warm.simulateFrame && [96,160].includes(settings.samples) && engine.steadyWeapons?.size) {
        const cached={...engine,frameHz:battleHz,
          refreshEquipmentStats:cachedStats(engine.refreshEquipmentStats,engine.steadyWeapons)};
        const result=projectFrames(warm,cached,trial,settings);
        parentPort.postMessage({...result,weaponCache:result.directGauge,directGauge:true});
        return;
      }
      if (options.directGauge && settings.samples===160 && warm.simulateFrame) {
        parentPort.postMessage({...projectCombat(warm,{snapshot:trial},settings),
          seedStart:settings.seedStart,directGauge:true});
        return;
      }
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
    const estimate=options.gearPanel ? gearEstimate : engine.estimateDpsByUnit;
    const result=await replay(estimate,trial,{...options,speedId:undefined});
    parentPort.postMessage(speedId || gear || options.swaps?.length ? {damage:result.damage} : result);
  });
}

export function withSpeedWorkers(snapshot,run,settings) {
  return withReplayWorkers(snapshot,(send,count)=>
    run((speedId,seconds,samples,frames=false,seedStart)=>send({speedId,seconds,samples,frames,seedStart}),count),settings);
}

// A shared gate covers every pool in a row comparison. Stop dispatching
// new trials and wait for every running lane to stop or park.
export class ReplayGate extends EventEmitter {
  rowSignal=new BigInt64Array(new SharedArrayBuffer(8));
  active=0;
  hold=0;
  constructor(notify) {
    super();
    this.notify=notify;
  }
  request(token) {
    this.hold=token;
    Atomics.store(this.rowSignal,0,BigInt(token));
    Atomics.notify(this.rowSignal,0);
    if (!token) this.emit('resume');
    else if (!this.active) this.notify(token);
  }
  begin() { this.active++; }
  end() {
    if (--this.active===0 && this.hold) this.notify(this.hold);
  }
}

export async function withReplayWorkers(snapshot,run,{
  gate,count=Math.max(1,Math.min(4,Math.floor(os.availableParallelism()/4))),limit=4,
  spawn=()=>new Worker(import.meta.filename,{workerData:{snapshot,rowSignal:gate?.rowSignal},
    execArgv:['--experimental-vm-modules']})
}={}) {
  if (![4,5].includes(limit) || !Number.isInteger(count) || count<1 || count>limit) throw new Error('Invalid replay worker count');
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
  function resume() {
    for (const lane of workers) if (lane.parked) {
      lane.parked=false;
      gate.begin();
    }
    dispatch();
  }
  gate?.on('resume',resume);
  try {
    for (let i=0;i<count;i++) {
      const thread=spawn();
      const lane={thread};
      workers.push(lane);
      thread.on('error',fail);
      thread.on('exit',()=>fail(new Error('Replay worker exited')));
      thread.on('message',result=>{
        if (gate && result?.parked!==undefined) {
          if (lane.current && !lane.parked && gate.hold && result.parked===gate.hold) {
            lane.parked=true;
            gate.end();
          }
          return;
        }
        lane.current.resolve(result);
        lane.current=null;
        if (!lane.parked) gate?.end();
        lane.parked=false;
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
    gate?.off('resume',resume);
    await Promise.all(workers.map(({thread})=>thread.terminate()));
    for (const lane of workers) if (lane.current && !lane.parked) gate?.end();
  }
}
