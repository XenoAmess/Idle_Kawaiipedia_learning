import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { forecastFromTotals,cachedStats,frameGauge,initialSurge,nextBattle,projectCombat,sealSnapshot,saveSealSnapshot } from '../carry.mjs';
import { planFormation,compareFormationFrames } from '../formation-frames.mjs';

test('a formation copy recomputes rows without modifying the reference',()=>{
  const units=Object.fromEntries([...'abcdef'].map((id,position)=>[id,
    {id,name:id,position,element:position===5?'wind':'water'}]));
  const snapshot={world:{units},rows:[[0,{multipliers:{attack:2}}]],reference:{damage:1}};
  const copy=structuredClone(snapshot);
  const {next,swaps}=planFormation(snapshot,['b','f']);
  assert.deepEqual(swaps,[['b','f']]);
  assert.deepEqual(next.rows,[]);
  assert.equal(next.world.units.f.position,1);
  assert.equal(next.reference,undefined);
  assert.deepEqual(snapshot,copy);
  for (const names of [[],['b'],['a','x'],['b','f','a','f']])
    assert.throws(()=>planFormation(snapshot,names));
  units.a.name='b';
  assert.throws(()=>planFormation(snapshot,['b','f']),/ambiguous/);
});

test('paired formation holdout exposes an early loss even when the full fight improves',async()=>{
  const units=Object.fromEntries(['a','b'].map((id,position)=>[id,{id,position,name:id,favoriteSeconds:0}]));
  const data={world:{units},rows:[],stats:{},reference:{damage:90,dps:{a:2,b:1}}};
  const noop=()=>{},seeds=[];
  const engine={collectionBonuses:noop,achievementBonuses:noop,starStatMultiplier:noop,
    pinUnitBonuses:noop,satelliteDamageMultiplier:noop,getEquipmentModifiers:noop,
    resetEquipmentSpecials:u=>u,nextAbilitySurgeAt:noop,comparisonDice:noop,
    seededRandom:seed=>seeds.push(seed),estimateDpsByUnit:async()=>new Map([['a',2],['b',1]]),
    simulateCombatSecond([a],positions,update,random,clock,surge,dice,dealt) {
      const extra=a.position && !Number.isInteger(clock/1000) ? (clock<=25000?-1:1) : 0;
      if (dealt) {
        dealt.set('a',(dealt.get('a')||0)+2+extra);
        dealt.set('b',(dealt.get('b')||0)+1);
      }
      return 3+extra;
    }};
  for (const holdout of [false,true]) {
    const r=await compareFormationFrames(engine,data,['a','b'],holdout);
    const count=holdout?48:32;
    const ids=Array.from({length:count},(_,i)=>'formation:'+(i+(holdout?160:0)));
    assert.deepEqual(seeds.slice(-count*2),[...ids,...ids]);
    assert.equal(r.samples,count);
    assert.equal(r.firstTen.wins,0);
    assert.equal(r.full.wins,count);
    assert.ok(r.firstTen.gain<0 && r.full.gain>0);
    assert.equal(units.a.position,0);
  }
});

test('frame warmup resets attack progress per sample and only counts measured damage',()=>{
  const snapshot={world:{units:{a:{id:'a',position:0,currentSpeed:1500}}},stats:{},rows:[]};
  const noop=()=>{};
  const engine={collectionBonuses:noop,achievementBonuses:noop,starStatMultiplier:noop,
    pinUnitBonuses:noop,satelliteDamageMultiplier:noop,getEquipmentModifiers:noop,
    resetEquipmentSpecials:u=>u,seededRandom:noop,nextAbilitySurgeAt:noop,comparisonDice:noop,
    simulateCombatSecond([u],positions,update,random,clock,surge,dice,dealt) {
      if (clock<=50) assert.equal(u.atkGauge,0);
      u.atkGauge+=u.currentSpeed/1000;
      if (u.atkGauge>=1) u.atkGauge--;
      if (clock<=15000) assert.equal(dealt,undefined);
      if (dealt) dealt.set(u.id,(dealt.get(u.id)||0)+2);
      return 2;
    }};
  const params={seconds:10,samples:3,hz:20,carry:false};
  const result=projectCombat(engine,{snapshot},{...params,byUnit:true});
  assert.deepEqual(result.results,[400,400,400]);
  assert.deepEqual(result.damageByUnit,{a:400});
  assert.deepEqual(result.forecast,{damage:400,dps:{a:40}});
  assert.equal(projectCombat(engine,{snapshot},params).damageByUnit,undefined);
  const burst={...engine,simulateFrame([u]) {
    const start=u.atkGauge;
    u.atkGauge+=u.currentSpeed/20000;
    u.atkGauge+=6.24;
    assert.ok(Math.abs(u.atkGauge-start-6.315)<1e-10);
    u.atkGauge-=Math.floor(u.atkGauge);
    return 1;
  }};
  assert.deepEqual(projectCombat(burst,{snapshot},params).results,[200,200,200]);
  const lit={...snapshot,world:{...snapshot.world,asterism:{units:{a:{lights:'c'}}}}};
  assert.throws(()=>projectCombat(burst,{snapshot:lit},params),/constellation rules/);
  const supported={...burst,asterismBonuses:(world,u)=>({critMult:world.asterism.units[u.id].lights==='c'?2:1}),
    simulateFrame:([u])=>u.lightBonuses.critMult};
  assert.deepEqual(projectCombat(supported,{snapshot:lit},params).results,[400,400,400]);
  assert.equal(snapshot.world.units.a.lightBonuses,undefined);
  const seeds=[],indices=[],checks=[];
  const later=projectCombat({...engine,checkpoint:()=>checks.push(indices.length),
    seededRandom:s=>seeds.push(s),comparisonDice:(_,i)=>indices.push(i)},
    {snapshot},{...params,split:true,seconds:30,seedStart:160});
  assert.deepEqual(later.firstTen,[400,400,400]);
  assert.deepEqual(later.results,[1200,1200,1200]);
  assert.deepEqual(seeds,['formation:160','formation:161','formation:162']);
  assert.deepEqual(indices,[160,161,162]);
  assert.deepEqual(checks,[0,1,2]);
  assert.throws(()=>projectCombat(engine,{snapshot},{...params,split:true}),/split/);
  assert.throws(()=>projectCombat(engine,{snapshot},{...params,seedStart:-1}),/seed/);
});

test('divide attack progress across frames without scaling shared speed or spent attacks',()=>{
  const u={atkGauge:0.2,currentSpeed:2000};
  frameGauge(u,60);
  let total=0;
  for (let i=0;i<60;i++) {
    if (i===30) u.currentSpeed=3000;
    u.atkGauge+=u.currentSpeed/1000;
    const count=Math.floor(u.atkGauge);
    u.atkGauge-=count;
    total+=count;
  }
  assert.equal(u.currentSpeed,3000);
  assert.equal(total,2);
  assert.ok(Math.abs(u.atkGauge-0.7)<1e-9);
  assert.throws(()=>{u.atkGauge+=1;},/Unexpected gauge/);
  assert.throws(()=>projectCombat(null,null,{hz:0}),/tick rate/);
  assert.throws(()=>projectCombat(null,null,{hz:10,carry:false}),/tick rate/);
});

test('a measured surge can already be ready, and later draws stay aligned',()=>{
  const engine={nextAbilitySurgeAt:(t,r)=>t+6000+r()*8000};
  const d={clock:10000,surgeReadyAt:9000};
  let draws=0;
  const random=()=>{draws++;return 0.5;};
  assert.equal(initialSurge(engine,d,random,true,true),9000);
  assert.equal(draws,1);
  assert.equal(initialSurge(engine,d,random,true,false),20000);
  assert.equal(draws,2);
  for (const invalid of [undefined,null,NaN,24001])
    assert.throws(()=>initialSurge(engine,{...d,surgeReadyAt:invalid},random,true,true),/timer/);
  assert.throws(()=>initialSurge(engine,d,random,false,true),/timer/);
});

const data={endTick:36001,last:150,time:1500};
const source={time:new Date(1200).toISOString(),event:'round',endTick:36001,damage:150};
const result={...source,time:new Date(21500).toISOString(),endTick:36101,damage:170};

test('only collect matching direct launch snapshots while the action has time to spare',async()=>{
  const s={phase:'result',mode:'normal',view:'home',epoch:4,endTick:data.endTick,lastDamage:data.last,resultLeft:6};
  const request={action:'start',view:'home',epoch:4,value:7};
  const record={...data,epoch:4,surgeReadyAt:6000};
  let calls=0;
  const api={carry:async()=>{calls++;return record;}};
  for (const diff of [{paused:true},{focused:true},{epoch:3},{view:'seals'},{phase:'battle'},{resultLeft:2.9}])
    assert.equal(await sealSnapshot(api,{...s,...diff},request),undefined);
  assert.equal(await sealSnapshot(api,{...s,resultLeft:4},{...request,advance:true}),undefined);
  assert.equal(calls,0);
  for (const diff of [{last:0},{endTick:4000},{epoch:7},{surgeReadyAt:undefined}])
    assert.equal(await sealSnapshot({carry:async()=>({...record,...diff})},s,request),undefined);
  const collected=await sealSnapshot(api,s,request);
  assert.equal(collected.hp,undefined);
  const first=await sealSnapshot(api,{...s,nextSeal:12,nextHp:5e12},{...request,value:12,advance:true});
  assert.equal(first.hp,5e12);
  for (const hp of [8e15,1.6e16,3.2e16,2e15*2**10*10**10*15000**5,0,-1,4.5,NaN,Infinity]) {
    const saved=await sealSnapshot(api,{...s,nextSeal:23,nextHp:hp},{...request,value:23,advance:true});
    assert.equal(saved.hp,hp>=8e15 && hp!==Infinity ? hp : undefined);
  }
  assert.equal((await sealSnapshot(api,{...s,nextSeal:12,nextHp:5e12},request)).hp,undefined);
  const start={event:'start',time:new Date(1600).toISOString(),receipt:{epoch:4},success:true,target:7};
  const outcome={event:'outcome',action:'start',stage:7,result:'observed',time:new Date(32000).toISOString(),damage:650};
  assert.equal(nextBattle(collected,[source,start,outcome]).actual,650);
  for (const diff of [{receipt:{epoch:2}},{target:6},{time:source.time},{success:false}])
    assert.equal(nextBattle(collected,[source,{...start,...diff},outcome]),undefined);
  assert.equal(nextBattle(collected,[source,result]),undefined);
  assert.equal(nextBattle(collected,[source,start,start,outcome]),undefined);
});

test('keep 24 launch records separate from one-off captures',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'carry-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const own=path.join(dir,'warm-123.json');
  fs.writeFileSync(own,'untouched');
  for (let i=0;i<24;i++) saveSealSnapshot({i},dir);
  const oldest=path.join(dir,'warm-seal-7.json');
  fs.utimesSync(oldest,1,1);
  saveSealSnapshot({i:24},dir);
  assert.equal(fs.readdirSync(dir).length,25);
  assert.equal(JSON.parse(fs.readFileSync(oldest)).i,24);
  assert.equal(fs.readFileSync(own,'utf8'),'untouched');
});

test('only pair adjacent ordinary battles with the same control and build',()=>{
  assert.deepEqual(nextBattle(data,[source,result]),{seconds:10,actual:170});
  for (const event of ['paused','control-change','progress-change','gear-change','recruit',
    'solo','fever-round','excluded-round','disconnected','elixir'])
    assert.equal(nextBattle(data,[source,{event},result]),undefined);
  assert.equal(nextBattle(data,[source,{...result,endTick:36201}]),undefined);
  assert.equal(nextBattle({...data,time:50000},[source,result]),undefined);
});

test('a matching challenge outcome uses the 30-second horizon',()=>{
  const start={event:'start',success:true,target:7};
  const outcome={event:'outcome',action:'start',stage:7,result:'observed',damage:650};
  assert.deepEqual(nextBattle(data,[source,start,outcome]),{seconds:30,actual:650,stage:7});
  const dialog={event:'paused',reason:'dialog',time:new Date(32000).toISOString()};
  const defeat={...outcome,time:new Date(32001).toISOString(),won:false};
  assert.equal(nextBattle(data,[source,start,dialog,defeat]).stage,7);
  assert.equal(nextBattle(data,[source,start,{...dialog,reason:'player'},defeat]),undefined);
  assert.equal(nextBattle(data,[source,start,dialog,{...defeat,time:new Date(33100).toISOString()}]),undefined);
  assert.equal(nextBattle(data,[source,start,{...outcome,stage:6}]),undefined);
  assert.equal(nextBattle(data,[source,start,result]),undefined);
});

test('missing gauge state cannot produce a carry forecast',()=>{
  const snapshot={world:{units:{a:{id:'a'}}}};
  assert.throws(()=>projectCombat(null,{snapshot,clock:1}),/Missing live/);
});

test('a minute follows the same combat clock through the 10 and 30 second boundaries',()=>{
  const snapshot={world:{units:{x:{id:'x',position:0}}},stats:{},rows:[]};
  const data={snapshot,clock:4000,dynamic:{x:{atkGauge:.1,activeBuffs:[]}}};
  const idle=()=>{};
  const engine={collectionBonuses:idle,achievementBonuses:idle,starStatMultiplier:idle,
    pinUnitBonuses:idle,satelliteDamageMultiplier:idle,getEquipmentModifiers:idle,
    seededRandom:idle,nextAbilitySurgeAt:idle,comparisonDice:idle,
    simulateCombatSecond:(_u,_p,_s,_r,t)=>t<=14000?1:t<=34000?2:3};
  const r=projectCombat(engine,data,{seconds:60,samples:2,split:true,hz:20});
  assert.deepEqual(r.firstTen,[200,200]);
  assert.deepEqual(r.firstThirty,[1000,1000]);
  assert.deepEqual(r.results,[2800,2800]);
  assert.throws(()=>projectCombat(engine,data,{seconds:60,samples:2,split:true,carry:false}),/split/);
});

test('skip only unchanged stat inputs within the same sample and unit',()=>{
  let calls=0;
  const update=cachedStats((u,b,f,r,t)=>{
    u.activeBuffs=u.activeBuffs.filter(x=>x.expiresAt>t);
    return ++calls;
  });
  const u={activeBuffs:[]},tick=(t=100)=>update(u,null,null,null,t);
  assert.equal(tick(),1);
  assert.equal(tick(),1);
  u.activeBuffs=[];
  assert.equal(tick(),2);
  const buff={type:'crit_add',value:5,sourceTraitType:'a',expiresAt:200};
  u.activeBuffs.push(buff);
  assert.equal(tick(),3);
  assert.equal(tick(199),3);
  buff.sourceTraitType='b';
  assert.equal(tick(199),4);
  buff.value=4;
  assert.equal(tick(199),5);
  buff.type='attack_add';
  assert.equal(tick(199),6);
  assert.equal(tick(200),7);
  assert.deepEqual(u.activeBuffs,[]);
  assert.equal(tick(201),7);
  assert.equal(update({...u},null,null,null,201),8);
});

test('never suppress moving effects, scheduled landings or signature ticks',()=>{
  for (const change of [{comingBuffs:[{}]},{equipmentCombat:{weaponSignature:{}}}]) {
    let calls=0;
    const update=cachedStats(()=>++calls),u={activeBuffs:[]};
    assert.equal(update(u),1);
    Object.assign(u,change);
    assert.equal(update(u),2);
    assert.equal(update(u),3);
    for (const key in change) delete u[key];
    assert.equal(update(u),4);
    assert.equal(update(u),4);
    const b={moves:false,expiresAt:300};
    u.activeBuffs.push(b);
    const tick=()=>update(u,null,null,null,50);
    assert.equal(tick(),5);
    assert.equal(tick(),5);
    b.moves=true;
    assert.equal(tick(),6);
    assert.equal(tick(),7);
  }
});

test('regroup the exact native damage in first-hit order before rounding',()=>{
  const entries=[['main',11164409914995.21875],['aux',0.09375],['last',0.1875]];
  const totals=new Map(entries.map(([id,n])=>[id,n*4]));
  const control=forecastFromTotals(totals,4,30);
  assert.equal(Math.round(entries.reduce((sum,[,n])=>sum+n,0)),11164409914996);
  assert.equal(control.damage,11164409914995);
  assert.deepEqual(control.dps,{main:372146997167,aux:0,last:0});
  assert.notEqual(control.damage,control.dps.main*30);
});

test('combat binds the base and row once per projection and still refreshes every tick',()=>{
  const units={a:{id:'a',position:0},b:{id:'b',position:5}};
  let reads=0,calls=0;
  const params={a:{speed:12},b:{speed:38}};
  const stats=new Proxy(params,{get(obj,k){reads++;return obj[k]}});
  const snapshot={world:{units},stats,rows:[[0,{multipliers:{speed:2}}],[1,{multipliers:{speed:3}}]]};
  const noop=()=>{};
  const engine={collectionBonuses:noop,achievementBonuses:noop,starStatMultiplier:noop,
    pinUnitBonuses:noop,satelliteDamageMultiplier:noop,getEquipmentModifiers:noop,
    resetEquipmentSpecials:u=>u,seededRandom:noop,nextAbilitySurgeAt:noop,comparisonDice:noop,
    refreshEquipmentStats(u,base,favorite,row,t) {
      calls++;
      assert.equal(base,params[u.id]);
      assert.equal(row.speed,u.position===0?2:3);
      u.currentSpeed=base.speed*row.speed+(t>20000?1:0);
    },
    simulateCombatSecond(group,positions,update,random,t) {
      for (const u of group) update(u,t);
      return group[0].currentSpeed;
    }};
  const run=()=>projectCombat(engine,{snapshot},{seconds:10,samples:2,hz:20,carry:false});
  assert.deepEqual(run().results,[4900,4900]);
  assert.equal(reads,2);
  units.a.position=5;
  units.b.position=0;
  params.a={speed:15};
  assert.deepEqual(run().results,[9100,9100]);
  assert.equal(reads,4);
  assert.equal(calls,2*2*2*25*20);
  assert.deepEqual(Reflect.ownKeys(units.a),['id','position']);
});

test('steady weapon signatures can reuse unchanged stats but never a live weapon effect',()=>{
  let calls=0;
  const update=cachedStats(()=>++calls,new Set(['flat']));
  const u={equipmentCombat:{weaponSignature:{kind:'flat'}},activeBuffs:[]};
  const tick=()=>update(u,null,null,null,10);
  assert.equal(tick(),1);
  assert.equal(tick(),1);
  u.equipmentCombat.weaponSignature={kind:'flat'};
  assert.equal(tick(),2);
  const b={type:'tempo',value:1,expiresAt:20};
  u.activeBuffs.push(b);
  assert.equal(tick(),3);
  assert.equal(tick(),3);
  b.own='weapon';
  assert.equal(tick(),4);
  assert.equal(tick(),5);
  u.activeBuffs=[];
  u.equipmentCombat.weaponSignature.kind='dynamic';
  assert.equal(tick(),6);
  assert.equal(tick(),7);
  u.equipmentCombat.weaponSignature.kind='flat';
  u.comingBuffs=[{}];
  assert.equal(tick(),8);
  assert.equal(tick(),9);
});

test('row confirmation spreads warmups evenly while scoring exactly 10 and 30 seconds',()=>{
  const snapshot={world:{units:{a:{id:'a',position:0}}},stats:{},rows:[]};
  const noop=()=>{},starts=[];
  const engine={collectionBonuses:noop,achievementBonuses:noop,starStatMultiplier:noop,
    pinUnitBonuses:noop,satelliteDamageMultiplier:noop,getEquipmentModifiers:noop,
    resetEquipmentSpecials:u=>u,seededRandom:noop,nextAbilitySurgeAt:noop,comparisonDice:noop,
    simulateFrame(units,positions,update,random,clock,surge,dice,dealt) {
      if (clock===50) starts.push(null);
      if (dealt && starts.at(-1)===null) starts[starts.length-1]=clock-50;
      return 1;
    }};
  const params={seconds:30,samples:96,seedStart:300,hz:20,split:true,byUnit:true,carry:false,spreadWarmup:true};
  const r=projectCombat(engine,{snapshot},params);
  assert.equal(r.spreadWarmup,true);
  assert.deepEqual(r.firstTen,Array(96).fill(200));
  assert.deepEqual(r.results,Array(96).fill(600));
  assert.deepEqual(starts.slice(0,48),starts.slice(48));
  assert.deepEqual(starts.slice(0,48).sort((a,b)=>a-b),Array.from({length:48},(_,i)=>15000+750*i));
  projectCombat(engine,{snapshot},{...params,samples:4});
  assert.deepEqual(starts.slice(-4),starts.slice(0,4));
  projectCombat(engine,{snapshot},{...params,spreadWarmup:false,samples:4});
  assert.deepEqual(starts.slice(-4),[15000,15000,15000,15000]);
  for (const patch of [{carry:true},{hz:1},{samples:48},{split:false}])
    assert.throws(()=>projectCombat(engine,{snapshot},{...params,...patch}),/warmup/);
});
