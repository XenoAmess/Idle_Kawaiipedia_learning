import test from 'node:test';
import assert from 'node:assert/strict';
import {raidPath,soloRoster,soloTrainingIds} from '../raid-plan.mjs';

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

test('an ally outside the ordinary top 24 can complete a real qualification route',()=>{
  const s=model(),sat=s.satellite;
  sat.byUnit.d={best:9,equipped:9};
  const ranked=['a','b','c',...Array.from({length:24},(_,i)=>'f'+i),'d','e'].map(id=>({id}));
  const quote=rows=>raidPath(s,angel,lead,rows.map(({id})=>({id,best:sat.byUnit[id]?.best??0,
    tier:10,predicted:id==='d'?1600:1500})),()=>6000);
  const pool=Function('return ('+soloRoster.toString()+')')();
  const actual=pool(ranked,sat);
  assert.deepEqual(actual,[...ranked.slice(0,24),{id:'d'}]);
  assert.equal(quote(ranked.slice(0,24)),undefined);
  assert.deepEqual(quote(actual).route.contenders,['d','c']);
  sat.byUnit.d.equipped=8;
  assert.deepEqual(pool(ranked,sat),ranked.slice(0,24));
});

test('also examine a paid direct qualifier without using targets from another stage',()=>{
  const ranked=Array.from({length:30},(_,i)=>({id:'u'+i}));
  const sat={raid:{best:6},byUnit:{u25:{best:10,equipped:16},u26:{best:8,equipped:7}}};
  const check=(won,ids)=>soloRoster(ranked,sat,{won,ids}).slice(24);
  assert.deepEqual(check(6,['u25','u26','u29']),[{id:'u29'}]);
  assert.deepEqual(check(6,['u28','u28','u1']),[{id:'u28'}]);
  assert.deepEqual(check(5,['u29']),[]);
  assert.deepEqual(check(6,['u27','u28','u29','u30']),[]);
  assert.deepEqual(check(6,null),[]);
});

test('a paid direct contender remains visible after takeover without restoring old goals or prices',()=>{
  const ranked=Array.from({length:33},(_,i)=>({id:'p'+(i+1)}));
  const sat={raid:{best:7},byUnit:{p25:{best:9,equipped:9},p29:{best:9,equipped:9}}};
  const spent={sixteen:{attack_up:{p28:50}},twenty:{
    attack_up:{p29:145,p25:25,p27:125},crit_rate_up:{p18:2112,p29:75}}};
  const owners=soloTrainingIds(7,undefined,spent);
  assert.deepEqual(owners,{won:7,ids:['p29','p25','p27','p18']});
  assert.deepEqual(soloRoster(ranked,sat).slice(24),[ranked[24],ranked[28]]);
  assert.deepEqual(soloRoster(ranked,sat,owners).slice(24),[ranked[24],ranked[26],ranked[28]]);
  const live={won:7,owners:[{id:'p26',goal:{attack:100}}]};
  assert.deepEqual(soloTrainingIds(7,live,spent),{won:7,ids:['p26']});
  assert.equal(soloTrainingIds(6,live,spent),undefined);
  assert.equal(soloTrainingIds(7,null,{twenty:{attack_up:{p27:-1,p29:0,p30:'100'}}}),undefined);
  spent.twenty.attack_up.p26=5;
  assert.equal(soloTrainingIds(7,undefined,spent),undefined);
});
