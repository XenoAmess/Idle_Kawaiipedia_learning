import assert from 'node:assert/strict';
import test from 'node:test';
import {powerBudget,powerSeries,previewPower,previewSpeed,samePanels} from '../power-preview.mjs';

test('keep a full native power trajectory per worker and validate every counter',async()=>{
  const snapshot={world:{units:{a:{id:'a',position:1},b:{id:'b',position:2},c:{id:'c',position:3}}},
    stats:{a:1,b:2,c:3},rows:[[0,1]]};
  let next=0;
  const factory=(world,seconds,helpers)=>(positions,n,dealt)=>{
    assert.equal(seconds,30);
    assert.equal(n,40);
    assert.equal(positions.get('b'),2);
    assert.equal(helpers.getRowBonuses().get(0),1);
    return {steps:function*(index){
      assert.equal(index,next++);
      for (const u of Object.values(world.units)) {
        dealt.set(u.id,(dealt.get(u.id)??0)+helpers.getBaseStats(u)*seconds);
        yield;
      }
    }};
  };
  const price=powerSeries(factory,snapshot,'b',7);
  assert.equal(price.damage,330);
  assert.equal(price.screen,330);
  assert.equal(price.counters[8][1][1],1680);
  assert.equal(snapshot.stats.b,2);
  const plans=['a','b','c','a'].map((id,i)=>({id,amount:i===3?25:3,item:'attack_up'}));
  const run=async()=>Array(4).fill(price);
  const first={roster:3,endTick:100,epoch:42,favoriteTimes:{}};
  const capture=async()=>({snapshot,variants:plans});
  const result=await previewPower(capture,first,plans,50,run);
  assert.ok(samePanels(price,result.panels[0],3));
  const five=[...plans,{...plans[0],amount:50}];
  const broad=()=>({snapshot,variants:five});
  assert.equal(await previewPower(broad,first,five,50,run),undefined);
  const preview=await previewPower(broad,first,five,50,async()=>Array(5).fill(price));
  assert.ok(samePanels(price,preview.panels[4],3));
  for (const corrupt of [p=>p.damage++,p=>p.counters[40][1][0]='a',p=>p.counters[8][0][1]=-1]) {
    const other=structuredClone(price);
    corrupt(other);
    const drift=async()=>[other,...Array(4).fill(price)];
    assert.equal(await previewPower(broad,first,five,50,drift),undefined);
  }
  for (const corrupt of [p=>p.screen++,p=>p.counters[8].pop(),
    p=>p.counters[40].reverse(),p=>p.counters[40][1][1]++,p=>p.counters[8][1][1]=NaN]) {
    const other=structuredClone(price);
    corrupt(other);
    assert.equal(samePanels(price,other,3),false);
  }
  assert.equal(await previewPower(capture,first,plans.toReversed(),50,run),undefined);
  assert.equal(await previewPower(capture,first,plans,50,async()=>{throw Error('worker failed');}),undefined);
  assert.equal(await previewPower(capture,first,plans,50,async()=>[price]),undefined);
});

test('a full speed preview runs six native series and rejects incomplete or inconsistent horizons',async()=>{
  const units=Object.fromEntries(['a','b','c'].map((id,position)=>[id,{id,position}]));
  const snapshot={world:{units},stats:{a:{speed:100},b:{speed:2},c:{speed:3}},rows:[]};
  const first={roster:3,items:{speed_up:26}},plan={id:'a',item:'speed_up',amount:26};
  const capture=async()=>({snapshot,variants:[{...plan,base:{speed:126}}]});
  const run=async(data,variants)=>variants.map(({id,base,seconds,samples})=>
    powerSeries((w,t,helpers)=>(positions,n,dealt)=>{
      assert.equal(n,t===30?40:24);
      return {steps:function*(){
        for (const u of Object.values(w.units))
          dealt.set(u.id,(dealt.get(u.id)??0)+helpers.getBaseStats(u).speed*t);
      }};
    },data,id,base,seconds,samples));
  const result=await previewSpeed(capture,first,plan,run);
  assert.deepEqual(result.seconds,{10:[1050,1310],60:[6300,7860]});
  assert.equal(result.after.damage,3930);
  assert.equal(snapshot.stats.a.speed,100);
  for(const change of [p=>p.pop(),p=>p[0].damage++,p=>p[4].counters[24][0][0]='missing',
    p=>p[5].counters[8][2][1]=NaN])
    assert.equal(await previewSpeed(capture,first,plan,async(...args)=>{
      const p=await run(...args);change(p);return p;
    }),undefined);
  assert.equal(await previewSpeed(capture,first,{...plan,amount:25},run),undefined);
  assert.equal(await previewSpeed(capture,first,plan,async()=>{throw Error('timeout');}),undefined);
});

test('allow a slow full control only when both opening and capture have ample time',()=>{
  assert.equal(powerBudget(9.8,9.4,52,5),5200);
  assert.equal(powerBudget(9,8.2,52,5),4600);
  assert.equal(powerBudget(8,9.1,24,5),4400);
  for (const args of [[9,7.9,50,5],[7.9,9,50,5],[9,9,52,4],[9,9,13,5],
      [9,undefined,52,5],[NaN,9,52,5]]) assert.equal(powerBudget(...args),3000);
});
