import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { SealProjection,combineSealFrames } from '../seal-projection.mjs';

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
