import test from 'node:test';
import assert from 'node:assert/strict';
import { comparePins, pinChoices, PinController, slotHorizon } from '../collection.mjs';
import { observe, encounterProfile } from '../renderer.mjs';
import { layoutBoard,nextSlot,slotImpact } from '../board-layout.mjs';

const boards=[{board:'attack',pin:27,sticker:0},{board:'critRate',pin:30,sticker:10}];
const collection={boards,free:[],search:{id:'a',kind:'pin',wins:157}};

test('preview free pieces first, respect capacity and keep a hunt separate from actual assets',()=>{
  const plans=pinChoices(collection);
  assert.equal(plans.length,2);
  assert.equal(plans[0].owned,false);
  const actual=pinChoices({...collection,free:[{id:'b',kind:'sticker'}]});
  assert.equal(actual.length,1);
  assert.equal(actual[0].board,'critRate');
  assert.equal(actual[0].owned,true);
  assert.deepEqual(pinChoices({...collection,search:{id:'a',kind:'star'}}),[]);
});
test('an empty board can reach the 30-pin achievement, with sticker limits and rotations respected',t=>{
  globalThis.window={battleStageReady:true,addEventListener(){},gameApi:{onWindowState(fn){fn({focused:false});}}};
  globalThis.document={hasFocus:()=>false,querySelector:()=>null,querySelectorAll:()=>[]};
  t.after(()=>{delete globalThis.window;delete globalThis.document;});
  for (const kind of ['pin','sticker','mixed']) {
    const rotated={id:1,unitId:'a',board:'attack',x:0,y:0,kind:'sticker',r:30};
    const board={boards:['attack'],pins:{a:31},stickers:{a:11},placed:kind==='mixed'?[rotated]:[],nextId:2,revision:1};
    const state={starterSelectionDone:true,endingState:{},battleMode:'normal',battlePhase:'result',
      damageClockSeconds:10,battleTimer:0,resultTimer:8,fever:{},equipment:{byUnit:{}},
      challengeProgress:{stages:{}},units:{a:{id:'a',constellation:1,position:4}},pinboard:board};
    const api=observe(state,()=>[],null,()=>false,()=>null,()=>1,...Array(10).fill(null),
      (p,board,unitId,x,y,r,kind)=>{
        const pin={id:p.nextId++,board,unitId,x,y,r,kind};p.placed.push(pin);p.revision++;return pin;
      },()=>{},()=>{},p=>({attack:p.placed.length*0.2}));
    window[Symbol.for('kawaiipedia.background.guard.v1')].idleAt=0;
    const capacity=kind==='mixed'?6:kind==='pin'?30:10;
    const slots=layoutBoard(board.placed);
    let partial=0;
    for (let i=0;i<=capacity;i++) {
      const s=api.snapshot();
      const plan={...s,owned:true,id:'a',kind:kind==='mixed'?'pin':kind,board:'attack',
        nextId:board.nextId,revision:board.revision};
      if (i===capacity) {
        if (kind!=='mixed') assert.equal(api.pin(plan),null);
        break;
      }
      const previous=structuredClone(board.placed);
      plan.spot=nextSlot(slots,board.placed,plan.kind);
      const overlap=plan.spot.overlap;
      plan.overlap=overlap;
      if (overlap>0) {
        assert.equal(api.pin(plan),null);
        assert.equal(api.pin({...plan,allowOverlap:true,overlap:overlap+0.001}),null);
        assert.ok(overlap<=0.36);
        partial++;
      }
      if (plan.kind==='sticker') {
        if (i>=8) assert.equal(api.pin({...plan,allowOverlap:overlap>0}),null);
        Object.assign(plan,{baseline:100,checkBase:100,gain:8,checkGain:8});
      }
      const result=api.pin({...plan,allowOverlap:overlap>0,overlap});
      assert.equal(result?.verified,true);
      assert.equal(result.overlap,overlap);
      assert.deepEqual(board.placed.slice(0,-1),previous);
      const added=board.placed.at(-1);
      assert.ok(added.x>=0 && added.y>=0 && added.x<=1 && added.y<=1);
      for (const old of previous) {
        const dx=Math.abs(added.x-old.x)*2.84,dy=Math.abs(added.y-old.y)*1.64;
        assert.ok(Math.max(dx,dy)>=(old.kind==='sticker'?0.27:0.21)+0.04);
        if (!overlap) assert.ok(Math.max(dx,dy)>=(old.kind==='sticker'?0.48:0.42)-1e-8);
      }
    }
    if (kind!=='mixed') assert.ok(partial>0);
  }
});

test('an unusable space on the top board leaves other boards available',()=>{
  const c={boards:[{board:'attack',pin:6},{board:'critRate',pin:3}],
    free:[{id:'a',kind:'pin',count:1,recruited:true}]};
  assert.deepEqual(pinChoices(c,null,{attack:[],critRate:layoutBoard([])}).map(p=>p.board),['critRate']);
});

test('an unrecruited pin does not block other items or an explicitly requested future drop',()=>{
  const c={...collection,search:{id:'a',kind:'pin',name:'A'},free:[
    {id:'b',name:'B',kind:'pin',recruited:false},{id:'c',name:'C',kind:'sticker',recruited:true},
    {id:'d',name:'D',kind:'pin',recruited:true}
  ]};
  assert.deepEqual(pinChoices(c).map(p=>p.id),['c','d','d']);
  assert.equal(pinChoices(c,'A')[0].owned,false);
  assert.deepEqual(pinChoices(c,'B'),[]);
});

test('discard a pin forecast if the player takes over or the collection changes',async()=>{
  const s={collection,mode:'normal',view:'home',fever:{},epoch:2};
  for (const change of [{focused:true},{progress:'p'},{epoch:3},{collection:{...collection,free:[{}]}}]){
    let count=0;
    const api={read:async()=>count++?{...s,...change}:s,simulate:async()=>({epoch:2,damage:1000})};
    assert.equal(await comparePins(api),null);
  }
});

test('renderer evaluates a temporary board without modifying placements, hunt or inventory',async t=>{
  globalThis.window={battleStageReady:true,addEventListener(){},gameApi:{onWindowState(fn){fn({focused:false});}}};
  globalThis.document={hasFocus:()=>false,querySelector:()=>null,querySelectorAll:()=>[]};
  t.after(()=>{delete globalThis.window;delete globalThis.document;});
  const state={starterSelectionDone:true,endingState:{},battleMode:'normal',fever:{},equipment:{},
    challengeProgress:{stages:{}},units:{a:{id:'a',constellation:1,position:4}},
    pinboard:{boards:['attack'],pins:{},placed:[]},
    collectionSearch:{target:{unitId:'a',kind:'pin'},progress:{'pin:a':157}}};
  const before=structuredClone(state);
  const api=observe(state,()=>[],null,()=>false,null,null,async world=>{
    assert.notEqual(world.pinboard,state.pinboard);
    assert.equal(world.pinboard.placed[0].unitId,'a');
    return new Map([['a',200]]);
  },()=>({}),()=>({}));
  window[Symbol.for('kawaiipedia.background.guard.v1')].idleAt=0;
  const plan={id:'a',board:'attack',kind:'pin'};
  assert.equal((await api.simulation([],40,null,plan)).damage,6000);
  assert.equal(await api.simulation([],40,null,{...plan,kind:'sticker'}),null);
  assert.equal(await api.simulation([],40,null,{...plan,board:'all'}),null);
  assert.deepEqual(state,before);
});

test('place only earned pieces on a free board after checking the exact result and player focus',t=>{
  let focused=false, saves=0, updates=0;
  globalThis.window={battleStageReady:true,addEventListener(){},gameApi:{onWindowState(fn){fn({focused:false});}}};
  globalThis.document={hasFocus:()=>focused,querySelector:()=>null,querySelectorAll:()=>[]};
  t.after(()=>{delete globalThis.window;delete globalThis.document;});
  const existing={id:1,unitId:'a',x:0.05,y:0.06,board:'attack'};
  const state={starterSelectionDone:true,endingState:{},battleMode:'normal',battlePhase:'result',
    damageClockSeconds:10,battleTimer:0,resultTimer:8,fever:{},equipment:{byUnit:{}},
    challengeProgress:{stages:{}},units:{a:{id:'a',constellation:1,position:4}},
    pinboard:{nextId:2,revision:1,boards:['attack'],fresh:{a:1},pins:{a:2},placed:[existing]}};
  function place(p,board,unitId,x,y,r,kind){
    const pin={id:p.nextId++,board,unitId,x,y,r,kind};p.placed.push(pin);p.revision++;return pin;
  }
  const api=observe(state,()=>[],null,()=>false,()=>null,()=>1,...Array(10).fill(null),
    place,()=>updates++,()=>saves++,p=>({attack:p.placed.length*0.2}));
  window[Symbol.for('kawaiipedia.background.guard.v1')].idleAt=0;
  const plan={...api.snapshot(),owned:true,id:'a',kind:'pin',board:'attack',nextId:2,revision:1};
  plan.spot=nextSlot(layoutBoard([existing]),[existing],'pin');
  plan.overlap=plan.spot.overlap;
  for(const change of [{owned:false},{kind:'sticker'},{revision:0},{epoch:1},{board:'all'},{endTick:50}])
    assert.equal(api.pin({...plan,...change}),null);
  focused=true;
  assert.equal(api.pin(plan),null);
  focused=false;
  state.pinboard.fresh.a=0;
  state.pinboard.pins.a=1;
  assert.equal(api.pin(plan),null);
  state.pinboard.pins.a=2;
  assert.equal(api.pin(plan).verified,true);
  assert.deepEqual(api.snapshot().collection.mounted,{'pin/a':2});
  assert.equal(api.pin(plan),null);
  assert.equal(saves,1);
  assert.equal(updates,1);
  assert.equal(state.pinboard.placed[0],existing);
  assert.notEqual(state.pinboard.placed[1].x,existing.x);
});

test('pre-mount only on a consistent winner for a simulated recruit, without touching the roster',async t=>{
  let focused=false,flip=false,saves=0;
  globalThis.window={battleStageReady:true,addEventListener(){},gameApi:{onWindowState(fn){fn({focused:false});}}};
  globalThis.document={hasFocus:()=>focused,querySelector:()=>null,querySelectorAll:()=>[]};
  t.after(()=>{delete globalThis.window;delete globalThis.document;});
  const units={a:{id:'a',constellation:5,position:0},b:{id:'b',constellation:0,position:9}};
  const state={starterSelectionDone:true,endingState:{},battleMode:'normal',battlePhase:'result',
    damageClockSeconds:10,battleTimer:0,resultTimer:8,fever:{},equipment:{byUnit:{}},
    challengeProgress:{stages:{}},units,
    pinboard:{nextId:2,revision:1,boards:['attack','critRate'],pins:{b:1},placed:[]}};
  const original=structuredClone(state);
  const api=observe(state,()=>[],()=>19,()=>false,()=>null,()=>1,
    async (w,h,{samples})=>{
      assert.equal(w.units.b.constellation,19);
      assert.equal(w.units.b.position,1);
      const board=w.pinboard.placed[0]?.board;
      return new Map([['a',100],['b',board==='attack'?3:board==='critRate'?(flip && samples===8?4:2):1]]);
    },()=>({}),()=>({}),...Array(7).fill(null),
    (p,board,unitId,x,y,r,kind)=>{
      const item={board,unitId,x,y,r,kind,id:p.nextId++};p.placed.push(item);p.revision++;return item;
    },()=>{},()=>saves++,p=>({attack:p.placed.length*0.2}),
    (_,u)=>{u.position=1;},()=>false,u=>!u.constellation);
  window[Symbol.for('kawaiipedia.background.guard.v1')].idleAt=0;
  const query={id:'b',kind:'pin'};
  const plan={...api.snapshot(),...query,projected:true,owned:true,board:'attack',revision:1,nextId:2,
    spot:nextSlot(layoutBoard([]),[],'pin'),overlap:0};
  assert.equal(api.pin(plan),null);
  assert.equal(await api.projectPin({...query,kind:'sticker'}),null);
  flip=true;
  assert.equal(await api.projectPin(query),null);
  flip=false;
  for (const diff of [{epoch:2},{board:'critRate'},{endTick:500},{allowOverlap:true},{overlap:0.1}]) {
    assert.equal((await api.projectPin(query)).gain,60);
    assert.equal(api.pin({...plan,...diff}),null);
    assert.equal(api.pin(plan),null);
  }
  await api.projectPin(query);
  focused=true;
  assert.equal(api.pin(plan),null);
  focused=false;
  assert.deepEqual(state,original);
  assert.deepEqual(await api.projectPin(query),{board:'attack',level:19,position:1,gain:60,checkGain:60});
  assert.ok(api.pin(plan).verified);
  assert.equal(api.pin(plan),null);
  assert.equal(saves,1);
  assert.deepEqual(state.units,original.units);
});

test('automatic placement skips hypothetical items, missing copies and unverified future owners',async()=>{
  for (const free of [[],[{count:0,fresh:true,recruited:true}],[{count:1,fresh:true,recruited:false}]]) {
    const s={view:'home',mode:'normal',phase:'result',resultLeft:8,epoch:1,fever:{},invites:[],collection:{free}};
    const p=new PinController();
    const api={canPin:true,read:()=>assert.fail('no preview required')};
    assert.equal(await p.attempt(api,s,0,()=>false),undefined);
  }
});

function scenario() {
  const piece={name:'A',id:'a',kind:'pin',count:1,recruited:true,fresh:false};
  const s={view:'home',mode:'normal',phase:'result',resultLeft:8,epoch:1,endTick:100,fever:{},invites:[],
    collection:{free:[piece],boards:boards.map(b=>({...b,placed:[]})),mounted:{},revision:1,nextId:3}};
  const placed=[];
  const api={canPin:true,read:async()=>s,simulate:async(_,n,e,p)=>({
    epoch:1,damage:3000000000+(!p?0:p.board==='attack'?(n===40?3000:-50):1)
  }),pin:async p=>{placed.push(p);return {verified:true};}};
  return {s,api,placed,piece};
}

test('reserve pre-recruit placements for unblocked slots and label future gains separately',async()=>{
  for (const clear of [true,false]) {
    const {s,api,placed,piece}=scenario();
    piece.recruited=false;
    const spot={slot:1,kind:'pin',x:0,y:0};
    const p=new PinController({layouts:{attack:[spot]}});
    if (!clear) s.collection.boards[0].placed=[{kind:'pin',x:0.4/2.84,y:0}];
    api.projectPin=async()=>({board:'attack',level:11,gain:40,checkGain:8});
    const event=await p.attempt(api,s,0,()=>false);
    assert.equal(placed.length,Number(clear));
    if (clear) {
      assert.equal(event.projection.gain,40);
      assert.equal(event.gain,undefined);
      assert.equal(placed[0].overlap,0);
    } else {
      assert.equal(event.event,'pin-deferred');
      s.endTick++;
      assert.equal(await p.attempt(api,s,20000,()=>false),undefined);
    }
  }
});

test('try available clear boards first, even when a partial overlap has a much higher gain',async()=>{
  for (const clearGain of [1,0]) {
    const {s,api,placed}=scenario();
    const spot={slot:3,kind:'pin',x:0,y:0};
    s.collection.boards=[{board:'attack',pin:1,placed:[{kind:'pin',x:0.4/2.84,y:0}]},{board:'critRate',pin:1}];
    const checked=[];
    api.simulate=async(_,n,e,p)=>{
      if (n===8 && p) checked.push(p.board);
      return {epoch:1,damage:1000+(!p?0:p.board==='attack'?300:n===40?10:clearGain)};
    };
    const p=new PinController({layouts:{attack:[spot],critRate:[spot]}});
    const result=await p.attempt(api,s,0,()=>false);
    assert.deepEqual(checked,clearGain?['critRate']:['critRate','attack']);
    assert.equal(result.board,clearGain?'critRate':'attack');
    assert.equal(placed[0].allowOverlap,!clearGain);
    assert.equal(placed[0].overlap,clearGain?0:slotImpact(spot,s.collection.boards[0].placed));
  }
});

test('accept small positive unrounded deltas on a seen piece and retry the next consistent board',async()=>{
  const {s,api,placed}=scenario();
  const p=new PinController();
  p.observe(s.collection);
  const result=await p.attempt(api,s,0,()=>false);
  assert.equal(result.board,'critRate');
  assert.equal(result.gain,1);
  assert.equal(result.checkGain,1);
  assert.equal(placed.length,1);
  assert.equal(await p.attempt(api,s,19000,()=>false),undefined);
});

test('reserve a manually removed copy across restart and allow a later duplicate or sticker',async()=>{
  const {s,api,placed,piece}=scenario();
  let saved;
  const p=new PinController({},data=>saved=structuredClone(data));
  p.observe({mounted:{'pin/a':1},free:[]});
  p.observe(s.collection);
  assert.deepEqual(saved.reserved,{'pin/a':1});
  const again=new PinController(saved);
  assert.equal(await again.attempt(api,s,0,()=>false),undefined);
  s.collection.free.push({...piece,kind:'sticker'});
  assert.equal((await again.attempt(api,s,1,()=>false)).kind,'sticker');
  s.collection.free.pop();
  piece.count=2;
  s.endTick+=100;
  assert.equal((await again.attempt(api,s,21000,()=>false)).kind,'pin');
  assert.deepEqual(again.saved.reserved,{'pin/a':1});
  assert.equal(placed.length,2);
  piece.count=1;
  s.endTick+=100;
  again.observe({mounted:{'pin/a':1},free:[piece]});
  assert.equal(await again.attempt(api,s,42000,()=>false),undefined);
  again.observe({mounted:{'pin/a':2},free:[]});
  assert.deepEqual(again.saved.reserved,{});
});

test('neither a neutral board nor interrupted verification authorizes placement',async()=>{
  for (const phase of ['control','check','focus','aborted']) {
    const {s,api,placed}=scenario();
    const p=new PinController();
    p.observe(s.collection);
    if (phase==='focus') s.focused=true;
    api.simulate=async(_,n,e,plan)=>({epoch:phase==='aborted' && n===8 ? 2:1,
      damage:1000+Number(!!plan && n===40 && phase!=='control')});
    await p.attempt(api,s,0,()=>false);
    assert.deepEqual(placed,[]);
  }
});

test('prioritize contributions within a drop type while preserving sticker and manual priority',async()=>{
  for (const [kind,reserved,contributions,expected] of [
    ['pin',0,{a:10,b:200},'b'], ['pin',1,{a:10,b:200},'a'],
    ['sticker',0,{a:10,b:200},'a'], ['pin',0,undefined,'a'], ['pin',0,{a:10,b:10},'a']
  ]) {
    const {s,api,placed,piece}=scenario();
    s.collection.free.push({...piece,id:'b',name:'B'});
    piece.kind=kind;
    s.contributions=contributions;
    const p=new PinController({mounted:{},reserved:{'pin/b':reserved}});
    p.observe(s.collection);
    await p.attempt(api,s,0,()=>false);
    assert.deepEqual(placed.map(plan=>plan.id),[expected]);
    assert.deepEqual(s.collection.free.map(row=>row.id),['a','b']);
  }
});

test('reject overlap before placement when the new piece would suppress an existing bonus',t=>{
  globalThis.window={battleStageReady:true,addEventListener(){},gameApi:{onWindowState(fn){fn({focused:false});}}};
  globalThis.document={hasFocus:()=>false,querySelector:()=>null,querySelectorAll:()=>[]};
  t.after(()=>{delete globalThis.window;delete globalThis.document;});
  const existing={id:1,unitId:'a',x:0,y:0,board:'attack'};
  const state={starterSelectionDone:true,endingState:{},battleMode:'normal',battlePhase:'result',
    damageClockSeconds:10,battleTimer:0,resultTimer:8,fever:{},equipment:{byUnit:{}},
    challengeProgress:{stages:{}},units:{a:{id:'a',constellation:1,position:4},b:{id:'b',constellation:2,position:3}},
    pinboard:{nextId:2,revision:1,boards:['attack'],fresh:{b:1},pins:{a:1,b:1},placed:[existing]}};
  let suppress=true,calls=0;
  const api=observe(state,()=>[],null,()=>false,()=>null,()=>1,...Array(10).fill(null),
    (p,board,unitId,x,y,r,kind)=>{
      calls++;
      const item={id:p.nextId++,board,unitId,x,y,r,kind};
      p.placed.push(item);p.revision++;return item;
    },()=>{},()=>{},(p,id)=>({attack:id==='a' ? (suppress && p.placed.length>1 ? 0 : 0.2) :
      (p.placed.length>1 ? 0.2 : 0)}));
  window[Symbol.for('kawaiipedia.background.guard.v1')].idleAt=0;
  const spot={kind:'pin',slot:2,x:0.14,y:0};
  const overlap=slotImpact(spot,[existing]);
  assert.ok(overlap>0 && overlap<0.1);
  const plan={...api.snapshot(),owned:true,id:'b',kind:'pin',board:'attack',nextId:2,revision:1,
    spot,overlap,allowOverlap:true};
  assert.equal(api.pin(plan),null);
  assert.equal(calls,0);
  assert.deepEqual(state.pinboard.placed,[existing]);
  suppress=false;
  const receipt=api.pin(plan);
  assert.equal(receipt.otherOwnersChecked,1);
  assert.equal(receipt.verified,true);
  assert.equal(calls,1);
});

test('compare a second equipment target without changing the first, star or collection search',()=>{
  const units=Object.fromEntries(['a','b','c'].map((id,i)=>[id,{id,name:id,rare:1,constellation:i===2?0:1}]));
  const state={units,unlockedRares:[1],equipment:{targetUnitId:'a',extraTargetUnitIds:[]},
    challengeProgress:{stages:{10:{cleared:true}}}};
  const search={id:'a',wins:100};
  const live={mode:'normal',view:'home',collection:{search}};
  const original=structuredClone(state);
  const calls=[];
  const read=()=>encounterProfile.call({snapshot:()=>({...live,collection:{...live.collection,
    huntLimit:state.challengeProgress.stages[10].cleared?2:1}})},state,{},()=>['a'],u=>u,()=>false,
    ()=>'a',()=>({id:'c'}),()=>[],(_pool,_weights,ids,star,cd)=>{
      calls.push([ids,star,cd.id]);
      return ids.length===1?[.5,.1,.4]:[.25,.5,.25];
    },'slots');
  const result=slotHorizon(read());
  assert.deepEqual(calls,[[['a'],'a','c'],[['a','b'],'a','c']]);
  assert.equal(result.expectedFightsToPity,1000);
  assert.equal(result.options.length,1);
  assert.equal(result.options[0].extraFights,1000);
  assert.equal(result.options[0].additionalChance,.4);
  assert.equal(result.options[0].firstChange,-.25);
  assert.deepEqual(state,original);
  live.collection={};
  assert.equal(slotHorizon(read()).options[0].extraFights,null);
  assert.throws(()=>slotHorizon({...result,search:{wins:601}}),/progress/);
  live.focused=true;
  assert.equal(read(),null);
  live.focused=false;
  state.equipment.extraTargetUnitIds=['c'];
  assert.equal(read(),null);
  state.equipment.extraTargetUnitIds=[];
  state.challengeProgress.stages[10].cleared=false;
  assert.equal(read(),null);
});

test('delay a speed scan only for a piece eligible at the upcoming result',()=>{
  const pin={kind:'pin',id:'a',count:1,recruited:true};
  const free=[pin];
  const state={phase:'battle',battleLeft:8,endTick:400,collection:{free}};
  const api={canPin:true};
  const p=new PinController({reserved:{'pin/a':1}});
  const due=()=>p.placementDue(api,state,1000);
  assert.equal(due(),false);
  free.push({kind:'sticker',id:'b',count:1,recruited:false});
  assert.equal(due(),false);
  api.projectPin=()=>assert.fail('lookahead is read-only');
  assert.equal(due(),true);
  p.hold.set('future/sticker/b',300000);
  assert.equal(due(),false);
  pin.count=2;
  p.next=9001;
  assert.equal(due(),false);
  p.next=9000;
  assert.equal(due(),true);
  p.hold.set('pin/a',9100);
  assert.equal(due(),false);
  p.hold.clear();
  p.lastTick=400;
  assert.equal(due(),false);
  delete p.lastTick;
  assert.equal(p.nextPiece(api,state,9000),pin);
  assert.equal(p.placementDue({canPin:false},state,1000),false);
  assert.equal(p.lastTick,undefined);
});

test('a fresh poll may price one more drop only after the exact verified board append',async()=>{
  const {s,api,placed,piece}=scenario();
  const p=new PinController();
  piece.count=3;
  p.observe(s.collection);
  let previews=0;
  const simulate=api.simulate;
  api.simulate=(...args)=>{previews++;return simulate(...args);};
  api.pin=async plan=>{placed.push(plan);return {verified:true,placement:plan.nextId};};
  const mount=()=>{
    const plan=placed.at(-1);
    const board=s.collection.boards.find(b=>b.board===plan.board);
    board.placed.push({...plan.spot,id:s.collection.nextId++});
    s.collection.revision++;
    s.collection.mounted['pin/a']=placed.length;
    piece.count--;
    p.observe(s.collection);
  };
  const first=await p.attempt(api,s,1000,()=>false);
  assert.ok(first.verified);
  const firstCount=previews;
  assert.equal(await p.attempt(api,s,2500,()=>false),undefined);
  mount();
  const c=s.collection;
  for(const change of [{epoch:2},{focused:true},{paused:true},{levels:1},{resultLeft:6},
    {formation:'new'},{equipped:'new'},{fever:{ready:true}},{invites:[1]},
    {collection:{...c,nextId:7}},{collection:{...c,revision:4}},
    {collection:{...c,boards:c.boards.map(b=>({...b,placed:[]}))}}])
    assert.equal(await p.attempt(api,{...s,...change},3000,()=>false),undefined);
  assert.equal(p.secondOpening(s,5001),false);
  assert.equal(previews,firstCount);
  const next=await p.attempt(api,s,3400,()=>false);
  assert.ok(next.second && next.verified);
  assert.ok(previews>firstCount);
  assert.notEqual(placed[0].spot.slot,placed[1].spot.slot);
  mount();
  assert.equal(await p.attempt(api,s,4700,()=>false),undefined);
  assert.equal(placed.length,2);
});

test('a minute rollover cannot make an empty board bonus look profitable in either panel',async()=>{
  const {s,api,placed}=scenario();
  const controller=new PinController();
  controller.observe(s.collection);
  s.favoriteTimes={a:59};
  const seen=[];
  api.simulate=async(_,n,e,p,h,g,times)=>{
    seen.push([n,times?.a]);
    s.favoriteTimes={a:119};
    const elapsed=times?.a??s.favoriteTimes.a;
    return {epoch:1,damage:1e9+Math.floor(elapsed/60)*100000+(p?.board==='critRate'?5:0)};
  };
  const result=await controller.attempt(api,s,1000,()=>false);
  assert.ok(result.verified);
  assert.equal(placed[0].board,'critRate');
  assert.equal(result.gain,5);
  assert.equal(result.checkGain,5);
  assert.deepEqual(seen,[[40,59],[40,59],[40,59],[8,59],[8,59]]);
  assert.equal(s.favoriteTimes.a,119);
});

test('full boards leave the speed window free and unlock immediately without a failed preview',async()=>{
  const {s,api,piece,placed}=scenario();
  const p=new PinController();
  for (const b of s.collection.boards) b.pin=0;
  const due=()=>p.placementDue(api,{...s,phase:'battle',battleLeft:8},0);
  let calls=0;
  api.read=api.projectPin=async()=>{calls++};
  for (const recruited of [true,false]) {
    piece.recruited=recruited;
    assert.equal(due(),false);
    assert.equal(await p.attempt(api,s,0,()=>false),undefined);
  }
  assert.equal(calls,0);
  assert.equal(placed.length,0);
  assert.equal(p.hold.size,0);
  assert.equal(p.lastTick,undefined);
  s.collection.boards.push({board:'speed',pin:30,sticker:10,placed:[]});
  assert.equal(due(),true);
  piece.recruited=true;
  assert.equal(p.nextPiece(api,s,1),piece);
});

test('two blocked pins cannot crowd a sticker out of either preview queue',()=>{
  const {s,api,piece}=scenario();
  for (const b of s.collection.boards) b.pin=0;
  const sticker={...piece,kind:'sticker'};
  s.collection.free.push({...piece,id:'b'},sticker);
  assert.equal(new PinController().nextPiece(api,s,0),sticker);
  assert.deepEqual(pinChoices(s.collection).map(p=>p.kind),['sticker']);
  const p=new PinController({reserved:{'sticker/a':1}});
  assert.equal(p.nextPiece(api,s,0),undefined);
});

test('a waiting speed lot can clear six rejected pieces in three results without moving anything',async()=>{
  const {s,api,placed,piece}=scenario();
  s.items={speed_up:116};
  s.collection.free='abcdef'.split('').map(id=>({...piece,id,name:id}));
  const p=new PinController();
  p.observe(s.collection);
  api.simulate=async(_,n,e,pin)=>({epoch:1,damage:1000+(pin && n===40 && 'bdf'.includes(pin.id)?1:0)});
  const attempt=t=>p.attempt(api,s,t,()=>false);
  for (let i=0;i<3;i++) {
    const t=i*20000;
    s.endTick+=100;
    assert.equal((await attempt(t)).reason,'no positive open board');
    const second=await attempt(t+2000);
    assert.ok(second.afterDecline);
    assert.equal(second.reason,'inconsistent samples');
    assert.equal(await attempt(t+3000),undefined);
    assert.equal(p.placementDue(api,{...s,phase:'battle',battleLeft:9,endTick:s.endTick+100},t+11000),i<2);
  }
  assert.equal(p.hold.size,6);
  assert.equal(placed.length,0);
});

test('a read-only pin rejection buys just one fresh comparison on an unchanged result',async()=>{
  const {s,api,placed,piece}=scenario();
  s.items={speed_up:20};
  s.collection.free.push({...piece,name:'B',id:'b'},{...piece,name:'C',id:'c'});
  const p=new PinController();
  p.observe(s.collection);
  api.simulate=async(_,n,e,pin)=>({epoch:1,damage:1000+Number(pin?.id==='b')});
  assert.equal((await p.attempt(api,s,0,()=>false)).reason,'no positive open board');
  for (const change of [{focused:true},{paused:true},{epoch:2},{progress:'changed'},{items:{speed_up:19}},
      {resultLeft:6},{collection:{...s.collection,starRevision:1}},{collection:{...s.collection,free:[piece]}}])
    assert.equal(await p.attempt(api,{...s,...change},2000,()=>false),undefined);
  assert.equal(await p.attempt(api,s,2000,()=>true),undefined);
  assert.equal(p.secondOpening(s,4001),false);
  const result=await p.attempt(api,s,2500,()=>false);
  assert.ok(result.verified && result.afterDecline && !result.second);
  assert.equal(placed[0].id,'b');
  assert.equal(p.secondOpening(s,3000),false);
});

test('save scarce slots for a meaningful gain in both panels and never pre-place a future owner',async()=>{
  for (const [gain,check,left,recruited,ok] of [[1e-8,1e-8,3,true,false],[8,0.49,3,true,false],
      [1.9,1.9,1,true,false],[8,8,1,true,true],[8,8,1,false,false]]) {
    const {s,api,piece,placed}=scenario();
    Object.assign(piece,{kind:'sticker',recruited});
    s.collection.boards[1].sticker=left;
    s.collection.boards.push({board:'speed',pin:0,sticker:2,placed:[]});
    api.projectPin=async()=>({board:'critRate',gain,checkGain:check});
    api.simulate=async(_,n,e,p)=>({epoch:1,damage:100+(p?(n===40?gain:check):0)});
    const controller=new PinController();
    controller.observe(s.collection);
    const result=await controller.attempt(api,s,0,()=>false);
    assert.equal(result.event,ok?'pin':'pin-deferred');
    assert.equal(placed.length,Number(ok));
    if (!ok) assert.equal(controller.nextPiece(api,{...s,endTick:200},600000),undefined);
  }
});
