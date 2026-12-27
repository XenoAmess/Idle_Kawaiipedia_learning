import test from 'node:test';
import assert from 'node:assert/strict';
import {selectSticker} from '../renderer.mjs';

function setup() {
  const s={epoch:3,endTick:22,view:'home',phase:'result',mode:'normal',resultLeft:7,
    invites:[],fever:{},collection:{boards:[{sticker:1}]}};
  const state={equipment:{targetUnitId:'a'},stars:{selectedUnitId:'b'},favoriteUnitId:'a',
    collectionSearch:{target:null,progress:{'lamp:b':3}},units:{a:{name:'A',constellation:1}},
    pinboard:{pins:{a:1},stickers:{}}};
  const calls=[];
  const set=(unitId,kind)=>{calls.push('set');state.collectionSearch.target={unitId,kind};return true;};
  const run=(fn=set)=>selectSticker.call({snapshot:()=>s},state,fn,()=>calls.push('refresh'),
    async()=>{calls.push('save');},{id:'a',epoch:3,endTick:22});
  return {s,state,run,calls};
}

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
