import test from 'node:test';
import assert from 'node:assert/strict';
import {selectSearch} from '../renderer.mjs';
import {expectedPairWins} from '../sticker-search.mjs';

function setup() {
  const s={epoch:3,endTick:22,view:'home',phase:'result',mode:'normal',resultLeft:7,
    invites:[],fever:{},collection:{boards:[{sticker:1}]}};
  const state={equipment:{targetUnitId:'a'},stars:{selectedUnitId:'b'},favoriteUnitId:'a',
    collectionSearch:{target:null,progress:{'lamp:b':3}},units:{a:{name:'A',constellation:1}},
    pinboard:{pins:{a:1},stickers:{}}};
  const calls=[];
  const set=(unitId,kind)=>{calls.push('set');state.collectionSearch.target={unitId,kind};return true;};
  const run=(fn=set,kind='sticker')=>selectSearch.call({snapshot:()=>s},state,fn,()=>calls.push('refresh'),
    async()=>{calls.push('save');},{id:'a',epoch:3,endTick:22,kind});
  return {s,state,run,calls};
}

test('price natural drops during both searches and stop at each individual guarantee',()=>{
  assert.equal(expectedPairWins(0,0),1200);
  assert.equal(expectedPairWins(1,1),1);
  assert.equal(expectedPairWins(1,0,3),4);
  assert.equal(expectedPairWins(0,1,3),3);
  assert.equal(expectedPairWins(.5,.5,2),2.0625);
  for (const p of [.00043583241,.00044083639,.00044434045])
    assert.ok(expectedPairWins(p,.8*p)-expectedPairWins(.8*p,p)>19);
  assert.throws(()=>expectedPairWins(1.1,.5));
});

test('the final two objects require a complete room, same favorite, hunt and star, and no other search',async()=>{
  const ready=()=>{
    const f=setup();
    f.state.pinboard.stickers.a=1;
    const owned={a:1};
    Object.assign(f.state,{room:{cds:owned,plates:owned,lamps:owned},
      stars:{selectedUnitId:'a',byUnit:{a:{count:1}}},relics:{byUnit:{}},sacraments:{byUnit:{}}});
    return f;
  };
  for (const change of [({s})=>s.focused=true,({s})=>s.epoch++,({s})=>s.waiting=[[5,15]],
    ({state:x})=>x.stars.selectedUnitId='b',({state:x})=>x.room.cds={},({state:x})=>x.pinboard.stickers={},
    ({state:x})=>x.sacraments.byUnit.a={count:1},({state:x})=>x.collectionSearch.target={kind:'plate',unitId:'b'}]) {
    const f=ready();
    change(f);
    assert.equal(await f.run(undefined,'sacrament'),null);
    assert.deepEqual(f.calls,[]);
  }
  const f=ready();
  for (const kind of ['relic','other']) assert.equal(await f.run(undefined,kind),null);
  assert.ok((await f.run(undefined,'sacrament')).verified);
  assert.equal(f.state.collectionSearch.target.kind,'sacrament');
  f.state.sacraments.byUnit.a={count:1};
  f.state.collectionSearch.target=null;
  assert.ok((await f.run(undefined,'relic')).verified);
  assert.deepEqual(f.state.collectionSearch.progress,{'lamp:b':3});
});

test('select just the sticker, retaining prior counters, equipment, favorite and star',async()=>{
  const {state,run,calls}=setup();
  assert.ok((await run()).verified);
  assert.deepEqual(state.collectionSearch,{target:{unitId:'a',kind:'sticker'},progress:{'lamp:b':3}});
  assert.equal(await run(),null);
  assert.deepEqual(calls,['set','refresh','save']);
});
test('bind the decision to the game session, focus epoch, formation and available slots',async()=>{
  const {eligible}=await import('../sticker-search.mjs');
  const {s}=setup();
  Object.assign(s.collection,{revision:2,search:null,hunt:['A'],mounted:{'pin/a':1},
    boards:[{board:'attack',sticker:1}]});
  s.formation='water';
  const plan={id:'a',name:'A',epoch:3,revision:2,pid:4,time:50,formation:'water',
    gains:[{board:'attack',short:0.1,long:0.09}]};
  assert.ok(eligible(s,plan,4,55));
  for (const fields of [{time:-700000},{time:80},{epoch:2},{pid:5},{revision:3},{formation:'wind'},
    {name:'B'},{id:'b'},{gains:[{board:'attack',short:-0.1,long:0.05}]}])
    assert.equal(eligible(s,{...plan,...fields},4,55),false);
  s.collection.search={id:'a',kind:'cd'};
  assert.equal(eligible(s,plan,4,55),false);
});

test('never take over a manual selection or operate outside an uninterrupted settlement',async()=>{
  for (const change of [
    ({s})=>s.focused=true,({s})=>s.paused=true,({s})=>s.epoch++,({s})=>s.endTick++,
    ({s})=>s.phase='battle',({s})=>s.fever.ready=true,({s})=>s.resultLeft=1,
    ({s})=>s.collection.boards[0].sticker=0,({s})=>s.invites.push('invite'),
    ({state:x})=>x.favoriteUnitId='b',({state:x})=>x.equipment.targetUnitId='b',
    ({state:x})=>x.equipment.extraTargetUnitIds=['b'],({state:x})=>x.pinboard.pins.a=0,
    ({state:x})=>x.pinboard.stickers.a=1,({state:x})=>x.collectionSearch.target={unitId:'a',kind:'cd'}
  ]) {
    const f=setup();
    change(f);
    assert.equal(await f.run(),null);
    assert.deepEqual(f.calls,[]);
  }
});

test('a rejected native choice never triggers save, and a partial change is unverified',async()=>{
  const {run,calls}=setup();
  assert.equal(await run(()=>false),null);
  assert.deepEqual(calls,[]);
  assert.equal((await run(()=>true)).verified,false);
});
