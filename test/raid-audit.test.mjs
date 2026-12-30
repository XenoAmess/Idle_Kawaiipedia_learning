import test from 'node:test';
import {EventEmitter} from 'node:events';
import {TenScout,tenTargets,remainingTen,repriceTen,trimTen} from '../raid-scout.mjs';
import {permanentStats} from '../growth.mjs';
import {tenTrainingPlan,tenTrainingDose} from '../ten-dose.mjs';
import {Dosing} from '../dosing.mjs';
import {trainingPlan,noteTraining} from '../training-dose.mjs';
import {reviewSolo,missedTraining,rateContender,soloReviewBudget} from '../solo-chance.mjs';
import assert from 'node:assert/strict';
import {auditTen,shortlistAuditor,tenControl,tenPreparation,trimWellPair} from '../raid-audit.mjs';
import {weaponRows,searchWeapons,weaponRoute,reviewWeapons,scoutRematch} from '../raid-weapons.mjs';
import {freeAdmissionReady,trainingReady} from '../raid-plan.mjs';
import {trainingBattle,qualificationScores} from '../raid-training.mjs';
import {rankTen,screenAlly,searchTen,auditShortlist,tenTiming,twentyExchange,repairWellPair} from '../raid-search.mjs';

function fixture() {
  const ids=[...'abcdefghij'];
  const units=Object.fromEntries(ids.map((id,position)=>[id,{id,name:id,position,
    constellation:1,favoriteSeconds:0,baseAttack:100,baseCritMult:3,baseCritRate:20,baseSpeed:50,
    permanentItemUses:{attack_up:0,speed_up:0,crit_rate_up:0,crit_mult_up:0}}]));
  const byUnit=Object.fromEntries(ids.slice(0,7).map(id=>[id,{best:10,equipped:14}]));
  const stats=Object.fromEntries(ids.map(id=>[id,{attack:100,speed:50,critRate:20,critMult:3}]));
  const world={units,satellite:{raid:{best:4},byUnit}};
  const snapshot={world,stats,rows:[],rateCapped:'a',reference:{damage:300000,dps:{a:10000}}};
  const angels=Array.from({length:15},(_,i)=>({order:i+1,total:(i+1)*10,members:10,damage:(i+1)/20,rematch:i>=10}));
  const hit=(w,u)=>u.id==='a'?5000:u.id==='j'?120:w.satellite.byUnit[u.id]?.best===9?110:95;
  const engine={
    satelliteDefinition:()=>({angels,base:10,duration:20}),
    raidMemberIds:s=>Object.keys(s.byUnit).filter(k=>s.byUnit[k].best===10),
    isAngelUnit:()=>false,raidStageLimit:()=>5,seededRandom:x=>x,soloReach:hit,
    soloFight:(w,u,s,seed,opt)=>opt.step===.05?hit(w,u):0,
    commitSatelliteResult(w,id,damage) {
      const best=damage>=100?10:9;
      return w.satellite.byUnit[id]={best,equipped:best===10?14:9,qualified:best===10};
    },
    commitRaidResult(w) {
      w.satellite.byUnit.a.equipped=15;
      return w.satellite.raid={best:5};
    },
    estimateDpsByUnit:(w,h,opts,{getBaseStats})=>{
      const s=getBaseStats(w.units.a);
      return new Map([['a',10000+(w.satellite.raid.best-4)*300+(s.speed-50)+50*(s.critMult-3)+(s.attack-100)/100]]);
    }
  };
  const offers=[{name:'h',rate:200},{name:'i',mult:50},{name:'j',speed:13}];
  return {engine,snapshot,offers};
}

test('reject impossible qualification blocks early and finish every passing half',()=>{
  const {engine,snapshot}=fixture();
  const fights=({misses,floor})=>{
    let calls=0;
    engine.soloFight=()=>misses.includes(calls++)?0:100;
    const scores=qualificationScores(engine,snapshot.world,snapshot.world.units.j,snapshot.stats.j,
      100,20000,64,floor);
    return [scores?.hits,calls];
  };
  assert.deepEqual(fights({misses:[0,1,2],floor:30}),[undefined,3]);
  assert.deepEqual(fights({misses:[0,31,32,34,50],floor:30}),[undefined,51]);
  assert.deepEqual(fights({misses:[0,31,32,63],floor:30}),[[30,30],64]);
  assert.deepEqual(fights({misses:[0,1,2]}),[[29,32],64]);
  assert.deepEqual(fights({misses:[32],floor:32}),[undefined,33]);
  for (const floor of [33,-1,1.5,NaN]) assert.throws(()=>fights({misses:[],floor}),/floor/);
});

test('a failed final qualification skips its preparation, a passing one still proves both',()=>{
  const {engine,snapshot}=fixture(),original=structuredClone(snapshot);
  const u=snapshot.world.units.h,offers=()=>screenAlly(engine,{snapshot},u);
  let stages=[];
  engine.soloFight=(w,u,s,seed,{goal})=>{stages.push(goal);return goal===100?0:goal};
  assert.deepEqual(offers(),[]);
  assert.ok(stages.length>0 && stages.every(x=>x===100));
  stages=[];
  engine.soloFight=(w,u,s,seed,{goal})=>{stages.push(goal);return goal===90?0:goal};
  assert.deepEqual(offers(),[]);
  assert.deepEqual(stages.slice(0,67),[...Array(64).fill(100),90,90,90]);
  stages=[];
  engine.soloFight=(w,u,s,seed,{goal})=>{stages.push(goal);return goal};
  assert.ok(offers().length>0);
  assert.deepEqual(stages.slice(0,128),[...Array(64).fill(100),...Array(64).fill(90)]);
  assert.deepEqual(snapshot,original);
});

test('price the extra three only, with native direct vs prerequisite paths and untouched controls',async()=>{
  const {engine,snapshot,offers}=fixture(),original=structuredClone(snapshot);
  const control=await tenControl(engine,snapshot);
  const result=await auditTen(engine,control,offers);
  assert.equal(result.projectedSeven,false);
  assert.equal(result.passes,true);
  assert.deepEqual(result.allies.map(a=>a.steps.map(t=>t.tier)),[[9,10],[9,10],[10]]);
  assert.deepEqual(result.allies[0].steps[0].hits,[1024,1024,1024,1024]);
  assert.equal(result.alternative,301140);
  assert.equal(result.upgraded,309000);
  assert.equal(result.packs,4);
  assert.deepEqual(control.snapshot,original);
  assert.deepEqual(snapshot,original);
});

test('a single weak held-out block or an expensive alternative prevents approval',async()=>{
  const {engine,snapshot,offers}=fixture(),control=await tenControl(engine,snapshot);
  const original=engine.soloFight;
  engine.soloFight=(w,u,s,seed,opt)=>u.id==='j' && /^preparation:58/.test(seed)?0:original(w,u,s,seed,opt);
  const weak=await auditTen(engine,control,offers);
  assert.equal(weak.passes,false);
  assert.deepEqual(weak.allies[2].steps[0].hits,[1024,1024,24,1024]);
  engine.soloFight=original;
  offers[1].mult=600;
  const expensive=await auditTen(engine,control,offers);
  assert.equal(expensive.passes,false);
  assert.ok(expensive.expected<0);
  engine.soloReach=()=>80;
  assert.equal((await auditTen(engine,control,offers)).reason,'prerequisite unavailable');
});

test('reject impossible budgets, duplicate or existing members, stale controls and unknown caps',async()=>{
  const {engine,snapshot,offers}=fixture(),control=await tenControl(engine,snapshot);
  for(const invalid of [{name:'h'},{name:'a'},{name:'j',rate:4001},{name:'j',mult:-1},{name:'j',speed:.1}])
    await assert.rejects(auditTen(engine,control,[...offers.slice(0,2),invalid]));
  await assert.rejects(auditTen(engine,control,offers.slice(1)));
  await assert.rejects(tenControl(engine,{...snapshot,rateCapped:null}));
  await assert.rejects(tenControl(engine,{...snapshot,rateCapped:'c'}));
  snapshot.reference.dps.a--;
  await assert.rejects(tenControl(engine,snapshot));
});

test('price level-scaled attack for both sides and reject stale base values',async()=>{
  const {engine,snapshot,offers}=fixture();
  snapshot.world.units.h.constellation=500;
  snapshot.stats.h.attack=5100;
  const original=engine.soloReach;
  engine.soloReach=(w,u,s)=>u.id==='h' && s.attack>=5100*252 ? 120 : original(w,u,s);
  engine.soloFight=(w,u,s)=>engine.soloReach(w,u,s);
  const control=await tenControl(engine,snapshot);
  offers[0].attack=251;
  const projected=await auditTen(engine,control,offers);
  assert.equal(projected.cost.attack,251);
  assert.equal(projected.packs,6);
  assert.equal(projected.alternative,301140+251*30);
  assert.equal(projected.passes,false);
  assert.deepEqual(projected.allies[0].steps.map(t=>t.tier),[10]);
  assert.equal(control.snapshot.stats.h.attack,5100);
  offers[0].attack=-1;
  await assert.rejects(auditTen(engine,control,offers),/Invalid training/);
  offers[0].attack=1;
  control.snapshot.stats.h.attack++;
  await assert.rejects(auditTen(engine,control,offers),/Unmatched permanent stat attack/);
});

test('evaluate only missing members as real qualifications arrive, stop at ten',async()=>{
  const {engine,snapshot}=fixture();
  for (let n=3;n>=1;n--) {
    const control=await tenControl(engine,snapshot);
    assert.equal(control.missing,n);
    const result=await searchTen(engine,control);
    assert.equal(result.candidates,n);
    assert.equal(result.passed,1);
    assert.equal(result.best.packs,0);
    assert.equal(result.best.offers.length,n);
    assert.deepEqual(result.best.allies.at(-1).steps.map(t=>t.tier),[10]);
    assert.ok(result.best.offers.every(o=>!snapshot.world.satellite.byUnit[o.name]));
    engine.commitSatelliteResult(snapshot.world,result.best.offers[0].name,120);
  }
  await assert.rejects(tenControl(engine,snapshot),/seven to nine/);
});

test('fully committed slots skip unrelated trials without changing the final audits',async()=>{
  const {engine,snapshot}=fixture(),w=snapshot.world;
  w.units.k={...structuredClone(w.units.h),id:'k',name:'k'};
  snapshot.stats.k={...snapshot.stats.h};
  const spent={crit_rate_up:{h:10,i:30,j:20},crit_mult_up:{h:5}};
  for (const [key,ledger] of Object.entries(spent)) {
    for (const [id,n] of Object.entries(ledger)) {
      w.units[id].permanentItemUses[key]=n;
      Object.assign(snapshot.stats[id],permanentStats(w.units[id]));
    }
  }
  const control=await tenControl(engine,snapshot);
  const all=Object.values(w.units).map(u=>screenAlly(engine,control,u)).filter(g=>g.length);
  const ranked=rankTen(control,all,.03,6,spent);
  const checked=new Set(),hit=engine.soloReach;
  engine.soloReach=(w,u,s)=>{checked.add(u.id);return hit(w,u,s)};
  const search=()=>searchTen(engine,control,{spent});
  const full=await search();
  assert.equal(full.passed,1);
  assert.deepEqual(full.results.map(r=>r.offers),ranked);
  assert.equal(checked.has('k'),false);
  assert.equal(full.best.allies[0].steps[0].hits.length,4);
  delete spent.crit_rate_up.j;
  assert.equal((await search()).candidates,4);
  assert.ok(checked.has('k'));
  spent.crit_rate_up.j=20;
  engine.commitSatelliteResult(snapshot.world,'j',120);
  Object.assign(control,await tenControl(engine,snapshot));
  checked.clear();
  assert.equal((await search()).candidates,2);
  assert.equal(checked.has('k'),false);
  control.snapshot.world.units.k.name='h';
  checked.clear();
  assert.equal((await search()).tested,0);
  assert.equal(checked.size,0);
  control.snapshot.world.units.k.name='k';
  spent.crit_rate_up.h=11;
  assert.equal((await search()).tested,0);
  assert.equal(checked.size,0);
});

test('a quick frame pass cannot nominate a route rejected by the separate final blocks',async()=>{
  const {engine,snapshot}=fixture();
  const original=engine.soloFight;
  engine.soloFight=(w,u,s,seed,opt)=>u.id==='i' && seed.startsWith('preparation:58')?0:original(w,u,s,seed,opt);
  const result=await searchTen(engine,await tenControl(engine,snapshot));
  assert.equal(result.tested,1);
  assert.equal(result.passed,0);
  assert.equal(result.best,undefined);
});

test('search tests the direct path, rejects manual equipment changes and never counts one owner twice',async()=>{
  const {engine,snapshot}=fixture(),control=await tenControl(engine,snapshot);
  const w=control.snapshot.world,h=w.units.h;
  engine.soloReach=engine.soloFight=(world,u,s)=>u.id==='h' && s.attack>=5100?120:5;
  const options=screenAlly(engine,control,h);
  assert.deepEqual(options,[{name:'h',attack:50,rate:0,mult:0,loss:0}]);
  assert.deepEqual(rankTen(control,[options,options,options],.03),[]);
  w.satellite.byUnit.h={best:8,equipped:7};
  assert.deepEqual(screenAlly(engine,control,h),[]);
});

test('scouting totals shrink with doses and real members, then require a fresh forecast',async()=>{
  const {engine,snapshot,offers}=fixture();
  const control=await tenControl(engine,snapshot);
  const result={...await auditTen(engine,control,offers),offers};
  const targets=tenTargets(control,result);
  assert.ok(targets);
  assert.equal(tenTargets({...control,projectedSeven:true},result),undefined);
  assert.equal(tenTargets(control,{...result,passes:false}),undefined);
  assert.equal(remainingTen({...snapshot,rateCapped:'q'},targets),undefined);
  const w=snapshot.world;
  w.units.h.permanentItemUses.crit_rate_up=70;
  snapshot.stats.h.critRate+=70/50;
  w.units.i.permanentItemUses.crit_mult_up=65;
  snapshot.stats.i.critMult=3.65;
  engine.commitSatelliteResult(w,'j',120);
  const left=remainingTen(snapshot,targets);
  assert.equal(left.length,2);
  assert.equal(left[0].rate,130);
  assert.equal(left[1].mult,0);
  const report=await reviewSolo(engine,{snapshot,watch:[],samples:40,training:true,targets});
  assert.equal(report.tenQuote.passes,true);
  assert.equal(report.tenQuote.packs,3);
  assert.equal(report.training.need,10);
  assert.equal(report.training.cost.rate,130);
  snapshot.reference.damage++;
  await assert.rejects(repriceTen(engine,snapshot,40,targets),/matched/);
  w.satellite.byUnit.i={best:4,equipped:3};
  assert.equal(remainingTen(snapshot,targets),undefined);
});

test('one detached search per control period, cancel stale results and bound failures',t=>{
  let now=1000;
  t.mock.method(Date,'now',()=>now);
  const children=[],events=[];
  const scout=new TenScout(()=>{
    const child=new EventEmitter();
    child.send=input=>child.input=input;
    child.kill=()=>child.killed=true;
    children.push(child);
    return child;
  });
  const s={epoch:3,view:'home',mode:'normal'};
  const {snapshot}=fixture(),request=()=>scout.request(snapshot,40,s,now,e=>events.push(e));
  scout.observe(s,now);
  request();
  request();
  assert.equal(children.length,1);
  scout.observe({...s,focused:true},now);
  assert.ok(children[0].killed);
  children[0].emit('message',{targets:{old:true}});
  assert.equal(request(),undefined);
  const targets={owners:[]};
  children[1].emit('message',{targets});
  children[1].emit('exit',0);
  assert.equal(request(),targets);
  assert.equal(children.length,2);
  scout.observe({...s,epoch:4},now);
  assert.equal(request(),undefined);
  assert.equal(scout.targets,undefined);
  scout.observe(s,now);
  request();
  now+=180000;
  scout.observe(s,now);
  assert.ok(children.at(-1).killed);
  assert.equal(events.at(-1).reason,'timeout');
  request();
  assert.equal(children.length,3);
  now+=60000;
  request();
  children.at(-1).emit('error',Error('broken'));
  assert.equal(children.length,4);
  assert.equal(events.at(-1).event,'raid-search-error');
  scout.close();
});

test('only a capped carry with a four-block, repriced route can allocate surplus rate',async()=>{
  const {engine,snapshot}=fixture(),state=snapshot.world;
  const control=await tenControl(engine,snapshot);
  const offers=[{name:'h',attack:0,rate:150,mult:0,speed:0},
    {name:'i',attack:0,rate:40,mult:25,speed:0},{name:'j',attack:0,rate:0,mult:0,speed:0}];
  const result=await auditTen(engine,control,offers);
  const quote={...result,offers,hp:150,members:engine.raidMemberIds(state.satellite)};
  const plan=tenTrainingPlan(snapshot,quote);
  const common={epoch:4,formation:'x',progress:'p',equipped:'e'};
  const s={...common,view:'home',mode:'normal',phase:'result',resultLeft:7,fever:{charge:100},
    collection:{revision:1,starRevision:2},rateCapped:'a',items:{crit_rate_up:98},
    ranks:Object.fromEntries(Object.keys(state.units).map(id=>[id,1]))};
  const proof={...common,at:5000,revision:1,star:2,plan};
  const live={state,stats:permanentStats,price:engine.soloReach,
    angel:n=>({...engine.satelliteDefinition().angels[n-1],unitId:'angel'+n})};
  const request=(patch={},p=proof,spent={},at=5100)=>tenTrainingDose(p,{...s,...patch},'crit_rate_up',at,spent,{},live);
  const approved=request();
  assert.equal(approved.id,'h');
  assert.equal(approved.amount,96);
  assert.equal(approved.party,10);
  assert.deepEqual(trainingPlan(proof,s,'crit_rate_up',5100),approved);
  // An ally's independent price can drift while the intended recipient
  // and every rank are unchanged. Never promote the older route.
  const advanced={...s,favoriteTimes:{i:60}};
  assert.equal(trainingPlan(proof,advanced,'crit_rate_up',5100),undefined);
  assert.equal(request(advanced),undefined);
  assert.deepEqual(request({favoriteTimes:{unrelated:60}}),approved);
  const rechecked=structuredClone(snapshot);
  rechecked.world.units.i.favoriteSeconds=60;
  const freshPlan=tenTrainingPlan(rechecked,quote);
  assert.equal(freshPlan.picks.find(q=>q.id==='i').favoriteSeconds,60);
  assert.equal(request({}, {...proof,plan:freshPlan}),undefined);
  // A new training proof can use an idle result while the ordinary
  // fallback is still held. Its ticket still uses the original receipt.
  const rate={...s,invites:[],endTick:100,items:{...s.items,attack_up:0,crit_mult_up:0,speed_up:0}};
  const held=new Dosing();
  held.secondary={at:4900,until:184900,epoch:4,carry:'a'};
  held.hold.crit_rate_up=184900;
  held.rounds=[{},{},{}];
  assert.equal(held.pick(rate,5100),undefined);
  assert.deepEqual(held.secondaryTraining(rate,5100,proof),approved);
  for(const patch of [{focused:true},{phase:'battle'},{paused:true},{resultLeft:5.9},{epoch:5},
      {rateCapped:'b'},{progress:'new'},{fever:{charge:1650}},{waiting:[['soon',32]]}])
    assert.equal(held.secondaryTraining({...rate,...patch},5100,proof),undefined);
  assert.equal(held.secondaryTraining(rate,5100,{...proof,at:4900}),undefined);
  assert.equal(held.secondaryTraining(rate,5100),undefined);
  for(const alter of [d=>d.saved.pending={},d=>d.saved.study={},d=>d.hold.crit_rate_up++,
    d=>d.saved.last=5099,d=>d.rounds.pop(),d=>d.rateWaitUntil=8000,d=>d.next=5200]){
    const copy=new Dosing();
    Object.assign(copy,structuredClone({secondary:held.secondary,hold:held.hold,rounds:held.rounds}));
    alter(copy);
    assert.equal(copy.secondaryTraining(rate,5100,proof),undefined);
  }
  let count=0;
  const trained=await held.attempt({canDose:true,simulate:assert.fail,dose:async ticket=>{
    count++;
    assert.equal(ticket.proof,proof);
    assert.equal(held.saved.pending.party,10);
    assert.deepEqual(tenTrainingDose(proof,s,ticket.item,5100,ticket.tenSpent,null,live),approved);
    return {verified:true,field:'critRate',before:{used:0,stock:98,stat:20},after:{used:96,stock:2,stat:21.92}};
  }},rate,5100,()=>false,[],proof);
  assert.equal(trained.secondaryHoldRemaining,179800);
  assert.equal(count,1);
  assert.equal(held.hold.crit_rate_up,undefined);
  assert.equal(held.saved.raidSpend.ten.crit_rate_up.h,96);
  assert.equal(request({items:{crit_rate_up:7}}).amount,7);
  for(const key of ['attack_up','speed_up','crit_mult_up']) assert.equal(trainingPlan(proof,s,key,5100),undefined);
  for(const patch of [{rateCapped:'b'},{epoch:5},{paused:true},{focused:true},{progress:'new'},
    {resultLeft:3},{fever:{charge:1650}},{ranks:{...s.ranks,h:2}}])
    assert.equal(request(patch),undefined);
  for(const change of [p=>p.expected+=.005,p=>p.picks[0].steps[0].hits[2]=962,
    p=>p.picks[0].steps[1].hits.pop(),p=>p.picks[0].steps[0].native++,
    p=>p.picks[0].used.attack_up++,p=>p.members[0]='j',p=>p.hp++]) {
    const copy=structuredClone(proof);
    change(copy.plan);
    assert.equal(request({},copy),undefined);
  }
  const saved={};
  noteTraining(saved,approved);
  assert.deepEqual(saved.raidSpend,{ten:{crit_rate_up:{h:96}}});
  assert.equal(trainingPlan(proof,s,'crit_rate_up',5100,saved.raidSpend),undefined);
  assert.equal(request({},proof,{crit_rate_up:{a:3811}}),undefined);
  assert.equal(request({},proof,{},125000),undefined);
  const d=new Dosing();
  d.rounds=[{},{},{}];
  d.pick=()=> 'crit_rate_up';
  let savedState,receipt;
  d.persist=v=>savedState=structuredClone(v);
  await assert.rejects(d.attempt({canDose:true,dose:async ticket=>{
    assert.equal(savedState.pending.party,10);
    assert.equal(ticket.proof,proof);
    assert.deepEqual(tenTrainingDose(proof,s,ticket.item,5100,ticket.tenSpent,null,live),approved);
    receipt={...savedState.pending,result:{verified:true,field:'critRate',
      before:{used:0,stock:98,stat:20},after:{used:96,stock:2,stat:21.92}}};
    throw Error('lost reply');
  }},s,5100,()=>false,[],proof),/lost reply/);
  const resumed=new Dosing(savedState),api={doseReceipt:async()=>receipt};
  assert.equal((await resumed.reconcile(api,s,6000)).verified,true);
  assert.equal(await resumed.reconcile(api,s,25000),undefined);
  assert.deepEqual(savedState.raidSpend,saved.raidSpend);
});

test('a search protects only capped surplus and wakes exactly one safe forecast before review',t=>{
  let now=1000;
  t.mock.method(Date,'now',()=>now);
  const child=Object.assign(new EventEmitter(),{send(){},kill(){}});
  const scout=new TenScout(()=>child),{snapshot}=fixture();
  const s={epoch:7,view:'home',mode:'normal',phase:'result',resultLeft:8,rateCapped:'a',
    items:{crit_rate_up:48},fever:{charge:250},invites:[]};
  const request=()=>scout.request(snapshot,40,s,now,()=>{});
  const d=new Dosing();
  d.rounds=[{},{},{}];
  const pick=(state=s)=>{
    d.rateWaitUntil=scout.rateWait(state,now);
    return d.pick(state,now);
  };
  scout.observe(s,now);
  assert.equal(pick(),'crit_rate_up');
  request();
  now+=39000;
  assert.equal(pick(),undefined);
  for (const item of ['attack_up','speed_up','crit_mult_up'])
    assert.equal(pick({...s,items:{...s.items,[item]:50}}),item);
  assert.equal(pick({...s,rateCapped:'b'}),'crit_rate_up');
  assert.equal(scout.rateWait({...s,paused:true},now),0);
  assert.equal(scout.rateWait({...s,epoch:8},now),0);
  assert.equal(scout.rateWait(s,999),0);
  assert.equal(scout.rateWait(s,91000),0);
  now+=9000;
  const targets={lead:'a',owners:[{id:'h'}]};
  child.emit('message',{targets});
  assert.equal(scout.observe({...s,mode:'challenge'},now),undefined);
  assert.equal(scout.observe({...s,fever:{running:true}},now),undefined);
  assert.equal(scout.observe(s,now),true);
  assert.equal(scout.observe(s,now),undefined);
  assert.equal(request(),targets);
  scout.reviewed({...targets});
  assert.equal(pick(),undefined);
  now+=6600;
  scout.reviewed(targets);
  assert.equal(pick(),'crit_rate_up');
  assert.equal(request(),targets);
  assert.equal(pick(),undefined);
  now+=15000;
  assert.equal(pick(),'crit_rate_up');
  scout.close();
  request();
  child.emit('message',{});
  assert.equal(pick(),'crit_rate_up');
  assert.equal(scout.observe(s,now),undefined);
});

test('a partial receipt keeps cumulative probes and a free qualification remains free',async()=>{
  const {engine,snapshot}=fixture(),control=await tenControl(engine,snapshot);
  const h=control.snapshot.world.units.h;
  engine.soloReach=engine.soloFight=(world,u)=>u.permanentItemUses.crit_rate_up>=2100?120:0;
  for (const paid of [0,73,123,2000,2027,2100,2110]) {
    h.permanentItemUses.crit_rate_up=paid;
    control.snapshot.stats.h.critRate=20+paid/50;
    assert.deepEqual(screenAlly(engine,control,h),
      [{name:'h',attack:0,mult:0,rate:Math.max(0,2100-paid),loss:0}]);
  }
  h.permanentItemUses.crit_rate_up=-1;
  assert.deepEqual(screenAlly(engine,control,h),[]);
});

test('ten-member pricing counts stock, shared refills and separate per-ally dose limits',async()=>{
  const {engine,snapshot}=fixture(),control=await tenControl(engine,snapshot);
  control.snapshot.world.itemInventory={attack_up:6,crit_mult_up:0,crit_rate_up:388};
  const normal=[{name:'h',attack:100},{name:'i',mult:25}];
  const mixed=[{name:'h',attack:56,rate:388},{name:'i',mult:25}];
  assert.deepEqual(tenTiming(control,normal),{packs:2,refills:2,doses:3,windows:7});
  assert.deepEqual(tenTiming(control,mixed),{packs:8,refills:1,doses:8,windows:8});
  assert.equal(tenTiming({...control,projectedSeven:true},mixed).refills,8);
  assert.equal(tenTiming(control,[{rate:48},{rate:48}]).doses,2);
  assert.equal(tenTiming(control,[{rate:96}]).doses,1);
  assert.equal(tenTiming(control,[{attack:6},{mult:50},{rate:438}]).refills,1);
  assert.equal(tenTiming(control,[{attack:6},{mult:51},{rate:438}]).refills,2);
  assert.equal(tenTiming(control,[{attack:0}]).windows,1);
});

test('a ready chance stack can beat a smaller deficit without crowding out faster dosing',async()=>{
  const {engine,snapshot}=fixture(),control=await tenControl(engine,snapshot);
  const options=[{name:'h',rate:150,attack:0,mult:0,loss:0},
    {name:'h',rate:0,attack:0,mult:0,loss:.06}];
  const free=name=>[{name,rate:0,attack:0,mult:0,loss:0}];
  control.snapshot.world.itemInventory={crit_rate_up:200};
  const ranked=()=>rankTen(control,[options,free('i'),free('j')],.03)[0][0];
  // Both fit now. A small risk improvement cannot justify a second dose.
  assert.equal(ranked().rate,0);
  options[0].rate=96;
  assert.equal(ranked().rate,96);
  control.snapshot.world.itemInventory.crit_rate_up=95;
  assert.equal(ranked().rate,0);
  control.snapshot.world.itemInventory.crit_rate_up=96;
  control.projectedSeven=true;
  assert.equal(ranked().rate,0);
});

test('spent owners and remaining total constrain the shortlist before the full audit',async()=>{
  const {engine,snapshot}=fixture(),control=await tenControl(engine,snapshot);
  const groups=['h','i','j','k'].map((name,i)=>[{name,rate:i===0?1977:800,attack:0,mult:0,loss:0}]);
  const ranked=spent=>rankTen(control,groups,.03,1,{crit_rate_up:spent});
  assert.deepEqual(ranked({})[0].map(p=>p.name),['i','j','k']);
  assert.deepEqual(ranked({h:123}),[]);
  control.snapshot.world.units.h.permanentItemUses.crit_rate_up=123;
  assert.deepEqual(ranked({h:123})[0].map(p=>p.name),['h','i','j']);
  assert.equal(ranked({h:123,a:300}).length,1);
  assert.deepEqual(ranked({h:123,a:301}),[]);
  for (const spent of [{h:0},{h:124},{h:-1},{a:4001},{unknown:1}])
    assert.deepEqual(ranked(spent),[]);
});

test('a real ninth-tier attempt must pass on current stats independently of projected training',async()=>{
  const {engine,snapshot}=fixture(),state=snapshot.world;
  const {angels}=engine.satelliteDefinition(),angel=i=>angels[i-1];
  for (const a of angels) a.unitId='angel'+a.order;
  const price=id=>engine.soloReach(state,state.units[id],snapshot.stats[id]);
  const offers=['h','i','j'].map(name=>({name,rate:name==='h'?200:0,mult:0,attack:0,speed:0}));
  const control=await tenControl(engine,snapshot);
  const targets=tenTargets(control,{...await auditTen(engine,control,offers),offers});
  const {training}=await reviewSolo(engine,{snapshot,watch:[],samples:40,training:true,targets});
  const battle=trainingBattle(training,56,1000);
  assert.equal(training.cost.rate,200);
  assert.equal(battle.id,'h');
  assert.equal(battle.predicted,95);
  assert.equal(battle.prep.n,4096);
  assert.equal(trainingReady(battle,state,angel,price),true);
  for (const change of [p=>p.rank++,p=>p.prep.hits[2]--,p=>p.prep.hits.pop(),p=>p.prep.n=2048,
    p=>p.route.members.pop(),p=>p.route.expected=.009,p=>p.route.hp++,p=>p.route.need=7]) {
    const copy=structuredClone(battle);
    change(copy);
    assert.equal(trainingReady(copy,state,angel,price),false);
  }
  assert.equal(trainingReady(battle,state,angel,id=>id==='h'?96:price(id)),false);
  const only={...training,picks:training.picks.filter(p=>p.id==='h')};
  const old=engine.soloFight;
  engine.soloFight=(w,u,s,seed,opt)=>seed==='preparation:58002'?0:old(w,u,s,seed,opt);
  assert.equal(await tenPreparation(engine,snapshot,only),undefined);
  engine.soloFight=old;
  const reach=engine.soloReach;
  engine.soloReach=(w,u,s)=>u.id==='h' && !u.permanentItemUses.crit_rate_up?80:reach(w,u,s);
  assert.equal(await tenPreparation(engine,snapshot,only),undefined);
  engine.soloReach=reach;
  state.satellite.byUnit.h={best:9,equipped:9};
  assert.equal(trainingReady(battle,state,angel,price),false);
  assert.equal(await tenPreparation(engine,snapshot,only),undefined);
  state.units.h.permanentItemUses.crit_rate_up=200;
  snapshot.stats.h.critRate+=4;
  const after=await reviewSolo(engine,{snapshot,watch:[],samples:40,training:true,targets});
  assert.equal(after.training.cost.rate,0);
  assert.equal(trainingBattle(after.training,56,9000).id,'i');
});

test('a natural rank change protects surplus through one fresh review without approving old stats',t=>{
  const now=90000;
  t.mock.method(Date,'now',()=>now);
  const child=Object.assign(new EventEmitter(),{send(){},kill(){}});
  const scout=new TenScout(()=>child),{snapshot}=fixture();
  const common={epoch:56,formation:'f',equipped:'e',progress:'p'};
  const s={...common,view:'home',mode:'normal',phase:'result',resultLeft:9,
    rateCapped:'a',items:{crit_rate_up:54},ranks:{a:881,h:82},fever:{charge:1436},invites:[]};
  const plan={won:4,need:10,lead:'a',rank:880,cost:{rate:3423},picks:[{id:'h',rank:82}]};
  const proof={...common,at:now-44000,plan};
  scout.observe(s,0);
  scout.request(snapshot,40,s,1000,()=>{});
  const targets={lead:'a',owners:[{id:'h'}]};
  child.emit('message',{targets});
  scout.reviewed(targets);
  for(const diff of [{items:{crit_rate_up:0}},{focused:true},{paused:true},{epoch:57},{rateCapped:'b'},
    {mode:'solo'},{view:'gear'},{equipped:'old'},{invites:[1]},{fever:{running:true}},
    {ranks:{a:880,h:82}},{ranks:{a:879}},{ranks:{}}])
    assert.equal(scout.refreshTraining({...s,...diff},now,proof),undefined);
  assert.equal(scout.refreshTraining(s,proof.at+120000,proof),undefined);
  assert.equal(scout.rateWait(s,now),0);
  assert.deepEqual(scout.refreshTraining(s,now,proof),[{id:'a',from:880,to:881}]);
  assert.equal(scout.refreshTraining(s,now+5000,proof),undefined);
  const d=new Dosing();
  d.rounds=[{},{},{}];
  d.rateWaitUntil=scout.rateWait(s,now);
  assert.equal(d.pick(s,now),undefined);
  assert.equal(d.pick({...s,items:{...s.items,attack_up:52}},now),'attack_up');
  assert.equal(d.pick(s,now+30000),'crit_rate_up');
  scout.reviewed(targets);
  assert.equal(scout.rateWait(s,now+7500),0);
  assert.deepEqual(scout.refreshTraining({...s,ranks:{a:880,h:83}},now+8000,{...proof,at:now}),
    [{id:'h',from:82,to:83}]);
  scout.observe({...s,focused:true},now+8100);
  assert.equal(scout.rateWait(s,now+8200),0);
});

test('pay for attack and multiplier only when withholding the stack costs a refill',async()=>{
  const {engine,snapshot}=fixture(),state=snapshot.world;
  const common={epoch:4,formation:'x',progress:'p',equipped:'e'};
  const s={...common,view:'home',mode:'normal',phase:'result',resultLeft:7,fever:{charge:100},
    collection:{revision:1,starRevision:2},rateCapped:'a',items:{attack_up:54,crit_mult_up:50,crit_rate_up:25},
    ranks:Object.fromEntries(Object.keys(state.units).map(id=>[id,1]))};
  const live={state,stats:permanentStats,price:engine.soloReach,
    angel:n=>({...engine.satelliteDefinition().angels[n-1],unitId:'angel'+n})};
  const control=await tenControl(engine,snapshot);
  const offers=['h','i','j'].map(name=>({name,rate:name==='h'?125:0,
    attack:name==='i'?125:0,mult:name==='j'?25:0,speed:0}));
  const quote={...await auditTen(engine,control,offers),offers,hp:150,members:engine.raidMemberIds(state.satellite)};
  const plan=tenTrainingPlan(snapshot,quote);
  const proof={...common,at:5000,revision:1,star:2,plan};
  const ask=(items={},item='attack_up',spent={},check=live)=>tenTrainingDose(proof,
    {...s,items:{...s.items,...items}},item,5100,spent,{},check);
  const approved=ask();
  assert.equal(approved.id,'i');
  assert.equal(approved.amount,50);
  assert.equal(approved.used,0);
  assert.deepEqual(trainingPlan(proof,s,'attack_up',5100),approved);
  for(const crit_rate_up of [0,24,undefined,NaN,-1])
    assert.equal(ask({crit_rate_up}),undefined);
  assert.equal(ask({attack_up:3}),undefined);
  assert.equal(ask({attack_up:24}),undefined);
  assert.equal(ask({attack_up:25}).amount,25);
  assert.equal(ask({},'crit_mult_up'),undefined);
  assert.equal(ask({crit_rate_up:124},'crit_mult_up'),undefined);
  assert.equal(ask({crit_rate_up:125},'crit_mult_up').amount,25);
  assert.deepEqual(ask({},'attack_up',{attack_up:{a:175}}),approved);
  for (const spent of [{attack_up:{a:176}},{attack_up:{i:1}},{crit_mult_up:{a:126}},
    {crit_rate_up:{a:3876}},{attack_up:{other:1}}]) assert.equal(ask({},'attack_up',spent),undefined);
  assert.equal(ask({},'attack_up',{}, {...live,stats:u=>({...permanentStats(u),attack:100})}),undefined);
  const d=new Dosing();
  d.rounds=[{},{},{}];d.pick=()=> 'attack_up';
  let pending,receipt;
  d.persist=value=>{if(value.pending)pending=structuredClone(value)};
  await assert.rejects(d.attempt({canDose:true,dose:async ticket=>{
    assert.equal(ticket.party,10);
    assert.equal(ticket.id,'i');
    receipt={...pending.pending,result:{verified:true,field:'attack',
      before:{used:0,stock:54,stat:100},after:{used:50,stock:4,stat:5100}}};
    throw Error('lost reply');
  }},s,5100,()=>false,[],proof),/lost reply/);
  const restored=new Dosing(pending),api={doseReceipt:async()=>receipt};
  assert.equal((await restored.reconcile(api,s,6200)).verified,true);
  assert.equal(await restored.reconcile(api,s,25000),undefined);
  assert.deepEqual(pending.raidSpend.ten.attack_up,{i:50});
  assert.equal(trainingPlan(proof,s,'attack_up',6500,pending.raidSpend),undefined);
});

test('when one dose fails all finalists, re-rank the exact variants inside the original limit',async()=>{
  const choices=[[{name:'A',attack:150,rate:400},{name:'A',attack:100,rate:1100}],
    [{name:'B',rate:500},{name:'B',rate:600},{name:'B',rate:700}]];
  const rank=([a,b])=>b?a.flatMap(o=>b.map(q=>[o,q])).slice(0,3):[];
  const original=structuredClone(choices);
  const audit=async offers=>{
    const ok=offers[0].attack===100;
    return {passes:ok,allies:[{name:'B',steps:[{lower:1}]},
      {name:'A',steps:[{lower:1},{lower:(ok?963:936)/1024}]}]};
  };
  const tried=await auditShortlist(choices,rank,audit);
  assert.deepEqual(tried.map(r=>[r.offers[0].attack,r.offers[1].rate,r.passes]),
    [[150,500,false],[100,500,true],[100,600,true]]);
  assert.deepEqual(choices,original);
  const initial=rank(choices);
  for (const rejected of [{reason:'no route'},{allies:[{name:'A',steps:[{lower:963/1024}]}]},
      {allies:[{name:'B',steps:[{lower:0}]}]}]) {
    const results=await auditShortlist(choices,rank,async()=>({...rejected,passes:false}));
    assert.deepEqual(results.map(r=>r.offers),initial);
  }
  const only=[choices[0].slice(0,1),choices[1]];
  assert.deepEqual((await auditShortlist(only,rank,audit)).map(r=>r.offers),rank(only));
  assert.deepEqual(await auditShortlist([],rank,()=>assert.fail()),[]);
});

test('one stale favorite clock requests a full rerun without an open-ended rate hold',()=>{
  const scout=new TenScout();
  const s={epoch:56,formation:'f',progress:'p',equipped:'e',items:{crit_rate_up:59},
    view:'home',mode:'normal',rateCapped:'lead',ranks:{lead:900,p:85,j:299},
    favoriteTimes:{j:216300},fever:{charge:155},invites:[]};
  Object.assign(scout,{targets:{},lead:'lead',started:100,epoch:56});
  const proof={epoch:56,formation:'f',progress:'p',equipped:'e',at:1000,plan:{won:4,need:10,
    cost:{rate:300,attack:300},lead:'lead',rank:900,
    picks:[{id:'p',rank:85,favoriteSeconds:0},{id:'j',rank:299,favoriteSeconds:216180}]}};
  for(const patch of [{focused:true},{paused:true},{fever:{running:true}},{epoch:57},{items:{}},
      {equipped:'new'},{favoriteTimes:{j:216180}},{favoriteTimes:{j:216120}},{favoriteTimes:{other:60}}])
    assert.equal(scout.refreshTraining({...s,...patch},2000,proof),undefined);
  const expected=[{id:'j',field:'favoriteSeconds',from:216180,to:216300}];
  assert.deepEqual(scout.refreshTraining(s,2000,proof),expected);
  assert.equal(scout.refreshTraining(s,3000,proof),undefined);
  assert.equal(scout.rateWait(s,31000),32000);
  assert.equal(scout.rateWait(s,32000),0);
  assert.deepEqual(scout.refreshTraining({...s,items:{attack_up:50}},40000,{...proof,at:39000}),expected);
  assert.equal(scout.rateWait(s,41000),0);
});

test('a verified refill diverts surplus rotation only when the power dose saves a pack',async()=>{
  const {engine,snapshot}=fixture();
  const common={epoch:60,formation:'f',equipped:'e',progress:'p'};
  const s={...common,mode:'normal',view:'home',phase:'result',resultLeft:6.6,rateCapped:'a',
    fever:{charge:1401},invites:[],collection:{revision:1,starRevision:2},
    items:{attack_up:50,crit_rate_up:324,crit_mult_up:52,speed_up:0},
    ranks:Object.fromEntries(Object.keys(snapshot.world.units).map(id=>[id,1]))};
  // The fixture's unadjusted promotion barely misses the 1% cutoff
  // against 200 attack bottles. Price a qualifying 4% promotion.
  const estimate=engine.estimateDpsByUnit;
  engine.estimateDpsByUnit=(w,...args)=>{
    const values=estimate(w,...args);
    if (w.satellite.raid.best===5) values.set('a',values.get('a')+100);
    return values;
  };
  const offers=['h','i','j'].map((name,i)=>({name,attack:[50,150,0][i],rate:0,mult:0,speed:0}));
  const quote={...await auditTen(engine,await tenControl(engine,snapshot),offers),offers,
    hp:150,members:engine.raidMemberIds(snapshot.world.satellite)};
  const plan=tenTrainingPlan(snapshot,quote);
  assert.ok(plan);
  const proof={...common,at:10000,revision:1,star:2,plan};
  const testDose=async(edit=()=>{})=>{
    const d=new Dosing();
    d.rounds=[{},{},{}];
    d.commitDose=async(api,state,now,ticket,comparison,{training})=>{
      assert.equal(training,proof);
      assert.equal(comparison.stock,50);
      return ticket;
    };
    const state=structuredClone(s);
    edit(d,state);
    return d.attempt({canDose:true},state,23255,()=>false,[],proof);
  };
  const ticket=await testDose();
  assert.equal(ticket.item,'attack_up');
  assert.equal(ticket.amount,50);
  assert.equal(ticket.party,10);
  for(const edit of [(d,s)=>s.focused=true,(d,s)=>s.progress='changed',
    (d,s)=>s.items.attack_up=49,(d,s)=>s.ranks.i++,
    d=>d.hold.attack_up=30000,d=>d.powerWaitUntil={attack_up:30000},
    d=>d.saved.raidSpend={ten:{attack_up:{a:101}}}]) {
    const result=await testDose(edit);
    assert.equal(result?.party,undefined);
  }
});

test('a refill reaching a known route waits for the first full price before either power dose',()=>{
  const {snapshot}=fixture(),w=snapshot.world,scout=new TenScout(),events=[];
  const s={epoch:60,formation:'f',equipped:'e',progress:'p',mode:'normal',view:'home',
    phase:'result',resultLeft:10,rateCapped:'a',fever:{charge:1401},invites:[],
    items:{attack_up:50,crit_rate_up:324,crit_mult_up:52,speed_up:0}};
  const targets={lead:'a',owners:['h','i','j'].map((id,i)=>({id,name:id,
    goal:{attack:[50,150,0][i],rate:0,mult:0,speed:0}}))};
  Object.assign(scout,{targets,lead:'a',epoch:s.epoch,started:1,next:600000});
  const begin=(at,state=s)=>scout.request(snapshot,40,state,at,e=>events.push(e));
  assert.equal(begin(10000),targets);
  assert.deepEqual(events[0],{event:'raid-power-wait',cost:{rate:0,attack:200,mult:0},remaining:20000});
  const d=new Dosing();
  d.rounds=[{},{},{}];
  d.powerWaitUntil=scout.powerWait(s,20000);
  d.rateWaitUntil=scout.rateWait(s,20000);
  assert.equal(d.pick(s,20000),undefined);
  assert.deepEqual(d.powerWaitUntil,{attack_up:30000,crit_mult_up:30000});
  assert.equal(scout.powerWait(s,30000),undefined);
  assert.deepEqual(scout.powerWait({...s,items:{...s.items,attack_up:51}},20000),{});
  scout.reviewed(targets);
  assert.equal(scout.powerWait(s,23255),undefined);
  assert.equal(scout.rateWait(s,23255),0);
  d.powerWaitUntil=scout.powerWait(s,23255);
  d.rateWaitUntil=scout.rateWait(s,23255);
  assert.equal(d.pick(s,23255),'crit_rate_up');
  begin(32000);
  assert.equal(events.at(-1).remaining,8000);
  scout.reviewed(targets);
  begin(45000);
  assert.equal(scout.powerWait(s,45001),undefined);
  w.units.h.permanentItemUses.attack_up=50;
  w.satellite.byUnit.i={best:10,equipped:14};
  begin(74000);
  assert.equal(scout.powerWait(s,74001),undefined);
  delete w.satellite.byUnit.i;
  targets.owners[1].goal.rate=500;
  begin(76000);
  assert.equal(scout.powerWait(s,76001),undefined);
  targets.owners[1].goal.rate=0;
  begin(78000,{...s,waiting:[['x',30]]});
  begin(80000,{...s,fever:{charge:1700}});
  assert.equal(events.length,2);
  begin(82000);
  assert.equal(events.at(-1).cost.attack,150);
  assert.equal(scout.powerWait({...s,focused:true},82001),undefined);
  assert.equal(scout.powerWait({...s,progress:'new'},82001),undefined);
});

test('hold only pack-saving power for a stale ten-person price and release it promptly',()=>{
  const scout=new TenScout();
  const common={epoch:60,formation:'f',equipped:'e',progress:'p'};
  const s={...common,view:'home',mode:'normal',phase:'result',resultLeft:9,
    rateCapped:'a',items:{attack_up:50,crit_mult_up:50,crit_rate_up:64},
    ranks:{a:900,j:318},fever:{charge:1300},invites:[]};
  const plan={won:4,need:10,lead:'a',rank:900,cost:{attack:250,mult:25,rate:8},picks:[{id:'j',rank:317}]};
  const targets={lead:'a'};
  const quote=(at,cost=plan.cost)=>({...common,at,plan:{...plan,cost}});
  Object.assign(scout,{targets,lead:'a',started:100,epoch:60});
  const d=new Dosing();
  d.rounds=[{},{},{}];
  assert.ok(scout.refreshTraining(s,10000,quote(5000)));
  d.powerWaitUntil=scout.powerWait(s,10000);
  assert.deepEqual(d.powerWaitUntil,{attack_up:30000,crit_mult_up:30000});
  d.rateWaitUntil=scout.rateWait(s,10000);
  assert.equal(d.pick(s,10000),undefined);
  assert.equal(d.pick({...s,items:{...s.items,speed_up:22}},10000),'speed_up');
  assert.ok(['attack_up','crit_mult_up'].includes(d.pick(s,30000)));
  assert.equal(scout.powerWait(s,30000),undefined);
  assert.deepEqual(scout.powerWait({...s,items:{...s.items,attack_up:51}},15000),{crit_mult_up:30000});
  for(const patch of [{epoch:61},{progress:'new'},{formation:'new'},{equipped:'new'},{mode:'challenge'},
    {paused:true},{focused:true},{fever:{charge:1700}},{rateCapped:'b'}])
    assert.equal(scout.powerWait({...s,...patch},16000),undefined);
  scout.reviewed({});
  assert.ok(scout.powerWait(s,17000));
  scout.reviewed(targets);
  assert.equal(scout.powerWait(s,18000),undefined);
  // Four more packs for rate anyway, so only attack is urgent.
  assert.ok(scout.refreshTraining(s,27000,quote(21000,{...plan.cost,rate:250})));
  assert.deepEqual(scout.powerWait(s,27000),{attack_up:40000});
  assert.ok(scout.refreshTraining(s,42000,quote(39000)));
  assert.equal(scout.powerWait(s,42000),undefined);
  scout.reviewed(targets);
  assert.ok(scout.refreshTraining(s,75000,quote(71000,{...plan.cost,rate:400})));
  assert.equal(scout.powerWait(s,75000),undefined);
  assert.ok(scout.refreshTraining(s,77000,quote(72000)));
  assert.ok(scout.powerWait(s,78000));
  scout.observe({...s,focused:true},79000);
  assert.equal(scout.powerWait(s,80000),undefined);
});

function thirteenFixture() {
  const f=fixture(),{snapshot,engine}=f,w=snapshot.world;
  for (const id of 'klm') {
    w.units[id]={...structuredClone(w.units.a),id,name:id};
    w.satellite.byUnit[id]={best:10,equipped:15};
    snapshot.stats[id]={...snapshot.stats.a};
  }
  for (const entry of Object.values(w.satellite.byUnit)) entry.equipped=15;
  w.satellite.raid.best=5;
  snapshot.reference={damage:309000,dps:{a:10300}};
  engine.satelliteDefinition().angels.push({order:16,total:160,members:13,damage:.8,rematch:true});
  const qualify=engine.commitSatelliteResult;
  engine.commitSatelliteResult=(w,...args)=>{
    const r=qualify(w,...args);
    if (r.qualified) r.equipped=15;
    return r;
  };
  engine.raidStageLimit=n=>n>=13?6:5;
  engine.commitRaidResult=(w,ids,damage,at,limit)=>{
    if (ids.length!==13 || damage!==160 || limit!==6) return;
    w.satellite.byUnit.a.equipped=16;
    return w.satellite.raid={best:6};
  };
  return f;
}

test('price tier sixteen from ten real members, then shrink to the last two and last one',async()=>{
  const {engine,snapshot}=thirteenFixture();
  for (const n of [3,2,1]) {
    const prior=structuredClone(snapshot);
    const control=await tenControl(engine,snapshot);
    assert.deepEqual([control.won,control.need,control.missing],[5,13,n]);
    const result=await searchTen(engine,control);
    assert.equal(result.best.offers.length,n);
    assert.equal(result.best.base,309000);
    assert.equal(result.best.upgraded,318000);
    assert.equal(result.best.alternative,309000);
    assert.ok(result.best.expected>.029);
    assert.deepEqual(snapshot,prior);
    engine.commitSatelliteResult(snapshot.world,result.best.offers[0].name,120);
  }
  await assert.rejects(tenControl(engine,snapshot),/ten to twelve/);
});

test('reject mixed tier, leader, party size and stale native qualification in a thirteen-member audit',async()=>{
  const {engine,snapshot,offers}=thirteenFixture(),control=await tenControl(engine,snapshot);
  for (const patch of [{won:4},{need:10},{missing:2}])
    await assert.rejects(auditTen(engine,{...control,...patch},offers));
  snapshot.world.satellite.byUnit.a.equipped=14;
  await assert.rejects(tenControl(engine,snapshot),/ten to twelve/);
  snapshot.world.satellite.byUnit.a.equipped=15;
  engine.commitSatelliteResult=fixture().engine.commitSatelliteResult;
  assert.equal((await auditTen(engine,control,offers)).reason,'qualification unavailable');
  engine.satelliteDefinition().angels[15].members=10;
  await assert.rejects(tenControl(engine,snapshot),/ten to twelve/);
});

for (const [make,stage,party,ledger] of [[thirteenFixture,5,13,'thirteen'],[sixteenFixture,6,16,'sixteen'],[twentyFixture,7,20,'twenty']])
test('tier '+(11+stage)+' requires a new search and full reprice before a separate dose receipt',async()=>{
  const {engine,snapshot}=make(),state=snapshot.world;
  const angel=n=>({...engine.satelliteDefinition().angels[n-1],unitId:'angel'+n});
  const price=id=>engine.soloReach(state,state.units[id],snapshot.stats[id]);
  const control=await tenControl(engine,snapshot);
  const offers=(party===20?['h','i','j','t']:['h','i','j']).map(name=>({name,rate:name==='h'?200:0,mult:0,attack:0,speed:0}));
  const targets=tenTargets(control,{...await auditTen(engine,control,offers),offers});
  assert.equal(targets.won,stage);
  for(const won of [undefined,4,stage===5?6:5])
    assert.equal(remainingTen(snapshot,{...targets,won}),undefined);
  const {training:plan,tenQuote}=await reviewSolo(engine,{snapshot,watch:[],samples:40,training:true,targets});
  assert.equal(plan.need,party);
  assert.equal(plan.hp,(11+stage)*10);
  const detached=structuredClone(tenQuote);
  detached.offers[0].weapon={to:'not-worn'};
  assert.equal(tenTrainingPlan(snapshot,detached),undefined);
  assert.equal(tenTrainingPlan(snapshot,{...tenQuote,won:4}),undefined);
  const battle=trainingBattle(plan,4,5000);
  assert.equal(battle.id,'h');
  assert.equal(trainingReady(battle,state,angel,price),true);
  assert.equal(trainingReady({...battle,rank:2},state,angel,price),false);
  const common={epoch:4,formation:'x',progress:'p',equipped:'e'};
  const s={...common,view:'home',mode:'normal',phase:'result',resultLeft:7,fever:{charge:100},
    collection:{revision:1,starRevision:2},rateCapped:'a',items:{crit_rate_up:98},
    ranks:Object.fromEntries(Object.keys(state.units).map(id=>[id,1]))};
  const proof={...common,at:5000,revision:1,star:2,plan},item='crit_rate_up';
  const live={state,stats:permanentStats,price:engine.soloReach,angel};
  const run=(p=proof,v=s)=>tenTrainingDose(p,v,item,5100,{},undefined,live);
  const previous=party===13?'ten':party===16?'thirteen':'sixteen';
  const request=run(),saved={raidSpend:{[previous]:{crit_rate_up:{a:4000}}}};
  // Both guards are evaluated inside the renderer without module imports.
  const detachedGuard=fn=>Function('return ('+fn.toString()+')')();
  assert.equal(detachedGuard(trainingReady)(battle,state,angel,price),true);
  assert.deepEqual(detachedGuard(tenTrainingDose)(proof,s,item,5100,{},undefined,live),request);
  assert.equal(request.party,party);
  assert.equal(request.amount,96);
  if (party===20) {
    assert.equal(battle.prep.n,12288);
    for (const mutate of [q=>q.holdout.pop(),q=>q.holdout[7]=962,q=>q.lower=.95,q=>delete q.holdout]) {
      const altered=structuredClone(proof);
      mutate(altered.plan.picks.at(-1).steps[0]);
      assert.equal(run(altered),undefined);
    }
    const budget=n=>tenTrainingDose(proof,s,item,5100,{crit_rate_up:{a:n}},undefined,live);
    assert.equal(budget(4800).amount,96);
    assert.equal(budget(4801),undefined);
    const partial=structuredClone(proof);
    partial.plan.picks.find(t=>t.id==='h').used.crit_rate_up=2301;
    const owner=n=>tenTrainingDose(partial,s,item,5100,{crit_rate_up:{h:n}});
    assert.equal(owner(2300).amount,96);
    assert.equal(owner(2301),undefined);
    const repeat=structuredClone(proof),copy=structuredClone(state);
    const h=repeat.plan.picks.find(t=>t.id==='h');
    h.used.crit_rate_up=copy.units.h.permanentItemUses.crit_rate_up=96;
    const once=(stock=1407,n=96,guard=tenTrainingDose)=>
      guard(repeat,{...s,items:{crit_rate_up:stock}},item,5100,{crit_rate_up:{h:n}},undefined,{...live,state:copy});
    assert.equal(once().amount,192);
    assert.equal(once(192,96,detachedGuard(tenTrainingDose)).amount,192);
    assert.equal(once(191).amount,96);
    assert.equal(once(1407,95).amount,96);
    assert.equal(once(1407,97),undefined);
    const ninth=structuredClone(repeat),ready=structuredClone(copy);
    const ally=ninth.plan.picks.find(x=>x.id==='h');
    ally.best=9;
    ally.steps=ally.steps.slice(-1);
    ready.satellite.byUnit.h={best:9,equipped:9};
    const stock={attack_up:0,crit_mult_up:0,crit_rate_up:1150,speed_up:39};
    const late=(diff={},source=ninth,prior=96)=>detachedGuard(tenTrainingDose)(source,
      {...s,items:stock,raidBest:7,fever:{charge:1715},waiting:[['later',91]],...diff},item,
      5100,{crit_rate_up:{h:prior}},undefined,{...live,state:ready});
    assert.equal(late().amount,192);
    assert.equal(late().trainingCharge,1715);
    assert.equal(late({fever:{charge:1649}}).trainingCharge,undefined);
    assert.equal(late({fever:{charge:1650}}).amount,192);
    assert.equal(late({fever:{charge:1719}}).amount,192);
    assert.equal(late({},ninth,95),undefined);
    assert.equal(late({},repeat),undefined);
    for(const diff of [{resultLeft:5.9},{raidBest:6},{waiting:undefined},{waiting:[['soon',90]]},
      {fever:{charge:1720}},{fever:{charge:1715,running:true}},{fever:{charge:1715,ready:true}},
      {paused:true},{focused:true},...[{speed_up:40},{attack_up:1},{crit_mult_up:1},{crit_rate_up:191}]
        .map(p=>({items:{...stock,...p}}))]) assert.equal(late(diff),undefined);
    copy.units.h.permanentItemUses.crit_rate_up+=192;
    assert.equal(once(),undefined);
    copy.units.h.permanentItemUses.crit_rate_up=96;
    h.rate=repeat.plan.cost.rate=142;
    assert.equal(once().amount,142);
    h.mult=repeat.plan.cost.mult=5;
    assert.equal(once().amount,96);
    h.mult=repeat.plan.cost.mult=0;
    const step=h.steps.at(-1);
    step.holdout[7]=1023;
    step.lower=1023/1024;
    const p=repeat.plan;
    p.expected=(p.base+step.lower*(p.upgraded-p.base))/p.alternative-1;
    assert.equal(once().amount,96);
    assert.equal(tenTrainingPlan(snapshot,{...tenQuote,independent:.009}),undefined);
  }
  assert.deepEqual(trainingPlan(proof,s,item,5100,saved.raidSpend),request);
  noteTraining(saved,request);
  assert.deepEqual(saved.raidSpend[ledger],{crit_rate_up:{h:96}});
  assert.deepEqual(saved.raidSpend[previous],{crit_rate_up:{a:4000}});
  assert.equal(trainingPlan(proof,s,item,5100,saved.raidSpend),undefined);
  for (const diff of [{paused:true},{focused:true},{epoch:5},{favoriteTimes:{i:60}}])
    assert.equal(run(proof,{...s,...diff}),undefined);
  for (const mutate of [p=>p.need=10,p=>p.won=4,p=>p.members.pop(),p=>p.hp--,
    p=>p.picks.at(-1).steps[0].hits[3]=962,p=>p.picks[1].steps[0].native++]) {
    const copy=structuredClone(proof);
    mutate(copy.plan);
    assert.equal(run(copy),undefined);
  }
  state.satellite.byUnit.a.equipped=14;
  assert.equal(run(),undefined);
  state.satellite.byUnit.a.equipped=10+stage;
  state.satellite.raid.best=stage-1;
  assert.equal(run(),undefined);
});

test('switching rematch tier cancels the old search even with the same epoch and leader',t=>{
  t.mock.method(Date,'now',()=>1000);
  const children=[],scout=new TenScout(()=>{
    const child=Object.assign(new EventEmitter(),{send(){},kill(){this.killed=true;}});
    children.push(child);
    return child;
  });
  const s={epoch:3,mode:'normal',view:'home'};
  scout.observe(s,1000);
  const start=snapshot=>scout.request(snapshot,40,s,1000,()=>{});
  start(fixture().snapshot);
  const {snapshot}=thirteenFixture();
  start(snapshot);
  assert.equal(children.length,2);
  assert.ok(children[0].killed);
  children[0].emit('message',{targets:{won:4}});
  assert.equal(scout.targets,undefined);
  const current={won:5,lead:'a',owners:[]};
  children[1].emit('message',{targets:current});
  assert.equal(start(snapshot),current);
  scout.close();
});

test('refine a long thirteen-member route without losing the coarse full audit or exceeding its budget',async()=>{
  const {engine,snapshot}=thirteenFixture();
  const lead=snapshot.world.units.a;
  lead.baseAttack=snapshot.stats.a.attack=1e7;
  engine.estimateDpsByUnit=(w,h,opts,{getBaseStats})=>new Map([['a',
    10300+(w.satellite.raid.best-5)*300+(getBaseStats(w.units.a).attack-1e7)/200]]);
  const reach=engine.soloReach;
  engine.soloReach=(w,u,s)=>{
    if (u.id!=='h') return reach(w,u,s);
    const {attack_up:a,crit_rate_up:r}=u.permanentItemUses;
    return r>=(a>=180?440:a>=175?600:1200)?120:5;
  };
  const hit=(w,u,s)=>engine.soloReach(w,u,s);
  engine.soloFight=hit;
  const before=structuredClone(snapshot);
  const c=await tenControl(engine,snapshot);
  const run=()=>searchTen(engine,c,{limit:3});
  const r=await run();
  assert.ok(r.refined>0);
  assert.equal(r.tested,3);
  assert.equal(r.coarseTiming.refills,10);
  assert.equal(r.timing.refills,9);
  assert.equal(r.results[0].cost.rate,500);
  assert.deepEqual(r.best.cost,{rate:450,attack:180,mult:0,speed:0});
  assert.deepEqual(r.best.allies[0].steps[0].hits,[1024,1024,1024,1024]);
  const one=await searchTen(engine,c,{limit:1});
  assert.equal(one.refined,undefined);
  assert.deepEqual(one.best,r.results[0]);
  // Newly found prices may fail the independent 4096-sample check.
  engine.soloFight=(w,u,s,seed)=>u.id==='h' && u.permanentItemUses.crit_rate_up<500 &&
    seed.startsWith('preparation:58')?0:hit(w,u,s);
  const fallback=await run();
  assert.equal(fallback.best.cost.rate,500);
  assert.ok(fallback.tested<=3 && fallback.passed<fallback.tested);
  assert.deepEqual(snapshot,before);
});

test('refresh a stale collection receipt once a minute while the training plan needs chance',()=>{
  const scout=new TenScout();
  const common={epoch:80,formation:'f',progress:'p',equipped:'e'};
  const s={...common,items:{crit_rate_up:30},view:'home',mode:'normal',rateCapped:'lead',
    ranks:{lead:900},fever:{charge:1100},invites:[],collection:{revision:1063,starRevision:579}};
  Object.assign(scout,{targets:{won:5},lead:'lead',started:100,epoch:80});
  const proof={...common,at:1000,revision:1062,star:579,plan:{won:5,need:13,lead:'lead',rank:900,
    picks:[],cost:{rate:1015}}};
  for (const patch of [{focused:true},{paused:true},{items:{crit_rate_up:0}},{collection:{}},
      {collection:{revision:1062}},{collection:{revision:1050}},{collection:{revision:1062.5}}])
    assert.equal(scout.refreshTraining({...s,...patch},2000,proof),undefined);
  assert.deepEqual(scout.refreshTraining(s,2000,proof),[{field:'revision',from:1062,to:1063}]);
  assert.equal(scout.rateWait(s,31999),32000);
  assert.equal(scout.rateWait(s,32000),0);
  const next={...proof,at:3000,revision:1063};
  s.collection.starRevision++;
  assert.equal(scout.refreshTraining(s,61999,next),undefined);
  assert.deepEqual(scout.refreshTraining(s,62000,next),[{field:'starRevision',from:579,to:580}]);
  assert.equal(scout.refreshTraining(s,63000,next),undefined);
  assert.deepEqual(scout.refreshTraining({...s,ranks:{lead:901}},65000,{...next,at:64000}),
    [{id:'lead',from:900,to:901}]);
  assert.equal(proof.revision,1062);
});

test('a cheaper same-owner offer needs fewer refills, a clean full audit and no expected loss',async()=>{
  const {snapshot}=fixture(),control={won:5,lead:'a',snapshot,missing:2};
  const original={passes:true,expected:.011,cost:{rate:447,attack:295,mult:0}};
  const offers=[{name:'h',rate:447,attack:175,mult:0,speed:0},{name:'i',rate:0,attack:120,mult:0,speed:0}];
  const row={name:'h',rate:297,attack:170,mult:0,loss:0};
  const screen=()=>[{...row,name:'i'},{...row,rate:0,attack:180},{...row,loss:.01,rate:0},
    {...row,rate:100,mult:1},{...row,attack:175},row,{...row,rate:392,attack:140}];
  const audit={passes:true,expected:.012,cost:{rate:297,attack:290,mult:0},
    allies:[{steps:[{lower:1}]},{steps:[{lower:1}]}]};
  let calls=0;
  const run=(change={})=>trimTen({},control,offers,original,screen,async(e,c,picks)=>{
    calls++;
    assert.deepEqual(picks,[{...offers[0],rate:297,attack:170},offers[1]]);
    return {...audit,...change};
  });
  const result=await run();
  assert.equal(calls,1);
  assert.deepEqual(result.trim,{before:9,after:6,rate:150,attack:5,mult:0});
  snapshot.world.satellite.raid.best=5;
  assert.deepEqual(remainingTen(snapshot,result.reduced),result.offers);
  for(const diff of [{passes:false},{expected:.01099},{allies:[]},{allies:[audit.allies[0],{steps:[{lower:.999}]}]}])
    assert.equal(await run(diff),undefined);
  assert.equal(await trimTen({},control,offers,original,()=>[{...row,rate:425}],assert.fail),undefined);
  assert.equal(await trimTen({},{...control,won:4},offers,original,assert.fail,assert.fail),undefined);
  assert.equal(await trimTen({},control,offers,{},assert.fail,assert.fail),undefined);
  assert.equal(offers[0].rate,447);
});

test('revisit only a paid 13-member route in a quiet forecast and discard a stale reduction',t=>{
  let now=1000;
  t.mock.method(Date,'now',()=>now);
  const {snapshot}=fixture();
  snapshot.world.satellite.raid.best=5;
  const child=Object.assign(new EventEmitter(),{send(){},kill(){}});
  const scout=new TenScout(()=>child);
  const s={epoch:7,view:'home',mode:'normal',rateCapped:'a',fever:{charge:9},
    items:{crit_rate_up:0,attack_up:2,crit_mult_up:0}};
  const targets={won:5,lead:'a',owners:[]};
  const request=(paid,patch={})=>scout.request(snapshot,40,{...s,...patch},now,()=>{},{crit_rate_up:{h:paid}});
  scout.observe(s,now);
  request(100);
  child.emit('message',{targets});
  now+=299999;
  assert.equal(request(200),targets);
  now++;
  assert.equal(request(195),targets);
  assert.equal(request(200,{items:{...s.items,attack_up:50}}),targets);
  assert.equal(request(200,{fever:{ready:true}}),targets);
  const first=request(196);
  assert.equal(first.tryTrim,true);
  const quote={passes:true,reduced:{...targets,owners:[{id:'h'}]}};
  assert.equal(request(292).tryTrim,undefined);
  scout.reviewed(first,quote);
  assert.notEqual(scout.targets,quote.reduced);
  now+=300000;
  const fresh=request(292);
  assert.equal(fresh.tryTrim,true);
  scout.reviewed(fresh,quote);
  assert.equal(request(292),quote.reduced);
  assert.equal(scout.next,1801000);
  scout.observe({...s,focused:true},now);
  assert.equal(scout.targets,undefined);
});

test('a reload can still cut the last rate-only request after the paid route drops below four refills',async()=>{
  const {engine,snapshot}=thirteenFixture(),w=snapshot.world;
  const h=w.units.h;
  h.permanentItemUses.crit_rate_up=555;
  Object.assign(snapshot.stats.h,permanentStats(h));
  const reach=engine.soloReach;
  engine.soloReach=(world,u,s)=>u.id==='h' ?
    (u.permanentItemUses.crit_rate_up>=650?120:0) : reach(world,u,s);
  engine.soloFight=(world,u,s)=>engine.soloReach(world,u,s);
  const c=await tenControl(engine,snapshot);
  const coarse=await searchTen(engine,c);
  assert.equal(coarse.timing.refills,3);
  assert.equal(coarse.best.cost.rate,145);
  const spent={crit_rate_up:{h:555}};
  const refined=await searchTen(engine,c,{spent});
  assert.equal(refined.coarseTiming.refills,3);
  assert.equal(refined.timing.refills,2);
  assert.deepEqual(refined.best.cost,{rate:95,attack:0,mult:0,speed:0});
  assert.equal(refined.results[0].cost.rate,145);
  assert.equal(h.permanentItemUses.crit_rate_up,555);
  assert.ok(refined.tested<=6);
});

test('a tier sixteen price crossing 1650 keeps only the stacks that save a refill',()=>{
  const scout=new TenScout(),common={epoch:80,formation:'f',progress:'p',equipped:'e'};
  Object.assign(scout,{targets:{won:5,lead:'a'},epoch:80,lead:'a',started:100});
  const p={won:5,need:13,lead:'a',rank:963,cost:{attack:125,mult:150,rate:145},
    picks:[{id:'h',rank:267}]};
  const proof={...common,at:1000,revision:1097,star:12,plan:p};
  const s={...common,fever:{charge:1649},mode:'normal',view:'home',rateCapped:'a',ranks:{a:963,h:267},
    items:{attack_up:50,crit_mult_up:50,crit_rate_up:52},
    collection:{revision:1098,starRevision:12}};
  assert.ok(scout.refreshTraining(s,10000,proof));
  s.fever.charge=1650;
  const holds=until=>({attack_up:until,crit_mult_up:until});
  assert.deepEqual(scout.powerWait(s,11000),holds(30000));
  assert.equal(scout.powerWait(s,30000),undefined);
  assert.equal(scout.powerWait(s,11000,proof),undefined);
  scout.reviewed(scout.targets);
  const fresh={...proof,at:22000,revision:1098};
  assert.deepEqual(scout.powerWait(s,31000,fresh),holds(142000));
  assert.equal(scout.powerWait(s,142000,fresh),undefined);
  const power=items=>scout.powerWait({...s,items:{...s.items,...items}},33000,fresh);
  assert.equal(power({crit_rate_up:0}),undefined);
  assert.equal(power({crit_mult_up:0}),undefined);
  assert.deepEqual(power({attack_up:25}),holds(142000));
  assert.equal(power({attack_up:24}),undefined);
  assert.equal(power({crit_rate_up:NaN}),undefined);
  for(const diff of [{focused:true},{paused:true},{epoch:81},{mode:'challenge'},{progress:'x'},
    {rateCapped:'h'},{fever:{charge:1799,ready:true}},{fever:{charge:1650,running:true}}])
    assert.equal(scout.powerWait({...s,...diff},31000,fresh),undefined);
  const smaller={...fresh,plan:{...p,cost:{...p.cost,mult:100}}};
  assert.deepEqual(scout.powerWait(s,31000,smaller),{attack_up:142000});
  scout.targets={won:4};
  assert.equal(scout.powerWait(s,31000,fresh),undefined);
});

function sixteenFixture() {
  const f=thirteenFixture(),{snapshot,engine}=f,w=snapshot.world;
  for (const id of 'nop') {
    w.units[id]={...structuredClone(w.units.a),id,name:id};
    w.satellite.byUnit[id]={best:10,equipped:16};
    snapshot.stats[id]={...snapshot.stats.a};
  }
  for (const entry of Object.values(w.satellite.byUnit)) entry.equipped=16;
  w.satellite.raid.best=6;
  snapshot.reference={damage:318000,dps:{a:10600}};
  engine.satelliteDefinition().angels.push({order:17,total:170,members:16,damage:.85,rematch:true});
  const qualify=engine.commitSatelliteResult;
  engine.commitSatelliteResult=(w,...args)=>{
    const r=qualify(w,...args);
    if (r.qualified) r.equipped=16;
    return r;
  };
  engine.raidStageLimit=n=>n>=16?7:6;
  engine.commitRaidResult=(w,ids,damage,at,limit)=>{
    if (ids.length!==16 || damage!==170 || limit!==7) return;
    w.satellite.byUnit.a.equipped=17;
    return w.satellite.raid={best:7};
  };
  return f;
}

test('estimate tier seventeen with 13 to 15 qualified members, never promote the source',async()=>{
  const {engine,snapshot,offers}=sixteenFixture();
  for(let n=3;n>0;n--){
    const prior=structuredClone(snapshot);
    const control=await tenControl(engine,snapshot);
    assert.deepEqual([control.won,control.need,control.missing],[6,16,n]);
    const audit=await auditTen(engine,control,offers.slice(0,n));
    assert.ok(audit.passes);
    assert.equal(audit.upgraded,327000);
    assert.equal(audit.alternative>audit.base,n>1);
    assert.ok(audit.allies.every(x=>x.steps.every(y=>y.hits.length===4)));
    assert.deepEqual(snapshot,prior);
    engine.commitSatelliteResult(snapshot.world,offers[n-1].name,120);
  }
  await assert.rejects(tenControl(engine,snapshot),/thirteen to fifteen/);
});

test('a tier seventeen forecast rejects wrong stages, incomplete checks and unqualified members',async()=>{
  const {engine,snapshot,offers}=sixteenFixture(),control=await tenControl(engine,snapshot);
  for (const patch of [{won:5},{need:13},{missing:2}])
    await assert.rejects(auditTen(engine,{...control,...patch},offers));
  engine.commitSatelliteResult=thirteenFixture().engine.commitSatelliteResult;
  assert.equal((await auditTen(engine,control,offers)).reason,'qualification unavailable');
  engine.satelliteDefinition().angels[16].members=13;
  await assert.rejects(tenControl(engine,snapshot),/thirteen to fifteen/);
  engine.satelliteDefinition().angels[16].members=16;
  snapshot.world.satellite.byUnit.a.equipped=15;
  await assert.rejects(tenControl(engine,snapshot),/thirteen to fifteen/);
  snapshot.world.satellite.raid.best=7;
  await assert.rejects(tenControl(engine,snapshot),/late raid forecast/);
});

function weaponFixture() {
  const f=sixteenFixture(),{engine,snapshot}=f;
  const sword={instanceId:'old',ownerUnitId:'j',slot:'weapon',quality:6};
  snapshot.world.equipment={byUnit:{j:{equipped:{weapon:'old'},items:[sword]}}};
  snapshot.pool={j:[{...sword,instanceId:'new'}]};
  const fitted=w=>w.equipment.byUnit.j.equipped.weapon==='new';
  const reach=engine.soloReach;
  engine.soloReach=(w,u)=>u.id==='j' && !fitted(w)?20:reach(w,u);
  engine.soloFight=(w,u)=>engine.soloReach(w,u);
  const estimate=engine.estimateDpsByUnit;
  engine.estimateDpsByUnit=(w,...args)=>{
    const d=estimate(w,...args).get('a')*1e6;
    return new Map([['a',d],['j',fitted(w)?20:10]]);
  };
  snapshot.reference={damage:318000000300,dps:{a:10600000000,j:10}};
  return f;
}

test('a hypothetical Q6 fit can open a complete tier seventeen route but never authorizes doses',async()=>{
  const {engine,snapshot}=weaponFixture(),prior=structuredClone(snapshot);
  const ctrl=await tenControl(engine,snapshot);
  const plan=await searchWeapons(engine,ctrl);
  assert.equal(plan.best.passes,true);
  assert.equal(plan.best.fittings.length,1);
  const fit=plan.best.fittings[0];
  assert.deepEqual(fit.change,{unitId:'j',slot:'weapon',from:'old',to:'new'});
  assert.equal(fit.original,20);
  assert.equal(fit.predicted,120);
  assert.equal(fit.personal,1);
  assert.equal(plan.best.base,fit.after);
  assert.equal(tenTargets(ctrl,plan.best),undefined);
  assert.deepEqual(snapshot,prior);
  assert.deepEqual(ctrl.snapshot,prior);
  assert.equal(await searchWeapons(engine,ctrl,{spent:{crit_rate_up:{i:1}}}),undefined);
  assert.equal(await searchWeapons(engine,{...ctrl,won:5}),undefined);
});

test('skip unsafe, duplicated and non-improving weapons on both sides',async()=>{
  const {engine,snapshot}=weaponFixture(),ctrl=await tenControl(engine,snapshot);
  const s=ctrl.snapshot,owner=s.world.equipment.byUnit.j;
  const run=()=>weaponRows(engine,ctrl,s.world.units.j);
  assert.ok(run().length);
  for (const item of [owner.items[0],s.pool.j[0]]) for (const patch of [
    {ownerUnitId:'i'},{slot:'jewel'},{quality:5},{quality:7},{locked:true},{legacy:true},
    {reforge:{pending:true}},{autoSalvage:true}
  ]) {
    const prior={...item};
    Object.assign(item,patch);
    assert.deepEqual(run(),[]);
    for (const key of Object.keys(patch)) delete item[key];
    Object.assign(item,prior);
  }
  s.pool.j.push({...s.pool.j[0]});
  assert.deepEqual(run(),[]);
  s.pool.j.pop();
  owner.pending=true;
  assert.deepEqual(run(),[]);
  delete owner.pending;
  engine.soloReach=()=>120;
  assert.deepEqual(run(),[]);
  assert.equal(await searchWeapons(engine,ctrl),undefined);
});

test('a weapon that loses ordinary party or individual damage is rejected before promotion',async()=>{
  for (const line of [[10599999980,20],[10600000000,10]]) {
    const {engine,snapshot}=weaponFixture(),control=await tenControl(engine,snapshot);
    engine.estimateDpsByUnit=()=>new Map([['a',line[0]],['j',line[1]]]);
    const result=await searchWeapons(engine,control);
    assert.equal(result.best,undefined);
    assert.equal(result.results[0].reason,'weapon comparison');
  }
});

test('a collection drop on the final power-only refill holds both stacks across the FEVER cutoff',()=>{
  const common={epoch:80,formation:'f',equipped:'e',progress:'p'};
  const s={...common,items:{attack_up:50,crit_mult_up:50,crit_rate_up:50,speed_up:42},
    rateCapped:'a',mode:'normal',view:'home',collection:{revision:1113,starRevision:610},fever:{charge:1634}};
  const proof={...common,at:1000,revision:1112,star:610,plan:{won:5,need:13,lead:'a',
    picks:[],cost:{rate:0,attack:20,mult:30}}};
  const scout=new TenScout();
  Object.assign(scout,{targets:{won:5,lead:'a'},lead:'a',epoch:80,started:1});
  for (const patch of [{focused:true},{paused:true},{mode:'challenge'},{items:{...s.items,attack_up:0,crit_mult_up:0}},
    {collection:{revision:1112,starRevision:610}},{fever:{running:true}}])
    assert.equal(scout.refreshTraining({...s,...patch},96000,proof),undefined);
  const excess={...proof,plan:{...proof.plan,cost:{rate:200,attack:20,mult:30}}};
  assert.equal(scout.refreshTraining({...s,items:{...s.items,crit_rate_up:0}},96000,excess),undefined);
  assert.equal(scout.powerWait(s,96001),undefined);
  assert.deepEqual(scout.refreshTraining(s,96000,proof),[{field:'revision',from:1112,to:1113}]);
  const holds={attack_up:116000,crit_mult_up:116000};
  assert.deepEqual(scout.powerWait(s,96001),holds);
  assert.equal(scout.rateWait(s,96001),116000);
  assert.equal(scout.refreshTraining(s,96002,proof),undefined);
  s.fever.charge=1650;
  assert.deepEqual(scout.powerWait(s,110000),holds);
  assert.equal(scout.powerWait(s,116000),undefined);
  assert.equal(scout.powerWait(s,110000,proof),undefined);
  const renewed={...proof,at:105000,revision:1113};
  assert.deepEqual(scout.powerWait(s,110000,renewed),{attack_up:225000,crit_mult_up:225000});
  assert.equal(scout.refreshTraining(s,120000,{...proof,at:102000}),undefined);
  assert.equal(proof.revision,1112);
});

test('replay a proposed route on a fresh control, never carry a detached weapon grade forward',async()=>{
  const {engine,snapshot}=weaponFixture(),control=await tenControl(engine,snapshot,{samples:24});
  const {best}=await searchWeapons(engine,control);
  const pending=weaponRoute(control,best);
  assert.equal(pending.weapons.length,3);
  const check=(m=snapshot,t=pending)=>reviewWeapons(engine,m,24,t);
  const offer=await check();
  assert.equal(offer.id,'j');
  assert.equal(offer.rematch.lower,1);
  assert.equal(offer.rematch.checks.length,3);
  assert.equal(offer.rematch.members.length,13);
  assert.equal(offer.rematch.expected,best.expected);
  for (const change of [m=>m.pool.j=[],m=>m.pool.j[0].locked=true,m=>m.world.equipment.byUnit.j.pending=true,
    m=>m.world.equipment.byUnit.j.equipped.weapon='manual',m=>m.world.satellite.raid.best=5,m=>m.rateCapped='c']) {
    const m=structuredClone(snapshot);
    change(m);
    assert.equal(await check(m),undefined);
  }
  for(const change of [t=>t.weapons[0].rate=4001,t=>t.weapons[1].speed=1,t=>t.owners.pop(),
    t=>t.weapons[2].weapon.unitId='k',t=>t.weapons[2].weapon.slot='jewel']) {
    const t=structuredClone(pending);
    change(t);
    assert.equal(await check(snapshot,t),undefined);
  }
  engine.soloFight=()=>0;
  assert.equal(await check(),undefined);
});

test('try a weapon after all complete current-gear projections fail their frame audit',async()=>{
  const {engine,snapshot}=weaponFixture(),ctrl=await tenControl(engine,snapshot,{samples:24});
  const prior=structuredClone(snapshot),reach=engine.soloReach;
  const old=w=>w.equipment.byUnit.j.equipped.weapon==='old';
  engine.soloReach=(w,u,s)=>u.id==='j' && old(w)?110:reach(w,u,s);
  engine.soloFight=(w,u,s,seed)=>u.id==='j' && old(w) && seed.startsWith('preparation:58') ?
    0 : engine.soloReach(w,u,s);
  const primary=await searchTen(engine,ctrl);
  assert.equal(primary.tested,1);
  assert.equal(primary.passed,0);
  const r=await scoutRematch(engine,ctrl);
  assert.equal(r.ordinaryTests,1);
  assert.equal(r.best.fittings[0].name,'j');
  assert.equal(tenTargets(ctrl,r.best),undefined);
  assert.equal((await scoutRematch(engine,ctrl,{attack_up:{a:1}})).best,undefined);
  assert.deepEqual(snapshot,prior);
  engine.soloFight=(w,u,s)=>engine.soloReach(w,u,s);
  const natural=await scoutRematch(engine,ctrl);
  assert.equal(natural.ordinaryTests,undefined);
  assert.equal(natural.best.passes,true);
  assert.equal(natural.best.fittings,undefined);
});

test('route a weapon through the scout and review worker without generating a dose',async t=>{
  let now=1000;
  t.mock.method(Date,'now',()=>now);
  const {snapshot,engine}=weaponFixture(),ctrl=await tenControl(engine,snapshot,{samples:24});
  const route=await scoutRematch(engine,ctrl),targets=weaponRoute(ctrl,route.best);
  const child=Object.assign(new EventEmitter(),{send(){},kill(){}});
  const scout=new TenScout(()=>child);
  const s={epoch:8,mode:'normal',view:'home',rateCapped:'a',items:{attack_up:50,crit_rate_up:50}};
  const request=spent=>scout.request(snapshot,24,s,now,()=>{},spent);
  scout.observe(s,now);
  request();
  now=60000;
  child.emit('message',{targets});
  assert.equal(scout.observe(s,now),true);
  assert.equal(request(),targets);
  assert.equal(scout.rateWait(s,now),0);
  assert.equal(scout.powerWait(s,now),undefined);
  assert.equal(remainingTen(snapshot,targets),undefined);
  const report=await reviewSolo(engine,{snapshot,watch:[],samples:24,training:true,targets});
  assert.equal(report.gear.id,'j');
  assert.equal(report.gear.rematch.expected,route.best.expected);
  assert.equal(report.training,undefined);
  assert.equal(report.tenQuote,undefined);
  scout.reviewed(targets);
  assert.equal(request({crit_rate_up:{j:1}}),undefined);
  assert.equal(scout.targets,undefined);
});

test('reuse exact qualification prefixes only within one loadout and a single search',async()=>{
  const {engine,snapshot,offers}=fixture(),control=await tenControl(engine,snapshot);
  const fight=engine.soloFight,rolls=[];
  engine.soloFight=(w,u,...args)=>{rolls.push(u.id);return fight(w,u,...args)};
  const screen=shortlistAuditor(engine,control);
  const a=await screen(offers);
  assert.equal(a.passes,true);
  assert.equal(rolls.length,5*4096);
  rolls.length=0;
  assert.deepEqual(await screen(offers),a);
  assert.equal(rolls.length,0);
  const next=structuredClone(offers);
  next[1].mult++;
  const priced=await screen(next);
  assert.equal(rolls.length,3*4096);
  assert.deepEqual([...new Set(rolls)],['i','j']);
  rolls.length=0;
  assert.deepEqual(priced,await auditTen(engine,control,next));
  assert.equal(rolls.length,5*4096);
  rolls.length=0;
  assert.deepEqual(priced,await shortlistAuditor(engine,control)(next));
  assert.equal(rolls.length,5*4096);
});

test('a failed initial block skips the second seed panel and both team replays only in screening',async()=>{
  const {engine,snapshot,offers}=fixture(),control=await tenControl(engine,snapshot);
  const fight=engine.soloFight,estimate=engine.estimateDpsByUnit;
  let rolls=0,prices=0;
  engine.soloFight=(w,u,...args)=>u.id==='j' ? (++rolls,0) : fight(w,u,...args);
  engine.estimateDpsByUnit=(...args)=>{prices++;return estimate(...args)};
  const short=await shortlistAuditor(engine,control)(offers);
  assert.equal(short.passes,false);
  assert.equal(short.reason,'qualification rate');
  assert.equal(rolls,2048);
  assert.equal(prices,0);
  assert.deepEqual(short.allies.at(-1).steps[0].hits,[0,0]);
  assert.equal((await auditTen(engine,control,offers)).passes,false);
  assert.equal(rolls,6144);
  assert.equal(prices,2);
});

test('an unfinished paid ally can resume training only after a complete negative qualification panel',async()=>{
  const {engine,snapshot}=sixteenFixture(),w=snapshot.world;
  const members=engine.raidMemberIds(w.satellite),contenders=['j','h','i'];
  const path={id:'j',tier:10,route:{kind:'qualify',won:6,need:16,leader:'a',members,contenders}};
  const spent={attack_up:{h:100}};
  const q={accepted:false,samples:512,seedStart:4096,checks:contenders.map(id=>({
    id,clears:id==='h'?[196,186]:[256,256]}))};
  const check=(probe=q,route=path,ledger=spent)=>missedTraining(snapshot,route,probe,ledger);
  assert.equal(check(),false);
  w.units.h.permanentItemUses.attack_up=100;
  Object.assign(snapshot.stats.h,permanentStats(w.units.h));
  assert.ok(check());
  assert.equal(check(null),false);
  assert.equal(check(q,path,{}),false);
  for(const change of [x=>x.accepted=true,x=>x.samples=256,x=>x.checks.pop(),x=>x.checks.reverse(),
    x=>x.checks[1].clears[1]=192,x=>x.checks[1].clears[1]=NaN,x=>x.checks[2].clears.pop()]){
    const probe=structuredClone(q);
    change(probe);
    assert.equal(check(probe),false);
  }
  for (const diff of [{leader:'j'},{kind:'rematch'},{won:5},{need:13}])
    assert.equal(check(q,{...path,route:{...path.route,...diff}}),false);
  const control=await tenControl(engine,snapshot);
  const offers=contenders.map(name=>({name,attack:0,rate:name==='h'?200:0,mult:0,speed:0}));
  const targets=tenTargets(control,{passes:true,offers});
  const review=()=>reviewSolo(engine,{snapshot,samples:40,watch:[],targets,training:true});
  const priced=await review();
  assert.equal(priced.training.need,16);
  assert.equal(priced.training.cost.rate,200);
  assert.equal(priced.training.cost.attack,0);
  engine.soloFight=()=>0;
  assert.equal((await review()).training,undefined);
});

test('price only surplus rate on a paid borderline qualifier and stop when both halves are strong',async()=>{
  const {engine,snapshot}=sixteenFixture(),w=snapshot.world;
  const contenders=['h','i','j'],members=engine.raidMemberIds(w.satellite).sort();
  const path={id:'h',tier:10,route:{kind:'qualify',won:6,need:16,leader:'a',members,contenders}};
  const ledger={attack_up:{h:150}};
  const qualification={accepted:true,samples:512,goal:100,seedStart:4096,
    checks:contenders.map(id=>({id,clears:id==='h'?[227,216]:[256,256]}))};
  const rateReview={path,qualification,ledger};
  const eligible=()=>rateContender(snapshot,path,qualification,ledger);
  const review=()=>reviewSolo(engine,{snapshot,samples:24,rateReview});
  const unit=w.units.h;
  w.itemInventory={crit_rate_up:158};
  assert.equal(eligible(),undefined);
  unit.permanentItemUses.attack_up=150;
  Object.assign(snapshot.stats.h,permanentStats(unit));
  const original=engine.estimateDpsByUnit;
  engine.estimateDpsByUnit=(...args)=>new Map([['a',1000*original(...args).get('a')],['h',1]]);
  snapshot.reference={damage:318000030,dps:{a:10600000,h:1}};
  engine.satelliteProgress=d=>({defeated:d>=100?10:0});
  engine.soloReach=(w,u)=>u.id==='a'?5000:120;
  engine.soloFight=(w,u,stats,seed)=>u.id!=='h' || u.permanentItemUses.crit_rate_up>=
    (seed.startsWith('preparation:')?300:200)?120:0;
  assert.equal(eligible(),'h');
  const before=structuredClone(snapshot);
  const result=await review();
  assert.deepEqual(result.training.cost,{rate:300,mult:0,attack:0,speed:0});
  assert.deepEqual(result.clears,[256,256]);
  assert.equal(result.training.picks[0].id,'h');
  assert.deepEqual(snapshot,before);
  qualification.checks[0].clears=[231,233];
  assert.equal(eligible(),undefined);
  qualification.checks[0].clears=[196,186];
  assert.equal(eligible(),undefined);
  qualification.checks[0].clears=[226,228];
  qualification.checks[1].clears=[205,206];
  assert.equal(eligible(),undefined);
  qualification.checks[1].clears=[256,256];
  ledger.crit_rate_up={a:3800};
  assert.equal((await review()).training,undefined);
  w.itemInventory.crit_rate_up=47;
  assert.equal(eligible(),undefined);
});

function twentyFixture() {
  const f=sixteenFixture(),{snapshot,engine}=f,w=snapshot.world;
  for(const id of 'qrst') {
    w.units[id]={...structuredClone(w.units.h),id,name:id};
    snapshot.stats[id]={...snapshot.stats.h};
    if(id!=='t') w.satellite.byUnit[id]={best:10};
  }
  for(const entry of Object.values(w.satellite.byUnit)) entry.equipped=17;
  w.satellite.raid.best=7;
  snapshot.reference={damage:327000,dps:{a:10900}};
  engine.satelliteDefinition().angels.push({order:18,total:180,members:20,damage:.9,rematch:true});
  const qualify=engine.commitSatelliteResult;
  engine.commitSatelliteResult=(w,...args)=>{
    const r=qualify(w,...args);
    if(r.qualified) r.equipped=17;
    return r;
  };
  engine.raidStageLimit=n=>n>=20?8:7;
  engine.commitRaidResult=(w,ids,damage,at,limit)=>{
    if(ids.length!==20 || damage!==180 || limit!==8) return;
    w.satellite.byUnit.a.equipped=18;
    return w.satellite.raid={best:8};
  };
  f.offers=[{name:'h',rate:500},{name:'i',mult:50},{name:'j',attack:50},{name:'t',rate:100}];
  return f;
}

test('audit the four missing members at tier eighteen on independent panels without authorizing training',async()=>{
  const {snapshot,engine,offers}=twentyFixture();
  for(let n=4;n>0;n--) {
    const prior=structuredClone(snapshot),control=await tenControl(engine,snapshot);
    assert.deepEqual([control.won,control.need,control.missing],[7,20,n]);
    const result=await auditTen(engine,control,offers.slice(0,n));
    assert.ok(result.passes);
    assert.equal(result.expected,result.primary);
    assert.equal(result.expected,result.independent);
    assert.ok(result.allies.every(x=>x.steps.every(y=>y.hits.length===4 && y.holdout.length===8)));
    assert.equal(tenTrainingPlan(snapshot,{...result,won:7,need:20,offers:offers.slice(0,n)}),undefined);
    assert.deepEqual(snapshot,prior);
    engine.commitSatelliteResult(snapshot.world,offers[n-1].name,120);
  }
  await assert.rejects(tenControl(engine,snapshot),/sixteen to nineteen/);
});

test('tier eighteen screening stops a failed step and still finds every failing ally',async()=>{
  const {engine,snapshot,offers}=twentyFixture(),control=await tenControl(engine,snapshot);
  const fight=engine.soloFight;
  const starts=[24000,58000,119000,150000,183000,213000];
  let rolls=0,misses=62;
  engine.soloFight=(w,u,s,seed,opt)=>{
    const i=Number(seed.split(':')[1]);
    const start=starts[['h','i','j','t'].indexOf(u.id)];
    rolls++;
    return i>=start && i<start+misses ? 0 : fight(w,u,s,seed,opt);
  };
  const short=await shortlistAuditor(engine,control)(offers);
  assert.equal(short.passes,false);
  assert.equal(short.reason,'qualification rate');
  assert.deepEqual(short.allies.map(a=>a.name),['h','i','j','t']);
  for(const [i,a] of short.allies.entries()) {
    for(const step of a.steps) {
      assert.equal(step.lower,962/1024);
      assert.equal(step.hits.length+(step.holdout?.length??0),2*(i+1));
    }
  }
  const reduced=rolls;
  rolls=0;
  const audit=await auditTen(engine,control,offers);
  assert.equal(audit.passes,false);
  assert.ok(rolls>reduced);
  assert.ok(audit.allies.every(a=>a.steps.every(t=>t.hits.length+t.holdout.length===12)));
  misses=0;
  const full=await auditTen(engine,control,offers);
  assert.equal(full.passes,true);
  assert.deepEqual(await shortlistAuditor(engine,control)(offers),full);
});

test('a lucky shortlist cannot mask one failed independent panel, including a prerequisite',async()=>{
  const {snapshot,engine,offers}=twentyFixture(),control=await tenControl(engine,snapshot);
  const fight=engine.soloFight;
  engine.soloFight=(w,u,s,seed,opt)=>{
    const i=Number(seed.split(':')[1]);
    return u.id==='h' && opt.goal===90 && i>=213000 && i<213062 ? 0 : fight(w,u,s,seed,opt);
  };
  const result=await auditTen(engine,control,offers);
  const step=result.allies[0].steps[0];
  assert.deepEqual([step.tier,step.primary,step.independent,step.lower],[9,1,962/1024,962/1024]);
  assert.ok(result.primary>result.independent && result.independent>.01);
  assert.equal(result.passes,false);
  engine.soloFight=(w,u,s,seed,opt)=>{
    const i=Number(seed.split(':')[1]);
    return u.id==='j' && i>=119000 && i<119060 ? 0 : fight(w,u,s,seed,opt);
  };
  const close=await auditTen(engine,control,offers.map(o=>o.name==='j'?{...o,attack:155}:o));
  assert.ok(close.primary>.01 && close.independent<.01);
  assert.ok(close.allies.every(x=>x.steps.every(y=>y.lower>=963/1024)));
  assert.equal(close.expected,close.independent);
  assert.equal(close.passes,false);
  await assert.rejects(auditTen(engine,control,offers.slice(0,3)));
  await assert.rejects(auditTen(engine,control,[...offers.slice(0,3),offers[0]]));
  delete snapshot.world.satellite.byUnit.q;
  await assert.rejects(tenControl(engine,snapshot),/sixteen to nineteen/);
});

test('four-ally rankings charge extra packs and reserve already paid slots only at the twenty-member gate',async()=>{
  const {engine,snapshot}=twentyFixture(),control=await tenControl(engine,snapshot);
  const groups=['h','i','j','t'].map(name=>[{name,rate:1100,attack:0,mult:0,loss:0}]);
  const rank=(spent={},c=control)=>rankTen(c,groups,.027,1,{crit_rate_up:spent});
  assert.equal(rank()[0].length,4);
  for (const patch of [{won:6},{need:16},{projectedSeven:true}])
    assert.throws(()=>rank({},{...control,...patch}),/missing count/);
  assert.equal(rank({a:600}).length,1);
  assert.deepEqual(rank({a:601}),[]);
  assert.deepEqual(rankTen(control,[groups[0],...groups.slice(0,3)],.027),[]);
  groups[0][0].loss=.008;
  groups[0].push({...groups[0][0],rate:1150,loss:0});
  control.snapshot.world.itemInventory={crit_rate_up:919};
  assert.equal(rank()[0][0].rate,1100);
  control.snapshot.world.itemInventory.crit_rate_up=5000;
  assert.equal(rank()[0][0].rate,1150);
  groups[0][1].rate=1700;
  assert.equal(rank()[0][0].rate,1100); // Six more doses even with full stock.
  const reduced=groups.map(([o],i)=>[{...o,rate:i?500:1100,loss:0}]);
  control.snapshot.world.units.h.permanentItemUses.crit_rate_up=1401;
  const paid=n=>rankTen(control,reduced,.027,1,{crit_rate_up:{h:n}});
  assert.equal(paid(1400).length,1);
  assert.deepEqual(paid(1401),[]);
  const f=sixteenFixture(),lower=await tenControl(f.engine,f.snapshot);
  assert.deepEqual(rankTen(lower,groups.slice(1),.027,1,{crit_rate_up:{a:701}}),[]);
});

test('only retry an uncertain twenty-member ally when modest extra multiplier saves real packs',async()=>{
  const {engine,snapshot}=twentyFixture(),control=await tenControl(engine,snapshot);
  control.snapshot.world.itemInventory={attack_up:0,crit_mult_up:0,crit_rate_up:1341};
  const offers=[['h',150,180,0],['i',75,120,0],['j',2300,0,25],['t',2350,0,0]]
    .map(([name,rate,attack,mult])=>({name,rate,attack,mult,speed:0}));
  const best={passes:true,offers,cost:{mult:25,attack:300,rate:4875},allies:offers.map(({name})=>({
    name,steps:[{lower:1},{lower:name==='j'?967/1024:1}] }))};
  const prior=structuredClone(best);
  const trade={...offers[2],rate:2100,mult:40,loss:1/32};
  const run=(diff={},spent={},state=control,pick=best)=>twentyExchange(state,pick,spent,(u,o)=>{
    assert.equal(u.name,'j');
    assert.deepEqual(o,offers[2]);
    return [{...trade,...diff}];
  });
  const changed=run();
  assert.deepEqual(changed,offers.map((o,i)=>i===2?{...o,rate:2100,mult:40}:o));
  assert.deepEqual([tenTiming(control,offers).refills,tenTiming(control,changed).refills],[71,67]);
  assert.deepEqual(best,prior);
  for(const diff of [{attack:10},{speed:1},{mult:46},{rate:2250},{rate:-1},{rate:1.5},
      {loss:2/32},{loss:NaN},{name:'h'},{weapon:{}},{outfit:[]}]) assert.equal(run(diff),undefined);
  assert.equal(run({},{},{...control,won:6}),undefined);
  assert.equal(run({},{},{...control,need:16}),undefined);
  assert.equal(run({},{},control,{...best,passes:false}),undefined);
  assert.equal(run({},{crit_mult_up:{a:111}}),undefined);
  assert.deepEqual(run({},{crit_mult_up:{a:110}}),changed);
  control.snapshot.world.itemInventory.crit_rate_up=4800;
  assert.equal(run(),undefined);
  control.snapshot.world.itemInventory.crit_rate_up=1341;
  best.allies[2].steps[1].lower=1;
  assert.equal(run(),undefined);
});

test('the tier eighteen search prices all four owners before choosing on a detached snapshot',async()=>{
  const {engine,snapshot}=twentyFixture(),prior=structuredClone(snapshot);
  const result=await searchTen(engine,await tenControl(engine,snapshot));
  assert.equal(result.candidates,4);
  assert.equal(result.best.offers.length,4);
  assert.ok(result.best.passes && result.best.independent>=.01);
  assert.deepEqual(snapshot,prior);
});

function twentyGearFixture() {
  const f=twentyFixture(),{snapshot,engine}=f;
  const item=(slot,instanceId)=>({instanceId,ownerUnitId:'j',slot,quality:6});
  const owner={equipped:{weapon:'old',jewel:'oldgem'},items:[item('weapon','old'),item('jewel','oldgem')]};
  snapshot.world.equipment={byUnit:{j:owner}};
  snapshot.pool={j:[item('weapon','fresh'),item('jewel','gem')]};
  const reach=engine.soloReach,estimate=engine.estimateDpsByUnit;
  const index=w=>Number(w.equipment.byUnit.j.equipped.weapon==='fresh')+
    2*Number(w.equipment.byUnit.j.equipped.jewel==='gem');
  f.reach=[20,55,30,120];
  f.dps=[10,20,9,40];
  engine.soloReach=(w,u)=>u.id==='j'?f.reach[index(w)]:reach(w,u);
  engine.soloFight=(w,u)=>engine.soloReach(w,u);
  engine.estimateDpsByUnit=(w,...args)=>new Map([
    ['a',estimate(w,...args).get('a')*1e6],['j',f.dps[index(w)]]]);
  snapshot.reference={damage:327000000300,dps:{a:10900000000,j:10}};
  return f;
}

test('tier eighteen can discover two sequential Q6 changes without counting either as worn',async()=>{
  const {engine,snapshot}=twentyGearFixture(),prior=structuredClone(snapshot);
  const c=await tenControl(engine,snapshot);
  assert.equal((await searchTen(engine,c)).best,undefined);
  const result=await scoutRematch(engine,c,{},4);
  assert.ok(result.best?.passes);
  assert.deepEqual(result.best.fittings.map(x=>[x.change.slot,x.original,x.predicted]),
    [['weapon',20,55],['jewel',55,120]]);
  assert.equal(result.best.base,result.best.fittings[1].after);
  assert.equal(tenTargets(c,result.best),undefined);
  const targets=weaponRoute(c,result.best);
  assert.equal(targets.won,7);
  assert.equal(targets.weapons.filter(q=>q.outfit).length,1);
  assert.deepEqual(c.snapshot,prior);
  assert.deepEqual(snapshot,prior);
});

test('a stronger solo jewel losing ordinary damage leaves a qualifying weapon as fallback',async()=>{
  const f=twentyGearFixture(),{engine,snapshot}=f;
  f.reach=[20,115,25,120];
  f.dps=[10,20,12,19];
  const ctrl=await tenControl(engine,snapshot);
  const result=await scoutRematch(engine,ctrl,{},4);
  assert.deepEqual(result.best.fittings.map(q=>q.change.slot),['weapon']);
  f.dps[1]=9;
  assert.equal((await scoutRematch(engine,ctrl,{},4)).best,undefined);
});

test('skip a tier eighteen pair on a locked, ambiguous, pending or lower quality jewel',async()=>{
  const {engine,snapshot}=twentyGearFixture();
  const run=s=>scoutRematch(engine,s,{},4);
  for(const side of ['worn','pool']) for(const patch of [{locked:true},{quality:5},{quality:7},
      {slot:'weapon'},{ownerUnitId:'i'},{autoSalvage:true},{legacy:true},{reforge:{pending:true}}]){
    const c=await tenControl(engine,snapshot),s=c.snapshot;
    Object.assign(side==='pool'?s.pool.j[1]:s.world.equipment.byUnit.j.items[1],patch);
    assert.equal((await run(c)).best,undefined);
  }
  for(const change of [s=>s.pool.j.push({...s.pool.j[1]}),s=>s.world.equipment.byUnit.j.pending=true]) {
    const c=await tenControl(engine,snapshot);
    change(c.snapshot);
    assert.equal((await run(c)).best,undefined);
  }
});

test('a twenty-member scout reprices a proposed loadout only without blocking surplus or authorizing doses',async t=>{
  let now=1000;
  t.mock.method(Date,'now',()=>now);
  const {snapshot,engine}=twentyGearFixture(),ctrl=await tenControl(engine,snapshot,{samples:24});
  const result=await scoutRematch(engine,ctrl),targets=weaponRoute(ctrl,result.best);
  const child=Object.assign(new EventEmitter(),{send(){},kill(){}});
  const scout=new TenScout(()=>child);
  const s={epoch:8,mode:'normal',view:'home',rateCapped:'a',items:{attack_up:50,crit_rate_up:500}};
  const request=spent=>scout.request(snapshot,24,s,now,()=>{},spent);
  scout.observe(s,now);
  request();
  assert.equal(scout.rateWait(s,now),0);
  now=60000;
  child.emit('message',{targets});
  assert.equal(scout.observe(s,now),true);
  assert.equal(request(),targets);
  assert.equal(scout.powerWait(s,now),undefined);
  assert.equal(remainingTen(snapshot,targets),undefined);
  const data={snapshot,watch:[],samples:24,reserveRate:true,targets};
  assert.equal(soloReviewBudget(data),45000);
  assert.equal(soloReviewBudget({...data,targets:null}),15000);
  const r=await reviewSolo(engine,data);
  assert.equal(r.gear.name,'j');
  assert.equal(r.gear.change.slot,'weapon');
  assert.equal(r.gear.rematch.expected,result.best.expected);
  assert.equal(r.training,undefined);
  assert.equal(r.tenQuote,undefined);
  assert.equal(request({crit_rate_up:{j:1}}),undefined);
  assert.equal(scout.targets,undefined);
});

test('reject the whole proposed outfit if the second change, stage or cost no longer matches',async()=>{
  const {snapshot,engine}=twentyGearFixture(),ctrl=await tenControl(engine,snapshot,{samples:24});
  const result=await scoutRematch(engine,ctrl),targets=weaponRoute(ctrl,result.best);
  for(const fault of ['slot','duplicate','missing','locked','ambiguous','manual','quality','old','price','owner']){
    const s=structuredClone(snapshot),t=structuredClone(targets),row=t.weapons.find(q=>q.outfit);
    if(fault==='slot') row.outfit[1].slot='other';
    if(fault==='duplicate') row.outfit.push(row.outfit[0]);
    if(fault==='missing') s.pool.j.pop();
    if(fault==='locked') s.pool.j[1].locked=true;
    if(fault==='ambiguous') s.pool.j.push(s.pool.j[1]);
    if(fault==='manual') s.world.equipment.byUnit.j.equipped.jewel='other';
    if(fault==='quality') s.pool.j[1].quality=5;
    if(fault==='old') t.won=6;
    if(fault==='price') row.rate=2501;
    if(fault==='owner') row.outfit[1].unitId='h';
    assert.equal(await reviewWeapons(engine,s,24,t),undefined,fault);
  }
});

test('parallel tier eighteen seed blocks must match complete serial qualifications in committed order',async()=>{
  const {engine,snapshot,offers}=twentyFixture(),control=await tenControl(engine,snapshot);
  const serial=await auditTen(engine,control,offers);
  let active=0,peak=0,step;
  const seeds=[];
  const raidBlock=async({world,id,stats,goal,seed})=>{
    const key=JSON.stringify([id,goal,world.satellite]);
    if (!active) step=key;
    assert.equal(key,step);
    active++;
    peak=Math.max(peak,active);
    seeds.push(seed);
    await new Promise(resolve=>setImmediate(resolve));
    const result=qualificationScores(engine,world,world.units[id],stats,goal,seed,2048);
    active--;
    return {seed,result};
  };
  const parallel=await auditTen({...engine,raidBlock},control,offers);
  assert.deepEqual(parallel,serial);
  assert.equal(peak,6);
  assert.deepEqual(seeds,serial.allies.flatMap(x=>x.steps.flatMap(()=>[24000,58000,119000,150000,183000,213000])));
  for (const fault of [q=>q.seed++,q=>q.result.native++,q=>q.result.n--,q=>q.result.hits.pop(),
      q=>q.result.hits[0]=1025,q=>delete q.result.hits[0],q=>q.result=undefined]) {
    const bad=async args=>{
      const q=await raidBlock(args);
      if (args.seed===213000) fault(q);
      return q;
    };
    await assert.rejects(auditTen({...engine,raidBlock:bad},control,offers),/Invalid raid qualification block/);
  }
});

test('cooperative reload keeps only confirmed cumulative goals for a fresh twenty-member audit',async()=>{
  const {engine,snapshot,offers}=twentyFixture(),control=await tenControl(engine,snapshot);
  const t=tenTargets(control,{...await auditTen(engine,control,offers),offers});
  const s={mode:'normal',view:'home',epoch:6,raidBest:7,rateCapped:t.lead,items:{crit_rate_up:900}};
  const next=1200000;
  const source=Object.assign(new TenScout(),{targets:t,epoch:6,next,lead:t.lead});
  assert.equal(source.handoff(s,321,1000),undefined);
  source.reviewed(t,{passes:true});
  const raidGoals=source.handoff(s,321,1000);
  const past=[{event:'maintenance',raidGoals},{event:'stopped'}];
  assert.deepEqual(Object.keys(raidGoals).sort(),['at','epoch','lead','owners','pid','until']);
  const resume=(state=s,pid=321,now=5000,history=past)=>{
    const worker=new TenScout(()=>assert.fail('unexpected full search'));
    worker.resume(state,pid,now,structuredClone(history));
    return worker;
  };
  const scout=resume(),logs=[];
  const request=(r,now=6000)=>r.request(snapshot,40,s,now,e=>logs.push(e),{});
  assert.equal(scout.targets,undefined);
  assert.equal(scout.next,0);
  const pending=request(scout);
  assert.deepEqual(pending,t);
  assert.equal(logs[0].event,'raid-search-resumed');
  assert.equal(scout.rateWait(s,6000),0);
  assert.equal(scout.handoff(s,321,6000),undefined);
  assert.equal(scout.next,66000);
  const quote=await repriceTen(engine,snapshot,40,pending);
  assert.equal(quote.passes,true);
  scout.reviewed(pending,quote);
  assert.equal(scout.next,next);
  assert.equal(scout.handoff(s,321,9000).until,next);
  const bad=resume();
  bad.reviewed(request(bad),{passes:false});
  assert.equal(bad.targets,undefined);
  assert.equal(bad.next,0);
  assert.equal(bad.observe(s,7000),true);
  const lost=resume();
  lost.observe({...s,focused:true},5200);
  assert.equal(lost.savedRoute,undefined);
  for(const args of [[{...s,focused:true}],[{...s,epoch:7}],[{...s,raidBest:6}],[s,123],
      [s,321,999],[s,321,91000],[s,321,5000,[...past,{event:'attached'}]],
      [s,321,5000,[{event:'maintenance',raidGoals:{...raidGoals,owners:[t.owners[0],t.owners[0]]}}]]])
    assert.equal(resume(...args).savedRoute,undefined);
});

test('a full failed twenty-member panel retires the stale route and bounds repeated searches',async()=>{
  const {engine,snapshot,offers}=twentyFixture(),control=await tenControl(engine,snapshot);
  const t=tenTargets(control,{...await auditTen(engine,control,offers),offers});
  const s={mode:'normal',view:'home',epoch:6,raidBest:7,rateCapped:t.lead,items:{crit_rate_up:900}};
  const q=await repriceTen(engine,snapshot,40,t),step=q.allies[0].steps.at(-1);
  q.passes=false;
  q.expected=-.001;
  step.holdout[6]=453;
  step.lower=453/1024;
  const start=()=>Object.assign(new TenScout(),{targets:t,epoch:6,next:1300000,lead:t.lead,confirmed:t});
  for(const edit of [v=>v.won=6,v=>v.need=16,v=>v.passes=true,v=>delete v.expected,
    v=>v.allies[0].name='absent',v=>v.allies[0].steps.at(-1).holdout.pop(),
    v=>v.allies[0].steps.at(-1).hits.pop(),v=>v.allies[0].steps.at(-1).lower=1,
    v=>{const r=v.allies[0].steps.at(-1);r.holdout[6]=963;r.lower=963/1024}]) {
    const other=structuredClone(q),worker=start();
    edit(other);
    assert.equal(worker.reviewed(t,other,1000),undefined);
    assert.equal(worker.targets,t);
    assert.equal(worker.next,1300000);
  }
  const scout=start();
  assert.equal(scout.reviewed(structuredClone(t),q,1000),undefined);
  assert.deepEqual(scout.reviewed(t,q,1000),{name:q.allies[0].name,tier:10,worst:453,delay:0});
  assert.equal(scout.targets,undefined);
  assert.equal(scout.handoff(s,123,2000),undefined);
  assert.equal(scout.observe(s,2000),true);
  assert.equal(scout.observe(s,3000),undefined);
  scout.targets=t;
  assert.equal(scout.reviewed(t,q,91000).delay,210000);
  assert.equal(scout.observe(s,300999),undefined);
  assert.equal(scout.observe(s,301000),true);
  assert.equal(scout.targets,undefined);
});

test('an equipment regression can retire a late well quote only on a complete matching failure',()=>{
  for (const [won,need] of [[8,25],[9,30]]) {
    const t={won,lead:'a',owners:[{name:'b',id:'b'}]};
    const step={tier:10,hits:[1024,1024,1024,1024],holdout:[1024,1024,278,1024,1024,1024,1024,1024],
      lower:278/1024,native:652319388};
    const q={won,need,expansion:true,passes:false,expected:-.00527,allies:[{name:'b',steps:[step]}]};
    const scout=Object.assign(new TenScout(),{targets:t,epoch:6,next:1800000,lead:t.lead,confirmed:t});
    for (const change of [v=>v.expansion=false,v=>v.need=20,v=>v.won=7,v=>v.passes=true,
        v=>v.allies[0].name='c',v=>v.allies[0].steps[0].holdout.pop(),v=>v.allies[0].steps[0].lower=.99]) {
      const other=structuredClone(q);
      change(other);
      assert.equal(scout.reviewed(t,other,1000),undefined);
      assert.equal(scout.targets,t);
    }
    const s={epoch:6,mode:'normal',view:'home'};
    assert.deepEqual(scout.reviewed(t,q,1000),{name:'b',tier:10,worst:278,delay:0});
    assert.equal(scout.targets,undefined);
    assert.equal(scout.confirmed,undefined);
    assert.equal(scout.observe(s,2000),true);
    scout.targets=t;
    assert.equal(scout.reviewed(t,q,31000).delay,270000);
    assert.equal(scout.observe(s,300999),undefined);
    assert.equal(scout.observe(s,301000),true);
  }
});

test('a rate-only live review retains the raw preparation panels and skips only an identical carry replay',async()=>{
  const {engine,snapshot,offers}=twentyFixture();
  const original=engine.estimateDpsByUnit,calls=[];
  engine.estimateDpsByUnit=(w,...args)=>{
    calls.push(w.satellite.raid.best);
    return original(w,...args);
  };
  const control=await tenControl(engine,snapshot);
  const blocks=[];
  const raidBlock=async({world,id,stats,goal,seed})=>{
    blocks.push({id,goal,seed,rate:stats.critRate});
    const result=qualificationScores(engine,world,world.units[id],stats,goal,seed,2048);
    return {seed,result};
  };
  const rate=offers.map(({name})=>({name,rate:50,mult:0,attack:0,speed:0}));
  const reference=await auditTen(engine,control,rate);
  const targets=tenTargets(control,{...reference,offers:rate});
  const data={snapshot,watch:[],samples:40,training:true,targets};
  assert.ok(targets);
  const serial=await reviewSolo(engine,data);
  assert.ok(serial.training?.preparation);
  calls.length=0;
  const parallel=await reviewSolo({...engine,raidBlock},data);
  assert.deepEqual(parallel,serial);
  assert.deepEqual(calls,[7,8]);
  const prep=blocks.slice(-6);
  assert.deepEqual(prep.map(b=>b.seed),[24000,58000,119000,150000,183000,213000]);
  assert.ok(prep.every(b=>b.id===serial.training.preparation.id && b.goal===90 && b.rate===20));
  assert.ok(blocks.slice(0,-6).every(b=>b.rate===21));
  calls.length=0;
  await auditTen({...engine,raidBlock},control,offers);
  assert.deepEqual(calls,[7,8]);
  const stale=structuredClone(snapshot);
  stale.reference.damage++;
  await assert.rejects(reviewSolo({...engine,raidBlock},{...data,snapshot:stale}),/matched late raid/);
  const invalid=async args=>{
    const reply=await raidBlock(args);
    if (args.stats.critRate===20 && args.seed===213000) reply.result.n--;
    return reply;
  };
  await assert.rejects(reviewSolo({...engine,raidBlock:invalid},data),/Invalid raid qualification block/);
});

test('late mixed well trim replays both promotions on a detached copy and backs off on misses',()=>{
  for (const [won,need] of [[8,25],[9,30]]) {
    const {engine,snapshot}=fixture(),w=snapshot.world;
    w.satellite.raid.best=won;
    w.itemInventory={crit_rate_up:2500};
    const c={snapshot,won,need,expansion:true,missing:2};
    const offers=[{name:'i',attack:100,rate:1100},{name:'h',mult:25,rate:2000}];
    const allies=offers.map(({name})=>({name,steps:[{tier:9,lower:1},{tier:10,lower:982/1024}]}));
    const report={passes:true,expansion:true,cost:{rate:3100},offers,allies};
    const prior=structuredClone({snapshot,report});
    let fights=0;
    engine.soloFight=(world,u,s,seed,{goal})=>{
      fights++;
      assert.equal(u.id,'h');
      assert.equal(s.critMult,3.25);
      if (goal===90) return seed==='preparation:472047' && s.critRate===58.5 ? 0 : 95;
      assert.equal(world.satellite.byUnit.h.equipped,9);
      return s.critRate===59 && Number(seed.slice(12))>=471986 ? 0 : 110;
    };
    const trim=trimWellPair(engine,c,report);
    assert.deepEqual(trim,{name:'h',before:2000,after:1975,offers:[offers[0],{...offers[1],rate:1975}]});
    assert.equal(fights,5*12288);
    assert.deepEqual({snapshot,report},prior);
    engine.soloReach=()=>120;
    assert.equal(trimWellPair(engine,c,report),undefined);
    assert.equal(fights,5*12288);
  }
});

test('mixed refinement needs a funded path short of chance, two native steps and one matching owner',()=>{
  const {engine,snapshot}=fixture(),w=snapshot.world;
  w.satellite.raid.best=8;
  w.itemInventory={crit_rate_up:100};
  const c={snapshot,won:8,need:25,expansion:true,missing:1};
  const o={name:'h',rate:2000,attack:150},a={name:'h',steps:[{tier:9,lower:1},{tier:10,lower:963/1024}]};
  const r={passes:true,expansion:true,cost:{rate:2000},offers:[o],allies:[a]};
  assert.equal(trimWellPair(engine,c,r).after,1925);
  engine.soloReach=()=>assert.fail('ineligible refinement');
  for (const changes of [{projectedSeven:true},{missing:2},{won:7,need:20},{expansion:false}])
    assert.equal(trimWellPair(engine,{...c,...changes},r),undefined);
  for (const changes of [{passes:false},{cost:{rate:100}},{allies:[{...a,name:'i'}]},
    {allies:[{...a,steps:[a.steps[1]]}]},{allies:[{...a,steps:[{tier:9,lower:.99},a.steps[1]]}]},
    ...[{outfit:{}},{weapon:{}},{rate:75},{attack:0},{speed:1}].map(change=>({offers:[{...o,...change}]}))])
    assert.equal(trimWellPair(engine,c,{...r,...changes}),undefined);
  w.satellite.byUnit.h={best:9,equipped:9};
  assert.equal(trimWellPair(engine,c,r),undefined);
  delete w.satellite.byUnit.h;
  w.units.i.name='h';
  assert.equal(trimWellPair(engine,c,r),undefined);
});

test('reprice one near miss above the failed chance, with both promotions and the existing ledger',()=>{
  const {engine,snapshot}=fixture(),w=snapshot.world;
  w.satellite.raid.best=8;
  w.itemInventory={crit_rate_up:50,attack_up:0,crit_mult_up:0};
  const c={snapshot,won:8,need:25,expansion:true,missing:1};
  const old={name:'h',rate:1100,attack:100,mult:0,speed:0};
  const best={passes:true,expansion:true,offers:[old],cost:{rate:1100,attack:100}};
  const timing=tenTiming(c,best.offers);
  const near=(rate=700,attack=125,lower=956/1024)=>({
    passes:false,offers:[{...old,rate,attack}],
    allies:[{name:'h',steps:[{tier:9,lower:1},{tier:10,lower}]}]
  });
  const failed=near(),result={best,timing,results:[near(600,125,922/1024),failed,best]};
  const prior=structuredClone({c,result});
  const pick=repairWellPair(engine,c,result,{attack_up:{a:175}});
  assert.deepEqual(pick,{name:'h',before:1100,after:800,extraAttack:25,
    offers:[{...old,attack:125,rate:800}]});
  assert.deepEqual({c,result},prior);
  assert.equal(repairWellPair(engine,c,{...result,results:[near(700,100)]}).extraAttack,0);
  assert.equal(repairWellPair(engine,c,result,{attack_up:{a:176}}),undefined);
  assert.equal(repairWellPair(engine,c,{...result,timing:{wellMinutes:0,windows:1}}),undefined);
  assert.equal(repairWellPair(engine,{...c,projectedSeven:true},result),undefined);
  for(const bad of [near(900,150),near(1000),near(700,125,963/1024),near(600,125,922/1024),
    {...failed,passes:true},{...failed,offers:[{...failed.offers[0],outfit:[]}]},
    {...failed,offers:[{...failed.offers[0],name:'i'}]}])
    assert.equal(repairWellPair(engine,c,{...result,results:[bad]}),undefined);
  engine.soloFight=()=>92;
  assert.equal(repairWellPair(engine,c,result),undefined);
  engine.soloReach=()=>102;
  engine.soloFight=()=>102;
  assert.equal(repairWellPair(engine,c,result),undefined);
});

test('five additional well allies are priced only on detached copies at both final gates',async()=>{
  for (const [won,need] of [[8,25],[9,30]]) {
    const {engine,snapshot}=twentyFixture(),w=snapshot.world;
    w.satellite.raid.best=won;
    for (const u of Object.values(w.units)) w.satellite.byUnit[u.id]={best:10,equipped:10+won};
    const offers=[];
    for(let i=20;i<need;i++) {
      const id='added'+i;
      w.units[id]={...structuredClone(w.units.h),id,name:id,position:i};
      snapshot.stats[id]={...snapshot.stats.h};
      if(i<need-5) w.satellite.byUnit[id]={best:10,equipped:10+won};
      else offers.push({name:id,rate:800,attack:0,mult:0,speed:0,loss:0});
    }
    const dps=10000+300*(won-4);
    snapshot.reference={damage:dps*30,dps:{a:dps}};
    w.itemInventory={crit_rate_up:2493,attack_up:0,crit_mult_up:0};
    engine.satelliteDefinition().angels.push({order:19,total:190,members:25,damage:.95,rematch:true},
      {order:20,total:200,members:30,damage:1,rematch:true});
    const qualify=engine.commitSatelliteResult;
    engine.commitSatelliteResult=(world,...args)=>{
      const result=qualify(world,...args);
      if (result.qualified) result.equipped=10+won;
      return result;
    };
    engine.raidStageLimit=n=>n===need?won+1:won;
    engine.commitRaidResult=(world,ids,damage,at,limit)=>{
      if(ids.length!==need || damage!==(11+won)*10 || limit!==won+1) return;
      world.satellite.byUnit.a.equipped=11+won;
      return world.satellite.raid={best:limit};
    };
    const prior=structuredClone(snapshot);
    await assert.rejects(tenControl(engine,snapshot),/matched late/);
    const c=await tenControl(engine,snapshot,{expansion:true});
    assert.deepEqual([c.won,c.need,c.missing],[won,need,5]);
    const list=rankTen(c,offers.map(o=>[o]),.025);
    assert.equal(list.length,1);
    const timing=tenTiming(c,list[0]);
    assert.equal(timing.shortfall,1507);
    assert.equal(timing.wellMinutes,Math.ceil(1507*1440/2775));
    assert.equal(timing.refills,undefined);
    const report=await auditTen(engine,c,list[0]);
    assert.ok(report.passes && report.expansion && report.independent>=.01);
    assert.ok(report.allies.every(q=>q.steps.every(t=>t.holdout.length===8 && t.hits.length===4)));
    assert.equal(tenTrainingPlan(snapshot,{...report,won,need,offers}),undefined);
    assert.deepEqual(snapshot,prior);
    await assert.rejects(auditTen(engine,{...c,expansion:false},offers),/missing members/);
    await assert.rejects(auditTen(engine,c,offers.slice(1)),/missing members/);
    await assert.rejects(auditTen(engine,c,[...offers.slice(1),offers[1]]),/duplicate/);
    const stage=engine.satelliteDefinition().angels[won+10];
    stage.members--;
    await assert.rejects(tenControl(engine,snapshot,{expansion:true}),/missing allies/);
  }
});

test('free late well solos reprice each tier and require all twelve blocks without dosing',async()=>{
  for (const [won,need] of [[8,25],[9,30]]) {
    const {engine,snapshot}=twentyFixture(),w=snapshot.world,by=w.satellite.byUnit;
    w.satellite.raid.best=won;
    for (const id of [...Object.keys(w.units),...'uvwxy'.slice(0,need-25)]) {
      w.units[id]??={...structuredClone(w.units.h),id,name:id};
      snapshot.stats[id]??={...snapshot.stats.h};
      by[id]={best:10,equipped:10+won};
    }
    w.units.z={...structuredClone(w.units.h),id:'z',name:'z'};
    snapshot.stats.z={...snapshot.stats.h};
    const dps=10000+300*(won-4);
    snapshot.reference={damage:dps*30,dps:{a:dps}};
    const {angels}=engine.satelliteDefinition();
    angels.push({order:19,total:190,members:25,damage:.95,rematch:true},
      {order:20,total:200,members:30,damage:1,rematch:true});
    angels.forEach((a,i)=>a.unitId='angel'+i);
    const angel=n=>angels[n-1],quote=id=>engine.soloReach(w,w.units[id]);
    const qualify=engine.commitSatelliteResult;
    engine.commitSatelliteResult=(world,...args)=>{
      const result=qualify(world,...args);
      if (result.qualified) result.equipped=10+won;
      return result;
    };
    const prior=structuredClone(snapshot);
    const args={snapshot,watch:[],samples:24,free:true};
    const get=async()=>(await reviewSolo(engine,args)).admission;
    const p=await get();
    assert.equal(p.tier,9);
    assert.equal(p.id,'z');
    assert.equal(p.route.members.length,need-5);
    assert.equal(p.route.gain,undefined);
    assert.deepEqual(snapshot,prior);
    const valid=(q=p,price=quote)=>freeAdmissionReady(q,w,angel,price);
    assert.ok(valid());
    assert.equal(valid(p,id=>quote(id)+1),false);
    assert.equal(valid(p,id=>id==='a'?400:quote(id)),false);
    for (const f of [q=>q.ten.hits.pop(),q=>q.ten.hits[11]=962,q=>q.prep.hits[8]=1023,
      q=>q.route.members.pop(),q=>q.rank++,q=>q.route.won++,q=>q.route.upside+=.01,q=>q.tier=10]) {
      const q=structuredClone(p); f(q);assert.equal(valid(q),false);
    }
    by.z={best:9,equipped:0};
    assert.ok(!valid() && !await get());
    by.z.equipped=9;
    assert.equal(valid(),false);
    const ten=await get();
    assert.equal(ten.tier,10);
    assert.ok(!ten.prep && valid(ten));
    const fight=engine.soloFight;
    engine.soloFight=(w,u,s,seed,opt)=>Number(seed.split(':')[1])>=214000?0:fight(w,u,s,seed,opt);
    assert.equal(await get(),undefined);
    snapshot.reference.damage++;
    await assert.rejects(get,/matched late/);
  }
});

test('late well gear competes with a viable worn route on the same clock, offline only',async()=>{
  for (const [won,need] of [[8,25],[9,30]]) {
    const f=twentyGearFixture(),{engine,snapshot}=f,w=snapshot.world;
    const by=w.satellite.byUnit;
    w.satellite.raid.best=won;
    for (const id of Object.keys(w.units)) by[id]={best:10,equipped:10+won};
    delete by.j;
    for(let i=20;i<need;i++) {
      const id='extra'+i;
      w.units[id]={...structuredClone(w.units.h),id,name:id,position:i};
      snapshot.stats[id]={...snapshot.stats.h};
      by[id]={best:10,equipped:10+won};
    }
    const dps=(10000+300*(won-4))*1e6;
    snapshot.reference={damage:(dps+10)*30,dps:{a:dps,j:10}};
    w.itemInventory={crit_rate_up:0,attack_up:0,crit_mult_up:0};
    engine.satelliteDefinition().angels.push({order:19,total:190,members:25,damage:.95,rematch:true},
      {order:20,total:200,members:30,damage:1,rematch:true});
    const qualify=engine.commitSatelliteResult,reach=engine.soloReach;
    engine.soloReach=(world,u,stats)=>u.id==='j' && stats.critRate>=36?120:reach(world,u,stats);
    engine.soloFight=(world,u,stats)=>engine.soloReach(world,u,stats);
    engine.commitSatelliteResult=(world,...args)=>{
      const r=qualify(world,...args);
      if (r.qualified) r.equipped=10+won;
      return r;
    };
    engine.raidStageLimit=n=>n===need?won+1:won;
    engine.commitRaidResult=(world,ids,damage,at,limit)=>{
      if(ids.length!==need || damage!==(11+won)*10 || limit!==won+1) return;
      world.satellite.byUnit.a.equipped=11+won;
      return world.satellite.raid={best:limit};
    };
    const prior=structuredClone(snapshot);
    const c=await tenControl(engine,snapshot,{expansion:true});
    const r=await scoutRematch(engine,c,{},3);
    assert.ok(r.results.some(x=>x.passes && !x.fittings && x.cost.rate>0));
    assert.equal(r.best.cost.rate,0);
    assert.deepEqual(r.best.fittings.map(x=>x.change.slot),['weapon','jewel']);
    assert.equal(r.timing.wellMinutes,0);
    assert.equal(weaponRoute(c,r.best),undefined);
    assert.equal(tenTargets(c,r.best),undefined);
    assert.deepEqual(snapshot,prior);
    f.dps[1]=9;
    const kept=await scoutRematch(engine,c,{},3);
    assert.ok(kept.best.passes && !kept.best.fittings && kept.best.cost.rate>0);
    assert.deepEqual(snapshot,prior);
    // A direct ninth-tier owner needs 144 bottles. A single unseen
    // loss must retain the original offer even when the ordinary audit passes.
    by.j={best:9,equipped:9};
    snapshot.pool.j=[];
    engine.soloReach=(world,u,stats)=>u.id==='j'?(stats.critRate>=22.88?120:95):reach(world,u,stats);
    const direct=await tenControl(engine,snapshot,{expansion:true});
    const tuned=await scoutRematch(engine,direct,{},3);
    assert.deepEqual(tuned.saving,{name:'j',before:200,after:144});
    assert.equal(tuned.best.cost.rate,144);
    assert.equal(tuned.timing.wellMinutes,75);
    const targets=tenTargets(direct,tuned.best);
    const {training:plan}=await reviewSolo(engine,{snapshot,watch:[],samples:24,targets,training:true});
    assert.equal(plan.need,need);
    const proof={plan,formation:'row',equipped:'gear',progress:'stats',epoch:3,at:100,revision:2,star:4};
    const s={formation:'row',equipped:'gear',progress:'stats',epoch:3,collection:{revision:2,starRevision:4},
      mode:'normal',phase:'result',view:'home',fever:{charge:700},resultLeft:8,rateCapped:'a',surplusCarry:'a',
      raidBest:won,well:{},stage20Pack:false,supply20:false,ranks:{a:1,j:1},items:{crit_rate_up:2500,attack_up:50}};
    const live={state:w,stats:permanentStats,price:engine.soloReach,angel:n=>engine.satelliteDefinition().angels[n-1]};
    engine.satelliteDefinition().angels.forEach((a,i)=>a.unitId='angel'+i);
    const get=(diff={},spent={})=>tenTrainingDose(proof,{...s,...diff},'crit_rate_up',1000,spent,{},live);
    assert.equal(get()?.amount,144);
    assert.deepEqual(trainingPlan(proof,s,'crit_rate_up',1000),get());
    assert.equal(trainingPlan(proof,s,'attack_up',1000),undefined);
    for(const patch of [{epoch:4},{paused:true},{focused:true},{raidBest:won-1},{well:undefined},
        {supply20:true},{surplusCarry:'j'},{items:{crit_rate_up:143}},{fever:{charge:1650}},{resultLeft:3}])
      assert.equal(get(patch),undefined);
    const saved={};
    noteTraining(saved,get());
    assert.equal(trainingPlan(proof,s,'crit_rate_up',1000,saved.raidSpend),undefined);
    by.j.equipped=8;
    assert.equal(get(),undefined);
    by.j.equipped=9;
    const q=plan.picks[0];
    q.steps[0].holdout[6]--;
    assert.equal(get(),undefined);
    const fight=engine.soloFight;
    for (const bad of ['preparation:470000','preparation:213000']) {
      engine.soloFight=(world,u,stats,seed)=>seed===bad && stats.critRate<24?0:fight(world,u,stats);
      const failed=await scoutRematch(engine,direct,{},3);
      assert.equal(failed.saving,undefined);
      assert.equal(failed.best.cost.rate,200);
    }
    assert.equal(snapshot.world.units.j.permanentItemUses.crit_rate_up,0);
  }
});

test('detached final well searches reserve no stock and die on takeover or a six-minute timeout',()=>{
  for (const won of [8,9]) {
    const state={epoch:2,mode:'normal',view:'home',rateCapped:'a',raidBest:won};
    const {snapshot}=twentyFixture();
    snapshot.world.satellite.raid.best=won;
    const setup=()=>{
      const child=new EventEmitter(),events=[];
      child.send=data=>{assert.equal(data.snapshot,snapshot);};
      child.kill=()=>child.killed=true;
      const scout=new TenScout(()=>child);
      scout.observe(state,0);
      scout.request(snapshot,24,state,1000,e=>events.push(e));
      assert.equal(scout.child,child);
      assert.equal(scout.rateWait(state,1100),0);
      return {child,scout,events};
    };
    const a=setup();
    a.scout.observe(state,360999);
    assert.equal(a.scout.child,a.child);
    a.scout.observe(state,361000);
    assert.ok(a.child.killed);
    assert.equal(a.events.at(-1).reason,'timeout');
    const b=setup();
    b.scout.observe({...state,focused:true},1100);
    assert.ok(b.child.killed);
    b.child.emit('message',{targets:{won,lead:'a'}});
    assert.equal(b.scout.targets,undefined);
  }
});
