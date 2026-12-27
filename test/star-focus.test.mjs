import {test} from 'node:test';
import assert from 'node:assert/strict';
import {StarFocus,starPlan,rankStars} from '../star-focus.mjs';
import {changeStar} from '../renderer.mjs';

const profile={active:'a',revision:8,hunted:['b'],search:{id:'b'},listed:[
  {id:'a',name:'A',count:1},{id:'b',name:'B',count:3}],
  cases:[{id:'a',odds:[.6,.4]},{id:'b',odds:[.3,.7]}]};
const sim={damage:3000,epoch:1,units:[{id:'a',dps:5},{id:'b',dps:95}]};
function trial() {
  const collection={starId:'a',starRevision:8,search:profile.search};
  const guard={epoch:1,endTick:100,levels:5,formation:'f',equipped:'old',progress:'same'};
  const s={...guard,phase:'result',view:'home',mode:'normal',fever:{charge:10},invites:[],
    collection,resultLeft:9};
  const state={units:{b:{rare:2,constellation:1}},unlockedRares:[1,2],
    stars:{selectedUnitId:'a',byUnit:{b:{count:3}},revision:8}};
  let writes=0,saves=0;
  const selected=(stars,id)=>{writes++;stars.selectedUnitId=id;stars.revision++;return true;};
  const selectStar=req=>changeStar.call({snapshot:()=>s},state,selected,async()=>{
    saves++;
    collection.starId='b';
  },()=>['b'],w=>w.stars.selectedUnitId,req);
  const api={encounters:async()=>profile,simulate:async()=>sim,read:async()=>s,selectStar};
  const disk=[];
  const worker=new StarFocus({expected:'a'},d=>disk.push(d));
  const req={from:'a',to:'b',guard,hunt:['b'],search:profile.search,revision:8};
  return {api,s,state,req,count:()=>[writes,saves],worker,disk};
}

test('require two clear winners, valid distributions and no loss to the active search',()=>{
  const alt={...sim,units:[{id:'a',dps:99},{id:'b',dps:1}]};
  assert.equal(starPlan(profile,[sim,sim]).to.id,'b');
  assert.equal(starPlan(profile,[sim,alt]),undefined);
  assert.equal(starPlan({...profile,search:{id:'a'}},[sim,sim]),undefined);
  assert.equal(starPlan({...profile,search:{id:'missing'}},[sim,sim]),undefined);
  assert.deepEqual(rankStars({...profile,cases:[{id:'a',odds:[1,1]}]},sim),[]);
  const close={...profile,cases:[profile.cases[0],{id:'b',odds:[.6,.4]}]};
  const equal={...sim,units:[{id:'a',dps:50},{id:'b',dps:50}]};
  assert.equal(starPlan(close,[equal,equal]),undefined);
});

test('persist intent before the native selector, verify, and preserve a manual change across restarts',async()=>{
  const f=trial();
  const result=await f.worker.attempt(f.api,f.s,1,()=>false);
  assert.equal(result.verified,true);
  assert.deepEqual(f.count(),[1,1]);
  assert.equal(f.disk[0].pending.to,'b');
  assert.equal(f.disk[1].expected,'b');
  assert.equal(f.worker.observe(f.s.collection),undefined);
  f.s.collection.starId=null;
  assert.equal(f.worker.observe(f.s.collection).event,'star-preserved');
  const next=new StarFocus(f.disk.at(-1),()=>assert.fail());
  f.s.collection.starId='b';
  await next.attempt(f.api,f.s,2000000,()=>false);
  assert.deepEqual(f.count(),[1,1]);
});

test('final star guard rejects stale evidence or interruptions and never retries a lost reply',async()=>{
  for (const change of [{focused:true},{paused:true},{epoch:3},{endTick:2},{formation:'new'},
    {phase:'battle'},{resultLeft:2},{skillActive:true},{invites:[5]},{waiting:[[4,10]]},
    {fever:{ready:true}},{mode:'solo'},{collection:{search:null}}]) {
    const f=trial();
    Object.assign(f.s,change);
    assert.equal(await f.api.selectStar(f.req),null);
    assert.deepEqual(f.count(),[0,0]);
  }
  for (const change of [{selectedUnitId:'c'},{revision:9},{byUnit:{}}]) {
    const f=trial();
    Object.assign(f.state.stars,change);
    assert.equal(await f.api.selectStar(f.req),null);
    assert.deepEqual(f.count(),[0,0]);
  }
  const f=trial();
  await assert.rejects(f.worker.attempt({...f.api,selectStar:async()=>{throw Error('lost');}},
    f.s,1,()=>false),/lost/);
  const next=new StarFocus(f.disk.at(-1),()=>assert.fail());
  await next.attempt(f.api,f.s,2000000,()=>false);
  assert.deepEqual(f.count(),[0,0]);
});
