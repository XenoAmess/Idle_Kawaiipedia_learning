import test from 'node:test';
import assert from 'node:assert/strict';
import { observe } from '../renderer.mjs';
import { RoundTracker } from '../rounds.mjs';
import { Dosing } from '../dosing.mjs';
import { confirmedRateBatch } from '../rate-batch.mjs';
import { directChallenge,Policy } from '../policy.mjs';

function setup(t, swap) {
  const listeners = {};
  let count = 0;
  let focused = false;
  const elements = {};
  const window = { battleStageReady: true, addEventListener(k,fn) { listeners[k] = fn; },
    gameApi:{onWindowState(fn){fn({focused:false,mini:false});}} };
  Object.assign(globalThis, { window, document: {
    hasFocus: () => focused, querySelector: k => elements[k], querySelectorAll: () => []
  }, CSS:{escape: String} });
  t.after(() => { delete globalThis.window; delete globalThis.document; delete globalThis.CSS; });
  const state = { battleMode:'normal',starterSelectionDone:true,endingState:{} };
  const api = observe(state, () => [], null, () => false, null, null, null, null, null, swap);
  const lock = window[Symbol.for('kawaiipedia.background.guard.v1')];
  lock.idleAt = 0;
  function button(key) {
    elements[key] = { checkVisibility:()=>true, closest:()=>null, click(){count++;} };
  }
  return { click:api.click, swap:api.swap, button, lock, state, listeners, count:()=>count, focus:()=>{focused=true;} };
}

function selectorFixture(t) {
  const f=setup(t);
  Object.assign(f.state,{units:{},equipment:{byUnit:{}},challengeProgress:{stages:{}},
    fever:{charge:0},battlePhase:'result',resultTimer:8.9,battleTimer:0,damageClockSeconds:4750.2});
  const dialog={open:false,checkVisibility:()=>true,closest:()=>null};
  const selected={dataset:{stage:8}};
  let mutations=[];
  globalThis.MutationObserver=class {
    observe(node,options) {
      assert.equal(node,dialog);
      assert.deepEqual(options.attributeFilter,['open']);
    }
    disconnect(){mutations=[];}
    takeRecords(){return mutations.splice(0);}
  };
  t.after(()=>{delete globalThis.MutationObserver;});
  const show=open=>{dialog.open=f.state.challengeSelecting=open;};
  f.button('#challenge-button');
  f.button('#challenge-dialog .screen-back');
  f.button('#challenge-dialog .cg-go');
  document.querySelector('#challenge-button').click=()=>show(true);
  const back=document.querySelector('#challenge-dialog .screen-back');
  const counted=back.click;
  back.click=()=>{counted(); show(false);};
  const query=document.querySelector;
  document.querySelector=k=>k==='#challenge-dialog[open]' ? (dialog.open ? dialog : null) :
    k==='#challenge-dialog .cg-node.is-selected' ? selected : query(k);
  const bind=()=>observe(f.state,()=>[],null,()=>false,()=>null,()=>8);
  const api=bind();
  return {...f,bind,api,show,selected,mutations,open:()=>api.click({view:'home',action:'challenge',epoch:0})};
}

test('recover the original selector after takeover and grace, discard the old target and forecast',t=>{
  const f=selectorFixture(t), p=new Policy();
  const s=f.api.snapshot();
  assert.ok(f.open());
  p.done(s,{action:'challenge',value:7,after:700},true,0);
  p.damage=[200,300,400];
  p.forecast=900;
  p.review={values:[{id:7}]};
  p.candidates=[{id:'x'}];
  const old={view:'seals',action:'close',epoch:0};
  f.listeners.focus();
  f.lock.focused=true;
  assert.equal(p.decide(f.api.snapshot(),1000),undefined);
  assert.equal(p.job,null);
  f.lock.focused=false;
  f.listeners.blur();
  const api=f.bind();
  assert.equal(p.decide(api.snapshot(),3000),undefined);
  assert.equal(api.click({...old,epoch:f.lock.epoch}),false);
  f.lock.idleAt=0;
  assert.equal(api.click(old),false);
  const after=api.snapshot();
  const req=p.decide(after,16000);
  assert.equal(req.action,'close');
  assert.deepEqual(req.recovery,{endTick:47502,selected:8,resultLeft:8.9});
  f.selected.dataset.stage=7;
  assert.equal(api.click(req),false);
  f.selected.dataset.stage=8;
  f.state.battleMode='challenge';
  assert.equal(api.click(req),false);
  f.state.battleMode='normal';
  assert.ok(api.click(req));
  assert.equal(api.click(req),false);
  assert.equal(f.count(),1);
  p.done(after,req,true,16000);
  assert.equal(api.snapshot().view,'home');
  assert.equal(p.estimate(),null);
  assert.equal(p.review,null);
  assert.deepEqual(p.candidates,[]);
  assert.equal(p.decide(api.snapshot(),17000),undefined);
});
test('forecast slices use background priority and discard results after focus or a dialog change',async t=>{
  const f=setup(t);
  const {state}=f;
  state.units={a:{id:'a',position:1,constellation:1}};
  state.fever={};
  const old=globalThis.scheduler;
  t.after(()=>{if (old===undefined) delete globalThis.scheduler; else globalThis.scheduler=old;});
  let count=0,beforeResume=()=>{},modal=false;
  const estimator=async (world,seconds,options,helpers,task)=>{
    assert.equal(task.sliceMs,4);
    assert.equal(task.cancelled(),false);
    await task.yieldControl();
    return new Map([['a',10]]);
  };
  const api=observe(state,()=>[],null,()=>modal,null,null,estimator,()=>({}),()=>({}));
  globalThis.scheduler={
    postTask:async(fn,opts)=>{
      assert.equal(opts.priority,'background');
      count++;
      beforeResume();
      return fn();
    }
  };
  assert.equal((await api.simulation()).damage,300);
  beforeResume=()=>{modal=true;};
  assert.equal(await api.simulation(),null);
  modal=false;
  beforeResume=()=>{f.listeners.focus();};
  assert.equal(await api.simulation(),null);
  assert.equal(count,3);
  f.lock.idleAt=0;
  globalThis.scheduler={async yield(){count++;}};
  assert.equal((await api.simulation()).damage,300);
  assert.equal(count,4);
  globalThis.scheduler=undefined;
  assert.equal((await api.simulation()).damage,300);
});
function plateFixture(t) {
  const f=setup(t);
  const room={revision:8,wall:[null,'x',null,null,null,null,null],plates:{a:1,b:2,x:3,y:4,z:5},
    fresh:{plates:{b:1,a:1,x:1,y:1}},lamp:'l',player:'x',wallLayout:2};
  const units=Object.fromEntries(['a','b','x','y','z'].map((id,position)=>[id,
    {id,position,constellation:id==='y'?0:1,favoriteSeconds:0}]));
  Object.assign(f.state,{room,units,favoriteUnitId:'a',equipment:{byUnit:{}},challengeProgress:{stages:{}},
    battlePhase:'result',battleTimer:0,damageClockSeconds:20,resultTimer:8,fever:{}});
  const calls=[];
  const api=observe(f.state,()=>[],null,()=>false,()=>null,()=>1,...Array(21).fill(null),
    (r,i,id)=>{calls.push(r===room?'live':'preview');r.wall[i]=id;r.revision++;return true;},
    ()=>calls.push('changed'),()=>calls.push('saved'),
    s=>s.room.wall.map((id,i)=>({id,rate:f.rate ?? (i===0?2:1)})));
  const {platePlan:plan,epoch,endTick}=api.snapshot();
  return Object.assign(f,{api,room,calls,request:{plan,epoch,endTick}});
}

test('only hang unseen, recruited plates in empty spots with native growth verified',t=>{
  const {api,room,calls,request,state}=plateFixture(t);
  const before=structuredClone(room);
  assert.equal(request.plan.id,'a');
  assert.equal(request.plan.slot,0);
  assert.equal(api.plate(request).verified,true);
  assert.equal(api.plate(request),null);
  const plan=api.snapshot().platePlan;
  assert.equal(plan.id,'b');
  assert.equal(plan.slot,2);
  assert.equal(api.plate({...request,plan}).rate,1);
  assert.deepEqual(calls,['preview','live','changed','saved','preview','live','changed','saved']);
  assert.deepEqual(room,{...before,wall:['a','x','b',null,null,null,null],revision:10});
  assert.equal(api.snapshot().platePlan,null);
  assert.equal(state.favoriteUnitId,'a');
  room.fresh.plates={};
  room.wall.fill(null);
  assert.equal(api.snapshot().platePlan,null);
});

test('respect player focus, room edits, ownership, result timing and growth changes',t=>{
  const f=plateFixture(t);
  const {api,room,calls,request,state}=f;
  for (const change of [{endTick:0},{epoch:-1},{plan:{...request.plan,slot:1}}])
    assert.equal(api.plate({...request,...change}),null);
  state.resultTimer=2;
  assert.equal(api.plate(request),null);
  state.resultTimer=8;
  room.wall[0]='z';
  assert.equal(api.plate(request),null);
  room.wall[0]=null;
  delete room.plates.a;
  assert.equal(api.plate(request),null);
  assert.equal(api.snapshot().platePlan.slot,2);
  room.plates.a=1;
  f.focus();
  assert.equal(api.plate(request),null);
  assert.deepEqual(calls,[]);
});

test('reject a plate if the native preview does not confirm the expected rate',t=>{
  const f=plateFixture(t);
  f.rate=0;
  assert.equal(f.api.plate(f.request),null);
  assert.deepEqual(f.calls,['preview']);
  assert.equal(f.room.wall[0],null);
});

test('manual, reopened and changed settlements lose all seal actions even with a matching job',t=>{
  const f=selectorFixture(t);
  const rejection=()=>{
    const s=f.api.snapshot();
    assert.equal(s.ownSelector,false);
    const p=new Policy();
    p.done(s,{action:'challenge',value:8,after:700},true,0);
    assert.equal(p.decide(s,1000),undefined);
    assert.equal(p.job,null);
    for (const action of ['start','close']) assert.equal(f.api.click({view:'seals',epoch:0,action,value:8}),false);
  };
  f.show(true);
  rejection();
  f.show(false);
  assert.ok(f.open());
  f.show(false);
  f.show(true);
  f.mutations.push({},{}); // A close and reopen on the same node before the observer callback.
  rejection();
  f.show(false);
  assert.ok(f.open());
  f.state.resultTimer-=0.1;
  rejection();
  assert.equal(f.count(),0);
});

test('a native seal launch only accepts an eligible unchanged home settlement',t=>{
  const f=setup(t);
  const stages=Array.from({length:11},(_,i)=>({clearCount:i<7?1:0,bestDamage:5e6}));
  Object.assign(f.state,{units:{},equipment:{byUnit:{}},challengeProgress:{stages},
    fever:{charge:10},battlePhase:'result',resultTimer:7,battleTimer:0,damageClockSeconds:10});
  f.button('#challenge-button');
  let calls=0;
  const args=[f.state,()=>[],null,()=>false,id=>({id,hp:5e9}),()=>8];
  args.length=26;
  const api=observe(...args,id=>{
    calls++;
    Object.assign(f.state,{battleMode:'challenge',challengeRun:{stage:{id}}});
    return true;
  });
  const state=api.snapshot();
  const launch=directChallenge({action:'challenge',view:'home',epoch:0,value:7,after:700},state);
  for (const invalid of [{value:11},{value:9,advance:true},{value:8},{advance:true},{epoch:1},{guard:{}}])
    assert.equal(api.click({...launch,...invalid}),false);
  f.state.resultTimer=1;
  assert.equal(api.click(launch),false);
  f.state.resultTimer=7;
  f.state.challengeSelecting=true;
  assert.equal(api.click(launch),false);
  f.state.challengeSelecting=false;
  f.state.fever.charge=1751;
  assert.equal(api.click(launch),false);
  f.state.fever.charge=200;
  assert.equal(calls,0);
  assert.equal(api.click(launch),true);
  assert.equal(api.click(launch),false);
  assert.equal(calls,1);
  assert.equal(f.count(),0);
  const p=new Policy();
  p.done(state,launch,true,1000);
  assert.equal(p.lastSeal,1000);
  assert.equal(p.lastAdvance,-Infinity);
  assert.equal(p.job,null);
  f.state.battleMode='normal';
  const advance={...launch,value:8,advance:true};
  assert.equal(api.click(advance),true);
  p.done(state,advance,true,902000);
  assert.equal(p.lastAdvance,902000);
  f.state.battleMode='normal';
  f.focus();
  assert.equal(api.click(launch),false);
  assert.equal(calls,2);
});

test('only matching battle drops can explain a newly equipped slot at settlement',t=>{
  const {state}=setup(t);
  const item={ownerUnitId:'v',slot:'jewel',instanceId:'new'};
  const result={hit:true,type:'jewel',equipmentItem:item};
  const equipped={weapon:'same',jewel:'new'};
  Object.assign(state,{units:{v:{id:'v',position:1,constellation:1}},currentEnemy:{id:'v'},
    equipment:{byUnit:{v:{equipped}}},challengeProgress:{stages:{}},fever:{},battleMode:'normal',
    battlePhase:'result',battleTimer:0,damageClockSeconds:5000.2,lastBattleDamage:{total:123.2},
    lastBattleDrops:{totalDamage:123.2,results:[result]}});
  const api=observe(state,()=>[],null,()=>false,()=>null,()=>8);
  assert.equal(api.snapshot().equipped,'new/same');
  assert.equal(api.snapshot().beforeAutoEquip,'/same');
  for (const change of [{battleMode:'challenge'},{battlePhase:'battle'},{lastBattleDamage:{total:123.3}},
    {currentEnemy:{id:'x'}},{lastBattleDrops:{totalDamage:123.2,results:[{...result,hit:false}]}}]) {
    const original={...state};
    Object.assign(state,change);
    assert.equal(api.snapshot().beforeAutoEquip,undefined);
    Object.assign(state,original);
  }
  equipped.jewel='another';
  assert.equal(api.snapshot().beforeAutoEquip,undefined);
});

test('only matched native star, sacrament and relic drops explain exact collection revisions',t=>{
  const {state}=setup(t);
  Object.assign(state,{units:{v:{id:'v',position:1,constellation:1}},currentEnemy:{id:'v'},
    equipment:{byUnit:{}},challengeProgress:{stages:{}},fever:{},battleMode:'normal',
    battlePhase:'result',battleTimer:0,damageClockSeconds:501,lastBattleDamage:{total:123.2}});
  const api=observe(state,()=>[],null,()=>false,()=>null,()=>8);
  for (const type of ['relic','star','sacrament']) {
    const book=state[type+'s']={revision:2,byUnit:{v:{count:3}}};
    const drop={kind:type,unitId:'v',amount:1,count:3};
    const result={hit:true,type,[type]:drop};
    state.lastBattleDrops={totalDamage:123.2,results:[result]};
    const prior=api.snapshot().progress;
    book.revision++;
    assert.equal(api.snapshot().beforeCollection,prior);
    assert.deepEqual(api.snapshot().collectionDrops,[type]);
    for (const delta of [{amount:2},{kind:'other'},{count:2},{unitId:'b'}]) {
      result[type]={...drop,...delta};
      assert.equal(api.snapshot().beforeCollection,undefined);
    }
    result[type]=drop;
    state.lastBattleDrops.totalDamage++;
    assert.equal(api.snapshot().beforeCollection,undefined);
  }
});

test('the renderer accepts 160-sample gear controls and variants only on supported horizons',async t=>{
  const f=setup(t);
  const owner={equipped:{weapon:'a'},items:['a','b'].map(instanceId=>({
    instanceId,slot:'weapon',ownerUnitId:'x',quality:5
  }))};
  Object.assign(f.state,{units:{x:{id:'x',constellation:1}},equipment:{byUnit:{x:owner}},fever:{}});
  const seen=[];
  const api=observe(f.state,()=>[],null,()=>false,()=>null,()=>1,async(world,seconds,{samples})=>{
    seen.push([world.equipment.byUnit.x.equipped.weapon,seconds,samples]);
    return new Map([['x',100]]);
  },()=>({}),()=>new Map());
  const change={unitId:'x',slot:'weapon',from:'a',to:'b'};
  for (const seconds of [10,30]) for (const gear of [null,change])
    assert.equal((await api.simulation([],160,null,null,seconds,gear)).damage,seconds*100);
  for (const [n,seconds] of [[81,10],[160,60],[161,30]])
    assert.equal(await api.simulation([],n,null,null,seconds,change),null);
  owner.items[1].locked=true;
  assert.equal(await api.simulation([],160,null,null,10,change),null);
  assert.deepEqual(seen,[['a',10,160],['b',10,160],['a',30,160],['b',30,160]]);
  assert.equal(owner.equipped.weapon,'a');
});

test('native gear actions reject protected items, focus changes and stale slot recommendations',t=>{
  const f=setup(t);
  const owner={equipped:{weapon:'a'},items:['a','b'].map(instanceId=>({
    instanceId,slot:'weapon',ownerUnitId:'x',quality:5
  }))};
  Object.assign(f.state,{units:{x:{id:'x',constellation:1}},equipment:{byUnit:{x:owner}},
    challengeProgress:{stages:{}},fever:{charge:10},battlePhase:'result',resultTimer:7,battleTimer:0,
    damageClockSeconds:1});
  const change={unitId:'x',slot:'weapon',from:'a',to:'b'}, calls=[];
  const omit={...change,from:'b',to:'a'}, other={...change,unitId:'y'};
  const bulk={open:true,mode:'best',plan:[omit,other]};
  const args=[f.state,()=>[],null,()=>false,()=>null,()=>1];
  args.length=23;
  const api=observe(...args,bulk,()=>{bulk.open=false;},plan=>{
    calls.push(plan);
    owner.equipped.weapon='b';
    return [plan[0].unitId];
  });
  const guard=api.snapshot();
  owner.items[0].quality=6;
  assert.equal(api.wear({change,guard}),false);
  owner.items[1].quality=6;
  assert.equal(api.wear({change,guard}),false);
  const reviewed={...guard,reviewedSix:true};
  owner.pending={weapon:'b'};
  assert.equal(api.wear({change,guard:reviewed}),false);
  owner.pending=null;
  owner.items[1].locked=true;
  assert.equal(api.wear({change,guard:reviewed}),false);
  owner.items[0].quality=owner.items[1].quality=5;
  owner.items[1].locked=true;
  assert.equal(api.wear({change,guard}),false);
  owner.items[1].locked=false;
  assert.equal(api.wear({change,guard}),true);
  assert.equal(api.wear({change,guard}),false);
  const query=document.querySelector;
  const dialog={checkVisibility:()=>true,closest:k=>k==='#equipment-inventory',classList:{contains:()=>true}};
  document.querySelectorAll=()=>[dialog];
  f.button('#equipment-inventory.is-open');
  f.button('#equipment-inventory [data-focus="bulk-go"]');
  document.querySelector=k=>['#equipment-inventory .eq-total','#eq-bulk-title'].includes(k)?
    (bulk.open?dialog:null):query(k);
  const req={epoch:0,view:'bulk',action:'equip',omit};
  assert.equal(api.click({...req,omit:change}),false);
  assert.equal(api.click(req),true);
  bulk.open=true;
  f.focus();
  assert.equal(api.click(req),false);
  assert.deepEqual(calls,[[change],[other]]);
  assert.equal(f.count(),0);
});

test('inventory capture is opt-in and exposes only alternatives allowed by the native gear guard',t=>{
  const f=setup(t);
  const weapon={slot:'weapon',instanceId:'w',ownerUnitId:'a',quality:5};
  const items=[weapon,...[{}, {quality:6},{locked:true},{legacy:true},{ownerUnitId:'b'}]
    .map((override,i)=>({...weapon,...override,instanceId:'w'+i}))];
  const owner={items,equipped:{weapon:'w'}};
  Object.assign(f.state,{units:{a:{id:'a',constellation:1,position:0}},fever:{},room:{},
    achievements:{},equipment:{byUnit:{a:owner}}});
  const api=observe(f.state,()=>[],null,()=>false,null,null,null,()=>({}),()=>new Map());
  assert.equal(api.combatSnapshot().pool,undefined);
  const snapshot=api.combatSnapshot(true);
  assert.deepEqual(snapshot.pool.a.map(i=>i.instanceId),['w0']);
  assert.deepEqual(snapshot.world.equipment.byUnit.a.items,[weapon]);
  weapon.quality=6;
  assert.deepEqual(api.combatSnapshot(true).pool.a.map(i=>i.instanceId),['w1']);
  owner.pending={weapon:'w0'};
  assert.deepEqual(api.combatSnapshot(true).pool.a,[]);
  owner.pending=null;
  weapon.quality=items[2].quality=7;
  assert.deepEqual(api.combatSnapshot(true).pool.a,[]);
  f.focus();
  assert.equal(api.combatSnapshot(true),null);
});

test('accept a copied timer only during the same uninterrupted settlement',t=>{
  const f=setup(t);
  Object.assign(f.state,{traitClockMs:200,battlePhase:'result',fever:{}});
  const api=observe(f.state,()=>[],null,()=>false);
  const stamp={clock:200,epoch:0};
  assert.ok(api.sameClock(stamp));
  assert.ok(!api.sameClock({...stamp,clock:100}));
  f.state.fever.battles=1;
  assert.ok(!api.sameClock(stamp));
  f.state.fever.battles=0;
  f.listeners.blur();
  f.lock.idleAt=0;
  assert.ok(!api.sameClock(stamp));
});

test('the projected end stays stable across a floating-point half-decisecond boundary',t=>{
  const {state}=setup(t);
  Object.assign(state,{units:{},equipment:{byUnit:{}},challengeProgress:{stages:{}},fever:{},
    damageClockSeconds:0,battleTimer:10,battlePhase:'battle'});
  const api=observe(state,()=>[],null,()=>false,()=>null,()=>1);
  const tracker=new RoundTracker();
  const old=new Set(), keys=new Set();
  for (let i=0;i<129603;i++) state.damageClockSeconds+=1/60;
  for (let i=0;i<600;i++) {
    old.add(Math.round((state.damageClockSeconds+state.battleTimer)*10));
    const s=api.snapshot();
    keys.add(s.endTick);
    tracker.observe(s);
    state.damageClockSeconds+=1/60;
    state.battleTimer=Math.max(0,state.battleTimer-1/60);
  }
  assert.deepEqual([...old],[21700,21701]);
  assert.deepEqual([...keys],[21701]);
  Object.assign(state,{battlePhase:'result',lastBattleDamage:{total:100},battleTimer:0});
  assert.equal(tracker.observe(api.snapshot()).event,'round');
  assert.equal(tracker.observe(api.snapshot()),undefined);
});

test('reject the pending click if focus changes between decision and execution', t => {
  const f = setup(t);
  f.button('.fever-gauge.is-ready');
  const req = {view:'home',action:'fever',epoch:0};
  f.listeners.focus();
  f.listeners.blur();
  assert.equal(f.click(req),false);
  f.lock.idleAt = 0;
  assert.equal(f.click(req),false);
  f.focus();
  assert.equal(f.click({...req,epoch:f.lock.epoch}),false);
  assert.equal(f.count(),0);
});

test('swap is limited to two matching positions during a normal result, outside player control', t => {
  const a = { id:'a',position:0,constellation:1 }, b = { id:'b',position:1,constellation:1 };
  let calls = 0;
  const f = setup(t, () => { calls++; [a.position,b.position] = [b.position,a.position]; });
  Object.assign(f.state,{units:{a,b},battlePhase:'battle',fever:{battles:0}});
  const input = {pair:[{id:'a',pos:0},{id:'b',pos:1}],epoch:0};
  assert.equal(f.swap(input),false);
  f.state.battlePhase = 'result';
  f.focus();
  assert.equal(f.swap(input),false);
  globalThis.document.hasFocus = () => false;
  assert.equal(f.swap(input),true);
  assert.equal(f.swap(input),false);
  assert.equal(calls,1);
});

test('both variants of offline results can be dismissed', t => {
  const f = setup(t);
  f.button('#offline-star-chart.is-open');
  const req = {view:'welcome',action:'collect',epoch:0};
  assert.equal(f.click(req),false);
  f.button('#offline-star-chart .osc-cta');
  assert.equal(f.click(req),true);
  f.button('#offline-star-chart .osc-continue');
  assert.equal(f.click(req),true);
  assert.equal(f.count(),2);
});

test('a group swap rechecks the settlement and build inside the renderer', t=>{
  const f=setup(t);
  const a={id:'a',position:0,constellation:1},b={id:'b',position:1,constellation:1};
  Object.assign(f.state,{units:{a,b},battlePhase:'result',battleTimer:0,resultTimer:9,
    damageClockSeconds:30,fever:{},equipment:{byUnit:{}},challengeProgress:{stages:{}}});
  const api=observe(f.state,()=>[],null,()=>false,()=>null,()=>1,null,null,null,
    ()=>{[a.position,b.position]=[b.position,a.position];});
  const request={pair:[{id:'a',pos:0},{id:'b',pos:1}],epoch:0,guard:api.snapshot()};
  f.state.resultTimer=0.5;
  assert.equal(api.swap(request),false);
  f.state.resultTimer=9;
  a.constellation=2;
  assert.equal(api.swap(request),false);
  a.constellation=1;
  assert.equal(api.swap(request),true);
});

test('new achievement or sacrament invalidates samples, changing achievement counters does not',t=>{
  const {state}=setup(t);
  Object.assign(state,{units:{},equipment:{byUnit:{}},challengeProgress:{stages:{}},fever:{},
    achievements:{earned:{a:true,b:true},facts:{}},sacraments:{revision:1}});
  const api=observe(state,()=>[],null,()=>false,()=>null,()=>1);
  const base=api.snapshot().progress;
  state.achievements.facts.damage=200;
  state.achievements.earned={b:true,a:true};
  assert.equal(api.snapshot().progress,base);
  state.achievements.earned.c={earnedAt:1};
  const changed=api.snapshot().progress;
  assert.notEqual(changed,base);
  state.sacraments.revision++;
  assert.notEqual(api.snapshot().progress,changed);
});

test('a level achievement requires a matching native settlement and a newly crossed level',t=>{
  const {state}=setup(t);
  const unit={id:'v',position:0,constellation:249};
  const drops={defeated:true,totalDamage:123.2,constellationBefore:249,constellationAfter:250};
  Object.assign(state,{units:{v:unit},currentEnemy:{id:'v'},achievements:{earned:{}},
    equipment:{byUnit:{}},challengeProgress:{stages:{}},fever:{},battleMode:'normal',
    battlePhase:'result',battleTimer:0,damageClockSeconds:501,lastBattleDamage:{total:123.2},lastBattleDrops:drops});
  const api=observe(state,()=>[],null,()=>false,()=>null,()=>8);
  const previous=api.snapshot().progress;
  assert.equal(api.snapshot().levelReward,undefined);
  unit.constellation=250;
  state.achievements.earned.ACH_UNIT_LEVEL_250={source:'game'};
  assert.deepEqual(api.snapshot().levelReward,{id:'v',before:249,after:250,milestone:'ACH_UNIT_LEVEL_250'});
  assert.equal(api.snapshot().beforeMilestone,previous);
  for (const change of [{totalDamage:124},{constellationBefore:250},{constellationAfter:251},{defeated:false}]) {
    state.lastBattleDrops={...drops,...change};
    assert.equal(api.snapshot().levelReward,undefined);
  }
  state.lastBattleDrops=drops;
  state.achievements.earned.ACH_UNIT_LEVEL_250.source='migrated';
  assert.equal(api.snapshot().beforeMilestone,undefined);
  assert.deepEqual(api.snapshot().levelReward,{id:'v',before:249,after:250});
});

test('require independent solo gains and a matching live guard for a below-median attempt',t=>{
  const f=setup(t);
  Object.assign(f.state,{units:{a:{id:'a',position:1,constellation:5,element:'fire'}},equipment:{byUnit:{}},
    satellite:{byUnit:{a:{best:8,equipped:8}}},challengeProgress:{stages:{}},fever:{charge:1},
    battlePhase:'result',resultTimer:8,battleTimer:0,damageClockSeconds:200});
  let starts=0,reach=90;
  const api=observe(f.state,()=>[],null,()=>false,()=>null,()=>1,null,()=>({}),null,null,
    ()=>reach,()=>({defeated:8}),tier=>({total:100,damage:tier===8?1:1.1}),()=>{starts++;return true;});
  const {formation,equipped,progress,endTick,epoch,ranks}=api.snapshot();
  const req={action:'solo',view:'home',value:'a',epoch,guard:{formation,equipped,progress,endTick}};
  const chance={samples:1024,seedStart:512,halves:[160,180],share:0.6,need:100,step:(1.1-1)/2};
  const prediction={id:'a',best:8,tier:9,predicted:90,gain:160/512*.6*chance.step,chance,epoch,rank:ranks.a};
  assert.equal(api.click(req),false);
  for (const change of [{halves:[220,90]},{samples:512},{seedStart:0},{step:0.02},{need:102}])
    assert.equal(api.click({...req,prediction:{...prediction,chance:{...chance,...change}}}),false);
  assert.equal(api.click({...req,prediction,guard:{...req.guard,endTick:1}}),false);
  reach++;
  assert.equal(api.click({...req,prediction}),false);
  reach--;
  assert.equal(api.click({...req,prediction}),true);
  f.focus();
  assert.equal(api.click({...req,prediction}),false);
  assert.equal(starts,1);
});

test('attach solo evidence only when forecast inputs survive the entire native simulation',async t=>{
  const f=setup(t);
  const unit={id:'a',position:1,constellation:2,element:'water',favoriteSeconds:59};
  Object.assign(f.state,{units:{a:unit},equipment:{byUnit:{}},satellite:{byUnit:{a:{best:1,equipped:1}}},
    challengeProgress:{stages:{}},fever:{charge:1},battlePhase:'battle',room:{},achievements:{earned:{}}});
  let advance=false;
  const estimate=async()=>{
    if (advance==='settlement') {
      unit.constellation++;
      f.state.itemInventory={attack_up:50};
    } else if (advance==='lost') f.state.skillRun={};
    else if (advance) unit.favoriteSeconds++;
    return new Map([['a',50]]);
  };
  const api=observe(f.state,()=>[],null,()=>false,()=>null,()=>1,estimate,()=>({}),()=>new Map(),null,
    ()=>90,()=>({defeated:1}),()=>({total:100,damage:1}),()=>assert.fail());
  const stable=await api.forecast();
  assert.equal(stable.snapshot.world.units.a.favoriteSeconds,59);
  assert.deepEqual(stable.dps,{a:50});
  advance=true;
  const changed=await api.forecast();
  assert.equal(changed.damage,1500);
  assert.equal(changed.watch.length,1);
  assert.equal(changed.snapshot,undefined);
  assert.equal(changed.dps,undefined);
  assert.deepEqual(changed.drift,['favoriteSeconds']);
  assert.equal(stable.drift,undefined);
  advance='settlement';
  const crossed=await api.forecast();
  assert.deepEqual(crossed.drift,['constellation','itemInventory']);
  assert.equal(crossed.snapshot,undefined);
  advance='lost';
  const lost=await api.forecast();
  assert.deepEqual(lost.drift,['unavailable']);
  assert.equal(lost.snapshot,undefined);
});

test('major single-step solo promotions have no direct fallback above the native threshold',async t=>{
  const f=setup(t);
  const unit={id:'a',position:1,constellation:2,element:'water'};
  const entry={best:1,equipped:1};
  Object.assign(f.state,{units:{a:unit},equipment:{byUnit:{}},satellite:{byUnit:{a:entry}},
    challengeProgress:{stages:{}},fever:{charge:1},battlePhase:'battle',room:{},achievements:{earned:{}}});
  let tier=2;
  const api=observe(f.state,()=>[],null,()=>false,()=>null,()=>1,async()=>new Map([['a',50]]),
    ()=>({}),()=>new Map(),null,()=>105,()=>({defeated:tier}),
    n=>({total:100,damage:n/10}),()=>assert.fail());
  const first=await api.forecast();
  assert.deepEqual(first.watch,[{id:'a',best:1,predicted:105}]);
  assert.deepEqual(first.candidates,[]);
  const retry=await api.forecast({a:{at:123,best:1}});
  assert.deepEqual(retry.watch,[{...first.watch[0],retryAt:123}]);
  assert.deepEqual(retry.candidates,[]);
  tier=3;
  const multi=await api.forecast();
  assert.equal(multi.watch,undefined);
  assert.equal(multi.candidates[0].tier,3);
  entry.best=entry.equipped=0;
  tier=1;
  assert.equal((await api.forecast()).candidates[0].tier,1);
});

test('settlement capture preserves the delayed signature queue separately without asset paths',t=>{
  const f=setup(t);
  const effect={sourceId:'b',type:'attack_mult',layer:'echo',value:1.5,durationMs:3000};
  const unit={id:'a',position:1,constellation:2,element:'water',atkGauge:.2,
    activeBuffs:[{type:'speed_mult',sourceFileUrl:'private'}],
    comingBuffs:[{at:2700,buff:{...effect,sourceFileUrl:'private'}}]};
  Object.assign(f.state,{units:{a:unit},equipment:{byUnit:{}},traitClockMs:1400,damageClockSeconds:10,
    fever:{charge:1},battlePhase:'result',room:{},achievements:{earned:{}}});
  const api=observe(f.state,()=>[],null,()=>false,()=>null,()=>1,null,()=>({}),()=>new Map());
  const {dynamic}=api.carrySnapshot();
  assert.deepEqual(dynamic.a.activeBuffs,[{type:'speed_mult'}]);
  assert.deepEqual(dynamic.a.comingBuffs,[{at:2700,buff:effect}]);
  dynamic.a.comingBuffs[0].buff.value=7;
  assert.equal(unit.comingBuffs[0].buff.value,1.5);
  assert.equal(unit.comingBuffs[0].buff.sourceFileUrl,'private');
  unit.comingBuffs=null;
  assert.equal(api.carrySnapshot().dynamic.a.comingBuffs,undefined);
  f.focus();
  assert.equal(api.carrySnapshot(),null);
});

test('direct post-ending launches cannot repeat the story or a completed reward stage',t=>{
  const f=setup(t);
  const hp=[5e12,15e12,30e12,60e12,125e12,250e12,500e12,1e15,2e15];
  const stages=Array.from({length:20},(_,i)=>({clearCount:i<11?1:0,bestDamage:0}));
  Object.assign(f.state,{units:{},equipment:{byUnit:{}},challengeProgress:{stages},
    fever:{charge:10},battlePhase:'result',resultTimer:7,battleTimer:0,damageClockSeconds:10});
  f.button('#challenge-button');
  let next=12,calls=0;
  const args=[f.state,()=>[],null,()=>false,id=>({id,hp:hp[id-12]}),()=>next];
  args.length=26;
  const api=observe(...args,id=>{
    calls++;
    Object.assign(f.state,{battleMode:'challenge',challengeRun:{stage:{id}}});
    return true;
  });
  for (const value of [12,13,14,15,16,17,18,19,20]) {
    next=value;
    const request=directChallenge({action:'challenge',view:'home',epoch:0,value,advance:true},api.snapshot());
    for (const diff of [{advance:false},{value:11},{value:21},{value:11,advance:false},{epoch:9}])
      assert.equal(api.click({...request,...diff}),false);
    f.state.endingState.pendingVictory={};
    assert.equal(api.click(request),false);
    f.state.endingState.pendingVictory=null;
    stages[value-2].clearCount=0;
    assert.equal(api.click(request),false);
    stages[value-2].clearCount=1;
    assert.equal(api.click(request),true);
    f.state.battleMode='normal';
    stages[value-1].clearCount=1;
    assert.equal(api.click(request),false);
    assert.equal(api.click({...request,advance:false}),false);
  }
  assert.equal(calls,9);
});

test('recheck the selected owners and focus on the 1.1.3 best gear screen',t=>{
  const f=setup(t);
  Object.assign(f.state,{units:{x:{id:'x',constellation:1},y:{id:'y',constellation:1}},
    equipment:{byUnit:{}},challengeProgress:{stages:{}},fever:{charge:10},battlePhase:'result',
    resultTimer:7,battleTimer:0,damageClockSeconds:1});
  const checked={x:'true',y:'false'};
  const panel={checkVisibility:()=>true,closest:key=>key==='#equipment-inventory',
    querySelector:()=>({textContent:Object.values(checked).filter(c=>c==='true').length+' / 2'}),
    querySelectorAll:k=>k==='button.bgs-row'?Object.keys(checked).map(unit=>({
      dataset:{unit},getAttribute:()=>checked[unit]})):[]};
  const old=document.querySelector;
  f.button('#equipment-inventory.is-open');
  f.button('#equipment-inventory .bgs [data-focus="best-go"]');
  f.button('#equipment-inventory .bgs [data-focus="best-back"]');
  document.querySelector=k=>k==='#equipment-inventory .bgs[role="dialog"]'?panel:old(k);
  document.querySelectorAll=k=>k.startsWith('dialog[')?[panel]:[];
  const api=observe(f.state,()=>[],null,()=>false,()=>null,()=>1);
  const s=api.snapshot();
  assert.equal(s.view,'bulk');
  assert.equal(s.bulkReady,true);
  assert.deepEqual(s.bestUnits,['x']);
  const p=new Policy();
  p.job={type:'gear',opened:true,since:0,epoch:0};
  const req=p.decide(s,1000);
  assert.equal(req.action,'equip');
  assert.equal(api.click({...req,bestUnits:undefined}),false);
  assert.equal(api.click({...req,omit:{unitId:'x'}}),false);
  checked.y='true';
  assert.equal(api.click(req),false);
  checked.x='false';
  assert.equal(api.click(req),false);
  checked.y='false';
  assert.equal(p.decide(api.snapshot(),1500).action,'cancel');
  checked.x='true';
  assert.equal(api.click(req),true);
  f.focus();
  assert.equal(api.click(req),false);
  assert.equal(f.count(),1);
});

test('skip both protected gear rows and confirm only a complete remaining selection',t=>{
  const f=setup(t);
  Object.assign(f.state,{units:{x:{id:'x',constellation:1},y:{id:'y',constellation:1}},
    equipment:{byUnit:{}},challengeProgress:{stages:{}},fever:{charge:10},battlePhase:'result',
    resultTimer:7,battleTimer:0,damageClockSeconds:1});
  let extra=0,mode,signature='false';
  const rows=['x','y','x'].map(unit=>({
    dataset:{unit},checkVisibility:()=>true,closest:()=>null,checked:'true',
    getAttribute(){return this.checked;},click(){
      assert.ok(this.dataset.unit==='x' || (mode==='pair' && this.dataset.unit==='z'));
      if(mode!=='stuck')this.checked='false';
      if(mode==='focus')f.focus();
      if(mode==='drift')rows[1].checked='false';
    }
  }));
  const pick={querySelector:k=>({getAttribute:()=>k==='.is-swap'?signature:'true'})};
  const panel={checkVisibility:()=>true,closest:key=>key==='#equipment-inventory',
    querySelector:()=>({textContent:rows.filter(r=>r.checked==='true').length+' / '+(rows.length+extra)}),
    querySelectorAll:k=>k==='button.bgs-row'?rows:[pick]};
  const old=document.querySelector;
  f.button('#equipment-inventory.is-open');
  f.button('#equipment-inventory .bgs [data-focus="best-go"]');
  document.querySelector=k=>k==='#equipment-inventory .bgs[role="dialog"]'?panel:old(k);
  document.querySelectorAll=k=>k.startsWith('dialog[')?[panel]:[];
  const api=observe(f.state,()=>[],null,()=>false,()=>null,()=>1);
  const req={action:'equip',view:'bulk',epoch:0,bestUnits:['x','y','x'],omitOwner:'x'};
  extra=1;
  const p=new Policy();
  p.job={type:'gear',opened:true,since:0,epoch:0};
  assert.equal(api.snapshot().bestUnits,null);
  assert.equal(p.decide(api.snapshot(),2000),undefined);
  assert.equal(p.decide(api.snapshot(),9100).action,'cancel');
  assert.equal(api.click(req),false);
  extra=0;
  signature='true';
  assert.equal(api.click(req),false);
  signature='false';
  assert.equal(api.click({...req,epoch:1}),false);
  assert.equal(api.click({...req,omitOwner:'z'}),false);
  assert.ok(rows.every(r=>r.checked==='true'));
  mode='pair';
  f.state.units.z={id:'z',constellation:1};
  rows.push({...rows[0],dataset:{unit:'z'}});
  const paired={...req,bestUnits:['x','y','x','z'],omitPartner:'z'};
  assert.equal(api.click({...paired,omitPartner:'x'}),false);
  assert.equal(api.click({...paired,omitPartner:'absent'}),false);
  assert.equal(api.click({...paired,omitOwner:undefined}),false);
  assert.equal(api.click(paired),true);
  assert.deepEqual(api.snapshot().bestUnits,['y']);
  rows.pop();
  for (const row of rows) row.checked='true';
  mode=undefined;
  f.state.units.x.constellation=0;
  const active=p.decide(api.snapshot(),9200);
  assert.deepEqual(active.omitInactive,['x','x']);
  assert.equal(api.click(req),false);
  assert.equal(api.click({...active,omitInactive:['x']}),false);
  f.state.units.y.constellation=0;
  assert.equal(p.decide(api.snapshot(),9300).action,'cancel');
  assert.equal(api.click(active),false);
  f.state.units.y.constellation=1;
  f.state.units.x.constellation=1;
  assert.equal(api.click(active),false);
  f.state.units.x.constellation=0;
  assert.equal(api.click(active),true);
  assert.deepEqual(api.snapshot().bestUnits,['y']);
  f.state.units.x.constellation=1;
  for(mode of ['stuck','drift','ok','focus']){
    for(const row of rows)row.checked='true';
    assert.equal(api.click(req),mode==='ok');
    if (mode==='ok')assert.deepEqual(api.snapshot().bestUnits,['y']);
    if (mode==='focus')assert.equal(rows[2].checked,'true');
  }
  assert.equal(f.count(),3);
});

test('critical samples look one doubling ahead on the leader without exceeding the stat cap',t=>{
  const {state,lock}=setup(t);
  const a={id:'a',constellation:1,position:1,element:'water',baseCritRate:20,
    permanentItemUses:{crit_rate_up:0}};
  Object.assign(state,{battlePhase:'result',damageClockSeconds:10,battleTimer:0,resultTimer:8,
    fever:{},units:{a},equipment:{byUnit:{}},itemInventory:{crit_rate_up:288},
    lastBattleDamage:{byUnit:{a:100},total:100},challengeProgress:{stages:{}}});
  const priced=[];
  const getBase=u=>{
    const n=u.permanentItemUses.crit_rate_up;
    if(n) priced.push(n);
    return {critRate:u.baseCritRate+n/50,critMult:5};
  };
  const api=observe(state,()=>[],null,()=>false,()=>null,()=>1,null,getBase,
    null,null,null,null,null,null,null,s=>s);
  lock.idleAt=0;
  const series=api.snapshot().rateCurves.a;
  assert.equal(series.primary.length,8);
  assert.equal(series.midpoints.length,7);
  assert.equal(series.tails[0].amount,289);
  assert.equal(series.tails.at(-1).amount,335);
  const tailPoints=series.tails.flatMap(({amount:n})=>[Math.floor(n/4),2*Math.floor(n/4),n]);
  assert.deepEqual(priced.filter(n=>n>=3),[...new Set([...tailPoints,3,6,12,24,48,96,192,384,9,18,36,72,144,288,576,
    15,30,60,120,240,480,21,42,84,168,336])]);
  assert.equal(series.lower.length,6);
  assert.equal(series.upper.length,5);
  const preview=(amount,epoch=lock.epoch)=>api.snapshot({amount,epoch}).rateCurves.a.tails;
  assert.equal(preview(50).at(-1).amount,338);
  assert.equal(preview(85).length,series.tails.length+1);
  // 384 is already on the doubling curve. Ignore stale, duplicate,
  // fractional and beyond-horizon points even for the primary unit.
  for (const amount of [48,96,85.5,289,Infinity]) assert.deepEqual(preview(amount),series.tails);
  assert.deepEqual(preview(85,lock.epoch+1),series.tails);
  assert.equal(state.itemInventory.crit_rate_up,288);
  state.lastBattleDamage.byUnit.a=89;
  assert.equal(api.snapshot().rateCurves.a.midpoints.length,6);
  assert.equal(api.snapshot().rateCurves.a.lower,undefined);
  state.lastBattleDamage.byUnit.a=100;
  assert.equal(a.permanentItemUses.crit_rate_up,0);
  a.baseCritRate=96;
  assert.equal(api.snapshot().rateCurves.a.midpoints.length,5);
  state.itemInventory.crit_rate_up=12;
  assert.equal(api.snapshot().rateCurves.a.primary.length,5);
  for(const stock of [4,7,11,13,23,25,33,35,37,47]) {
    state.itemInventory.crit_rate_up=stock;
    priced.length=0;
    const {tails,primary}=api.snapshot().rateCurves.a;
    const expected=Array.from({length:48-stock},(_,i)=>i+stock).filter(n=>n%12);
    assert.deepEqual(tails.map(t=>t.amount),expected);
    const points=expected.flatMap(n=>[Math.floor(n/4),2*Math.floor(n/4),n]);
    const standard=[3,6,12,24,48];
    const extra=[9,18,36];
    assert.deepEqual(priced.filter(n=>n>1),[...new Set([...points,...standard,...extra])].filter(n=>n>1));
    assert.equal(primary?.length,standard.length || undefined);
    assert.equal(a.permanentItemUses.crit_rate_up,0);
  }
  state.itemInventory.crit_rate_up=11;
  a.baseCritRate=99.8;
  assert.deepEqual(api.snapshot().rateCurves.a.tails.map(t=>t.amount),[10]);
  assert.deepEqual(preview(96).map(t=>t.amount),[10]);
  a.baseCritRate=99.94;
  assert.equal(api.snapshot().rateCurves.a,undefined);
  a.baseCritRate=96;
  state.itemInventory.crit_rate_up=3;
  assert.equal(api.snapshot().rateCurves.a.tails.length,41);
  delete state.itemInventory.crit_rate_up;
  assert.equal(api.snapshot().rateCurves.a.tails.at(-1).amount,47);
  assert.equal(state.itemInventory.crit_rate_up,undefined);
});

test('an elixir control and its panels keep opening favorite minutes even as the live room ticks',async t=>{
  const {state}=setup(t);
  const a={id:'a',constellation:1,position:1,favoriteSeconds:153660,permanentItemUses:{}};
  const b={id:'b',constellation:1,position:2,favoriteSeconds:0,permanentItemUses:{}};
  Object.assign(state,{units:{a,b},fever:{},itemInventory:{attack_up:4}});
  const read=u=>({attack:1+(u.permanentItemUses.attack_up??0)});
  const score=(world,helpers)=>world.units.a.favoriteSeconds+world.units.b.favoriteSeconds+
    helpers.getBaseStats(world.units.b).attack;
  const estimator=async(world,seconds,options,helpers)=>{
    a.favoriteSeconds+=60;
    b.favoriteSeconds+=60;
    return new Map([['a',score(world,helpers)]]);
  };
  const factory=(world,seconds,helpers)=>(positions,n,dealt)=>({
    *steps(){dealt.set('a',(dealt.get('a')??0)+score(world,helpers)*seconds);}
  });
  const api=observe(state,()=>[],null,()=>false,null,null,estimator,read,()=>({}),...Array(22).fill(null),factory);
  const opening={a:153660};
  const plan={id:'b',item:'attack_up',amount:3};
  const project=(dose,panels=false,times=opening)=>api.simulation([],40,dose,null,30,null,null,panels,times);
  const base=await project(null);
  assert.equal(base.damage,153661*30);
  assert.equal((await project(plan)).damage,base.damage+90);
  const panels=await project(plan,true);
  assert.equal(panels.damage,base.damage+90);
  assert.equal(panels.screen,base.damage+90);
  assert.deepEqual([a.favoriteSeconds,b.favoriteSeconds],[153780,120]);
  assert.deepEqual(b.permanentItemUses,{});
  for (const bad of [{a:-1},{a:999999},{unknown:1},{b:NaN},[]])
    assert.equal(await project(plan,false,bad),null);
});

test('abort a quote after a native result expires even if the same game clock returns to settlement',async t=>{
  const {state}=setup(t);
  Object.assign(state,{units:{a:{id:'a',position:1,constellation:1,permanentItemUses:{}}},
    itemInventory:{attack_up:5},fever:{},battlePhase:'result',resultTimer:5,battleTimer:0,damageClockSeconds:50});
  let during=()=>{},calls=0;
  const estimator=async(world,seconds,opts,helpers,task)=>{
    calls++;
    during();
    if(task.cancelled()) return;
    return new Map([['a',7]]);
  };
  const api=observe(state,()=>[],null,()=>false,null,null,estimator,()=>({}),()=>({}));
  const plan={item:'attack_up',id:'a',amount:3};
  const run=()=>api.simulation([],40,plan,null,30,null,null,false,{},500);
  assert.equal((await run()).damage,210);
  during=()=>{state.resultTimer=1.1;};
  assert.equal(await run(),null);
  assert.equal(await run(),null);
  assert.equal(calls,2);
  state.resultTimer=9;
  state.battlePhase='battle';
  assert.equal(await run(),null);
  state.battlePhase='result';
  state.damageClockSeconds=60;
  assert.equal(await run(),null);
  assert.equal(calls,2);
  assert.equal((await api.simulation()).damage,210);
});

test('replay 2, 2 and 4 new critical bottles at settlement with the real interval sampler',async t=>{
  const {state,lock}=setup(t);
  let now=900000;
  t.mock.method(Date,'now',()=>now+5000);
  const items={crit_rate_up:8,attack_up:0,crit_mult_up:0,speed_up:0};
  const uses={crit_rate_up:100};
  const a={id:'a',constellation:1,position:1,element:'water',permanentItemUses:uses};
  Object.assign(state,{damageClockSeconds:10,fever:{},units:{a},equipment:{byUnit:{}},itemInventory:items,
    lastBattleDamage:{byUnit:{a:990,b:10},total:1000},challengeProgress:{stages:{}}});
  const base=u=>({critRate:10+u.permanentItemUses.crit_rate_up/50,critMult:2.5});
  const observed=observe(state,()=>[],null,()=>false,()=>null,()=>1,null,base,
    null,null,null,null,null,null,null,s=>s);
  lock.idleAt=0;
  const d=new Dosing(),receipts=[];
  const s={view:'home',mode:'normal',phase:'result',resultLeft:9,invites:[],fever:{},items,
    endTick:0,epoch:1,levels:1,progress:1,contributions:{a:990,b:10},critReturns:{a:.0002,b:.00001}};
  const api={canDose:true,read:async()=>s,simulate:async(_,n,p)=>({epoch:1,
    damage:3000000+(p?.amount||0)*(p?.id==='a'?700:10),
    units:[{id:'a',uses,base:base(a),dps:99000},{id:'b',uses,base:base(a),dps:1000}]}),
    dose:async p=>{
      assert.equal(p.stock,items.crit_rate_up);
      assert.equal(p.amount,p.stock);
      if (p.amount>3) assert.ok(confirmedRateBatch(p));
      receipts.push([s.endTick/100,p.amount]);
      uses.crit_rate_up+=p.amount;
      items.crit_rate_up-=p.amount;
      return {verified:true,before:{stock:p.stock},after:{stock:0,used:uses.crit_rate_up},progress:++s.progress};
    }};
  d.track(s,7,now);
  for(let tick=1;tick<=17;tick++) {
    now+=20000;
    s.endTick+=100;
    for (const i of [1,2,3,4]) {
      Object.assign(state,{battlePhase:'battle',battleTimer:10-2*i,totalDamage:i*200,
        battleDamageByUnit:{a:{damage:i*200}}});
      d.record({...s,phase:'battle',battleLeft:10-2*i,rateWindow:observed.snapshot().rateWindow});
    }
    items.crit_rate_up+=({2:2,10:2,16:4})[tick]??0;
    Object.assign(state,{battlePhase:'result',battleTimer:0,resultTimer:9});
    d.track(s,7,now);
    d.record({...s,rateCurves:observed.snapshot().rateCurves},{event:'round',endTick:s.endTick,damage:1000});
    await d.attempt(api,s,now);
  }
  assert.deepEqual(receipts,[[3,10],[10,2],[16,4]]);
  assert.equal(items.crit_rate_up,0);
});

test('price exact permanent room for three rivals and reject an outdated fill even when it still fits',t=>{
  const {state,lock}=setup(t);
  const item='crit_rate_up',units={};
  for(const [i,id] of ['a','b','c','d'].entries())
    units[id]={id,constellation:1,position:i+1,element:'water',baseCritRate:10,
      permanentItemUses:{[item]:[4500,3948,100,200][i]}};
  Object.assign(state,{battlePhase:'result',damageClockSeconds:10,battleTimer:0,resultTimer:8,fever:{},
    units,equipment:{byUnit:{}},itemInventory:{[item]:4959},
    lastBattleDamage:{byUnit:{a:990,b:8,c:1,d:1},total:1000},challengeProgress:{stages:{}}});
  const base=u=>({critRate:u.baseCritRate+u.permanentItemUses[item]/50,critMult:3});
  const api=observe(state,()=>[],null,()=>false,()=>null,()=>1,null,base,null,null,null,null,null,null,
    (id,key,n)=>{state.itemInventory[key]-=n;units[id].permanentItemUses[key]+=n;return true;},stats=>stats);
  lock.idleAt=0;
  const s=api.snapshot(),edges=s.rateEdges[552];
  assert.deepEqual(Object.keys(edges),['b','c','d']);
  assert.ok(Object.values(edges).every(n=>n>0));
  const capped={id:'a',rate:100,native:[3000000,2970000,24000],rounds:Array(3).fill([1000,990,8])};
  const expectedGain=Math.round(24000*(3*edges.b/3));
  const trials=['b','c','d'].map(id=>{
    const gain=id==='b'?expectedGain:1;
    return {id,amount:552,gain,screen:gain,expectedGain:gain};
  });
  const curve={trials,intervals:Array(3).fill(edges.b),perUnit:true,toRoom:552,capped};
  const plan={...s,...trials[0],item,stock:4959,used:3948,observedShare:.008,share:.008,curve};
  assert.ok(confirmedRateBatch(plan));
  units.b.baseCritRate=9;
  assert.equal(api.dose(plan),null);
  assert.equal(state.itemInventory[item],4959);
  units.b.baseCritRate=10;
  assert.equal(api.dose(plan).verified,true);
  assert.equal(state.itemInventory[item],4407);
  assert.equal(api.snapshot().rateEdges?.[552],undefined);
});

test('only a permanently capped carry can leave the critical denominator, never the absolute damage',t=>{
  const {state,lock}=setup(t);
  const a={id:'a',constellation:1,position:1,element:'water',baseCritRate:10,permanentItemUses:{crit_rate_up:4500}};
  const b={...a,id:'b',position:2,permanentItemUses:{crit_rate_up:100}};
  Object.assign(state,{battlePhase:'result',damageClockSeconds:10,battleTimer:0,resultTimer:8,fever:{},
    units:{a,b},equipment:{byUnit:{}},itemInventory:{crit_rate_up:24},
    lastBattleDamage:{byUnit:{a:990,b:9,c:1},total:1000},challengeProgress:{stages:{}}});
  const base=u=>({critRate:u.baseCritRate+u.permanentItemUses.crit_rate_up/50,critMult:3});
  let calls=0;
  const api=observe(state,()=>[],null,()=>false,()=>null,()=>1,null,base,null,null,null,null,null,null,
    (id,item,n)=>{calls++;state.itemInventory[item]-=n;state.units[id].permanentItemUses[item]+=n;return true;},
    stats=>stats);
  lock.idleAt=0;
  const s=api.snapshot();
  assert.equal(s.rateCapped,'a');
  assert.equal(s.contributions.a,990);
  assert.equal(s.rateCurves.b.primary.length,5);
  assert.equal(s.rateCurves.a,undefined);
  assert.deepEqual(s.rateRooms.b,{room:4400,rate:12});
  state.itemInventory.crit_rate_up=5727;
  state.lastBattleDamage.byUnit.b=.0001;
  const thin=api.snapshot().rateCurves.b;
  assert.equal(thin.length,10);
  assert.ok(thin[9]>thin[8]);
  state.itemInventory.crit_rate_up=767;
  assert.ok(api.snapshot().rateCurves.b.stack.gain>thin[7]);
  state.lastBattleDamage.byUnit.b=9;
  state.itemInventory.crit_rate_up=43;
  const quote=api.snapshot().rateCurves.b;
  assert.equal(quote.stack.amount,43);
  assert.ok(quote.stack.gain>quote.primary[3] && quote.stack.gain<quote.primary[4]);
  state.itemInventory.crit_rate_up=24;
  const capped={id:'a',rate:100,native:[3000000,2970000,27000],rounds:Array(3).fill([1000,990,9])};
  const curve={capped,step:6,screen:[60,120,240],gain:[60,120,240],
    intervals:Array(3).fill([3,6,12,24].map(n=>n/2700))};
  const plan={...s,id:'b',item:'crit_rate_up',amount:24,stock:24,used:100,screen:240,gain:240,
    share:.009,observedShare:.009,expectedGain:240,rivalGain:3,curve};
  const guard=Function('return ('+confirmedRateBatch.toString()+')')();
  assert.ok(guard(plan));
  const fullGear={...plan,curve:{...curve,capped:{...capped,room:0,rate:41.68}}};
  assert.ok(guard(fullGear));
  assert.equal(api.dose(fullGear),null);
  assert.equal(guard({...plan,curve:{...curve,capped:{...capped,room:1,rate:41.68}}}),false);
  for (const bad of [{id:'b'},{rate:99.9999},{native:[3000000,2970000,26000]},
    {rounds:capped.rounds.slice(1)},{rounds:[...capped.rounds,null]},
    {rounds:[...capped.rounds,[1000,990,8]]},{rounds:[[1000,1000,9],...capped.rounds]}])
    assert.equal(guard({...plan,curve:{...curve,capped:{...capped,...bad}}}),false);
  for (const diff of [{share:.9},{observedShare:.9},{curve:{...curve,capped:undefined}},{item:'attack_up'}])
    assert.equal(guard({...plan,...diff}),false);
  assert.equal(api.dose({...plan,curve:{...curve,capped:{...capped,id:'other'}}}),null);
  a.baseCritRate=9.98;
  assert.equal(api.snapshot().rateCapped,undefined);
  assert.equal(api.dose(plan),null);
  a.baseCritRate=10;
  assert.ok(api.dose(plan).verified);
  assert.equal(calls,1);
  assert.equal(a.permanentItemUses.crit_rate_up,4500);
});

test('count critical overflow without letting temporary buffs or stale gear set the useful dose',async t=>{
  const {state}=setup(t);
  const a={id:'a',position:0,constellation:1,baseCritRate:15,starMultiplier:1.85,
    permanentItemUses:{crit_rate_up:598},pinBonuses:{critRate:50},activeBuffs:[{extra:100}]};
  Object.assign(state,{battlePhase:'result',damageClockSeconds:10,battleTimer:0,resultTimer:9,
    fever:{},units:{a},equipment:{byUnit:{}},itemInventory:{crit_rate_up:3652},
    lastBattleDamage:{byUnit:{a:100},total:100},challengeProgress:{stages:{}}});
  const base=u=>({critRate:Math.min(100,u.baseCritRate+u.permanentItemUses.crit_rate_up/50),critMult:5});
  const stats=(b,gear,fav,row,buffs,relics,star,achievements,pins)=>{
    const rate=b.critRate*star+pins.critRate+(buffs[0]?.extra||0);
    return {critRate:Math.min(100,rate),critMult:5+Math.min(50,Math.max(0,rate-100))*.025};
  };
  let calls=0;
  const api=observe(state,()=>[],null,()=>false,()=>null,()=>1,async()=>new Map([['a',100]]),base,()=>new Map(),
    null,null,null,null,null,(id,item,n)=>{calls++;state.itemInventory[item]-=n;a.permanentItemUses[item]+=n;return true;},stats);
  const room=async()=>(await api.simulation()).units[0].rateRoom;
  assert.equal(await room(),1355);
  assert.equal(api.snapshot().rateCapped,undefined); // temporary buff alone is insufficient
  a.permanentItemUses.crit_rate_up+=4;
  assert.equal(api.snapshot().rateCapped,undefined); // 100% with further overflow damage
  a.permanentItemUses.crit_rate_up-=4;
  a.permanentItemUses.crit_rate_up+=1354;
  state.itemInventory.crit_rate_up=10;
  assert.equal(await room(),1);
  const plan={...api.snapshot(),id:'a',item:'crit_rate_up',stock:10,amount:1,used:1952};
  assert.equal(api.dose({...plan,amount:2}),null);
  a.starMultiplier=2;
  assert.equal(await room(),0);
  assert.equal(api.snapshot().rateCapped,'a');
  assert.equal(api.dose(plan),null);
  a.starMultiplier=1.85;
  assert.equal(api.dose(plan).verified,true);
  assert.equal(await room(),0);
  a.starMultiplier=1;
  assert.ok(await room()>=9);
  assert.equal(api.snapshot().rateCapped,undefined);
  assert.equal(calls,1);
});

test('only the next generated first clear with the native reward set may start',t=>{
  const f=setup(t);
  const stages=Array.from({length:21},(_,i)=>({clearCount:i<20?1:0,bestDamage:0}));
  Object.assign(f.state,{units:{},equipment:{byUnit:{}},challengeProgress:{stages},
    fever:{charge:10},battlePhase:'result',resultTimer:7,battleTimer:0,damageClockSeconds:10});
  f.button('#challenge-button');
  const rewards=amounts=>Object.entries(amounts).map(([itemId,count])=>({itemId,count}));
  const stage={id:21,hp:4e15,generated:true,
    rewards:rewards({attack_up:50,crit_rate_up:50,crit_mult_up:50,speed_up:13}),
    firstClearRewards:rewards({attack_up:100,crit_mult_up:100,speed_up:100})};
  let changed={},calls=0;
  const args=[f.state,()=>[],null,()=>false,id=>id===21?{...stage,...changed}:null,()=>21];
  args.length=26;
  const api=observe(...args,id=>{
    calls++;
    Object.assign(f.state,{battleMode:'challenge',challengeRun:{stage:{id}}});
    return true;
  });
  const request=directChallenge({action:'challenge',view:'home',epoch:0,value:21,advance:true},api.snapshot());
  for (const diff of [{id:22},{generated:false},{hp:2e15},{firstClearRewards:[]},
    {rewards:stage.rewards.with(3,{itemId:'speed_up',count:12})}]) {
    changed=diff;
    assert.equal(api.click(request),false);
  }
  changed={};
  assert.equal(api.click({...request,advance:false}),false);
  assert.equal(api.click(request),true);
  assert.equal(calls,1);
});

test('stage 20 supply uses only the verified four-item table and a fresh direct launch',t=>{
  const f=setup(t);
  const stages=Object.fromEntries(Array.from({length:22},(_,i)=>[i+1,
    {clearCount:i<21?1:0,cleared:i<21,bestDamage:i<21?3e15:0}]));
  const items={attack_up:0,crit_rate_up:0,crit_mult_up:0,speed_up:0};
  const rewards=Object.keys(items).map(itemId=>({itemId,count:itemId==='speed_up'?13:50}));
  const stage={id:20,hp:2e15,rewards,firstClearRewards:rewards.filter((_,i)=>i!==1)
    .map(({itemId})=>({itemId,count:100}))};
  Object.assign(f.state,{units:{},equipment:{byUnit:{}},challengeProgress:{stages},itemInventory:items,
    fever:{charge:10},battlePhase:'result',resultTimer:7,battleTimer:0,damageClockSeconds:10});
  f.button('#challenge-button');
  let speed=4458;
  const args=[f.state,()=>[],null,()=>false,id=>id===20?stage:null,()=>22,null,u=>({speed,
    critRate:u.baseCritRate+(u.permanentItemUses.crit_rate_up||0)/50})];
  args[15]=(b,gear)=>({critRate:Math.min(100,b.critRate*gear.scale),critMult:Math.min(150,b.critRate*gear.scale)});
  args.length=26;
  const api=observe(...args,id=>{
    Object.assign(f.state,{battleMode:'challenge',challengeRun:{stage:{id}}});
    return true;
  });
  const prediction={id:20,bundle:true,count:50,item:'attack_up',gain:.024};
  f.state.totalPlayTimeSeconds=610;
  const launch=directChallenge({action:'challenge',view:'home',epoch:0,value:20,prediction,
    launchForecast:3.4e16},api.snapshot());
  assert.ok(api.snapshot().supply20);
  Object.assign(items,{attack_up:150,crit_mult_up:150,crit_rate_up:54,speed_up:113});
  const fresh=api.snapshot();
  assert.equal(fresh.stage20Pack,true);
  assert.equal(fresh.supply20,false);
  assert.equal(fresh.supply20Extra,false);
  assert.equal(api.click(launch),false);
  rewards[1].count--;
  assert.equal(api.snapshot().stage20Pack,false);
  rewards[1].count++;
  for (const k of Object.keys(items)) items[k]=0;
  for(const diff of [{value:11},{value:21},{prediction:null},{prediction:{...prediction,gain:.009}},
    {prediction:{...prediction,bundle:false}},{epoch:1},{guard:{}},{advance:true}])
    assert.equal(api.click({...launch,...diff}),false);
  for(const k of Object.keys(items)) {
    items[k]=k==='speed_up'?27:7;
    assert.equal(api.click(launch),false);
    items[k]=0;
  }
  stages[20].cleared=false;
  assert.equal(api.snapshot().stage20Pack,false);
  assert.equal(api.click(launch),false);
  stages[20].cleared=true;
  rewards[3].count--;
  assert.equal(api.click(launch),false);
  rewards[3].count++;
  assert.equal(api.snapshot().lastLaunch,undefined);
  assert.equal(api.click(launch),true);
  assert.equal(f.state.challengeRun.stage.id,20);
  const rebound=observe(...args);
  items.attack_up=50;
  const live=rebound.snapshot();
  assert.equal(live.lastLaunch.items.attack_up,0);
  assert.equal(live.lastLaunch.forecast,3.4e16);
  const p=new Policy();
  assert.equal(p.recoverLaunch(live,44,Date.now()).target,20);
  assert.equal(p.lastAdvance,-Infinity);
  assert.equal(p.lastSeal,live.lastLaunch.at);
  assert.equal(p.recoverLaunch(live,44,Date.now()),undefined);
  items.attack_up=0;
  f.state.battleMode='normal';
  f.state.challengeRun=null;
  items.speed_up=39;
  f.state.units.a={id:'a',constellation:7,permanentItemUses:{speed_up:4248}};
  const state=api.snapshot();
  assert.equal(state.supply20,false);
  assert.equal(state.supply20Extra,true);
  const proof={id:'a',speed,used:4248,captured:Date.now(),amount:39,gain:.0088};
  const request=speedRefill=>directChallenge({view:'home',epoch:0,value:20,prediction},{...state,speedRefill});
  assert.equal(api.click(request()),false);
  for(const change of [{amount:38},{gain:.01},{gain:0},{id:'b'},{used:4247},{speed:4459},
    {captured:Date.now()-900000},{captured:Date.now()+900000}])
    assert.equal(api.click(request({...proof,...change})),false);
  speed=1458;
  assert.equal(api.click(request({...proof,speed})),false);
  speed=4458;
  items.crit_rate_up=7;
  assert.equal(api.click(request(proof)),false);
  items.crit_rate_up=0;
  assert.equal(api.click(request(proof)),true);
  assert.equal(f.state.challengeRun.stage.id,20);
  f.state.battleMode='normal';
  f.state.challengeRun=null;
  items.crit_rate_up=61;
  items.speed_up=0;
  f.state.lastBattleDamage={byUnit:{a:999},total:1000};
  Object.assign(f.state.units.a,{baseCritRate:15,equipmentCombat:{scale:4}});
  f.state.units.a.permanentItemUses.crit_rate_up=1334;
  Object.assign(items,{attack_up:6,crit_rate_up:4,speed_up:13});
  const mixed=api.snapshot();
  assert.equal(mixed.surplusCarry,'a');
  assert.equal(mixed.supply20,true);
  const small=directChallenge({view:'home',epoch:0,value:20,prediction},mixed);
  items.crit_rate_up=0;
  assert.equal(api.snapshot().surplusCarry,undefined);
  assert.equal(api.click(small),false);
  items.crit_rate_up=4;
  f.state.lastBattleDamage.byUnit.a=989;
  assert.equal(api.snapshot().surplusCarry,undefined);
  assert.equal(api.click(small),false);
  f.state.lastBattleDamage.byUnit.a=999;
  items.crit_mult_up=1;
  assert.equal(api.snapshot().surplusCarry,undefined);
  Object.assign(items,{attack_up:0,crit_mult_up:0,crit_rate_up:61,speed_up:0});
  const full=api.snapshot();
  assert.equal(full.surplusCarry,'a');
  assert.equal(full.supply20,true);
  const restock=directChallenge({view:'home',epoch:0,value:20,prediction},full);
  assert.equal(api.click({...restock,guard:{...restock.guard,surplusCarry:undefined}}),false);
  f.state.units.a.equipmentCombat.scale=3;
  assert.equal(api.snapshot().supply20,false); // crit chance full, overflow still valuable
  assert.equal(api.click(restock),false);
  f.state.units.a.equipmentCombat.scale=4;
  f.state.lastBattleDamage.byUnit.a=989;
  assert.equal(api.click(restock),false);
  f.state.lastBattleDamage.byUnit.a=999;
  assert.equal(api.click(restock),true);
});

function menuFixture(t,type) {
  const f=setup(t);
  const gear=type==='gear',selector=gear?'#equipment-inventory':'.invite-screen';
  const button=gear?'#collection-equip-button':'.ir-slot[data-rare="5"]';
  Object.assign(f.state,{units:{},equipment:{byUnit:{}},challengeProgress:{stages:{}},fever:{charge:10},
    battlePhase:'result',resultTimer:7,battleTimer:0,damageClockSeconds:10});
  const root={hidden:true,dataset:{stage:'sealed'},getAttribute:()=>String(root.hidden),
    checkVisibility:()=>!root.hidden,closest:()=>null};
  const dialog={...root,closest:k=>k===selector?root:null,classList:{contains:k=>k==='eq-screen'}};
  let records=[];
  globalThis.MutationObserver=class {
    observe(node,opts){
      assert.equal(node,root);
      assert.deepEqual(opts.attributeFilter,[gear?'aria-hidden':'hidden']);
    }
    takeRecords(){return records.splice(0);}
    disconnect(){records=[];}
  };
  t.after(()=>{delete globalThis.MutationObserver;});
  f.button(button);
  f.button(gear?'#equipment-inventory .screen-back':'.invite-screen .iv-letter');
  const query=document.querySelector;
  let open=false;
  document.querySelector=k=>(k===selector || (k===selector+'.is-open' && open))?root:query(k);
  document.querySelectorAll=k=>gear && open && k.startsWith('dialog')?[dialog]:[];
  query(button).click=()=>{root.hidden=false;open=gear;};
  const bind=()=>observe(f.state,()=>[{rare:5,usable:true}],null,()=>false,()=>null,()=>1);
  const start=()=>{
    const api=bind();
    assert.equal(api.click({view:'home',epoch:0,action:type,value:5}),true);
    open=true;
    return bind();
  };
  return {...f,root,bind,start,reopen:()=>{records=[{},{}];}};
}

for (const type of ['gear','invite']) {
  test('restore an acknowledged '+type+' screen after rebind only while the same owner remains',t=>{
    const f=menuFixture(t,type);
    const api=f.start(),s=api.snapshot(),p=new Policy();
    assert.equal(s.view,type);
    assert.equal(s.ownMenu.type,type);
    assert.equal(p.resumeMenu(s,Date.now()).event,'menu-resumed');
    const act=p.decide(s,Date.now());
    assert.equal(act.action,type==='gear'?'back':'letter');
    assert.equal(api.click({...act,resumeMenu:act.resumeMenu-1}),false);
    assert.equal(api.click({...act,action:type==='gear'?'recommend':'leave'}),false);
    assert.equal(api.click(act),true);
    assert.equal(f.count(),1);
    f.reopen();
    assert.equal(api.click(act),false);
    assert.equal(api.snapshot().ownMenu,undefined);
    assert.equal(p.resumeMenu(api.snapshot(),Date.now()),undefined);
    assert.equal(p.job,null);
    assert.equal(f.count(),1);
  });

  test('takeover permanently invalidates the restored '+type+' screen',t=>{
    const f=menuFixture(t,type);
    const api=f.start(),s=api.snapshot(),p=new Policy();
    p.resumeMenu(s,Date.now());
    const act=p.decide(s,Date.now());
    f.listeners.focus();
    f.listeners.blur();
    f.lock.idleAt=0;
    assert.equal(api.click({...act,epoch:f.lock.epoch}),false);
    assert.equal(api.snapshot().ownMenu,undefined);
    assert.equal(f.count(),0);
  });
}

test('restored bulk gear can only cancel, recruitment still needs an actionable stage',()=>{
  const state={mode:'normal',epoch:2,view:'bulk',ownMenu:{type:'gear',epoch:2,at:500},bulkReady:true};
  const p=new Policy();
  for(const diff of [{focused:true},{paused:true},{skillActive:true},{epoch:3},{ownMenu:null},{view:'invite'}])
    assert.equal(p.resumeMenu({...state,...diff},1500),undefined);
  assert.equal(p.resumeMenu(state,90500),undefined);
  assert.ok(p.resumeMenu(state,1500));
  assert.equal(p.decide(state,1500).action,'cancel');
  const invite={...state,view:'invite',ownMenu:{type:'invite',epoch:2,at:2500}};
  assert.ok(p.resumeMenu(invite,3500));
  for (const stage of ['chosen','breaking','opening','silhouettes'])
    assert.equal(p.decide({...invite,stage},3500),undefined);
  assert.equal(p.decide({...invite,stage:'cards',offers:[{id:'a'}]},3500).action,'recruit');
});

test('qualify a low-damage ally and recheck membership, manual loadout and combat state before rematch',async t=>{
  const f=setup(t),state=f.state,started=[];
  const member=(id,position)=>({id,name:id,position,element:'fire',constellation:4});
  const first={best:10,equipped:10};
  Object.assign(state,{battlePhase:'result',resultTimer:9,battleTimer:0,damageClockSeconds:80,
    fever:{charge:123,battles:0},challengeProgress:{stages:{}},equipment:{byUnit:{}},
    units:{a:member('a',0),b:member('b',1)},itemInventory:{attack_up:0,crit_mult_up:0},
    room:{},achievements:{earned:{}},satellite:{byUnit:{a:first},raid:{best:0}}});
  const angel=order=>({order,unitId:'angel-'+((order-1)%10+1),rematch:order>10,
    members:order>10?order-9:1,damage:order/20,total:order*10});
  let price=220;
  const api=observe(state,()=>[],null,()=>false,()=>null,()=>1,
    async()=>new Map([['a',100000],['b',1]]),()=>({}),()=>new Map(),null,
    (_,u)=>u.id==='a'?500:price,n=>({defeated:n>=100?10:9}),angel,
    (id,raid)=>{started.push([id,raid]);return true;});
  const p=new Policy();
  const load=async at=>{
    const sim=await api.forecast();
    p.raid={...sim.path,epoch:0,at};p.forecast=sim.damage;
    return p.raid;
  };
  const plan=await load(5000),s=api.snapshot();
  assert.ok(plan.gain<.002 && plan.route.gain>.03);
  assert.equal(plan.route.kind,'qualify');
  const request=p.decide(s,5010);
  assert.equal(request.action,'solo');
  for(const diff of [{focused:true},{paused:true},{mode:'solo'},{skillActive:true}])
    assert.equal(p.decide({...s,...diff},5011),undefined);
  assert.equal(p.decide(s,5011,true),undefined);
  assert.notEqual(p.decide(s,5011,false,true)?.action,'solo');
  assert.notEqual(p.decide(s,305001)?.action,'solo');
  first.equipped=8;
  assert.equal(api.click(request),false);
  first.equipped=10;
  price=99;
  assert.equal(api.click(request),false);
  price=219;
  request.prediction.qualification={accepted:true,checks:[{id:'b',native:220}]};
  assert.equal(api.click(request),false);
  price=220;
  request.prediction.qualification.checks[0].blocked=[3900,3950];
  state.traitClockMs=62797950;
  assert.equal(api.snapshot().soloClock,62797950);
  assert.equal(p.decide(api.snapshot(),5012)?.action,'solo');
  state.traitClockMs=62807950;
  assert.notEqual(p.decide(api.snapshot(),5013)?.action,'solo');
  assert.equal(api.click(request),false);
  state.traitClockMs=62817950;
  assert.equal(api.click(request),true);
  p.done(s,request,true,5020);
  assert.equal(p.raid,undefined);
  state.satellite.byUnit.b={best:10,equipped:10};
  assert.equal(api.click(request),false);
  const next=await load(19500),again=api.snapshot();
  assert.equal(next.route.kind,'rematch');
  assert.notEqual(p.decide(again,20000)?.action,'solo');
  assert.equal(p.decide(again,25000)?.action,'solo');
  const pack={id:20,bundle:true,gain:.00579};
  p.review={at:24000,endTick:again.endTick,epoch:again.epoch,levels:again.levels,bundleChecked:true,values:[pack]};
  const supply=(state=again,hold=false,refill='supply',at=25000)=>p.decide(state,at,true,hold,refill);
  assert.equal(supply()?.prediction?.deferredPackGain,.00579);
  const drops=(a,b)=>({...again,items:{...again.items,attack_up:a,crit_mult_up:b}});
  assert.equal(supply(drops(0,6))?.prediction?.deferredPackGain,.00579);
  assert.equal(p.decide(drops(0,6),25000)?.action,'solo');
  assert.notEqual(p.decide(drops(0,6),25000,true)?.action,'solo');
  for (const stock of [[1,6],[-1,0],[0,undefined],[0,NaN]])
    assert.notEqual(supply(drops(...stock))?.action,'solo');
  for(const diff of [{endTick:again.endTick+1},{levels:again.levels+1},{epoch:1}])
    assert.notEqual(supply({...again,...diff})?.action,'solo');
  assert.notEqual(supply(again,true)?.action,'solo');
  assert.notEqual(supply(again,false,true)?.action,'solo');
  assert.notEqual(supply(again,false,'supply',35000)?.action,'solo');
  pack.gain=.02;
  assert.notEqual(supply()?.action,'solo');
  const raid=p.decide(again,51000);
  assert.equal(raid.action,'solo');
  assert.equal(raid.value,'a');
  state.satellite.byUnit.b.best=9;
  assert.equal(api.click(raid),false);
  state.satellite.byUnit.b.best=10;
  assert.equal(api.click({...raid,guard:{...raid.guard,levels:999}}),false);
  assert.equal(api.click(raid),true);
  p.done(again,raid,true,51000);
  assert.equal(p.soloAt['raid/1'],51000);
  state.battleMode='solo';
  state.satellite.raid.best=1;
  first.equipped=11;
  state.soloRun={raid:true,unitId:'a',result:{members:2,joined:['angel-1'],previousBest:0,totalDamage:310}};
  assert.deepEqual(api.snapshot().solo,{raid:true,id:'a',members:2,before:0,best:1,equipped:11,joined:1,damage:310});
  state.battleMode='normal';
  f.focus();
  assert.equal(api.click(raid),false);
  assert.deepEqual(started,[['b',false],['a',true]]);
});

test('claim only unlocked, ready angels once through their native handler after an idle settlement',t=>{
  const f=setup(t),state=f.state,policy=new Policy();
  const u={id:'x',name:'Angel',position:1,constellation:0,mana:10};
  Object.assign(state,{battlePhase:'result',resultTimer:8,battleTimer:0,damageClockSeconds:100,
    fever:{charge:500,battles:0},challengeProgress:{stages:{}},equipment:{byUnit:{}},
    units:{a:{id:'a',name:'A',position:0,constellation:1},x:u},itemInventory:{},
    room:{},achievements:{earned:{}},satellite:{byUnit:{},raid:{best:0}}});
  const called=[];
  const args=[state,()=>[],null,()=>false,()=>null,()=>1];
  args[12]=order=>({order,rematch:true,unitId:order===11?'x':'y'});
  args[21]=who=>who===u && who.mana>=10;
  args[48]=id=>{called.push(id);u.constellation=1;return true;};
  args[49]=()=>called.push('refresh');
  const api=observe(...args);
  assert.equal(api.snapshot().angelReady,undefined);
  state.satellite.raid.best=1;
  const s=api.snapshot(),req=policy.decide(s,10000);
  assert.equal(req.action,'angel');
  assert.equal(req.value,'x');
  for (const change of [{focused:true},{paused:true},{mode:'solo'},{skillActive:true},
      {resultLeft:2},{fever:{running:true,charge:0}}])
    assert.notEqual(policy.decide({...s,...change},10000)?.action,'angel');
  assert.notEqual(policy.decide(s,10000,false,true)?.action,'angel');
  u.mana=9;
  assert.equal(api.click(req),false);
  u.mana=10;
  state.satellite.raid.best=0;
  assert.equal(api.click(req),false);
  state.satellite.raid.best=1;
  assert.equal(api.click({...req,value:'a'}),false);
  assert.equal(api.click({...req,guard:{...req.guard,endTick:222}}),false);
  assert.equal(api.click(req),true);
  assert.equal(api.click(req),false);
  u.constellation=0;
  f.focus();
  assert.equal(api.click(req),false);
  assert.deepEqual(called,['x','refresh']);
});

test('a Q6 qualification weapon must reproduce its solo forecast before the native wear',t=>{
  const {state}=setup(t);
  const owner={equipped:{weapon:'old'},items:['old','next'].map(instanceId=>({
    instanceId,slot:'weapon',ownerUnitId:'x',quality:6
  }))};
  const entry={best:9,equipped:9};
  Object.assign(state,{units:{x:{id:'x',constellation:1}},equipment:{byUnit:{x:owner}},
    satellite:{raid:{best:2},byUnit:{x:entry}},challengeProgress:{stages:{}},
    fever:{charge:10},battlePhase:'result',resultTimer:8,battleTimer:0,damageClockSeconds:1});
  const args=[state,()=>[],null,()=>false,()=>null,()=>1,null,()=>({}),null,null,
    w=>w.equipment.byUnit.x.equipped.weapon==='next'?200:100,null,
    order=>({order,total:150})];
  args.length=25;
  const change={unitId:'x',slot:'weapon',from:'old',to:'next'};
  const api=observe(...args,()=>{
    assert.equal(owner.equipped.weapon,'old');
    owner.equipped.weapon='next';
    return ['x'];
  });
  const guard={...api.snapshot(),reviewedSix:true,qualify:200};
  assert.equal(api.wear({change,guard:{...guard,qualify:190}}),false);
  entry.equipped=8;
  assert.equal(api.wear({change,guard}),false);
  entry.equipped=9;
  assert.equal(api.wear({change,guard}),true);
});

test('a worn ninth tier keeps training available after the last prerequisite has finished',async t=>{
  const {state}=setup(t);
  const member=(id,position)=>({id,name:id,position,element:'fire',constellation:4});
  const other={best:9,equipped:9};
  Object.assign(state,{battlePhase:'result',resultTimer:9,battleTimer:0,damageClockSeconds:80,
    fever:{charge:123,battles:0},challengeProgress:{stages:{}},equipment:{byUnit:{}},
    units:{a:member('a',0),b:member('b',1)},itemInventory:{attack_up:0,crit_mult_up:0},
    room:{},achievements:{earned:{}},satellite:{byUnit:{a:{best:10,equipped:13},b:other},raid:{best:3}}});
  const angel=order=>({order,unitId:'angel-'+((order-1)%10+1),rematch:order>10,
    members:order===16?13:order===15?10:order>10?7:1,damage:order/20,total:order*10});
  const api=observe(state,()=>[],null,()=>false,()=>null,()=>1,
    async()=>new Map([['a',100000],['b',1]]),()=>({}),()=>new Map(),null,
    (_,u)=>u.id==='a'?5000:95,n=>({defeated:n>=100?10:9}),angel,()=>true);
  const cooling=await api.forecast({},false);
  assert.equal(cooling.trainingPending,true);
  assert.equal(cooling.training,undefined);
  const ready=await api.forecast();
  assert.equal(ready.candidates.length,0);
  assert.equal(ready.training,true);
  other.equipped=8;
  assert.equal((await api.forecast()).training,undefined);
  other.equipped=9;
  state.satellite.raid.best=4;
  assert.equal((await api.forecast()).training,undefined);
  for (let i=0;i<6;i++) {
    const id='member'+i;
    state.units[id]=member(id,i+2);
    state.satellite.byUnit[id]={best:10,equipped:14};
  }
  assert.equal((await api.forecast()).training,undefined);
  state.satellite.byUnit.a.equipped=14;
  assert.equal((await api.forecast()).training,true);
  state.satellite.byUnit.member5.best=9;
  assert.equal((await api.forecast()).training,undefined);
  state.satellite.byUnit.member5.best=10;
  state.satellite.raid.best=5;
  for (let i=6;i<9;i++) {
    const id='member'+i;
    state.units[id]=member(id,i+2);
    state.satellite.byUnit[id]={best:10,equipped:15};
  }
  assert.equal((await api.forecast()).training,undefined);
  state.satellite.byUnit.a.equipped=15;
  assert.equal((await api.forecast()).training,true);
  assert.equal((await api.forecast({},false)).trainingPending,true);
  state.satellite.byUnit.member8.best=9;
  assert.equal((await api.forecast()).training,undefined);
});

test('Q6 inbox candidate is simulated as worn on a private copy and needs a live reviewed receipt',async t=>{
  const f=setup(t);
  const item=instanceId=>({instanceId,slot:'jewel',ownerUnitId:'x',quality:6});
  const before=item('a'),next=item('b');
  const owner={equipped:{jewel:'a'},items:[before],inbox:[next,{...item('c'),locked:true},
    {...item('d'),quality:5},{...item('e'),reforge:{pending:true}}]};
  Object.assign(f.state,{units:{x:{id:'x',constellation:1,position:0}},equipment:{byUnit:{x:owner}},
    challengeProgress:{stages:{}},fever:{charge:10},battlePhase:'result',resultTimer:7,battleTimer:0,
    damageClockSeconds:1,room:{},achievements:{}});
  const args=[f.state,()=>[],null,()=>false,()=>null,()=>1,async world=>{
    const x=world.equipment.byUnit.x;
    assert.equal(x.equipped.jewel,'b');
    assert.equal(x.inbox.length,3);
    assert.ok(x.items.some(i=>i.instanceId==='b'));
    return new Map([['x',100]]);
  },()=>({}),()=>new Map()];
  args.length=25;
  const api=observe(...args,plan=>{
    owner.items.push(owner.inbox.shift());
    owner.equipped.jewel=plan[0].to;
    return ['x'];
  });
  assert.deepEqual(api.combatSnapshot(true).pool.x,[next]);
  const change={unitId:'x',slot:'jewel',from:'a',to:'b'};
  assert.equal((await api.simulation([],160,null,null,30,change)).damage,3000);
  assert.deepEqual(owner.items,[before]);
  assert.equal(owner.inbox[0],next);
  const guard=api.snapshot();
  assert.equal(api.wear({change,guard}),false);
  guard.reviewedSix=true;
  next.locked=true;
  assert.equal(api.wear({change,guard}),false);
  next.locked=false;
  owner.items.push(next);
  assert.equal(api.wear({change,guard}),false);
  owner.items.pop();
  assert.equal(api.wear({change,guard}),true);
  assert.equal(owner.equipped.jewel,'b');
});

test('capture native row effects for pure and light groups without moving the real roster',t=>{
  const {state,lock}=setup(t);
  const unit={id:'x',constellation:1,position:0,element:'water'};
  Object.assign(state,{units:{x:unit},equipment:{byUnit:{}},fever:{},room:{},achievements:{}});
  const initial=structuredClone(state);
  const bonuses=(units,board)=>{
    if (units.length===1) return new Map();
    const rows=new Map();
    assert.equal(units.length,40);
    assert.equal(board.places,undefined);
    for (let i=0;i<8;i++) {
      const element=board.elements.get(board.get(5*i));
      const light=board.elements.get(board.get(5*i+4))==='light';
      assert.equal(light,i%2===1);
      rows.set(i,{element,multipliers:{speed:element==='wind'?2.0736:1,...(light?{damage:1.1}:{})}});
    }
    return rows;
  };
  const api=observe(state,()=>[],null,()=>false,()=>null,()=>1,null,()=>({}),bonuses);
  lock.idleAt=0;
  const snap=api.combatSnapshot();
  assert.deepEqual(snap.rows,[]);
  assert.equal(Object.keys(snap.rowRules).length,8);
  assert.deepEqual(snap.rowRules.wind.multipliers,{speed:2.0736});
  assert.deepEqual(snap.rowRules['wind+'].multipliers,{speed:2.0736,damage:1.1});
  assert.deepEqual(state,initial);
});

test('remainder variants must spend the entire small stack on three distinct private copies',t=>{
  const {state,lock}=setup(t);
  const units=Object.fromEntries(['a','b','c'].map((id,i)=>[id,{id,position:i+1,constellation:1,
    permanentItemUses:{attack_up:50,crit_mult_up:20}}]));
  Object.assign(state,{units,battlePhase:'result',damageClockSeconds:20,battleTimer:0,resultTimer:8.65,
    room:{},achievements:{},fever:{},equipment:{byUnit:{}},itemInventory:{attack_up:2,crit_mult_up:3},
    challengeProgress:{stages:{}}});
  const api=observe(state,()=>[],null,()=>false,()=>null,()=>1,null,
    u=>({...u.permanentItemUses}),()=>new Map());
  lock.idleAt=0;
  const {epoch,endTick}=api.snapshot();
  for (const [item,stock] of Object.entries(state.itemInventory)) {
    const plans=['a','b','c'].map(id=>({id,item,amount:stock}));
    const input={epoch,endTick,favoriteTimes:{},plans,stock};
    assert.deepEqual(api.powerInputs(input).variants.map(p=>p.base[item]),
      Array(3).fill(units.a.permanentItemUses[item]+stock));
    for (const patch of [{id:'b'},{id:'x'},{amount:1},{item:'speed_up'}])
      assert.equal(api.powerInputs({...input,plans:[{...plans[0],...patch},...plans.slice(1)]}),undefined);
    for (const patch of [{target:1},{stock:1},{epoch:epoch+1},{endTick:endTick+100}])
      assert.equal(api.powerInputs({...input,...patch}),undefined);
    state.itemInventory[item]++;
    assert.equal(api.powerInputs(input),undefined);
    state.itemInventory[item]--;
  }
  for (const u of Object.values(units))
    assert.deepEqual(u.permanentItemUses,{attack_up:50,crit_mult_up:20});
});

test('price the original quarters above 192 only for the exact power stock and three distinct finalists',t=>{
  const {state,lock}=setup(t);
  const units=Object.fromEntries(['a','b','c'].map((id,i)=>[id,{id,position:i+1,constellation:1,
    permanentItemUses:{attack_up:21092}}]));
  Object.assign(state,{units,battlePhase:'result',damageClockSeconds:20,battleTimer:0,resultTimer:6.65,
    room:{},achievements:{},fever:{},equipment:{byUnit:{}},itemInventory:{attack_up:210,speed_up:210},
    challengeProgress:{stages:{}}});
  const api=observe(state,()=>[],null,()=>false,()=>null,()=>1,null,
    u=>({attack:u.permanentItemUses.attack_up}),()=>new Map());
  lock.idleAt=0;
  const {epoch,endTick}=api.snapshot();
  const plans=[3,3,3,52,104].map((amount,i)=>({id:'abcaa'[i],item:'attack_up',amount}));
  const input={epoch,endTick,favoriteTimes:{},plans,stock:210};
  const q=api.powerInputs(input);
  assert.deepEqual(q.variants.map(v=>v.base.attack),[21095,21095,21095,21144,21196]);
  assert.equal(units.a.permanentItemUses.attack_up,21092);
  state.itemInventory.crit_rate_up=2663;
  const batch={...input,stock:2663,plans:['a','b','c'].map(id=>({id,item:'crit_rate_up',amount:192}))};
  assert.equal(api.powerInputs(batch).variants.length,3);
  for (const patch of [{id:'a'},{id:'z'},{item:'attack_up'},{amount:48}]) {
    const invalid=structuredClone(batch);
    Object.assign(invalid.plans[2],patch);
    assert.equal(api.powerInputs(invalid),undefined);
  }
  units.a.permanentItemUses.crit_rate_up=4809;
  assert.equal(api.powerInputs(batch),undefined);
  assert.equal(units.a.permanentItemUses.crit_rate_up,4809);
  for(const change of [{endTick:endTick+1},{stock:211},{plans:plans.slice(0,-1)},
    {plans:plans.with(2,plans[1])},{plans:plans.with(3,{...plans[3],id:'b'})},
    {plans:plans.with(4,{...plans[4],amount:105})},{plans:[{id:'a',item:'speed_up',amount:210}]}])
    assert.equal(api.powerInputs({...input,...change}),undefined);
});

test('unmounted drops preserve normal rounds but still advance inventory guards',t=>{
  const {state}=setup(t);
  const piece={id:1,unitId:'v',board:'attack'};
  const board={revision:3,boards:['attack','speed'],pins:{v:1},stickers:{},placed:[piece]};
  Object.assign(state,{units:{v:{id:'v',position:1,constellation:1}},pinboard:board,
    equipment:{byUnit:{}},challengeProgress:{stages:{}},fever:{},stars:{revision:5},
    damageClockSeconds:0,battleTimer:10,battlePhase:'battle'});
  const api=observe(state,()=>[],null,()=>false,()=>null,()=>1);
  const tracker=new RoundTracker(),start=api.snapshot();
  tracker.observe(start);
  board.pins.v++;
  board.stickers.v=1;
  board.revision+=2;
  Object.assign(state,{battlePhase:'result',battleTimer:0,damageClockSeconds:10,lastBattleDamage:{total:100}});
  const end=api.snapshot();
  assert.equal(end.progress,start.progress);
  assert.equal(end.collection.revision,start.collection.revision+2);
  assert.equal(end.collection.free.length,2);
  assert.equal(tracker.observe(end).event,'round');
  for (const change of [{unitId:'b'},{board:'speed'},{kind:'sticker'},{id:2}]) {
    board.placed=[{...piece,...change}];
    assert.notEqual(api.snapshot().progress,start.progress);
  }
  board.placed=[piece,{...piece,id:2}];
  assert.notEqual(api.snapshot().progress,start.progress);
  board.placed=[piece];
  state.stars.revision++;
  assert.notEqual(api.snapshot().progress,start.progress);
  state.stars.revision--;
  state.achievements={earned:{new:true}};
  assert.notEqual(api.snapshot().progress,start.progress);
});

test('opening estimates combine favorite and plate rates on a gear copy only',t=>{
  const {state}=setup(t);
  const units=Object.fromEntries(['a','b','c','d'].map((id,position)=>[id,
    {id,position,constellation:1,favoriteSeconds:180,favoriteSecondsRemainder:[33,51,49,59][position]}]));
  Object.assign(state,{units,favoriteUnitId:'a',room:{},achievements:{},fever:{},equipment:{byUnit:{}},
    battlePhase:'result',resultTimer:9});
  const growth=()=>[{id:'a',rate:2},{id:'b',rate:1},{id:'c',rate:1},{id:'lost',rate:1}];
  const api=observe(state,()=>[],null,()=>false,null,null,null,()=>({}),()=>new Map(),
    ...Array(21).fill(null),growth);
  const original=structuredClone(state);
  assert.equal(api.combatSnapshot(true).openingTimes,undefined);
  assert.equal(api.combatSnapshot(false,true).openingTimes,undefined);
  const copy=api.combatSnapshot(true,true);
  assert.deepEqual(copy.openingTimes,{a:240,b:240});
  assert.equal(copy.world.units.a.favoriteSeconds,180);
  assert.deepEqual(state,original);
  state.battlePhase='battle';
  assert.equal(api.combatSnapshot(true,true).openingTimes,undefined);
});

test('avoid a cluster of favorite minutes once before a long solo forecast',async t=>{
  const {state,focus}=setup(t);
  const a={id:'a',position:1,constellation:1,favoriteSeconds:0,favoriteSecondsRemainder:59};
  const b={...a,id:'b',position:2,favoriteSecondsRemainder:58.5};
  Object.assign(state,{units:{a,b},favoriteUnitId:'a',equipment:{byUnit:{}},room:{},achievements:{earned:{}},
    fever:{},battlePhase:'battle',battleTimer:6});
  let estimates=0;
  const estimate=()=>{estimates++;return new Map([['a',10],['b',20]]);};
  const api=observe(state,()=>[],null,()=>false,null,null,estimate,()=>({}),()=>new Map(),
    ...Array(21).fill(null),()=>[{id:'a',rate:1},{id:'b',rate:1}]);
  const scheduled=()=>api.forecast({},true,true);
  assert.deepEqual(await scheduled(),{minuteWait:1600});
  assert.equal(estimates,0);
  assert.equal((await api.forecast({},true,false)).damage,900);
  assert.equal((await api.forecast({},false,true)).damage,900);
  state.battleTimer=4.8;
  assert.equal((await scheduled()).damage,900);
  state.battlePhase='result';
  state.resultTimer=7;
  b.favoriteSecondsRemainder=58;
  assert.deepEqual(await scheduled(),{minuteWait:600});
  a.favoriteSecondsRemainder=0;
  assert.equal((await scheduled()).damage,900);
  a.favoriteSecondsRemainder=59;
  focus();
  assert.equal(await scheduled(),null);
  assert.equal(estimates,4);
});
