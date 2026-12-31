import assert from 'node:assert/strict';
import test from 'node:test';
import os from 'node:os';
import {constantBystander,powerBudget,powerSeries,powerSession,previewPower,previewRate,previewRemainder,previewSpeed,samePanels} from '../power-preview.mjs';

test('only a constant non-recipient one double away can be reconciled without changing any gain',()=>{
  const observed=431869365449616.94,local=431869365449616.9;
  const ids=['a','b','c'];
  const panel=(extra,v)=>{
    const counters={};
    for (const n of [8,40]) counters[n]=[['lead',1e32*n],['a',(1000+extra)*n],['b',400*n],
      ['c',100*n],['other',n===8?84869624237579.97:v]];
    return {counters,damage:1e32,screen:1e32};
  };
  const control=panel(0,observed),live=panel(1,observed);
  const prices=[0,1,2,3].map(k=>panel(k,local));
  assert.equal(samePanels(live,prices[1],5),false);
  const fixed=constantBystander(control,live,prices,1,ids,5);
  assert.ok(samePanels(control,fixed[0],5) && samePanels(live,fixed[1],5));
  assert.equal(prices[1].counters[40][4][1],local);
  for(const n of [8,40]) for (const i of [1,2,3]) {
    const delta=p=>p[i].counters[n].map(([,v],k)=>v-p[0].counters[n][k][1]);
    assert.deepEqual(delta(fixed),delta(prices));
  }
  for (const mutate of [
    p=>p[2].counters[40][4][1]=observed,
    p=>p.forEach(q=>q.counters[40][4][1]-=.0625),
    p=>p[1].counters[40][1][1]++,
    p=>p[2].counters[8][4][1]++,
    p=>p[1].counters[8][1][1]++,
    p=>p[3].damage*=2,
    p=>p[3].counters[8][4]=null
  ]) {
    const copy=structuredClone(prices);
    mutate(copy);
    assert.equal(constantBystander(control,live,copy,1,ids,5),undefined);
  }
  assert.equal(constantBystander(control,live,prices,1,['a','b','other'],5),undefined);
  assert.equal(constantBystander(panel(0,local),live,prices,1,ids,5),undefined);
});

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
  for (const [resultLeft,remaining,expected] of [[9.8,9.5,6400],[8.2,9,5600],[9,8,5400],
    [9,7.9,3000],[7,9,3000],[9,undefined,3000]]) {
    let budget;
    const trial=await previewSpeed(async()=>({...await capture(),remaining}),{...first,resultLeft},plan,
      (s,v,ms)=>{budget=ms;return run(s,v);});
    assert.equal(budget,expected);
    assert.deepEqual(trial.seconds,result.seconds);
  }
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

test('a parallel full stack can use the tail of a slow live control only with both clocks intact',()=>{
  assert.equal(powerBudget(9.75,9.65,73,5,true),7150);
  assert.equal(powerBudget(9.95,9.95,55,5,true),7200);
  assert.equal(powerBudget(9,8.1,24,5,true),5600);
  for (const args of [[8.99,9.4,73,5],[9.75,7.99,73,5],[9,9,73,4],[9,9,97,5],[9,NaN,73,5]])
    assert.equal(powerBudget(...args,true),powerBudget(...args));
});

test('reuse workers once only after the first power stack, with a brand new world in every message',async t=>{
  t.mock.method(os,'availableParallelism',()=>32);
  const first={epoch:2,endTick:40,formation:'layout',equipped:'gear',progress:'before',resultLeft:9,
    items:{attack_up:50,crit_mult_up:50}};
  const second={...first,progress:'after',resultLeft:6,items:{attack_up:0,crit_mult_up:50}};
  const jobs=item=>[3,3,3,25,50].map(amount=>({item,amount}));
  for (const patch of [null,{epoch:3},{endTick:140},{formation:'changed'},{equipped:'other'},
      {progress:'before'},{items:{attack_up:1,crit_mult_up:50}}]) {
    let starts=0,ends=0;
    const power=powerSession(async(_,run)=>{
      const lane=++starts;
      try { return await run(async job=>[lane,job.snapshot?.build]); }
      finally { ends++; }
    });
    const trace={};
    const a=await power({build:'original'},jobs('attack_up'),500,first,{});
    assert.deepEqual(a,Array(5).fill([1,undefined]));
    const b=await power({build:'current'},jobs('crit_mult_up'),500,{...second,...patch},trace);
    assert.deepEqual(b,Array(5).fill(patch?[2,undefined]:[1,'current']));
    assert.equal(!!trace.reused,!patch);
    await power({},jobs('crit_mult_up'),500,second,{});
    assert.equal(starts,patch?3:2);
    assert.equal(ends,starts);
  }
});

test('an unclaimed or interrupted power pool releases and cannot answer a later quote',async t=>{
  t.mock.method(os,'availableParallelism',()=>32);
  const first={epoch:1,endTick:100,progress:'a',resultLeft:9,items:{attack_up:50,crit_mult_up:50}};
  const second={...first,progress:'b',resultLeft:6,items:{attack_up:0,crit_mult_up:50}};
  let closed=0,fail;
  const power=powerSession(async(_,run)=>{
    try {
      return await run(async q=>{
        if (fail===q.item) throw Error('lost worker');
        return q.amount;
      });
    } finally { closed++; }
  },30);
  const quote=(item,s,trace={})=>power({build:s.progress},Array(5).fill({item,amount:3}),500,s,trace);
  await quote('attack_up',first);
  await new Promise(resolve=>setTimeout(resolve,60));
  assert.equal(closed,1);
  const trace={};
  await quote('crit_mult_up',second,trace);
  assert.equal(trace.reused,undefined);
  for (fail of ['attack_up','crit_mult_up']) {
    if (fail==='crit_mult_up') await quote('attack_up',first);
    await assert.rejects(quote(fail,fail==='attack_up'?first:second),/lost worker/);
  }
  assert.equal(closed,4);
});

test('reserve five seconds for the final small dose after a slow quarter-step quote',async()=>{
  for (let stock=4;stock<24;stock++) {
    const step=Math.floor(stock/4);
    const n=3+[step,step*2].filter(k=>k!==3).length;
    assert.equal(powerBudget(9.8,9.55,stock,n),4400);
    assert.equal(powerBudget(8.6,9.1,stock,n),3600);
    assert.equal(powerBudget(9.1,8.25,stock,n),3250);
    for (const [a,b,k] of [[7.9,9,n],[9,8,n],[9,9,9-n],[9,undefined,n]])
      assert.equal(powerBudget(a,b,stock,k),3000);
  }
  const plans=['a','b','c','a','a'].map((id,i)=>({id,amount:[3,3,3,1,2][i],item:'attack_up'}));
  const capture=()=>({snapshot:{},variants:plans,remaining:9.4});
  const trace={};
  const quote=await previewPower(capture,{resultLeft:9.6},plans,6,async(_,v,budget)=>{
    assert.equal(budget,4400);
    throw Error('Power preview timeout');
  },trace);
  assert.equal(quote,undefined);
  assert.equal(trace.timeout,true);
  assert.equal(trace.valid,undefined);
});

test('price a remainder on one control and three owners with identical dose and item',async()=>{
  for (const item of ['attack_up','crit_mult_up']) for (const stock of [2,3]) {
    const plans=['a','b','c'].map(id=>({id,item,amount:stock}));
    const variants=plans.map(p=>({...p,base:{}}));
    const first={roster:3,epoch:1,endTick:2,resultLeft:9};
    const panel={screen:90,damage:90,counters:{}};
    for (const n of [8,40]) panel.counters[n]=plans.map(p=>[p.id,30*n]);
    const snapshot={stats:{a:{},b:{},c:{}}};
    const prices=[panel,panel,panel,panel];
    const quote=(rows=plans,s=first,n=stock,left=8,expected=6200)=>previewRemainder(async input=>{
      assert.deepEqual(input.plans,plans);
      assert.equal(input.stock,stock);
      return {snapshot,variants,remaining:left};
    },s,rows,n,async(m,v,budget)=>{
      assert.equal(budget,expected);
      assert.equal(m,snapshot);
      assert.deepEqual(v,[{},...variants]);
      return prices;
    });
    assert.deepEqual(await quote(),prices);
    assert.deepEqual(await quote(plans,{...first,resultLeft:9.9},stock,9.75,7800),prices);
    assert.deepEqual(await quote(plans,first,stock,9.3,7200),prices);
    assert.equal(await quote(plans,{...first,resultLeft:7.99}),undefined);
    for (const n of [1,4]) assert.equal(await quote(plans,first,n),undefined);
    for (const patch of [{amount:1},{item:'crit_rate_up'},{id:'a'}])
      assert.equal(await quote([plans[0],{...plans[1],...patch},plans[2]]),undefined);
  }
});

test('validate full rate control and three same-size challengers against the settlement',async()=>{
  const plans=['a','b','c'].map(id=>({id,amount:192,item:'crit_rate_up'}));
  const variants=plans.map(p=>({...p,base:{critRate:50}}));
  const snapshot={stats:{a:{},b:{},c:{}}};
  const panel={screen:90,damage:90,counters:{8:[],40:[]}};
  for (const n of [8,40]) panel.counters[n]=plans.map(p=>[p.id,30*n]);
  const input={snapshot,variants,remaining:6};
  const first={roster:3,epoch:1,endTick:13,favoriteTimes:{}};
  const prices=Array.from({length:4},()=>structuredClone(panel));
  const quote=(source=input,rows=prices)=>previewRate(async()=>source,first,plans,2663,
    async(s,v,budget)=>{
      assert.equal(s,snapshot);
      assert.deepEqual(v,[{},...variants]);
      assert.equal(budget,4000);
      return rows;
    });
  assert.deepEqual(await quote(),prices);
  for (const [stock,amount,budget] of [[5727,768,7200],[586,586,7200],[5727,1536,7200],[5727,1537,0]]) {
    let used=0;
    const batch=plans.map(p=>({...p,amount}));
    const run=remaining=>previewRate(async()=>({snapshot,remaining,variants:batch.map(p=>({...p,base:{}}))}),
      {...first,resultLeft:9.75},batch,stock,async(s,v,millis)=>{used=millis;return prices;});
    await run(9.5);
    assert.equal(used,budget);
    await run(6);
    assert.equal(used,budget?4200:0);
  }
  assert.equal(await quote({...input,remaining:3}),undefined);
  assert.equal(await quote({...input,variants:variants.toReversed()}),undefined);
  assert.equal(await quote(input,prices.slice(1)),undefined);
  for (const n of [8,40]) {
    const bad=structuredClone(prices);
    bad[3].counters[n][1][0]='unknown';
    assert.equal(await quote(input,bad),undefined);
  }
});

test('only overlapping small curves may use the extra worker time with a bounded write margin',()=>{
  for (const n of [4,11,14,18,22,23]) {
    const k=Math.floor(n/4)===3?4:5;
    assert.equal(powerBudget(9.75,9.5,n,k,true),6200);
    assert.equal(powerBudget(9.75,7.1,n,k,true),4400);
    assert.equal(powerBudget(9.75,6,n,k,true),3300);
    for (const [a,b,c] of [[8.99,8.5,k],[9,5.9,k],[9,9,9-k],[9,undefined,k]])
      assert.equal(powerBudget(a,b,n,c,true),powerBudget(a,b,n,c));
  }
});
