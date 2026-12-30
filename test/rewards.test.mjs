import test from 'node:test';
import assert from 'node:assert/strict';
import { Policy,qualifySupply } from '../policy.mjs';
import { repeatTargets, valueRewards,lostPower,worthPack } from '../rewards.mjs';
import { Evidence } from '../evidence.mjs';
import { Dosing } from '../dosing.mjs';

const repeat=[
  {item:'attack_up',id:1,hp:140000,count:1},
  {item:'attack_up',id:4,hp:20500000,count:3},
  {item:'crit_rate_up',id:5,hp:31500000,count:3},
  {item:'attack_up',id:7,hp:600000000,count:10},
  {item:'attack_up',id:11,hp:10,count:100}
];
const s={mode:'normal',phase:'result',view:'home',resultLeft:9,endTick:500,levels:4500,
  inv:0,epoch:1,invites:[],fever:{charge:600},gear:1,repeat,seals:repeat.map(()=>[1]),
  nextSeal:7,nextHp:600000000,canChallenge:true,items:{attack_up:21,crit_rate_up:1}};

test('replay the low-stock conflict without crediting the interrupted battle or skipping a first clear',()=>{
  const ledger={attackStreak:1,last:0,recent:{item:'attack_up',amount:6}};
  const dosing=new Dosing(ledger);
  const p=Object.assign(new Policy(),{forecast:2861692923});
  const state={...s,seals:[...Array(6).fill([1]),[7,2548688405]],nextSeal:8,nextHp:5e9,
    endTick:70703,items:{attack_up:3,crit_rate_up:60},contributions:{a:1}};
  for (const damage of [1083317762,865931300]) {
    dosing.record(state,{event:'round',damage});
    p.damage.push(damage);
  }
  assert.ok(dosing.reserve(state,115223));
  assert.ok(!p.refillWindow(state,115223,ledger));
  state.endTick=70803;
  dosing.record(state,{event:'round',damage:1103904425});
  p.damage.push(1103904425);
  const now=135366;
  assert.ok(dosing.reserve(state,now));
  // A stock of 60 is now a backlog. The guaranteed refill still gets
  // its comparison before spending either type at the same settlement.
  assert.equal(dosing.pick(state,now),'crit_rate_up');
  assert.equal(dosing.pick({...state,items:{attack_up:3,crit_rate_up:30}},now),'attack_up');
  assert.ok(p.refillWindow(state,now,ledger));
  assert.equal(p.decide(state,now,true,false,true),undefined);
  assert.ok(p.pricing(state,now).some(t=>t.id===7 && t.count===10));
  for (const diff of [{study:{}},{pending:{}},{attackStreak:3},{recent:{item:'speed_up'}}])
    assert.equal(p.refillWindow(state,now,{...ledger,...diff}),false);
  for (const diff of [{paused:true},{focused:true},{invites:[1]},{fever:{running:true}},
    {items:{attack_up:6}},{resultLeft:6},{forecast:1,nextHp:2e9},{seals:[...Array(6).fill([1]),[1,2e9]]}])
    assert.equal(p.refillWindow({...state,...diff},now,ledger),false);
  assert.ok(p.refillWindow({...state,items:{attack_up:0}},now,ledger));
  const pick={id:7,item:'attack_up',count:10,gain:0.032};
  p.review={epoch:1,levels:4500,endTick:70803,at:now,values:[pick]};
  assert.equal(p.decide(state,now,true),undefined);
  const reviewed={...state,resultLeft:5};
  assert.ok(p.refillWindow(reviewed,now+1000,ledger));
  const req=p.decide(reviewed,now+1000,true,false,true);
  assert.equal(req.value,7);
  assert.ok(req.prediction.refill);
  assert.equal(p.decide({...state,invites:[2]},now,true,false,true).action,'invite');
  for (const diff of [{gain:0.009},{count:3},{stress:{}},{item:'crit_rate_up',id:5}]) {
    p.review.values=[{...pick,...diff}];
    assert.equal(p.decide(state,now,true,false,true),undefined);
  }
  assert.equal(p.refillWindow({...state,endTick:70903},now+20000,ledger),false);
  p.damage.push(1e9,1e9);
  assert.ok(p.decide({...state,nextHp:2e9},now,true,false,true).advance);
  p.lastSeal=now;
  assert.equal(p.refillWindow(state,now+10000,ledger),false);
});

test('recheck only a fresh result that would otherwise lose a refill or first clear',()=>{
  const p=Object.assign(new Policy(),{forecast:3416938532,lastSeal:0,
    damage:[658744082,596395285,917599468,1538336518]});
  const ledger={attackStreak:2,recent:{item:'attack_up',amount:6}};
  const state={...s,canChallenge:false,endTick:85104,nextSeal:8,nextHp:5e9,resultLeft:9.7,
    items:{attack_up:5},seals:[...Array(6).fill([1]),[12,4817396596]]};
  const now=190662;
  assert.equal(p.challengeRecheck(state,now,ledger,true),'refill');
  assert.equal(p.refillWindow(state,now,ledger),false);
  assert.equal(p.decide(state,now,true),undefined);
  assert.equal(p.challengeRecheck(state,now,ledger,false),undefined);
  assert.equal(p.challengeRecheck(state,170000,ledger,true),undefined);
  for (const diff of [{resultLeft:7.9},{focused:true},{paused:true},{invites:[3]},
    {fever:{running:true}},{fever:{charge:1751}},{canChallenge:true},{items:{attack_up:6}}])
    assert.equal(p.challengeRecheck({...state,...diff},now,ledger,true),undefined);
  const live={...state,canChallenge:true,resultLeft:9.1};
  assert.ok(p.refillWindow(live,now+550,ledger));
  assert.ok(p.pricing(live,now+550).some(t=>t.id===7));
  p.forecast=5.1e9;
  p.damage=Array(5).fill(1.7e9);
  assert.equal(p.challengeRecheck(state,now,ledger,false),'advance');
  assert.equal(p.decide(state,now,true),undefined);
  assert.equal(p.decide({...live,focused:true},now+550,true),undefined);
  assert.equal(p.decide(live,now+550,true).advance,true);
});

test('allow a second read for a delayed seal button without ever starting on a disabled button',()=>{
  const p=Object.assign(new Policy(),{forecast:24338155688,
    damage:[7850160522,7820027475,9700280389,6573166498]});
  const state={...s,nextSeal:9,nextHp:25e9,endTick:179008,canChallenge:false,resultLeft:9.87};
  const sample={event:'round'};
  const first=p.challengePoll(state,100,{},false,sample);
  assert.deepEqual(first,{reason:'advance',epoch:1,endTick:179008,attempt:1,at:100,delay:550});
  const late={...state,resultLeft:9.283};
  const again=p.challengePoll(late,684,{},false,null,first);
  assert.deepEqual(again,{...first,attempt:2,delay:700});
  assert.equal(p.challengePoll(late,900,{},false,null,again),undefined);
  assert.equal(p.challengePoll(late,1100,{},false,null,first),undefined);
  assert.equal(p.challengePoll(late,684,{},false,{event:'excluded-round'}),undefined);
  for (const diff of [{epoch:2},{endTick:179108},{mode:'challenge'},{view:'other'},{paused:true},
    {focused:true},{invites:[4]},{fever:{ready:true}},{canChallenge:true},{resultLeft:7.99}])
    assert.equal(p.challengePoll({...late,...diff},684,{},false,null,first),undefined);
  p.damage.push(1);
  assert.equal(p.estimate(),Math.round(.7*24338155688+.9*7820027475));
  assert.equal(p.readyToAdvance(late,1384),false);
  assert.equal(p.decide(late,1384).action,'gear');
  assert.ok(p.decide({...late,canChallenge:true},1384).advance);
  p.forecast=1e9;
  assert.equal(p.challengePoll(late,684,{},false,null,first),undefined);
});

test('filter by confirmed clears, observed shortfalls and guaranteed reward size',()=>{
  const ids=(hp,ratios)=>repeatTargets(s,hp,ratios).map(x=>x.id);
  assert.deepEqual(ids(120e6),[4,5]);
  assert.deepEqual(ids(120e6,[0.2,0.6,0.9,1.3]),[4]);
  assert.deepEqual(ids(30e6),[1]);
  assert.deepEqual(ids(2e12),[4,5]);
});

test('stress a larger cleared reward against recent forecast errors while retaining the fallback',async()=>{
  const seals=[[1],[1],[1],[12,777e6],[1],[3],[1,669e6],[0]];
  const live={...s,seals,nextSeal:8,nextHp:5e9};
  const history=[0.989,1.331,1.130,0.881,1.033,0.764,0.793,1.142,1.056,0.936,0.863];
  const forecast=884e6;
  const targets=repeatTargets(live,800e6,history,forecast);
  assert.deepEqual(targets.map(x=>x.id),[4,5,7]);
  assert.deepEqual(targets.at(-1).stress,{control:800e6,covered:9,total:11,weight:9/13,fallback:4});
  for (const args of [
    [live,800e6,history], [live,800e6,history.slice(-7),forecast],
    [live,800e6,history,760e6], [live,800e6,[...history,0.6],forecast],
    [live,800e6,[...Array(7).fill(0.6),1],forecast],
    [{...live,seals:seals.slice(0,6)},800e6,history,forecast],
    [{...live,repeat:repeat.filter(x=>x.item!=='attack_up'||x.id>=7)},800e6,history,forecast]
  ]) assert.ok(!repeatTargets(...args).some(t=>t.id===7 || t.id>10));
  const priced=async win=>{
    const unit={name:'A',id:'a',rawAttack:100,uses:{attack_up:0},dps:3,base:{critRate:20,critMult:3}};
    const api={read:async()=>live,simulate:async(_,n,p)=>({epoch:1,units:[unit],
      damage:!p?100:p.rewardStage===4?103:win})};
    return valueRewards(api,live,targets);
  };
  const [best]=await priced(110);
  assert.equal(best.id,7);
  assert.equal(best.gain,best.winGain*9/13);
  assert.equal((await priced(104))[0].id,4);
  const strategy=Object.assign(new Policy(),{ratios:history,forecast,damage:[210e6,240e6]});
  assert.ok(!strategy.repeats(live).some(t=>t.id===7));
  strategy.damage.push(255e6);
  assert.ok(strategy.repeats(live).some(t=>t.id===7));
  strategy.observeChallenge({damage:450e6,forecast});
  assert.ok(!strategy.repeats(live).some(t=>t.id===7));
});

test('reward preview prices unowned inventory and ignores stale sessions and zero-roll noise',async()=>{
  const unit={name:'A',id:'a',rawAttack:100,uses:{attack_up:0},dps:3,base:{critRate:20,critMult:3}};
  const api={read:async()=>s,simulate:async(_,n,plan)=>{
    if(plan) assert.equal(plan.rewardStage,4);
    return {epoch:1,units:[unit],damage:plan?110:100};
  }};
  const targets=repeatTargets(s,120e6);
  const prices=await valueRewards(api,{...s,items:{}},targets);
  assert.equal(prices[0].id,4);
  assert.ok(prices[1].gain>0);
  api.read=async()=>({...s,epoch:2});
  assert.deepEqual(await valueRewards(api,s,targets),[]);
});

test('farm the highest predicted reward, shorten cooldown only for scarce high gains',()=>{
  const p=Object.assign(new Policy(),{damage:Array(5).fill(5e7),gearId:1,lastSeal:0});
  assert.equal(p.pricing(s,180000).length,2);
  p.review={epoch:1,endTick:500,levels:4500,values:[{id:4,item:'attack_up',gain:0.045}]};
  assert.equal(p.decide(s,180000),undefined);
  assert.equal(p.decide({...s,items:{attack_up:6}},180000).value,4);
  assert.equal(p.decide(s,900000).value,4);
  for(const change of [{endTick:600},{epoch:2},{levels:4501},{fever:{charge:1780}}])
    assert.equal(p.decide({...s,...change},900000),undefined);
});

test('a series of repeat clears cannot keep a qualified new stage waiting indefinitely',()=>{
  const p=Object.assign(new Policy(),{damage:Array(5).fill(200e6),gearId:1,forecast:600e6});
  // Replay observed gaps between four stage-4 starts. The stage-7 estimate here is hypothetical.
  const times=[0,194935,389051,584000];
  for (const time of times) {
    p.done(s,{action:'challenge',value:4,after:700},true,time-2000);
    p.done(s,{action:'start',value:4,after:700},true,time);
    assert.equal(p.lastAdvance,-Infinity);
  }
  const ready=times.at(-1)+180000;
  assert.equal(p.decide(s,ready-1),undefined);
  assert.equal(p.decide({...s,resultLeft:3},ready),undefined);
  assert.equal(p.decide({...s,invites:[3]},ready).action,'invite');
  const req=p.decide(s,ready,true);
  assert.equal(req.advance,true);
  assert.equal(req.value,7);
  p.done(s,req,true,ready);
  assert.equal(p.lastAdvance,-Infinity);
  p.done(s,{action:'start',value:7,after:700},true,ready+2000);
  assert.equal(p.lastAdvance,ready+2000);
  assert.equal(p.decide(s,ready+901999),undefined);
  assert.equal(p.decide(s,ready+902000).value,7);
});

test('match awarded items against inventory, even for multiple reward kinds',()=>{
  for(const actual of [3,4]){
    const e=new Evidence();
    e.expect(s,{action:'start',value:4},0,999);
    const rewards=[{item:'attack_up',count:3},{item:'crit_rate_up',count:3,bonus:true}];
    const result=e.update({...s,items:{attack_up:24,crit_rate_up:actual},
      challengeResult:{stage:4,damage:1000,won:true,rewards}},31000)[0];
    assert.equal(result.inventoryConfirmed,actual===4);
  }
});

test('near a first clear keep three good samples until five are collected',()=>{
  const p=Object.assign(new Policy(),{damage:Array(3).fill(250e6),gearId:1,lastSeal:0});
  assert.deepEqual(p.pricing(s,900000),[]);
  p.forecast=750e6;
  assert.equal(p.pricing(s,900000).length,0);
  assert.equal(p.decide(s,900000),undefined);
  p.review={epoch:1,endTick:500,levels:4500,values:[{id:4,item:'attack_up',gain:0.04}]};
  assert.equal(p.decide(s,900000),undefined);
  p.damage.push(250e6,250e6);
  assert.equal(p.decide(s,900000).value,7);
});

test('a qualifying five-round estimate receives the same button recheck as a strong native forecast',()=>{
  const p=Object.assign(new Policy(),{forecast:550e6,damage:Array(4).fill(220e6)});
  const early={...s,canChallenge:false};
  assert.equal(p.challengeRecheck(early,0,{},false),undefined);
  assert.equal(p.advanceWindow(s,0),undefined);
  p.damage.push(220e6);
  assert.equal(p.estimate(),583e6);
  assert.equal(p.challengeRecheck(early,0,{},false),'advance');
  assert.equal(p.decide(early,0,true),undefined);
  assert.ok(p.decide(s,550,true).advance);
  p.damage=Array(5).fill(190e6);
  assert.equal(p.challengeRecheck(early,1000,{},false),undefined);
});

test('protect the next five-round window without blocking unrelated play or stale estimates',()=>{
  const p=Object.assign(new Policy(),{damage:[175049056,186198882],forecast:652679383,gearId:2,
    lastAdvance:0,lastSeal:0});
  assert.equal(p.advanceWindow(s,719999),undefined);
  assert.deepEqual(p.advanceWindow(s,720000),{remaining:180000,missing:3,collect:false});
  assert.equal(p.decide(s,720000).action,'gear');
  assert.deepEqual(p.advanceWindow(s,840000),{remaining:60000,missing:3,collect:true});
  assert.equal(p.decide(s,840000),undefined);
  assert.equal(p.decide({...s,invites:[2]},840000).action,'invite');
  assert.equal(p.decide({...s,fever:{ready:true}},840000).action,'fever');
  for (const change of [{paused:true},{focused:true},{phase:'battle'},{nextSeal:11},{nextHp:900e6}])
    assert.equal(p.advanceWindow({...s,...change},840000),undefined);
  p.damage=Array(5).fill(10e6);
  assert.equal(p.advanceWindow(s,900000),undefined);
  assert.equal(p.decide(s,900000).action,'gear');
});

test('replenish a scarce high-return drop after one exceptional round only on proven repeat stages',()=>{
  const state={...s,items:{attack_up:2,crit_rate_up:30},seals:[[1],[1],[1],[5,247797327],[1]]};
  const strategy=()=>Object.assign(new Policy(),{forecast:384641366,damage:[95294729],gearId:1,lastSeal:0,
    review:{epoch:1,endTick:500,levels:4500,values:[{id:4,item:'attack_up',gain:0.022}]}});
  const p=strategy();
  p.review=undefined;
  assert.deepEqual(p.pricing(state,180000).map(t=>t.id),[4]);
  assert.equal(strategy().decide(state,180000).value,4);
  assert.equal(strategy().decide(state,179999),undefined);
  assert.equal(strategy().decide({...state,nextSeal:7,nextHp:1},900000),undefined);
  for (const change of [{forecast:0},{forecast:120e6},{damage:[]},{damage:[95e6,40e6]}]) {
    const weak=Object.assign(strategy(),change);
    assert.equal(weak.decide(state,900000),undefined);
    assert.deepEqual(weak.repeats(state),[]);
  }
  for (const change of [{items:{attack_up:7}},{seals:s.seals},{seals:[[],[],[],[3,25e6]]}])
    assert.equal(strategy().decide({...state,...change},900000),undefined);
  const poor=strategy();
  poor.review.values[0].gain=0.009;
  assert.equal(poor.decide(state,900000),undefined);
});

test('older elixir stages remain available after the ending without replaying stage eleven',()=>{
  const p=Object.assign(new Policy(),{damage:Array(5).fill(4e11),forecast:1.2e12,gearId:1});
  const later={...s,seals:Array.from({length:11},()=>[1,1e12]),nextSeal:12,nextHp:5e12,
    items:{attack_up:2},repeat:[...repeat,{item:'attack_up',id:12,count:200,hp:1}]};
  assert.deepEqual(p.pricing(later,900000).map(t=>t.id).sort(),[5,7]);
  assert.equal(p.readyToAdvance(later,900000),false);
  const pick={id:7,item:'attack_up',count:10,gain:0.02};
  p.review={epoch:1,endTick:500,levels:4500,values:[pick]};
  assert.equal(p.decide(later,900000).value,7);
  for(const diff of [{paused:true},{focused:true},{endTick:501},{fever:{running:true}}])
    assert.equal(p.decide({...later,...diff},900000),undefined);
  for (const id of [11,12]) {
    p.review.values=[{...pick,id}];
    assert.equal(p.decide(later,900000),undefined);
  }
});

test('post-ending first clears require five rounds, a confirmed unlock and the correct HP',()=>{
  for (const [id,hp] of [[12,5e12],[13,15e12],[14,3e13],[15,6e13],[16,1.25e14],
      [17,2.5e14],[18,5e14],[19,1e15],[20,2e15]]) {
    const seals=Array.from({length:20},(_,i)=>[i<id-1?1:0,0]);
    const state={...s,seals,nextSeal:id,nextHp:hp,repeat:[]};
    const p=Object.assign(new Policy(),{damage:Array(4).fill(hp/3),forecast:hp,gearId:1});
    assert.equal(p.advanceWindow(state,900000).missing,1);
    assert.equal(p.decide(state,900000),undefined);
    p.damage.push(hp/3);
    for (const diff of [{nextSeal:11},{nextSeal:21},{nextHp:hp-1},{seals:seals.slice(0,id-1)},
        {seals:seals.with(id-2,[0,0])},{seals:seals.with(10,[0,0])},{seals:seals.with(id-1,[1,hp])}]) {
      assert.equal(p.advanceWindow({...state,...diff},900000),undefined);
      assert.equal(p.decide({...state,...diff},900000),undefined);
    }
    const req=p.decide(state,900000);
    assert.equal(req.value,id);
    assert.equal(req.advance,true);
    p.done(state,req,true,900000);
    const selector={...state,view:'seals',selected:id,ownSelector:true};
    assert.equal(p.decide(selector,901000).advance,true);
    assert.equal(p.decide({...selector,seals:seals.with(id-1,[1,hp])},902000).action,'close');
  }
});

test('changing equipment would restart all five rounds even with only one sample missing',()=>{
  const state={...s,nextSeal:12,nextHp:5e12,seals:Array.from({length:13},(_,i)=>[i<11?1:0,0])};
  const p=Object.assign(new Policy(),{damage:[2710000000000],forecast:8500817218698,gearId:2,
    lastAdvance:0,lastSeal:231000});
  assert.equal(p.decide(state,799999).action,'gear');
  for(let i=0;i<5;i++){
    const at=803073+i*20000;
    assert.deepEqual(p.advanceWindow(state,at),{remaining:900000-at,missing:4-i,collect:true});
    assert.equal(p.decide(state,at),undefined);
    assert.equal(p.challengeRecheck({...state,canChallenge:false,resultLeft:9},at,{},false),'advance');
    p.damage.push(1600000000000);
  }
  assert.equal(p.decide(state,900000).value,12);
  p.forecast=2e12;
  assert.equal(p.decide(state,899999).action,'gear');
});

test('let two remaining first-clear battles finish only when even the forecast floor will qualify',()=>{
  const state={...s,nextSeal:13,nextHp:15e12,items:{crit_rate_up:33,speed_up:51},
    seals:Array.from({length:20},(_,i)=>[i<12?1:0,0])};
  const p=Object.assign(new Policy(),{forecast:27634348434967,damage:[9313702602738,1,1]});
  const d=new Dosing();
  d.rounds=[{},{},{}];
  const now=900000;
  const a=p.advanceWindow(state,now);
  assert.equal(a.missing,2);
  assert.equal(d.pick(state,now),'speed_up');
  assert.equal(d.allowDuringCollection(state,now,a,p.forecast),false);
  assert.equal(d.allowDuringCollection(state,now,a,15e12),true);
  assert.equal(d.allowDuringCollection(state,now,{...a,remaining:40001},p.forecast),true);
  p.damage.push(1,1);
  assert.equal(p.decide(state,now+40000,true).value,13);
  assert.equal(p.decide({...state,focused:true,paused:true},now+40000,true),undefined);
});

test('the last two samples can be protected by the guaranteed median at a fixed forecast',()=>{
  const state={...s,nextSeal:18,nextHp:500e12,items:{crit_rate_up:25,crit_mult_up:6,attack_up:3},
    seals:Array.from({length:20},(_,i)=>[i<17?1:0,0])};
  const p=Object.assign(new Policy(),{forecast:592550471922352,damage:[286e12,86e12,164e12]});
  const d=new Dosing();
  d.rounds=[{},{},{}];
  const now=900000;
  const items={...state.items,speed_up:0};
  d.track({...state,items:{...items,crit_rate_up:0}},7,now-60000);
  d.track({...state,items},7,now);
  const pick=(damage,remaining=0,missing=2)=>d.allowDuringCollection(state,now,
    {missing,remaining},p.forecast,damage);
  assert.ok(d.pick(state,now));
  assert.equal(pick(p.damage,40000),false);
  assert.equal(pick(p.damage,40001),true);
  assert.equal(pick([286e12,86e12,1]),true);
  assert.equal(pick([286e12,86e12,1,164e12],20000,1),false);
  assert.equal(pick([286e12,1,1,164e12],20000,1),true);
  assert.equal(pick([286e12,86e12]),true);
  assert.equal(pick([286e12,86e12,NaN]),true);
  for (const a of [1,86e12,300e12]) for (const b of [1,86e12,300e12]) {
    p.damage=[286e12,86e12,164e12,a,b];
    assert.ok(p.readyToAdvance(state,now));
  }
});

test('generated first clears follow the two growth breakpoints and stop before stage 46',()=>{
  const last=2e15;
  for(let id=21;id<=46;id++){
    const hp=id<=30?last*2**(id-20):id<=40?2.048e18*10**(id-30):2.048e28*15000**(id-40);
    const state={...s,seals:Array.from({length:id},(_,i)=>[i<id-1?1:0,0]),
      nextSeal:id,nextHp:hp,nextGenerated:true,repeat:[]};
    const p=Object.assign(new Policy(),{damage:Array(5).fill(hp/3),forecast:hp,gearId:1});
    assert.equal(p.decide(state,900000)?.advance,id<46?true:undefined,'stage '+id);
    for (const diff of [{nextGenerated:false},{nextHp:hp*1.01},
      {seals:state.seals.with(19,[0,0])},{seals:state.seals.with(id-1,[1,hp])}])
      assert.equal(p.decide({...state,...diff},900000)?.advance,undefined);
  }
});

test('only skip a speculative screen if zero future damage still protects the first clear',async()=>{
  const state={...s,phase:'battle',battleLeft:9,canChallenge:false,items:{attack_up:57},
    nextSeal:21,nextGenerated:true,nextHp:4e15,seals:Array.from({length:21},(_,i)=>[i<20?1:0,0])};
  const policy=Object.assign(new Policy(),{forecast:5459735875467850});
  const d=new Dosing();
  d.rounds=[{},{}];
  const check=()=>d.prepare({canDose:true,simulate:async()=>null},state,900000,()=>false,false,policy);
  for (const count of [2,3,4]) {
    policy.damage=Array(count).fill(1);
    assert.equal(await check(),undefined);
    assert.equal(d.screenTick,undefined);
  }
  policy.forecast=4e15;
  policy.damage=[2e15,2e15,2e15];
  assert.equal(await check(),undefined);
  policy.damage.pop();
  assert.equal((await check()).event,'elixir-screen');
  assert.equal(policy.damage.length,2);
  assert.equal(state.canChallenge,false);
  assert.equal(policy.decide(state,900000),undefined);
  assert.equal(d.protectsAdvance(state,{missing:3,remaining:40001},6e15,policy.damage,true),false);
});

test('one earlier generated seal retry needs matching live evidence and five fresh strong results',()=>{
  const state={...s,nextSeal:22,nextGenerated:true,nextHp:8e15,seals:[...Array(21).fill([1,0]),[0,7.44e15]]};
  const launch={event:'start',time:new Date(1000).toISOString(),target:22,success:true,
    receipt:{pid:7,epoch:1,forecast:9.96e15}};
  const round={event:'round',endTick:300,time:new Date(500).toISOString(),damage:3e15};
  const frame={event:'seal-projection',stage:22,time:new Date(3500).toISOString(),endTick:300,remaining:27.5,
    model:{baseline:10e15,base50:10e15,withCarry:9e15,carry50:9e15,withSurge:9e15,surge50:9e15,
      frame:8.5e15,frame50:8.4e15,frameHp:8e15,frameSamples:24,frameClears:14}};
  const outcome={event:'outcome',stage:22,target:22,action:'start',result:'observed',time:new Date(32000).toISOString(),
    won:false,forecast:9.96e15,damage:7.44e15};
  const p=Object.assign(new Policy(),{damage:Array(5).fill(3e15),forecast:9.7e15,lastSeal:1000,lastAdvance:1000});
  const all=[launch,frame,outcome];
  for(const events of [[],[frame,outcome],[launch,outcome],all.concat(outcome),all.concat({event:'control-change'}),
      all.with(0,{...launch,earlyRetry:true}),all.with(2,{...outcome,won:true}),
      all.with(1,{...frame,model:{...frame.model,frameClears:11}}),
      all.with(2,{...outcome,result:'unconfirmed'}),all.with(2,{...outcome,damage:7e15}),
      all.with(2,{...outcome,target:21}),all.with(2,{...outcome,resumed:true}),
      all.with(1,{...frame,endTick:301}),all.with(1,{...frame,remaining:1}),
      all.toSpliced(1,0,{event:'gear-change',time:frame.time})]){
    p.reviewMiss([round,...events],7);
    assert.equal(p.miss,undefined);
    assert.equal(p.readyToAdvance(state,181000),false);
  }
  p.reviewMiss(all,7);
  assert.equal(p.miss,undefined);
  p.reviewMiss([round,...all],8);
  assert.equal(p.readyToAdvance(state,181000),false);
  p.reviewMiss([round,...all],7);
  assert.equal(p.damage.length,0);
  p.damage=Array(5).fill(3e15);
  assert.equal(p.readyToAdvance(state,180999),false);
  assert.equal(p.decide(state,181000).earlyRetry,true);
  assert.equal(p.decide(state,901000).earlyRetry,undefined);
  assert.equal(p.readyToAdvance({...state,epoch:2},181000),false);
  assert.equal(p.readyToAdvance({...state,fever:{charge:1780}},181000),false);
  p.damage.pop();
  assert.equal(p.readyToAdvance(state,181000),false);
  assert.deepEqual(p.advanceWindow(state,171000),{remaining:10000,missing:1,collect:true});
  p.damage=Array(5).fill(1.9e15);
  assert.equal(p.readyToAdvance(state,181000),false);
  p.forecast=8e15;
  assert.equal(p.advanceDelay(state),900000);
});

test('price guaranteed power and potential full value of a proven stage 20 repeat when all queues are low',async()=>{
  const state={...s,supply20:true,nextSeal:22,nextHp:8e15,nextGenerated:true,repeat:[],
    items:{attack_up:0,crit_mult_up:0,crit_rate_up:0,speed_up:0},
    seals:Array.from({length:22},(_,i)=>i<21?[1,2.7e15]:[0,7.44e15])};
  const now=200000;
  const p=Object.assign(new Policy(),{damage:Array(5).fill(3e15),forecast:9.8e15,
    ratios:Array(8).fill(.54),lastSeal:0,lastAdvance:0,gearId:1});
  const api={read:async()=>state,simulate:async(_,n,plan)=>{
    if (plan) {
      assert.equal(plan.rewardStage,20);
      assert.ok(['power','full'].includes(plan.pack));
      assert.equal(plan.amount,50);
    }
    return {damage:plan?102:100,epoch:1,units:[{id:'a',name:'A',rawAttack:100,dps:3,uses:{attack_up:100},base:{}}]};
  }};
  const targets=p.pricing(state,now);
  assert.equal(targets.length,1);
  const values=await valueRewards(api,state,targets);
  assert.equal(values[0].bundle,true);
  assert.equal(values[0].powerGain,values[0].fullGain);
  const cheap=await valueRewards({...api,simulate:async(...args)=>({...await api.simulate(...args),
    damage:args[2]?100.9:100})},state,targets,2);
  p.review={values:cheap,epoch:1,endTick:s.endTick,levels:s.levels,at:now};
  assert.equal(p.decide(state,now).value,20);
  assert.equal(worthPack({...cheap[0],gain:.009}),false);
  assert.equal(worthPack({...cheap[0],fullGain:NaN}),false);
  assert.deepEqual(await valueRewards(api,state,targets,50),[]);
  p.review={values,epoch:1,endTick:s.endTick,levels:s.levels,at:now};
  assert.equal(p.decide(state,now).value,20);
  for (const diff of [{supply20:false},{waiting:[[5,50]]},{fever:{charge:1660}},{lrRemaining:10}])
    assert.equal(p.decide({...state,...diff},now),undefined);
  assert.equal(p.decide(state,now,false,true),undefined);
  assert.equal(p.decide(state,now,true),undefined);
  assert.equal(p.decide(state,179999),undefined);
  assert.equal(p.decide(state,900000).value,22);
  p.ratios[0]=.1;
  assert.equal(p.decide(state,now),undefined);
  p.ratios.shift();
  assert.equal(p.decide(state,now),undefined);
});

test('an early single-item review and a pending gear swap leave one supply quote after three rounds',()=>{
  const state={...s,supply20:true,nextSeal:22,nextHp:8e15,nextGenerated:true,
    items:{attack_up:0,crit_mult_up:0,crit_rate_up:0,speed_up:0},
    seals:Array.from({length:22},(_,i)=>i<21?[5,2.7e15]:[0,7.44e15])};
  const p=Object.assign(new Policy(),{damage:[1369286159074163],forecast:9864794180468320,
    ratios:Array(12).fill(.54),lastSeal:0,lastAdvance:0,gearId:0});
  const now=250000,button={...state,canChallenge:false};
  const first=p.pricing({...state,endTick:300},now-39000);
  assert.ok(first.length && !first.some(t=>t.bundle));
  p.review={at:now-39000,endTick:300,values:[],bundleChecked:false};
  p.damage.push(3045190229474867,1594582296026324);
  assert.equal(p.challengeRecheck(button,now,{},false),'supply');
  assert.equal(p.challengeRecheck({...button,focused:true},now,{},false),undefined);
  assert.equal(p.challengeRecheck(button,now,{pending:{}},false),undefined);
  assert.equal(p.decide(state,now),undefined);
  const bundle=p.pricing(state,now).find(t=>t.bundle);
  assert.equal(bundle.id,20);
  p.review={at:now,endTick:500,epoch:1,levels:state.levels,values:[],bundleChecked:true};
  assert.equal(p.decide(state,now).action,'gear');
  p.review.values=[{...bundle,gain:.024}];
  assert.equal(p.decide(state,now).value,20);
  assert.deepEqual(p.pricing({...state,endTick:600},now+20000),[]);
  assert.equal(p.challengeRecheck({...button,endTick:600},now+20000,{},false),undefined);
});

test('a two-bottle refill can wait for the 163-bottle award without violating the study or first-clear window',()=>{
  const state={...s,supply20:true,nextSeal:22,nextHp:8e15,nextGenerated:true,
    items:{attack_up:2,crit_mult_up:0,crit_rate_up:0,speed_up:13},
    seals:Array.from({length:22},(_,i)=>i<21?[2,9.9e15]:[0,7.44e15])};
  const p=Object.assign(new Policy(),{damage:[5.84e15,4.69e15,2.69e15],forecast:10.52e15,
    ratios:Array(12).fill(.54),lastSeal:0,lastAdvance:0,gearId:1});
  const now=290000;
  const window=(diff={},ledger={})=>p.supplyWindow({...state,...diff},now,ledger);
  assert.ok(window());
  assert.equal(window({},{study:{}}),false);
  const surplus={items:{...state.items,crit_rate_up:61},rateCapped:'a',surplusCarry:'a'};
  assert.equal(window({...surplus,surplusCarry:undefined}),false);
  const row={damage:1000,byUnit:{a:999},rateCapped:'a'};
  const check=(rows,saved={},s=surplus)=>qualifySupply(s,{saved,rounds:rows});
  const rows=Array(3).fill(row);
  assert.ok(check(rows) && window(surplus));
  const mixed={...surplus,items:{...state.items,attack_up:6,crit_rate_up:4}};
  assert.equal(window({...mixed,surplusCarry:undefined}),false);
  assert.ok(check(rows,{},mixed) && window(mixed));
  assert.equal(check(rows.slice(1),{},mixed),false);
  assert.equal(window({...mixed,items:{...mixed.items,crit_mult_up:1}}),false);
  assert.equal(check(rows.slice(1)),false);
  assert.equal(check(rows,{study:{}}),false);
  assert.equal(check(rows,{pending:{}}),false);
  for (const change of [{damage:0},{byUnit:{a:989}},{rateCapped:'b'},{rateCapped:undefined}])
    assert.equal(check([row,{...row,...change},row]),false);
  assert.equal(window({},{pending:{}}),false);
  for(const change of [{paused:true},{focused:true},{invites:[5]},{waiting:[[5,40]]},{resultLeft:6.9},
      {items:{...state.items,speed_up:26}},{items:{...state.items,crit_mult_up:5}}])
    assert.equal(window(change),false);
  const offer={id:20,bundle:true,item:'attack_up',count:50,gain:.024};
  p.review={values:[offer],endTick:s.endTick,levels:s.levels,epoch:s.epoch,at:now};
  assert.ok(window({resultLeft:4}));
  assert.ok(window({items:{...state.items,speed_up:39},speedRefill:{amount:39}}));
  assert.equal(window({items:{...state.items,speed_up:39},speedRefill:{amount:26}}),false);
  assert.equal(p.decide(state,now,true,false,'supply').value,20);
  assert.equal(p.supplyWindow(state,900000,{}),false);
  p.review.values=[{id:7,item:'attack_up',count:10,gain:.02}];
  assert.equal(window(),false);
  assert.equal(p.decide(state,now,true,false,'supply'),undefined);
});

test('release a pre-FEVER collection only if even the earliest fifth result is too late',()=>{
  const state={...s,supply20:true,nextSeal:23,nextHp:16e15,nextGenerated:true,resultLeft:9.85,
    items:{attack_up:0,crit_mult_up:0,crit_rate_up:0,speed_up:13},
    seals:Array.from({length:23},(_,i)=>i<22?[5,9.9e15]:[0,0])};
  const at=1800000;
  const p=Object.assign(new Policy(),{damage:[3.04e15,9.68e15,5.66e15],forecast:17.56e15,
    ratios:Array(12).fill(.54),lastSeal:0,lastAdvance:0,gearId:1});
  const current=charge=>({...state,fever:{charge}});
  assert.equal(p.advanceWindow(current(1711),at).missing,2);
  assert.deepEqual(p.pricing(current(1711),at),[]);
  assert.equal(p.advanceWindow(current(1726),at),undefined);
  const targets=p.pricing(current(1726),at);
  assert.ok(targets.some(t=>t.id===7));
  assert.ok(!targets.some(t=>t.bundle));
  assert.equal(p.supplyWindow(current(1726),at,{}),false);
  const d=new Dosing();
  d.rounds=Array(3).fill({damage:1000,byUnit:{a:999}});
  const stocked={...current(1726),items:{...state.items,speed_up:0,crit_rate_up:50}};
  assert.equal(d.pick(stocked,at),'crit_rate_up');
  assert.equal(p.decide(stocked,at,true),undefined);
  assert.equal(p.supplyWindow(current(1751),at,{}),false);
  p.damage.push(6e15);
  assert.equal(p.advanceWindow(current(1731),at).missing,1);
  assert.equal(p.advanceWindow(current(1732),at),undefined);
  assert.equal(p.advanceWindow({...current(1732),resultLeft:7.95},at).missing,1);
  p.damage.push(5e15);
  assert.equal(p.decide(current(1750),at).value,23);
  assert.equal(p.decide(current(1751),at),undefined);
});

test('one small dose waits at most one normal round for a fresh four-item quote',()=>{
  const state={...s,supply20:true,nextSeal:23,nextHp:16e15,nextGenerated:true,resultLeft:9.8,
    waiting:[[5,85]],fever:{charge:671},
    items:{attack_up:6,crit_mult_up:0,crit_rate_up:0,speed_up:13},
    seals:Array.from({length:23},(_,i)=>i<22?[5,9.9e15]:[0,14.07e15])};
  const p=Object.assign(new Policy(),{damage:[7.22e15,9.41e15,4.83e15],forecast:19.557e15,
    ratios:Array(12).fill(.54),lastSeal:0,lastAdvance:0,gearId:1});
  const now=170382;
  const soon=(diff={},ledger={},at=now)=>p.supplySoon({...state,...diff},at,ledger);
  assert.ok(soon());
  assert.ok(soon({},{},160200));
  assert.equal(p.challengeRecheck({...state,canChallenge:false},now,{},true),'supply');
  assert.equal(p.challengeRecheck({...state,canChallenge:false},now,{},false),undefined);
  assert.equal(soon({},{},160199),false);
  assert.equal(soon({},{},180000),false);
  assert.equal(p.supplyWindow(state,now,{}),false);
  assert.equal(p.decide(state,now,true),undefined);
  for(const ledger of [{pending:{}},{study:{}}]) assert.equal(soon({},ledger),false);
  for(const diff of [{focused:true},{paused:true},{waiting:[[5,75]]},{invites:[5]},{lrRemaining:1},
      {canChallenge:false},{fever:{charge:1640}},{items:{...state.items,crit_mult_up:1}},
      {supply20:false},{resultLeft:5.9},{view:'gear'}]) assert.equal(soon(diff),false);
  const next={...state,endTick:600};
  assert.equal(p.supplyWindow(next,now+20000,{}),true);
  assert.equal(p.decide(next,now+20000,true,false,'supply'),undefined);
  p.review={values:[{id:20,item:'attack_up',count:50,gain:.02,bundle:true}],
    endTick:600,levels:s.levels,epoch:s.epoch,at:now+20000};
  assert.equal(p.decide(next,now+20000,true,false,'supply').value,20);
  p.damage=[];
  assert.equal(soon(),false);
  assert.equal(p.supplyWindow(next,now+20000,{}),false);
  p.damage=[7e15,9e15,4e15];
  p.lastAdvance=-600000;
  assert.equal(soon(),false);
});

test('only a fully spent first stage-20 pack can bring a strong new quote forward',()=>{
  const now=1000000,at=now-131000,credit=at+32000,last=at+57000;
  const items={attack_up:0,crit_mult_up:0,crit_rate_up:803,speed_up:13};
  const state={...s,items,raidBest:7,nextSeal:41,nextHp:3e32,stage20Pack:true,supply20:true,
    surplusCarry:'a',rateCapped:'a',seals:Array(40).fill([200,1e29])};
  const ledger={last,recent:{id:'a',epoch:s.epoch,verified:true,after:{stock:0},endTick:100,
    item:'crit_mult_up',amount:50,paired:{item:'attack_up',amount:52}},
    usedAt:{attack_up:last-3500,crit_mult_up:last},
    flow:{since:1,epoch:s.epoch,last:now-100,stock:{...items},changes:[
      ...Object.keys(items).map(item=>({at:credit,item,count:item==='speed_up'?13:50})),
      {at:last-3500,item:'attack_up',count:-52},{at:last,item:'crit_mult_up',count:-50}]}};
  const p=Object.assign(new Policy(),{lastSeal:at,damage:[3e28,4e28,5e28],forecast:1.75e29,
    ratios:Array(12).fill(.5),gearId:s.gear});
  const pick={id:20,bundle:true,item:'attack_up',count:50,powerGain:.0038,fullGain:.005,
    lostPower:0,gain:.0038};
  const decide=(input=state,d=ledger,when=now)=>p.decide(input,when,false,false,'supply',false,false,d);
  assert.equal(p.challengeRecheck({...state,canChallenge:false},now,ledger,true),'supply');
  assert.equal(p.supplyWindow(state,now,ledger),true);
  assert.deepEqual(p.pricing(state,now,'supply',ledger).map(t=>t.id),[20]);
  assert.deepEqual(p.pricing(state,now,true,ledger),[]);
  assert.equal(decide(),undefined);
  p.review={epoch:s.epoch,levels:s.levels,endTick:s.endTick,at:now-200,values:[pick],
    pairedSupply:true,bundleChecked:true};
  assert.equal(decide().prediction.pairedAfter,131000);
  assert.equal(decide(state,ledger,now+11000),undefined);
  for (const change of [{focused:true},{paused:true},{epoch:2},{raidBest:8},{nextHp:1e29},
      {fever:{charge:1500}},{endTick:200},{rateCapped:'b'},{waiting:[[1,80]]},
      {items:{...items,speed_up:26}},{items:{...items,attack_up:1}}])
    assert.equal(decide({...state,...change}),undefined,JSON.stringify(change));
  for (const edit of [x=>x.study={},x=>x.pending={},x=>x.recent.verified=false,x=>x.recent.paired.amount--,
      x=>x.flow.changes[2].at++,x=>x.flow.changes.pop(),x=>x.flow.stock.speed_up++,
      x=>x.flow.last=now-60000,x=>x.flow.epoch++,x=>x.usedAt.attack_up--]) {
    const d=structuredClone(ledger);
    edit(d);
    assert.equal(decide(state,d),undefined,String(edit));
  }
  p.lastSeal=now-119999;
  assert.equal(decide(),undefined);
  p.lastSeal=at;
  p.review.values=[{...pick,gain:.0029,powerGain:.0029}];
  assert.equal(p.supplyWindow(state,now,ledger),false);
  assert.equal(decide(),undefined);
  assert.ok(p.pricing({...state,endTick:600},at+180000).some(t=>t.bundle));
});

test('ordinary income excludes full supply packs and debits',()=>{
  const changes=['attack_up','crit_mult_up','crit_rate_up'].map(item=>({item,at:300000,count:50}));
  changes.push({item:'attack_up',at:350000,count:15},{item:'attack_up',at:380000,count:-40});
  const flow={changes,since:0,last:400000};
  assert.equal(lostPower(flow,400000),1.5);
  assert.equal(lostPower(flow,500000),undefined);
  assert.equal(lostPower(undefined,1),undefined);
});

test('reserve an emptied attack stack for the waiting multiplier and only quote actionable refills',()=>{
  const p=Object.assign(new Policy(),{forecast:1e23,damage:Array(4).fill(3e22),ratios:Array(9).fill(1)});
  const now=500000;
  const repeatable=[...repeat,{id:9,item:'crit_mult_up',hp:1e10,count:10},
    {id:10,item:'speed_up',hp:2e10,count:1}];
  const state={...s,repeat:repeatable,nextSeal:35,nextHp:2e23,seals:Array(34).fill([10,1e23]),
    items:{attack_up:0,crit_mult_up:42,speed_up:52,crit_rate_up:53}};
  const ledger={attackStreak:1,recent:{item:'attack_up',amount:50,verified:true,after:{stock:0}}};
  assert.equal(p.refillWindow(state,now,ledger),false);
  assert.equal(p.challengeRecheck({...state,canChallenge:false},now,ledger,true),undefined);
  assert.equal(p.refillWindow(state,now,{...ledger,recent:{...ledger.recent,amount:4}}),false);
  for (const diff of [{verified:false},{after:{stock:1}}])
    assert.equal(p.refillWindow(state,now,{...ledger,recent:{...ledger.recent,...diff}}),true);
  const credited={...state,epoch:80,items:{...state.items,attack_up:4,crit_mult_up:50}};
  const changes=[{at:420000,count:-50},{at:436000,count:4}].map(e=>({...e,item:'attack_up'}));
  const flow={epoch:80,since:300000,last:450000,stock:credited.items,changes};
  const receipt={...ledger,last:420000,flow};
  assert.equal(p.refillWindow(credited,now,receipt),false);
  assert.equal(p.challengeRecheck({...credited,canChallenge:false},now,receipt,true),undefined);
  const split=[changes[0],{...changes[1],count:1},{...changes[1],count:3,at:441000}];
  assert.equal(p.refillWindow(credited,now,{...receipt,flow:{...flow,changes:split}}),false);
  for(const diff of [{epoch:81},{since:420001},{last:now+1},{last:435999},{stock:{attack_up:3}},
    {changes:[]},{changes:changes.slice(1)},{changes:[changes[0],{...changes[1],count:3}]},
    {changes:[changes[0],{...changes[1],count:-1},{...changes[1],count:5}]}])
    assert.equal(p.refillWindow(credited,now,{...receipt,flow:{...flow,...diff}}),true);
  assert.equal(p.refillWindow(credited,720000,receipt),true);
  assert.equal(p.refillWindow(credited,now,ledger),true);
  assert.equal(p.refillWindow({...credited,items:{...credited.items,crit_mult_up:23}},now,receipt),true);
  const low={...state,items:{...state.items,crit_mult_up:2}};
  assert.equal(p.refillWindow(low,now,ledger),true);
  assert.deepEqual(p.pricing(low,now,true).map(t=>t.id),[7]);
  assert.deepEqual(p.pricing(low,now).map(t=>t.id).sort((a,b)=>a-b),[5,7,9,10]);
  const supply={...low,supply20:true,items:{...low.items,speed_up:0,crit_rate_up:0}};
  assert.equal(p.supplyWindow(supply,now,ledger),true);
  assert.deepEqual(p.pricing(supply,now,'supply').map(t=>t.id),[20]);
});

test('a fast intake history with only leftovers cannot repeatedly reset a feasible fifth result',()=>{
  const now=900000,d=new Dosing(),forecast=1.9679474424836585e23;
  const items={crit_mult_up:0,attack_up:2,speed_up:0,crit_rate_up:8};
  const state={...s,items,nextHp:2.048e23};
  d.rounds=[{},{},{}];
  d.track({...state,items:{...items,crit_rate_up:0}},7,now-60000);
  d.track(state,7,now);
  const damage=[7.331e22,6.539e22,2.124e22];
  const pick=(samples,remaining=0,stock=items)=>d.allowDuringCollection({...state,items:stock},now,
    {missing:5-samples.length,remaining},forecast,samples);
  assert.ok(d.pick(state,now));
  assert.equal(pick(damage,40001),true);
  assert.equal(pick(damage,40000),false);
  assert.equal(pick(damage,0,{...items,crit_rate_up:12}),true);
  assert.equal(pick([5.285e22,5.165e22,2.566e22]),true);
  assert.equal(pick([...damage,1.797e22]),false);
  assert.equal(pick([7.331e22,2.124e22,1.797e22,5.165e22]),true);
  assert.equal(pick([NaN,6.539e22,2.124e22]),true);
  const p=Object.assign(new Policy(),{forecast,damage:[...damage,1.797e22,7.976e22]});
  assert.ok(p.estimate()>=state.nextHp*.95);
});

test('release the supply window once no fifth-round median could reach the first clear',()=>{
  const now=210000;
  const state={...s,nextSeal:36,nextHp:2.048e24,nextGenerated:true,supply20:true,
    items:{attack_up:0,crit_rate_up:0,crit_mult_up:0,speed_up:26},
    seals:Array.from({length:36},(_,i)=>i<35?[5,2e24]:[0,0])};
  const p=Object.assign(new Policy(),{lastSeal:0,forecast:2.0468322010344098e24,
    ratios:Array(12).fill(.7),damage:[4.076137967044463e23,4.091296108070386e23]});
  assert.equal(p.advanceWindow(state,now).missing,3);
  p.damage.push(5.611973294933135e23);
  const previous=p.damage.slice();
  assert.equal(p.advanceWindow(state,now),undefined);
  assert.ok(p.pricing(state,now).some(q=>q.bundle));
  assert.deepEqual(p.damage,previous);
  p.damage.push(1e26);
  assert.equal(p.advanceWindow(state,now),undefined);
  p.damage.push(1e26);
  assert.equal(p.readyToAdvance(state,now),false);
  p.damage=[4e23,5e23,9e23];
  assert.equal(p.advanceWindow(state,now).missing,2);
  p.damage.push(8e23);
  assert.equal(p.advanceWindow(state,now).missing,1);
  p.damage.push(7e23);
  assert.equal(p.readyToAdvance(state,now),true);
});

test('the reservation ceiling agrees with completing the series with arbitrarily high hits',()=>{
  const state={...s,nextHp:1000,seals:repeat.map(()=>[1]).concat([[0,0]])};
  const p=Object.assign(new Policy(),{lastSeal:0});
  // Include ties and rounding at the first-clear threshold.
  const values=[1,277,278,316,317,1000];
  for (const forecast of [950,1000,1200]) for (const length of [3,4]) {
    p.forecast=forecast;
    for (let i=0;i<values.length**length;i++) {
      p.damage=Array.from({length},(_,j)=>values[Math.floor(i/values.length**j)%values.length]);
      const reserved=!!p.advanceWindow(state,210000);
      while (p.damage.length<5) p.damage.push(1e6);
      assert.equal(reserved,p.readyToAdvance(state,210000));
    }
  }
});

test('give the last two plausible seal samples priority over a capped carry’s secondary rate turn',()=>{
  const d=new Dosing(),now=900000,forecast=2.083311411796503e28;
  const items={crit_mult_up:0,attack_up:0,crit_rate_up:158,speed_up:26};
  const state={...s,items,nextSeal:40,nextHp:2.048e28,surplusCarry:'m',rateCapped:'m'};
  d.rounds=[{},{},{}];
  d.hold.speed_up=now+30000;
  const first=[5.744e27,2.473e27,9.114e27],second=[4.710e27,4.027e27,6.218e27];
  const allow=(samples,remaining=0,patch={})=>d.allowDuringCollection({...state,...patch},now,
    {missing:5-samples.length,remaining},forecast,samples);
  assert.equal(d.pick(state,now),'crit_rate_up');
  assert.equal(allow(first,40000),false);
  assert.equal(allow(second,0,{items:{...items,crit_rate_up:62}}),false);
  assert.equal(allow([...first,5e27],20000),false);
  assert.equal(allow(first,40001),true);
  assert.equal(allow([...second,4e27]),true);
  assert.equal(allow([4e27,4e27,5e27]),true);
  for(const patch of [{surplusCarry:undefined},{rateCapped:'b'},{items:{...items,attack_up:1}},
    {items:{...items,speed_up:27}},{items:{...items,crit_rate_up:193}}])
    assert.equal(allow(first,0,patch),true);
  d.hold.speed_up=0;
  d.hold.crit_rate_up=now+1000;
  assert.equal(d.pick(state,now),'speed_up');
  assert.equal(allow(first),true);
});
