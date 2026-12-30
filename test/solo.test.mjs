import test from 'node:test';
import assert from 'node:assert/strict';
import { Policy } from '../policy.mjs';
import { soloPhaseReady } from '../raid-plan.mjs';
import { Evidence } from '../evidence.mjs';
import { nextSoloForecast,qualificationInputs,staleQualification,qualificationMiss,qualifyOdds,retryFavoriteForecast,retryQualified,soloMisses,soloOpeningDelay,soloSnapshotRetry,soloOdds,soloReviewBudget,worthSolo } from '../solo-chance.mjs';

const s = {view:'home',mode:'normal',gear:3,invites:[],phase:'result',resultLeft:4,fever:{charge:500}};
const candidate = {id:'A',best:6,tier:7,gain:0.02,predicted:5500000};
const policy = () => Object.assign(new Policy(),{gearId:3,forecast:1e8,candidates:[candidate]});

test('only the latest observed failed promotion can earn one early retry',()=>{
  const time=t=>new Date(t).toISOString();
  const a={event:'solo',success:true,prediction:candidate,target:'A',time:time(1010)};
  const b={event:'outcome',action:'solo',result:'observed',improved:false,target:'A',
    id:'A',best:6,before:6,equipped:6,targetTier:7,time:time(24000)};
  const misses=(events,now=301000)=>soloMisses(events,{A:1000},now);
  assert.deepEqual(misses([a,b]),{A:{at:1000,best:6}});
  for (const change of [{result:'unknown'},{id:'B'},{best:7},{improved:true},{equipped:5},{time:time(93000)}])
    assert.deepEqual(misses([a,{...b,...change}]),{});
  for (const change of [{success:false},{time:time(4000)},{prediction:{...candidate,retryAt:50}},{prediction:{...candidate,route:{kind:'qualify'}}}])
    assert.deepEqual(misses([{...a,...change},b]),{});
  for (const now of [240999,3601000]) assert.deepEqual(misses([a,b],now),{});
});

test('retry must recover its time before the ordinary cooldown ends and match the live evidence',()=>{
  const chance={seedStart:2560,samples:1024,need:5e6,step:.04,share:.5,halves:[256,300]};
  const retry={...candidate,gain:.01,chance,retryAt:1000,epoch:2,rank:7,at:300000};
  const state={...s,epoch:2,resultLeft:9,ranks:{A:7}};
  const p=policy();
  p.soloAt.A=1000;
  p.candidates=[candidate,retry];
  const now=301000;
  assert.ok(worthSolo(retry,now));
  assert.equal(worthSolo(retry,1100000),false);
  for (const diff of [{retryAt:now},{predicted:4e6},{gain:.02},{chance:{...chance,seedStart:512}}])
    assert.equal(worthSolo({...retry,...diff},now),false);
  for (const diff of [{epoch:3},{waiting:[[4,25]]},{ranks:{A:8}},{paused:true}])
    assert.equal(p.decide({...state,...diff},now),undefined);
  assert.equal(p.decide(state,now).prediction,retry);
  p.soloAt.A=900;
  assert.equal(p.decide(state,now),undefined);
});

test('solo respects FEVER, skills, the result window and per-character cooldown', () => {
  for (const override of [{paused:true},{focused:true},{fever:{charge:1760}},{fever:{running:true}},
    {phase:'battle'},{skillActive:true},{resultLeft:0.5},{view:'other'}])
    assert.equal(policy().decide({...s,...override},1000),undefined);
  const p = policy();
  const req = p.decide(s,1000);
  assert.equal(req.action,'solo');
  p.done(s,req,true,1000);
  p.forecast = 1e8;
  p.candidates = [candidate];
  assert.equal(p.decide(s,301000),undefined);
  assert.equal(p.decide(s,3602000).value,'A');
});

test('credit a solo only after a matching result and report actual equipped tier',()=>{
  const e = new Evidence();
  e.expect(s,policy().decide(s,0),0);
  assert.deepEqual(e.update({...s,mode:'solo',solo:{id:'B'}},20000),[]);
  const [r] = e.update({...s,mode:'solo',solo:{id:'A',before:6,best:7,equipped:6,damage:4900000}},24000);
  assert.equal(r.forecast,5500000);
  assert.equal(r.improved,false);
  assert.equal(r.targetTier,7);
});

test('a pending elixir review reserves the normal result ahead of solo, gear and repeat seals',()=>{
  const p=policy();
  assert.equal(p.decide(s,1000,true),undefined);
  assert.equal(p.decide({...s,gear:4,resultLeft:8},1000,true),undefined);
  assert.equal(p.decide({...s,invites:[3],resultLeft:8},1000,true).action,'invite');
  assert.equal(p.decide({...s,fever:{ready:true}},1000,true).action,'fever');
});

test('first attempts above the native target must recover their cost on both sample halves',()=>{
  const chance={seedStart:512,need:5e6,share:.5,step:.04,samples:1024,halves:[200,220]};
  const first={...candidate,chance,gain:200/512*.5*.04};
  assert.ok(worthSolo(first));
  assert.ok(worthSolo({...first,predicted:5e6}));
  assert.equal(worthSolo({...first,predicted:3e6}),false);
  assert.equal(worthSolo({...first,gain:50/512*.5*.04,chance:{...chance,halves:[400,50]}}),false);
  assert.equal(worthSolo({...first,chance:{...chance,seedStart:2560}}),false);
});

test('qualification requires full clears in both frame samples for every missing member',()=>{
  const world={units:{a:{id:'a',constellation:1},b:{id:'b',constellation:2}},
    satellite:{raid:{best:2},byUnit:{b:{best:9,equipped:9}}}};
  const snapshot={world,stats:{a:{},b:{}},reference:{damage:1000,dps:{a:1,b:1}}};
  const path={id:'a',best:0,tier:10,predicted:120,
    route:{kind:'qualify',contenders:['a','b'],need:5,members:['c','d','e'],won:2}};
  const engine={
    satelliteDefinition:()=>({base:10,angels:Array.from({length:10},(_,i)=>({total:(i+1)*10,damage:i*.05})),duration:20}),
    soloReach:()=>120,seededRandom:key=>Number(key.split(':').at(-1))-4096,
    soloFight:(_,u,stats,i,opts)=>u.id==='a'||i%256<192?120:90,
    satelliteProgress:d=>({defeated:Math.min(10,Math.floor(d/10))})
  };
  const report=qualifyOdds(engine,snapshot,path);
  assert.equal(report.accepted,true);
  assert.deepEqual(report.checks.map(c=>c.clears),[[256,256],[192,192]]);
  const timing={...engine,
    getEquipmentModifiers:()=>({weaponSignature:{kind:'oathsword',seconds:4}}),
    soloFight:(_,u,s,i,{startMs})=>u.id==='a' && startMs%4000>=3900?90:120};
  const qualification=qualifyOdds(timing,snapshot,path);
  assert.equal(qualification.accepted,true);
  assert.deepEqual(qualification.checks[0].blocked,[3900,3950]);
  const guarded={...path,qualification};
  assert.equal(soloPhaseReady(guarded,62797950),true);
  for(const clock of [undefined,-50,3951,62807950,62807900]) assert.equal(soloPhaseReady(guarded,clock),false);
  const recover={...timing,seededRandom:key=>key.startsWith('phase:'),
    soloFight:(w,u,s,extra,opt)=>extra?120:timing.soloFight(w,u,s,extra,opt)};
  assert.equal(qualifyOdds(recover,snapshot,path).checks[0].blocked,undefined);
  assert.equal(qualifyOdds({...timing,getEquipmentModifiers:undefined},snapshot,path).checks[0].blocked,undefined);
  for(const soloFight of [()=>0,()=>90,(_,u,s,i)=>u.id==='b'||i<447?120:90])
    assert.equal(qualifyOdds({...engine,soloFight},snapshot,path).accepted,false);
  assert.equal(qualifyOdds(engine,snapshot,{...path,predicted:121}),undefined);
  for(const diff of [{won:1},{contenders:['a','a']},{need:4},{kind:'rematch'}])
    assert.equal(qualifyOdds(engine,snapshot,{...path,route:{...path.route,...diff}}),undefined);
  world.satellite.byUnit.b.equipped=8;
  assert.equal(qualifyOdds(engine,snapshot,path),undefined);
});

test('only a targeted ten-member reprice gets one battle cycle to finish',()=>{
  const snapshot={rateCapped:'lead',world:{satellite:{raid:{best:4}}}};
  const targets={lead:'lead',owners:[{},{},{}]};
  const budget=patch=>soloReviewBudget({training:true,snapshot,targets,...patch});
  assert.equal(budget({}),20000);
  assert.equal(budget({targets:{...targets,owners:[{}]}}),20000);
  for (const patch of [{training:false},{path:{}},{snapshot:null},{targets:null},
    {snapshot:{...snapshot,rateCapped:'b'}},{snapshot:{...snapshot,world:{satellite:{raid:{best:3}}}}},
    {targets:{...targets,owners:[]}},{targets:{...targets,owners:[{},{},{},{}]}}])
    assert.equal(budget(patch),15000);
});

test('a lost late snapshot moves to the next opening rather than another settlement',()=>{
  for(const battleLeft of [0,.29,1.09,1.39,1.53,1.73,4.95,5]) {
    const delay=soloSnapshotRetry({phase:'battle',battleLeft});
    assert.ok(Math.abs(delay/1000-battleLeft-11)<.001);
  }
  assert.equal(soloSnapshotRetry({phase:'result',resultLeft:8.5}),9500);
  assert.equal(soloSnapshotRetry({phase:'result',resultLeft:0}),5000);
  for (const battleLeft of [undefined,NaN,-1,10,Infinity])
    assert.equal(soloSnapshotRetry({phase:'battle',battleLeft}),13000);
});

test('one early qualification retry needs a matched tier-nine improvement and a fresh perfect clear',()=>{
  const route={kind:'qualify',won:2,need:5,gain:.03125,leader:'c'};
  const path={route,id:'A',best:9,tier:10,predicted:160};
  const first={...path,best:0,epoch:2,qualification:{accepted:true}};
  const launch={event:'solo',success:true,prediction:first,target:'A',time:new Date(1002).toISOString()};
  const result={event:'outcome',action:'solo',result:'observed',target:'A',id:'A',
    before:0,best:9,equipped:9,targetTier:10,qualified:false,improved:true,time:new Date(25000).toISOString()};
  const find=(events,now=301000)=>qualificationMiss(events,path,1000,now,2);
  assert.equal(find([launch,result]),1000);
  for(const now of [240999,3601000])assert.equal(find([launch,result],now),undefined);
  for(const edit of [(p,r)=>r.qualified=true,p=>p.epoch++,p=>p.retryAt=1,p=>p.best=9,
    p=>p.route.won++,(p,r)=>r.result='unconfirmed',(p,r)=>r.equipped=8,(p,r)=>r.before=1]){
    const events=structuredClone([launch,result]);
    edit(events[0].prediction,events[1]);
    assert.equal(find(events),undefined);
  }
  const qualification={accepted:true,samples:512,checks:[{id:'A',native:160,clears:[256,256]}]};
  const raid={...path,qualification,epoch:2,at:299000,retryAt:1000};
  const state={...s,epoch:2,resultLeft:9,items:{attack_up:0,crit_mult_up:0}};
  const p=Object.assign(policy(),{raid,candidates:[],soloAt:{A:1000},lastSolo:1000});
  assert.equal(p.decide(state,301000).action,'solo');
  assert.equal(p.decide({...state,focused:true},301000),undefined);
  assert.equal(p.decide({...state,items:{attack_up:5,crit_mult_up:0}},301000),undefined);
  assert.equal(retryQualified(raid,999,301000),false);
  qualification.checks[0].clears[1]--;
  assert.equal(p.decide(state,301000),undefined);
});

test('only a well-supported qualification route may outrank a priced pack with residual power stock',()=>{
  const route={kind:'qualify',won:2,need:5,gain:.03125,leader:'c',members:['c','d','e'],contenders:['A','B'],
    solo:1e16,hp:17e9};
  const qualification={accepted:true,goal:140,samples:512,checks:[
    {id:'A',native:160,clears:[256,256]},{id:'B',native:145,clears:[252,254]}]};
  const raid={route,id:'A',best:9,tier:10,predicted:160,qualification,epoch:2,at:299000,retryAt:1000};
  const state={...s,epoch:2,levels:'same',endTick:42,resultLeft:9,items:{attack_up:2,crit_mult_up:0}};
  const review={at:300000,endTick:42,epoch:2,levels:'same',bundleChecked:true,
    values:[{id:20,bundle:true,gain:.0054865}]};
  const p=Object.assign(policy(),{raid,candidates:[],soloAt:{A:1000},lastSolo:1000,review});
  const choose=(st=state,hold=false,refill='supply')=>p.decide(st,301000,true,hold,refill);
  const pick=choose();
  assert.equal(pick.action,'solo');
  assert.equal(pick.prediction.perFight,.03125*(252/256)/3);
  assert.equal(pick.prediction.deferredPackGain,.0054865);
  assert.equal(p.decide(state,301000).action,'solo');
  assert.notEqual(choose(state,true)?.action,'solo');
  for (const refill of [false,true]) assert.notEqual(choose(state,false,refill)?.action,'solo');
  for (const diff of [{endTick:43},{focused:true},{paused:true},{fever:{charge:1700}},
      {levels:'new'},{items:{attack_up:6,crit_mult_up:1}}])
    assert.notEqual(choose({...state,...diff})?.action,'solo');
  for (const edit of [(r,q)=>q.checks.pop(),(r,q)=>q.checks[1].clears[0]=230,
    (r,q)=>q.checks[0].clears[1]=255,(r,q)=>q.checks[1].id='A',(r,q)=>q.samples=256,
    (r,q)=>q.accepted=false,r=>r.solo=1,r=>r.members[0]='A',r=>r.need++]) {
    p.raid=structuredClone(raid);
    edit(p.raid.route,p.raid.qualification);
    assert.notEqual(choose()?.action,'solo');
  }
  p.raid=raid;
  review.values[0].gain=.0085;
  assert.notEqual(choose()?.action,'solo');
});

test('free seven-member preparations use only idle openings before a dose or refill',()=>{
  const route={kind:'train',leader:'c',won:3,need:7,gain:.013,expected:.011};
  const raid={route,id:'A',tier:9,predicted:300,at:300000,epoch:2,
    prep:{native:300,n:2048,hits:[1024,1024]}};
  const p=Object.assign(policy(),{raid,candidates:[],damage:[300]});
  const state={...s,epoch:2,resultLeft:9,items:{attack_up:50,crit_mult_up:52}};
  const get=(opts={})=>p.decide({...state,...opts},301000,true,false,false,false,true);
  assert.equal(get()?.action,'solo');
  for (const diff of [{paused:true},{focused:true},{resultLeft:4.9},{fever:{charge:1650}},
      {epoch:3},{items:{attack_up:60,crit_mult_up:51}}]) assert.notEqual(get(diff)?.action,'solo');
  for (const [hold,refill,window] of [[false,false,false],[false,'supply',true],[true,false,true]])
    assert.notEqual(p.decide(state,301000,true,hold,refill,false,window)?.action,'solo');
  p.damage.push(400);
  assert.equal(get(),undefined);
  p.damage.pop();
  for(const change of [r=>r.route.expected=.009,r=>r.route.won=2,r=>r.prep.hits[0]--,
      r=>r.prep.native++,r=>r.at=0,r=>r.tier=10]) {
    p.raid=structuredClone(raid);
    change(p.raid);
    assert.equal(get(),undefined);
  }
});

test('revisit a skipped preparation at the end of the solo cooldown',()=>{
  const sim={trainingPending:true};
  assert.equal(nextSoloForecast(sim,181000,0),240000);
  assert.equal(nextSoloForecast(sim,240000,0),540000);
  assert.equal(nextSoloForecast(null,181000,0),196000);
  assert.equal(nextSoloForecast({},181000,0),481000);
});

test('a verified seven-member qualification can use an idle opening with eight power bottles',()=>{
  const members=['m','n','o','p','q'];
  const route={kind:'qualify',won:3,need:7,gain:1/33,leader:'m',members,contenders:['A','B'],
    solo:1e15,hp:36e9};
  const qualification={accepted:true,goal:140,samples:512,checks:[
    {id:'A',native:160,clears:[249,249],blocked:[3900,3950]},
    {id:'B',native:145,clears:[242,250]}]};
  const raid={route,id:'A',best:9,tier:10,predicted:160,qualification,epoch:2,at:300000};
  const p=Object.assign(policy(),{raid,candidates:[],damage:[300]});
  const state={...s,epoch:2,resultLeft:8,soloClock:1900,items:{attack_up:6,crit_mult_up:2}};
  const choose=(diff={})=>p.decide({...state,...diff},301000,true,false,false,false,true);
  const result=choose();
  assert.equal(result?.action,'solo');
  assert.equal(result.prediction.idleOpening,true);
  assert.ok(result.prediction.perFight>.009);
  p.damage.push(400);
  assert.equal(choose({soloClock:65950})?.action,'solo');
  for (const soloClock of [undefined,1950,63950,66000,65951,NaN])
    assert.notEqual(choose({soloClock})?.action,'solo');
  p.damage.push(500);
  assert.notEqual(choose({soloClock:65950})?.action,'solo');
  p.damage.splice(1);
  for(const patch of [{soloClock:3900},{soloClock:7950},{epoch:3},{paused:true},{focused:true},
    {fever:{charge:1650}},{fever:{running:true,charge:0}},{items:{attack_up:59,crit_mult_up:52}}])
    assert.notEqual(choose(patch)?.action,'solo');
  for(const [hold,refill,opening] of [[true,false,true],[false,'supply',true],[false,false,false]])
    assert.notEqual(p.decide(state,301000,true,hold,refill,false,opening)?.action,'solo');
  assert.notEqual(p.decide(state,420000,true,false,false,false,true)?.action,'solo');
  for(const change of [r=>r.route.won=2,r=>r.route.gain=.02,r=>r.route.solo=36e9,
    r=>r.qualification.checks[1].clears[0]=225,r=>r.qualification.accepted=false]) {
    p.raid=structuredClone(raid);
    change(p.raid);
    assert.notEqual(choose()?.action,'solo');
  }
  p.raid={id:'m',tier:4,epoch:2,at:300000,
    route:{...route,kind:'rematch',members:[...members,'A','B']}};
  assert.equal(choose()?.action,'solo');
  p.raid.route.members.pop();
  assert.notEqual(choose()?.action,'solo');
});

test('a live ten-member preparation can only borrow the first idle result with all four perfect blocks',()=>{
  const route={kind:'train',leader:'c',won:4,need:10,gain:.018,expected:.016,hp:10000,
    members:['a','b','c','d','e','f','g']};
  const raid={route,id:'A',tier:9,best:0,rank:82,predicted:193,at:300000,epoch:2,
    prep:{native:193,n:4096,hits:[1024,1024,1024,1024]}};
  const p=Object.assign(policy(),{raid,candidates:[],damage:[300]});
  const state={...s,epoch:2,resultLeft:9,ranks:{A:82},items:{attack_up:50,crit_mult_up:50}};
  const choose=(patch={},time=301000)=>p.decide({...state,...patch},time,true,false,false,false,true);
  assert.equal(choose()?.action,'solo');
  assert.equal(choose()?.prediction.idleOpening,true);
  for (const patch of [{paused:true},{focused:true},{resultLeft:4.9},{fever:{charge:1650}},
      {epoch:3},{ranks:{A:83}},{items:{attack_up:60,crit_mult_up:51}}])
    assert.notEqual(choose(patch)?.action,'solo');
  assert.notEqual(choose({},420000)?.action,'solo');
  for (const [hold,refill,window] of [[false,false,false],[false,'supply',true],[true,false,true]])
    assert.notEqual(p.decide(state,301000,true,hold,refill,false,window)?.action,'solo');
  p.damage.push(400);
  assert.notEqual(choose()?.action,'solo');
  p.damage.pop();
  for(const change of [r=>r.route.expected=.009,r=>r.route.won=3,r=>r.prep.hits[2]--,
      r=>r.prep.native++,r=>r.prep.n=2048,r=>r.tier=10,r=>r.route.members.pop(),
      r=>r.route.members[0]='b',r=>r.route.members[0]='A']) {
    p.raid=structuredClone(raid);
    change(p.raid);
    assert.notEqual(choose()?.action,'solo');
  }
});

test('reprice an accepted qualification when any contender advances, even at the same tier',()=>{
  const route={kind:'qualify',contenders:['Jill','Papijada']};
  const snapshot={world:{units:{
    Jill:{constellation:365,favoriteSeconds:223200},Papijada:{constellation:85}
  }}};
  const raid={route,qualification:{accepted:true},at:1000,epoch:60,inputs:qualificationInputs(route,snapshot)};
  const s={epoch:60,mode:'normal',view:'home',ranks:{Jill:365,Papijada:85},favoriteTimes:{Jill:223200}};
  assert.equal(staleQualification(raid,s,8000),undefined);
  s.favoriteTimes.other=600;
  assert.equal(staleQualification(raid,s,8000),undefined);
  s.favoriteTimes.Jill+=60;
  assert.deepEqual(staleQualification(raid,s,8000),{id:'Jill',field:'favoriteSeconds',from:223200,to:223260});
  for (const patch of [{paused:true},{focused:true},{mode:'solo'},{view:'gear'},{fever:{running:true}},{epoch:61}])
    assert.equal(staleQualification(raid,{...s,...patch},8000),undefined);
  for (const patch of [{qualification:{accepted:false}},{route:{kind:'rematch'}},{inputs:undefined}])
    assert.equal(staleQualification({...raid,...patch},s,8000),undefined);
  for (const at of [999,301000]) assert.equal(staleQualification(raid,s,at),undefined);
  s.favoriteTimes.Jill-=60;
  s.ranks.Papijada++;
  assert.deepEqual(staleQualification(raid,s,8000),{id:'Papijada',field:'rank',from:85,to:86});
  assert.equal(qualificationInputs({kind:'train'},snapshot),undefined);
});

test('a freshly checked ten-member qualification may use either idle opening before the next dose',()=>{
  const route={kind:'qualify',won:4,need:10,gain:1/34,leader:'a',members:[...'abcdefgh'],
    contenders:['P','J'],solo:4e17,hp:96e9};
  const qualification={accepted:true,goal:6e8,samples:512,checks:[
    {id:'P',native:643414484,clears:[253,254]},{id:'J',native:641437770,clears:[256,256]}]};
  const raid={route,id:'P',best:9,tier:10,predicted:643414484,qualification,epoch:64,at:300000,
    inputs:[{id:'P',rank:85,favoriteSeconds:0},{id:'J',rank:371,favoriteSeconds:223920}]};
  const p=Object.assign(policy(),{raid,candidates:[],damage:[300]});
  const state={...s,epoch:64,resultLeft:8,ranks:{P:85,J:371},favoriteTimes:{J:223920},
    items:{attack_up:50,crit_mult_up:50}};
  const get=(diff={},now=330000)=>p.decide({...state,...diff},now,true,false,false,false,true);
  assert.equal(get().prediction.idleOpening,true);
  p.damage.push(400);
  assert.equal(get().action,'solo');
  assert.ok(get().prediction.perFight>.0096);
  for(const diff of [{paused:true},{focused:true},{epoch:65},{resultLeft:4},{fever:{charge:1650}},
      {ranks:{P:85,J:372}},{favoriteTimes:{J:223980}},{items:{attack_up:61,crit_mult_up:50}}])
    assert.notEqual(get(diff)?.action,'solo');
  for(const [hold,refill,window] of [[false,false,false],[false,'supply',true],[true,false,true]])
    assert.notEqual(p.decide(state,330000,true,hold,refill,false,window)?.action,'solo');
  assert.notEqual(get({},360000)?.action,'solo');
  for(const change of [r=>r.qualification.accepted=false,r=>r.qualification.checks[1].clears[0]=220,
      r=>r.inputs.pop(),r=>r.route.solo=1e11,r=>r.route.gain=.02,r=>r.inputs.reverse(),
      r=>r.route.members[0]='z',r=>r.route.won=3,r=>r.route.need=9]){
    p.raid=structuredClone(raid);
    change(p.raid);
    assert.notEqual(get()?.action,'solo');
  }
  p.raid=raid;
  p.damage.push(500);
  assert.notEqual(get()?.action,'solo');
});

test('a verified thirteen-member preparation keeps the idle window only for the next tier',()=>{
  const route={kind:'train',leader:'a',won:5,need:13,gain:.017,expected:.012,hp:180e9,
    members:[...'abcdefghij']};
  const raid={route,id:'k',tier:9,best:0,rank:99,predicted:430e6,at:300000,epoch:64,
    prep:{native:430e6,n:4096,hits:Array(4).fill(1024)}};
  const p=Object.assign(policy(),{raid,candidates:[],damage:[100]});
  const state={...s,epoch:64,resultLeft:8,ranks:{k:99},items:{attack_up:50,crit_mult_up:50}};
  const choose=()=>p.decide(state,301000,true,false,false,false,true);
  assert.equal(choose()?.prediction?.idleOpening,true);
  for(const delta of [{need:10},{won:4},{members:[...'abcdefghi']},{expected:.009}]) {
    p.raid={...raid,route:{...route,...delta}};
    assert.notEqual(choose()?.action,'solo');
  }
});

test('begin a fresh solo forecast outside the last three battle seconds and the first result second',()=>{
  for (const battleLeft of [0,.1,1,2.5,2.9999]) {
    const delay=soloOpeningDelay({phase:'battle',battleLeft});
    assert.ok(delay>=1000*(1+battleLeft) && delay<=4000);
  }
  assert.equal(soloOpeningDelay({phase:'result',resultLeft:10}),1000);
  assert.equal(soloOpeningDelay({phase:'result',resultLeft:9.25}),250);
  for (const battleLeft of [3,10,NaN,-1,undefined])
    assert.equal(soloOpeningDelay({phase:'battle',battleLeft}),0);
  for (const resultLeft of [9,5,0,11,NaN,undefined])
    assert.equal(soloOpeningDelay({phase:'result',resultLeft}),0);
  assert.equal(soloOpeningDelay({phase:'other',resultLeft:10,battleLeft:0}),0);
});

test('a favorite-only loss may re-enter the scheduler once with enough time for a fresh forecast',()=>{
  const s={mode:'normal',view:'home',phase:'battle',battleLeft:4.75,endTick:108};
  const minute=['favoriteSeconds'];
  assert.ok(retryFavoriteForecast(s,minute,1500));
  assert.ok(retryFavoriteForecast({...s,phase:'result',resultLeft:5.8},minute,1622,107));
  assert.ok(!retryFavoriteForecast(s,minute,1501));
  assert.ok(!retryFavoriteForecast(s,minute,1300,108));
  for (const change of [[],undefined,['itemInventory'],[...minute,'constellation'],['stats']])
    assert.ok(!retryFavoriteForecast(s,change,1200));
  for (const patch of [{mode:'challenge'},{view:'other'},{paused:true},{focused:true},
    {invites:[{}]},{endTick:undefined},{fever:{ready:true}},{fever:{running:true}},
    {phase:'result'},{phase:'unknown'},{battleLeft:Infinity},{battleLeft:11}])
    assert.ok(!retryFavoriteForecast({...s,...patch},minute,1200));
  for (const elapsed of [0,-1,2001,NaN])
    assert.ok(!retryFavoriteForecast({...s,battleLeft:9},minute,elapsed));
});

test('late allies can take an idle result only with perfect checks and a full route margin',()=>{
  for (const [won,need] of [[5,13],[6,16],[7,20]]) {
    const ids=won===7?['P','J','A','T']:['P','J','A'];
    const members=Array.from({length:need-ids.length},(_,i)=>'u'+i);
    const route={kind:'qualify',won,need,gain:.05/(1.5+won*.05),leader:'u0',members,
      contenders:ids,solo:4e17,hp:180e9};
    const checks=ids.map((id,i)=>({id,native:658373377-i*7000000,clears:[256,256]}));
    const raid={route,id:'P',best:9,tier:10,predicted:checks[0].native,epoch:80,at:300000,
      inputs:ids.map(id=>({id,rank:80,favoriteSeconds:0})),
      qualification:{accepted:true,goal:633815530,samples:512,checks}};
    const p=Object.assign(policy(),{raid,candidates:[],damage:[300,400]});
    const state={...s,epoch:80,resultLeft:9,ranks:{P:80,J:80,A:80,T:80},favoriteTimes:{},
      items:{attack_up:38,crit_mult_up:32}};
    const get=(diff={},now=320000)=>p.decide({...state,...diff},now,true,false,false,false,true);
    assert.equal(get().action,'solo');
    assert.equal(get().prediction.idleOpening,true);
    assert.ok(get().prediction.perFight<.008);
    assert.notEqual(get({},360000)?.action,'solo');
    for (const patch of [{focused:true},{paused:true},{ranks:{P:80,J:80,A:81}}])
      assert.notEqual(get(patch)?.action,'solo');
    for (const [hold,refill,window] of [[true,false,true],[false,'supply',true],[false,false,false]])
      assert.notEqual(p.decide(state,310000,true,hold,refill,false,window)?.action,'solo');
    checks.at(-1).clears[1]--;
    assert.notEqual(get()?.action,'solo');
    checks.at(-1).clears[1]++;
    route.gain=.02399;
    assert.notEqual(get()?.action,'solo');
  }
});

test('connection shutdown cancels a running replay and forbids another review on the same connection',async()=>{
  const controller=new AbortController();
  const {signal}=controller;
  const review=soloOdds({},signal);
  controller.abort();
  await assert.rejects(review,{name:'AbortError'});
  // The non-cloneable field would fail if a worker were started.
  await assert.rejects(soloOdds({bad:()=>{}},signal),{name:'AbortError'});
});

test('well stock does not strand a free twenty-person preparation on a first idle result',()=>{
  const route={kind:'train',leader:'a',won:7,need:20,gain:.027,expected:.024,hp:10000,
    members:[...'abcdefghijklmnop']};
  const raid={route,id:'A',tier:9,best:0,rank:196,predicted:193,at:300000,epoch:2,
    prep:{native:193,n:12288,hits:Array(12).fill(1024)}};
  const inputs={formation:'F',progress:'P',equipped:'E',epoch:2};
  const plan={need:20,won:7,lead:'a',cost:{rate:380,attack:0,mult:0,speed:0},expected:.024,
    preparation:{id:'A',prep:raid.prep},base:1e8,picks:[{id:'A',rank:196,favoriteSeconds:252840}]};
  const p=Object.assign(policy(),{raid,candidates:[],damage:[300],training:{...inputs,at:raid.at,plan}});
  const items={attack_up:1249,crit_mult_up:688,crit_rate_up:2906,speed_up:0};
  const state={...s,...inputs,items,well:{},stage20Pack:false,supply20:false,raidBest:7,
    resultLeft:10,ranks:{A:196},favoriteTimes:{A:252840}};
  const choose=(patch={},ledger={},now=312000,opening=true)=>
    p.decide({...state,...patch},now,true,false,false,false,opening,ledger);
  assert.equal(choose()?.prediction.wellPrep,true);
  for (const patch of [{focused:true},{paused:true},{resultLeft:6.9},{fever:{charge:1650}},
      {well:null},{supply20:true},{stage20Pack:true},{raidBest:8},{items:{...items,crit_rate_up:379}},
      {favoriteTimes:{A:252900}},{ranks:{A:197}},{equipped:'new'},{progress:'new'},{epoch:3}])
    assert.notEqual(choose(patch)?.action,'solo');
  for(const saved of [{pending:{}},{study:{}}]) assert.notEqual(choose({},saved)?.action,'solo');
  assert.notEqual(choose({}, {},360000)?.action,'solo');
  assert.notEqual(choose({}, {},312000,false)?.action,'solo');
  p.damage.push(301);
  assert.notEqual(choose()?.action,'solo');
  p.damage.pop();
  for(const change of [q=>q.at++,q=>q.plan.base++,q=>q.plan.cost.attack++,q=>q.plan.cost.mult++,
      q=>q.plan.preparation.id='B',q=>q.plan.preparation.prep.native++]) {
    p.training=structuredClone({...inputs,at:raid.at,plan});
    change(p.training);
    assert.notEqual(choose()?.action,'solo');
  }
  p.training={...inputs,at:raid.at,plan};
  raid.prep.hits[11]--;
  assert.notEqual(choose()?.action,'solo');
});

test('a paid twenty-person route can use a spare well opening with every half above the floor',()=>{
  const contenders=['P','J','A','T'],members=Array.from({length:16},(_,i)=>'u'+i);
  const route={kind:'qualify',won:7,need:20,leader:'u0',members,contenders,
    gain:1/37,solo:4e17,hp:180e9};
  const checks=contenders.map((id,i)=>({id,native:700000000-i*1000000,
    clears:[[256,256],[244,243],[237,248],[256,256]][i]}));
  const raid={route,id:'P',best:0,tier:10,predicted:checks[0].native,epoch:2,at:300000,
    qualification:{accepted:true,goal:633815530,samples:512,checks},
    inputs:contenders.map(id=>({id,rank:80,favoriteSeconds:0}))};
  const state={...s,epoch:2,raidBest:7,resultLeft:9,well:{},stage20Pack:false,supply20:false,
    items:{attack_up:71,crit_mult_up:68},ranks:{P:80,J:80,A:80,T:80},favoriteTimes:{}};
  const p=Object.assign(policy(),{raid,candidates:[],damage:[300,400]});
  const get=(patch={},now=320000,ledger={})=>p.decide({...state,...patch},now,true,false,false,false,true,ledger);
  const q=get();
  assert.equal(q.action,'solo');
  assert.ok(q.prediction.wellQual && q.prediction.idleOpening);
  assert.ok(q.prediction.perFight<.005 && q.prediction.perFight*5>.02);
  for (const patch of [{supply20:true},{stage20Pack:true},{well:null},{raidBest:6},
      {favoriteTimes:{J:60}},{ranks:{P:80,J:79,A:80,T:80}},{epoch:3},{resultLeft:6.9},
      {focused:true},{paused:true},{fever:{charge:1650}}])
    assert.notEqual(get(patch)?.action,'solo');
  for (const patch of [{study:{}},{pending:{}}])
    assert.notEqual(get({},320000,patch)?.action,'solo');
  assert.notEqual(get({},360000)?.action,'solo');
  assert.notEqual(p.decide(state,320000,true,false,false,false,false,{})?.action,'solo');
  checks[2].clears[0]=230;
  assert.notEqual(get()?.action,'solo');
  checks[2].clears[0]=237;
  route.gain=.022;
  assert.notEqual(get()?.action,'solo');
});

test('fully qualified well rematches use only an early spare result and a fresh complete party',()=>{
  for (const [won,need] of [[7,20],[8,25],[9,30]]) {
    const members=Array.from({length:need},(_,i)=>'u'+i);
    const route={kind:'rematch',won,need,leader:'u0',members,share:.9999,
      gain:.05/(1+.85+.05*(won-7)),hp:540e9,solo:3.7e18};
    const raid={id:'u0',tier:won+1,best:won,epoch:2,at:300000,route};
    const state={...s,epoch:2,raidBest:won,resultLeft:9,well:{},stage20Pack:false,supply20:false,
      rateCapped:'u0',items:{attack_up:14,crit_mult_up:157}};
    const p=Object.assign(policy(),{raid,candidates:[],damage:[300,400],lastSolo:300000});
    const get=(patch={},now=315000,ledger={})=>p.decide({...state,...patch},now,true,false,false,false,true,ledger);
    const q=get();
    assert.equal(q.action,'solo');
    assert.equal(q.guard.leader,'u0');
    assert.ok(q.prediction.wellRematch && q.prediction.idleOpening);
    for (const patch of [{raidBest:won-1},{epoch:3},{rateCapped:'u1'},{paused:true},{focused:true},
        {well:undefined},{supply20:true},{stage20Pack:true},{fever:{charge:1650}},{resultLeft:6.99},
        {items:{attack_up:NaN,crit_mult_up:157}},{skillActive:true}])
      assert.notEqual(get(patch)?.action,'solo');
    for (const patch of [{share:.98},{gain:.019},{solo:2e12},{need:need+1},{hp:0},
        {members:members.slice(1)},{members:[...members.slice(1),'u1']},{members:[...members.slice(1),'X']},
        {contenders:['X']},{leader:'u1'}]) {
      p.raid={...raid,route:{...route,...patch}};
      assert.notEqual(get()?.action,'solo');
    }
    p.raid=raid;
    for (const args of [[true,false,false,true,{}],[false,'supply',false,true,{}],
        [false,false,false,false,{}],[false,false,false,true,{study:{}}],
        [false,false,false,true,{pending:{}}],[false,false,false,true,undefined]])
      assert.notEqual(p.decide(state,315000,true,...args)?.action,'solo');
    assert.notEqual(get({},314999)?.action,'solo');
    assert.notEqual(get({},360000)?.action,'solo');
    p.damage.push(500);
    assert.notEqual(get()?.action,'solo');
  }
});

test('a fresh final qualification can displace an unpriced secondary check after the third observation',()=>{
  const members=Array.from({length:19},(_,i)=>'u'+i);
  const route={kind:'qualify',won:7,need:20,leader:'u0',members,contenders:['T'],
    gain:1/37,solo:4e17,hp:540e9};
  const raid={route,id:'T',best:9,tier:10,predicted:640180302,epoch:2,at:300000,
    qualification:{accepted:true,goal:633815530,samples:512,
      checks:[{id:'T',native:640180302,clears:[256,256]}]},
    inputs:[{id:'T',rank:80,favoriteSeconds:0}]};
  const state={...s,epoch:2,raidBest:7,resultLeft:9,well:{},stage20Pack:false,supply20:false,
    rateCapped:'u0',surplusCarry:'u0',items:{attack_up:14,crit_mult_up:73,crit_rate_up:2669,speed_up:35},
    ranks:{T:80},favoriteTimes:{}};
  const p=Object.assign(policy(),{raid,candidates:[],damage:[300,400,500]});
  const rounds=Array(3).fill({damage:100,byUnit:{u0:100},rateCapped:'u0'});
  const slot={rounds,item:'speed_up'};
  const get=(patch={},opening=slot,ledger={},at=340000)=>
    p.decide({...state,...patch},at,true,false,false,false,false,ledger,opening);
  assert.equal(get().prediction.delayedCheck,'speed_up');
  assert.ok(get({},{rounds,item:'crit_rate_up'}).prediction.afterStudy);
  assert.equal(get({},{rounds}).action,'solo');
  for (const change of [{items:{...state.items,speed_up:40}},{rateCapped:'x'},{surplusCarry:undefined},
      {resultLeft:7.9},{fever:{charge:1500}},{ranks:{T:81}},{favoriteTimes:{T:60}},{paused:true}])
    assert.notEqual(get(change)?.action,'solo');
  for (const bad of [false,{rounds:rounds.slice(1)},{rounds:[...rounds,{}]},
      {rounds,item:'attack_up'},{rounds,item:'crit_mult_up'}]) assert.notEqual(get({},bad)?.action,'solo');
  for (const held of [{study:{}},{pending:{}}]) assert.notEqual(get({},slot,held)?.action,'solo');
  assert.notEqual(get({},slot,{},360000)?.action,'solo');
  p.training={};
  assert.notEqual(get()?.action,'solo');
  p.training=undefined;
  route.gain=.021;
  assert.notEqual(get()?.action,'solo');
  route.gain=1/37;
  p.raid={id:'u0',best:7,tier:8,epoch:2,at:300000,
    route:{...route,kind:'rematch',share:1,contenders:undefined,members:[...members,'T']}};
  assert.equal(get().prediction.afterStudy,true);
});

test('free well preparation and final qualification use spare slots and separate cooldowns',()=>{
  const state={...s,epoch:2,raidBest:8,resultLeft:9,well:{},stage20Pack:false,supply20:false,
    rateCapped:'u0',ranks:{b:43},items:{attack_up:4,crit_mult_up:58}};
  const route={kind:'free',won:8,need:25,leader:'u0',upside:.026,share:1};
  const raid={id:'b',tier:9,best:0,rank:43,epoch:2,at:300000,route,
    prep:{hits:Array(12).fill(1024)},ten:{hits:Array(12).fill(963)}};
  const p=Object.assign(policy(),{raid,candidates:[],damage:[200,300,400]});
  const get=(patch={},now=310000,ledger={},spare=true)=>
    p.decide({...state,...patch},now,true,false,false,false,spare,ledger);
  for (const patch of [{raidBest:9},{epoch:3},{rateCapped:'x'},{ranks:{b:44}},{resultLeft:6.9},
    {fever:{charge:1650}},{waiting:[['a',21]]},{focused:true},{paused:true},{skillActive:true}])
    assert.notEqual(get(patch)?.action,'solo');
  for (const ledger of [{study:{}},{pending:{}}]) assert.notEqual(get({},310000,ledger)?.action,'solo');
  assert.notEqual(get({},310000,{},false)?.action,'solo');
  assert.notEqual(get({},420000)?.action,'solo');
  raid.ten.hits[10]=962;
  assert.notEqual(get()?.action,'solo');
  raid.ten.hits[10]=963;
  const q=get();
  assert.equal(q.action,'solo');
  p.done(state,q,true,310000);
  assert.equal(p.soloAt['train/b'],310000);
  assert.equal(p.soloAt.b,undefined);
  p.forecast=1e8;
  p.raid={...raid,at:540000,tier:10,prep:undefined,best:9};
  assert.notEqual(get({},549999)?.action,'solo');
  const second=get({},550000);
  assert.equal(second.action,'solo');
  p.done(state,second,true,550000);
  assert.equal(p.soloAt.b,550000);
});
