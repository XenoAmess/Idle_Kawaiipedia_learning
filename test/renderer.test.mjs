import test from 'node:test';
import assert from 'node:assert/strict';
import { observe } from '../renderer.mjs';
import { RoundTracker } from '../rounds.mjs';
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
  owner.items[0].quality=5;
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
