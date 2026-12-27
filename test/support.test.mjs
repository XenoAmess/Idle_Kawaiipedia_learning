import test from 'node:test';
import assert from 'node:assert/strict';
import { reaches, supportPairs, compareSupports, jointOptions, compareJoint } from '../support.mjs';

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
  await assert.rejects(compareJoint({}, {}, null),/matching native reference/);
});

test('disjoint groups must still preserve the lead row after each swap',()=>{
  const units=Array.from({length:10},(_,position)=>({
    position,id:String(position),element:position<2?'dark':'light'
  }));
  const dps=Object.fromEntries(units.map(u=>[u.id,Number(['2','3'].includes(u.id))]));
  const a=['0','5'], b=['1','6'], c=['7','8'], d=['6','9'];
  assert.deepEqual(jointOptions(units,dps,[a,b,c],{explore:true}),[]);
  assert.deepEqual(jointOptions(units,dps,[a,b,c,d],{explore:true}),[[a,c,d]]);
  assert.deepEqual(jointOptions(units,dps,[a,b,c,['0','9']],{explore:true}),[]);
});

test('an apparent winner fails on a weak prefix or a longer sample run',async()=>{
  const roster=Array.from({length:10},(_,position)=>({
    position,id:String(position),name:'n'+position,element:'dark',
    trait:{target:position>=5?'up':'self'}
  }));
  // Each of the three donors can move onto a different cell in the carry row.
  for (const u of roster.slice(5)) u.trait.target='row';
  const units=Object.fromEntries(roster.map(u=>[u.id,u]));
  const dps=Object.fromEntries(roster.map(u=>[u.id,Number(u.position<2)]));
  const reference={dps,damage:1000};
  for (const bad of ['prefix','later','short','none']) {
    const result=await compareJoint({world:{units},reference},{},async(swaps,n,h)=>{
      if (!swaps.length) return reference;
      if (bad==='prefix' && swaps.length===2) return {damage:995};
      if (bad==='later' && n===160 && h===30) return {damage:1120};
      if (bad==='short' && n===40 && h===10) return {damage:1080};
      return {damage:1000+60*swaps.length};
    });
    assert.ok(result.groups>0);
    assert.equal(result.results.length,3);
    assert.ok(result.results.every(r=>r.qualifies===(bad==='none')));
  }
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
