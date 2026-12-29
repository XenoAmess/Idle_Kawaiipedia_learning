import test from 'node:test';
import assert from 'node:assert/strict';
import {observe} from '../renderer.mjs';
import {Dosing} from '../dosing.mjs';
import {trainingPlan,verifiedTraining,confirmTrainingDose,noteTraining} from '../training-dose.mjs';

function setup() {
  const members=['a','b','c'],ids=[...members,'d','e'];
  const common={epoch:7,formation:'f',progress:'p',equipped:'e'};
  const s={...common,items:{speed_up:13,crit_mult_up:66},mode:'normal',view:'home',phase:'result',
    endTick:20,levels:10,invites:[],collection:{revision:1,starRevision:2},resultLeft:9,
    fever:{charge:0},ranks:{d:2,e:2}};
  const picks=['d','e'].map((id,i)=>({id,name:id,rank:2,best:i?9:0,speed:i?0:1,mult:i?150:0,
    multUsed:0,speedUsed:0,check:{native:i?110:190,n:2048,hits:[947,946]}}));
  const proof={...common,revision:1,star:2,at:5000,plan:{members,lead:'a',hp:500,won:2,need:5,picks,
    speed:1,mult:150,base:1000,upgraded:1030,alternative:1009,gain:1030/1009-1}};
  const units=Object.fromEntries(ids.map(id=>[id,{id,constellation:2,
    permanentItemUses:{speed_up:0,crit_mult_up:0}}]));
  const byUnit=Object.fromEntries(members.map(id=>[id,{best:10,equipped:12}]));
  byUnit.e={best:9,equipped:9};
  const state={units,satellite:{byUnit,raid:{best:2}}};
  const angel=n=>({unitId:'angel-'+n,total:n===13?500:100,rematch:n>10,members:5});
  const stats=u=>({speed:50+u.permanentItemUses.speed_up,critMult:3+u.permanentItemUses.crit_mult_up/100});
  const price=(_,u,base)=>u.id==='a'?2200:base.speed>50?190:base.critMult>=4.5?110:50;
  const validate=p=>confirmTrainingDose(p,s,state,5200,verifiedTraining,angel,price,stats);
  return {s,state,proof,validate};
}

test('training only spends stock on a still-verified projected five-person party',()=>{
  const {s,state,proof,validate}=setup(),spent={};
  const get=item=>trainingPlan(proof,s,item,5200,spent);
  const speed=get('speed_up'),mult=get('crit_mult_up');
  assert.equal(speed.amount,1);
  assert.equal(mult.amount,50);
  assert.equal(get('attack_up'),undefined);
  const plan={...mult,proof,stock:66};
  assert.equal(validate(plan),true);
  assert.equal(validate({...speed,proof,stock:13}),true);
  for (const change of [{id:'d'},{amount:51},{training:false},{used:1},{item:'attack_up'}])
    assert.equal(validate({...plan,...change}),false);
  state.units.d.permanentItemUses.speed_up++;
  assert.equal(validate(plan),false);
  state.units.d.permanentItemUses.speed_up--;
  state.satellite.byUnit.e.equipped=8;
  assert.equal(validate(plan),false);
  noteTraining(spent,mult);
  assert.equal(trainingPlan(proof,s,'crit_mult_up',5200,spent.raidSpend),undefined);
});

test('reject incomplete or risky promotion proofs, stale builds, FEVER and takeover',()=>{
  const {s,proof}=setup();
  for (const diff of [{progress:'q'},{equipped:'new'},{formation:'moved'},{epoch:8},{focused:true},
      {paused:true},{phase:'battle'},{resultLeft:2},{invites:[1]},{collection:{revision:2}},
      {waiting:[[3,30]]},{fever:{charge:1750}},{ranks:{d:2,e:3}}])
    assert.equal(verifiedTraining(proof,{...s,...diff},5100),false);
  assert.equal(verifiedTraining(proof,s,125001),false);
  const p=proof.plan;
  for (const change of [{won:1},{need:4},{members:['a','a','c']},{speed:2},{mult:151},
      {base:960,alternative:1000,upgraded:1012,gain:.012}])
    assert.equal(verifiedTraining({...proof,plan:{...p,...change}},s,5100),false);
  p.picks[0].prep={};
  assert.equal(verifiedTraining(proof,s,5100),false);
  delete p.picks[0].prep;
  p.picks[0].check.hits[0]=921;
  assert.equal(verifiedTraining(proof,s,5100),false);
});

test('a lost training reply must consume its durable budget once',async()=>{
  const {s,proof,validate}=setup();
  const d=new Dosing();
  d.rounds=[{},{},{}];
  d.pick=()=> 'crit_mult_up';
  let disk,receipt;
  d.persist=x=>disk=structuredClone(x);
  await assert.rejects(d.attempt({canDose:true,dose:async p=>{
    assert.equal(validate(p),true);
    assert.equal(disk.pending.training,true);
    receipt={...disk.pending,result:{verified:true,field:'critMult',before:{used:0,stock:66,stat:3},
      after:{used:50,stock:16,stat:3.5}}};
    throw Error('lost reply');
  }},s,5100,()=>false,[],proof),/lost reply/);
  const resumed=new Dosing(disk),lookup={doseReceipt:async()=>receipt};
  const answer=await resumed.reconcile(lookup,s,12000);
  assert.equal(answer.training,true);
  assert.equal(await resumed.reconcile(lookup,s,15000),undefined);
  assert.deepEqual(disk.raidSpend,{crit_mult_up:{id:'e',amount:50}});
});

test('send one training dose through the normal ledger and preserve the remaining allowance',async()=>{
  const {s,proof,validate}=setup();
  const d=new Dosing();
  d.rounds=[{},{},{}];
  d.pick=()=> 'crit_mult_up';
  const result=await d.attempt({canDose:true,dose:async p=>{
    assert.equal(validate(p),true);
    return {verified:true,field:'critMult',before:{used:0,stock:66,stat:3},
      after:{used:50,stock:16,stat:3.5},progress:'p1'};
  }},s,5100,()=>false,[],proof);
  assert.equal(result.verified,true);
  assert.equal(result.training,true);
  assert.equal(d.saved.pending,undefined);
  assert.equal(d.saved.raidSpend.crit_mult_up.amount,50);
  assert.equal(trainingPlan(proof,s,'crit_mult_up',5200,d.saved.raidSpend),undefined);
  proof.plan.picks[1].multUsed=50;
  proof.plan.picks[1].mult=proof.plan.mult=100;
  assert.equal(trainingPlan(proof,s,'crit_mult_up',5200,d.saved.raidSpend).amount,50);
  d.saved.raidSpend.crit_mult_up.id='other';
  assert.equal(trainingPlan(proof,s,'crit_mult_up',5200,d.saved.raidSpend),undefined);
});

test('a missed five-second signature only takes a complete, phase-safe correction once',()=>{
  const {s,state,proof,validate}=setup();
  const [d,e]=proof.plan.picks;
  Object.assign(proof.plan,{speed:16,mult:0});
  Object.assign(d,{best:9,cycle:5,speed:16,speedUsed:1});
  d.check.hits=[1024,1024];
  Object.assign(e,{mult:0,multUsed:150});
  state.units.d.equipmentCombat={weaponSignature:{kind:'glass',seconds:5}};
  state.units.d.permanentItemUses.speed_up=1;
  state.units.e.permanentItemUses.crit_mult_up=150;
  state.satellite.byUnit.d={best:9,equipped:9,attempts:1,bestDamage:65};
  const spent={speed_up:{id:'d',amount:1},crit_mult_up:{id:'e',amount:150}};
  const get=(prior=spent)=>trainingPlan(proof,s,'speed_up',5200,prior);
  assert.equal(get(),undefined);
  s.items.speed_up=26;
  assert.equal(get({}),undefined);
  assert.equal(get({speed_up:{id:'x',amount:1}}),undefined);
  const plan={...get(),proof,stock:26};
  assert.equal(plan.amount,16);
  assert.equal(validate(plan),true);
  assert.equal(validate({...plan,amount:15}),false);
  d.check.hits[1]--;
  assert.equal(get(),undefined);
  d.check.hits[1]++;
  state.units.d.equipmentCombat.weaponSignature.seconds=4;
  assert.equal(validate(plan),false);
  state.units.d.equipmentCombat.weaponSignature.seconds=5;
  state.satellite.byUnit.d.attempts=0;
  assert.equal(validate(plan),false);
  noteTraining({raidSpend:spent},plan);
  assert.equal(spent.speed_up.amount,17);
  assert.equal(get(),undefined);
});

function sevenParty() {
  const {s,state,proof}=setup(),p=proof.plan;
  Object.assign(s,{rateCapped:'a',items:{...s.items,crit_rate_up:126}});
  Object.assign(p,{members:['a','b','c','f','g'],won:3,need:7,mult:300,speed:0,rate:1452});
  Object.assign(p.picks[0],{speed:0,best:9,mult:100,rate:1452,rateUsed:948,
    check:{native:130,n:2048,hits:[998,998]}});
  Object.assign(p.picks[1],{mult:200,rate:0,rateUsed:0,check:{native:120,n:2048,hits:[971,975]}});
  p.expected=(p.base+(1-26/1024-53/1024)*(p.upgraded-p.base))/p.alternative-1;
  state.satellite.raid.best=3;
  for (const id of p.members) {
    state.units[id]??={id,constellation:1};
    state.satellite.byUnit[id]={best:10,equipped:13};
  }
  for (const q of p.picks) {
    state.satellite.byUnit[q.id]={best:9,equipped:9};
    state.units[q.id].permanentItemUses.crit_rate_up=q.rateUsed;
  }
  const angel=n=>({unitId:'angel-'+n,total:n===14?500:100,rematch:n>10,members:7});
  const stats=u=>({speed:50,critRate:30+(u.permanentItemUses?.crit_rate_up??0)/50,
    critMult:3+(u.permanentItemUses?.crit_mult_up??0)/100});
  const price=(_,u,b)=>u.id==='a'?2200:u.id==='d'&&b.critRate>=78&&b.critMult>=4?130:b.critMult>=5?120:50;
  const validate=plan=>confirmTrainingDose(plan,s,state,5200,verifiedTraining,angel,price,stats);
  return {s,state,proof,p,validate,angel,price,stats};
}

test('the seventh-member budget uses surplus chance first and reprices the entire remaining plan',()=>{
  const {s,state,proof,p,validate}=sevenParty(),saved={raidSpend:{crit_mult_up:{id:'a',amount:150}}};
  const get=item=>trainingPlan(proof,s,item,5200,saved.raidSpend);
  const rate=get('crit_rate_up');
  assert.deepEqual([rate.id,rate.amount,rate.used,rate.party],['d',96,948,7]);
  assert.equal(get('crit_mult_up'),undefined);
  assert.equal(get('speed_up'),undefined);
  const req={...rate,proof,stock:126};
  assert.equal(validate(req),true);
  for (const change of [{party:5},{amount:97},{item:'crit_mult_up'},{id:'e'},{used:944}])
    assert.equal(validate({...req,...change}),false);
  state.satellite.byUnit.e.equipped=8;
  assert.equal(validate(req),false);
  state.satellite.byUnit.e.equipped=9;
  noteTraining(saved,rate);
  assert.equal(get('crit_rate_up'),undefined);
  const q=p.picks[0];
  q.rateUsed=state.units.d.permanentItemUses.crit_rate_up=1044;
  q.rate=p.rate=1356;
  assert.equal(get('crit_rate_up').used,1044);
  assert.equal(validate({...get('crit_rate_up'),stock:126,proof}),true);
  q.rateUsed=state.units.d.permanentItemUses.crit_rate_up=2400;
  q.rate=p.rate=0;
  assert.equal(get('crit_rate_up'),undefined);
  const mult=get('crit_mult_up');
  assert.equal(mult.amount,50);
  assert.equal(validate({...mult,stock:66,proof}),true);
  noteTraining(saved,mult);
  assert.equal(get('crit_mult_up'),undefined);
  q.multUsed=state.units.d.permanentItemUses.crit_mult_up=100;
  q.mult=0;
  p.mult=200;
  const partner=get('crit_mult_up');
  assert.equal(partner.id,'e');
  assert.equal(validate({...partner,stock:66,proof}),true);
  noteTraining(saved,partner);
  assert.deepEqual(saved.raidSpend.seven.crit_mult_up,{d:50,e:50});
  assert.equal(saved.raidSpend.crit_mult_up.amount,150);
});

test('a seven-person plan must clear both stages without borrowed evidence or a different leader',()=>{
  for (const edit of [
    ({s})=>s.rateCapped='b',({p})=>p.rate++,({p})=>p.speed=1,({p})=>p.expected=.2,
    ({p})=>p.picks[1].check.hits[1]=962,({p})=>p.picks[1].best=8,({p})=>p.picks[0].rateUsed++,
    ({p})=>p.picks[0].prep={},({p})=>p.picks[0].rate=-1,({p})=>p.picks[1].mult=201
  ]) {
    const f=sevenParty();
    edit(f);
    assert.equal(verifiedTraining(f.proof,f.s,5200),false);
  }
});

test('a lost reply recovers the exact seven-member allocation once in its own ledger',async()=>{
  const {s,proof,validate}=sevenParty();
  const d=new Dosing();
  d.rounds=[{},{},{}];
  d.pick=()=> 'crit_rate_up';
  let disk,receipt;
  d.persist=x=>disk=structuredClone(x);
  await assert.rejects(d.attempt({canDose:true,dose:async p=>{
    assert.equal(validate(p),true);
    assert.equal(disk.pending.party,7);
    receipt={...disk.pending,result:{verified:true,field:'critRate',before:{used:948,stock:126,stat:48.96},
      after:{used:1044,stock:30,stat:50.88}}};
    throw Error('lost reply');
  }},s,5100,()=>false,[],proof),/lost reply/);
  const resumed=new Dosing(disk),lookup={doseReceipt:async()=>receipt};
  assert.equal((await resumed.reconcile(lookup,s,12000)).training,true);
  assert.equal(await resumed.reconcile(lookup,s,15000),undefined);
  assert.deepEqual(disk.raidSpend,{seven:{crit_rate_up:{d:96}}});
});

test('overlap the last equal pack requirements only with a verified stage 20 supply',()=>{
  const {s,state,p,proof,validate}=sevenParty();
  const q=p.picks[0],uses=state.units[q.id].permanentItemUses;
  const get=item=>trainingPlan(proof,s,item,5200);
  const setRate=n=>{
    p.rate=q.rate=n;
    q.rateUsed=uses.crit_rate_up=2400-n;
  };
  setRate(300);
  assert.equal(get('crit_mult_up'),undefined);
  for (const stock of [50,150]) {
    s.items.crit_mult_up=stock;
    s.supply20=s.supply20Extra=false;
    s.stage20Pack=true;
    const power=get('crit_mult_up');
    assert.equal(power.amount,50);
    assert.equal(get('crit_rate_up').amount,96);
    const request={...power,stock,proof};
    assert.ok(validate(request));
    assert.equal(validate({...request,item:'speed_up'}),false);
    setRate(301);
    assert.ok(get('crit_mult_up'));
    assert.ok(validate(request));
    s.items.crit_rate_up=50;
    assert.equal(get('crit_mult_up'),undefined);
    assert.equal(validate(request),false);
    s.items.crit_rate_up=126;
    setRate(299);
    assert.ok(validate(request));
    s.stage20Pack=false;
    assert.equal(validate(request),false);
    assert.equal(get('crit_mult_up'),undefined);
    assert.ok(get('crit_rate_up'));
  }
});

test('confirm the short rate target on the exact owner and reject a shifted endpoint',()=>{
  const {s,state,p,proof,validate}=sevenParty();
  const [d,e]=p.picks;
  d.rateUsed=state.units.d.permanentItemUses.crit_rate_up=2400;
  d.rate=0;
  e.rateUsed=state.units.e.permanentItemUses.crit_rate_up=50;
  p.rate=e.rate=350;
  const spent={seven:{crit_rate_up:{d:900,e:50}}};
  const get=()=>trainingPlan(proof,s,'crit_rate_up',5200,spent);
  const req={...get(),stock:126,proof};
  assert.equal(req.id,'e');
  assert.ok(validate(req));
  assert.equal(validate({...req,id:'d'}),false);
  p.rate=e.rate=351;
  assert.equal(get(),undefined);
  assert.equal(validate(req),false);
});

test('only a verified solo training request can use room hidden by shared critical bonuses',t=>{
  globalThis.window={battleStageReady:true,addEventListener(){},gameApi:{onWindowState(fn){fn({focused:false});}}};
  globalThis.document={hasFocus:()=>false,querySelector:()=>null,querySelectorAll:()=>[]};
  t.after(()=>{delete globalThis.window;delete globalThis.document;});
  const {state,p,angel,price,stats}=sevenParty();
  const {a,d}=state.units;
  Object.assign(state,{starterSelectionDone:true,endingState:{},battleMode:'normal',battlePhase:'result',
    damageClockSeconds:10,battleTimer:0,resultTimer:9,fever:{charge:0},equipment:{byUnit:{}},
    lastBattleDamage:{byUnit:{a:100},total:100},itemInventory:{crit_rate_up:54},challengeProgress:{stages:{}}});
  let i=0;
  for (const u of Object.values(state.units)) {
    u.position=i++;
    u.element='water';
    u.baseCritRate=30;
    u.permanentItemUses??={crit_rate_up:0};
  }
  a.baseCritRate=100;
  d.relicBonuses={rate:90};
  d.achievementBonuses={rate:90};
  d.rowElementBonus={multipliers:{rate:90}};
  d.starMultiplier=1;
  d.pinBonuses={rate:0};
  const calc=(b,gear,favorite,row,buffs,relics,star,achievements,pins)=>({
    critRate:Math.min(100,b.critRate*(star??1)+(row?.rate||0)+(relics?.rate||0)+
      (achievements?.rate||0)+(pins?.rate||0)),critMult:b.critMult});
  let calls=0;
  const api=observe(state,()=>[],null,()=>false,()=>null,()=>1,null,
    u=>u.id==='a'?{speed:50,critRate:100,critMult:5}:stats(u),null,null,price,null,angel,null,
    (id,item,n)=>{calls++;state.itemInventory[item]-=n;state.units[id].permanentItemUses[item]+=n;return true;},calc);
  window[Symbol.for('kawaiipedia.background.guard.v1')].idleAt=0;
  const snap=api.snapshot();
  const proof={...snap,at:Date.now(),plan:p,revision:snap.collection?.revision,star:snap.collection?.starRevision};
  const offer=trainingPlan(proof,snap,'crit_rate_up',Date.now());
  assert.equal(offer?.amount,54);
  const req={...snap,...offer,proof,stock:54};
  assert.equal(api.dose({...req,training:false,amount:1}),null);
  assert.equal(api.dose({...req,party:5}),null);
  d.pinBonuses.rate=90;
  assert.equal(api.dose(req),null);
  d.pinBonuses.rate=0;
  d.starMultiplier=3;
  assert.equal(api.dose(req),null);
  d.starMultiplier=1;
  assert.equal(api.dose(req)?.verified,true);
  assert.equal(calls,1);
});

test('temporarily blocked training cannot feed the same critical stock to an ordinary fallback',async()=>{
  for (const diff of [{fever:{charge:1650}},{waiting:[['guest',35]]}]) {
    const {s,proof}=sevenParty(),busy={...s,...diff};
    const d=new Dosing(),api={canDose:true,simulate:assert.fail,dose:assert.fail};
    d.pick=()=> 'crit_rate_up';
    d.rounds=[{},{},{}];
    const event=await d.attempt(api,busy,5100,()=>false,[],proof);
    assert.equal(event.reason,'training window');
    assert.equal(d.hold.crit_rate_up,5100+s.resultLeft*1000);
    assert.equal(d.hold.attack_up,undefined);
    assert.equal(d.saved.pending,undefined);
    assert.equal(verifiedTraining(proof,busy,5100),false);
    assert.equal(trainingPlan(proof,s,'crit_rate_up',25100).amount,96);
    for (const [state,now,spent] of [[{...busy,epoch:8},5100],[busy,125001],
      [{...busy,rateCapped:'x'},5100],[busy,5100,{seven:{crit_rate_up:{d:49}}}]]) {
      const report={};
      assert.equal(trainingPlan(proof,state,'crit_rate_up',now,spent,report),undefined);
      assert.equal(report.reserveRate,undefined);
    }
  }
});

test('a 110/100 route with 104/54 in hand saves one clear and blocks a second carry dose',async t=>{
  t.mock.method(Date,'now',()=>5200);
  const {s,state,p,proof,validate}=sevenParty(),[d,e]=p.picks;
  p.rate=d.rate=110;
  d.rateUsed=state.units.d.permanentItemUses.crit_rate_up=2290;
  p.mult=d.mult=100;
  e.mult=0;
  e.multUsed=state.units.e.permanentItemUses.crit_mult_up=200;
  s.stage20Pack=true;
  s.items={attack_up:50,crit_rate_up:104,crit_mult_up:54,speed_up:13};
  const plan=()=>trainingPlan(proof,s,'crit_mult_up',5200);
  const dose=plan();
  assert.equal(dose.amount,50);
  assert.equal(validate({...dose,proof,stock:54}),true);
  const first={verified:true,item:'attack_up',amount:50,id:'a',after:{stock:0},endTick:20,
    observedShare:1,share:1,backlog:true};
  const dosing=new Dosing({last:5200,study:{...first,after:[]},recent:first,flow:{
    epoch:s.epoch,stock:{...s.items,attack_up:0},changes:[{at:5200,item:'attack_up',count:-50}]}});
  let reads=0;
  const api={canDose:true,read:async()=>{reads++;return {paused:true}}};
  const pair=()=>dosing.pairPower(api,s,first,Array(3).fill({damage:100,byUnit:{a:100}}),()=>false,proof);
  await pair();
  assert.equal(reads,0);
  s.items.crit_rate_up=59;
  await pair();
  assert.equal(reads,1);
  for (const [r,m,allow] of [[59,54,false],[60,54,true],[104,49,false],[104,50,true],
      [110,100,true],[104.1,50,false],[110,-1,false],[undefined,50,false],[110,NaN,false]]) {
    s.items.crit_rate_up=r;
    s.items.crit_mult_up=m;
    assert.equal(!!plan(),allow);
  }
});

test('a blocked training window can preview attack without touching the critical queue',async()=>{
  for (const mode of ['held','open','changed']) {
    const {s,proof}=sevenParty();
    const battle={...s,battleLeft:9,phase:'battle',fever:{charge:mode==='open'?100:1680},
      items:{attack_up:52,crit_rate_up:126,crit_mult_up:0,speed_up:0}};
    const d=new Dosing({last:0,usedAt:{crit_rate_up:500,attack_up:1000}});
    d.rounds=[{},{}];
    const state={...battle,phase:'result'};
    assert.equal(d.due(state,51000),'crit_rate_up');
    const policy={training:proof,forecast:proof.plan.base,advanceWindow:()=>null};
    if (mode==='changed') proof.epoch++;
    let calls=0;
    const api={canDose:true,simulate:async()=>{calls++;return {epoch:-1};}};
    const preview=await d.prepare(api,battle,51000,()=>false,false,policy);
    assert.equal(calls,mode==='held'?1:0);
    assert.equal(preview?.item,mode==='held'?'attack_up':undefined);
    assert.equal(preview?.behindTraining,mode==='held'?true:undefined);
    assert.equal(d.due(state,51000),'crit_rate_up');
    assert.equal(d.hold.crit_rate_up,undefined);
    if (mode==='held') {
      d.rounds.push({});
      assert.equal((await d.attempt(api,state,61000,()=>false,[],proof)).reason,'training window');
      assert.equal(d.pick(state,61000),'attack_up');
      assert.equal(d.saved.pending,undefined);
    }
  }
});
