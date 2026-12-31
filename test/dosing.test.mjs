import test from 'node:test';
import assert from 'node:assert/strict';
import { Dosing, recoverRotation, secondaryDelay, selectRecipient } from '../dosing.mjs';
import { beginStudy } from '../dose-study.mjs';
import { observe } from '../renderer.mjs';

const s = {view:'home',mode:'normal',phase:'result',resultLeft:8,invites:[],fever:{},epoch:0,
  endTick:100,levels:1,items:{attack_up:7},contributions:{a:70,b:30}};
const unit = {id:'a',name:'A',dps:2,rawAttack:100,base:{},uses:{attack_up:0}};
const mock = {canDose:true,read:async()=>s,
  simulate:async(_,n,plan)=>({units:[unit],damage:plan ? 150 : 100,epoch:0})};

test('reserve negligible large secondary batches only against unused ten-member capacity',()=>{
  const control={...s,rateCapped:'a',items:{crit_rate_up:438}};
  const proof={epoch:0,at:1000,plan:{need:10,won:4,lead:'a',expected:.02}};
  const plan={share:2.04e-13,amount:192,expectedGain:1.59e14};
  const spent={ten:{crit_rate_up:{x:1856,y:506,z:200}}};
  const check=(p=plan,t=proof,state=control,ledger=spent,at=20000)=>
    secondaryDelay(state,p,1.067e28,t,at,ledger);
  assert.equal(check(),'preserving rate for ten-member training');
  assert.equal(check({...plan,amount:3},null),'waiting for measured secondary batch');
  for (const t of [null,{...proof,epoch:1},...[
    {won:5},{need:7},{lead:'b'},{expected:.009}].map(diff=>({...proof,plan:{...proof.plan,...diff}}))])
    assert.equal(check(plan,t),undefined);
  for (const patch of [{share:.001},{expectedGain:2e22}]) assert.equal(check({...plan,...patch}),undefined);
  assert.equal(check(plan,proof,control,spent,121000),undefined);
  assert.equal(check(plan,proof,control,{ten:{crit_rate_up:{x:3754}}}),undefined);
  assert.ok(check(plan,proof,control,{ten:{crit_rate_up:{x:3753}}}));
  assert.equal(check(plan,proof,{...control,items:{crit_rate_up:1630}}),undefined);
});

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

test('without a confirmed speed nominee defer speed alone and let the next elixir proceed',async()=>{
  const d=ready();
  const state={...s,items:{speed_up:1,crit_rate_up:3}};
  const guard={canDose:true,read:()=>assert.fail('no unconfirmed speed simulation')};
  assert.equal(d.pick(state,0),'speed_up');
  const refusal=await d.attempt(guard,state,0);
  assert.equal(refusal.event,'elixir-deferred');
  assert.equal(d.pick(state,1),'crit_rate_up');
  assert.equal(d.pick(state,60000),'speed_up');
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

test('resume a dropped reply once from the matching native receipt, never by sending another dose',async()=>{
  let disk,calls=0;
  const d=ready();
  d.persist=x=>disk=structuredClone(x);
  await assert.rejects(d.attempt({...mock,dose:async p=>{
    assert.equal(p.token,disk.pending.token);
    calls++;
    throw Error('lost reply');
  }},s,1000),/lost reply/);
  const p=disk.pending;
  assert.ok(p.token);
  const receipt={...p,result:{verified:true,field:'attack',before:{used:0,stock:7,stat:100},
    after:{used:3,stock:4,stat:400}}};
  const lookup=value=>({doseReceipt:async token=>{assert.equal(token,p.token);return value;}});
  for (const change of [{focused:true},{paused:true},{mode:'challenge'},{view:'gear'}])
    assert.equal(await d.reconcile({doseReceipt:assert.fail},{...s,...change},10000),undefined);
  for (const invalid of [null,{...receipt,token:'stale'},{...receipt,epoch:1},{...receipt,endTick:1},
    {...receipt,id:'b'},{...receipt,amount:1},{...receipt,item:'speed_up'},
    ...[{verified:false},{after:{used:3,stock:4,stat:100}},{after:{used:3,stock:3,stat:400}},
      {after:{used:4,stock:4,stat:400}}].map(x=>({...receipt,result:{...receipt.result,...x}})),
    {...receipt,result:{}}]) {
    const check=new Dosing(structuredClone(disk));
    assert.equal(await check.reconcile(lookup(invalid),s,10000),undefined);
    assert.ok(check.saved.pending);
    assert.equal(await check.reconcile({doseReceipt:assert.fail},s,11000),undefined);
  }
  const rejected=new Dosing(structuredClone(disk));
  assert.equal((await rejected.reconcile(lookup({...receipt,result:null}),s,10000)).event,'elixir-deferred');
  assert.equal(rejected.saved.pending,undefined);
  assert.equal(rejected.saved.last,undefined);
  const resumed=new Dosing({...disk,flow:{},study:{}},v=>disk=structuredClone(v));
  const result=await resumed.reconcile(lookup(receipt),s,10000);
  assert.equal(result.event,'elixir');
  assert.ok(result.verified && result.recovered);
  assert.equal(disk.usedAt.attack_up,10000);
  assert.equal(disk.recent.after.used,3);
  for (const key of ['pending','flow','study']) assert.equal(disk[key],undefined);
  assert.equal(await resumed.reconcile({doseReceipt:assert.fail},s,11000),undefined);
  assert.equal(calls,1);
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

function repeatBatch() {
  const state={...s,progress:'p',ranks:{a:5},play:10,fever:{charge:500}};
  const plan={id:'a',item:'attack_up',amount:6};
  const recent={...plan,endTick:100,after:{used:15}};
  const study=beginStudy(state,plan,'p',Array(3).fill({ranks:state.ranks,byUnit:{a:70},damage:100}));
  const d=new Dosing({last:10000,attackStreak:1,recent,study});
  const record=(endTick,diff={})=>{
    const current={...state,endTick,...diff};
    d.record(current,{event:'round',damage:100,endTick});
    return current;
  };
  record(200);
  record(300);
  const third=record(400);
  return {d,record,third};
}

test('reserve only after a completed attack study, retry on the fourth clean result',async()=>{
  const {d,record,third}=repeatBatch();
  assert.equal(d.reserve(third,61999),false);
  assert.equal(d.reserve(third,62000),true);
  assert.equal(d.pick(third,80000),undefined);
  const fourth=record(500);
  assert.equal(d.pick(fourth,79999),undefined);
  assert.equal(d.pick(fourth,80000),'attack_up');
  for (const diff of [{items:{attack_up:5}},{fever:{charge:1751}},{invites:[1]},{focused:true}])
    assert.equal(d.pick({...fourth,...diff},85000),undefined);
  const api={...mock,read:async()=>fourth,simulate:async(_,n,plan)=>({
    units:[{...unit,uses:{attack_up:15}}],damage:100+(plan?.amount||0),epoch:0}),
    dose:async plan=>{assert.equal(plan.amount,6);return {verified:true};}};
  const event=await d.attempt(api,fourth,85000);
  assert.equal(event.early,true);
  assert.equal(event.verified,true);
  assert.equal(d.followup,undefined);
});

test('early attack cannot survive a break, replace a recipient, or skip rotation',async()=>{
  for (const diff of [{epoch:1},{ranks:{a:6}},{equipped:'new'},{formation:'new'},{progress:'q'},
    {fever:{running:true}},{paused:true}]) {
    const {d,record}=repeatBatch();
    const state=record(500,diff);
    assert.equal(d.followup,undefined);
    assert.equal(d.pick(state,85000),undefined);
  }
  const {d,record}=repeatBatch();
  const fourth=record(500);
  d.saved.attackStreak=3;
  assert.equal(d.pick(fourth,85000),undefined);
  d.saved.attackStreak=2;
  const event=await d.attempt({...mock,read:async()=>fourth,simulate:async(_,n,plan)=>({
    units:[{...unit,id:'b',uses:{attack_up:15}}],damage:100+(plan?.amount||0),epoch:0}),
    dose:async()=>assert.fail('unexpected dose')},fourth,85000);
  assert.equal(event.reason,'early repeat not confirmed');
  assert.equal(d.pick(fourth,105000),undefined);
  assert.equal(d.pick(fourth,130000),'attack_up');
  const next=repeatBatch();
  next.record(500);
  assert.equal(next.d.pick(next.record(600),105000),undefined);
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
    u=>({attack:100+100*u.permanentItemUses.attack_up,speed:200+(u.permanentItemUses.speed_up||0),
      critMult:1+u.permanentItemUses.crit_mult_up/100,
      critRate:u.baseCritRate+u.permanentItemUses.crit_rate_up/50}),null,null,null,null,null,null,
    (id,item,n)=>{calls++; state.itemInventory[item]-=n; a.permanentItemUses[item]+=n; return true;});
  window[Symbol.for('kawaiipedia.background.guard.v1')].idleAt=0;
  a.permanentItemUses.attack_up=Number.MAX_SAFE_INTEGER;
  assert.equal(api.dose({...api.snapshot(),id:'a',item:'attack_up',amount:1,stock:7,used:Number.MAX_SAFE_INTEGER}),null);
  assert.equal(calls,0);
  a.permanentItemUses.attack_up=0;
  const plan={...api.snapshot(),id:'a',item:'attack_up',amount:3,stock:7,used:0};
  for (const change of [{amount:0},{amount:4},{stock:8},{used:1},{epoch:1},{endTick:200},
    {equipped:'x'},{progress:'new'},{item:'crit_rate_up'},{item:'unknown'}]) assert.equal(api.dose({...plan,...change}),null);
  focus=true;
  assert.equal(api.dose(plan),null);
  focus=false;
  const token='first';
  const outcome=api.dose({...plan,token});
  assert.equal(outcome.verified,true);
  const rebound=observe(state,()=>[],null,()=>false,()=>null,()=>1);
  assert.equal(rebound.doseReceipt({token:'wrong'}),null);
  focus=true;
  assert.equal(rebound.doseReceipt({token}),null);
  focus=false;
  state.itemInventory.attack_up+=2;
  assert.equal(rebound.doseReceipt({token}).result.after.stock,4);
  state.itemInventory.attack_up-=2;
  assert.equal(api.dose({...plan,token}),null);
  assert.equal(api.doseReceipt({token}).result.verified,true);
  assert.equal(api.dose({...plan,token:'stale'}),null);
  assert.equal(rebound.doseReceipt({token:'stale'}).result,null);
  assert.equal(rebound.doseReceipt({token}),null);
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
  a.permanentItemUses.crit_rate_up=9;
  state.itemInventory.crit_rate_up=12;
  const rate={...larger,...api.snapshot(),item:'crit_rate_up',stock:12,used:9,
    expectedGain:4000000,rivalGain:1000000,observedShare:0.6};
  assert.equal(api.dose(rate),null);
  a.baseCritRate=25;
  for (const diff of [{observedShare:0.19},{expectedGain:2999999},{expectedGain:undefined},{amount:12}])
    assert.equal(api.dose({...rate,...diff}),null);
  assert.equal(api.dose(rate).verified,true);
  assert.equal(state.itemInventory.crit_rate_up,6);
  assert.equal(api.dose(rate),null);
  assert.equal(calls,4);
  a.permanentItemUses.crit_rate_up=24;
  state.itemInventory.crit_rate_up=36;
  const dozen={...rate,...api.snapshot(),stock:36,amount:12,used:24,share:0.6,
    rivalGain:3,expectedGain:72,curve:{screen:[16,32,64],gain:[18,36,72]}};
  for (const diff of [{curve:undefined},{expectedGain:23},{share:0.4},{observedShare:0.4},
    {item:'attack_up'},{item:'crit_mult_up'},{amount:13},{curve:{...dozen.curve,gain:[18,36,69]}}])
    assert.equal(api.dose({...dozen,...diff}),null);
  assert.equal(api.dose(dozen).verified,true);
  assert.equal(state.itemInventory.crit_rate_up,24);
  assert.equal(api.dose(dozen),null);
  assert.equal(calls,5);

  state.itemInventory.crit_rate_up=72;
  const steady={...rate,...api.snapshot(),stock:72,used:36,share:0.4,
    smallGain:100,secondGain:100,rivalGain:95,expectedGain:200,
    curve:{screen:[96,192],gain:[100,200]}};
  for (const diff of [{curve:undefined},{curve:{screen:[85,175],gain:[100,200]}},
    {curve:{screen:[96,192],gain:[100,204]}},{curve:{screen:[96,192],gain:[100,200,400]}},
    {secondGain:99},{smallGain:98},{expectedGain:189},{rivalGain:101},{observedShare:0.29},
    {item:'attack_up'},{amount:12}]) assert.equal(api.dose({...steady,...diff}),null);
  assert.equal(api.dose(steady).verified,true);
  assert.equal(api.dose(steady),null);
  assert.equal(calls,6);
  a.permanentItemUses.speed_up=1;
  state.itemInventory.speed_up=24;
  state.pinboard={revision:2,boards:[],pins:{},stickers:{},placed:[],fresh:{},freshStickers:{}};
  state.stars={revision:3};
  const ss=api.snapshot(),h={samples:160,wins:110,gain:0.02,standardError:0.004,halves:[0.01,0.03]};
  const sp={id:'a',boardRevision:2,starRevision:3,amount:20,speed:201,used:1,position:1,formation:ss.formation,epoch:ss.epoch,worn:ss.worn.a,
    captured:Date.now()-500,native:{10:.02,30:.02,60:.02},blocks:[300,460].map(seedStart=>({seedStart,firstTen:h,full:h}))};
  const multi={...ss,id:'a',amount:20,stock:24,item:'speed_up',used:1,screen:4,gain:4,gainPercent:2,
    horizons:{10:.02,60:.02},share:.45,observedShare:.5,speedProof:sp};
  for (const diff of [{speedProof:null},{speedProof:{...sp,speed:202}},{horizons:{10:0,60:.02}},
    {amount:3},{observedShare:.2},{speedProof:{...sp,blocks:{length:2}}}]) assert.equal(api.dose({...multi,...diff}),null);
  assert.equal(api.dose(multi).verified,true);
  assert.equal(api.dose(multi),null);
  assert.equal(state.itemInventory.speed_up,4);
  assert.equal(calls,7);
  state.itemInventory.attack_up=80;
  const power={...api.snapshot(),id:'a',amount:12,item:'attack_up',stock:80,used:123,screen:384,gain:400,
    observedShare:0.94,share:0.98,smallGain:100,secondGain:100,rivalGain:9,
    curve:{screen:[96,192,384],gain:[100,200,400]}};
  for(const bad of [{gain:0},{screen:390},{used:120},{rivalGain:28},{curve:null},{share:0.7},
    {observedShare:0.6},{endTick:0},{smallGain:101},{item:'speed_up'}])
    assert.equal(api.dose({...power,...bad}),null);
  assert.equal(api.dose(power).verified,true);
  assert.equal(api.dose(power),null);
  assert.equal(state.itemInventory.attack_up,68);
  assert.equal(calls,8);
  state.itemInventory.attack_up=5;
  const tail={...power,...api.snapshot(),amount:5,stock:5,used:135,screen:480,gain:500,
    curve:{step:1,screen:[96,192,480],gain:[100,200,500]}};
  for (const bad of [{stock:6},{used:134},{amount:4},{share:.89},{endTick:0},{curve:null},
    {curve:{...tail.curve,step:2}},{curve:{...tail.curve,gain:[100,200,401]},gain:401}])
    assert.equal(api.dose({...tail,...bad}),null);
  assert.equal(api.dose(tail).verified,true);
  assert.equal(api.dose(tail),null);
  assert.equal(state.itemInventory.attack_up,0);
  assert.equal(calls,9);
  a.baseCritRate=97.4;
  a.permanentItemUses.crit_rate_up=96;
  state.itemInventory.crit_rate_up=50;
  const finish={...api.snapshot(),id:'a',item:'crit_rate_up',amount:34,stock:50,used:96,share:.95,observedShare:.95,
    screen:340,gain:340,expectedGain:340,rivalGain:1,smallGain:80,secondGain:80,
    curve:{tail:true,step:8,toCap:97.4+96/50,screen:[80,160,340],gain:[80,160,340],
      intervals:Array(3).fill([.0016,.0032,.0068])}};
  for(const diff of [{id:'unknown'},{stock:49},{used:95},{amount:33},{curve:{...finish.curve,toCap:undefined}},
    {curve:{...finish.curve,toCap:99.33}},{curve:{...finish.curve,intervals:[]}}])
    assert.equal(api.dose({...finish,...diff}),null);
  a.baseCritRate=97.38;
  assert.equal(api.dose(finish),null);
  a.baseCritRate=97.4;
  assert.equal(api.dose(finish).verified,true);
  assert.equal(api.dose(finish),null);
  assert.equal(state.itemInventory.crit_rate_up,16);
  assert.equal(calls,10);
});

test('speed proof requires two fresh distinct blocks and a live comparison before use',async()=>{
  const now=Date.now();
  const team={...s,epoch:3,collection:{revision:2,starRevision:3},positions:{a:1},worn:{a:{weapon:'w'}},formation:'1:water',items:{speed_up:24}};
  const h={samples:160,wins:110,gain:0.02,standardError:0.004,halves:[0.01,0.03]};
  const proof={id:'a',boardRevision:2,starRevision:3,speed:201,used:1,position:1,amount:20,formation:team.formation,
    epoch:3,worn:team.worn.a,captured:now-1000,native:{10:0.02,30:0.02,60:0.02},
    blocks:[300,460].map(seedStart=>({seedStart,firstTen:h,full:h}))};
  for (const diff of [{epoch:4},{boardRevision:1},{starRevision:2},{amount:25},{captured:now-900000},{worn:{}},{formation:'changed'},
    {blocks:[proof.blocks[0],proof.blocks[0]]},{native:{10:0.001,30:0.02,60:0.02}}]) {
    const d=ready();
    const result=await d.attempt({canDose:true,read:()=>assert.fail()},team,now,()=>false,[{...proof,...diff}]);
    assert.equal(result.event,'elixir-deferred');
  }
  const asleep=ready();
  const wait=await asleep.attempt({canDose:true},team,now-26000);
  assert.equal(wait.reason,'no current frame-confirmed speed nominee');
  assert.equal(asleep.pick(team,now),undefined);
  for (const change of [{focused:true},{paused:true},{waiting:[[5,30]]},{invites:[5]},
      {epoch:4},{collection:{...team.collection,revision:3}},{items:{...team.items,attack_up:1}}])
    assert.equal(asleep.resumeSpeed({...team,...change},now,proof),undefined);
  assert.equal(asleep.resumeSpeed(team,now,{...proof,blocks:[]}),undefined);
  asleep.saved.usedAt={speed_up:proof.captured};
  assert.equal(asleep.resumeSpeed(team,now,proof),undefined);
  delete asleep.saved.usedAt;
  assert.equal(asleep.resumeSpeed(team,now,proof).remaining,34000);
  assert.equal(asleep.pick(team,now),'speed_up');
  assert.equal(asleep.resumeSpeed(team,now,proof),undefined);
  // A frame result can arrive just before a settlement, while the old
  // missing-proof timer still has a few seconds left.
  const stocked={...team,items:{speed_up:68,crit_rate_up:413,crit_mult_up:41}};
  const full={...proof,amount:68,captured:now-151000};
  const backlog=ready();
  backlog.saved.usedAt={speed_up:now-600000,crit_rate_up:now-120000,crit_mult_up:now-180000};
  assert.equal((await backlog.attempt({canDose:true},stocked,now-58000)).reason,
    'no current frame-confirmed speed nominee');
  assert.equal(backlog.pick(stocked,now),'crit_mult_up');
  for (const patch of [{amount:65},{epoch:0},{blocks:[]},{boardRevision:9}])
    assert.equal(backlog.resumeSpeed(stocked,now,{...full,...patch}),undefined);
  for (const at of [undefined,now-600000,now-700000,now+1]) {
    backlog.saved.usedAt.crit_mult_up=at;
    assert.equal(backlog.resumeSpeed(stocked,now,full),undefined);
  }
  backlog.saved.usedAt.crit_mult_up=now-180000;
  assert.deepEqual(backlog.resumeSpeed(stocked,now,full),
    {event:'speed-audit-ready',amount:68,remaining:2000,queued:2});
  assert.equal(backlog.pick(stocked,now),'speed_up');
  assert.equal(backlog.resumeSpeed(stocked,now,full),undefined);
  backlog.saved.study={};
  assert.equal(backlog.pick(stocked,now),undefined);
  for(const gain of [1,30]){
    const d=ready();
    const next={...team,items:{...team.items,attack_up:6}};
    assert.equal(d.pick(next,now),'attack_up');
    const event=await d.attempt({canDose:true,read:async()=>next,simulate:async(_,n,p)=>({
      epoch:3,damage:p?1000+gain:1000,units:[{...unit,pos:1,dps:20,uses:{speed_up:1},base:{speed:201}}]}),
      dose:async p=>{assert.equal(gain,30);assert.equal(p.amount,20);assert.equal(p.speedProof,proof);
        return {verified:true};}},next,now,()=>false,[proof]);
    assert.equal(event.event,gain===30?'elixir':'elixir-deferred');
    if (gain===1) {
      assert.equal(event.reason,'speed live gain below 1%');
      assert.equal(event.gainPercent,.1);
      assert.equal(d.resumeSpeed(team,now+1,proof),undefined);
      assert.equal(d.hold.speed_up,now+300000);
      assert.equal(event.amount,20);
      assert.equal(d.saved.pending,undefined);
    }
  }
});

test('rotate large inventories by last verified use without waiting for three attack batches',()=>{
  const d=ready();
  d.saved={last:100000,attackStreak:1,usedAt:{attack_up:100000,speed_up:20000,
    crit_mult_up:70000,crit_rate_up:10000}};
  const rich={...s,items:{attack_up:38,crit_mult_up:115,crit_rate_up:260,speed_up:89}};
  assert.equal(d.reserve(rich,131999),false);
  assert.equal(d.reserve(rich,132000),true);
  assert.equal(d.pick(rich,149999),undefined);
  assert.equal(d.pick(rich,150000),'crit_rate_up');
  d.hold.crit_rate_up=200000;
  assert.equal(d.pick(rich,150000),'speed_up');
  d.hold.speed_up=200000;
  assert.equal(d.pick(rich,150000),'crit_mult_up');
  d.saved.quickDoses=2;
  assert.equal(d.pick(rich,189999),undefined);
  assert.equal(d.reserve(rich,160000),false);
  assert.equal(d.pick(rich,190000),'crit_mult_up');
  for (const change of [{focused:true},{invites:[5]},{paused:true},{phase:'battle'},{fever:{ready:true}}])
    assert.equal(d.pick({...rich,...change},190000),undefined);
  d.saved.study={};
  assert.equal(d.pick(rich,190000),undefined);
  delete d.saved.study;
  d.saved.pending={};
  assert.equal(d.pick(rich,190000),undefined);
  delete d.saved.pending;
  d.rounds.pop();
  assert.equal(d.pick(rich,190000),undefined);
});

test('a backlog comparison uses regular dose checks and persists the next slower interval',async()=>{
  const d=ready();
  const now=Date.now();
  d.saved={last:now-55000,quickDoses:1};
  const rich={...s,items:{crit_mult_up:115,attack_up:38}};
  assert.equal(d.pick(rich,now),'crit_mult_up');
  const api={...mock,read:async()=>rich,simulate:async(_,n,plan)=>({
    units:[{...unit,uses:{crit_mult_up:15},base:{critRate:30,critMult:4}}],damage:100+(plan?.amount||0),epoch:0}),
    dose:async plan=>{assert.equal(plan.item,'crit_mult_up');assert.equal(plan.amount,6);return {verified:true};}};
  const event=await d.attempt(api,rich,now);
  assert.ok(event.backlog && event.verified && !event.early);
  assert.equal(d.saved.quickDoses,2);
  assert.equal(d.rounds.length,0);
  const restarted=ready();
  restarted.saved=structuredClone(d.saved);
  assert.equal(restarted.pick(rich,d.saved.last+89999),undefined);
  assert.equal(restarted.pick(rich,d.saved.last+90000),'attack_up');
});

test('a strong full-stack speed proof can take one busy slot without starving a displaced type',async()=>{
  const now=Date.now();
  const team={...s,epoch:3,collection:{revision:2,starRevision:3},positions:{a:1},worn:{a:{}},
    formation:'1:water',items:{attack_up:4,crit_rate_up:31,speed_up:22}};
  const h={samples:160,wins:110,gain:0.05,standardError:0.004,halves:[0.04,0.06]};
  const proof={id:'a',boardRevision:2,starRevision:3,speed:403,used:193,position:1,amount:22,
    formation:team.formation,epoch:3,worn:{},captured:now-216000,native:{10:.05,30:.05,60:.05},
    blocks:[300,460].map(seedStart=>({seedStart,firstTen:h,full:h}))};
  const usedAt={attack_up:now-57000,crit_rate_up:now-310000,crit_mult_up:now-158000,speed_up:now-243000};
  for (const [overrides,p,expected] of [[{},proof,true],[{promotedAt:now-245000},proof,false],
      [{usedAt:{...usedAt,crit_mult_up:0}},proof,false],[{usedAt:{...usedAt,speed_up:now-160000}},proof,false],
      [{},{...proof,amount:21},false],[{},{...proof,captured:now-90000},false]]) {
    const d=ready();
    d.saved={last:now-57000,usedAt:{...usedAt},...overrides};
    let item;
    const api={canDose:true,read:async()=>team,simulate:async(_,n,p)=>{
      if(p) item=p.item;
      return {epoch:3,damage:p?1050:1000,units:[{...unit,dps:20,pos:1,
        uses:{speed_up:193,crit_rate_up:10},base:{speed:403,critRate:25,critMult:3}}]};
    },dose:async()=>({verified:true})};
    const e=await d.attempt(api,team,now,()=>false,[p]);
    assert.equal(item,expected?'speed_up':'crit_rate_up');
    assert.equal(!!e.promoted,expected);
    if(expected) assert.equal(d.saved.promotedAt,d.saved.last);
  }
});

test('an expired comparison never enters pending or prevents a quote at the next result',async()=>{
  for (const variant of ['late','during','paired']) {
    const d=ready();
    const expired={...s,resultLeft:.9};
    const api={...mock,dose:()=>assert.fail('stale dose')};
    if(variant==='during') api.simulate=async()=>null;
    if(variant==='paired') api.elixirPanels=async()=>null;
    for(const now of [1000,21000]) {
      let reads=0;
      api.read=async()=>reads++?expired:s;
      const e=await d.attempt(api,s,now);
      assert.equal(e.reason,'Elixir settlement expired');
      assert.equal(d.saved.pending,undefined);
      assert.equal(d.failures,0);
      assert.equal(d.pick(s,now+20000),'attack_up');
    }
  }
});

test('a verified remainder or steady trickle can shorten the wait without breaking first-clear collection',()=>{
  const d=ready();
  const now=900000;
  const state={...s,items:{crit_rate_up:6,attack_up:0,crit_mult_up:0,speed_up:0}};
  d.saved={last:now-55000,recent:{item:'crit_rate_up',after:{stock:6}}};
  assert.equal(d.pick(state,now),'crit_rate_up');
  assert.equal(d.allowDuringCollection(state,now,{missing:2,remaining:0},0),false);
  assert.equal(d.pick({...state,items:{crit_rate_up:3}},now),undefined);
  assert.equal(d.pick({...state,items:{attack_up:7}},now),undefined);
  d.saved.study={};
  assert.equal(d.pick(state,now),undefined);
  delete d.saved.study;
  d.saved.quickDoses=2;
  assert.equal(d.pick(state,now),undefined);
  assert.equal(d.pick(state,now+35000),'crit_rate_up');
  d.saved={last:now-55000};
  d.track({...state,items:{...state.items,crit_rate_up:1}},7,now-300000);
  d.track(state,7,now);
  assert.equal(d.pick(state,now),'crit_rate_up');
  assert.equal(d.allowDuringCollection(state,now,{missing:2,remaining:0},0),false);
  d.saved.flow.changes[0].count=4;
  assert.equal(d.pick(state,now),undefined);
});

test('existing stock after handoff waits only for the first complete study with a matching debit',()=>{
  const last=200000,now=last+56529;
  const d=ready(),items={attack_up:14,crit_mult_up:2,crit_rate_up:12,speed_up:0};
  const state={...s,items:{...items,attack_up:0}};
  d.track({...s,items},7,100000);
  d.saved.last=last;
  d.saved.usedAt={attack_up:last,crit_rate_up:10,crit_mult_up:20};
  d.saved.recent={item:'attack_up',amount:14,after:{stock:0}};
  assert.equal(d.pick(state,now),undefined);
  d.saved.flow.stock.attack_up=0;
  d.saved.flow.changes.push({at:last,item:'attack_up',count:-14});
  assert.equal(d.pick(state,last+49999),undefined);
  assert.equal(d.pick(state,now),'crit_rate_up');
  assert.equal(d.allowDuringCollection(state,now,{missing:3,remaining:0},0),false);
  for (const diff of [{epoch:1},{invites:[5]},{focused:true},{paused:true}])
    assert.equal(d.pick({...state,...diff},now),undefined);
  const tail={...s,items:{...state.items,crit_rate_up:0}};
  assert.equal(d.pick(tail,now),'crit_mult_up');
  assert.equal(d.pick({...s,items:{speed_up:2}},now),undefined);
  assert.equal(d.pick({...s,items:{crit_mult_up:3}},now),undefined);
  for (const extra of [{study:{}},{pending:{}},{quickDoses:2},{last:last-1},
      {recent:{...d.saved.recent,amount:13}}]) {
    const retry=ready();
    retry.saved={...d.saved,...extra};
    assert.equal(retry.pick(state,now),undefined);
  }
  d.saved.flow.changes.push({at:last+50,item:'crit_mult_up',count:1});
  assert.equal(d.pick(tail,now),undefined);
  d.track(state,8,now);
  assert.equal(d.pick(state,now),undefined);
});

test('a fresh small drop yields once to an already waiting adjacent power batch',()=>{
  const now=900000;
  function replay(prior=4,old=0,slot='attack_up') {
    const d=ready();
    d.saved={last:now-300000,usedAt:{[slot]:now-300000,crit_rate_up:now-1500000}};
    const state={...s,items:{crit_rate_up:old,attack_up:0,crit_mult_up:0,speed_up:0,[slot]:prior}};
    d.track(state,7,now-110000);
    state.items.crit_rate_up=2;
    d.track(state,7,now-60000);
    state.items[slot]=10;
    d.track(state,7,now-40000);
    return {d,state};
  }
  for (const slot of ['attack_up','crit_mult_up']) {
    const {d,state}=replay(4,0,slot);
    assert.equal(d.pick(state,now),slot);
    d.saved.last=now;
    d.saved.usedAt[slot]=now;
    assert.equal(d.pick(state,now+60000),'crit_rate_up');
  }
  for (const args of [[0],[3],[4,1],[4,0,'speed_up']]) {
    const {d,state}=replay(...args);
    assert.equal(d.pick(state,now),'crit_rate_up');
  }
  const {d,state}=replay();
  assert.equal(d.pick({...state,epoch:1},now),'crit_rate_up');
  assert.equal(d.pick(state,now+240000),'crit_rate_up');
  state.items.attack_up++;
  assert.equal(d.pick(state,now),'crit_rate_up');
});

test('an isolated post-receipt refill can use the first complete set of fresh samples',()=>{
  const now=900000,item='crit_rate_up';
  const stock=n=>({attack_up:0,crit_mult_up:0,crit_rate_up:n,speed_up:0});
  const state={...s,items:stock(2)};
  const d=ready();
  d.saved={last:now-55000,recent:{item,amount:6,after:{stock:0}},
    flow:{since:now-600000,last:now-40000,epoch:state.epoch,stock:stock(2),
      changes:[{at:now-120000,item,count:6},{at:now-55000,item,count:-6},{at:now-40000,item,count:2}]}};
  assert.equal(d.pick(state,now),item);
  assert.equal(d.allowDuringCollection(state,now,{missing:3,remaining:0},0),false);
  for (const diff of [{epoch:9},{items:stock(1)},{items:{...stock(2),attack_up:1}},{focused:true}])
    assert.equal(d.pick({...state,...diff},now),undefined);
  for (const extra of [{quickDoses:2},{study:{}},{pending:{}},{recent:{...d.saved.recent,amount:4}},
    {flow:{...d.saved.flow,changes:d.saved.flow.changes.slice(1)}},
    {flow:{...d.saved.flow,changes:d.saved.flow.changes.slice(0,2)}}]) {
    const trial=ready();
    trial.saved={...d.saved,...extra};
    assert.equal(trial.pick(state,now),undefined);
  }
  d.rounds.pop();
  assert.equal(d.pick(state,now),undefined);
});

test('only sustained concurrent arrivals with a measured review extend the burst',()=>{
  const now=900000;
  const d=ready(),state=n=>({...s,items:{attack_up:n,crit_rate_up:n,crit_mult_up:n,speed_up:0}});
  const high=state(96);
  d.track(state(0),7,now-120000);
  d.track(state(48),7,now-60000);
  d.track(high,7,now);
  d.saved.quickDoses=2;
  d.saved.last=now-55000;
  for (const [ms,limit] of [[undefined,2],[0,2],[100000,4],[100001,3],[220000,3],[220001,2]]) {
    d.speedElapsed=ms;
    assert.equal(d.burstLimit(high,now),limit);
    assert.equal(d.interval(high,now),limit===2?90000:50000);
  }
  d.speedElapsed=60000;
  assert.equal(d.pick(high,now),'crit_rate_up');
  assert.equal(d.burstLimit(high,now+60000),2);
  assert.equal(d.burstLimit({...high,epoch:5},now),2);
  assert.equal(d.burstLimit(state(95),now),2);
  d.saved.quickDoses=4;
  assert.equal(d.pick(high,now),undefined);
  d.saved.quickDoses=3;
  d.saved.study={};
  assert.equal(d.pick(high,now),undefined);
  delete d.saved.study;
  assert.equal(d.pick({...high,invites:[5]},now),undefined);
  assert.equal(d.pick({...high,focused:true},now),undefined);
  d.saved.flow.changes.pop();
  assert.equal(d.burstLimit(high,now),2);
  d.track(state(0),8,now);
  d.track(high,8,now+3000);
  assert.equal(d.burstLimit(high,now+3000),2);
});

test('another type arriving during a verified study can be compared on the third settlement',()=>{
  const last=900000,now=last+57190;
  const stock=(n=0,item='attack_up')=>({attack_up:0,crit_mult_up:0,crit_rate_up:0,speed_up:0,[item]:n});
  const check=(n=2,item='attack_up',count=n,delay=17130)=>{
    const d=ready();
    const state={...s,items:stock(n,item)};
    d.saved={last,recent:{item:'crit_mult_up',amount:2,after:{stock:0}},
      flow:{since:last-400000,last:last+delay,epoch:s.epoch,stock:state.items,
        changes:[{at:last,item:'crit_mult_up',count:-2},{at:last+delay,item,count}]}};
    return {d,state};
  };
  for (const [n,item] of [[2,'attack_up'],[3,'crit_rate_up'],[4,'attack_up']]) {
    const {d,state}=check(n,item);
    assert.equal(d.pick(state,now),item);
    assert.equal(d.allowDuringCollection(state,now,{missing:3,remaining:0},0),false);
    for (const extra of [{epoch:3},{items:{...state.items,speed_up:1}},{paused:true},{fever:{running:true}}])
      assert.equal(d.pick({...state,...extra},now),undefined);
    d.saved.study={};
    assert.equal(d.pick(state,now),undefined);
    delete d.saved.study;
    d.rounds.pop();
    assert.equal(d.pick(state,now),undefined);
  }
  for (const args of [[1],[2,'attack_up',1],[2,'speed_up'],[2,'attack_up',2,60001]]) {
    const {d,state}=check(...args);
    assert.equal(d.pick(state,last+70000),undefined);
  }
});

test('the last reviewed speed stack can use the third result before a board change',async()=>{
  const now=Date.now(),last=now-56500;
  const team={...s,epoch:3,collection:{revision:2,starRevision:3},positions:{a:1},worn:{a:{weapon:'w'}},
    formation:'1:water',items:{attack_up:0,crit_mult_up:0,crit_rate_up:0,speed_up:113}};
  const h={samples:160,wins:110,gain:.05,standardError:.004,halves:[.03,.07]};
  const proof={id:'a',boardRevision:2,starRevision:3,speed:1319,used:1109,position:1,amount:113,
    formation:team.formation,epoch:3,worn:team.worn.a,captured:now-167000,native:{10:.05,30:.05,60:.05},
    blocks:[300,460].map(seedStart=>({seedStart,firstTen:h,full:h}))};
  const usedAt={attack_up:last-120000,crit_mult_up:last-60000,crit_rate_up:last};
  const changes=Object.entries(usedAt).map(([item,at],i)=>({at,item,count:[-210,-156,-50][i]}));
  const flow={epoch:3,since:last-300000,stock:team.items,last,changes};
  const d=ready();
  d.saved={quickDoses:2,last,flow,usedAt};
  assert.equal(d.pick(team,now),undefined);
  for(const diff of [{amount:112},{boardRevision:1},{blocks:[]},{epoch:4},{captured:now+1}]){
    d.speedProof={...proof,...diff};
    assert.equal(d.pick(team,now),undefined);
  }
  d.speedProof=proof;
  for(const diff of [{focused:true},{paused:true},{waiting:[[5,30]]},{invites:[5]},
    {fever:{ready:true}},{resultLeft:5},{collection:{...team.collection,revision:3}},
    {items:{...team.items,attack_up:2}}]) assert.equal(d.pick({...team,...diff},now),undefined);
  for(const diff of [{pending:{}},{study:{}},{quickDoses:3},{usedAt:{...usedAt,speed_up:now-1000}},
    {flow:{...flow,changes:changes.slice(1)}},{flow:{...flow,epoch:4}},
    {flow:{...flow,changes:[{...changes[0],count:-3},...changes.slice(1)]}}]){
    d.saved={quickDoses:2,last,flow,usedAt,...diff};
    assert.equal(d.pick(team,now),undefined);
  }
  d.saved={quickDoses:2,last,flow,usedAt};
  assert.equal(d.pick(team,now-7000),undefined);
  for (const [n,id,expected] of [[4,'a','speed_up'],[6,'a','speed_up'],[7,'a'],[4,'b'],[4,undefined]]) {
    const dust={...team,rateCapped:id,items:{...team.items,crit_rate_up:n}};
    assert.equal(d.pick(dust,now),undefined);
    d.saved.flow={...flow,stock:dust.items};
    assert.equal(d.pick(dust,now),expected);
    d.saved.flow=flow;
  }
  assert.equal(d.pick(team,now),'speed_up');
  const api={canDose:true,read:async()=>team,simulate:async(_,n,p)=>({epoch:3,damage:p?1040:1000,
    units:[{...unit,pos:1,dps:20,uses:{speed_up:1109},base:{speed:1319}}]}),
    dose:async p=>{
      assert.equal(p.speedProof,proof);
      return {verified:true,before:{stock:113},after:{stock:0,used:1222}};
    }};
  const event=await d.attempt(api,team,now,()=>false,[proof]);
  assert.equal(event.finalSpeed,true);
  assert.equal(event.verified,true);
  assert.equal(d.saved.flow.stock.speed_up,0);
  assert.equal(d.saved.quickDoses,3);
});

test('an unclaimed dose can be cancelled across a rebind without accepting late delivery',async t=>{
  let focus=false;
  globalThis.document={hasFocus:()=>focus,querySelector:()=>null,querySelectorAll:()=>[]};
  t.after(()=>{delete globalThis.window;delete globalThis.document;});
  for (const race of ['not sent','delivery first','lost cancellation','new renderer','handler exception']) {
    const init=()=>{globalThis.window={battleStageReady:true,addEventListener(){},
      gameApi:{onWindowState(fn){fn({focused:false});}}};};
    init();
    const a={id:'a',constellation:1,position:1,element:'water',permanentItemUses:{attack_up:0}};
    const state={starterSelectionDone:true,endingState:{},battleMode:'normal',battlePhase:'result',
      damageClockSeconds:10,battleTimer:0,resultTimer:8,fever:{},units:{a},equipment:{byUnit:{}},
      itemInventory:{attack_up:7},challengeProgress:{stages:{}}};
    let calls=0,packet,disk;
    const bind=()=>{
      const api=observe(state,()=>[],null,()=>false,()=>null,()=>1,null,
        u=>({attack:100+u.permanentItemUses.attack_up}),null,null,null,null,null,null,(id,item,n)=>{
          calls++;
          state.itemInventory[item]-=n;
          a.permanentItemUses[item]+=n;
          if (race==='handler exception') throw Error('native exception');
          return true;
        });
      window[Symbol.for('kawaiipedia.background.guard.v1')].idleAt=0;
      return api;
    };
    const before=bind();
    const d=new Dosing({},x=>disk=structuredClone(x));
    const plan={id:'a',name:'A',item:'attack_up',amount:3,used:0};
    await assert.rejects(d.commitDose({dose:async p=>{
      packet=p;
      assert.ok(packet.ticket && packet.ticket===disk.pending.ticket);
      if (race==='handler exception' || race==='delivery first') before.dose(p);
      throw Error('transport down');
    }},before.snapshot(),1000,plan,{stock:7},{}),/transport down|native exception/);
    if (race==='new renderer') init();
    const after=bind();
    const api={doseReceipt:async (token,cancel)=>after.doseReceipt({token,cancel})};
    const next=new Dosing(structuredClone(disk));
    focus=true;
    assert.equal(await next.reconcile(api,s,3000),undefined);
    focus=false;
    if (race==='lost cancellation') {
      await assert.rejects(new Dosing(structuredClone(disk)).reconcile({doseReceipt:async(...args)=>{
        await api.doseReceipt(...args);
        throw Error('lost cancellation');
      }},s,4000),/lost cancellation/);
    }
    const event=await next.reconcile(api,s,19000);
    if (race==='new renderer' || race==='handler exception') {
      assert.equal(event,undefined);
      assert.ok(next.saved.pending);
    } else {
      assert.equal(next.saved.pending,undefined);
      if (race==='delivery first') assert.ok(event.verified && event.recovered);
      else {
        assert.equal(event.reason,'cancelled before delivery');
        assert.equal(next.saved.last,undefined);
      }
    }
    assert.equal(after.dose(packet),null);
    const used=Number(race==='delivery first' || race==='handler exception');
    assert.equal(calls,used);
    assert.equal(a.permanentItemUses.attack_up,used*3);
    assert.equal(state.itemInventory.attack_up,7-used*3);
  }
});

test('skip only one redundant comparison with a renewed reserve and three carry-only settlements',async()=>{
  const now=1000000,at=now-180000;
  const input={...s,rateCapped:'a',surplusCarry:'a',raidBest:7,
    items:{crit_rate_up:1100,attack_up:0,crit_mult_up:0,speed_up:0},
    formation:'f',progress:'p',equipped:'e',ranks:{b:72}};
  const make=()=>{
    const d=ready();
    d.rounds=d.rounds.map(q=>({...q,rateCapped:'a',byUnit:{a:100-1e-11,b:1e-11}}));
    d.rateReserve={at:now-30000,epoch:input.epoch,lead:'a',id:'b',name:'B',rank:72,rate:2352,
      formation:'f',progress:'p',equipped:'e',negligible:true};
    d.hold.crit_rate_up=now;
    d.secondary={at,until:now,epoch:input.epoch,carry:'a',candidate:'b'};
    return d;
  };
  const d=make();
  assert.equal(d.pick(input,now),'crit_rate_up');
  const result=await d.attempt({canDose:true},input,now);
  assert.equal(result.event,'elixir-rate-recheck-skipped');
  assert.equal(result.delay,90000);
  assert.equal(d.pick(input,now+1),undefined);
  assert.equal(d.due(input,now+1,0,false,false,true),'crit_rate_up');
  assert.equal(d.pick(input,now+90000),'crit_rate_up');
  assert.equal(d.pick({...input,items:{...input.items,attack_up:50}},now+1),'attack_up');
  assert.equal(d.saved.pending,undefined);
  assert.equal(d.next,0);
  assert.equal(d.secondary.at,at);
  for (const edit of [d=>d.rateReserve.id='c',d=>d.rateReserve.negligible=false,
    d=>d.rateReserve.at=at,d=>d.rateReserve.rate=1099,d=>d.rounds[0].byUnit.b=.001,
    d=>d.rounds[0].byUnit.a=99,d=>d.rounds[1].rateCapped='z',d=>d.rounds.pop(),
    d=>d.secondary.candidate=undefined,d=>d.rateReserve=undefined,
    (d,s)=>s.ranks.b++,(d,s)=>s.surplusCarry=null,(d,s)=>s.equipped='other',
    (d,s)=>s.items.crit_rate_up=2353,(d,s)=>s.raidBest=8]) {
    const other=make(),copy=structuredClone(input);
    edit(other,copy);
    assert.equal(other.repeatReserve(copy,now),false,String(edit));
    other.secondary=Object.assign(other.secondary,{extended:true,until:now+90000});
    other.hold.crit_rate_up=now+90000;
    assert.equal(other.due(copy,now+1),'crit_rate_up',String(edit));
  }
  const later=await d.attempt({canDose:true},input,now+90000);
  assert.notEqual(later?.event,'elixir-rate-recheck-skipped');
});

test('a current twenty-member reserve lets one verified power pair precede a large chance stack',()=>{
  const now=1000000,at=now-58765;
  const stock={attack_up:52,crit_rate_up:701,crit_mult_up:50,speed_up:39};
  const input={...s,rateCapped:'a',raidBest:7,items:stock,stage20Pack:true,smallCarrySpeed:8978,
    fever:{charge:690},formation:'f',progress:'p',equipped:'e',ranks:{b:72}};
  const make=()=>{
    const d=ready();
    d.rounds=d.rounds.map(r=>({...r,rateCapped:'a',byUnit:{a:99.99999997}}));
    d.saved={last:now-150000,usedAt:{crit_rate_up:1,speed_up:2,attack_up:3,crit_mult_up:4},
      flow:{epoch:input.epoch,since:1,last:at,stock:{...stock},changes:[
        ...['attack_up','crit_mult_up','crit_rate_up'].map(item=>({at,item,count:50})),
        {at,item:'speed_up',count:13}]}};
    d.rateReserve={at:now-43000,epoch:input.epoch,lead:'a',id:'b',rank:72,rate:2448,
      formation:'f',progress:'p',equipped:'e'};
    return d;
  };
  const d=make();
  assert.equal(d.pick(input,now),'attack_up');
  assert.equal(d.due(input,now-9000,9000),'attack_up');
  assert.equal(d.due(input,now,0,false,false,true),'crit_rate_up');
  for (const edit of [d=>delete d.rateReserve,d=>d.rateReserve.rate=700,d=>d.rateReserve.at=now-300000,
      d=>d.rateReserve.progress='new',d=>d.speedProof={},d=>d.rounds[1].byUnit.a=99.9998,
      d=>d.saved.flow.changes[0].at--,d=>d.saved.flow.changes.push({at:at+1,item:'attack_up',count:-1}),
      (d,s)=>s.raidBest++,(d,s)=>s.smallCarrySpeed=1,(d,s)=>s.ranks.b++]) {
    const copy=structuredClone(input),other=make();
    edit(other,copy);
    assert.equal(other.pick(copy,now),'crit_rate_up',String(edit));
  }
});

test('a saturated carry can price a fresh power pair while preserving an approved speed turn',()=>{
  const now=1000000,at=now-78000;
  const stock={crit_rate_up:104,attack_up:56,crit_mult_up:50,speed_up:39};
  const state={...s,rateCapped:'a',items:stock};
  const make=()=>{
    const d=ready();
    d.rounds=d.rounds.map(x=>({...x,rateCapped:'a',byUnit:{a:99.99999997}}));
    d.saved={last:now-260000,usedAt:{speed_up:1,crit_rate_up:2,attack_up:3,crit_mult_up:4},
      flow:{epoch:state.epoch,since:1,last:now-1000,stock:{...stock},changes:[
        ...['attack_up','crit_mult_up','crit_rate_up'].map(item=>({at,item,count:50})),
        {at,item:'speed_up',count:13}]}};
    return d;
  };
  const d=make();
  assert.equal(d.pick(state,now),'speed_up');
  assert.equal(d.due(state,now,0,true),'attack_up');
  const tiny=make();
  tiny.saved.usedAt.speed_up=2.5;
  tiny.saved.flow.stock.speed_up=13;
  const recent={...state,items:{...stock,speed_up:13}};
  assert.equal(tiny.pick(recent,now),'attack_up');
  tiny.speedProof={};
  assert.equal(tiny.pick(recent,now),'crit_rate_up');
  const live=make();
  live.auditingSpeed=39;
  assert.equal(live.pick(state,now),'attack_up');
  live.speedProof={};
  assert.equal(live.pick(state,now),'speed_up');
  live.speedProof=undefined;
  live.saved.usedAt.speed_up=2.5;
  live.saved.usedAt.crit_mult_up=2.75;
  assert.equal(live.pick(state,now),'crit_mult_up');
  assert.equal(live.due(state,now,2000),'crit_mult_up');
  live.speedProof={};
  assert.equal(live.pick(state,now),'crit_rate_up');
  live.speedProof=undefined;
  for (const amount of [13,38,40,undefined]) {
    live.auditingSpeed=amount;
    assert.equal(live.pick(state,now),'crit_rate_up');
  }
  live.auditingSpeed=39;
  live.saved.flow.changes.push({item:'attack_up',count:-1,at:now-5000});
  assert.equal(live.pick(state,now),'crit_rate_up');
  d.hold.speed_up=now+5000;
  assert.equal(d.pick(state,now),'attack_up');
  d.rounds.pop();
  assert.equal(d.due(state,now,2000),'attack_up');
  assert.equal(d.due(state,now),'crit_rate_up');
  for(const edit of [(d,s)=>s.epoch++,(d,s)=>s.rateCapped='b',d=>d.rounds[2].rateCapped=undefined,
    d=>d.rounds[1].byUnit.a=99.98,d=>d.saved.flow.stock.attack_up++,
    d=>d.saved.flow.changes[0].at++,d=>d.saved.flow.changes[1].count=23,
    d=>d.saved.flow.changes.push({at:at+1,item:'attack_up',count:-50}),
    d=>d.saved.flow.last=now-60001,d=>d.saved.flow.changes.forEach(e=>e.at=now-180000),
    (d,s)=>s.items.crit_rate_up=d.saved.flow.stock.crit_rate_up=192,
    (d,s)=>s.items.crit_mult_up=d.saved.flow.stock.crit_mult_up=23,
    d=>d.hold.crit_mult_up=now+60000,d=>d.saved.usedAt.speed_up=3.5]){
    const d=make(),input=structuredClone(state);
    edit(d,input);
    if (d.saved.usedAt.speed_up===1) d.hold.speed_up=now+60000;
    assert.equal(d.pick(input,now),'crit_rate_up',String(edit));
  }
});

test('a pending speed lot can retain all bottles until the frame decision',async()=>{
  const now=1000000,only={...s,items:{speed_up:49}};
  const d=ready();
  d.auditingSpeed=49;
  assert.equal(d.due(only,now),'speed_up');
  assert.equal(d.pick(only,now),undefined);
  assert.equal(d.pick({...only,items:{speed_up:51}},now),undefined);
  assert.equal(d.pick({...only,items:{speed_up:48}},now),'speed_up');
  const result=await d.attempt({canDose:true,simulate:assert.fail},only,now,()=>false,[{id:'a'}]);
  assert.equal(result,undefined);
  assert.equal(d.hold.speed_up,undefined);
  assert.equal(d.saved.pending,undefined);
  d.auditingSpeed=undefined;
  assert.equal(d.pick(only,now+1),'speed_up');
});

test('a large expired power quote may reserve CPU for one matching opening only',async()=>{
  for (const [item,stock,want] of [['attack_up',24,true],['crit_mult_up',60,true],
      ['attack_up',23,false],['crit_rate_up',70,false]]) {
    const d=ready(),first={...s,items:{[item]:stock}};
    const expire=async(state,now)=>{
      let reads=0;
      const result=await d.attempt({...mock,read:async()=>reads++?{...state,resultLeft:1}:state,
        simulate:async()=>null,dose:()=>assert.fail('expired')},state,now);
      assert.equal(result.reason,'Elixir settlement expired');
      assert.equal(result.stock,stock);
      assert.equal(result.endTick,state.endTick);
    };
    await expire(first,1000);
    const next={...first,endTick:200,phase:'battle',battleLeft:3};
    assert.equal(d.powerRetryWindow(next,18000),want?item:undefined);
    for (const change of [{phase:'result'},{battleLeft:5},{battleLeft:0},{endTick:300},{epoch:2},
        {formation:1},{equipped:1},{progress:1},{items:{[item]:stock+1}},{paused:true},{focused:true},
        {invites:[1]},{waiting:[['b',5]]},{fever:{running:true}},{mode:'seal'}])
      assert.equal(d.powerRetryWindow({...next,...change},18000),undefined);
    assert.equal(d.powerRetryWindow(next,26000),undefined);
    assert.equal(d.saved.pending,undefined);
    assert.equal(d.pick({...first,endTick:200},21000),item);
    await expire({...first,endTick:200},21000);
    assert.equal(d.powerRetryWindow({...next,endTick:300},38000),undefined);
  }
});

test('two matching power expiries give one opening to a waiting large rate stack',async()=>{
  for(const item of ['attack_up','crit_mult_up']){
    const d=ready(),state={...s,items:{[item]:34,crit_rate_up:4959}};
    d.saved.usedAt={crit_rate_up:500};
    const expire=async(endTick,now)=>{
      const current={...state,endTick};
      assert.equal(d.pick(current,now),item);
      let reads=0;
      return d.attempt({...mock,read:async()=>reads++?{...current,resultLeft:1}:current,
        simulate:async()=>null,dose:()=>assert.fail('expired')},current,now);
    };
    assert.equal((await expire(100,1000)).yieldRate,undefined);
    assert.equal((await expire(200,21000)).yieldRate,true);
    const third={...state,endTick:300};
    assert.equal(d.pick(third,41000),'crit_rate_up');
    assert.equal(d.pick({...third,items:{...third.items,speed_up:60}},41000),'speed_up');
    for (const patch of [{epoch:2},{endTick:400},{formation:'new'},{equipped:'new'},{progress:'new'},
        {items:{[item]:35,crit_rate_up:4959}},{items:{[item]:34,crit_rate_up:191}}])
      assert.equal(d.pick({...third,...patch},41000),item);
    assert.equal(d.pick(third,51000),item);
    d.hold.crit_rate_up=60000;
    assert.equal(d.pick(third,41000),item);
    assert.equal(d.saved.pending,undefined);
  }
});

test('small stalled power batches and verified credits yield without reusing their stale prices',async()=>{
  for(const [item,count] of [['attack_up',34],['crit_mult_up',4]]){
    const d=ready();
    d.saved.usedAt={crit_rate_up:500};
    const at=(tick,stock)=>({...s,endTick:tick,items:{attack_up:0,crit_rate_up:4959,crit_mult_up:0,speed_up:0,[item]:stock}});
    for (const [tick,now,stock] of [[100,1000,count],[200,21000,count+2]]) {
      const current=at(tick,stock);
      d.track(current,42,now);
      let reads=0;
      const result=await d.attempt({...mock,read:async()=>reads++?{...current,resultLeft:1}:current,
        simulate:async()=>null,dose:()=>assert.fail('expired')},current,now);
      assert.equal(result.reason,'Elixir settlement expired');
      assert.equal(result.yieldRate,tick===200?true:undefined);
      if (count<24) assert.equal(d.powerRetryWindow({...current,endTick:tick+100,phase:'battle',battleLeft:2},now+18000),undefined);
    }
    const third=at(300,count+8);
    assert.equal(d.pick(third,41000),item);
    d.track(third,42,41000);
    assert.equal(d.pick(third,41000),'crit_rate_up');
    const flow=d.saved.flow;
    for(const changes of [{pid:43},{since:22000},{changes:[]},{changes:[{item,at:40000,count:-1},{item,at:41000,count:7}]}]){
      d.saved.flow={...flow,...changes};
      assert.equal(d.pick(third,41000),item);
    }
    assert.equal(d.saved.pending,undefined);
  }
});

test('a recent ten-member qualification bridges the training gap after a direct tier-ten clear',()=>{
  const build={formation:'rows',progress:'trained',equipped:'gear',epoch:60};
  const state={...build,rateCapped:'a',items:{crit_rate_up:206}};
  const plan={share:2e-13,amount:192,expectedGain:1.604e14};
  const spent={ten:{crit_rate_up:{x:1856,y:506,z:200}}};
  const route={kind:'qualify',need:10,won:4,leader:'a',members:[...'abcdefgh'],contenders:['i','j'],
    hp:96e9,solo:3.32e17,gain:.0294};
  const q={...build,id:'i',at:1000,route};
  const run=(proof=q,s=state,t=52000,dose=plan)=>secondaryDelay(s,dose,1.141e28,undefined,t,spent,proof);
  assert.equal(run(),'preserving rate for ten-member qualification');
  for(const diff of [{epoch:61},{formation:'moved'},{progress:'changed'},{equipped:'new'},{id:'j'}])
    assert.equal(run({...q,...diff}),undefined);
  for(const delta of [{kind:'rematch'},{need:7},{won:5},{leader:'b'},{members:[...'abcdefg']},
      {contenders:['i','a']},{contenders:['i','i']},{contenders:[]},{gain:.009},{solo:3*route.hp}])
    assert.equal(run({...q,route:{...route,...delta}}),undefined);
  assert.equal(run(q,state,999),undefined);
  assert.equal(run(q,state,121000),undefined);
  assert.equal(run(q,{...state,items:{crit_rate_up:1630}}),undefined);
  assert.equal(run(q,state,52000,{...plan,expectedGain:2e22}),undefined);
});

test('thirteen-member rate reservation ignores completed ten-member spending',()=>{
  const build={formation:'rows',progress:'trained',equipped:'gear',epoch:64};
  const state={...build,rateCapped:'a',items:{crit_rate_up:158}};
  const plan={share:1e-13,amount:96,expectedGain:1.26e14};
  const route={kind:'qualify',need:13,won:5,leader:'a',members:[...'abcdefghij'],
    contenders:['k','l','m'],solo:4e17,hp:180e9,gain:1/35};
  const q={...build,id:'k',at:1000,route};
  const run=(proof=q,total=0)=>secondaryDelay(state,plan,2e28,undefined,52000,
    {ten:{crit_rate_up:{a:4000}},thirteen:{crit_rate_up:total?{k:total}:{}}},proof);
  assert.equal(run(),'preserving rate for thirteen-member qualification');
  assert.equal(run(q,3938),undefined);
  for (const diff of [{won:4},{need:10},{members:[...'abcdefghi']},{contenders:['l','k','m']}])
    assert.equal(run({...q,route:{...route,...diff}}),undefined);
});

test('reprice a fresh carry stack ahead of a repeated negligible rate check only after the hold',async()=>{
  const now=Date.now();
  const team={...s,epoch:3,collection:{revision:2,starRevision:3},positions:{a:1},worn:{a:{}},
    formation:'1:water',rateCapped:'a',surplusCarry:'a',contributions:{a:100},
    items:{attack_up:0,crit_mult_up:0,crit_rate_up:58,speed_up:51}};
  const h={samples:160,wins:159,gain:.0063,standardError:.0001,halves:[.0062,.0064]};
  const proof={id:'a',boardRevision:2,starRevision:3,speed:8000,used:1900,position:1,amount:51,
    formation:team.formation,epoch:3,worn:{},captured:now-53000,subPercent:true,
    native:{10:.0063,30:.0063,60:.0063},blocks:[300,460].map(seedStart=>({seedStart,firstTen:h,full:h}))};
  const marker={stock:58,epoch:3,at:now-99000,until:now-1000,carry:'a'};
  for(const [diff,hint,live,expected] of [[{},proof,20,true],[{},proof,10,false],
    [{stock:57},proof],[{epoch:2},proof],[{carry:'other'},proof],[{at:now-180001},proof],
    [{},{...proof,captured:marker.at}],[{},{...proof,amount:50}],[{},{...proof,boardRevision:1}]]) {
    const d=new Dosing();
    for(let i=0;i<3;i++) d.record(team,{event:'round',damage:100});
    d.saved={last:now-218000,usedAt:{speed_up:now-218000,crit_rate_up:now-400000}};
    d.secondary={...marker,...diff};
    d.hold.crit_rate_up=marker.until;
    assert.equal(d.pick(team,now),'crit_rate_up');
    let submitted=false;
    const calls=[];
    const api={canDose:true,read:async()=>team,simulate:async(_,n,p)=>{
      if(p) calls.push(p.item);
      return {epoch:3,damage:3000+(p?(live??20):0),units:[{...unit,dps:100,pos:1,
        uses:{speed_up:1900,crit_rate_up:10},base:{speed:8000,critRate:25,critMult:3}}]};
    },dose:async p=>{submitted=p.item==='speed_up';return {verified:true};}};
    const e=await d.attempt(api,team,now,()=>false,[hint]);
    assert.equal(calls.includes('speed_up'),expected!==undefined);
    assert.equal(submitted,!!expected);
    assert.equal(e.afterRateHold,expected?58:undefined);
    if(expected) assert.equal(d.secondary,undefined);
  }
});

test('a screened stage 20 pair can precede a single speed hint, never a batch or a stale screen',async()=>{
  const at=800000,now=at+19000;
  const fixture=(speed=26)=>{
    const d=ready();
    const items={attack_up:50,crit_mult_up:50,crit_rate_up:152,speed_up:speed};
    const state={...s,formation:'form',progress:'p',equipped:'gear',roster:280,items,
      rateCapped:'a',smallCarrySpeed:8400,stage20Pack:true,fever:{charge:1200}};
    const changes=Object.keys(items).map(item=>({at,item,count:item==='speed_up'?13:50}));
    d.saved={last:at-165000,usedAt:{speed_up:1,crit_rate_up:2,attack_up:3,crit_mult_up:4},
      flow:{epoch:state.epoch,since:1,last:now,stock:{...items},changes}};
    d.hold.crit_rate_up=now+30000;
    const screen=item=>({...state,item,stock:50,ids:['a','b','c']});
    d.prepared={...screen('attack_up'),pair:screen('crit_mult_up')};
    return {d,state};
  };
  const hints=[{id:'a'}];
  // The pilot appends a saved batch even when a single hint is live.
  // Fail the fresh price on purpose to inspect which item was chosen.
  for (const [change,item] of [[{},'speed_up'],[{epoch:12},'attack_up'],
      [{captured:now-900000},'attack_up'],[{spent:true},'attack_up']]) {
    const {d,state}=fixture(39);
    Object.assign(state,{epoch:80,positions:{a:1},worn:{a:{weapon:'w'}},collection:{revision:2,starRevision:3}});
    d.saved.flow.epoch=d.prepared.epoch=d.prepared.pair.epoch=state.epoch;
    const h={samples:160,wins:110,gain:.02,standardError:.004,halves:[.01,.03]};
    const batch={id:'a',boardRevision:2,starRevision:3,speed:8400,used:2,position:1,amount:20,
      formation:state.formation,epoch:state.epoch,worn:state.worn.a,captured:now-1000,
      native:{10:.02,30:.02,60:.02},blocks:[300,460].map(seedStart=>({seedStart,firstTen:h,full:h})),...change};
    if (change.spent) d.saved.usedAt.speed_up=batch.captured;
    const result=await d.attempt({canDose:true,read:()=>{throw Error('price stopped');}},
      state,now,()=>false,[...hints,batch]);
    assert.equal(result.event,'elixir-deferred');
    assert.equal(result.item,item);
  }
  for(const n of [26,39]) {
    const {d,state}=fixture(n);
    assert.equal(d.pick(state,now),'speed_up');
    assert.equal(d.beforeSingleSpeed(state,now,hints),'attack_up');
    assert.equal(d.beforeSingleSpeed(state,now,[]),undefined);
    assert.equal(d.beforeSingleSpeed(state,now,[...hints,{blocks:[]}]),undefined);
    assert.equal(d.beforeSingleSpeed(state,at+150000,hints),undefined);
  }
  for(const edit of [
    (d,s)=>s.focused=true,(d,s)=>s.resultLeft=7.9,(d,s)=>s.stage20Pack=false,(d,s)=>s.endTick++,
    (d,s)=>s.items.attack_up++,(d,s)=>s.progress='changed',(d,s)=>s.fever.charge=1600,
    d=>d.speedProof={},d=>d.auditingSpeed=26,d=>d.prepared.pair.ids[0]='other',
    d=>d.prepared.pair=undefined,d=>d.hold.crit_mult_up=now+1,d=>d.saved.flow.changes.pop(),
    d=>d.saved.usedAt.crit_mult_up=2.5
  ]) {
    const {d,state}=fixture();
    edit(d,state);
    assert.equal(d.beforeSingleSpeed(state,now,hints),undefined);
  }
});

test('preserve a small secondary stack only against current unfilled training demand',()=>{
  const state={...s,rateCapped:'lead',items:{crit_rate_up:30}};
  const proof={epoch:0,at:1000,plan:{need:13,won:5,lead:'lead',expected:.0109,cost:{rate:1015}}};
  const plan={amount:30,share:6.77e-14,expectedGain:2.44e13};
  const run=(p=proof.plan,q=plan,t=41000)=>secondaryDelay(state,q,4.27e28,{...proof,plan:p},t,
    {thirteen:{crit_rate_up:{a:985,k:300}}});
  assert.equal(run(),'preserving rate for thirteen-member training');
  for (const rate of [undefined,0,2716,1.2]) assert.equal(run({...proof.plan,cost:{rate}}),undefined);
  assert.equal(run({...proof.plan,cost:{rate:6}},{...plan,amount:24}),undefined);
  assert.equal(run(proof.plan,{...plan,share:.002}),undefined);
  assert.equal(run(proof.plan,plan,121000),undefined);
});

test('a verified carry stack can settle before another surplus rate check in the twenty-member phase',async()=>{
  const now=Date.now();
  const team={...s,epoch:3,collection:{revision:2,starRevision:3},positions:{a:1},worn:{a:{}},
    raidBest:7,supply20Extra:true,formation:'1:water',rateCapped:'a',surplusCarry:'a',contributions:{a:100},
    items:{attack_up:0,crit_mult_up:0,crit_rate_up:953,speed_up:52}};
  const h={samples:160,wins:159,gain:.0063,standardError:.0001,halves:[.0062,.0064]};
  const proof={id:'a',boardRevision:2,starRevision:3,speed:8000,used:1900,position:1,amount:52,
    formation:team.formation,epoch:3,worn:{},captured:now-68000,subPercent:true,
    native:{10:.0063,30:.0063,60:.0063},blocks:[300,460].map(seedStart=>({seedStart,firstTen:h,full:h}))};
  for(const [change,expected] of [[{},'verified'],[{live:10},'priced'],
    [{items:{crit_rate_up:47}}],[{items:{crit_rate_up:2501}}],[{items:{crit_mult_up:1}}],
    [{state:{raidBest:6}}],[{state:{supply20Extra:false}}],[{state:{surplusCarry:'b'}}],
    [{state:{waiting:[['b',30]]}}],[{speedAge:179999}],[{share:99.999}],
    [{hint:{amount:51}}],[{hint:{boardRevision:1}}],[{hint:{captured:now-120000}}]]) {
    const d=new Dosing(),row={...team,...change.state,items:{...team.items,...change.items}};
    d.record({...row,contributions:{a:change.share??100}},{event:'round',damage:100});
    for(let i=0;i<2;i++) d.record(row,{event:'round',damage:100});
    d.saved={last:now-114000,usedAt:{speed_up:now-(change.speedAge??1200000),crit_rate_up:now-1500000,crit_mult_up:now-114000}};
    assert.equal(d.pick(row,now),'crit_rate_up');
    let priced=false,submitted=false;
    const api={canDose:true,read:async()=>row,simulate:async(_,n,p)=>{
      if(p?.item==='speed_up') priced=true;
      return {epoch:3,damage:3000+(p?(change.live??20):0),units:[{...unit,dps:100,pos:1,
        uses:{speed_up:1900,crit_rate_up:10},base:{speed:8000,critRate:25,critMult:3}}]};
    },dose:async p=>{submitted=p.item==='speed_up';return {verified:true};}};
    const e=await d.attempt(api,row,now,()=>false,[{...proof,...change.hint}]);
    assert.equal(priced,!!expected,JSON.stringify(change));
    assert.equal(submitted,expected==='verified');
    assert.equal(e.beforeSurplusRate,submitted?953:undefined);
  }
});

test('only a current two-stack carry screen can borrow the battle tail from formation search',()=>{
  const now=100000,items={attack_up:51,crit_mult_up:50};
  const battle={...s,phase:'battle',items,battleLeft:2,roster:3,equipped:'eq',formation:'f',progress:'p'};
  const screen=item=>({...battle,item,stock:items[item],ids:['a','b','c']});
  const make=()=>{
    const d=new Dosing();
    d.rounds=Array.from({length:2},()=>({damage:100,byUnit:{a:99}}));
    d.prepared={...screen('attack_up'),pair:screen('crit_mult_up')};
    return d;
  };
  const d=make();
  assert.equal(d.powerPairWindow(battle,now),'attack_up');
  assert.equal(d.powerPairWindow({...battle,battleLeft:.05},now),'attack_up');
  assert.equal(d.pick({...battle,phase:'result'},now),undefined);
  assert.equal(d.saved.pending,undefined);
  for (const patch of [{battleLeft:2.01},{battleLeft:0},{endTick:200},{epoch:1},{formation:'g'},
    {phase:'result'},{paused:true},{focused:true},{mode:'challenge'},{invites:[1]},{waiting:[['c',15]]},
    {fever:{running:true}},{skillActive:true},{progress:'q'},{equipped:'new'},{roster:4},
    {items:{...items,crit_mult_up:51}},{items:{...items,attack_up:52}}])
    assert.equal(d.powerPairWindow({...battle,...patch},now),undefined);
  for (const change of [d=>delete d.prepared.pair,d=>d.prepared.pair.ids[0]='b',
    d=>d.prepared.pair.endTick++,d=>d.prepared.ids.pop(),d=>d.rounds.pop(),
    d=>d.rounds[0].byUnit.a=98,d=>d.hold.crit_mult_up=now+1,d=>d.saved.pending={},
    d=>d.saved.last=now-40000,d=>d.saved.usedAt={attack_up:now-90000}]) {
    const q=make();
    change(q);
    assert.equal(q.powerPairWindow(battle,now),undefined,String(change));
  }
  const speed={...battle,items:{...items,speed_up:52}};
  assert.equal(d.powerPairWindow(speed,now),'attack_up');
  d.speedProof={};
  assert.equal(d.powerPairWindow(speed,now),undefined);
});

test('a deferred speed nomination keeps a matching pair pause through the first live poll only',async()=>{
  const now=100000,d=new Dosing({usedAt:{speed_up:1,attack_up:2,crit_mult_up:3}});
  const items={speed_up:29,attack_up:53,crit_mult_up:53};
  const current={...s,resultLeft:9.6,items,formation:'f',equipped:'e',progress:'p',roster:3};
  d.rounds=Array.from({length:3},()=>({damage:100,byUnit:{a:99}}));
  const quote=item=>({...current,item,stock:items[item],ids:['a','b','c']});
  d.prepared={...quote('attack_up'),pair:quote('crit_mult_up')};
  assert.equal(d.powerPairWindow({...current,phase:'battle',battleLeft:.4},now),'attack_up');
  assert.equal(d.powerPairWindow(current,now,'attack_up'),undefined);
  const result=await d.attempt({canDose:true,dose:assert.fail},current,now);
  assert.equal(result.reason,'no current frame-confirmed speed nominee');
  const next=d.pick(current,now);
  assert.equal(next,'attack_up');
  assert.equal(d.powerPairWindow(current,now,next),next);
  for(const absent of [undefined,0,'crit_mult_up','speed_up'])
    assert.equal(d.powerPairWindow(current,now,absent),undefined);
  for(const change of [{focused:true},{paused:true},{endTick:101},{resultLeft:7.99},{resultLeft:10.1},
    {progress:'q'},{items:{...items,attack_up:54}}])
    assert.equal(d.powerPairWindow({...current,...change},now,next),undefined);
  d.saved.study={};
  assert.equal(d.powerPairWindow(current,now,next),undefined);
});

test('two consecutive expired capped rate quotes free power turns without spending anything',async()=>{
  for (const patch of [{},{epoch:2},{endTick:300},{rateCapped:'b',surplusCarry:'b'},
      {surplusCarry:undefined},{items:{crit_rate_up:2664,attack_up:158}},
      {items:{crit_rate_up:2663,attack_up:23}}]) {
    const d=ready(),state={...s,rateCapped:'a',surplusCarry:'a',
      items:{crit_rate_up:2663,attack_up:158,crit_mult_up:157,speed_up:0}};
    const expire=async(q,now)=>{
      let reads=0;
      assert.equal(d.pick(q,now),'crit_rate_up');
      const event=await d.attempt({...mock,read:async()=>reads++?{...q,resultLeft:1}:q,
        simulate:async()=>null,dose:()=>assert.fail('expired')},q,now);
      assert.equal(event.reason,'Elixir settlement expired');
      assert.equal(d.saved.pending,undefined);
      return event.rateDelay;
    };
    assert.equal(await expire(state,201000),undefined);
    const second={...state,endTick:200,...patch};
    const delay=await expire(second,221000);
    if (Object.keys(patch).length) {
      assert.equal(delay,undefined);
      continue;
    }
    assert.equal(delay,70000);
    for (const ms of [20000,40000,60000]) assert.equal(d.pick(state,221000+ms),'attack_up');
    assert.equal(d.due(state,241000,0,false,false,true),'crit_rate_up');
    assert.equal(d.pick(state,301000),'crit_rate_up');
  }
});

test('the expansion search ceiling never banks idle well stock in the absence of a priced promotion',()=>{
  const state={...s,raidBest:8,well:{},stage20Pack:false,supply20:false,
    rateCapped:'a',surplusCarry:'a',items:{crit_rate_up:2669}};
  const x={amount:192,share:7.51e-15,observedShare:6.86e-15,gain:4.05e14,expectedGain:3.84e14};
  const check=(patch={},plan={})=>secondaryDelay({...state,...patch},{...x,...plan},9.77e29,null,1000);
  for (const raidBest of [8,9]) for (const crit_rate_up of [192,2669,5000,5191,5727]) {
    const patch={raidBest,items:{crit_rate_up}};
    assert.equal(check(patch),undefined);
    assert.equal(check(patch,{amount:3}),'waiting for measured secondary batch');
  }
  for (const patch of [{raidBest:10},{well:null},{stage20Pack:true},{supply20:true},{surplusCarry:'x'},
      {focused:true},{paused:true},{items:{crit_rate_up:5192}}])
    assert.equal(check(patch),undefined);
  for (const plan of [{gain:1e20},{expectedGain:1e20},{observedShare:.001},{share:.001}])
    assert.equal(check({},plan),undefined);
});

test('late well rate expiry yields three results even with two or zero other bottles',async()=>{
  for(const raidBest of [7,8,9,10]) for(const attack_up of [2,0]) {
    const d=ready(),state={...s,raidBest,well:{},stage20Pack:false,supply20:false,rateCapped:'a',
      surplusCarry:'a',items:{crit_rate_up:2578,attack_up,crit_mult_up:0,speed_up:0}};
    for(const endTick of [7300,7400]) {
      let reads=0;
      const q={...state,endTick},now=endTick===7300?201000:221000;
      assert.equal(d.pick(q,now),'crit_rate_up');
      const e=await d.attempt({...mock,read:async()=>reads++?{...q,resultLeft:1}:q,
        simulate:async()=>null,dose:()=>assert.fail('expired')},q,now);
      assert.equal(e.reason,'Elixir settlement expired');
      assert.equal(e.rateDelay,endTick===7400 && [8,9].includes(raidBest)?70000:undefined);
    }
    if ([8,9].includes(raidBest)) {
      for(const ms of [20000,40000,60000]) {
        const item=d.pick(state,221000+ms);
        if (attack_up) assert.equal(item,'attack_up');
        else assert.ok(!item);
      }
      assert.equal(d.due(state,241000,0,false,false,true),'crit_rate_up');
      assert.equal(d.pick(state,301000),'crit_rate_up');
      assert.equal(d.saved.pending,undefined);
    }
  }
});
