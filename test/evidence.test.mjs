import test from 'node:test';
import assert from 'node:assert/strict';
import { Evidence,battleReceipt } from '../evidence.mjs';
import { Policy } from '../policy.mjs';

test('do not credit a click with a gain before the game confirms it', () => {
  const e = new Evidence();
  const s = { roster:109, epoch: 1 };
  e.expect(s, {action:'recruit', value:'r'}, 0);
  assert.deepEqual(e.update(s, 3000), []);
  assert.equal(e.update({...s,roster:110}, 4500)[0].result,'observed');
  assert.deepEqual(e.update({...s,roster:110}, 7000), []);
  e.expect(s, {action:'recruit',value:'s'}, 8000);
  assert.equal(e.update({...s,roster:111,epoch:2}, 9000)[0].result,'interrupted');
});

test('challenge results match the attempted stage, even on loss', () => {
  const e = new Evidence();
  e.expect({}, {action:'start',value:7}, 1000, 700);
  assert.deepEqual(e.update({challengeResult:{stage:5}}, 34000), []);
  const result = e.update({challengeResult:{stage:7,damage:450,won:false}}, 35000)[0];
  assert.equal(result.forecast,700);
  assert.equal(result.won,false);
});

test('delayed confirmation times out with no credit', () => {
  const e = new Evidence();
  e.expect({equipped:'a'}, {action:'equip'}, 0);
  assert.equal(e.update({equipped:'a'}, 16000)[0].result,'unconfirmed');
});

test('challenge estimate falls back to observed median without simulation', () => {
  const p = new Policy();
  p.damage = [120,260,100,2000,150];
  assert.equal(p.estimate(),450);
  p.forecast = 300;
  assert.equal(p.estimate(),345);
});

test('a lone normal result carries one fifth of the full five-round weight',()=>{
  const p=Object.assign(new Policy(),{forecast:1000});
  assert.equal(p.estimate(),1000);
  for (const expected of [1030,1060,1090,1120,1150,1150]) {
    p.damage.push(500);
    assert.equal(p.estimate(),expected);
    assert.equal(p.sealEstimate().fixedWeight,1150);
  }
  p.damage=[500];
  assert.deepEqual(p.sealEstimate(),{native:1000,rounds:1,observed:1500,weight:0.06,
    estimate:1030,fixedWeight:1150});
});

test('reconnect can observe an ongoing timed battle once without sending an action',()=>{
  const before={epoch:4,play:4400,items:{attack_up:11}};
  for (const req of [{action:'solo',value:'m',prediction:{id:'m',predicted:14306131,tier:8}},
    {action:'start',value:7}]) {
    const receipt=battleReceipt(22,before,req,775720221);
    const sent={time:new Date(1000).toISOString(),event:req.action,target:req.value,success:true,
      prediction:req.prediction,receipt:JSON.parse(JSON.stringify(receipt))};
    const s={epoch:4,play:4406,mode:req.action==='solo'?'solo':'challenge',phase:'battle'};
    const e=new Evidence();
    e.resume([sent,{event:'stopped'}],22,s,6500);
    assert.deepEqual(e.update(s,8000),[]);
    const result={...s,phase:'result',solo:{id:'m',before:7,equipped:8,damage:13873871},
      challengeResult:{stage:7,won:true,rewards:[{item:'attack_up',count:10}]},items:{attack_up:21}};
    const [outcome]=e.update(result,34000);
    assert.equal(outcome.resumed,true);
    assert.equal(outcome.result,'observed');
    if (s.mode==='solo') assert.equal(outcome.improved,true);
    else {
      assert.equal(outcome.inventoryConfirmed,true);
      assert.equal(outcome.forecast,775720221);
    }
    assert.deepEqual(e.update(result,36000),[]);
    for (const [events,pid,change,time] of [
      [[sent,outcome]],[[sent,{event:'control-change'}]],[[sent],23],[[sent],22,{epoch:5}],
      [[sent],22,{focused:true}],[[sent],22,{mode:'normal'}],[[sent],22,{play:1}],
      [[sent],22,{},91000],[[{...sent,receipt:undefined}]]
    ]) {
      const other=new Evidence();
      other.resume(events,pid??22,{...s,...change},time??8000);
      assert.deepEqual(other.pending,[]);
    }
    const lost=new Evidence();
    lost.resume([sent],22,s,6500);
    assert.equal(lost.update({...result,mode:'normal'},50000)[0].result,'unconfirmed');
  }
  assert.equal(battleReceipt(22,before,{action:'gear'}),undefined);
});

test('only reconnect to the same post-ending stage and check each first-clear reward',()=>{
  const items={attack_up:7,speed_up:6,crit_rate_up:165,crit_mult_up:20};
  const before={epoch:4,play:4400,items};
  for (const target of [11,12,13,14,20,21,30,31,40,41,45,46]) {
    const receipt=battleReceipt(22,before,{action:'start',value:target},5e12);
    const e={time:new Date(1000).toISOString(),event:'start',target,success:true,receipt};
    const s={...before,play:4406,mode:'challenge',phase:'battle',battleStage:target};
    const tracker=new Evidence();
    tracker.resume([e],22,{...s,battleStage:target+1},6500);
    assert.deepEqual(tracker.pending,[]);
    tracker.resume([e],22,s,6500);
    if (target===11 || target===46) {
      assert.deepEqual(tracker.pending,[]);
      continue;
    }
    const rewards=Object.keys(items).map(item=>({item,count:100}));
    const after=Object.fromEntries(Object.entries(items).map(([k,n])=>[k,n+100]));
    const outcome=tracker.update({...s,phase:'result',items:after,
      challengeResult:{stage:target,won:true,rewards}},33000);
    assert.equal(outcome[0].inventoryConfirmed,true);
    assert.equal(outcome[0].resumed,true);
  }
});

const beforeGear={epoch:1,equipped:'first',worn:{x:{weapon:'f',jewel:'a'},y:{weapon:'p'},z:{}}};
const afterGear={epoch:1,equipped:'second',worn:{x:{weapon:'p',jewel:'b'},y:{weapon:'p'},z:{}}};
const best={action:'equip',bestUnits:['x','y','z','x'],omitInactive:['z'],omitOwner:'y'};

test('match equipment changes to selected owners including a double and a partial read',()=>{
  const e=new Evidence();
  e.resume([],3,beforeGear,800);
  e.expect(beforeGear,best,1000);
  const partial={...afterGear,equipped:'partial',worn:{...afterGear.worn,x:{weapon:'p',jewel:'a'}}};
  assert.deepEqual(e.update(partial,1200),[]);
  const [ok]=e.update(afterGear,1500);
  assert.equal(ok.result,'observed');
  assert.deepEqual(ok.slots,[{id:'x',slot:'weapon',from:'f',to:'p'},{id:'x',slot:'jewel',from:'a',to:'b'}]);
  e.expect(afterGear,{action:'equip',bestUnits:['x']},2000);
  const [reverse]=e.update(partial,2250);
  assert.deepEqual(reverse.slots,[{id:'x',slot:'jewel',from:'b',to:'a',reversedAfterMs:750}]);
});

test('unexpected owners, missing slots and unselected changes are not credited',()=>{
  for(const worn of [{...afterGear.worn,y:{weapon:'t'}},{x:afterGear.worn.x},
    {...afterGear.worn,x:{weapon:null,jewel:'b'}},{...afterGear.worn,x:{weapon:'p',jewel:'a'}}]){
    const e=new Evidence();
    e.expect(beforeGear,best,1000);
    assert.deepEqual(e.update({...afterGear,worn},1200),[]);
    assert.equal(e.update({...afterGear,worn},17000)[0].result,'unconfirmed');
    assert.equal(e.recentGear.size,0);
  }
});

test('only report a recent reversal in the same game and control period after maintenance',()=>{
  const e=new Evidence();
  e.resume([],3,beforeGear,900);
  e.expect(beforeGear,best,1000);
  const [outcome]=e.update(afterGear,1500);
  const log=[{...outcome,time:new Date(1500).toISOString()}];
  for (const [pid,epoch,at,elapsed] of [[3,1,41500,40000],[4,1,61500],[3,2,61500],[3,1,901501]]){
    const f=new Evidence();
    f.resume(log,pid,{...afterGear,epoch},at-1000);
    f.expect({...afterGear,epoch},best,at-500);
    const [answer]=f.update({...beforeGear,epoch},at);
    assert.equal(answer.slots.length,2);
    assert.ok(answer.slots.every(slot=>slot.reversedAfterMs===elapsed));
  }
});

test('a recovered direct launch observes only its exact live stage, including early seals',()=>{
  const receipt={pid:7,epoch:2,play:5,items:{attack_up:6},forecast:3000};
  const e={time:new Date(1000).toISOString(),event:'start',success:true,target:7,recovered:true,receipt};
  for(const stage of [undefined,6,7]) {
    const s={epoch:2,play:10,mode:'challenge',phase:'battle',battleStage:stage};
    const tracker=new Evidence();
    tracker.resume([e],7,s,6000);
    assert.equal(tracker.pending.length,Number(stage===7));
    if(stage!==7) continue;
    const result={...s,phase:'result',items:{attack_up:16},
      challengeResult:{stage:7,won:true,rewards:[{item:'attack_up',count:10}]}};
    const [outcome]=tracker.update(result,33000);
    assert.equal(outcome.resumed,true);
    assert.equal(outcome.inventoryConfirmed,true);
    assert.deepEqual(tracker.update(result,34000),[]);
  }
});

test('only request a support check on a single still worn weapon in the same control period',()=>{
  const e=new Evidence(),request={action:'equip',bestUnits:['x','y']};
  e.noteGear([{id:'x',slot:'weapon',from:'a',to:'f'}],1,100);
  assert.deepEqual(e.recentWeapons(beforeGear,request,900100),[{unitId:'x',slot:'weapon',from:'f',to:'a'}]);
  for (const patch of [{omitOwner:'x'},{action:'cancel'},{omitInactive:['x']},{bestUnits:['x','x']}])
    assert.deepEqual(e.recentWeapons(beforeGear,{...request,...patch},200),[]);
  for (const [s,at] of [[beforeGear,900101],[beforeGear,100],[afterGear,300],[{...beforeGear,epoch:3},200]])
    assert.deepEqual(e.recentWeapons(s,request,at),[]);
  e.expect(beforeGear,{...request,omitUnstable:['x']},500);
  const changed={...beforeGear,equipped:'third',worn:{...beforeGear.worn,y:{weapon:'fresh'}}};
  assert.deepEqual(e.update(changed,1000)[0].slots,[{id:'y',slot:'weapon',from:'p',to:'fresh'}]);
});

test('both protected owners are excluded from reversal probes and expected gear writes',()=>{
  const evidence=new Evidence();
  const request={action:'equip',bestUnits:['a','b','c','d'],omitOwner:'a',omitPartner:'b',omitInactive:['d']};
  const s={epoch:1,worn:{}};
  for(const id of request.bestUnits) {
    s.worn[id]={weapon:'after'};
    evidence.recentGear.set(id+'/weapon',{from:'before',to:'after',epoch:1,at:10});
  }
  assert.deepEqual(evidence.recentWeapons(s,request,20).map(c=>c.unitId),['c']);
  evidence.expect(s,request,20);
  assert.deepEqual(evidence.pending[0].selected,['c']);
});

test('qualification needs a native unlock and rematch needs matching party, tier and worn bonus',()=>{
  const report=(solo,kind='rematch',diff={})=>{
    const e=new Evidence(),s={epoch:3,mode:'solo'};
    const prediction={route:{kind,won:1,members:['a','b','c']},tier:kind==='rematch'?2:10};
    e.expect(s,{action:'solo',value:'a',prediction},0);
    return e.update({...s,solo,...diff},20200)[0];
  };
  const raid={id:'a',raid:true,before:1,best:2,members:3,equipped:12,joined:1};
  assert.equal(report(raid).verified,true);
  for (const diff of [{before:0},{best:1},{equipped:10},{members:2}])
    assert.equal(report({...raid,...diff}).verified,false);
  assert.equal(report(raid,'qualify'),undefined);
  assert.equal(report(raid,'rematch',{epoch:4}).result,'interrupted');
  const ally={id:'a',qualified:true,before:4,best:10,equipped:11};
  assert.equal(report(ally),undefined);
  assert.equal(report(ally,'qualify').qualified,true);
  for (const diff of [{best:9},{qualified:false},{equipped:10}])
    assert.equal(report({...ally,...diff},'qualify').qualified,false);
});

test('angel recruitment needs an added roster member with the earned ID at its native position',()=>{
  const evidence=new Evidence();
  const s={epoch:2,roster:275,angelReady:{id:'x',tier:1,position:275,name:'X'}};
  evidence.expect(s,{action:'angel',value:'x'},0);
  const next={epoch:2,roster:276,ranks:{x:1},positions:{x:275}};
  for(const diff of [{roster:275},{ranks:{y:1}},{angelReady:s.angelReady}])
    assert.deepEqual(evidence.update({...next,...diff},500),[]);
  const result=evidence.update(next,1000)[0];
  assert.equal(result.verified,true);
  assert.equal(result.tier,1);
  assert.equal(result.level,1);
});

test('training does not claim a qualification or spend the later qualifying cooldown',()=>{
  const e=new Evidence(),p=new Policy(),s={epoch:3,mode:'solo'};
  const request={action:'solo',value:'a',prediction:{route:{kind:'train'},tier:9,predicted:120}};
  e.expect(s,request,0);
  p.done(s,request,true,1000);
  const [result]=e.update({...s,solo:{id:'a',before:0,best:9,equipped:9}},22000);
  const free={...request,prediction:{tier:9,route:{kind:'free',won:8}}};
  e.expect(s,free,23000);
  assert.equal(e.update({...s,solo:{id:'a',before:0,best:9,equipped:9}},44000)[0].prepared,true);
  e.expect(s,free,45000);
  assert.equal(e.update({...s,solo:{id:'a',qualified:true,before:0,best:10,equipped:18}},66000)[0].qualified,true);
  assert.equal(result.prepared,true);
  assert.equal(result.qualified,undefined);
  assert.equal(p.soloAt.a,undefined);
  assert.equal(p.soloAt['train/a'],1000);
});

test('extend review only after observing a complete weapon round trip in this control period',()=>{
  const x={id:'x',slot:'weapon',from:'a',to:'f'},back={...x,from:'f',to:'a'};
  const at=3600100,request={action:'equip',bestUnits:['x']};
  const s={epoch:1,worn:{x:{weapon:'a'}}};
  const history=[x,back].map((v,i)=>({time:new Date(i?at:100).toISOString(),event:'outcome',
    action:'equip',result:'observed',slots:[v],pid:9,epoch:1}));
  const last=at+1800000,e=new Evidence();
  e.resume(history,9,s,last);
  assert.deepEqual(e.recentWeapons(s,request,last),[
    {unitId:'x',slot:'weapon',from:'a',to:'f',repeated:true}]);
  assert.deepEqual(e.recentWeapons(s,request,last+1),[]);
  for (const change of [{pid:10},{result:'interrupted'},{epoch:2},{time:new Date(99).toISOString()},
    {slots:[{...x,to:'other'}]}]) {
    const probe=new Evidence();
    probe.resume([{...history[0],...change},history[1]],9,s,last-1);
    assert.deepEqual(probe.recentWeapons(s,request,last),[]);
  }
  e.noteGear([{...x,to:'new'}],1,last+100);
  s.worn.x.weapon='new';
  assert.deepEqual(e.recentWeapons(s,request,last+120),[{unitId:'x',slot:'weapon',from:'new',to:'a'}]);
});
