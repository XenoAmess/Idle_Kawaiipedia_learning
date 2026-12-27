import test from 'node:test';
import assert from 'node:assert/strict';
import { reaches, supportPairs, compareSupports } from '../support.mjs';

test('respect diagonal, horizontal and row targets, including grid edges',()=>{
  assert.ok(reaches('row up_left up up_right',32,28));
  assert.ok(reaches('row up_left up up_right',32,30));
  assert.ok(reaches('right',31,32));
  assert.ok(!reaches('right',29,30));
  assert.ok(!reaches('down_left',30,34));
  assert.ok(!reaches('row',30,30));
  assert.ok(!reaches('self',29,28));
});

test('new support can reach a stationary carry without sacrificing its dark row',()=>{
  const units=['dark','dark','dark','dark','dark','fire','light'].map((element,position)=>({
    id:String(position),position,element,trait:{target:position>4?'right':'self'}
  }));
  const dps={0:0,1:500,2:300,3:0,4:0,5:20,6:1};
  const before=structuredClone(units);
  assert.deepEqual(supportPairs(units,dps),[['0','6']]);
  assert.deepEqual(supportPairs([...units].reverse(),dps),[['6','0']]);
  assert.deepEqual(units,before);
});

test('require a verified snapshot before screening support combinations',async()=>{
  await assert.rejects(compareSupports(null,{}),/matching native reference/);
});
