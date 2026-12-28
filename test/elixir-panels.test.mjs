import test from 'node:test';
import assert from 'node:assert/strict';
import {observe} from '../renderer.mjs';
import {compareElixirs} from '../elixirs.mjs';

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
