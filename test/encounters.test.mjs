import test from 'node:test';
import assert from 'node:assert/strict';
import {encounterProfile} from '../renderer.mjs';
import {searchHorizon} from '../collection.mjs';

function read(options={},roll,already=false) {
  const units=[1,2,4,5,5].map((rare,id)=>({id:String(id),name:'U'+id,rare}));
  const unlockedRares=already?[1,2,3,4,5]:[1,2,3,4];
  const state={units:Object.fromEntries(units.map(u=>[u.id,u])),unlockedRares};
  const original=structuredClone(state);
  const receiver={snapshot:()=>({mode:'normal',view:'home',
    collection:{search:{id:'2',wins:359}},...options})};
  const odds=(pool,weights,hunted,star,cd)=>{
    assert.deepEqual(hunted,['2']);
    assert.equal(star,'1');
    assert.equal(cd.id,'0');
    assert.equal(weights.includes(5),pool.some(u=>u.id==='3'));
    return pool.map(()=>1/pool.length);
  };
  const report=encounterProfile.call(receiver,state,{},()=>['2'],units=>units,id=>id==='4',
    ()=> '1',()=>({id:'0'}),(_,allowed)=>allowed,roll??odds);
  assert.deepEqual(state,original);
  return searchHorizon(report);
}

test('use native encounter weights for each pool, excluding angels and preserving selections',()=>{
  const {current,withLR,remaining}=read();
  assert.equal(remaining,241);
  assert.equal(current.pool,3);
  assert.equal(current.expectedFightsToPity,723);
  assert.equal(withLR.pool,4);
  assert.equal(withLR.rarity[5],.25);
  assert.equal(withLR.expectedFightsToPity,964);
  assert.deepEqual(current.selected.map(u=>[u.cd,u.star,u.hunt,u.search]),
    [[true,false,false,false],[false,true,false,false],[false,false,true,true]]);
  assert.equal(read({},null,true).withLR,undefined);
});

test('skip paused sessions and never invent an estimate for an unavailable search',()=>{
  for (const change of [{mode:'solo'},{view:'other'},{focused:true},{paused:true}])
    assert.equal(read(change,()=>assert.fail()),null);
  assert.equal(read({collection:null}).current.expectedFightsToPity,undefined);
  assert.equal(read({collection:{search:{id:'4',wins:30}}}).current.expectedFightsToPity,null);
  for (const bad of [[],[0,0,0],[1,-1,1],[NaN,0,1]]) assert.throws(()=>read({},()=>bad));
  assert.throws(()=>read({collection:{search:{id:'2',wins:601}}}));
});

test('price a shared hunt and star on a private state and include the displaced star',()=>{
  const units={a:{id:'a',rare:1,name:'A'},b:{id:'b',rare:2,name:'B'},c:{id:'c',rare:1,name:'C'}};
  const stars={selectedUnitId:'a',byUnit:{a:{count:1},b:{count:2}}};
  function audit({owned=true,active=true,hunt=true,unlocked=true,selected='a'}={}) {
    const state={units,unlockedRares:unlocked?[1,2]:[1],stars:structuredClone(stars)};
    if (!owned) delete state.stars.byUnit.b;
    state.stars.selectedUnitId=selected;
    const original=structuredClone(state);
    const self={snapshot:()=>({mode:'normal',view:'home',collection:{search:{id:'b',wins:570}}})};
    const star=s=>active?s.stars.selectedUnitId:'a';
    const p=encounterProfile.call(self,state,{},()=>hunt?['b']:[],list=>list,()=>false,
      star,()=>null,()=>({}),(pool,weights,targets,id)=>id==='a'?[.3,.2,.5]:[.25,.3,.45]);
    assert.deepEqual(state,original);
    return searchHorizon(p);
  }
  const d=audit();
  assert.equal(d.current.expectedFightsToPity,150);
  assert.equal(d.withSearchStar.expectedFightsToPity,100);
  assert.deepEqual(d.withSearchStar.selected.map(u=>[u.name,u.star,u.chance]),[['A',false,.25],['B',true,.3]]);
  for (const opt of [{owned:false},{active:false},{hunt:false},{unlocked:false},{selected:'b'}])
    assert.equal(audit(opt).withSearchStar,undefined);
});
