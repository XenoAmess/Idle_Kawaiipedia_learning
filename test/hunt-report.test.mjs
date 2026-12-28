import test from 'node:test';
import assert from 'node:assert/strict';
import {huntReport} from '../hunt-report.mjs';

test('never present a simulated improvement as a confirmed selection',()=>{
  const current={targets:[{id:'a',name:'A',chance:.2}],score:.001};
  const best={...current,score:.0012,search:{id:'a',kind:'star'}};
  const events=[{event:'hunt-review',time:new Date().toISOString(),current,best,bySize:{1:best},
    margins:[.1,.2,.3],patterns:1,combinations:1,plan:{}}];
  assert.match(huntReport(events),/A 星星.+20.00%/);
  assert.match(huntReport(events),/尚无保存回执/);
  events.push({event:'hunt-selected',verified:false});
  assert.match(huntReport(events),/保存未核验/);
  events.push({...events[0],plan:undefined});
  assert.match(huntReport(events),/保持原组合/);
});

test('show the live slot counter even before a new review has arrived',()=>{
  const report=huntReport([],{huntIds:['a','b'],hunt:['A','B'],huntLimit:4});
  assert.match(report,/2\/4 A、B/);
  assert.match(report,/尚有空位/);
});

test('differentiate the actual single guarantee from the per-character plan',()=>{
  const ids=['a','b','c'];
  const text=huntReport([],{hunt:['A','B','C'],huntIds:ids,huntLimit:3,
    search:{id:'b',name:'B',kind:'lamp',wins:223}},{ids,queue:[
      {id:'b',kind:'lamp'},{id:'c',kind:'star'}],remaining:4});
  assert.match(text,/游戏当前保底 B 灯 223\/600/);
  assert.match(text,/A 无可选首件、B 灯、C 星星/);
  assert.match(text,/剩余普通结算 4/);
});
