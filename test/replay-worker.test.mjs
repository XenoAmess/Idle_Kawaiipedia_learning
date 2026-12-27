import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { withSpeedWorkers,withReplayWorkers } from '../replay-worker.mjs';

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
