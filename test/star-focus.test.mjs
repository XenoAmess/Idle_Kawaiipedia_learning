import {test} from 'node:test';
import assert from 'node:assert/strict';
import {StarFocus,starPlan,rankStars,observedStars,observedRanking} from '../star-focus.mjs';
import {changeStar,encounterProfile} from '../renderer.mjs';

const profile={active:'a',revision:8,hunted:['b'],search:{id:'b'},listed:[
  {id:'a',name:'A',count:1},{id:'b',name:'B',count:3}],
  cases:[{id:'a',odds:[.6,.4]},{id:'b',odds:[.3,.7]}]};
const sim={damage:3000,epoch:1,units:[{id:'a',dps:5},{id:'b',dps:95}]};
function trial() {
  const collection={starId:'a',starRevision:8,search:profile.search};
  const guard={epoch:1,endTick:100,levels:5,formation:'f',equipped:'old',progress:'same'};
  const s={...guard,phase:'result',view:'home',mode:'normal',fever:{charge:10},invites:[],
    collection,resultLeft:9};
  const state={units:{b:{rare:2,constellation:1}},unlockedRares:[1,2],
    stars:{selectedUnitId:'a',byUnit:{b:{count:3}},revision:8}};
  let writes=0,saves=0;
  const selected=(stars,id)=>{writes++;stars.selectedUnitId=id;stars.revision++;return true;};
  const selectStar=req=>changeStar.call({snapshot:()=>s},state,selected,async()=>{
    saves++;
    collection.starId='b';
  },()=>['b'],w=>w.stars.selectedUnitId,req);
  const api={encounters:async()=>profile,simulate:async()=>sim,read:async()=>s,selectStar};
  const disk=[];
  const worker=new StarFocus({expected:'a'},d=>disk.push(d));
  const req={from:'a',to:'b',guard,hunt:['b'],search:profile.search,revision:8};
  return {api,s,state,req,count:()=>[writes,saves],worker,disk};
}

test('require two clear winners, valid distributions and no loss to the active search',()=>{
  const alt={...sim,units:[{id:'a',dps:99},{id:'b',dps:1}]};
  assert.equal(starPlan(profile,[sim,sim]).to.id,'b');
  assert.equal(starPlan(profile,[sim,alt]),undefined);
  assert.equal(starPlan({...profile,search:{id:'a'}},[sim,sim]),undefined);
  assert.equal(starPlan({...profile,search:{id:'missing'}},[sim,sim]),undefined);
  assert.deepEqual(rankStars({...profile,cases:[{id:'a',odds:[1,1]}]},sim),[]);
  const close={...profile,cases:[profile.cases[0],{id:'b',odds:[.6,.4]}]};
  const equal={...sim,units:[{id:'a',dps:50},{id:'b',dps:50}]};
  assert.equal(starPlan(close,[equal,equal]),undefined);
});

test('persist intent before the native selector, verify, and preserve a manual change across restarts',async()=>{
  const f=trial();
  const result=await f.worker.attempt(f.api,f.s,1,()=>false);
  assert.equal(result.verified,true);
  assert.deepEqual(f.count(),[1,1]);
  assert.equal(f.disk[0].pending.to,'b');
  assert.equal(f.disk[1].expected,'b');
  assert.equal(f.worker.observe(f.s.collection),undefined);
  f.s.collection.starId=null;
  assert.equal(f.worker.observe(f.s.collection).event,'star-preserved');
  const next=new StarFocus(f.disk.at(-1),()=>assert.fail());
  f.s.collection.starId='b';
  await next.attempt(f.api,f.s,2000000,()=>false);
  assert.deepEqual(f.count(),[1,1]);
});

test('final star guard rejects stale evidence or interruptions and never retries a lost reply',async()=>{
  for (const change of [{focused:true},{paused:true},{epoch:3},{endTick:2},{formation:'new'},
    {phase:'battle'},{resultLeft:2},{skillActive:true},{invites:[5]},{waiting:[[4,10]]},
    {fever:{ready:true}},{mode:'solo'},{collection:{search:null}}]) {
    const f=trial();
    Object.assign(f.s,change);
    assert.equal(await f.api.selectStar(f.req),null);
    assert.deepEqual(f.count(),[0,0]);
  }
  for (const change of [{selectedUnitId:'c'},{revision:9},{byUnit:{}}]) {
    const f=trial();
    Object.assign(f.state.stars,change);
    assert.equal(await f.api.selectStar(f.req),null);
    assert.deepEqual(f.count(),[0,0]);
  }
  const f=trial();
  await assert.rejects(f.worker.attempt({...f.api,selectStar:async()=>{throw Error('lost');}},
    f.s,1,()=>false),/lost/);
  const next=new StarFocus(f.disk.at(-1),()=>assert.fail());
  await next.attempt(f.api,f.s,2000000,()=>false);
  assert.deepEqual(f.count(),[0,0]);
});

test('weight actual drop probabilities and require the same winner under all damage scenarios',()=>{
  const a={...profile.listed[0],global:0.002,drops:Array(3).fill([0.01,0.02])};
  const b={...profile.listed[1],global:0.002,drops:Array(3).fill([0.01,0.02])};
  const modeled={...profile,damageLevels:[650,1000,1350],listed:[a,b]};
  const plan=starPlan(modeled,[sim,sim]);
  assert.equal(plan.to.id,'b');
  const score=0.3*0.01*(0.05/21+0.002)+0.7*0.02*(0.95/23+0.002);
  assert.ok(Math.abs(plan.to.score-score)<1e-12);
  for(const alt of [{...a,drops:[[0.1,0.9],...a.drops.slice(1)]},{...a,global:NaN},
    {...a,drops:[[0.3,1.1],...a.drops.slice(1)]},{...a,drops:undefined}])
    assert.equal(starPlan({...modeled,listed:[alt,b]},[sim,sim]),undefined);
  const capped={...modeled,listed:[a,{...b,count:200}]};
  assert.equal(starPlan(capped,[sim,sim]),undefined);
  assert.equal(starPlan({...modeled,search:{id:'a'}},[sim,sim]),undefined);
});

test('apply target and matched quality once, use per-enemy HP and count global gains above the personal cap',()=>{
  const f=trial();
  Object.assign(f.state,{units:{a:{id:'a',rare:1,constellation:5},b:{id:'b',rare:2,constellation:4}},
    stars:{revision:1,byUnit:{a:{count:200},b:{count:2}}},unlockedRares:[1,2]});
  const profile=encounterProfile.call({snapshot:()=>f.s},f.state,{},()=>['b'],u=>u,()=>false,
    ()=> 'a',()=>null,()=>[],()=>[0.5,0.5],true,3000,{1:100,2:800},
    ()=>0.25,(q,matched)=>matched?2*q:q,
    ({acquisition,overkill,qualityBonus,matches})=>acquisition*overkill*qualityBonus*(matches?1.3:1)/100,
    ()=>({attack:0.25}),n=>n*0.005,10,[700,800,1200]);
  assert.deepEqual(profile.damageLevels,[650,1000,1350]);
  const [a,b]=profile.listed;
  assert.ok(Math.abs(a.global-0.004)<1e-12);
  assert.deepEqual(a.drops[1],[0.025,0.065]);
  assert.deepEqual(b.drops[0],[0,0]);
  assert.equal(b.drops[1][0],0.03125);
  assert.equal(b.drops[1][1],0.08125);
  assert.deepEqual(profile.observed,[700,800,1200]);
  // The 700-damage fight misses B's HP threshold. Average the three
  // conditional drop rates, rather than evaluating their average damage.
  assert.ok(Math.abs(b.observed[0]-(0+0.025+0.0375)/3)<1e-12);
  assert.deepEqual(f.count(),[0,0]);
});

test('star review retains high-stage damage while rejecting inconsistent shares and overflow',()=>{
  const f=trial(),d=2**60;
  const sample=(damage,byUnit={a:damage})=>observedStars(Array(3).fill({damage,byUnit}));
  const rounds=sample(d,{a:d/4,b:d*.75+256});
  assert.equal(rounds.damage,3*d);
  const build=(reference,window)=>encounterProfile.call({snapshot:()=>f.s},
    {...f.state,units:{a:{id:'a',rare:1,constellation:5},b:{id:'b',rare:2,constellation:4}},
      stars:{revision:1,byUnit:{a:{count:1},b:{count:2}}},unlockedRares:[1,2]},
    {},()=>['b'],u=>u,()=>false,()=> 'a',()=>null,()=>[],()=>[.5,.5],true,reference,
    {1:100,2:800},()=>.25,q=>q,()=>.1,()=>({attack:0}),()=>0,10,window);
  const data=build(3*d,rounds.observed);
  assert.equal(observedRanking(data,rounds).length,2);
  assert.equal(rankStars({...data,damageLevels:[d,Infinity,d]},rounds).length,0);
  assert.equal(sample(d,{a:d-8192}),undefined);
  assert.equal(sample(d,{a:d,b:.5}),undefined);
  assert.equal(sample(d,{a:d,b:-1}),undefined);
  for (const n of [0,NaN,Infinity,5.5]) {
    assert.equal(sample(n),undefined);
    assert.throws(()=>build(3*d,[d,n,d]),/Invalid normal/);
  }
  assert.equal(sample(Number.MAX_VALUE),undefined);
  assert.throws(()=>build(Number.MAX_VALUE,rounds.observed),/Invalid normal/);
  assert.deepEqual(f.count(),[0,0]);
});

test('a completed hold survives maintenance without masking manual choices',async()=>{
  const f=trial();
  const api={...f.api,simulate:async()=>({...sim,units:[{id:'a',dps:95},{id:'b',dps:5}]})};
  const review=await f.worker.attempt(api,f.s,500,()=>false);
  assert.equal(review.winner,'A');
  assert.equal(f.disk.at(-1).reviewed,500);
  const restarted=new StarFocus(f.disk.at(-1),d=>f.disk.push(d));
  assert.equal(await restarted.attempt(f.api,f.s,900499,()=>false),undefined);
  assert.equal((await restarted.attempt(api,f.s,900500,()=>false)).event,'star-review');
  assert.equal(restarted.observe({...f.s.collection,starId:'b'}).event,'star-preserved');
  assert.equal(f.disk.at(-1).manual,true);
  assert.deepEqual(f.count(),[0,0]);
});

test('an interrupted or invalid hold cannot delay the next full star review',async()=>{
  for (const change of [{paused:true},{focused:true},{epoch:3},{endTick:200},{levels:6},
    {collection:{starId:'a',starRevision:8,search:null}},{invalid:true}]) {
    const f=trial();
    const api={...f.api,simulate:async()=>({...sim,units:[{id:'a',dps:95},{id:'b',dps:5}]}),
      encounters:async()=>change.invalid?{...profile,cases:[]}:profile,
      read:async()=>({...f.s,...change})};
    assert.equal(await f.worker.attempt(api,f.s,500,()=>false),undefined);
    assert.equal(f.disk.length,0);
    assert.equal(f.worker.next,60500);
    assert.deepEqual(f.count(),[0,0]);
  }
});

test('require observed damage shares and native drop results to back the proposed change',async()=>{
  const modeled={...profile,damageLevels:[650,1000,1350],observed:[100,200,300],
    listed:profile.listed.map(p=>({...p,global:0,observed:[.02,.03],drops:Array(3).fill([.02,.03])}))};
  const rounds=modeled.observed.map(damage=>({damage,byUnit:{a:damage/5,b:damage*4/5}}));
  const reversed=rounds.map(({damage})=>({damage,byUnit:{a:damage*.9,b:damage*.1}}));
  assert.equal(observedStars(rounds.slice(1)),undefined);
  assert.equal(observedStars([...rounds,{damage:100,byUnit:{a:95}}]),undefined);
  assert.equal(observedStars([...rounds,{damage:100,byUnit:{a:99}}]).damage,700);
  const sample=observedStars(rounds);
  assert.equal(observedRanking(modeled,sample)[0].name,'B');
  assert.deepEqual(observedRanking({...modeled,observed:[100,300,200]},sample),[]);
  for(const [data,reason] of [[[], 'normal samples'],[reversed,'observed ranking'],[rounds,null]]) {
    const f=trial();
    const api={...f.api,encounters:async()=>modeled};
    const event=await f.worker.attempt(api,f.s,1,()=>false,data);
    if (reason) {
      assert.equal(event.reason,reason);
      assert.deepEqual(f.count(),[0,0]);
      assert.equal(f.disk.length,0);
    } else {
      assert.equal(event.verified,true);
      assert.equal(event.actual.rounds,3);
      assert.deepEqual(f.count(),[1,1]);
    }
  }
});

test('a post-build hold waits for real battles before persisting the long review interval',async()=>{
  const f=trial(),rounds=[100,200,300].map(damage=>({damage,byUnit:{a:damage}}));
  let calls=0;
  const p={...profile,damageLevels:[650,1000,1350],observed:[300,200,100],
    listed:profile.listed.map(o=>({...o,global:0,observed:[.02,.03],drops:Array(3).fill([.02,.03])}))};
  const api={...f.api,encounters:async()=>p,simulate:async()=>{
    calls++;
    return {...sim,units:[{id:'a',dps:100},{id:'b',dps:0}]};
  }};
  const attempt=(now,data)=>f.worker.attempt(api,f.s,now,()=>false,data);
  assert.equal((await attempt(0,rounds.slice(0,2))).reason,'normal samples');
  assert.equal(await attempt(9000,rounds),undefined);
  assert.equal(calls,0);
  assert.equal((await attempt(20000,rounds)).reason,'observed data');
  assert.equal(f.disk.length,0);
  p.observed=[100,200,300];
  const review=await attempt(80000,rounds);
  assert.equal(review.event,'star-review');
  assert.equal(review.actual.rounds,3);
  assert.equal(review.actual.winner,'A');
  assert.equal(f.disk[0].reviewed,80000);
  assert.equal(f.worker.next,980000);
  assert.deepEqual(f.count(),[0,0]);
});

function spareBattle() {
  const f=trial(),rounds=[100,200,300].map(damage=>({damage,byUnit:{a:damage}}));
  Object.assign(f.s,{phase:'battle',battleLeft:9,favoriteTimes:{a:5}});
  Object.assign(f.s.collection,{huntIds:['b'],hunt:['B'],star:'A'});
  const modeled={...profile,damageLevels:[650,1000,1350],observed:[100,200,300],
    listed:profile.listed.map(o=>({...o,global:0,observed:[.02,.03],drops:Array(3).fill([.02,.03])}))};
  const panel={...sim,screen:2900,prefixDps:[95,5],units:[{id:'a',dps:95},{id:'b',dps:5}]};
  const calls=[];
  const api={...f.api,simulate:()=>assert.fail(),encounters:async()=>modeled,
    elixirControl:async(...args)=>{calls.push(args);return panel;}};
  const run=(now=100)=>f.worker.attempt(api,f.s,now,()=>false,rounds,{holdOnly:true});
  return {...f,run,rounds,api,modeled,panel,calls};
}

test('a spare battle confirms only a unanimous hold from both native panels and real rounds',async()=>{
  const f=spareBattle();
  const hold=await f.run();
  assert.ok(Math.abs(hold.actual.score-.6*.03/21)<1e-15);
  assert.ok(Math.abs(hold.actual.second-.3*.02/21)<1e-15);
  assert.deepEqual(hold,{event:'star-review',holdOnly:true,checked:2,selected:'A',
    damageLevels:f.modeled.damageLevels,
    actual:{rounds:3,winner:'A',score:hold.actual.score,runner:'B',second:hold.actual.second},
    winner:'A',score:rankStars(f.modeled,f.panel)[0].score,runner:'B',second:rankStars(f.modeled,f.panel)[1].score});
  assert.deepEqual(f.calls,[[{a:5},undefined]]);
  assert.equal(f.disk.at(-1).reviewed,100);
  assert.equal(await f.run(900099),undefined);
  assert.equal(f.calls.length,1);
  assert.deepEqual(f.count(),[0,0]);
});

test('a battle cannot write a star or postpone the next settlement when another candidate leads',async()=>{
  const f=spareBattle();
  Object.assign(f.panel,{units:sim.units,prefixDps:[5,95]});
  for (const r of f.rounds) r.byUnit={b:r.damage};
  assert.equal(await f.run(),undefined);
  assert.equal(await f.run(102),undefined);
  assert.equal(f.calls.length,1);
  assert.deepEqual(f.count(),[0,0]);
  assert.equal(f.disk.length,0);
  f.s.phase='result';
  const event=await f.worker.attempt(f.api,f.s,200,()=>false,f.rounds);
  assert.equal(event.event,'star-focus');
  assert.equal(event.verified,true);
  assert.deepEqual(f.calls[1],[{a:5},100]);
  assert.deepEqual(f.count(),[1,1]);
});

test('partial, conflicting or interrupted battle evidence cannot persist a star hold',async()=>{
  for (const change of [
    f=>{f.s.battleLeft=7;},f=>{f.s.phase='result';},f=>{f.s.focused=true;},f=>{f.s.invites=[1];},
    f=>{f.rounds.pop();},f=>{f.panel.epoch=2;},f=>{f.panel.prefixDps=[1];},
    f=>{f.panel.prefixDps=[5,95];},f=>{f.modeled.listed[0].drops[2]=[0,0];},
    f=>{f.modeled.hunted=['a'];},f=>{f.rounds.forEach(r=>r.byUnit={b:r.damage});},
    ...[{epoch:2},{phase:'result'},{battleLeft:2},{progress:'changed'},{paused:true},{endTick:200},
      {levels:6}].map(change=>f=>{f.api.read=async()=>({...f.s,...change});})
  ]) {
    const f=spareBattle();
    change(f);
    assert.equal(await f.run(),undefined);
    assert.equal(f.worker.next,0);
    assert.equal(f.disk.length,0);
    assert.deepEqual(f.count(),[0,0]);
  }
});

test('use spare result time before capped critical quotes or during a confirmed supply wait',()=>{
  const {worker,s,rounds}=spareBattle();
  const stock={attack_up:0,crit_mult_up:0,crit_rate_up:110};
  Object.assign(s,{phase:'result',resultLeft:9.5,rateCapped:'a',items:stock});
  rounds.forEach(r=>r.rateCapped='a');
  const check=(state=s,rows=rounds,wait)=>worker.opening(state,500,rows,'crit_rate_up',wait);
  assert.equal(check(),'before-rate');
  assert.equal(check({...s,resultLeft:8},rounds,8500),'supply-wait');
  assert.equal(check(s,rounds,3900),undefined);
  assert.equal(check({...s,resultLeft:7},rounds,8500),undefined);
  assert.equal(check(s,rounds.slice(1)),undefined);
  assert.equal(check(s,[...rounds.slice(1),{...rounds[0],rateCapped:'b'}]),undefined);
  for(const item of ['speed_up','crit_mult_up','attack_up',null])
    assert.equal(worker.opening(s,500,rounds,item),undefined);
  for (const diff of [{resultLeft:8.5},{phase:'battle'},{focused:true},{invites:[2]},{rateCapped:null},
    ...[{crit_rate_up:192},{crit_rate_up:6},{attack_up:1},{crit_mult_up:4}].map(x=>({items:{...stock,...x}}))])
    assert.equal(check({...s,...diff}),undefined);
  worker.next=501;
  assert.equal(check(),undefined);
  worker.next=0;
  worker.observe({starId:'b'});
  assert.equal(check(s,rounds,8000),undefined);
});

test('leaving a full dynamic hunt retires one review but respects real changes and manual control',()=>{
  const saved=[],persist=r=>saved.push(r);
  const worker=new StarFocus({expected:'a',changed:100,reviewed:600000},persist);
  const c={starId:'a',huntLimit:3,huntIds:['a','b','c'],search:{id:'b',kind:'sacrament'}};
  worker.observe(c);
  assert.equal(saved.at(-1).hunted,true);
  for (const patch of [{huntIds:['b','c']},{huntIds:['b','c','c']},{huntIds:['b','c','d'],search:null},
      {huntIds:['a','c','b']},{huntLimit:4,huntIds:['a','b','c','d']}]) {
    assert.equal(worker.observe({...c,...patch}),undefined);
    assert.equal(worker.next,1500000);
  }
  const outside={...c,huntLimit:4,huntIds:['b','c','d','e']};
  assert.equal(worker.observe(outside).event,'star-reprice');
  assert.equal(worker.next,900100);
  const h=new StarFocus(saved.at(-1),persist);
  assert.equal(h.next,900100);
  h.next=1400000;
  assert.equal(h.observe({...outside,search:{id:'c',kind:'pin'}}),undefined);
  assert.equal(h.next,1400000);
  assert.equal(h.observe({...outside,starId:'b'}).event,'star-preserved');
  assert.equal(saved.at(-1).manual,true);
});

test('a star outside the hunt can precede surplus chance only on a clean dominant opening',()=>{
  const {worker,s,rounds}=spareBattle();
  const items={attack_up:0,crit_mult_up:0,crit_rate_up:1291,speed_up:26};
  Object.assign(s,{phase:'result',resultLeft:9.5,rateCapped:'a',surplusCarry:'a',raidBest:7,
    items,fever:{charge:800},collection:{starId:'a',huntIds:['b','c','d'],huntLimit:3,
      search:{id:'b',kind:'sacrament'}}});
  for(const r of rounds) r.rateCapped='a';
  const check=(diff={},rows=rounds,protect=false)=>worker.opening({...s,...diff},500,rows,'crit_rate_up',undefined,protect);
  assert.equal(check(),'outside-hunt-before-rate');
  assert.equal(check({},rounds,true),undefined);
  assert.equal(check({},rounds.slice(1)),undefined);
  for (const patch of [{raidBest:6},{surplusCarry:'b'},{paused:true},{focused:true},{resultLeft:8.9},
    {fever:{charge:1650}},{collection:{...s.collection,huntIds:['b','c','a']}},
    {collection:{...s.collection,huntLimit:4}},{items:{...items,attack_up:1}},
    {items:{...items,speed_up:39}}]) assert.equal(check(patch),undefined);
  rounds[0].byUnit={a:90,b:10};
  assert.equal(check(),undefined);
});

test('a real cap crossing cancels the hold once, survives restart and requires a fresh review',async()=>{
  const f=trial(),c=f.s.collection;
  const saves=[],persist=x=>saves.push(x);
  const before=new StarFocus({expected:'a',reviewed:100},persist);
  before.observe(c);
  before.observe({...c,starCount:198});
  before.observe({...c,starCount:199});
  assert.equal(saves.length,1);
  const h=new StarFocus(saves.at(-1),persist);
  h.nextBattle=4000;
  c.starCount=201;
  assert.equal(h.observe(c).event,'star-reprice');
  assert.deepEqual([h.next,h.nextBattle],[0,0]);
  const restart=new StarFocus(saves.at(-1),persist);
  assert.equal(restart.next,0);
  assert.equal(await restart.attempt(f.api,f.s,200,()=>true),undefined);
  const api={...f.api,encounters:async()=>({...profile,cases:profile.cases.slice(0,1)})};
  assert.equal((await restart.attempt(api,f.s,300,()=>false)).event,'star-review');
  const held=new StarFocus(saves.at(-1),persist);
  assert.equal(held.observe({...c,starCount:202}),undefined);
  assert.equal(held.next,900300);
  assert.deepEqual(f.count(),[0,0]);
});

test('a missing count, an already capped selection or a manual change never overrides a hold',()=>{
  const c={starId:'a',copies:{a:{star:200}}};
  for(const diff of [{manual:true,belowCap:true},{pending:{},belowCap:true},{},{expected:'b',belowCap:true}]) {
    const h=new StarFocus({expected:'a',reviewed:100,...diff},()=>{});
    assert.notEqual(h.observe(c)?.event,'star-reprice');
    assert.equal(h.next,900100);
  }
  const h=new StarFocus({expected:'a',reviewed:100,belowCap:true},()=>{});
  for(const starCount of [201.1,-1,NaN,'200',undefined])
    assert.equal(h.observe({starId:'a',starCount}),undefined);
  assert.equal(h.observe(c).event,'star-reprice');
});

function equalStars() {
  const listed=['a','b','c'].map(id=>({id,name:id.toUpperCase(),count:200,
    global:id==='a'?.001:.002,observed:[.02,.03],drops:Array(3).fill([.02,.03])}));
  return {...profile,damageLevels:[650,1000,1350],observed:[100,200,300],listed,
    cases:[{id:'a',odds:[.7,.15,.15]},{id:'c',odds:[.4,.15,.45]},
      {id:'b',odds:[.4,.45-1e-15,.15+1e-15]}]};
}

test('resolve a numerical tie only for the active search with a clear lead over the next distinct score',()=>{
  const p=equalStars(),plan=q=>starPlan(q,[sim,sim]);
  assert.equal(rankStars(p,sim)[0].id,'c');
  const choice=plan(p);
  assert.equal(choice.to.id,'b');
  assert.ok(choice.to.score>choice.from.score*1.1);
  assert.ok(choice.to.searchChance>choice.from.searchChance);
  assert.equal(plan({...p,cases:[...p.cases].reverse()}).to.id,'b');
  for(const search of [null,{id:'a'},{id:'unknown'}]) assert.equal(plan({...p,search}),undefined);
  assert.equal(plan({...p,active:'c'}),undefined);
  const noGain=equalStars();
  noGain.cases[0].odds=[.5,.45,.05];
  assert.equal(plan(noGain),undefined);
  const close=equalStars();
  close.cases[0].odds=[.1,.45,.45];
  close.listed[0].global=.002;
  assert.equal(plan(close),undefined);
  const split=equalStars();
  split.cases[2].odds=[.4,.451,.149];
  assert.equal(plan(split),undefined);
  const disagree=equalStars();
  disagree.listed[2].drops=[[.02,.031],[.02,.03],[.02,.03]];
  assert.equal(plan(disagree),undefined);
});

test('normal battles must independently confirm the same collectible tie before saving',async()=>{
  for(const dispute of [true,false]){
    const f=trial(),p=equalStars();
    if(dispute) p.listed[2].observed=[.02,.031];
    const rounds=p.observed.map(damage=>({damage,byUnit:{a:damage}}));
    const event=await f.worker.attempt({...f.api,encounters:async()=>p},f.s,1,()=>false,rounds);
    assert.deepEqual(f.count(),dispute?[0,0]:[1,1]);
    if(dispute) assert.equal(event.reason,'observed ranking');
    else {
      assert.equal(event.actual.winner,'B');
      assert.equal(event.to.name,'B');
      assert.equal(event.verified,true);
    }
  }
});

test('a cap review may displace small leftovers only on a fresh verified settlement',()=>{
  const {s,rounds}=spareBattle();
  const worker=new StarFocus({expected:'a',capDue:true,belowCap:false},()=>{});
  s.collection.starCount=200;
  const items={attack_up:7,crit_mult_up:13,crit_rate_up:24,speed_up:29};
  Object.assign(s,{phase:'result',resultLeft:9.7,items});
  const slot=(diff={},sample=rounds,wait)=>worker.opening({...s,...diff},10,sample,'crit_mult_up',wait);
  assert.equal(slot(),'star-cap');
  assert.equal(slot({},rounds,3000),undefined);
  assert.equal(slot({},rounds,5000),'supply-wait');
  assert.equal(slot({},rounds.slice(1)),undefined);
  assert.equal(slot({},[...rounds.slice(1),{damage:20,byUnit:{a:3}}]),undefined);
  for (const diff of [{resultLeft:9.3},{fever:{charge:1650}},{phase:'battle'},{paused:true},
    {focused:true},{collection:{starId:'a'}},{collection:{starId:'a',starCount:199}},
    {collection:{starId:'b',starCount:200}},
    ...[{attack_up:14},{crit_mult_up:14},{crit_rate_up:96},{speed_up:52},{speed_up:NaN}]
      .map(patch=>({items:{...items,...patch}}))]) assert.equal(slot(diff),undefined);
  worker.saved.capDue=false;
  assert.equal(slot(),undefined);
});

test('a delayed cap review can use a single leftover pack while protecting training and supply',()=>{
  const f=spareBattle(),items={attack_up:52,crit_mult_up:0,crit_rate_up:75,speed_up:13};
  Object.assign(f.s,{phase:'result',resultLeft:9.2,items,fever:{charge:1010}});
  f.s.collection.starCount=200;
  const saved={expected:'a',capDue:true,belowCap:false,reviewed:1,capAt:1000};
  const check=(diff={},now=901000,wait,protect=false,notice=saved)=>
    new StarFocus(notice,()=>{}).opening({...f.s,...diff},now,f.rounds,'attack_up',wait,protect);
  assert.equal(check(),'star-cap-after-pack');
  assert.equal(check({items:{...items,attack_up:0,crit_mult_up:52}}),'star-cap-after-pack');
  assert.equal(check({},900999),undefined);
  assert.equal(check({},901000,2000),undefined);
  assert.equal(check({},901000,undefined,true),undefined);
  assert.equal(check({},901000,undefined,false,{...saved,capAt:undefined}),'star-cap-after-pack');
  for (const diff of [{paused:true},{focused:true},{resultLeft:8.8},{fever:{charge:1400}},
    ...[{attack_up:57},{crit_mult_up:1},{speed_up:52},{crit_rate_up:96}]
      .map(x=>({items:{...items,...x}}))]) assert.equal(check(diff),undefined);
});

test('an idle reservation or tiny unprotected remainder can review a star outside a full hunt',()=>{
  const {s,rounds}=spareBattle();
  const items={attack_up:0,crit_mult_up:2,crit_rate_up:1100,speed_up:26};
  const c={starId:'a',huntIds:['b','c','d'],huntLimit:3,search:{id:'b',kind:'sacrament'}};
  Object.assign(s,{phase:'result',resultLeft:9.5,rateCapped:'a',surplusCarry:'a',raidBest:7,
    items,fever:{charge:800},collection:c});
  for(const r of rounds) r.rateCapped='a';
  const focus=new StarFocus({expected:'a',changed:100,hunted:false},()=>{});
  const check=(item,diff={},protect=false,now=900100)=>focus.opening({...s,...diff},now,rounds,item,undefined,protect);
  for (const item of [undefined,'crit_mult_up']) {
    assert.equal(check(item),'outside-hunt-gap');
    assert.equal(check(item,{},true),undefined);
    assert.equal(check(item,{},false,900099),undefined);
    for (const patch of [{focused:true},{paused:true},{resultLeft:8.9},{rateCapped:'b'},
        {collection:{...c,huntLimit:4}},{collection:{...c,huntIds:['a','b','c']}},
        ...[{speed_up:39},{attack_up:4},{crit_mult_up:4},{crit_rate_up:191}].map(q=>({items:{...items,...q}}))])
      assert.equal(check(item,patch),undefined);
  }
  assert.equal(check('speed_up'),undefined);
  assert.equal(check('attack_up'),undefined);
  focus.observe({...c,starId:'b'});
  assert.equal(check(),undefined);
});

test('an out-of-hunt star can move to the best feasible search when the raw winner hurts it',()=>{
  const listed=['a','b','c','d'].map((id,i)=>({id,name:id,count:200,
    global:[.001,.002,.004,.002][i],drops:Array(3).fill([.02,.03])}));
  const p={active:'a',hunted:['b','c','d'],search:{id:'b',kind:'relic'},listed,
    damageLevels:[650,1000,1350],cases:[
      {id:'a',odds:[.7,.15,.10,.05]}, {id:'b',odds:[.40,.45,.1,.05]},
      {id:'c',odds:[.40,.13,.40,.07]}, {id:'d',odds:[.50,.14,.09,.27]}]};
  const pick=q=>starPlan(q,[sim,sim]);
  assert.equal(rankStars(p,sim)[0].id,'c');
  assert.equal(pick(p).to.id,'b');
  assert.equal(pick(p).to.searchChance,.45);
  for(const hunted of [['b'],['a','b'],['b','b'],['b','unknown'],['c','d']])
    assert.equal(pick({...p,hunted}),undefined);
  const cost=structuredClone(p);
  cost.cases[0].odds=[.30,.15,.05,.50];
  assert.equal(pick(cost),undefined);
  const disputed=structuredClone(p);
  disputed.listed[1].drops[0]=[.02,.001];
  assert.equal(pick(disputed),undefined);
  const competitor=structuredClone(p);
  competitor.cases[3].odds=[.40,.16,.09,.35];
  assert.equal(pick(competitor),undefined);
});

test('a full well hunt can reprice a stranded star after two intervals, preserving priority work',()=>{
  const {s,rounds}=spareBattle();
  for (const r of rounds) r.rateCapped='a';
  const items={attack_up:71,crit_mult_up:70,crit_rate_up:2528,speed_up:0};
  const c={starId:'a',huntIds:['b','c','d'],huntLimit:3,search:{id:'b',kind:'relic'}};
  Object.assign(s,{phase:'result',resultLeft:9.5,rateCapped:'a',surplusCarry:'a',raidBest:7,
    well:{},stage20Pack:false,supply20:false,items,fever:{charge:800},collection:c});
  const saved={expected:'a',changed:100,reviewed:500,hunted:false};
  const check=(diff={},item='attack_up',protect=false,now=1800500,state=saved)=>
    new StarFocus(state,()=>{}).opening({...s,...diff},now,rounds,item,undefined,protect);
  for (const item of ['crit_rate_up','attack_up','crit_mult_up',null]) {
    assert.equal(check({},item),'outside-hunt-well');
    assert.equal(check({},item,true),undefined);
    assert.equal(check({},item,false,1800499),undefined);
    for (const patch of [{focused:true},{paused:true},{resultLeft:8.9},{well:null},
        {stage20Pack:true},{supply20:true},{collection:{...c,huntLimit:4}},
        {collection:{...c,huntIds:['a','b','c']}},{items:{...items,attack_up:97}},
        {items:{...items,crit_mult_up:97}},{items:{...items,speed_up:1}}])
      assert.equal(check(patch,item),undefined);
  }
  assert.equal(check({},'speed_up'),undefined);
  for (const patch of [{manual:true},{pending:{}},{hunted:true}])
    assert.equal(check({},'attack_up',false,1800500,{...saved,...patch}),undefined);
});

test('after tier eighteen a rejected speed stack can yield one out-of-hunt well review',()=>{
  const {s,rounds}=spareBattle();
  for (const r of rounds) r.rateCapped='a';
  const items={attack_up:14,crit_mult_up:95,crit_rate_up:2487,speed_up:45};
  const collection={starId:'x',huntIds:['a','b','c'],huntLimit:3,search:{id:'b',kind:'sacrament'}};
  Object.assign(s,{phase:'result',resultLeft:9.5,epoch:24,rateCapped:'a',surplusCarry:'a',raidBest:8,
    well:{},stage20Pack:false,supply20:false,items,fever:{charge:800},collection});
  const hint={at:1800000,epoch:24,gain:.00443,amount:45};
  const saved={expected:'x',changed:100,reviewed:500,hunted:false};
  const get=(diff={},item='speed_up',evidence=hint,protect=false,samples=rounds)=>
    new StarFocus(saved,()=>{}).opening({...s,...diff},1900000,samples,item,undefined,protect,evidence);
  for (const raidBest of [7,8,9,10]) for (const item of ['speed_up','crit_rate_up','attack_up',null])
    assert.equal(get({raidBest},item),'outside-hunt-well');
  assert.equal(get({items:{...items,speed_up:0}},'crit_rate_up',null),'outside-hunt-well');
  for (const patch of [{raidBest:6},{well:null},{epoch:25},{items:{...items,speed_up:44}},
      {items:{...items,crit_mult_up:97}},{collection:{...collection,huntLimit:4}},{focused:true}])
    assert.equal(get(patch),undefined);
  for (const patch of [{at:1780000},{at:1900001},{amount:44},{gain:.00501},{gain:0}])
    assert.equal(get({},'speed_up',{...hint,...patch}),undefined);
  assert.equal(get({},'speed_up',null),undefined);
  assert.equal(get({},'speed_up',hint,true),undefined);
  assert.equal(get({},'speed_up',hint,false,rounds.slice(-2)),undefined);
});
