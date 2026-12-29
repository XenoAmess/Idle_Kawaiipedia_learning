import test from 'node:test';
import assert from 'node:assert/strict';
import {canFitWeapon,fitWeapon} from '../qualification-gear.mjs';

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
