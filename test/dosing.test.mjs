import test from 'node:test';
import assert from 'node:assert/strict';
import { Dosing, recoverRotation, selectRecipient } from '../dosing.mjs';
import { observe } from '../renderer.mjs';

const s = {view:'home',mode:'normal',phase:'result',resultLeft:8,invites:[],fever:{},epoch:0,
  endTick:100,levels:1,items:{attack_up:7},contributions:{a:70,b:30}};
const unit = {id:'a',name:'A',dps:2,rawAttack:100,base:{},uses:{attack_up:0}};
const mock = {canDose:true,read:async()=>s,
  simulate:async(_,n,plan)=>({units:[unit],damage:plan ? 150 : 100,epoch:0})};

function ready() {
  const d = new Dosing();
  for (let i=0;i<3;i++) d.record(s,{event:'round',damage:100});
  return d;
}

test('restore only verified history ending in the same receipt; do not count a lost reply',()=>{
  const entry={id:'a',event:'elixir',item:'attack_up',verified:true};
  const list=[entry,{...entry,item:'speed_up'},entry,{...entry,verified:false},entry,entry]
    .map((e,i)=>({...e,time:new Date(60000*i).toISOString()}));
  const saved={recent:entry,last:300000,attackStreak:1};
  const recovered=recoverRotation(saved,list);
  assert.equal(recovered.attackStreak,3);
  assert.equal(recovered.usedAt.speed_up,60000);
  assert.equal(recoverRotation(recovered,list),recovered);
  assert.equal(recoverRotation(saved,list.slice(0,-1)),saved);
  const pending={...saved,pending:entry};
  assert.equal(recoverRotation(pending,list),pending);
});

test('guard dosing with measured contribution, simulation agreement, player state and fresh samples',()=>{
  const d = ready();
  const plan = {id:'a',share:0.4,screen:8,gain:10,amount:3};
  assert.equal(selectRecipient([plan],d.rounds).observedShare,0.7);
  for (const change of [{id:'x'},{screen:-1},{gain:0}])
    assert.equal(selectRecipient([{...plan,...change}],d.rounds),undefined);
  assert.equal(d.pick(s,0),'attack_up');
  for (const change of [{focused:true},{paused:true},{phase:'battle'},{resultLeft:2},
    {fever:{ready:true}},{invites:[2]},{skillActive:true}])
    assert.equal(d.pick({...s,...change},0),undefined);
  d.record({...s,epoch:1},{event:'fever-round',damage:100});
  assert.equal(d.pick(s,0),undefined);
});

test('persist before sending, block any subsequent dose on ambiguous connection loss',async()=>{
  const d = ready();
  let disk;
  d.persist = x=>{disk=structuredClone(x);};
  await assert.rejects(d.attempt({...mock,dose:async plan=>{
    assert.equal(plan.amount,3);
    assert.equal(disk.pending.stock,7);
    throw new Error('connection lost');
  }},s,1000),/connection lost/);
  const restarted=ready();
  restarted.saved=disk;
  assert.equal(restarted.pick(s,500000),undefined);
});

test('verified dose resets samples and imposes a persistent cooldown',async()=>{
  const d=ready();
  const event=await d.attempt({...mock,dose:async()=>({verified:true})},s,Date.now());
  assert.equal(event.verified,true);
  assert.equal(d.rounds.length,0);
  const restarted=ready();
  restarted.saved=d.saved;
  assert.equal(restarted.pick(s,d.saved.last+119999),undefined);
  assert.equal(restarted.pick(s,d.saved.last+120000),'attack_up');
});

test('compare the final six attack bottles before expanding, retaining the multiplier reserve',async()=>{
  for (const [item,stock,expected] of [['attack_up',5,3],['attack_up',6,6],['attack_up',9,6],
      ['crit_mult_up',9,3],['crit_mult_up',12,6]]) {
    const state={...s,items:{[item]:stock}};
    const recipient={...unit,uses:{[item]:12},base:{critMult:3,critRate:25}};
    const event=await ready().attempt({canDose:true,read:async()=>state,
      simulate:async(_,n,plan)=>({units:[recipient],damage:100+(plan?.amount || 0),epoch:0}),
      dose:async plan=>{
        assert.equal(plan.amount,expected);
        assert.ok(plan.amount<=plan.stock);
        return {verified:true};
      }
    },state,500000);
    assert.equal(event.amount,expected);
  }
});

test('after three attack batches rotate to other eligible items without spending unsupported doses',()=>{
  const d=ready();
  const rich={...s,items:{attack_up:15,speed_up:1,crit_mult_up:10,crit_rate_up:20}};
  d.saved.attackStreak=2;
  assert.equal(d.pick(rich,0),'attack_up');
  d.saved.attackStreak=3;
  assert.equal(d.pick(rich,0),'speed_up');
  d.saved.usedAt={speed_up:2000};
  assert.equal(d.pick(rich,3000),'crit_mult_up');
  d.hold.crit_mult_up=60000;
  assert.equal(d.pick(rich,3000),'crit_rate_up');
  assert.equal(d.pick(s,3000),'attack_up');
  d.rounds.pop();
  assert.equal(d.reserve(s,3000),true);
  assert.equal(d.pick(s,3000),undefined);
  assert.equal(d.reserve({...s,invites:[3]},3000),false);
  d.rounds.pop();
  assert.equal(d.reserve(s,3000),false);
});

test('speed also needs a nonnegative ten-second and positive sixty-second result',()=>{
  const rounds=ready().rounds;
  const plan={id:'a',item:'speed_up',amount:1,gain:200,screen:100,share:0.4};
  for (const horizons of [undefined,{10:-0.1,60:0.2},{10:0.1,60:0}])
    assert.equal(selectRecipient([{...plan,horizons}],rounds),undefined);
  assert.equal(selectRecipient([{...plan,horizons:{10:0,60:0.1}}],rounds).id,'a');
});

test('defer gear one result ahead without shortening the actual two-minute consumption interval',()=>{
  const d=ready();
  d.saved.last=10000;
  assert.equal(d.reserve(s,111999),false);
  assert.equal(d.reserve(s,112000),true);
  assert.equal(d.pick(s,128000),undefined);
  assert.equal(d.pick(s,130000),'attack_up');
  d.next=135000;
  assert.equal(d.reserve(s,130000),false);
});

test('expand attack or crit multiplier while both marginal and observed contributions hold',()=>{
  const rounds=ready().rounds;
  const a={id:'a',amount:3,item:'attack_up',used:9,screen:900,gain:1000,share:0.7,
    expansion:{amount:6,screen:1800,gain:1950}};
  const b={id:'b',amount:3,item:'attack_up',used:0,screen:400,gain:600,share:0.3};
  const pick=(one,two=b)=>selectRecipient([one,two],rounds);
  assert.equal(pick(a).amount,6);
  assert.equal(pick(a).secondGain,950);
  assert.equal(pick(a,{...b,gain:700}).amount,3);
  const multiplier={...a,item:'crit_mult_up',screen:4073879,gain:3863396,
    expansion:{amount:6,screen:8147758,gain:7726792}};
  assert.equal(pick(multiplier,{...b,item:'crit_mult_up',gain:1378175}).amount,6);
  assert.equal(pick(multiplier,{...b,item:'crit_mult_up',gain:3000000}).amount,3);
  for (const change of [{used:6},{expansion:{...a.expansion,screen:1250}},
    {expansion:{...a.expansion,gain:1800}}]) assert.equal(pick({...a,...change}).amount,3);
  const tiny=rounds.map(r=>({...r,byUnit:{a:2}}));
  assert.equal(selectRecipient([a],tiny).amount,3);
});

test('native handler checks focus, inventory, stage, cap and gear, rejects replay after one batch',t=>{
  let focus=false;
  globalThis.window={battleStageReady:true,addEventListener(){},gameApi:{onWindowState(fn){fn({focused:false});}}};
  globalThis.document={hasFocus:()=>focus,querySelector:()=>null,querySelectorAll:()=>[]};
  t.after(()=>{delete globalThis.window;delete globalThis.document;});
  const a={id:'a',constellation:1,position:1,element:'water',baseCritRate:99.98,
    permanentItemUses:{attack_up:0,crit_rate_up:0,crit_mult_up:9}};
  const state={starterSelectionDone:true,endingState:{},battleMode:'normal',battlePhase:'result',
    damageClockSeconds:10,battleTimer:0,resultTimer:5,fever:{},units:{a},equipment:{byUnit:{}},
    itemInventory:{attack_up:7,crit_rate_up:7,crit_mult_up:22},challengeProgress:{stages:{}}};
  let calls=0;
  const api=observe(state,()=>[],null,()=>false,()=>null,()=>1,null,
    u=>({attack:100+100*u.permanentItemUses.attack_up,critMult:1+u.permanentItemUses.crit_mult_up/100}),null,null,null,null,null,null,
    (id,item,n)=>{calls++; state.itemInventory[item]-=n; a.permanentItemUses[item]+=n; return true;});
  window[Symbol.for('kawaiipedia.background.guard.v1')].idleAt=0;
  const plan={...api.snapshot(),id:'a',item:'attack_up',amount:3,stock:7,used:0};
  for (const change of [{amount:0},{amount:4},{stock:8},{used:1},{epoch:1},{endTick:200},
    {equipped:'x'},{progress:'new'},{item:'crit_rate_up'},{item:'unknown'}]) assert.equal(api.dose({...plan,...change}),null);
  focus=true;
  assert.equal(api.dose(plan),null);
  focus=false;
  assert.equal(api.dose(plan).verified,true);
  assert.equal(api.dose(plan),null);
  assert.equal(calls,1);
  const larger={...api.snapshot(),id:'a',item:'crit_mult_up',amount:6,stock:22,used:9,
    smallGain:3863396,secondGain:3863396,rivalGain:1378175};
  for (const diff of [{item:'crit_rate_up'},{amount:7},{used:8},{rivalGain:3000000},{secondGain:1}])
    assert.equal(api.dose({...larger,...diff}),null);
  assert.equal(api.dose(larger).verified,true);
  assert.equal(api.dose(larger),null);
  assert.equal(state.itemInventory.crit_mult_up,16);
  assert.equal(calls,2);
  a.permanentItemUses.attack_up=117;
  state.itemInventory.attack_up=6;
  const last={...larger,...api.snapshot(),item:'attack_up',stock:6,used:117};
  assert.equal(api.dose({...last,stock:5}),null);
  assert.equal(api.dose({...last,used:8}),null);
  assert.equal(api.dose(last).verified,true);
  assert.equal(state.itemInventory.attack_up,0);
  assert.equal(api.dose(last),null);
  assert.equal(calls,3);
});
