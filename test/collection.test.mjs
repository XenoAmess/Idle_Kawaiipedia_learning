import test from 'node:test';
import assert from 'node:assert/strict';
import { comparePins, pinChoices, PinController } from '../collection.mjs';
import { observe } from '../renderer.mjs';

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

test('place only an earned fresh piece on a free board after checking the exact result and player focus',t=>{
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
  for(const change of [{owned:false},{kind:'sticker'},{revision:0},{epoch:1},{board:'all'},{endTick:50}])
    assert.equal(api.pin({...plan,...change}),null);
  focused=true;
  assert.equal(api.pin(plan),null);
  focused=false;
  state.pinboard.fresh.a=0;
  assert.equal(api.pin(plan),null);
  state.pinboard.fresh.a=1;
  assert.equal(api.pin(plan).verified,true);
  assert.equal(api.pin(plan),null);
  assert.equal(saves,1);
  assert.equal(updates,1);
  assert.equal(state.pinboard.placed[0],existing);
  assert.notEqual(state.pinboard.placed[1].x,existing.x);
});

test('automatic placement skips hypothetical items and pieces already reviewed by the player',async()=>{
  for (const free of [[],[{fresh:false,recruited:true}],[{fresh:true,recruited:false}]]) {
    const s={view:'home',mode:'normal',phase:'result',resultLeft:8,epoch:1,fever:{},invites:[],collection:{free}};
    const p=new PinController();
    const api={canPin:true,read:()=>assert.fail('no preview required')};
    assert.equal(await p.attempt(api,s,0,()=>false),undefined);
  }
});
