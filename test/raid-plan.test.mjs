import test from 'node:test';
import assert from 'node:assert/strict';
import {raidPath} from '../raid-plan.mjs';

const angel=order=>({order,rematch:order>10,unitId:'angel'+order,
  total:order*100,damage:order*.05,members:[2,3,5][order-11]});
const lead={id:'a',share:1};
const options=['c','d'].map((id,i)=>({id,best:0,tier:10,predicted:1500+i}));
const full={best:10,equipped:12};
function model() {
  return {units:Object.fromEntries(['a','b','angel1','c','d','e'].map(id=>[id,{constellation:1}])),
    satellite:{raid:{best:2},byUnit:{a:{...full},b:full,angel1:full,e:full}}};
}

test('plan all missing members before spending a qualification battle and exclude angels',()=>{
  const s=model(),quote=(choices=options)=>raidPath(s,angel,lead,choices,()=>6000);
  assert.equal(quote(options.slice(0,1)),undefined);
  assert.equal(quote([options[0],options[0]]),undefined);
  const r=quote();
  assert.equal(r.id,'d');
  assert.deepEqual(r.route.contenders,['d','c']);
  assert.deepEqual(r.route.members,['a','b','e']);
  s.satellite.byUnit.d=full;
  assert.equal(quote().id,'c');
  s.satellite.byUnit.c=full;
  const p=quote();
  assert.equal(p.id,'a');
  assert.equal(p.tier,3);
  assert.equal(p.route.kind,'rematch');
  assert.ok(Math.abs(p.route.gain-.03125)<1e-9);
});

test('reject uncertain unlocks, manual wearing, weak leaders, and unknown satellite rules',()=>{
  const s=model(),quote=(fn=angel,who=lead,n=5500)=>raidPath(s,fn,who,options,()=>n);
  assert.ok(quote());
  assert.equal(quote(angel,lead,5199),undefined);
  assert.equal(quote(angel,{...lead,share:.93}),undefined);
  assert.equal(quote(n=>n===1?angel(2):angel(n)),undefined);
  assert.equal(quote(n=>n===13?{...angel(n),members:NaN}:angel(n)),undefined);
  s.satellite.byUnit.a.equipped=10;
  assert.equal(quote(),undefined);
  s.satellite.byUnit.a.equipped=12;
  s.satellite.byUnit.c={best:4,equipped:2};
  assert.equal(quote(),undefined);
  delete s.satellite.byUnit.c;
  s.satellite.raid.best=10;
  assert.equal(quote(),undefined);
});
