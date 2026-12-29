import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { SealProjection,combineSealFrames,liveSealFrames } from '../seal-projection.mjs';

const data={time:1000,stage:7,endTick:57602,epoch:144};
const s={battleStage:7,battleLeft:20,mode:'challenge',phase:'battle',epoch:144};
const report={baseline:1552180629,base50:1549331120,carry50:1491820121,withCarry:1514373858,withSurge:1523568256,
  frame:1658839685,frame50:1708022962,surge50:1536467879};
test('combine individual seal samples, not rounded chunk means or medians',()=>{
  const a={seedStart:0,results:[...Array(11).fill(10),100]};
  const b={seedStart:12,results:[...Array(10).fill(14),15,16]};
  assert.deepEqual(combineSealFrames([a,b]),{mean:16,median:14});
  for (const chunks of [[a],[b,a],[a,a],[a,b,b],[a,{...b,results:b.results.slice(1)}],
    [a,{...b,results:b.results.with(0,NaN)}],[a,{...b,results:b.results.with(4,0)}]])
    assert.throws(()=>combineSealFrames(chunks),/seal samples/);
});
function run(clock){
  const workers=[];
  const projection=new SealProjection(()=>{
    const child=Object.assign(new EventEmitter(),{exitCode:null,
      send(value){this.data=value;},kill(){this.killed=true;}});
    workers.push(child);
    return child;
  },clock);
  projection.start(data);
  return {projection,worker:workers[0],workers};
}

test('report one independent projection before settlement in the matching battle only',()=>{
  const {projection,worker}=run();
  assert.equal(worker.data,data);
  assert.equal(projection.poll(s,1100),undefined);
  worker.emit('message',report);
  const observation=projection.poll(s,9475);
  assert.equal(observation.event,'seal-projection');
  assert.equal(observation.endTick,57602);
  assert.equal(observation.model.frame50,1708022962);
  assert.equal(observation.elapsed,8475);
  assert.equal(projection.poll(s,12000),undefined);
  assert.ok(worker.killed);
});

test('focus, changed epoch, different stage, short clock, failure and late replies veto predictions',()=>{
  for (const change of [{epoch:145},{focused:true},{paused:true},{mode:'normal'},{phase:'result'},
    {challengeResult:{}},{battleLeft:1},{battleStage:8}]) {
    const {projection,worker}=run();
    worker.emit('message',report);
    assert.equal(projection.poll({...s,...change},1200).event,'seal-projection-skipped');
    assert.ok(worker.killed);
    assert.equal(projection.poll(s,1500),undefined);
  }
  for (const [event,message] of [['error',Error('fork')],['exit',1],['message',{error:true}],
    ['message',{...report,base50:undefined}],['message',{...report,carry50:0}],
    ['message',{...report,frame50:NaN}]]) {
    const {projection,worker}=run();
    worker.emit(event,message);
    assert.equal(projection.poll(s,9000).event,'seal-projection-skipped');
  }
  const {projection,worker}=run();
  assert.equal(projection.poll(s,27000).event,'seal-projection-skipped');
  assert.ok(worker.killed);
});

test('an abandoned worker cannot attach its response to the next seal',()=>{
  const {projection,worker,workers}=run();
  projection.start({...data,endTick:58002});
  assert.ok(worker.killed);
  worker.emit('message',report);
  assert.equal(projection.poll(s,1800),undefined);
  workers[1].emit('message',report);
  assert.equal(projection.poll(s,9000).endTick,58002);
});

test('separate the launch, worker and live confirmation without credit for late confirmations',()=>{
  for (const now of [9500,27000]) {
    let t=1050;
    const {projection,worker}=run(()=>t);
    t=7050;
    worker.emit('message',report);
    const event=projection.poll(s,now);
    assert.deepEqual(event.timing,{toLaunch:50,worker:6000,toPoll:now-t});
    assert.equal(event.elapsed,Object.values(event.timing).reduce((n,t)=>n+t,0));
    assert.equal(event.event,now===9500?'seal-projection':'seal-projection-skipped');
  }
});

test('two or four lanes preserve every seed and live timer in the same 24-sample estimate',async()=>{
  const d={snapshot:{units:1},clock:400,dynamic:{a:7},surgeReadyAt:6000};
  const values=Array.from({length:24},(_,i)=>i**2+1);
  for (const n of [2,4]) {
    const seen=[];
    const result=await liveSealFrames(d,n,async(snapshot,run,{count})=>{
      assert.equal(snapshot,d.snapshot);
      assert.equal(count,n);
      return run(async({liveSeal,seedStart,samples})=>{
        assert.equal(liveSeal.dynamic,d.dynamic);
        assert.equal(liveSeal.surgeReadyAt,6000);
        assert.equal(liveSeal.clock,400);
        assert.equal(samples,24/n);
        seen.push(seedStart);
        return {seedStart,results:values.slice(seedStart,seedStart+samples)};
      });
    });
    assert.deepEqual(seen,n===2?[0,12]:[0,6,12,18]);
    assert.deepEqual(result.results,values);
    assert.equal(result.mean,Math.round(values.reduce((a,b)=>a+b)/24));
  }
  await assert.rejects(liveSealFrames(d,3));
  const chunks=[0,6,12,18].map(seedStart=>({seedStart,results:Array(6).fill(1)}));
  assert.throws(()=>combineSealFrames(chunks.with(3,chunks[0])));
  assert.throws(()=>combineSealFrames(chunks.with(2,{seedStart:12,results:Array(5).fill(1)})));
});

test('require the exact live first-clear threshold and a complete hit count',()=>{
  const valid={...report,frameHp:5e12,frameClears:20,frameSamples:24};
  for(const diff of [{},{frameClears:0},{frameClears:24},{frameClears:-1},{frameClears:25},
      {frameClears:2.5},{frameHp:15e12},{frameSamples:23}]){
    const {projection,workers}=run();
    projection.start({...data,hp:5e12});
    workers.at(-1).emit('message',{...valid,...diff});
    const ok=Object.keys(diff).length===0 || [0,24].includes(diff.frameClears);
    assert.equal(projection.poll(s,9000).event,ok?'seal-projection':'seal-projection-skipped');
  }
});

test('prospective weak start defers a single normal round without consuming a seal cooldown',async()=>{
  for (const clears of [4,6,7,19,25]) {
    const {projection,workers}=run();
    const frame={...data,stage:31,hp:100};
    const opening={...s,nextSeal:31,nextHp:100,endTick:data.endTick,resultLeft:9};
    const pending=projection.preflight(frame,opening,105,2000);
    workers.at(-1).emit('message',{...report,frameHp:100,frameSamples:24,frame50:88,frameClears:clears});
    const result=await pending;
    assert.equal(result.defer,clears<=6);
    assert.equal(projection.held(opening,2100),clears<=6);
    assert.equal(projection.held({...opening,epoch:2},2100),false);
    const next={...opening,endTick:opening.endTick+100};
    assert.equal(projection.held(next,22000),false);
    if (clears<=6) assert.equal(await projection.preflight({...frame,endTick:next.endTick},next,105,22000),undefined);
    else assert.ok(projection.pending);
    projection.close();
  }
});

test('a validated early frame decision can release the launch but never counts as a complete forecast',async()=>{
  for (const mode of ['weak','ok','failed','drift','takeover']) {
    let clock=2000;
    const {projection,workers}=run(()=>clock);
    const input={...data,stage:35,hp:100};
    const opening={...s,nextSeal:35,nextHp:100,endTick:data.endTick,resultLeft:9};
    const task=projection.preflight(input,opening,108,clock);
    const worker=workers.at(-1);
    assert.equal(worker.data.preflight,true);
    const early={frame:90,frame50:88,frameHp:100,frameSamples:24,frameClears:mode==='weak'?6:8};
    clock+=2250;
    worker.emit('message',{early});
    const decision=await task;
    assert.equal(decision.elapsed,2250);
    assert.equal(decision.defer,mode==='weak');
    if (decision.defer) {
      assert.equal(projection.pending,null);
      assert.ok(worker.killed);
      continue;
    }
    const battle={...s,battleStage:35};
    assert.equal(projection.poll(battle,clock+100),undefined);
    clock+=1300;
    if (mode==='failed') worker.emit('exit',1);
    else worker.emit('message',{...report,...early,frame50:mode==='drift'?89:88});
    const event=projection.poll({...battle,focused:mode==='takeover'},clock+100);
    assert.equal(event.event,mode==='ok'?'seal-projection':'seal-projection-skipped');
    if (mode==='ok') assert.equal(event.timing.worker,3550);
  }
});

const supply={...s,battleStage:20,formation:'row',endTick:57602,nextSeal:40,stage20Pack:true,
  seals:Array(20).fill([18,5e20])};
const repeat={value:20,launchForecast:4e20,prediction:{bundle:true}};
const receipt={action:'start',target:20,stage:20,result:'observed',won:true,inventoryConfirmed:true,damage:3e20};
function sampled(frame50=4e20) {
  const {projection:p,workers}=run(()=>1000);
  const launch=(now=300000,state={},req={})=>p.afterLaunch({...data,stage:20},{...supply,...state},
    {...repeat,...req},now);
  assert.equal(launch(1000),undefined);
  workers.at(-1).emit('message',{...report,frame50});
  assert.equal(p.poll(supply,2000).event,'seal-projection');
  return {p,launch,workers};
}

test('omit only a repeat supply diagnostic after a matching clear and receipt, without renewing the sample',()=>{
  const {p,launch,workers}=sampled();
  const before=workers.length;
  p.settle(receipt);
  assert.deepEqual(launch(),{event:'seal-projection-omitted',stage:20,endTick:57602,sampleAge:298000});
  assert.equal(p.poll(supply,301000),undefined);
  assert.equal(workers.length,before);
  p.settle(receipt);
  assert.ok(launch(1801999));
  p.settle(receipt);
  assert.equal(launch(1802000),undefined);
  assert.equal(workers.length,before+1);
});

test('retain fresh observations for changed controls, failed rewards and every advancement',()=>{
  for(const patch of [null,{won:false},{inventoryConfirmed:false},{resumed:true},{result:'lost'},
      {target:21},{stage:19},{damage:1e16},{damage:Infinity}]) {
    const {p,launch}=sampled();
    if(patch)p.settle({...receipt,...patch});
    assert.equal(launch(),undefined);
  }
  for (const [state,req] of [[{formation:'y'}],[{stage20Pack:false}],[{nextSeal:20}],[{seals:[]}],
      [{seals:Array(20).fill([4,5e20])}],[{epoch:99}],[{focused:true}],[{paused:true}],
      [{},{advance:true}],[{},{launchForecast:1e16}],[{},{prediction:{}}],[{},{value:21}]]) {
    const {p,launch}=sampled();
    p.settle(receipt);
    assert.equal(launch(300000,state,req),undefined);
  }
  for (const patch of [{focused:true},{paused:true},{epoch:145},{formation:'changed'}]) {
    const {p,launch}=sampled();
    p.settle(receipt);
    p.poll({...supply,...patch},3000);
    assert.equal(launch(),undefined);
  }
  const {p,launch}=sampled(1e16);
  p.settle(receipt);
  assert.equal(launch(),undefined);
});
