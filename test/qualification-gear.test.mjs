import test from 'node:test';
import assert from 'node:assert/strict';
import {canFitWeapon,fitWeapon,raidFitReady,staleRaidFit} from '../qualification-gear.mjs';

function fixture() {
  const shared={formation:'f',progress:'p',equipped:'e',epoch:5,levels:20,ranks:{x:4,y:5}};
  const s={...shared,view:'home',phase:'result',resultLeft:8,mode:'normal',fever:{charge:30},
    endTick:440,gear:18,invites:[],worn:{x:{weapon:'old'}}};
  const change={slot:'weapon',unitId:'x',from:'old',to:'new'};
  const offer={...shared,id:'x',name:'X',at:2000,change,before:100,after:101,personal:.1,median:200,
    qualification:{accepted:true,samples:512,goal:120,checks:[{id:'x',native:200,clears:[256,256]}]},
    clears:[1024,1024]};
  let end=structuredClone(s);
  const saved=[];
  const api={canWear:true,read:()=>end,simulate:(_,n,a,b,sec,c)=>({
    epoch:5,units:[{id:'x',dps:c?11:10}],damage:c?101:100}),
    wear(c,guard) {
      assert.deepEqual(c,change);
      assert.equal(guard.qualify,200);
      assert.equal(guard.reviewedSix,true);
      assert.equal(saved.at(-1).pending,true);
      end.equipped='new';
      end.worn.x.weapon='new';
      return true;
    }};
  const run=()=>fitWeapon(api,s,offer,4000,null,saved.at(-1),r=>saved.push(r),()=>false);
  return {s,offer,api,saved,end,run};
}

test('require the same build and two complete phase checks for a qualification weapon',async()=>{
  const {s,offer,run,saved}=fixture();
  for (const diff of [{focused:true},{paused:true},{epoch:6},{progress:'q'},{equipped:'a'},
    {worn:{}},{ranks:{x:5,y:5}},{invites:[1]},{resultLeft:6},{waiting:[[1,30]]},{fever:{running:true}}])
    assert.equal(canFitWeapon(offer,{...s,...diff},4000),false);
  assert.ok(canFitWeapon(offer,{...s,levels:22,ranks:{x:4,y:7}},4000));
  const party=structuredClone(offer);
  party.qualification.checks.push({id:'y'});
  assert.equal(canFitWeapon(party,{...s,levels:22,ranks:{x:4,y:7}},4000),false);
  assert.equal(canFitWeapon(offer,s,120000),false);
  assert.equal(canFitWeapon(offer,s,4000,{status:'active',change:offer.change}),false);
  assert.equal(canFitWeapon({...offer,clears:[1024,1023]},s,4000),false);
  assert.equal((await run()).verified,true);
  assert.equal(saved.at(-1).pending,false);
  assert.equal(await run(),undefined);
});

test('never equip through an interrupted, regressing or ambiguous weapon comparison',async()=>{
  for (const edit of [f=>f.end.focused=true,f=>f.end.endTick++,f=>f.end.gear++,f=>f.end.levels++,
    f=>f.api.simulate=()=>({epoch:5,damage:99,units:[{id:'x',dps:10}]})]){
    const f=fixture();
    edit(f);
    assert.equal((await f.run()).event,'qualification-gear-deferred');
    assert.equal(f.saved.length,0);
  }
  const f=fixture();
  f.api.wear=()=>{throw Error('lost reply')};
  await assert.rejects(f.run(),/lost reply/);
  assert.equal(f.saved.at(-1).pending,true);
  assert.equal(await f.run(),undefined);
});

function futureFit() {
  const f=fixture(),{s,offer}=f;
  const members=Array.from({length:14},(_,i)=>'p'+i).sort();
  const checks=[{id:'x',rank:4,best:0,favoriteSeconds:0},{id:'y',rank:5,best:9,favoriteSeconds:0}];
  const rematch={won:6,need:16,lead:'p0',lower:963/1024,expected:.014,best:0,members,checks};
  s.rateCapped='p0';
  delete offer.qualification;
  Object.assign(offer,{rematch,original:100,predicted:200});
  const owner={equipped:{weapon:'old'},items:['old','new'].map(instanceId=>({
    instanceId,slot:'weapon',quality:6,ownerUnitId:'x'}))};
  const state={equipment:{byUnit:{x:owner}},units:{x:{constellation:4},y:{constellation:5}},
    satellite:{raid:{best:6},byUnit:{y:{best:9,equipped:9}}}};
  for(const id of members) {
    state.units[id]={constellation:5};
    state.satellite.byUnit[id]={best:10,equipped:16};
  }
  const live={state,stats:()=>({}),price:w=>w.equipment.byUnit.x.equipped.weapon==='old'?100:200,
    angel:n=>({order:n,rematch:n===17,members:16,total:1000,unitId:'angel'+n})};
  return {...f,owner,live};
}

test('a later minute or rank on a different ally needs a fresh quote, never an adjusted receipt',()=>{
  const {s,offer}=futureFit(),copy=structuredClone(offer);
  const read=(patch={},now=30000)=>staleRaidFit(offer,{...s,favoriteTimes:{y:60},...patch},now);
  assert.deepEqual(read(),{field:'favoriteSeconds',from:0,to:60});
  assert.deepEqual(read({ranks:{...s.ranks,y:6}}),{field:'rank',from:5,to:6});
  assert.equal(canFitWeapon(offer,{...s,favoriteTimes:{y:60}},30000),false);
  for (const diff of [{focused:true},{paused:true},{epoch:6},{progress:'q'},{equipped:'other'},
    {favoriteTimes:{a:60}},{favoriteTimes:{}},{invites:[{}]},{fever:{running:true}},{mode:'challenge'}])
    assert.equal(read(diff),undefined);
  assert.equal(read({},120000),undefined);
  assert.equal(read({},0),undefined);
  assert.deepEqual(offer,copy);
});

test('a future weapon must still improve solo reach on the same unmodified tier seventeen party',()=>{
  const {s,offer,owner,live}=futureFit(),copy=structuredClone(live.state);
  const guard=Function('return ('+raidFitReady.toString()+')')();
  const check=(proposal=offer,status=s)=>guard(proposal.change,proposal,status,live);
  assert.equal(check(),true);
  assert.deepEqual(live.state,copy);
  for (const patch of [{expected:.009},{lower:962/1024},{won:5},{need:13},{best:1},{members:[]},{checks:[]}])
    assert.equal(check({...offer,rematch:{...offer.rematch,...patch}}),false);
  for(const diff of [{rateCapped:null},{ranks:{x:4,y:6}},{favoriteTimes:{y:60}},{worn:{}}])
    assert.equal(check(offer,{...s,...diff}),false);
  for(const patch of [{original:99},{predicted:201},{predicted:100}])
    assert.equal(check({...offer,...patch}),false);
  for(const item of owner.items) {
    item.locked=true;
    assert.equal(check(),false);
    item.locked=false;
  }
  live.state.satellite.byUnit.y.equipped=8;
  assert.equal(check(),false);
  live.state.satellite.byUnit.y.equipped=9;
  live.state.satellite.raid.best=5;
  assert.equal(check(),false);
});

test('a verified fit holds the same owner, allows a separate teammate later and never spends a potion',async()=>{
  const f=futureFit(),{offer,s,api,saved,end}=f;
  const ready=prev=>canFitWeapon(offer,s,70000,null,prev);
  assert.ok(ready());
  const prior={at:4000,verified:true,fitted:['y']};
  assert.ok(ready(prior));
  assert.equal(ready({...prior,fitted:['x']}),false);
  assert.equal(ready({...prior,at:20000}),false);
  assert.equal(ready({...prior,pending:true}),false);
  api.wear=(change,guard)=>{
    assert.equal(guard.qualify,undefined);
    assert.equal(guard.raid.predicted,200);
    assert.ok(raidFitReady(change,guard.raid,s,f.live));
    assert.equal(saved.at(-1).pending,true);
    end.equipped='changed';
    end.worn.x.weapon='new';
    return true;
  };
  const result=await fitWeapon(api,s,offer,70000,null,prior,r=>saved.push(r),()=>false);
  assert.equal(result.verified,true);
  assert.deepEqual(saved.at(-1).fitted,['y','x']);
});

test('an independently repriced twenty-member jewel checks its exact slot, roster and receipt',async()=>{
  const f=futureFit(),{offer,s,live,owner,api,end,saved}=f;
  const r=offer.rematch;
  Object.assign(r,{won:7,need:20,independent:.015,change:{...offer.change,slot:'jewel'}});
  offer.change={...r.change};
  const {state}=live;
  for(const id of ['p14','p15']) {
    r.members.push(id);
    state.units[id]={constellation:5};
    state.satellite.byUnit[id]={best:10};
  }
  r.members.sort();
  for(const id of r.members) state.satellite.byUnit[id].equipped=17;
  for(const id of ['z','w']) {
    state.units[id]={constellation:6};
    r.checks.push({id,rank:6,best:0,favoriteSeconds:0});
    s.ranks[id]=6;
  }
  state.satellite.raid.best=7;
  live.angel=n=>({order:n,rematch:n===18,members:20,total:1000,unitId:'angel'+n});
  owner.equipped={weapon:'fixed',jewel:'old'};
  for(const i of owner.items)i.slot='jewel';
  s.worn.x={...owner.equipped};
  end.worn.x={...owner.equipped};
  live.price=w=>w.equipment.byUnit.x.equipped.jewel==='new'?200:100;
  const guard=Function('return ('+raidFitReady.toString()+')')();
  const check=(patch={})=>guard(offer.change,{...offer,rematch:{...r,...patch}},s,live);
  assert.equal(check(),true);
  for(const patch of [{change:{...r.change,to:'other'}},{change:{...r.change,slot:'weapon'}},
    {need:16},{won:6},{independent:.013},{independent:undefined},{lower:.93},{checks:r.checks.slice(1)}])
    assert.equal(check(patch),false);
  owner.items[1].locked=true;
  assert.equal(check(),false);
  owner.items[1].locked=false;
  const prev={at:4000,verified:true,fitted:[JSON.stringify(['x','weapon'])]};
  assert.ok(canFitWeapon(offer,s,70000,null,prev));
  assert.equal(canFitWeapon(offer,s,70000,null,{...prev,fitted:[JSON.stringify(['x','jewel'])]}),false);
  api.wear=(change,proof)=>{
    assert.equal(guard(change,proof.raid,s,live),true);
    end.equipped='changed';
    end.worn.x.jewel='new';
    return true;
  };
  const out=await fitWeapon(api,s,offer,70000,null,prev,x=>saved.push(x),()=>false);
  assert.equal(out.verified,true);
  assert.equal(end.worn.x.weapon,'fixed');
  assert.deepEqual(saved.at(-1).fitted,[...prev.fitted,JSON.stringify(['x','jewel'])]);
});
