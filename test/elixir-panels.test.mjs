import test from 'node:test';
import os from 'node:os';
import assert from 'node:assert/strict';
import {observe} from '../renderer.mjs';
import {compareElixirs,screenPower} from '../elixirs.mjs';
import {Dosing,selectRecipient} from '../dosing.mjs';
import {confirmedRateBatch} from '../rate-batch.mjs';

test('read the first eight samples and all forty in order from one hypothetical trial',async t=>{
  globalThis.window={battleStageReady:true,addEventListener(){},gameApi:{onWindowState(fn){fn({focused:false});}}};
  globalThis.document={hasFocus:()=>false,querySelector:()=>null,querySelectorAll:()=>[]};
  t.after(()=>{delete globalThis.window;delete globalThis.document;});
  const units={x:{id:'x',position:0,constellation:1,permanentItemUses:{attack_up:9}}};
  const s={starterSelectionDone:true,endingState:{},battleMode:'normal',fever:{},itemInventory:{attack_up:48},units};
  const before=structuredClone(s);
  let count=0,scale=1;
  const factory=(world,seconds,helpers)=>(positions,n,dealt)=>{
    assert.equal(helpers.getBaseStats(world.units.x).attack_up,57);
    assert.equal(n,40);
    return {*steps(i) {
      assert.equal(i,count++);
      dealt.set('x',(dealt.get('x')||0)+seconds*(100+i)*scale);
      yield;
    }};
  };
  const api=observe(s,()=>[],()=>8,()=>false,()=>null,()=>1,
    ()=>assert.fail(),u=>u.permanentItemUses,()=>new Map(),...Array(22).fill(null),factory);
  window[Symbol.for('kawaiipedia.background.guard.v1')].idleAt=0;
  const price=amount=>api.simulation([],40,{id:'x',item:'attack_up',amount},null,30,null,null,true);
  assert.equal(await price(49),null);
  const panels=await price(48);
  assert.equal(count,40);
  assert.equal(panels.screen,3105);
  assert.equal(panels.damage,3585);
  count=0;
  const detailed=await api.simulation([],40,{id:'x',item:'attack_up',amount:48},null,30,null,null,true,null,null,null,true);
  assert.deepEqual(detailed.counters,{8:[['x',3105*8]],40:[['x',3585*40]]});
  count=0;
  scale=2**50;
  assert.deepEqual(await price(48),{epoch:panels.epoch,screen:3105*scale,damage:3585*scale});
  assert.deepEqual(s,before);
  document.hasFocus=()=>true;
  assert.equal(await price(48),null);
});

test('paired panels match independent checks and refuse interrupted comparisons',async()=>{
  const s={epoch:1,items:{attack_up:100},mode:'normal',phase:'result',resultLeft:9,view:'home',fever:{}};
  const units=['a','b','c'].map((id,i)=>({id,dps:[990,9,1][i],rawAttack:100,base:{},uses:{attack_up:200}}));
  const api={read:async()=>s,simulate:async(_,n,p)=>({units,epoch:1,
    damage:30000+(p?.amount||0)*(p?.id==='a'?n===8?95:100:2)})};
  const rounds=Array(3).fill({damage:100,byUnit:{a:99,b:1}});
  const run=()=>compareElixirs(api,'attack_up',3,rounds,true,undefined,true);
  const expected=await run();
  let paired=0;
  api.elixirPanels=async p=>{
    paired++;
    return {epoch:1,screen:(await api.simulate([],8,p)).damage,damage:(await api.simulate([],40,p)).damage};
  };
  assert.deepEqual(await run(),expected);
  assert.equal(paired,6);
  for(const bad of [null,{epoch:2,screen:1,damage:1},{epoch:1,screen:NaN,damage:1},
    {epoch:1,screen:1,damage:1.5},{epoch:1,screen:1,damage:Number.MAX_VALUE}]){
    api.elixirPanels=async()=>bad;
    await assert.rejects(run(),/interrupted/);
  }
});

test('do not credit a one-step floating-point change in a large team total',async()=>{
  const s={epoch:1,items:{attack_up:3},mode:'normal',phase:'result',resultLeft:9,view:'home',fever:{}};
  const base=2**60;
  const units=[{id:'a',dps:base/30,rawAttack:100,base:{},uses:{attack_up:200}}];
  const api={read:async()=>s,simulate:async()=>({units,epoch:1,damage:base}),
    elixirPanels:async()=>({epoch:1,screen:base+256,damage:base+256})};
  const {finalists:[p]}=await compareElixirs(api,'attack_up',3);
  assert.equal(p.screen,0);
  assert.equal(p.gain,0);
});

test('a second price budgets just the last three panels and never spends time on a small fallback',async()=>{
  const s={epoch:1,endTick:600,items:{crit_mult_up:156},mode:'normal',phase:'result',view:'home',fever:{}};
  const units=['a','b','c','d'].map((id,i)=>({id,dps:[990,6,3,1][i],rawAttack:100,
    base:{critRate:40,critMult:20},uses:{crit_mult_up:1505}}));
  const rounds=Array(3).fill({damage:100,byUnit:{a:99,b:1}});
  const price=p=>30000+(p?.amount||0)*(p?.id==='a'?100:2);
  async function run(left,second=true,finish=2) {
    let reads=0;
    const panels=[];
    const api={read:async()=>({...s,resultLeft:[6.35,left,finish][reads++]}),
      simulate:async(_,n,p)=>({units,epoch:1,damage:price(p)}),
      elixirPanels:async p=>{panels.push(p.amount);return {epoch:1,screen:price(p),damage:price(p)};}};
    const result=await compareElixirs(api,'crit_mult_up',3,rounds,true,[],true,24,undefined,second);
    return {panels,plan:result.finalists[0]};
  }
  const fixed=await run(3.9,false);
  assert.equal(fixed.plan.batchReview.started,false);
  const fast=await run(3.9);
  assert.ok(fast.plan.batchReview.required<3.9);
  assert.deepEqual(fast.panels,[39,78,156]);
  assert.equal(fast.plan.largePower.amount,156);
  const slow=await run(3.55);
  assert.ok(slow.plan.batchReview.required>3.55);
  assert.deepEqual(slow.panels,[]);
  assert.equal(slow.plan.expansion,undefined);
  await assert.rejects(run(3.9,true,1.1),/settlement expired/);
});

test('the renderer copies control DPS at eight before extending the same simulation to forty',async t=>{
  globalThis.window={battleStageReady:true,addEventListener(){},gameApi:{onWindowState(fn){fn({focused:false});}}};
  globalThis.document={hasFocus:()=>false,querySelector:()=>null,querySelectorAll:()=>[]};
  t.after(()=>{delete globalThis.window;delete globalThis.document;});
  const units={x:{id:'x',position:0,constellation:1,permanentItemUses:{attack_up:120}}};
  const s={starterSelectionDone:true,endingState:{},battleMode:'normal',battlePhase:'result',
    resultTimer:7,damageClockSeconds:10,battleTimer:0,fever:{},itemInventory:{attack_up:48},units};
  let count=0;
  const factory=(world,seconds,helpers)=>(positions,n,dealt)=>({
    *steps(i){
      assert.equal(i,count++);
      dealt.set('x',(dealt.get('x')||0)+seconds*(i<8?80:130));
      yield;
    }
  });
  const api=observe(s,()=>[],()=>8,()=>false,()=>null,()=>1,
    ()=>assert.fail(),u=>u.permanentItemUses,()=>new Map(),...Array(22).fill(null),factory);
  window[Symbol.for('kawaiipedia.background.guard.v1')].idleAt=0;
  const run=p=>api.simulation([],40,p,null,30,null,null,'control',null,100);
  assert.equal(await run({id:'x',item:'attack_up',amount:1}),null);
  const r=await run(null);
  assert.equal(count,40);
  assert.deepEqual(r.prefixDps,[80]);
  assert.equal(r.units[0].dps,120);
  assert.deepEqual([r.screen,r.damage],[2400,3600]);
  s.resultTimer=1;
  assert.equal(await run(null),null);
});

test('paired controls preserve shortlist and full prices, never substitute for a critical-rate window',async()=>{
  const s={epoch:1,endTick:100,items:{attack_up:3,crit_rate_up:3},mode:'normal',phase:'result',
    resultLeft:9,view:'home',fever:{}};
  const units=Array.from({length:6},(_,i)=>({id:String(i),dps:10+i,rawAttack:100,
    base:{critRate:15,critMult:5},uses:{attack_up:120,crit_rate_up:100}}));
  const prefixDps=[80,70,60,50,40,1];
  const api={read:async()=>s,simulate:async(_,n,p)=>({units:n===8?units.map((u,i)=>({...u,dps:prefixDps[i]})):units,
    epoch:1,damage:(n===8?9030:2250)+(p?100-Number(p.id):0)})};
  const run=(item='attack_up')=>compareElixirs(api,item,3,[],true);
  const expected=await run();
  const control={epoch:1,screen:9030,damage:2250,units,prefixDps};
  let calls=0;
  api.elixirControl=async(_,tick)=>{assert.equal(tick,100);calls++;return control;};
  assert.deepEqual(await run(),expected);
  await run('crit_rate_up');
  assert.equal(calls,1);
  for (const bad of [null,{...control,epoch:2},{...control,screen:0},{...control,prefixDps:[1]},
      {...control,prefixDps:prefixDps.map(()=>NaN)}]){
    api.elixirControl=async()=>bad;
    await assert.rejects(run(),/interrupted/);
  }
});

test('price small critical gains against matched counters, including all teammates and both horizons',async()=>{
  const s={epoch:8,endTick:100,items:{crit_rate_up:500},mode:'normal',phase:'result',
    resultLeft:8,view:'home',fever:{},rateCapped:'a'};
  const byUnit={a:2**75,b:3e10,c:3e10,d:3e10};
  const units=Object.entries(byUnit).map(([id,v])=>({id,dps:Math.round(v/30),rateRoom:id==='a'?0:400,
    base:{critRate:40,critMult:5},uses:{crit_rate_up:0}}));
  const curve=[.00005,.0001,.0002,.0004,.0008,.0016,.0032];
  const rounds=Array(3).fill({byUnit,damage:byUnit.a+9e10,rateCapped:'a',settledRates:{b:curve,c:curve,d:curve}});
  const panel=(change={})=>{
    const counters={};
    const total=n=>{
      counters[n]=Object.entries(byUnit).map(([id,v])=>[id,(v+(change[id]||0))*n]);
      return Math.round(counters[n].reduce((dps,[,v])=>dps+v/n/30,0)*30);
    };
    return {epoch:8,screen:total(8),damage:total(40),counters};
  };
  const control={...panel(),units,prefixDps:units.map(u=>u.dps)};
  const api={read:async()=>s,simulate:async()=>control,
    elixirPanels:async p=>panel({[p.id]:96e6})};
  const run=()=>compareElixirs(api,'crit_rate_up',3,rounds,true,[],true);
  const legacy=await run();
  assert.ok(legacy.finalists.every(p=>p.gain===0 && p.screen===0));
  api.elixirControl=async(_,tick,detailed)=>{
    assert.equal(tick,s.endTick);
    assert.equal(detailed,true);
    return control;
  };
  const changes={b:{b:96e6},c:{c:120e6,d:-130e6},d:{a:2**23,d:96e6}};
  api.elixirPanels=async (p,_,tick,detailed)=>{
    assert.equal(tick,s.endTick);
    assert.equal(detailed,true);
    return panel(changes[p.id]);
  };
  const {finalists}=await run();
  assert.deepEqual(finalists.map(p=>[p.id,p.screen,p.gain]),[['b',96e6,96e6],['c',-1e7,-1e7],['d',0,0]]);
  assert.ok(finalists[0].curve.perUnit);
  assert.ok(!JSON.stringify(finalists).includes('counters'));
  s.roster=4;
  const calls=[];
  const native=api.elixirPanels;
  api.elixirPanels=async(...args)=>{
    calls.push(args[0].id);
    return native(...args);
  };
  const replay=()=>[panel(),...['b','c','d'].map(id=>panel(changes[id]))];
  api.previewRate=async(_,plans,stock)=>{
    assert.equal(stock,500);
    assert.deepEqual(plans.map(p=>[p.id,p.amount]),[['b',192],['c',192],['d',192]]);
    return replay();
  };
  assert.deepEqual((await run()).finalists,finalists);
  assert.deepEqual(calls.splice(0),['b']);
  for (const n of [8,40]) for (const i of [0,1]) {
    const copy=replay();
    copy[i].counters[n][1][1]++;
    api.previewRate=async()=>copy;
    await assert.rejects(run(),/Rate replay mismatch/);
  }
  changes.b={b:50e6};
  changes.c={c:96e6};
  api.previewRate=async()=>replay();
  calls.length=0;
  const changed=await run();
  assert.equal(changed.finalists.find(confirmedRateBatch)?.id,'c');
  assert.deepEqual(calls.splice(0),['b','c']);
  api.previewRate=async()=>{
    const copy=replay();
    copy[2].counters[40][2][1]+=40;
    return copy;
  };
  await assert.rejects(run(),/Rate winner mismatch/);
  api.previewRate=async()=>undefined;
  assert.deepEqual((await run()).finalists,changed.finalists);
  delete api.previewRate;
  delete s.roster;
  for (const corrupt of [p=>p.counters[8].pop(),p=>p.counters[40][1][0]='a',
    p=>p.counters[8][1][1]=NaN,p=>p.counters[40][1][1]=-1,p=>p.counters[8][1][0]='unknown',
    p=>p.damage*=2,p=>delete p.counters]) {
    api.elixirPanels=async()=>{const p=panel(changes.b);corrupt(p);return p;};
    await assert.rejects(run(),/Incomplete per-unit/);
  }
});

test('overlap equal rate trials, rebuild the ranking and recheck large doses even with a thin third ally',async t=>{
  t.mock.method(os,'availableParallelism',()=>24);
  const item='crit_rate_up',guard=Function('return ('+confirmedRateBatch.toString()+')')();
  const byUnit={a:999000000,b:600000,c:399990,d:10};
  const units=Object.entries(byUnit).map(([id,dps])=>({id,dps,rateRoom:id==='a'?0:1800,
    base:{critRate:40,critMult:5},uses:{[item]:0}}));
  const curve=[3,6,12,24,48,96,192,384,768,1536].map(n=>n/10000);
  const rateRooms=Object.fromEntries(['b','c','d'].map(id=>[id,{room:1800,rate:40}]));
  const state={epoch:8,endTick:100,roster:4,items:{[item]:5727},mode:'normal',phase:'result',
    resultLeft:9.75,view:'home',fever:{},rateCapped:'a',lastDamage:1e9,rateRooms,
    contributions:{...byUnit,b:399990,c:600000}};
  const rounds=Array.from({length:3},()=>({byUnit,damage:1e9,rateCapped:'a',
    settledRates:{b:curve,c:curve,d:curve}}));
  const panel=(p={})=>{
    const counters={},delta=Math.round((byUnit[p.id]||0)*30*(p.amount||0)/10000);
    for(const n of [8,40]) counters[n]=units.map(({id,dps})=>[id,(30*dps+(id===p.id?delta:0))*n]);
    return {epoch:8,units,prefixDps:units.map(u=>u.dps),damage:3e10+delta,screen:3e10+delta,counters};
  };
  const events=[];
  const api={read:async()=>state,elixirControl:async()=>{events.push('control');return panel();},
    elixirPanels:async p=>{events.push('live '+p.id);return panel(p);},
    previewRate:async(s,plans)=>{events.push(plans.map(p=>p.id).join('')+plans[0].amount);
      return [panel(),...plans.map(panel)];}};
  const run=async(amount,route='overlap')=>{
    const timing={};
    const result=await compareElixirs(api,item,3,rounds,true,[],true,0,null,false,timing);
    const plan=selectRecipient(result.finalists,rounds);
    assert.equal(plan.id,'b');
    assert.equal(plan.amount,amount);
    assert.equal(guard(plan),true);
    assert.equal(guard({...plan,stock:amount-1}),false);
    assert.equal(guard({...plan,curve:{...plan.curve,perUnit:false}}),false);
    if (amount===552) {
      assert.equal(plan.curve.toRoom,552);
      for (const toRoom of [undefined,551,553])
        assert.equal(guard({...plan,curve:{...plan.curve,toRoom}}),false);
      assert.equal(guard({...plan,curve:{...plan.curve,trials:plan.curve.trials.toReversed()}}),false);
    }
    assert.equal(timing.rateStart,route);
    assert.equal(timing.rate,'matched');
    return events.splice(0);
  };
  assert.deepEqual(await run(1536),['cbd1536','control','live b']);
  units[1].rateRoom=1016;
  assert.deepEqual(await run(768,'reranked'),['cbd1536','control','bcd768','live b']);
  rateRooms.b.room=1016;
  rounds[0].settledRates.d=curve.slice(0,8);
  assert.deepEqual(await run(384),['cbd384','control','live b']);
  state.items[item]=521;
  for (const r of rounds) for(const id of ['b','c','d'])
    r.settledRates[id]={primary:curve,stack:{amount:521,gain:.0521}};
  assert.deepEqual(await run(521),['cbd521','control','live b']);
  rounds[0].settledRates.d.stack.amount=520;
  assert.deepEqual(await run(384),['cbd384','control','live b']);
  state.items[item]=4959;
  state.contributions=byUnit;
  rateRooms.b.room=units[1].rateRoom=552;
  for (const r of rounds) r.rateEdges={552:{b:.0552,c:.0552,d:.0552}};
  assert.deepEqual(await run(552),['bcd552','control','live b']);
  delete rounds[0].rateEdges[552].d;
  assert.deepEqual(await run(384),['bcd384','control','live b']);
  rounds[0].rateEdges[552].d=.0552;
  rateRooms.b.room=units[1].rateRoom=551;
  assert.deepEqual(await run(384),['bcd384','control','live b']);
});

test('retry a noisy large rate comparison exactly once with fresh smaller trials on the same build',async()=>{
  const item='crit_rate_up',byUnit={a:999000,b:600,c:300,d:100};
  const units=Object.entries(byUnit).map(([id,dps])=>({id,dps,rateRoom:id==='a'?0:1800,
    base:{critRate:40,critMult:5},uses:{[item]:0}}));
  const curve=[3,6,12,24,48,96,192,384,768,1536].map(n=>n/10000);
  const s={epoch:8,endTick:100,roster:4,items:{[item]:3431},mode:'normal',phase:'result',invites:[],
    resultLeft:9.75,view:'home',fever:{},rateCapped:'a',formation:'f',progress:'p',equipped:'e'};
  for (const mode of ['valid','changed','still noisy']) {
    const d=new Dosing(),calls=[];
    d.rounds=Array.from({length:3},()=>({byUnit,damage:1e6,rateCapped:'a',settledRates:{b:curve,c:curve,d:curve}}));
    let live=s;
    const panel=(p={})=>{
      const counters={},amount=p.amount||0,delta=Math.round((byUnit[p.id]||0)*30*amount/10000);
      const noisy=p.id==='b' && (amount===1536 || mode==='still noisy');
      for(const n of [8,40]) counters[n]=units.map(({id,dps})=>
        [id,(30*dps+(id===p.id?delta*(noisy && n===40?100:1):0))*n]);
      return {epoch:8,units,prefixDps:units.map(u=>u.dps),damage:3e7+delta*(noisy?100:1),screen:3e7+delta,counters};
    };
    const api={canDose:true,read:async()=>live,elixirControl:async()=>{calls.push(0);return panel();},
      elixirPanels:async p=>{calls.push(p.amount);return panel(p);},
      dose:async p=>{
        assert.equal(mode,'valid');
        assert.equal(p.amount,768);
        return {verified:confirmedRateBatch(p)};
      }};
    const first=await d.attempt(api,s,5000);
    assert.equal(first.reason,'unstable rate comparison');
    assert.equal(first.ceiling,768);
    assert.equal(d.saved.pending,undefined);
    live={...s,endTick:200,progress:mode==='changed'?'updated':'p'};
    const second=await d.attempt(api,live,25000);
    const n=mode==='changed'?1536:768;
    assert.deepEqual(calls,[0,1536,1536,1536,0,n,n,n]);
    if (mode==='valid') assert.equal(second.verified,true);
    if (mode==='still noisy') {
      assert.equal(second.reason,'insufficient evidence');
      assert.equal(d.pick({...live,endTick:300},45000),undefined);
    }
  }
});

test('use three matching stack quotes below 48, otherwise fall back to a measured tier',async()=>{
  const guard=Function('return ('+confirmedRateBatch.toString()+')')();
  const s={epoch:8,endTick:100,items:{},mode:'normal',phase:'result',
    resultLeft:8,view:'home',fever:{},rateCapped:'a'};
  const byUnit={a:999000,b:450,c:300,d:250};
  const units=Object.entries(byUnit).map(([id,dps])=>({id,dps,rateRoom:id==='a'?0:400,
    base:{critRate:40,critMult:5},uses:{crit_rate_up:0}}));
  const panel=(p={})=>{
    const counters={},delta=p.amount ? Math.round(byUnit[p.id]*30*.001*p.amount) : 0;
    for (const n of [8,40]) counters[n]=units.map(({id,dps})=>[id,(30*dps+(id===p.id?delta:0))*n]);
    return {epoch:8,units,prefixDps:units.map(u=>u.dps),damage:3e7+delta,screen:3e7+delta,counters};
  };
  for (const [stock,previous,amount] of [[12,12,12],[17,17,17],[24,24,24],[44,44,44],
      [47,47,47],[47,44,24],[18,17,12]]) {
    s.items.crit_rate_up=stock;
    const rounds=[previous,stock,stock].map(n=>{
      const quote={primary:[.003,.006,.012,...(n>=24?[.024]:[])],stack:{amount:n,gain:n*.001}};
      return {byUnit,damage:1e6,rateCapped:'a',settledRates:{b:quote,c:quote,d:quote}};
    });
    const calls=[];
    const api={read:async()=>s,elixirControl:async()=>panel(),
      elixirPanels:async (p,_,tick,detailed)=>{
        assert.equal(detailed,true);
        calls.push(p.amount);
        return panel(p);
      }};
    const {finalists}=await compareElixirs(api,'crit_rate_up',3,rounds,true,[],true);
    const best=selectRecipient(finalists,rounds);
    assert.deepEqual(calls,[amount,amount,amount]);
    assert.equal(best.id,'b');
    assert.ok(guard(best));
    assert.equal(guard({...best,curve:{...best.curve,perUnit:false}}),false);
    assert.equal(guard({...best,stock:48}),false);
    if (![12,24].includes(amount)) assert.equal(guard({...best,stock:stock+1}),false);
  }
});

test('a dominant power batch still needs a live positive rival when the team total hides every rival',async t=>{
  let cores=16;
  t.mock.method(os,'availableParallelism',()=>cores);
  for (const item of ['attack_up','crit_mult_up']) {
    const s={epoch:9,endTick:100,roster:5,items:{[item]:50},mode:'normal',phase:'battle',
      resultLeft:9,view:'home',fever:{}};
    const byUnit={a:2**84,b:3e10,c:2e10,d:1e10,e:9e9};
    const rounds=Array(3).fill({byUnit,damage:byUnit.a+6.9e10});
    let uses=1000;
    let bonuses={a:2**71,b:1100,c:1300,d:1700,e:9500};
    function price(p,detailed) {
      const units=Object.entries(byUnit).map(([id,v])=>({id,dps:Math.round(v/30),
        rawAttack:100,base:{critRate:80,critMult:3},uses:{[item]:uses}}));
      const values=Object.entries(byUnit).map(([id,v])=>[id,v+(p?.id===id?bonuses[id]*p.amount:0)]);
      const counters={},total=n=>{
        counters[n]=values.map(([id,v])=>[id,v*n]);
        return Math.round(counters[n].reduce((dps,[,val])=>dps+val/n/30,0)*30);
      };
      const prefixDps=values.map(([,v])=>Math.round(v/30));
      return {epoch:s.epoch,units,screen:total(8),damage:total(40),prefixDps,...(detailed?{counters}:{})};
    }
    let priced=[],carry=[];
    const api={read:async()=>s,simulate:async(_,n,p)=>{
      assert.equal(n,8);
      const result=price(p,false);
      return {...result,damage:result.screen,units:result.units.map((u,i)=>({...u,dps:result.prefixDps[i]}))};
    },elixirControl:async(_,tick,detailed)=>price(null,detailed),
    elixirPanels:async(p,_,tick,detailed)=>{
      if (detailed) priced.push(p.id);
      if (p.id==='a') carry.push(p.amount);
      return price(p,detailed);
    }};
    const reason={};
    assert.equal(await screenPower(api,s,item,()=>true,reason),undefined);
    assert.equal(reason.reason,'stopped');
    const prepared=await screenPower(api,s,item,()=>false);
    assert.deepEqual(prepared.ids,['a','e','d']);
    s.phase='result';
    const run=async shortlist=>{
      priced=[];carry=[];
      const {finalists}=await compareElixirs(api,item,3,rounds,true,[],true,0,shortlist);
      assert.deepEqual(priced.sort(),['d','e']);
      return selectRecipient(finalists,rounds);
    };
    // A preview is never a price. The strongest rival changes at settlement.
    bonuses.d=11000;
    for (const shortlist of [prepared,undefined]) {
      const plan=await run(shortlist);
      assert.equal(plan.id,'a');
      assert.equal(plan.rivalGain,33000);
      assert.equal(plan.amount,50);
      assert.equal(plan.batchReview.perUnitRivals,true);
      assert.deepEqual(carry,[3,25,50]);
      assert.equal(plan.curve.middle,25);
    }
    const other=item==='attack_up'?'crit_mult_up':'attack_up';
    s.items[other]=50;
    let drift=false,full=false;
    let order=[];
    const control=api.elixirControl;
    api.elixirControl=(...args)=>{order.push('control');return control(...args);};
    api.previewPower=async(first,plans,stock)=>{
      order.push('preview');
      assert.equal(first.epoch,s.epoch);
      assert.equal(stock,s.items[item]);
      assert.deepEqual(plans.map(p=>p.amount),[3,3,3,Math.floor(stock/2),...(full?[stock]:[])]);
      const panels=plans.map(p=>price(p,true));
      if (drift==='small') panels[0].screen*=2;
      else if (drift) panels.at(full?4:0).counters[40][2][1]++;
      return {panels,elapsed:1500};
    };
    for (const changed of [false,true]) {
      priced=[];carry=[];drift=changed;order=[];
      const {finalists}=await compareElixirs(api,item,3,rounds,true,[],true,0,prepared);
      const best=selectRecipient(finalists,rounds);
      assert.equal(best.rivalGain,33000);
      assert.equal(best.batchReview.parallel.status,drift?'mismatch':'matched');
      assert.equal(best.batchReview.parallel.midpoint,!drift);
      assert.equal(best.batchReview.parallel.early,true);
      assert.deepEqual(order,['preview','control']);
      assert.deepEqual(priced.sort(),drift?['a','d','e']:['a']);
      assert.deepEqual(carry,drift?[3,25,50]:[3,50]);
      assert.equal(best.amount,50);
    }
    cores=32;
    for (const [left,second,fault] of [[9,false,false],[9,false,'full'],[9,false,'small'],[7,false,false],[9,true,false]]) {
      s.resultLeft=left;full=left>=8 && !second;drift=fault;
      priced=[];carry=[];order=[];
      const {finalists}=await compareElixirs(api,item,3,rounds,true,[],true,0,prepared,second);
      const best=selectRecipient(finalists,rounds);
      assert.equal(best.amount,50);
      assert.equal(best.rivalGain,33000);
      assert.equal(best.batchReview.parallel.checked,full?50:3);
      assert.equal(best.batchReview.parallel.status,fault?'mismatch':'matched');
      assert.deepEqual(carry,fault?[50,3,25,50]:full?[50]:[3,50]);
      assert.deepEqual(priced.sort(),fault?['a','d','e']:['a']);
      assert.deepEqual(order,['preview','control']);
    }
    // Slow 1.3.1 result. The full amount and small live check both
    // have to match before the two-second final budget can apply.
    const beforeSlow=api.read;
    for (const [left,fault,started] of [[2.2,false,true],[2,false,true],[1.95,false,false],
        [2.2,'small',false],[2.2,'full',false]]) {
      let reads=0;
      full=true;drift=fault;priced=[];carry=[];
      api.read=async()=>({...s,resultLeft:reads++?left:9.75});
      const trace={};
      const q=await compareElixirs(api,item,3,rounds,true,[],true,0,prepared,false,trace);
      assert.equal(trace.preview.overlapFull,true);
      const leader=q.finalists.find(p=>p.id==='a');
      assert.equal(leader.batchReview.started,started);
      assert.equal(!!leader.largePower,started);
      if (started) assert.equal(selectRecipient(q.finalists,rounds).amount,50);
    }
    api.read=beforeSlow;
    // Opening freshness, clock reversal, and fallback after a failed
    // detached comparison must not skip a live safety check.
    const priorPoll=api.read;
    for (const [age,fault,expected] of [[0,false,1],[51,false,2],[-10000,false,2],[0,'full',2]]) {
      s.resultLeft=9;full=true;drift=fault;
      let reads=0;
      api.read=async()=>{reads++;return {...s};};
      const {finalists}=await compareElixirs(api,item,3,rounds,true,[],true,0,prepared,false,{},
        {state:{...s},at:Date.now()-age});
      const plan=selectRecipient(finalists,rounds);
      assert.equal(plan.amount,50);
      assert.equal(reads,expected);
      assert.equal(plan.batchReview.parallel.pollAge!=null,age===0);
      assert.equal(!!plan.batchReview.parallel.reusedFinal,!fault);
    }
    full=true;drift=false;
    for (const patch of [{focused:true},{epoch:s.epoch+1},{levels:123456},{resultLeft:1.1},
        {items:{...s.items,[item]:49}}]) {
      api.read=async()=>({...s,...patch});
      await assert.rejects(compareElixirs(api,item,3,rounds,true,[],true,0,prepared,false,{},
        {state:{...s},at:Date.now()}),/Discard comparison|settlement expired/);
    }
    api.read=priorPoll;
    // A slow offline panel must not delay the eight-seed renderer check.
    // Releasing the worker from that check also detects serial deadlocks.
    const oldPreview=api.previewPower,oldSim=api.simulate;
    for(const fault of [false,'full','small']) {
      const barrier=Promise.withResolvers();
      let settled=false,extra=0;
      const timeout=setTimeout(()=>{settled=true;barrier.resolve();},2000);
      api.previewPower=async(...args)=>{
        const result=await oldPreview(...args);
        await barrier.promise;
        settled=true;
        return result;
      };
      api.simulate=async(...args)=>{
        if (!extra++) {
          assert.equal(settled,false);
          assert.deepEqual(carry,[50]);
          barrier.resolve();
        }
        return oldSim(...args);
      };
      full=true;drift=fault;priced=[];carry=[];s.resultLeft=9;
      try {
        const {finalists}=await compareElixirs(api,item,3,rounds,true,[],true,0,prepared);
        const best=selectRecipient(finalists,rounds);
        assert.equal(best.amount,50);
        assert.equal(best.batchReview.parallel.status,fault?'mismatch':'matched');
        assert.ok(Number.isFinite(best.batchReview.parallel.overlap));
        assert.equal(extra,1);
        assert.deepEqual(carry,fault?[50,3,25,50]:[50]);
      } finally {
        clearTimeout(timeout);
        barrier.resolve();
        api.previewPower=oldPreview;
        api.simulate=oldSim;
      }
    }
    // Reproduce the short window after the first item has been spent.
    // No cached price can rescue a mismatched live panel or an expired tick.
    s.items[other]=0;
    const readPair=api.read;
    for(const [left,fault] of [[2.25,false],[1.9,false],[2.25,'small'],[2.25,'full']]) {
      let reads=0;
      full=true;drift=fault;priced=[];carry=[];order=[];
      const opening=5.79999999999998;
      api.read=async()=>({...s,resultLeft:reads++?left:opening});
      const {finalists}=await compareElixirs(api,item,3,rounds,true,[],true,0,prepared,true);
      const leader=finalists.find(x=>x.id==='a');
      const accepted=!fault && left>=2;
      assert.equal(leader.batchReview.started,accepted);
      assert.equal(leader.batchReview.parallel.checked,50);
      assert.equal(leader.batchReview.parallel.status,fault?'mismatch':'matched');
      assert.equal(leader.batchReview.required,fault?1.5+.55*(opening-left):2);
      if (accepted) {
        assert.equal(selectRecipient(finalists,rounds).amount,50);
        assert.deepEqual(carry,[50]);
        assert.equal(leader.batchReview.rivalGain,33000);
      }
    }
    for(const [opening,left,fault] of [[5.4,2,false],[5.399,2.1,false],[5.6,1.95,false],
        [5.7,2.5,'small'],[5.7,2.5,'full']]) {
      let reads=0;
      full=true;drift=fault;priced=[];carry=[];order=[];
      api.read=async()=>({...s,resultLeft:reads++?left:opening});
      const run=()=>compareElixirs(api,item,3,rounds,true,[],true,0,{...prepared,compact:true},true);
      if (fault || opening<5.4) {
        await assert.rejects(run(),/Short pair/);
        assert.deepEqual(carry,fault?[50]:[]);
      } else {
        const {finalists}=await run();
        const review=finalists.find(x=>x.id==='a').batchReview;
        assert.equal(review.parallel.shortPair,true);
        assert.equal(review.required,2);
        assert.equal(review.started,left>=2);
        assert.deepEqual(carry,[50]);
        assert.deepEqual(order,['preview','control']);
      }
    }
    // The separately observed post-dose state opens the second review.
    // One new poll still verifies the exact same result after both trials.
    {
      let reads=0;
      full=true;drift=false;priced=[];carry=[];order=[];
      api.read=async()=>{reads++;return {...s,resultLeft:2.1};};
      const {finalists}=await compareElixirs(api,item,3,rounds,true,[],true,0,
        {...prepared,compact:true},true,{},{state:{...s,resultLeft:5.5},at:Date.now()});
      const best=selectRecipient(finalists,rounds);
      assert.equal(best.amount,50);
      assert.equal(best.batchReview.parallel.shortPair,true);
      assert.equal(best.batchReview.parallel.reusedFinal,true);
      assert.equal(reads,1);
      assert.deepEqual(order,['preview','control']);
    }
    // The outer guard saw 5.95, the second read has crossed the cutoff.
    // A slow first panel must not fall back to serial simulations here.
    for (const [opening,compact] of [[5.75,false],[5.75,true],[5.8,true]]) {
      let reads=0;
      full=true;drift=false;priced=[];carry=[];order=[];
      api.read=async()=>({...s,resultLeft:reads++?2.25:opening});
      const timing={};
      const run=()=>compareElixirs(api,item,3,rounds,true,[],true,0,{...prepared,compact},true,timing);
      if (!compact) {
        await assert.rejects(run(),/short settlement/);
        assert.deepEqual(order,[]);
      } else {
        const {finalists}=await run();
        assert.equal(selectRecipient(finalists,rounds).amount,50);
        assert.equal(!!timing.shortPair,opening<5.8);
        assert.deepEqual(order,['preview','control']);
      }
      assert.equal(timing.opening,opening);
    }
    // A verified speed receipt can leave both stacks untouched. Even at
    // the observed 2.7 s remaining, require both live checks to match.
    s.items[other]=50;
    s.items.speed_up=0;
    for (const fault of [false,'small','full']) {
      let reads=0;
      full=true;drift=fault;priced=[];carry=[];order=[];
      api.read=async()=>({...s,resultLeft:reads++?2.7:6.75});
      const q=await compareElixirs(api,item,3,rounds,true,[],true,0,{...prepared,afterSpeed:true},true);
      const review=q.finalists.find(x=>x.id==='a').batchReview;
      assert.equal(review.parallel.afterSpeed,true);
      assert.equal(review.parallel.checked,50);
      assert.equal(review.started,!fault);
      assert.deepEqual(order,['preview','control']);
      if (!fault) assert.equal(selectRecipient(q.finalists,rounds).amount,50);
    }
    delete s.items.speed_up;
    api.read=readPair;
    s.resultLeft=9;
    s.items[other]=0;
    drift=false;full=true;
    priced=[];carry=[];order=[];
    const solo=await compareElixirs(api,item,3,rounds,true,[],true,0,prepared,false);
    const single=selectRecipient(solo.finalists,rounds);
    assert.equal(single.batchReview.parallel.status,'matched');
    assert.deepEqual(order,['preview','control']);
    assert.deepEqual(carry,[50]);
    assert.equal(single.amount,50);
    assert.equal(single.rivalGain,33000);
    s.items[other]=50;full=false;
    cores=16;
    drift=false;
    const stale={...prepared,pool:prepared.pool.slice(0,-1)};
    priced=[];carry=[];
    const changed=await compareElixirs(api,item,3,rounds,true,[],true,0,stale);
    const retried=selectRecipient(changed.finalists,rounds);
    assert.equal(retried.batchReview.parallel.status,'shortlist changed');
    assert.deepEqual(carry,[3,25,50]);
    assert.equal(retried.rivalGain,33000);
    cores=32;
    s.items[item]=154;
    for (const [second,fault,prior] of [[false,false,15584],[true,false,14814],[false,true,15584],[false,false,7699]]) {
      uses=prior;full=!second;drift=fault;
      priced=[];carry=[];
      const {finalists}=await compareElixirs(api,item,3,rounds,true,[],true,30,{...prepared,stock:154},second);
      const large=selectRecipient(finalists,rounds);
      assert.equal(large.amount,154);
      if (!fault && prior>=7700) {
        assert.equal(large.curve.middle,77);
        assert.deepEqual(carry,second?[3,154]:[154]);
      } else {
        assert.equal(large.curve.middle,undefined);
        assert.equal(large.curve.step,38);
      }
    }
    uses=1000;drift=false;full=false;
    delete s.items[other];
    for (const stock of [...Array.from({length:20},(_,i)=>i+4),193,210,211,384,2794,2796]) {
      s.items[item]=stock;
      if (stock>192) uses=stock>=2794?27503:stock*50;
      const step=Math.floor(stock/4);
      const quote=async (parallel,second=false)=>{
        carry=[];priced=[];
        if (parallel) api.previewPower=async(_,plans)=>{
          assert.deepEqual(plans.map(p=>p.amount),[3,3,3,...[step,2*step].filter(n=>n!==3)]);
          const panels=plans.map(p=>price(p,true));
          if (parallel==='mismatch') panels[0].counters[40][2][1]++;
          return {panels,elapsed:1000};
        };
        else delete api.previewPower;
        const {finalists}=await compareElixirs(api,item,3,rounds,true,[],true,stock>192?stock/6:0,{...prepared,stock},second);
        const plan=selectRecipient(finalists,rounds);
        assert.equal(plan.amount,stock);
        assert.equal(plan.curve.step,step);
        if (parallel===true) {
          assert.deepEqual(carry,[3,stock]);
          assert.deepEqual(priced,['a']);
          assert.equal(plan.batchReview.parallel.midpoint,true);
        }
        return [plan.id,plan.amount,plan.curve,plan.gain,plan.rivalGain];
      };
      const original=await quote(false);
      assert.deepEqual(await quote(true),original);
      if (stock>192) {
        s.resultLeft=6.65;
        assert.deepEqual(await quote(true,true),original);
        s.resultLeft=9;
      }
      if (stock===10 || stock===210 || stock===2796) {
        assert.deepEqual(await quote('mismatch'),original);
        assert.deepEqual(carry,[3,step,2*step,stock]);
      }
    }
    // A slow detached quote may overlap the live full-dose check.
    // Only exact matches may reuse that result at the two-second fence.
    for (const [left,drift,stock] of [[2.1,false,22],[2.1,true,22],[1.95,false,14]]) {
      const original=api.read;
      s.items[item]=stock;
      s.resultLeft=9.65;
      let reads=0;
      api.read=async()=>({...s,resultLeft:reads++?left:9.65});
      carry=[];priced=[];
      api.previewPower=async(_,plans,n,trace)=>{
        assert.equal(trace.overlapFull,true);
        const panels=plans.map(p=>price(p,true));
        if (drift) panels[0].counters[40][2][1]++;
        await new Promise(resolve=>setTimeout(resolve,12));
        return {panels,elapsed:12};
      };
      const {finalists}=await compareElixirs(api,item,3,rounds,true,[],true,0,{...prepared,stock});
      const review=finalists.find(x=>x.id==='a').batchReview;
      assert.ok(Number.isFinite(review.parallel.fullOverlap));
      assert.equal(review.parallel.status,drift?'mismatch':'matched');
      assert.equal(review.started,!drift && left>=2);
      if (review.started) {
        assert.equal(selectRecipient(finalists,rounds).amount,stock);
        assert.deepEqual(carry,[3,stock]);
        assert.equal(review.parallel.reusedFinal,true);
      } else assert.equal(review.parallel.reusedFinal,undefined);
      api.read=original;
    }
    s.resultLeft=9;
    // A day of well production falls out of the fast supply window.
    // Inventory stays constant while the proposed dose contracts.
    for(const [stock,rate,target] of [[2796,186.4,2520],[2796,0,1404],
      [192,0,96],[155,1.2,96],[149,0,84],[96,0,48],[60,0,48]]) {
      s.items[item]=stock;
      const step=target/4;
      let original;
      for(const parallel of [false,true,'mismatch']) {
        priced=[];carry=[];
        if (parallel) api.previewPower=async(_,plans,inventory,trace,amount)=>{
          assert.equal(inventory,stock);
          assert.equal(amount,target);
          assert.deepEqual(plans.map(p=>p.amount),[3,3,3,step,step*2]);
          const panels=plans.map(p=>price(p,true));
          if (parallel==='mismatch') panels[0].counters[8][1][1]++;
          return {panels,elapsed:1200};
        };
        else delete api.previewPower;
        const {finalists}=await compareElixirs(api,item,3,rounds,true,[],true,rate,{...prepared,stock});
        const plan=selectRecipient(finalists,rounds);
        assert.equal(plan.amount,target);
        assert.equal(plan.curve.step,step);
        assert.deepEqual(carry,parallel===true?[3,target]:[3,step,2*step,target]);
        const result=[plan.id,plan.amount,plan.curve,plan.gain,plan.rivalGain];
        if (!parallel) original=result;
        else assert.deepEqual(result,original);
      }
    }
    cores=16;uses=1000;s.items[item]=50;
    api.elixirControl=control;
    delete s.items[other];
    delete api.previewPower;
    // The old first-dose cutoff used the very same two panels on 6/12.
    const read=api.read;
    const limited=async(left,finish=1.6)=>{
      let n=0;
      api.read=async()=>({...s,resultLeft:[9.95,left,finish][n++]});
      return run(prepared);
    };
    for (const left of [3.6,3.65,3.7,3.75]) {
      const plan=await limited(left);
      assert.equal(plan.batchReview.required,3.6);
      assert.equal(plan.amount,50);
      assert.deepEqual(carry,[3,25,50]);
    }
    const small=await limited(3.55);
    assert.equal(small.batchReview.started,false);
    assert.equal(small.amount,12);
    assert.deepEqual(carry,[3,6,12]);
    await assert.rejects(limited(3.7,1.1),/settlement expired/);
    api.read=read;
    bonuses={...bonuses,d:0,e:0};
    const plan=await run(prepared);
    assert.equal(plan.batchReview.rivalGain,0);
    assert.ok(plan.amount<=6);
  }
});
