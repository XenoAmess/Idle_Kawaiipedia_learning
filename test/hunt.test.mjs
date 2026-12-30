import test from 'node:test';
import {EventEmitter} from 'node:events';
import assert from 'node:assert/strict';
import {encounterProfile,manageHunt} from '../renderer.mjs';
import {huntPlan,HuntController,searchPlan} from '../hunt.mjs';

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
  const commit=async (request,canHunt=(_w,u)=>u.constellation>0)=>manageHunt.call({snapshot:()=>s},state,(id,kind)=>{
    calls++;
    if (kind) state.collectionSearch.target={unitId:id,kind};
    else state.equipment.extraTargetUnitIds.push(id);
    return true;
  },()=>{},async()=>{},request,()=>3,()=>['star','pin'],targets,canHunt);
  const sim={epoch:1,units:[{id:'d',dps:9},{id:'c',dps:5},{id:'b',dps:1}],damage:450};
  return {s,c,sim,state,profile,commit,req,calls:()=>calls};
}

test('second extra slot uses an eligible tier, preserving both targets and the active guarantee',async()=>{
  const f=fixture(),p=f.profile();
  assert.deepEqual(p.options.map(u=>u.id),['c','d']);
  assert.equal(p.options[0].tier,'c');
  assert.equal(p.options[0].tierAfter,.3);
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
  const {id,missing}=f.profile().active[1];
  const plan={action:'search',id,...missing[0]};
  assert.equal(plan.kind,'star');
  assert.equal(plan.wins,25);
  const req={...f.req,...plan,search:null};
  assert.equal(await f.commit({...req,kind:'relic'}),null);
  assert.equal((await f.commit(req)).verified,true);
  assert.equal(await f.commit(req),null);
  assert.deepEqual(f.state.equipment.extraTargetUnitIds,['b']);
});

test('manual edits get a persistent grace period and earned drops reopen pricing',()=>{
  for (const earned of [false,true]) {
    const f=fixture(),h=new HuntController(null,()=>{});
    h.observe(f.c);
    f.c.copies.b.star=Number(earned);
    h.observe({...f.c,search:null},100);
    assert.equal(h.saved.next,earned?0:900100);
    const next=new HuntController(h.saved,()=>{});
    assert.equal(next.next,h.saved.next);
    next.observe({...f.c,search:null,huntIds:['a']},200);
    assert.equal(next.saved.next,900200);
  }
});

test('lost save response quarantines the request, verified append is adopted once',async()=>{
  for (const broken of [false,true]) {
    const f=fixture(),h=new HuntController(null,()=>{});
    h.observe(f.c);
    const api={encounters:f.profile,simulate:()=>f.sim,read:()=>f.s,selectSearch:async req=>{
      const result=await f.commit(f.req);
      f.c.huntIds=['a','b','c'];
      if (broken) throw Error('timeout');
      return result;
    }};
    const first=h.apply(api,f.s,1000,{next:['a','b','c'],goal:h.saved.search});
    if (broken) await assert.rejects(first,/timeout/);
    else assert.equal((await first).verified,true);
    assert.equal(!!h.saved.pending,broken);
    const restart=new HuntController(h.saved,()=>{});
    restart.observe(f.c);
    await restart.poll(api,f.s,60000,()=>assert.fail(),()=>false);
    assert.equal(f.calls(),1);
  }
});

test('replace a target and its guarantee via native callbacks, only after identical rehearsal',async()=>{
  for (const failure of ['none','manual','owned','rehearsal','save','short','jewel','spent']) {
    const {state,s,req}=fixture();
    const calls=[];
    const targets=w=>[w.equipment.targetUnitId,...w.equipment.extraTargetUnitIds];
    const drop=(w,k)=>{
      if (failure==='rehearsal') return false;
      w.equipment.extraTargetUnitIds=w.equipment.extraTargetUnitIds.filter(x=>x!==k);
      if (w.collectionSearch.target?.unitId===k) w.collectionSearch.target=null;
      return true;
    };
    const add=(w,k,kind)=>{
      if (!targets(w).includes(k)) w.equipment.extraTargetUnitIds.push(k);
      if (kind) w.collectionSearch.target={unitId:k,kind};
      return true;
    };
    state.equipment.byUnit={c:{items:failure==='jewel'?[{slot:'jewel',quality:6}]:[]}};
    if (failure==='manual') s.collection.search={...s.collection.search,wins:26};
    const r=await manageHunt.call({snapshot:()=>s},state,
      (k,v)=>{calls.push('add');return add(state,k,v);},()=>calls.push('change'),
      async()=>{calls.push('save');return failure!=='save';},
      {...req,action:'optimize',id:'a',q6Pursuit:['c'],
        choices:[{id:'c',kind:'star'},{id:'d',kind:failure==='spent'?'relic':'star'}],next:failure==='short'?['a','c']:['a','c','d'],goal:{id:'c',kind:'star'}},
      ()=>3,()=>failure==='owned'?[]:['star'],targets,(_w,u)=>u.constellation>0,
      k=>{calls.push('drop');return drop(state,k);},add,drop);
    if (failure==='none' || failure==='save') {
      assert.equal(r.verified,failure==='none');
      assert.deepEqual(calls,['drop','add','add','add','change','save']);
      assert.deepEqual(targets(state),['a','c','d']);
      assert.deepEqual(state.collectionSearch.target,{unitId:'c',kind:'star'});
    } else {
      assert.equal(r,null);
      assert.deepEqual(calls,[]);
    }
    assert.deepEqual(state.collectionSearch.progress,{'star:b':25});
  }
});

test('require consensus and material improvement, preserve the order of survivors',()=>{
  const ids=['a','b','c'],search={id:'b',kind:'star'},goal={id:'c',kind:'pin'};
  const r={capacity:3,required:3,current:{ids,score:100},best:{ids:['c','d','a'],score:105,search:goal}};
  assert.deepEqual(huntPlan([r,r,r],ids,search),{next:['a','c','d'],goal});
  for (const diff of [{score:102},{score:NaN},{ids:['a','b']},{search}])
    assert.equal(huntPlan([r,r,{...r,best:{...r.best,...diff}}],ids,search),undefined);
});

test('a vacancy bypasses dilution and disagreement, never accepts a short or stale list',()=>{
  const ids=['a','b'],search={id:'a',kind:'star'};
  const r={capacity:3,required:3,current:{ids,score:100},best:{ids:['b','a','c'],score:95,search}};
  const other={...r,best:{...r.best,ids:['b','a','d']}};
  assert.deepEqual(huntPlan([r,r,other],ids,search),{next:['a','b','c'],goal:search});
  for (const diff of [{capacity:4},{required:2},{best:{...r.best,ids}},
    {best:{...r.best,ids:['a','b','b']}},{current:{ids:['z'],score:100}}])
    assert.equal(huntPlan([r,{...r,...diff},r],ids,search),undefined);
});

test('unlock and old short-list cooldowns reprice immediately without breaking manual grace',()=>{
  const {c}=fixture();
  const saved={ids:c.huntIds,search:{id:'b',kind:'star'},next:1800000};
  for (const before of [saved,{...saved,capacity:2,roster:4}]) {
    const h=new HuntController(before,()=>{});
    h.observe(c,500,4);
    assert.equal(h.next,0);
    assert.equal(h.saved.capacity,3);
    h.next=65000;
    h.observe(c,1000,4);
    assert.equal(h.next,65000);
  }
  const manual=new HuntController({...saved,capacity:2,manualUntil:900000},()=>{});
  manual.observe(c,500,4);
  assert.equal(manual.next,900000);
});

test('a retained lineup uses its own non-gear queue even when a score threshold blocks a swap',()=>{
  const ids=['a','b'],queue=[{id:'a',kind:'lamp',turns:1},{id:'b',kind:'cd',turns:1}];
  const review={capacity:2,required:2,current:{ids,score:100,queue},
    best:{ids:['c','b'],score:101,search:{id:'c',kind:'star'},queue:[]}};
  const plan=searchPlan([review,review,review],{ids,search:null});
  assert.deepEqual(plan,{next:ids,goal:{id:'a',kind:'lamp'},queue});
});

test('rotate only the shared search, count safe results once, survive restart and retire earned items',async()=>{
  const f=fixture(),s=f.s,c=f.c;
  c.huntLimit=2;
  c.copies.a={plate:0};
  const schedule=[{id:'b',kind:'star',turns:4},{id:'a',kind:'plate',turns:1}];
  let h=new HuntController(null,()=>{});
  h.observe(c,500,2);
  let calls=0;
  const api={read:async()=>s,selectSearch:async req=>{
    calls++;
    assert.deepEqual(req.next,['a','b']);
    c.search={...req.goal,wins:0};
    return {verified:true};
  }};
  await h.apply(api,s,1000,{next:c.huntIds,goal:h.saved.search,queue:schedule});
  assert.equal(h.saved.remaining,24);
  for (const diff of [{focused:true},{paused:true},{phase:'battle'},{fever:{running:true}}])
    h.observe(c,1200,2,{...s,endTick:21,...diff});
  for(let i=1;i<=24;i++) {
    s.endTick=20+i;
    if (i===10) h=new HuntController(h.saved,()=>{});
    h.observe(c,1000+i,2,s);
    h.observe(c,1000+i,2,s);
    assert.equal(h.saved.remaining,24-i);
  }
  await h.poll(api,{...s,focused:true},40000,()=>{},()=>false);
  assert.equal(calls,0);
  const events=[];
  await h.poll(api,s,50000,e=>events.push(e),()=>false,true);
  assert.equal(events[0].verified,true);
  assert.equal(events[0].rotate,true);
  assert.equal(calls,1);
  assert.equal(h.saved.search.kind,'plate');
  assert.equal(h.saved.remaining,6);
  assert.equal(h.next,1801000);
  c.copies.b.star=1;
  assert.equal(h.observe(c,51000,2,s).event,'hunt-reprice');
  assert.equal(h.next,0);
  assert.equal(h.saved.queue,undefined);
});

test('three eligible roles keep their weighted shares across reviews and restarts',async()=>{
  const {s,c}=fixture();
  const queue=[{id:'b',kind:'star',turns:4},{id:'a',kind:'lamp',turns:1},{id:'c',kind:'plate',turns:1}];
  c.huntIds=['a','b','c'];
  const api={read:()=>s,selectSearch:req=>{
    assert.deepEqual(req.next,['a','b','c']);
    c.search={...req.goal,wins:0};
    return {verified:true};
  }};
  let saved;
  const save=x=>{saved=structuredClone(x);};
  let h=new HuntController(null,save),now=10,switches=0;
  h.observe(c,now,3,s);
  s.roster=3;
  const refresh=()=>h.apply(api,s,now,{next:c.huntIds,goal:h.saved.search,queue});
  await refresh();
  const counts={a:0,b:0,c:0};
  for (let i=1;i<=1800;i++) {
    s.endTick=i*100;
    now+=20000;
    if (i%11===0) h=new HuntController(saved,save);
    counts[c.search.id]++;
    h.observe(c,now,3,s);
    h.observe(c,now,3,s);
    if (now>=h.next) await refresh();
    await h.poll(api,s,now,e=>{assert.equal(e.verified,true);switches++;},()=>false);
  }
  assert.deepEqual(counts,{a:300,b:1200,c:300});
  assert.equal(switches,150);
});

test('a stale gear review cannot switch a search and relinquishes its cooldown after one minute',async()=>{
  const {s,c}=fixture();
  c.huntLimit=2;
  const h=new HuntController(null,()=>{});
  h.observe(c,500,2);
  h.ready={key:'prior gear',at:500,plan:{next:c.huntIds,goal:{id:'a',kind:'lamp'}}};
  const log=[];
  let captures=0;
  const api={selectSearch:()=>assert.fail('stale write'),encounters:async()=>{captures++;return null;}};
  const poll=now=>h.poll(api,s,now,e=>log.push(e),()=>false);
  await poll(1000);
  assert.equal(h.ready,undefined);
  assert.equal(log[0].reason,'build or control changed');
  s.phase='battle';
  s.battleLeft=8;
  await poll(60999);
  assert.equal(captures,0);
  s.focused=true;
  await poll(61000);
  assert.equal(captures,0);
  s.focused=false;
  await poll(61001);
  assert.equal(captures,1);
});

test('formation replay yields to a vacancy, a missing search, a spent turn or a full board',async()=>{
  for (const reason of ['normal','vacancy','drop','rotation','full','space','manual','player','pending','stop']) {
    const {s,c}=fixture();
    c.huntLimit=reason==='vacancy'?3:2;
    const h=new HuntController(null,()=>{});
    h.observe(c,1,3);
    if (reason==='rotation') h.saved.remaining=0;
    if (['full','space'].includes(reason)) {
      c.search=h.saved.search={id:'b',kind:'sticker'};
      c.boards=[{sticker:Number(reason==='space')}];
      h.saved.queue=[{...c.search,rate:0,turns:1}];
    }
    if (['drop','manual','player','pending','stop'].includes(reason)) {
      c.search=null;
      c.copies.b.star=Number(reason!=='manual');
      h.observe(c,2,3);
    }
    if (reason==='pending') h.saved.pending={};
    s.phase='battle';
    s.battleLeft=8;
    s.focused=reason==='player';
    let captures=0;
    const api={encounters:async()=>{captures++;return null;}};
    const poll=(at,busy)=>h.poll(api,s,at,()=>{},()=>reason==='stop',busy);
    await poll(100,true);
    await poll(101,true);
    assert.equal(captures,Number(['vacancy','drop','rotation','full'].includes(reason)),reason);
    if (reason==='normal') {
      await poll(102,false);
      assert.equal(captures,1);
    }
  }
});

test('only an unchanged in-flight or ready collection quote postpones gear, for at most two minutes',async()=>{
  for (const result of ['plan','no-change','failed','exit','closed']) {
    const {s,c,sim}=fixture();
    const h=new HuntController(null,()=>{});
    c.huntLimit=2;
    h.observe(c,1,3);
    const child=new EventEmitter();
    child.send=()=>{};
    child.kill=()=>{};
    h.spawn=()=>child;
    Object.assign(s,{phase:'battle',battleLeft:8,equipped:'old'});
    const api={read:async()=>s,capture:async()=>({}),simulate:async()=>sim,
      encounters:async()=>({capacity:2,hunted:c.huntIds,search:c.search,listed:[]})};
    assert.equal(h.holdGear(s,100),false);
    await h.poll(api,s,100,()=>{},()=>false);
    const end={...s,phase:'result',endTick:100};
    assert.equal(h.holdGear(end,120099),true);
    assert.equal(h.holdGear(end,120100),false);
    for(const diff of [{epoch:2},{focused:true},{paused:true},{equipped:'new'},{formation:'other'},
      {collection:{...c,huntLimit:3}},{collection:{...c,starRevision:5}}])
      assert.equal(h.holdGear({...end,...diff},101),false);
    const current={ids:c.huntIds,score:1,queue:[]};
    const best=result==='plan'?{ids:['a','c'],score:2,search:{id:'c',kind:'star'}}:current;
    const reviews=Array(3).fill({current,best,required:2,capacity:2});
    if (result==='closed') h.close();
    if (result!=='exit') child.emit('message',result==='failed'?{error:'expired'}:{reviews});
    child.emit('exit');
    assert.equal(h.holdGear(end,50000),result==='plan');
    assert.equal(h.holdGear(end,120100),false);
    h.close();
    assert.equal(h.holdGear(end,50000),false);
  }
});

test('an exhausted full rotation may reactivate a collectible when every forecast improves',()=>{
  const ids=['a','b','c'],goal={id:'d',kind:'sacrament'},queue=[{...goal,turns:4}];
  const reports=[1.013,.997,.986].map(gain=>({capacity:3,required:3,current:{ids,score:100,search:null,queue:[]},
    best:{ids:['d','b','a'],search:goal,queue,score:100+gain}}));
  const plan=reviews=>searchPlan(reviews,{ids,search:null});
  assert.deepEqual(plan(reports),{next:['a','b','d'],goal,queue});
  for(const alter of [r=>r.best.score=100,r=>r.best.score=99,r=>r.best.queue=[],
    r=>r.current.queue=[{id:'a',kind:'star'}],r=>r.best.ids=['a','b','e'],
    r=>r.best.search={id:'a',kind:'lamp'},r=>delete r.current.queue]){
    const copy=structuredClone(reports);
    alter(copy[2]);
    assert.equal(plan(copy),undefined);
  }
  assert.equal(huntPlan(reports,ids,{id:'a',kind:'relic'}),undefined);
});

test('refresh a legacy exhausted cooldown only once and never void manual grace or a pending save',()=>{
  const spent={ids:['a','b','c'],capacity:3,search:null,queue:[],next:1800000,manualUntil:0};
  assert.equal(new HuntController(spent,()=>{}).next,0);
  for(const diff of [{checkedEmpty:true,requiredSearches:0},{pending:{}},{manualUntil:1800000},{search:{id:'a',kind:'star'}}])
    assert.equal(new HuntController({...spent,...diff},()=>{}).next,1800000);
});

test('record an unchanged schedule in battle and rotate in a spare result before the fifth sample',async()=>{
  const {s,c,sim}=fixture();
  c.huntLimit=2;
  const h=new HuntController(null,()=>{});
  h.observe(c,1,3);
  const queue=[{id:'b',kind:'star',turns:4},{id:'a',kind:'pin',turns:1}];
  Object.assign(h.saved,{queue,remaining:3});
  const child=new EventEmitter(),events=[];
  child.send=()=>{};
  h.spawn=()=>child;
  let calls=0;
  Object.assign(s,{phase:'battle',battleLeft:8});
  const api={read:async()=>s,capture:async()=>({}),simulate:async()=>sim,
    encounters:async()=>({capacity:2,hunted:c.huntIds,search:c.search,listed:[]}),
    selectSearch:async req=>{
      calls++;
      assert.deepEqual(req.next,c.huntIds);
      c.search={...req.goal,wins:0};
      return {verified:true};
    }};
  const poll=(at,missing)=>h.poll(api,s,at,e=>events.push(e),()=>false,false,
    missing===undefined?undefined:{missing,collect:true});
  await poll(100);
  for (let i=1;i<=3;i++)
    h.observe(c,100+i,3,{...s,phase:'result',endTick:s.endTick+i});
  const current={ids:c.huntIds,score:1,queue,search:h.saved.search};
  child.emit('message',{reviews:Array(3).fill({current,best:current,required:2,capacity:2})});
  child.emit('exit');
  assert.equal(h.holdGear(s,150),true);
  await poll(200);
  assert.equal(events.at(-1).event,'hunt-schedule');
  assert.equal(h.holdGear(s,201),false);
  assert.equal(h.saved.remaining,0);
  s.phase='result';
  await poll(300,0);
  s.resultLeft=4.9;
  await poll(400,1);
  s.resultLeft=5;
  s.focused=true;
  await poll(500,1);
  s.focused=false;
  assert.equal(calls,0);
  await poll(600,1);
  assert.equal(calls,1);
  assert.equal(events.at(-1).verified,true);
  assert.equal(h.saved.remaining,6);
  assert.equal(h.saved.search.kind,'pin');
});

test('replace a single unusable board guarantee only when ordinary drops alone cover its score',()=>{
  const ids=['a','b','c'],search={id:'b',kind:'sticker'},goal={id:'d',kind:'sacrament'};
  const queue=[{...goal,turns:4,rate:.7}],boards=[{pin:1,sticker:0},{pin:0,sticker:0}];
  const reviews=[1.67,1.65,1.64].map(gain=>({capacity:3,required:3,
    current:{ids,score:100,search,queue:[{...search,rate:0,turns:1}]},
    best:{ids:['d','c','a'],search:goal,score:100+gain,queue}}));
  const choose=(r,layout)=>huntPlan(r,ids,search,layout);
  assert.deepEqual(searchPlan(reviews,{ids,search},boards),{next:['a','c','d'],goal,queue});
  assert.equal(choose(reviews),undefined);
  assert.equal(choose(reviews,[...boards,{pin:0,sticker:1}]),undefined);
  for (const edit of [r=>r.best.score=100.6,r=>r.current.queue[0].rate=.001,
      r=>r.current.queue[0].id='c',r=>r.best.queue[0].rate=0,r=>r.current.queue.push({...goal}),
      r=>r.best.ids=['c','b','d'],r=>r.best.queue[0].kind='sticker',r=>delete r.best.queue]) {
    const next=structuredClone(reviews);
    edit(next[1]);
    assert.equal(choose(next,boards),undefined);
  }
});

test('only selected special units join the native encounter pool and unowned ones stay out',async()=>{
  const {state,s,c,req,commit,calls}=fixture();
  c.boards=[];
  state.units.d.constellation=0;
  const owner={found:0,items:[],inbox:[],equipped:{}};
  state.equipment.byUnit={c:owner};
  const pools=[];
  const profile=()=>encounterProfile.call({snapshot:()=>s},state,{},
    ()=>[state.equipment.targetUnitId,...state.equipment.extraTargetUnitIds],u=>u,id=>['c','d'].includes(id),
    ()=>'a',()=>null,()=>[],pool=>{
      pools.push(pool.map(u=>u.id));
      return pool.map(()=>1/pool.length);
    },'economy',undefined,{1:100},()=>1,null,null,null,null,1,[],()=>3,()=>['star'],()=>null,
    (_w,u)=>u.constellation>0);
  const p=profile();
  assert.deepEqual(p.listed.map(u=>[u.id,u.targetOnly,u.eligible]),[['a',false,true],['b',false,true],['c',true,true]]);
  assert.deepEqual(p.baseline,[.5,.5,0]);
  assert.deepEqual(p.listed.map(u=>u.firstGear),[false,false,true]);
  assert.equal(await commit(req,(_w,u)=>u.id!=='c'),null);
  assert.equal(calls(),0);
  assert.equal((await commit(req)).verified,true);
  assert.deepEqual(profile().baseline,[1/3,1/3,1/3]);
  assert.deepEqual(pools,[['a','b'],['a','b','c']]);
  for (const diff of [{found:1},{items:[{}]},{inbox:[{}]},{pending:{}},{equipped:{jewel:'old'}}]) {
    state.equipment.byUnit.c={...owner,...diff};
    assert.equal(profile().listed[2].firstGear,false);
  }
});

test('a new candidate pool reprices full schedules once without discarding progress or manual control',()=>{
  const {c}=fixture();
  c.huntLimit=2;
  const saved={ids:c.huntIds,capacity:2,search:{id:'b',kind:'star'},next:999,
    roster:3,requiredSearches:1,queue:[{id:'b',kind:'star',turns:1}],remaining:4};
  for (const diff of [{},{pricedRoster:2}]) {
    const h=new HuntController({...saved,...diff},()=>{});
    assert.equal(h.observe(c,1,3).reason,'candidate pool changed');
    assert.equal(h.next,0);
    assert.equal(h.saved.remaining,4);
    assert.equal(h.observe(c,2,3),undefined);
  }
  for (const diff of [{pricedRoster:3},{manualUntil:999},{pending:{}}]) {
    const h=new HuntController({...saved,...diff},()=>{});
    assert.equal(h.observe(c,1,3),undefined);
    assert.equal(h.next,999);
  }
});

test('an auto-equipped first item immediately retires the one-time quote without a search write',async()=>{
  const {s,c}=fixture();
  s.roster=c.huntLimit=2;
  s.worn={a:{weapon:'old'},b:{weapon:null,jewel:null}};
  const h=new HuntController(null,()=>{});
  h.observe(c,1,2,s);
  const queue=[{id:'b',kind:'star',turns:1}];
  await h.apply({},s,2,{next:c.huntIds,goal:h.saved.search,queue});
  assert.equal(h.saved.emptyPairs,1);
  assert.equal(h.observe(c,3,2,s),undefined);
  const restart=new HuntController(h.saved,()=>{});
  s.worn.b.jewel='new';
  assert.equal(restart.observe(c,4,2,s).reason,'empty equipment slots changed');
  assert.equal(restart.next,0);
  assert.equal(restart.observe(c,5,2,s),undefined);
  assert.deepEqual(restart.saved.queue,queue);
});

test('an obsolete full quote can run alongside formation after a restart, a routine review cannot',async()=>{
  for (const reason of ['new','acquired','legacy','routine','manual','pending','focus','changed']) {
    const {s,c}=fixture();
    s.roster=c.huntLimit=2;
    s.phase='battle';
    s.battleLeft=8;
    s.worn={a:{weapon:'w'},b:{jewel:reason==='acquired'?'j':null}};
    const saved={ids:c.huntIds,capacity:2,search:{id:'b',kind:'star'},next:reason==='routine'?1:500,
      roster:2,pricedRoster:reason==='new'?1:2,queue:[{id:'b',kind:'star',turns:1}],remaining:4};
    if (reason==='acquired' || reason==='routine') saved.emptyPairs=1;
    if (reason==='manual') saved.manualUntil=500;
    if (reason==='pending') saved.pending={};
    if (reason==='focus') s.focused=true;
    const h=new HuntController(saved,()=>{});
    h.observe(c,10,2,s);
    const resumed=new HuntController(h.saved,()=>{});
    if (reason==='changed') c.huntIds=['b','a'];
    let calls=0;
    const api={encounters:async()=>{calls++;return null;}};
    for (const at of [11,12]) await resumed.poll(api,s,at,()=>{},()=>false,true);
    assert.equal(calls,Number(['new','acquired','legacy'].includes(reason)),reason);
  }
});

test('retire a first Q6 quote on inventory arrival even before the gear review',async()=>{
  const {s,c}=fixture();
  s.roster=c.huntLimit=2;
  c.q6Jewels=[];
  const h=new HuntController(null,()=>{});
  h.observe(c,1,2,s);
  const queue=[{id:'b',kind:'star',turns:1}];
  await h.apply({},s,2,{next:c.huntIds,goal:h.saved.search,queue,q6Pursuit:['a']});
  c.q6Jewels=['b'];
  assert.equal(h.observe(c,3,2,s),undefined);
  c.q6Jewels.push('a');
  const restart=new HuntController(h.saved,()=>{});
  assert.equal(restart.observe(c,4,2,s).reason,'jewel inventory changed');
  assert.equal(restart.next,0);
  await restart.apply({},s,5,{next:c.huntIds,goal:h.saved.search,queue,q6Pursuit:[]});
  assert.equal(restart.observe(c,6,2,s),undefined);
  assert.equal(restart.next,1800005);
});

test('first Q6 jewel valuation requires an open bag, a lower worn jewel and no Q6 in reserve',()=>{
  const {state,s,c}=fixture();
  c.boards=[];
  const a={instanceId:'j',slot:'jewel',quality:3};
  const profile=()=>encounterProfile.call({snapshot:()=>s},state,{},()=>c.huntIds,u=>u,()=>false,
    ()=>'a',()=>null,()=>[],pool=>pool.map(()=>1/pool.length),'economy',null,{1:1},()=>0,null,null,null,null,10,[],
    ()=>3,()=>[],()=>null,()=>true,()=>space);
  const owner={equipped:{jewel:'j'},items:[a],inbox:[]};
  state.equipment.byUnit={a:owner};
  let space=2;
  assert.equal(profile().listed[0].seekJewel,true);
  space=1;
  assert.equal(profile().listed[0].seekJewel,false);
  space=9;
  for (const diff of [{items:[a,{slot:'jewel',quality:6}]},{pending:{}},{inbox:[a]},{equipped:{}},
    {items:[{...a,quality:6}]},{items:[{...a,locked:true}]},{items:[{...a,legacy:true}]}]) {
    state.equipment.byUnit.a={...owner,...diff};
    assert.equal(profile().listed[0].seekJewel,false);
  }
});

test('a vacant slot or spent guarantee can reprice a stale build once without applying it',async()=>{
  for (const reason of ['empty','vacancy','full','manual','takeover','old','no goal']) {
    const {s,c}=fixture();
    if (reason!=='vacancy') c.huntLimit=2;
    if (!['vacancy','full'].includes(reason)) c.search=null;
    const h=new HuntController(null,()=>{});
    h.observe(c,500,2);
    if (reason==='manual') h.saved.manualUntil=999999;
    const plan={next:reason==='vacancy'?[...c.huntIds,'c']:c.huntIds,
      goal:reason==='no goal'?null:{id:'a',kind:'lamp'}};
    const stale={at:500,key:'old formation',epoch:reason==='takeover'?0:s.epoch,plan};
    const now=reason==='old'?120500:2000;
    let reads=0;
    const api={encounters:async()=>{reads++;return null;},selectSearch:()=>assert.fail('stale search'),
      manageHunt:()=>assert.fail('stale lineup')};
    const log=[],poll=at=>h.poll(api,s,at,e=>log.push(e),()=>false);
    h.ready=stale;
    await poll(now);
    const urgent=['empty','vacancy'].includes(reason);
    assert.equal(!!log[0].retryEmpty,urgent);
    assert.equal(h.ready,undefined);
    s.phase='battle';
    s.battleLeft=9;
    s.focused=true;
    await poll(now+3000);
    assert.equal(reads,0);
    s.focused=false;
    if (reason==='empty') {
      await poll(now+4000);
      assert.equal(reads,1);
    } else if (urgent) {
      h.ready=stale;
      await poll(now+4000);
      assert.equal(log.at(-1).retryEmpty,undefined);
      assert.equal(h.next,now+64000);
    } else assert.equal(h.next,now+60000);
  }
});

test('split high margins get one early fresh price, with no target or pity writes',async()=>{
  const {s,c,sim}=fixture();
  c.huntLimit=2;
  Object.assign(s,{phase:'battle',battleLeft:8});
  const h=new HuntController(null,()=>{});
  h.observe(c,1,3);
  const queue=[{id:'b',kind:'star',turns:4}];
  Object.assign(h.saved,{queue,remaining:17});
  const events=[],child=new EventEmitter();
  let quotes=0;
  child.send=()=>{quotes++};
  h.spawn=()=>child;
  const api={read:async()=>s,capture:async()=>({}),simulate:async()=>sim,
    encounters:async()=>({capacity:2,hunted:c.huntIds,search:c.search,listed:[]}),
    selectSearch:()=>assert.fail('divided finalists')};
  const poll=(at,busy=false)=>h.poll(api,s,at,e=>events.push(e),()=>false,busy);
  const current={ids:c.huntIds,score:1,queue,search:h.saved.search};
  const review=id=>({current,best:{ids:['a',id],score:1.2,search:{id,kind:'pin'}},capacity:2,required:2});
  const finish=()=>{
    child.emit('message',{reviews:['c','d','c'].map(review)});
    child.emit('exit');
  };
  await poll(100);
  finish();
  await poll(200);
  assert.equal(events.find(e=>e.event==='hunt-review').split.length,3);
  const saved=structuredClone(h.saved);
  assert.equal(saved.remaining,17);
  assert.equal(saved.next,180200);
  assert.equal(saved.recheck,true);
  await poll(180199,true);
  s.focused=true;
  await poll(180200,true);
  assert.equal(quotes,1);
  s.focused=false;
  await poll(180201,true);
  assert.equal(quotes,2);
  finish();
  await poll(180202);
  assert.equal(h.saved.next,1980202);
  assert.equal(h.saved.recheck,false);
  assert.equal(h.saved.remaining,17);
  assert.equal(c.search.wins,25);
});

test('recover one interrupted disagreement timer only for its exact unchanged schedule',()=>{
  const {s,c}=fixture();
  c.huntLimit=2;
  const ids=c.huntIds,search={id:'b',kind:'star'},queue=[{...search,turns:4}];
  const saved={capacity:2,ids,search,queue,next:1900000};
  const review={time:new Date(90000).toISOString(),event:'hunt-review',required:2,capacity:2,
    current:{ids,search},best:{ids:['a','c']},margins:[.18,.2,.21]};
  const schedule={time:new Date(100014).toISOString(),event:'hunt-schedule',queue};
  const restore=(state,patch={},record=schedule,game=s)=>{
    const h=new HuntController({...saved,...state},()=>{});
    return h.resume(game,[{...review,...patch},record],400000);
  };
  assert.equal(restore().next,280000);
  assert.equal(restore({recheck:false},{split:[1,2,3]}),undefined);
  assert.equal(restore({recheck:false}).next,280000);
  for (const state of [{pending:{}},{manualUntil:500000},{recheck:true},{next:1905000}])
    assert.equal(restore(state),undefined);
  for (const patch of [{plan:{}},{required:1},{margins:[.4,.03,.4]},{margins:[.5,.4,NaN]},
      {current:{ids:['b','a'],search}}]) assert.equal(restore({},patch),undefined);
  assert.equal(restore({}, {},{...schedule,queue:[]}),undefined);
  assert.equal(restore({}, {},schedule,{...s,focused:true}),undefined);
});

test('a star cap or a changed focus retires the prior hunt price without spending the queue',async()=>{
  for (const kind of ['active','other','changed']) {
    const {s,c}=fixture();
    s.roster=c.huntLimit=2;
    c.starId='outside';
    c.starCount=198;
    c.copies.a={star:199};
    const h=new HuntController(null,()=>{});
    h.observe(c,1,2,s);
    const queue=[{id:'b',kind:'star',turns:1}];
    const plan={next:c.huntIds,goal:h.saved.search,queue};
    await h.apply({},s,2,plan);
    c.starCount++;
    assert.equal(h.observe(c,3,2,s),undefined);
    if (kind==='active') c.starCount++;
    if (kind==='other') c.copies.a.star++;
    if (kind==='changed') c.starId='a';
    for (const extra of [{manualUntil:88},{pending:{}}]) {
      const held=new HuntController({...h.saved,...extra},()=>{});
      assert.equal(held.observe(c,4,2,s),undefined);
    }
    const r=new HuntController(h.saved,()=>{});
    assert.equal(r.observe(c,5,2,s).reason,kind==='changed'?'star focus changed':'personal star cap reached');
    assert.equal(r.next,0);
    assert.equal(r.saved.remaining,h.saved.remaining);
    assert.equal(r.observe(c,6,2,s),undefined);
    await r.apply({},s,7,plan);
    assert.equal(r.observe(c,8,2,s),undefined);
    assert.equal(r.next,1800007);
  }
});

test('migrate legacy partial schedules only when free to reprice',()=>{
  const saved={ids:['a','b'],capacity:2,search:{id:'b',kind:'lamp'},next:15000,
    queue:[{id:'b',kind:'lamp',turns:1}],remaining:1};
  const next=diff=>new HuntController({...saved,...diff},()=>{}).next;
  assert.equal(next({}),0);
  for (const hold of [{manualUntil:15000},{pending:{}},{requiredSearches:1}])
    assert.equal(next(hold),15000);
});

test('full boards survive duplicate stock but protect first copies, layout and final live version',async()=>{
  const {s,c,sim}=fixture();
  const h=new HuntController(null,()=>{});
  Object.assign(c,{huntLimit:2,revision:3,boards:[{pin:0,sticker:0}],
    mounted:{'pin/a':2},free:[{kind:'sticker',id:'b',count:1}]});
  h.observe(c,1,3);
  const child=new EventEmitter();
  child.send=()=>{};
  h.spawn=()=>child;
  Object.assign(s,{phase:'battle',battleLeft:8,equipped:'old'});
  const api={read:async()=>s,capture:async()=>({}),simulate:async()=>sim,
    encounters:async()=>({capacity:2,hunted:c.huntIds,search:c.search,listed:[]})};
  await h.poll(api,s,100,()=>{},()=>false);
  c.revision++;
  c.free[0].count++;
  c.free.push({kind:'pin',id:'a',count:1});
  assert.ok(h.holdGear(s,102));
  for(const diff of [{mounted:{'pin/a':1,'pin/b':1}},{free:[]},
    {free:[...c.free,{kind:'pin',id:'b',count:1}]},{boards:[{pin:0,sticker:1}]},
    {starRevision:20},{mounted:undefined}])
    assert.equal(h.holdGear({...s,collection:{...c,...diff}},103),false);
  const goal={id:'c',kind:'star'};
  const current={ids:c.huntIds,score:1,queue:[]};
  const best={ids:['a','c'],score:2,queue:[{...goal,turns:1}],search:goal};
  child.emit('message',{reviews:Array(3).fill({current,best,required:2,capacity:2})});
  child.emit('exit');
  let revision;
  api.selectSearch=async req=>{revision=req.boardRevision;return null;};
  Object.assign(s,{phase:'result',resultLeft:5});
  await h.poll(api,s,105,()=>{},()=>false);
  assert.equal(revision,4);
});

test('prioritize an empty guarantee with a prepared plan, never routine repricing or control changes',async()=>{
  const {s,c,sim}=fixture();
  c.huntLimit=2;
  c.search=null;
  const h=new HuntController(null,()=>{});
  h.observe(c,1,3);
  const child=new EventEmitter();
  child.send=()=>{};
  h.spawn=()=>child;
  let writes=0;
  const api={read:()=>s,capture:()=>({}),simulate:()=>sim,
    encounters:()=>({capacity:2,hunted:c.huntIds,search:null,listed:[]}),
    selectSearch:req=>{
      writes++;
      c.search=req.goal;
      c.huntIds=req.next;
      return {verified:true};
    }};
  const poll=at=>h.poll(api,s,at,()=>{},()=>false);
  Object.assign(s,{phase:'battle',battleLeft:9});
  await poll(100);
  assert.equal(h.needsHandoff({...s,phase:'result'}),false);
  const goal={id:'c',kind:'star'},current={ids:c.huntIds,score:1,queue:[]};
  const best={ids:['a','c'],score:2,search:goal,queue:[{...goal,turns:1}]};
  child.emit('message',{reviews:Array(3).fill({current,best,required:2,capacity:2})});
  child.emit('exit',0);
  assert.equal(h.needsHandoff(s),false);
  s.phase='result';
  for (const change of [{paused:true},{focused:true},{invites:[3]},{resultLeft:4.99},
    {angelReady:{}},{collection:{...c,search:goal}},{collection:{...c,huntLimit:3}}])
    assert.equal(h.needsHandoff({...s,...change}),false);
  assert.ok(h.needsHandoff(s));
  assert.equal(writes,0);
  await poll(200);
  assert.equal(writes,1);
  assert.deepEqual(h.saved.search,goal);
  assert.equal(h.needsHandoff(s),false);
  h.ready={plan:{goal:{id:'a',kind:'pin'},next:c.huntIds}};
  assert.equal(h.needsHandoff(s),false);
  h.saved.capacity=c.huntLimit=3;
  h.ready.plan.next=['a','c','b'];
  assert.ok(h.needsHandoff(s));
});

test('a roster change waits out a short result and rechecks the quote at the next opening',async()=>{
  for (const scenario of ['ok','changed','refused']) {
    const {s,c,sim}=fixture(),logs=[];
    const h=new HuntController(null,()=>{});
    c.huntLimit=2;
    h.observe(c,1,3);
    const child=new EventEmitter();
    child.send=()=>{};
    h.spawn=()=>child;
    Object.assign(s,{phase:'battle',battleLeft:8,formation:'old'});
    let writes=0;
    const api={read:async()=>s,capture:async()=>({}),simulate:async()=>sim,
      selectSearch:async req=>{
        writes++;
        assert.equal(req.endTick,120);
        if (scenario==='refused') return null;
        c.huntIds=req.next;
        c.search=req.goal;
        return {verified:true};
      },
      encounters:async()=>({capacity:2,hunted:c.huntIds,search:c.search,listed:[]})};
    const poll=now=>h.poll(api,s,now,e=>logs.push(e),()=>false);
    await poll(100);
    const current={ids:c.huntIds,score:1,queue:[]};
    const goal={id:'c',kind:'star'},best={ids:['a','c'],score:2,search:goal,queue:[{...goal,turns:1}]};
    child.emit('message',{reviews:Array(3).fill({current,best,required:2,capacity:2})});
    child.emit('exit',0);
    Object.assign(s,{phase:'result',resultLeft:3.25});
    await poll(150);
    assert.ok(h.ready);
    assert.equal(writes,0);
    s.endTick+=100;
    s.resultLeft=9;
    if (scenario==='changed') c.starRevision=2;
    await poll(201);
    assert.equal(h.ready,undefined);
    assert.equal(writes,scenario==='changed'?0:1);
    assert.deepEqual(h.saved.ids,scenario==='ok'?['a','c']:['a','b']);
    if (scenario==='refused') assert.equal(logs.at(-1).resultLeft,9);
  }
});

test('a working hunt lets a confirmed formation use a settlement, then discards the previous layout price',async()=>{
  const {s,c,sim}=fixture(),logs=[];
  const h=new HuntController(null,()=>{});
  c.huntLimit=2;
  h.observe(c,1,3);
  const child=new EventEmitter();
  child.send=()=>{};
  h.spawn=()=>child;
  Object.assign(s,{phase:'battle',battleLeft:8,formation:'old'});
  const api={read:async()=>s,capture:async()=>({}),simulate:async()=>sim,
    selectSearch:()=>assert.fail('no write from stale layout'),
    encounters:async()=>({capacity:2,hunted:c.huntIds,search:c.search,listed:[]})};
  const poll=now=>h.poll(api,s,now,e=>logs.push(e),()=>false);
  await poll(100);
  assert.equal(h.child,child);
  Object.assign(s,{phase:'result',resultLeft:9});
  assert.equal(h.yieldsToConfirmedSwap(s),true);
  for (const diff of [{paused:true},{focused:true},{collection:{...c,huntLimit:3}},
    {collection:{...c,search:null}},{collection:{...c,huntIds:['b','a']}}])
    assert.equal(h.yieldsToConfirmedSwap({...s,...diff}),false);
  h.saved.remaining=0;
  assert.equal(h.yieldsToConfirmedSwap(s),false);
  h.saved.remaining=5;
  const current={ids:c.huntIds,score:1,queue:[]};
  const goal={id:'c',kind:'star'},best={ids:['a','c'],score:2,search:goal,queue:[{...goal,turns:1}]};
  child.emit('message',{reviews:Array(3).fill({current,best,required:2,capacity:2})});
  child.emit('exit');
  assert.ok(h.ready);
  s.formation='new';
  await poll(1000);
  assert.equal(h.ready,undefined);
  assert.equal(logs.at(-1).event,'hunt-deferred');
  assert.deepEqual(h.saved.ids,c.huntIds);
  assert.equal(h.saved.remaining,5);
});

test('a focus reprice cannot strand an expired rotation or reset its review deadline',async()=>{
  for(const remaining of [0,1,2,3]) {
    const {s,c,sim}=fixture(),log=[];
    s.roster=3;
    c.huntLimit=2;
    c.copies.a={plate:0};
    const h=new HuntController(null,()=>{});
    h.observe(c,1,3,s);
    const queue=[{id:'b',kind:'star',turns:4},{id:'a',kind:'plate',turns:1}];
    await h.apply({},s,10,{next:c.huntIds,goal:h.saved.search,queue});
    h.saved.remaining=remaining;
    c.starId='c';
    s.phase='battle';
    s.battleLeft=8;
    assert.equal(h.observe(c,100,3,s).reason,'star focus changed');
    const child=new EventEmitter();
    let prices=0,kills=0,writes=0;
    child.kill=()=>{kills++};
    child.send=()=>{prices++};
    h.spawn=()=>child;
    const api={read:async()=>s,capture:async()=>({}),simulate:async()=>sim,
      encounters:async()=>({capacity:2,hunted:c.huntIds,search:c.search,listed:[]}),
      selectSearch:async req=>{
        assert.deepEqual(req.next,c.huntIds);
        assert.deepEqual(req.goal,{id:'a',kind:'plate'});
        writes++;
        c.search={...req.goal,wins:0};
        return {verified:true};
      }};
    const poll=at=>h.poll(api,s,at,e=>log.push(e),()=>false);
    await poll(200);
    assert.equal(prices,Number(remaining>2));
    s.phase='result';
    for(let i=1;i<=remaining;i++){
      s.endTick++;
      h.observe(c,i*20000,3,s);
    }
    s.focused=true;
    await poll(65000);
    assert.equal(writes,0);
    s.focused=false;
    await poll(66000);
    assert.equal(writes,1);
    assert.equal(kills,prices);
    child.emit('message',{error:'late worker'});
    assert.equal(log.at(-1).rotate,true);
    assert.equal(h.saved.remaining,6);
    assert.equal(h.next,0);
    s.phase='battle';
    await poll(67000);
    assert.equal(prices,kills+1);
    h.close();
  }
});

test('a passive first copy retires only the old queue and preserves time spent on the active guarantee',async()=>{
  for (const remaining of [0,1,13]) {
    const {c,s}=fixture();
    c.huntIds=['a','b','c'];
    c.copies.a={relic:0,plate:0};
    c.copies.c={lamp:0};
    const queue=[{id:'b',kind:'star',turns:4},{id:'c',kind:'lamp',turns:1},{id:'a',kind:'plate',turns:1}];
    let saved;
    const save=x=>{saved=structuredClone(x)};
    const h=new HuntController(null,save);
    h.observe(c,1,3,s);
    await h.apply({},s,2,{next:c.huntIds,goal:h.saved.search,queue});
    h.saved.remaining=remaining;
    c.copies.a.plate=1;
    s.endTick++;
    const event=h.observe(c,3,3,s);
    assert.equal(event.reason,'queued item acquired');
    assert.equal(saved.queue,undefined);
    assert.equal(saved.remaining,Math.max(0,remaining-1));
    const resumed=new HuntController(saved,save);
    resumed.observe(c,4,3,s);
    s.endTick++;
    resumed.observe(c,5,3,{...s,focused:true});
    assert.equal(saved.remaining,Math.max(0,remaining-1));
    resumed.observe(c,6,3,s);
    const changed=[queue[0],queue[1],{id:'a',kind:'relic',turns:1}];
    const result=await resumed.apply({},s,7,{next:c.huntIds,goal:resumed.saved.search,queue:changed});
    assert.equal(result.remaining,Math.max(0,remaining-2));
    assert.equal(saved.remaining,result.remaining);
    assert.equal(saved.queue[2].kind,'relic');
    assert.equal(c.search.wins,25);
    const api={read:()=>s,selectSearch:req=>{c.search=req.goal;return {verified:true}}};
    await resumed.apply(api,s,8,{next:c.huntIds,goal:{id:'c',kind:'lamp'},queue:changed,rotate:true});
    assert.equal(saved.remaining,6);
  }
});

test('a passive drop can start repricing during a formation search before the current owner runs out',async()=>{
  for(const fault of ['ok','restart','still scheduled','player','manual','late','invalid count']) {
    const {s,c}=fixture();
    c.huntIds=['a','b','c'];
    c.copies={a:{relic:0},b:{star:0},c:{sacrament:1}};
    const queue=[{id:'b',kind:'star',turns:4},{id:'c',kind:'sacrament',turns:1},{id:'a',kind:'relic',turns:1}];
    const saved={ids:c.huntIds,capacity:3,queue,roster:3,pricedRoster:3,remaining:3,
      search:{id:'b',kind:'star'},next:0};
    if(fault==='still scheduled') c.copies.c.sacrament=0;
    let h=new HuntController(saved,()=>{});
    h.observe(c,1,3,s);
    assert.equal(h.saved.remaining,2);
    if(fault==='restart') h=new HuntController(h.saved,()=>{});
    if(fault==='invalid count') h.saved.remaining=-1;
    if(fault==='manual') h.saved.manualUntil=1000;
    Object.assign(s,{roster:3,phase:'battle',battleLeft:fault==='late'?4.9:8,focused:fault==='player'});
    let captures=0;
    const api={encounters:async()=>{captures++;return null;}};
    for(const at of [10,11]) await h.poll(api,s,at,()=>{},()=>false,true);
    assert.equal(captures,Number(['ok','restart'].includes(fault)),fault);
    assert.equal(h.saved.remaining,fault==='invalid count'?-1:2);
    assert.equal(c.search.wins,25);
  }
});

test('an earned guarantee can hand off once in the same settlement before FEVER while repricing stays due',async()=>{
  for (const fault of ['ok','manual','focus','paused','tick','epoch','short','ready','late','owned','changed','stop']) {
    const {s,c}=fixture();
    const queue=[{id:'a',kind:'plate',turns:4},{id:'b',kind:'star',turns:1},{id:'c',kind:'pin',turns:1}];
    c.huntIds=['a','b','c'];
    c.copies={a:{plate:0},b:{star:1},c:{pin:1}};
    const h=new HuntController({ids:c.huntIds,capacity:3,queue,search:{id:'b',kind:'star'},
      next:1800000,manualUntil:fault==='manual'?99999:0},()=>{});
    s.fever.charge=1778;
    c.search=null;
    if (fault==='focus') s.focused=true;
    h.observe(c,1000,3,s);
    s.focused=false;
    if (fault==='tick') s.endTick++;
    if (fault==='epoch') s.epoch++;
    if (fault==='short') s.resultLeft=4.95;
    if (fault==='ready') s.fever.ready=true;
    if (fault==='late') s.fever.charge=1790;
    if (fault==='paused') s.paused=true;
    if (fault==='owned') c.copies.a.plate=1;
    if (fault==='changed') c.search={id:'c',kind:'relic'};
    const events=[],calls=[];
    const api={read:async()=>s,selectSearch:async req=>{
      calls.push(req);
      assert.deepEqual(req.next,c.huntIds);
      assert.deepEqual(req.earned,{id:'b',kind:'star'});
      assert.deepEqual(req.goal,{id:'a',kind:'plate'});
      c.search=req.goal;
      return {verified:true};
    }};
    for(let i=0;i<2;i++) await h.poll(api,s,1001+i,e=>events.push(e),()=>fault==='stop',true);
    assert.equal(calls.length,Number(fault==='ok'),fault);
    if (fault!=='ok') continue;
    assert.equal(events[0].verified,true);
    assert.equal(h.saved.next,0);
    assert.equal(h.saved.recheck,true);
    assert.equal(h.saved.queue,undefined);
    assert.equal(h.saved.pending,undefined);
    assert.equal(h.saved.remaining,24);
    h.observe(c,2000,3,{...s,endTick:s.endTick+100});
    assert.equal(h.saved.remaining,23);
  }
});

test('late guarantee recovery rehearses an in-place switch and never permits a roster change',async()=>{
  for (const fault of ['ok','swap','late','short','unearned','owned','manual','missing','no proof','other']) {
    const {s,c,state,req}=fixture();
    c.huntLimit=2;
    c.search=state.collectionSearch.target=null;
    c.copies={a:{plate:0},b:{star:1}};
    s.fever.charge=fault==='late'?1790:1778;
    const order={...req,action:'optimize',id:'a',search:null,capacity:2,next:req.ids,
      earned:{id:'b',kind:'star'},goal:{id:'a',kind:'plate'}};
    if (fault==='swap') order.next=['a','c'];
    if (fault==='short') s.resultLeft=4.99;
    if (fault==='unearned') c.copies.b.star=0;
    if (fault==='owned') c.copies.a.plate=1;
    if (fault==='manual') state.collectionSearch.target={unitId:'a',kind:'pin'};
    if (fault==='no proof') delete order.earned;
    if (fault==='other') order.earned.id='c';
    const calls=[];
    const set=(w,id,kind)=>{calls.push(w===state?'actual':'copy');w.collectionSearch.target={unitId:id,kind};return true};
    const result=await manageHunt.call({snapshot:()=>s},state,(...a)=>set(state,...a),()=>{},
      async()=>{calls.push('save')},order,()=>2,()=>fault==='missing'?[]:['plate'],
      w=>[w.equipment.targetUnitId,...w.equipment.extraTargetUnitIds],()=>true,assert.fail,set,assert.fail);
    assert.deepEqual(calls,fault==='ok'?['copy','actual','save']:[],fault);
    if (fault==='ok') assert.equal(result.verified,true);
    else assert.equal(result,null);
    assert.deepEqual(state.collectionSearch.progress,{'star:b':25});
  }
});

test('two first copies in one FEVER retain only the one missing handoff until a safe result',async()=>{
  for (const fault of ['ok','active remains','manual','changed','focus','expired','owned','outside','restart','late']) {
    const {s,c}=fixture();
    c.huntIds=['a','b','c'];
    c.copies={a:{plate:0},b:{star:0},c:{pin:1}};
    s.fever.running=true;
    const queue=[{id:'b',kind:'star',turns:4},{id:'c',kind:'pin',turns:1},{id:'a',kind:'plate',turns:1}];
    let h=new HuntController({ids:c.huntIds,capacity:3,queue,remaining:13,search:{id:'b',kind:'star'},
      next:0,manualUntil:fault==='manual'?900000:0},()=>{});
    const first=h.observe(c,1000,3,s);
    assert.equal(first.reason,'queued item acquired');
    assert.equal(h.saved.queue,undefined);
    assert.equal(h.saved.remaining,13);
    assert.equal(h.saved.next,0);
    if (fault==='restart') h=new HuntController(h.saved,()=>{});
    if (fault==='focus') h.observe(c,1500,3,{...s,focused:true});
    if (fault==='outside') s.fever.running=false;
    if (fault==='owned') c.copies.a.plate=1;
    if (fault==='changed') s.epoch++;
    if (fault!=='active remains') {
      c.copies.b.star=1;
      c.search=null;
    }
    s.endTick+=100;
    const at=fault==='expired'?301000:41000;
    h.observe(c,at,3,s);
    const calls=[];
    const api={read:()=>s,selectSearch:req=>{
      assert.equal(s.fever.running,false);
      calls.push(req);
      c.search=req.goal;
      return {verified:true};
    }};
    const poll=now=>h.poll(api,s,now,()=>{},()=>false,true);
    if (s.fever.running) await poll(at+1);
    assert.equal(calls.length,0);
    s.fever.running=false;
    s.phase='battle';
    s.endTick+=100;
    s.battleLeft=0;
    await poll(at+500);
    s.phase='result';
    if (fault==='ok') assert.ok(h.needsHandoff(s));
    await poll(fault==='late'?301000:at+1000);
    assert.equal(calls.length,fault==='ok'?1:0,fault);
    if (fault==='ok') {
      assert.deepEqual(calls[0].goal,{id:'a',kind:'plate'});
      assert.deepEqual(calls[0].earned,{id:'b',kind:'star'});
      assert.equal(h.saved.remaining,6);
      assert.equal(h.saved.next,0);
      assert.equal(h.saved.queue,undefined);
    }
  }
});

test('a FEVER first copy can nominate one missing guarantee for the next ordinary result only',async()=>{
  for (const fault of ['ok','manual','pause','focus','epoch','view','expired','clock','owned',
    'no proof','changed','capacity','missing tick','missed result','stop','late','invite','failed save']) {
    const {s,c}=fixture();
    c.huntIds=['a','b','c'];
    c.search=null;
    c.copies={a:{plate:0},b:{star:1},c:{pin:1}};
    const queue=[{id:'a',kind:'plate',turns:4},{id:'b',kind:'star',turns:1},{id:'c',kind:'pin',turns:1}];
    const h=new HuntController({ids:c.huntIds,capacity:3,queue,search:{id:'b',kind:'star'},
      next:1800000,manualUntil:fault==='manual'?900000:0},()=>{});
    s.fever.running=true;
    h.observe(c,1000,3,s);
    const events=[],calls=[];
    const api={read:async()=>s,selectSearch:async req=>{
      calls.push(req);
      assert.equal(s.fever.running,false);
      assert.equal(req.endTick,s.endTick);
      assert.deepEqual(req.goal,{id:'a',kind:'plate'});
      assert.deepEqual(req.next,['a','b','c']);
      if(fault==='failed save') return null;
      c.search=req.goal;
      return {verified:true};
    }};
    const poll=now=>h.poll(api,s,now,e=>events.push(e),()=>fault==='stop',true);
    await poll(1001);
    s.endTick+=100;
    h.observe(c,1500,3,{...s,paused:fault==='pause',focused:fault==='focus',view:fault==='view'?'gear':'home'});
    await poll(2000);
    assert.equal(calls.length,0);
    s.fever.running=false;
    s.phase='battle';
    s.endTick+=100;
    await poll(3000);
    assert.equal(calls.length,0);
    s.phase='result';
    if(fault==='epoch') s.epoch++;
    if(fault==='owned') c.copies.a.plate=1;
    if(fault==='no proof') c.copies.b.star=0;
    if(fault==='changed') c.search={id:'c',kind:'relic'};
    if(fault==='capacity') c.huntLimit++;
    if(fault==='missing tick') delete s.endTick;
    if(fault==='missed result') s.endTick+=100;
    if(fault==='late') s.resultLeft=4.9;
    if(fault==='invite') s.invites=[5];
    const at=fault==='expired'?301000:fault==='clock'?950:4000;
    await poll(at);
    await poll(at+1);
    assert.equal(calls.length,Number(['ok','failed save'].includes(fault)),fault);
    if(fault!=='ok') continue;
    assert.equal(events[0].verified,true);
    assert.equal(h.saved.remaining,24);
    assert.equal(h.saved.next,0);
    assert.equal(h.saved.queue,undefined);
    assert.equal(h.follow,undefined);
  }
});

test('one inactive room slot can improve below 3% without trading away another owner or their guarantee',()=>{
  const ids=['a','b','c'],next=['a','b','d'],search={id:'a',kind:'sacrament'};
  const option=id=>({id,kind:id==='c'?'cd':'sacrament',turns:id==='b'?4:1,wins:1,rate:id==='c'?0:.00001});
  const team=list=>({ids:list,queue:['b','a',list[2]].map(option),score:list===ids?1:1.009,
    search:{id:'b',kind:'sacrament'},targets:list.map(id=>({id,chance:.16,yield:id==='d'?.21:.2}))});
  const r={current:team(ids),best:team(next),required:3,requiredSearches:3,capacity:3};
  const state={ids,queue:r.current.queue,search,remaining:2};
  const reviews=[r,r,r];
  assert.deepEqual(huntPlan(reviews,ids,search),{next,goal:search});
  assert.deepEqual(searchPlan(reviews,state),{next,goal:search,queue:r.best.queue});
  assert.equal(huntPlan(reviews,ids,{id:'c',kind:'cd'}),undefined);
  for(const fail of [
    x=>x.current.queue[2].wins=7,x=>x.current.queue[2].rate=.000001,
    x=>x.current.queue[2].kind='relic',x=>x.best.queue[2].rate=0,
    x=>x.best.queue[2].kind='lamp',x=>x.best.queue[0].turns=1,
    x=>x.best.queue[1].kind='relic',x=>x.best.targets[0].chance=.15,
    x=>x.best.targets[1].yield=.19,x=>x.best.targets[2].chance=.17,
    x=>x.best.targets[2].yield=.2,x=>delete x.best.targets,
    x=>x.best.score=1.005,x=>x.best.score=1.005001
  ]){
    const bad=structuredClone(r);
    fail(bad);
    assert.equal(huntPlan([r,r,bad],ids,search),undefined);
  }
});

test('review an old room rotation once when idle, keeping the current owner and remaining wins',async()=>{
  const {s,c}=fixture();
  c.huntIds=['a','b','c'];
  c.copies={a:{plate:0},b:{star:0},c:{cd:0}};
  const queue=[{id:'b',kind:'star',turns:4,rate:.01},{id:'a',kind:'plate',turns:1,rate:0,wins:30},
    {id:'c',kind:'cd',turns:1,rate:0,wins:3}];
  const state={ids:c.huntIds,queue,roster:3,capacity:3,next:400000,pricedRoster:3,remaining:4,
    lastTick:s.endTick,search:{id:'b',kind:'star'}};
  const h=new HuntController(state,()=>{});
  assert.equal(h.observe(c,1000,3,s).reason,'review inactive room search');
  assert.equal(h.saved.remaining,4);
  assert.equal(h.next,0);
  assert.equal(h.observe(c,1001,3,s),undefined);
  const plan={next:state.ids,queue,goal:state.search};
  await h.apply({},s,2000,plan);
  assert.equal(h.saved.remaining,4);
  assert.equal(h.saved.roomChecked,true);
  const restored=new HuntController(h.saved,()=>{});
  assert.equal(restored.observe(c,3000,3,s),undefined);
  assert.ok(restored.next>3000);
  const manual=new HuntController({...state,manualUntil:30000},()=>{});
  assert.equal(manual.observe(c,1000,3,s),undefined);
  assert.equal(manual.next,state.next);
});

test('a confirmed FEVER drop can transfer only the empty guarantee during its own result',async()=>{
  for(const fault of ['ok','stop','paused','player','epoch','lost','manual','small','later','wrong owner',
      'other round','no proof','swapped','changed','owned','missing','charge','ready','invite','short','skill','save']){
    const {s,c,state}=fixture();
    c.huntLimit=2;
    c.copies={a:{plate:0},b:{star:1}};
    c.search=state.collectionSearch.target=null;
    state.battleCollectionSearch={unitId:'b',kind:'star'};
    state.battleFever=2;
    s.fever={round:2,charge:0,ready:false,running:true};
    s.resultLeft=8;
    const h=new HuntController({ids:c.huntIds,capacity:2,search:{id:'b',kind:'star'},
      queue:[{id:'b',kind:'star',turns:1},{id:'a',kind:'plate',turns:3}],
      manualUntil:fault==='manual'?5000:0},()=>{});
    h.observe(c,1000,2,s);
    if(fault==='ok') assert.equal(h.needsHandoff(s),true);
    if(fault==='paused') s.paused=true;
    if(fault==='player') s.focused=true;
    if(fault==='epoch') s.epoch++;
    if(fault==='small') c.huntLimit=3;
    if(fault==='later') s.endTick+=100;
    if(fault==='wrong owner') state.battleCollectionSearch.unitId='a';
    if(fault==='other round') state.battleFever=3;
    if(fault==='no proof') state.battleCollectionSearch=null;
    if(fault==='changed') state.collectionSearch.target={unitId:'a',kind:'pin'};
    if(fault==='owned') c.copies.a.plate=1;
    if(fault==='charge') s.fever.charge=1;
    if(fault==='ready') s.fever.ready=true;
    if(fault==='invite') s.invites=[2];
    if(fault==='short') s.resultLeft=5.9;
    if(fault==='skill') s.skillActive=true;
    const events=[],calls=[];
    const set=(w,id,kind)=>{
      calls.push(w===state?'actual':'copy');
      w.collectionSearch.target={unitId:id,kind};
      return true;
    };
    const api={read:async()=>s,selectSearch:async req=>{
      assert.equal(req.feverRound,2);
      if(fault==='lost') delete req.feverRound;
      if(fault==='swapped') req.next=['b','a'];
      const result=await manageHunt.call({snapshot:()=>s},state,(...x)=>set(state,...x),()=>{
        c.search={id:'a',kind:'plate'};
      },async()=>{calls.push('save');return fault!=='save'},req,()=>2,()=>fault==='missing'?[]:['plate'],
        w=>[w.equipment.targetUnitId,...w.equipment.extraTargetUnitIds],()=>true,assert.fail,set,assert.fail);
      return result;
    }};
    for(const at of [1001,1002]) await h.poll(api,s,at,e=>events.push(e),()=>fault==='stop',true);
    assert.deepEqual(calls,['ok','save'].includes(fault)?['copy','actual','save']:[],fault);
    assert.deepEqual(state.equipment,{targetUnitId:'a',extraTargetUnitIds:['b']});
    assert.deepEqual(state.collectionSearch.progress,{'star:b':25});
    if(fault==='ok') {
      assert.equal(events.length,1);
      assert.equal(events[0].feverRound,2);
      assert.equal(events[0].verified,true);
      assert.equal(h.saved.remaining,18);
      assert.equal(h.saved.next,0);
    } else if(fault==='save') assert.ok(h.saved.pending);
    else if(fault==='no proof') {
      assert.equal(events.length,1);
      assert.equal(events[0].event,'hunt-deferred');
      assert.equal(h.needsHandoff(s),false);
      s.fever={running:false,charge:20};
      s.endTick+=100;
      await h.poll({...api,selectSearch:q=>{
        assert.equal(q.feverRound,undefined);
        c.search=q.goal;
        return {verified:true};
      }},s,21000,e=>events.push(e),()=>false,true);
      assert.equal(events.at(-1).verified,true);
    }
  }
});
