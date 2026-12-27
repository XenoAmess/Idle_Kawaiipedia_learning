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

test('exploration may break a secondary row but never moves protected units or breaks a carry row',()=>{
  const units=Array.from({length:15},(_,position)=>({
    position,id:String(position),element:['fire','water','dark'][Math.floor(position/5)],
    trait:{target:position===12?'down':position===14?'left':'self'}
  }));
  const dps=Object.fromEntries(units.map(u=>[u.id,Number([6,7].includes(u.position))]));
  assert.deepEqual(supportPairs(units,dps),[]);
  const pairs=supportPairs(units,dps,{explore:true});
  assert.ok(pairs.some(([x,y])=>x==='1' && y==='12'));
  assert.ok(!pairs.flat().includes('14'));
  assert.deepEqual(supportPairs(units,dps,{explore:true,protectedIds:['12']}),[]);
});
