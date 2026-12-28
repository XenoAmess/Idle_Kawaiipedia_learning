import test from 'node:test';
import assert from 'node:assert/strict';
import {encounterProfile,manageHunt} from '../renderer.mjs';
import {huntPlan,HuntController} from '../hunt.mjs';

function fixture() {
  const ids=['a','b'];
  const search={id:'b',name:'B',kind:'star',wins:25};
  const state={equipment:{targetUnitId:'a',extraTargetUnitIds:['b']},stars:{selectedUnitId:'a'},
    collectionSearch:{progress:{'star:b':25},target:{unitId:'b',kind:'star'}},unlockedRares:[1],
    units:Object.fromEntries(['a','b','c','d'].map(id=>[id,{id,name:id,rare:1,constellation:1}]))};
  const c={search,huntIds:ids,huntLimit:3,starId:'a',copies:{b:{star:0}}};
  const s={collection:c,view:'home',mode:'normal',phase:'result',epoch:1,endTick:20,
    resultLeft:5,invites:[],fever:{charge:0}};
  const targets=()=>[state.equipment.targetUnitId,...state.equipment.extraTargetUnitIds];
  const profile=()=>encounterProfile.call({snapshot:()=>s},state,{},targets,u=>u,()=>false,
    ()=>'a',()=>null,()=>[],(_pool,w,t)=>t.length===2?[.5,.3,.1,.1]:t[2]==='c'?[.35,.25,.3,.1]:[.35,.25,.1,.3],
    'hunt',undefined,undefined,undefined,undefined,undefined,undefined,undefined,undefined,[],
    ()=>3,()=>['star','pin'],(state,u)=>u.id==='c'?'c':null);
  const req={action:'append',kind:'',ids,id:'c',epoch:1,endTick:20,search,star:'a',capacity:3};
  let calls=0;
  const commit=async request=>manageHunt.call({snapshot:()=>s},state,(id,kind)=>{
    calls++;
    if (kind) state.collectionSearch.target={unitId:id,kind};
    else state.equipment.extraTargetUnitIds.push(id);
    return true;
  },()=>{},async()=>{},request,()=>3,()=>['star','pin'],targets,()=>false);
  const sim={epoch:1,units:[{id:'d',dps:9},{id:'c',dps:5},{id:'b',dps:1}],damage:450};
  return {s,c,sim,state,profile,commit,req,calls:()=>calls};
}

test('second extra slot uses an eligible tier, preserving both targets and the active guarantee',async()=>{
  const f=fixture(),p=f.profile();
  assert.deepEqual(p.options.map(u=>u.id),['c','d']);
  assert.equal(huntPlan(p,f.sim).id,'c');
  assert.equal(huntPlan({...p,options:p.options.map(u=>({...u,searchChance:.05}))},f.sim),undefined);
  assert.equal((await f.commit(f.req)).verified,true);
  assert.deepEqual(f.state.equipment.extraTargetUnitIds,['b','c']);
  assert.deepEqual(f.state.collectionSearch,{progress:{'star:b':25},target:{unitId:'b',kind:'star'}});
  assert.equal(f.profile().options.length,0);
  assert.equal(await f.commit({...f.req,ids:['a','b','c'],id:'d'}),null);
  assert.equal(f.calls(),1);
});

test('stale review, player takeover and duplicate or unknown choices never enter native selector',async()=>{
  for (const change of [f=>f.s.focused=true,f=>f.s.paused=true,f=>f.s.epoch++,f=>f.s.endTick++,
    f=>f.req.capacity=4,f=>f.state.stars.selectedUnitId='c',f=>f.req.id='a',f=>f.req.id='unknown',
    f=>f.state.equipment.extraTargetUnitIds=['d'],f=>f.c.search=null,f=>f.req.action='other']) {
    const f=fixture();
    change(f);
    assert.equal(await f.commit(f.req),null);
    assert.equal(f.calls(),0);
  }
});

test('renew only one available first copy after a drop, including previously accumulated progress',async()=>{
  const f=fixture();
  f.c.search=null;
  f.state.collectionSearch.target=null;
  const plan=huntPlan(f.profile(),f.sim,false);
  assert.equal(plan.id,'b');
  assert.equal(plan.kind,'star');
  assert.equal(plan.wins,25);
  const req={...f.req,...plan,search:null};
  assert.equal(await f.commit({...req,kind:'relic'}),null);
  assert.equal((await f.commit(req)).verified,true);
  assert.equal(await f.commit(req),null);
  assert.deepEqual(f.state.equipment.extraTargetUnitIds,['b']);
});

test('manual removal and cancellation survive restart, earned drops permit renewal',()=>{
  for (const earned of [false,true]) {
    const f=fixture(),h=new HuntController(null,()=>{});
    h.observe(f.c);
    f.c.copies.b.star=Number(earned);
    h.observe({...f.c,search:null});
    assert.equal(h.saved.holdSearch,!earned);
    const next=new HuntController(h.saved,()=>{});
    next.observe({...f.c,search:null,huntIds:['a']});
    assert.equal(next.saved.holdSlots,true);
  }
});

test('lost save response quarantines the request, verified append is adopted once',async()=>{
  for (const broken of [false,true]) {
    const f=fixture(),h=new HuntController(null,()=>{});
    h.observe(f.c);
    const api={encounters:f.profile,simulate:()=>f.sim,read:()=>f.s,selectSearch:async req=>{
      const result=await f.commit(req);
      f.c.huntIds=['a','b','c'];
      if (broken) throw Error('timeout');
      return result;
    }};
    const first=h.attempt(api,f.s,1000,()=>false);
    if (broken) await assert.rejects(first,/timeout/);
    else assert.equal((await first).verified,true);
    assert.equal(!!h.saved.pending,broken);
    const restart=new HuntController(h.saved,()=>{});
    restart.observe(f.c);
    await restart.attempt(api,f.s,60000,()=>false);
    assert.equal(f.calls(),1);
  }
});
