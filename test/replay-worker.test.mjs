import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { ReplayGate,checkedFrameEngine,projectFrames,withSpeedWorkers,withReplayWorkers,speedPrefixes } from '../replay-worker.mjs';
import {frameSource,steadyWeapons,workerEstimator} from '../replay.mjs';
import {projectCombat} from '../carry.mjs';

test('dispatch a compact gear change and its controls without posting a roster on each job',async()=>{
  const jobs=[];
  const spawn=()=>{
    const thread=new EventEmitter();
    thread.postMessage=job=>{
      jobs.push(job);
      queueMicrotask(()=>thread.emit('message',{damage:job.gear?110:100}));
    };
    thread.terminate=()=>{};
    return thread;
  };
  const gear={unitId:'a',slot:'weapon',from:'x',to:'y'};
  const input=[null,gear,null].map(gear=>({gear,seconds:30,samples:40}));
  const result=await withReplayWorkers({world:{units:{a:{}}}},send=>Promise.all(input.map(send)),
    {count:1,spawn});
  assert.deepEqual(jobs,input);
  assert.deepEqual(result.map(r=>r.damage),[100,110,100]);
});

test('use at most four independent simulations and keep replies paired with their inputs',async()=>{
  let active=0,peak=0,closed=0;
  const spawn=()=>{
    const thread=new EventEmitter();
    thread.postMessage=({speedId,seconds,samples})=>{
      peak=Math.max(peak,++active);
      setTimeout(()=>{
        active--;
        thread.emit('message',{speedId,seconds,samples});
      },speedId===1?20:1);
    };
    thread.terminate=()=>closed++;
    return thread;
  };
  const results=await withSpeedWorkers({},async(measure,count)=>{
    assert.equal(count,4);
    return Promise.all(Array.from({length:16},(_,i)=>measure(i,30,40)));
  },{count:4,spawn});
  assert.equal(peak,4);
  assert.equal(closed,4);
  for (const [i,r] of results.entries()) assert.deepEqual(r,{speedId:i,seconds:30,samples:40});
  for (const count of [0,5,2.5]) await assert.rejects(withSpeedWorkers({},()=>{}, {count,spawn}),/count/);
});

test('a failed replay worker cancels the queue and closes every worker',async()=>{
  for (const mode of ['exit','error','send','spawn']) {
    let created=0,closed=0;
    const spawn=()=>{
      if (created && mode==='spawn') throw new Error('startup');
      created++;
      const thread=new EventEmitter();
      thread.postMessage=()=>{
        if (mode==='send') throw new Error('send failed');
        queueMicrotask(()=>thread.emit(mode,new Error('worker failed')));
      };
      thread.terminate=()=>closed++;
      return thread;
    };
    const jobs=measure=>Promise.all(Array.from({length:10},()=>measure('a',30,40)));
    await assert.rejects(withSpeedWorkers({},jobs,{count:2,spawn}),/worker|startup|send/);
    assert.equal(created,closed);
  }
});

test('frame replay scales only elapsed speed, preserving night tempo and instant gauge grants',()=>{
  const body='function simulateCombatSecond(u){u.atkGauge+=u.currentSpeed/1e3*(u.nightTempo||1);return u.currentSpeed}';
  const advance=Function('return '+frameSource(body))();
  for(const nightTempo of [undefined,0,1,1.35,2]) {
    const u={atkGauge:.48,currentSpeed:2594.5,nightTempo};
    assert.equal(advance(u),u.currentSpeed);
    assert.equal(u.atkGauge,.48+u.currentSpeed/1000*.05*(nightTempo||1));
    const prior=u.atkGauge;
    u.atkGauge+=3;
    assert.equal(u.atkGauge,prior+3);
  }
  for(const expr of ['v.nightTempo||1','u.nightDamage||1','u.nightTempo||2','u.nightTempo*2'])
    assert.throws(()=>frameSource(body.replace('u.nightTempo||1',expr)),/Unsupported/);
});

test('the private frame engine changes one known gauge advance and refuses unknown shapes',()=>{
  const input='function simulateCombatSecond(actor){actor.atkGauge += actor.currentSpeed / 1000; return actor.currentSpeed}';
  const scaled=frameSource(input);
  const actor={currentSpeed:750,atkGauge:.25};
  const step=Function('return '+scaled)();
  assert.equal(step(actor),750);
  assert.equal(actor.atkGauge,.25+.75/20);
  for(const bad of [input+input,input.replace('actor.currentSpeed','other.currentSpeed'),
    input+';other.atkGauge+=10;',input.replace('{actor.','{} function other(actor){actor.'),
    input.replace('1000','1200'),input.replace('simulateCombatSecond','unknown')])
    assert.throws(()=>frameSource(bad),/Unsupported/);
  assert.throws(()=>projectCombat({frameHz:20},{},{hz:1}),/tick rate/);
});

test('only matching personal, opening and total damage admits the direct 160-seed replay',()=>{
  const normal={},fast={frameHz:20},trial={stats:{}};
  const opts={hz:20,split:true,samples:160,seedStart:400};
  const check=(diff={},settings=opts,eng=fast)=>checkedFrameEngine(normal,eng,trial,settings,
    (engine,{snapshot},probe)=>{
      assert.equal(snapshot,trial);
      assert.deepEqual(probe,{...opts,byUnit:true,samples:4});
      if(engine===fast && diff===null) throw Error('unavailable');
      return {firstTen:[10],results:[50],damageByUnit:{a:50},...(engine===fast?diff:{})};
    });
  assert.equal(check(),fast);
  for(const diff of [{firstTen:[9]},{results:[51]},{damageByUnit:{a:49}},null])
    assert.equal(check(diff),normal);
  assert.equal(check({},opts,null),normal);
  assert.equal(check({},{...opts,samples:48}),normal);
});

test('late frame failure reruns the whole block with the standard gauge and never masks its failures',()=>{
  const normal={},fast={frameHz:20},trial={},seen=[];
  const opts={hz:20,split:true,samples:160,seedStart:800};
  const result=projectFrames(normal,fast,trial,opts,(engine,{snapshot},p)=>{
    assert.equal(snapshot,trial);
    seen.push([engine===fast,p.samples,p.seedStart]);
    if(engine===fast && p.samples>4) throw Error('late failure');
    return {results:[p.samples]};
  });
  assert.deepEqual(seen,[[false,4,800],[true,4,800],[true,160,800],[false,160,800]]);
  assert.deepEqual(result,{results:[160],seedStart:800,directGauge:false});
  assert.throws(()=>projectFrames(normal,null,trial,opts,()=>{throw Error('invalid control')}),/invalid control/);
});

test('yield every pool at the next trial boundary and retain jobs, results and ordering',async()=>{
  const sent=[],lanes=[],acks=[];
  const gate=new ReplayGate(token=>acks.push(token));
  const spawn=()=>{
    const thread=new EventEmitter();
    thread.postMessage=m=>sent.push(m);
    thread.terminate=async()=>{};
    lanes.push(thread);
    return thread;
  };
  const run=i=>withReplayWorkers({},send=>Promise.all([send(i),send(i+2)]),{count:1,gate,spawn});
  const both=Promise.all([run(0),run(1)]);
  gate.request(100);
  assert.deepEqual(sent,[0,1]);
  lanes[1].emit('message',11);
  assert.deepEqual(acks,[]);
  lanes[0].emit('message',10);
  assert.deepEqual(acks,[100]);
  assert.deepEqual(sent,[0,1]);
  gate.request(0);
  assert.deepEqual(sent,[0,1,2,3]);
  lanes[0].emit('message',12);
  lanes[1].emit('message',13);
  assert.deepEqual(await both,[[10,12],[11,13]]);
  assert.equal(gate.active,0);
  assert.equal(gate.listenerCount('resume'),0);
  gate.request(101);
  assert.deepEqual(acks,[100,101]);
  const later=run(4);
  assert.equal(sent.length,4);
  gate.request(0);
  lanes[2].emit('message',14);
  lanes[2].emit('message',16);
  assert.deepEqual(await later,[14,16]);
});

test('a failing pool releases its in-flight work while paused',async()=>{
  const acks=[],thread=new EventEmitter();
  const gate=new ReplayGate(t=>acks.push(t));
  thread.postMessage=()=>{};
  thread.terminate=async()=>{};
  const run=withReplayWorkers({},send=>send(1),{count:1,gate,spawn:()=>thread});
  gate.request(9);
  thread.emit('error',Error('cancelled'));
  await assert.rejects(run,/cancelled/);
  assert.equal(gate.active,0);
  assert.equal(gate.listenerCount('resume'),0);
  assert.deepEqual(acks,[9]);
});

test('speed prefixes extend one native sequence per horizon and dose without rounding partial totals',async()=>{
  const data={world:{itemInventory:{speed_up:24},units:{a:{id:'a',position:1,favoriteSeconds:0}}},
    rows:[],stats:{a:{speed:200}}};
  const seeds=[];
  const prefix=speedPrefixes((world,seconds,helpers)=>(positions,count,dealt)=>{
    assert.equal(count,160);
    const {speed}=helpers.getBaseStats(world.units.a);
    assert.equal(positions.get('a'),1);
    return {*steps(seed){
      seeds.push([seconds,speed,seed]);
      dealt.set('a',(dealt.get('a')||0)+speed*seconds);
      yield;
      dealt.set('b',(dealt.get('b')||0)+seed);
    }};
  },data);
  const run=(samples,amount,seconds=30)=>prefix({samples,seconds,
    ...(amount?{amount,speedId:'a'}:{})});
  await run(8);
  await run(8,24);
  await run(24,24,60);
  await run(8,23);
  await run(40,24);
  assert.equal((await run(80,24)).damage,224*30+40);
  const last=await run(160,24);
  assert.equal(last.damage,224*30+80);
  assert.equal(last.dps.a,224);
  assert.equal(last.dps.b,3);
  assert.deepEqual(seeds.filter(([h,v])=>h===30 && v===224).map(e=>e[2]),
    Array.from({length:160},(_,i)=>i));
  assert.equal(seeds.length,8+8+24+160);
  await run(8,24);
  assert.equal(seeds.at(-1)[2],7);
  await run(40);
  await run(8);
  assert.equal(seeds.at(-1)[2],7);
  assert.throws(()=>run(7),/prefix/);
  assert.throws(()=>run(24,25),/Missing/);
  assert.equal(data.stats.a.speed,200);
});

test('only known non-tempo rules enter the signature cache and 96 paired frames still require a probe',()=>{
  assert.deepEqual([...steadyWeapons()],[]);
  const inherited=Object.create({tempo(){}});
  assert.deepEqual([...steadyWeapons({plain:{extra(){}},timed:{tempo(){}},inherited,
    unknown:null,invalid:1,maybe:{tempo:null}})],['plain']);
  const standard={simulateFrame(){}},fast={frameHz:20};
  const settings={hz:20,split:true,samples:96,seedStart:260};
  const pick=diff=>checkedFrameEngine(standard,fast,{},settings,(e,_,p)=>{
    assert.equal(p.samples,4);
    assert.equal(p.byUnit,true);
    return {firstTen:[2],results:[5],damageByUnit:{a:e===fast?5+diff:5}};
  });
  assert.equal(pick(0),fast);
  assert.equal(pick(1),standard);
});

test('check the loaded logic step before trusting a frame or a solo replay',async()=>{
  const {checkBattleClock,battleHz}=await import('../battle-clock.mjs');
  const {speedHoldout}=await import('../replay-worker.mjs');
  const clock='const LOGIC_TICK_MS=1e3/20; const logicRunner=createFixedStepRunner({stepMs:LOGIC_TICK_MS,onStep:next})';
  assert.equal(battleHz,20);
  assert.equal(speedHoldout.hz,20);
  checkBattleClock(clock);
  checkBattleClock(clock.replace('1e3/20','1000 / 20'));
  for (const other of ['',clock+clock,clock.replace('/20','/60'),clock.replace('/20','/20+1'),
    clock.replace('stepMs:LOGIC_TICK_MS','stepMs:50')]) {
    assert.throws(()=>checkBattleClock(other),/Unsupported game combat step/);
  }
  assert.throws(()=>projectCombat(null,null,{hz:60}),/tick rate/);
});

test('link every angel from the asset roster even before the first rematch recruit',async()=>{
  const {configureSatelliteRoster}=await import('../replay.mjs');
  const table={angels:[{unitId:'hidden',rematch:{members:2}}]};
  const calls=[],system={configureSatellites:t=>calls.push(t),linkSatelliteUnits:ids=>calls.push(ids)};
  assert.throws(()=>configureSatelliteRoster(system,table,{carry:{}}),/Incomplete/);
  assert.equal(calls.length,0);
  configureSatelliteRoster(system,table,{carry:{},hidden:{}});
  assert.deepEqual(calls,[table,['carry','hidden']]);
});

test('keep parked trials intact and reject stale or duplicate acknowledgements across pools',async()=>{
  const sent=[],lanes=[],acks=[];
  const gate=new ReplayGate(t=>acks.push(t));
  const spawn=()=>{
    const thread=new EventEmitter();
    thread.postMessage=m=>sent.push(m);
    thread.terminate=async()=>{};
    lanes.push(thread);
    return thread;
  };
  const run=i=>withReplayWorkers({},send=>Promise.all([send(i),send(i+2)]),{gate,count:1,spawn});
  const both=Promise.all([run(0),run(1)]);
  gate.request(7);
  lanes[0].emit('message',{parked:7});
  lanes[0].emit('message',{parked:7});
  assert.equal(gate.active,1);
  lanes[1].emit('message',{parked:6});
  assert.deepEqual(acks,[]);
  lanes[1].emit('message',11);
  assert.deepEqual(acks,[7]);
  assert.deepEqual(sent,[0,1]);
  gate.request(0);
  assert.equal(gate.active,2);
  assert.deepEqual(sent,[0,1,3]);
  gate.request(8);
  lanes[0].emit('message',{parked:7});
  lanes[1].emit('message',{parked:8});
  assert.deepEqual(acks,[7]);
  lanes[0].emit('message',{parked:8});
  assert.deepEqual(acks,[7,8]);
  gate.request(0);
  lanes[0].emit('message',10);
  lanes[1].emit('message',13);
  lanes[0].emit('message',12);
  assert.deepEqual(await both,[[10,12],[11,13]]);
  assert.equal(gate.active,0);
  assert.equal(gate.listenerCount('resume'),0);
});

test('a real worker returns its original job on release and can terminate while parked', {timeout:12000},async t=>{
  const {Worker}=await import('node:worker_threads');
  const {once}=await import('node:events');
  const path=new URL('../replay-worker.mjs',import.meta.url).href;
  const src=`import {workerData,parentPort} from 'node:worker_threads';
    import {pauseRowReplay} from '${path}';
    parentPort.on('message',n=>{
      while(!Atomics.load(workerData,0)) Atomics.wait(workerData,0,0n,100);
      pauseRowReplay(workerData,parked=>parentPort.postMessage({parked}));
      parentPort.postMessage(n+1);
    });`;
  for(const abort of [false,true]){
    const events=new EventEmitter();
    const gate=new ReplayGate(n=>events.emit('ack',n));
    let worker;
    const spawn=()=>worker=new Worker(new URL('data:text/javascript,'+encodeURIComponent(src)),{workerData:gate.rowSignal});
    const task=withReplayWorkers({},send=>send(7),{count:1,gate,spawn});
    t.after(()=>worker.terminate());
    const first=once(events,'ack');
    gate.request(1);
    assert.deepEqual(await first,[1]);
    assert.equal(gate.active,0);
    if(abort){
      const failed=assert.rejects(task,/exited/);
      await worker.terminate();
      await failed;
    }else{
      gate.request(0);
      assert.equal(await task,8);
    }
    assert.equal(gate.active,0);
  }
});

test('detached estimates yield to the event loop without changing native input or control hooks',async()=>{
  const world={},input={samples:40},helpers={},output=new Map(),events=[];
  const cancelled=()=>false;
  const run=workerEstimator(async (w,seconds,i,h,budget)=>{
    assert.equal(w,world);
    assert.equal(seconds,30);
    assert.equal(i,input);
    assert.equal(h,helpers);
    assert.equal(budget.sliceMs,25);
    assert.equal(budget.cancelled,cancelled);
    await budget.yieldControl();
    events.push('continued');
    return output;
  });
  const options={sliceMs:25,cancelled};
  setImmediate(()=>events.push('other'));
  assert.equal(await run(world,30,input,helpers,options),output);
  assert.deepEqual(events,['other','continued']);
  assert.equal(options.yieldControl,undefined);
  await run(world,30,input,helpers,{...options,yieldControl:()=>events.push('pause')});
  assert.deepEqual(events.slice(-2),['pause','continued']);
});
