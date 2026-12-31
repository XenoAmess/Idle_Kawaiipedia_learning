import test from 'node:test';
import assert from 'node:assert/strict';
import {Dosing,pairedIdentities} from '../dosing.mjs';
import {compareElixirs,screenPower} from '../elixirs.mjs';

const s={view:'home',mode:'normal',phase:'battle',battleLeft:9,invites:[],fever:{},epoch:2,
  endTick:100,levels:18,items:{attack_up:47},contributions:{a:99,b:1},formation:'f',progress:'p',equipped:'e',roster:5};
const units=['a','b','c','d','e'].map((id,i)=>({id,dps:i?5-i:990,uses:{attack_up:60,crit_mult_up:1090},
  rawAttack:500,base:{critRate:20,critMult:2}}));
const result={...s,levels:19,phase:'result',resultLeft:9};
function fixture(){
  const d=new Dosing({last:0});
  for(let i=0;i<2;i++) d.record(s,{event:'round',damage:100});
  const calls=[];
  const api={canDose:true,state:s,read:async()=>api.state,
    simulate:async(_,n,p)=>{
      calls.push([n,p?.id,p?.amount]);
      const gain=p?.id==='a'?(api.state===s?200:100):p?.id==='e'?3:1;
      return {epoch:api.state.epoch,units,damage:30000+(p?.amount||0)*gain};
    },dose:async p=>({verified:true,before:{stock:p.stock},after:{stock:p.stock-p.amount}})};
  return {api,d,calls};
}

test('use only screened identities once, reprice the carry and its rivals after leveling',async()=>{
  const {api,d,calls}=fixture();
  assert.equal((await d.prepare(api,s,42000,()=>false)).ready,true);
  assert.equal(await d.prepare(api,s,43000,()=>false),undefined);
  assert.equal(calls.length,6);
  calls.length=0;
  api.state=result;
  d.record(result,{event:'round',damage:100});
  const e=await d.attempt(api,result,52000);
  assert.ok(e.verified);
  assert.equal(e.amount,47);
  assert.equal(e.after.stock,0);
  for (const n of [8,40]) assert.deepEqual(calls.filter(([m,id])=>m===n && id==='a').map(c=>c[2]),[3,11,22,47]);
  assert.equal(e.prescreen.saved,2);
  assert.equal(e.gain,4700);
  assert.equal(e.rivalGain,9);
  for(const n of [8,40])assert.deepEqual(calls.filter(([m,,a])=>m===n && a===3).map(([,id])=>id).sort(),['a','b','e']);
});

test('screen the next power batch behind a pending speed review without consuming its turn',async()=>{
  const {d,calls,api}=fixture();
  const state={...s,items:{attack_up:150,speed_up:113,crit_rate_up:50,crit_mult_up:150}};
  api.state=state;
  d.track({...state,items:{attack_up:0,crit_mult_up:0,speed_up:0,crit_rate_up:0}},7,1000);
  d.track(state,7,3000);
  d.saved.usedAt={speed_up:10,crit_mult_up:20,attack_up:30,crit_rate_up:40};
  const first={...state,phase:'result',resultLeft:9};
  const round=d.rounds.pop();
  assert.equal(d.reserve(first,20000),true);
  assert.equal(d.reserve({...first,items:{speed_up:113}},20000),false);
  assert.equal(d.reserve({...first,invites:[5]},20000),false);
  d.rounds.push(round);
  assert.equal(await d.prepare(api,state,42000,()=>false,true),undefined);
  assert.equal(calls.length,0);
  const preview=await d.prepare(api,state,42000,()=>false);
  assert.equal(preview.item,'crit_mult_up');
  assert.equal(preview.ready,true);
  assert.equal(preview.behindSpeed,true);
  assert.equal(d.hold.speed_up,undefined);
  api.state={...first,levels:19};
  d.record(api.state,{event:'round',damage:100});
  assert.equal(d.pick(api.state,52000),'speed_up');
  const refusal=await d.attempt(api,api.state,52000);
  assert.equal(refusal.reason,'no current frame-confirmed speed nominee');
  assert.equal(d.pick(api.state,52250),'crit_mult_up');
  const e=await d.attempt(api,api.state,52250);
  assert.equal(e.prescreen.saved,2);
  assert.equal(e.amount,150);
  assert.equal(e.verified,true);
});

test('no extra power screening when a different item would inherit the speed turn',async()=>{
  const {d,calls,api}=fixture();
  d.saved.usedAt={speed_up:1,crit_rate_up:2,attack_up:3};
  const state={...s,items:{attack_up:150,crit_rate_up:50,speed_up:113}};
  api.state=state;
  assert.equal(await d.prepare(api,state,42000,()=>false),undefined);
  assert.equal(calls.length,0);
});

test('skip an unsafe preview and ignore stale shortlists without skipping a normal comparison',async()=>{
  const {api,d,calls}=fixture();
  for(const diff of [{phase:'result'},{fever:{ready:true}},{focused:true},{paused:true},
    {battleLeft:6},{waiting:[[5,10]]},{invites:[5]},{skillActive:true}])
    assert.equal(await d.prepare(api,{...s,...diff},42000,()=>false),undefined);
  assert.equal(await d.prepare(api,s,42000,()=>true),undefined);
  assert.equal(calls.length,0);
  await d.prepare(api,s,42000,()=>false);
  for (const diff of [{epoch:4},{progress:'p2'},{formation:'f2'},{equipped:'e2'},{endTick:200},{items:{attack_up:46}}]) {
    api.state={...result,...diff};
    calls.length=0;
    const c=await compareElixirs(api,'attack_up',3,d.rounds,false,[],false,0,d.prepared);
    assert.equal(c.prescreen,undefined);
    assert.equal(calls.filter(([n,,a])=>n===8 && a===3).length,5);
  }
});

test('only rescreened identities can cross the first verified receipt for a pair',async()=>{
  const {api,d,calls}=fixture();
  api.previewPower=()=>assert.fail('no prices while screening');
  const state={...s,items:{attack_up:50,crit_mult_up:50}};
  api.state=state;
  const event=await d.prepare(api,state,42000,()=>false);
  assert.ok(event.pair.ready);
  assert.equal(calls.length,12);
  const opening={...state,phase:'result',levels:19};
  const second=event.pair.item;
  const current={...opening,progress:'new',items:{...opening.items,[event.item]:0}};
  const first={id:'a',item:event.item,verified:true,prescreen:{saved:2},after:{stock:0},amount:50,
    batchReview:{parallel:{midpoint:true}}};
  const data={first,opening,current,prepared:d.prepared};
  const transfer=({first,opening,current,prepared})=>pairedIdentities(prepared,opening,first,current,second);
  d.prepared.pair.damage=123;
  const hint=transfer(data);
  assert.deepEqual(hint.ids,d.prepared.pair.ids);
  assert.equal(hint.progress,'new');
  assert.equal(hint.damage,undefined);
  for (const alter of [a=>a.first.verified=false,a=>a.first.id='d',a=>a.first.amount=49,
    a=>a.current.items[second]++,a=>a.current.epoch++,a=>a.current.equipped='other',
    a=>a.opening.endTick++,a=>a.opening.progress='new',a=>a.prepared.pair.ids.reverse(),
    a=>a.prepared.pair.progress='old',a=>delete a.first.prescreen,a=>delete a.first.batchReview]) {
    const copy=structuredClone(data);
    alter(copy);
    assert.equal(transfer(copy),undefined);
  }
});

test('a failed second screen keeps the first valid shortlist intact',async()=>{
  const {api,d,calls}=fixture();
  api.previewPower=()=>assert.fail();
  const state={...s,items:{attack_up:50,crit_mult_up:50}};
  api.state=state;
  const first=api.simulate;
  api.simulate=(...args)=>{
    if (calls.length===6) throw Error('unavailable');
    return first(...args);
  };
  const event=await d.prepare(api,state,42000,()=>false);
  assert.equal(event.ready,true);
  assert.equal(event.pair.reason,'interrupted');
  assert.equal(d.prepared.pair,undefined);
});

test('finish a slow single-stack preview early in battle, keep the shorter budget for late inputs',async t=>{
  let elapsed=0;
  t.mock.method(performance,'now',()=>elapsed);
  for (const [battleLeft,stock,delay,ready] of [[7,52,335,true],[6.9,52,335,false],
      [8,23,335,true],[9,52,490,false],[8,52,300,true],
      [7,6,390,true],[7,4,480,true],[6.9,6,390,false],[9,6,490,true],
      [7,15,512,true],[7,15,600,true],[7,15,601,false],[6.99,15,512,false],
      [9,3,490,false],[9,24,490,false]]) {
    const {api,calls}=fixture(),simulate=api.simulate;
    const state={...s,battleLeft,items:{crit_mult_up:stock,attack_up:0}};
    api.state=state;
    api.simulate=async(...args)=>{elapsed+=delay;return simulate(...args);};
    const report={};
    const offer=await screenPower(api,state,'crit_mult_up',()=>false,report);
    if (stock<24) assert.equal(report.budget,battleLeft<7?1550:stock<4?2400:3000);
    assert.equal(!!offer,ready);
    if (ready) {
      assert.equal(calls.length,6);
      assert.deepEqual(offer.ids,['a','e','b']);
      assert.equal(offer.elapsed,delay*6);
    } else assert.equal(report.reason,'time budget');
  }
});

test('a settled speed dose passes only screened power identities to a new live comparison',async()=>{
  const {d,calls,api}=fixture();
  d.saved.usedAt={speed_up:1,attack_up:3,crit_mult_up:2,crit_rate_up:4};
  const state={...s,items:{speed_up:39,attack_up:50,crit_mult_up:48}};
  api.state=state;
  api.previewPower=()=>assert.fail('no speculative prices');
  const preview=await d.prepare(api,state,42000,()=>false,true);
  assert.equal(preview?.speedPair,true);
  assert.equal(preview.item,'attack_up');
  assert.equal(calls.length,6);
  const opening={...state,phase:'result',levels:19};
  const first={item:'speed_up',verified:true,id:'a',endTick:s.endTick,amount:39,
    speedProof:{id:'a',amount:39,epoch:s.epoch,formation:s.formation,used:2050,speed:2270},
    before:{stock:39,used:2050,stat:2270},after:{stock:0,used:2089,stat:2309}};
  const current={...opening,progress:'new',items:{...state.items,speed_up:0}};
  const data={opening,first,current,screen:{...d.prepared,damage:123}};
  const transfer=x=>pairedIdentities(x.screen,x.opening,x.first,x.current,'attack_up');
  const hint=transfer(data);
  assert.equal(hint.afterSpeed,true);
  assert.equal(hint.progress,'new');
  assert.equal(hint.damage,undefined);
  assert.deepEqual(hint.ids,d.prepared.ids);
  assert.deepEqual(transfer({...data,screen:{...d.prepared,item:'crit_mult_up',pair:data.screen}}),hint);
  for(const change of [x=>x.first.verified=false,x=>x.first.endTick++,x=>x.first.speedProof.amount++,
      x=>x.first.id='b',x=>x.first.before.stock++,x=>x.first.after.stat++,x=>x.first.after.used++,
      x=>x.first.speedProof.epoch++,x=>x.first.speedProof.formation='new',x=>x.opening.items.speed_up++,
      x=>x.current.items.speed_up++,x=>x.current.items.attack_up++,x=>x.current.equipped='new',
      x=>x.screen.progress='new',x=>delete x.first.speedProof]) {
    const copy=structuredClone(data);
    change(copy);
    assert.equal(transfer(copy),undefined);
  }
});

test('allow the two power screens extra battle time only when both stacks can form a pair',async t=>{
  let now=0;
  t.mock.method(performance,'now',()=>now);
  for (const [left,stock,ms,budget,success] of [[9,50,516,3200,true],[9,50,645,3200,false],
    [6,50,518,3000,true],[4.8,50,353,1800,true],[4.8,50,370,1800,false],
    [4.7,50,355,undefined,false],[9,23,516,undefined,false]]) {
    const {api}=fixture(),sim=api.simulate;
    const m={...s,battleLeft:left,items:{attack_up:50,crit_mult_up:stock}};
    api.state=m;
    api.simulate=async(...args)=>{now+=ms;return sim(...args);};
    const report={};
    const result=await screenPower(api,m,'attack_up',()=>false,report);
    assert.equal(report.budget,budget);
    assert.equal(!!result,success);
    if (success) assert.equal(result.elapsed,ms*6);
    else {
      assert.equal(report.reason,'time budget');
      assert.ok(report.elapsed>0);
    }
  }
});

test('a same-settlement credit keeps the ID screen but prices and debits the new stock',async()=>{
  const {api,d,calls}=fixture();
  const battle={...s,items:{attack_up:50,crit_mult_up:0,crit_rate_up:0,speed_up:0}};
  api.state=battle;
  d.track(battle,9,41000);
  assert.equal((await d.prepare(api,battle,42000,()=>false)).ready,true);
  const ids=d.prepared.ids.slice();
  const at={...result,items:{...battle.items,attack_up:52}};
  api.state=at;
  d.record(at,{event:'round',damage:100});
  d.track(at,9,52000);
  assert.equal(d.prepared.refill,2);
  assert.deepEqual(d.prepared.ids,ids);
  calls.length=0;
  const receipt=await d.attempt(api,at,52000);
  assert.equal(receipt.verified,true);
  assert.equal(receipt.prescreen.refill,2);
  assert.equal(receipt.before.stock,52);
  assert.equal(receipt.amount,52);
  assert.equal(receipt.after.stock,0);
  for (const samples of [8,40]) {
    const fresh=calls.filter(([n,id])=>n===samples && id==='a').map(c=>c[2]);
    assert.deepEqual(fresh,[3,13,26,52]);
  }
});

test('credit either screened stack only with a continuous ledger and unchanged opening',async()=>{
  const battle={...s,items:{attack_up:50,crit_mult_up:50,crit_rate_up:0,speed_up:0}};
  for (const diff of [null,{phase:'battle'},{epoch:3},{focused:true},{paused:true},{endTick:200},
    {progress:'changed'},{equipped:'changed'},{roster:6},{formation:'moved'},{fever:{running:true}},
    {pid:7},{stock:193},{stock:49},{stock:50},{debit:true},{reset:true}]) {
    const {api,d}=fixture();
    api.state=battle;
    api.previewPower=assert.fail;
    if(!diff?.reset) d.track(battle,9,41000);
    const event=await d.prepare(api,battle,42000,()=>false);
    assert.ok(event.pair.ready);
    const next={...battle,phase:'result',...diff,items:{...battle.items,
      [event.pair.item]:diff?.stock??52,[event.item]:diff?.debit?49:50}};
    d.track(next,diff?.pid??9,52000);
    assert.equal(d.prepared.pair.stock,diff?50:52);
    assert.equal(d.prepared.stock,50);
    assert.equal(d.prepared.pair.refill,diff?undefined:2);
  }
});

test('screen two or three remaining bottles at their actual size and price three recipients live',async()=>{
  for(const item of ['attack_up','crit_mult_up']) for(const stock of [2,3]){
    const {api,d,calls}=fixture();
    d.hold.crit_rate_up=90000;
    const items={[item]:stock,crit_rate_up:291,speed_up:0};
    const battle={...s,items};
    api.state=battle;
    assert.equal((await d.prepare(api,battle,42000,()=>false)).ready,true);
    assert.deepEqual(calls.slice(1).map(c=>c[2]),Array(5).fill(stock));
    api.state={...result,items};
    d.record(api.state,{event:'round',damage:100});
    const compare=async rounds=>{
      calls.length=0;
      return compareElixirs(api,item,3,rounds,true,undefined,true,0,d.prepared);
    };
    const direct=await compare(d.rounds);
    for(const n of [8,40]) assert.deepEqual(calls.filter(c=>c[0]===n && c[2]===stock).map(c=>c[1]).sort(),['a','b','e']);
    const prices=review=>review.finalists.map(({id,gain,screen})=>[id,gain,screen]).sort();
    const ordinary=await compare([{damage:100,byUnit:{a:98}},...d.rounds.slice(-2)]);
    assert.equal(calls.filter(c=>c[0]===8 && c[2]===stock).length,5);
    assert.deepEqual(prices(direct),prices(ordinary));
    api.state={...result,items:{...items,[item]:stock+1}};
    await compare(d.rounds);
    assert.deepEqual(calls.filter(c=>c[0]===8 && c[2]).slice(0,5).map(c=>c[1]),['a','b','c','d','e']);
  }
});

test('one bottle never starts the speculative power screen',async()=>{
  const {api,calls}=fixture();
  const battle={...s,items:{attack_up:1}};
  assert.equal(await screenPower(api,battle,'attack_up',()=>false),undefined);
  assert.equal(calls.length,0);
});

test('a live two-bottle panel can skip five extra result screens only with a dominant control',async()=>{
  const {api,calls,d}=fixture();
  const battle={...s,items:{attack_up:2}};
  api.state=battle;
  const ids=await screenPower(api,battle,'attack_up',()=>false);
  api.state={...result,items:battle.items};
  d.record(api.state,{event:'round',damage:100});
  let panels=0;
  api.elixirPanels=async p=>{
    panels++;
    assert.equal(p.amount,2);
    const damage=30000+2*(p.id==='a'?100:p.id==='e'?3:1);
    return {epoch:2,damage,screen:damage};
  };
  for (const [dps,count] of [[990,0],[989,5]]) {
    const current=[{...units[0],dps},...units.slice(1)];
    api.elixirControl=async()=>({epoch:2,damage:30000,screen:30000,units:current,prefixDps:current.map(u=>u.dps)});
    calls.length=panels=0;
    const q=await compareElixirs(api,'attack_up',3,d.rounds,true,undefined,true,0,ids);
    assert.equal(calls.filter(([n])=>n===8).length,count);
    assert.equal(calls.filter(([n])=>n===40).length,count?3:0);
    assert.equal(panels,count?0:3);
    assert.equal(q.finalists.find(p=>p.id==='a').gain,200);
  }
});

test('a remainder reuses rival panels only after both live series match and the carry wins decisively',async()=>{
  for (const item of ['attack_up','crit_mult_up']) for (const stock of [2,3]) {
    const {api,d}=fixture();
    const items={[item]:stock};
    api.state={...s,items};
    const ids=await screenPower(api,api.state,item,()=>false);
    api.state={...result,items};
    d.record(api.state,{event:'round',damage:100});
    const panel=(id,gain=id==='a'?200:id?2:0)=>{
      const counters={};
      for (const n of [8,40]) counters[n]=units.map(u=>[u.id,(u.dps*30+(u.id===id?gain:0))*n]);
      return {epoch:2,damage:30000+gain,screen:30000+gain,counters};
    };
    let live=[],mode;
    api.elixirControl=async()=>({...panel(),units,prefixDps:units.map(u=>u.dps)});
    api.elixirPanels=async p=>{live.push(p.id);return panel(p.id);};
    api.previewRemainder=async(_s,plans,n)=>{
      assert.equal(n,stock);
      assert.deepEqual(plans,ids.ids.map(id=>({id,item,amount:stock})));
      if (mode==='offline') throw Error('worker stopped');
      const prices=[panel(),...plans.map(p=>panel(p.id))];
      if (mode==='close') prices[2]=panel(plans[1].id,100);
      if (mode==='bad control') prices[0].counters[8][0][1]++;
      if (mode==='bad carry') prices[1].counters[40][3][1]++;
      return prices;
    };
    const compare=()=>compareElixirs(api,item,3,d.rounds,true,undefined,true,0,ids);
    const fast=await compare();
    assert.equal(fast.prescreen.remainder,'matched');
    assert.deepEqual(live,['a']);
    for (mode of ['close','offline']) {
      live=[];
      const full=await compare();
      assert.deepEqual(full.finalists,fast.finalists);
      assert.equal(full.prescreen.remainder,undefined);
      assert.equal(live.length,3);
    }
    for (mode of ['bad control','bad carry']) await assert.rejects(compare(),/Remainder replay mismatch/);
    mode=undefined;
    api.read=async()=>({...api.state,resultLeft:1});
    await assert.rejects(compare(),/Elixir settlement expired/);
  }
});

test('a late-game pair can screen before a forecast without carrying any price into settlement',async t=>{
  let clock=0;
  t.mock.method(performance,'now',()=>clock);
  const start={...s,battleLeft:9.5,raidBest:7,fever:{charge:1661},items:{attack_up:50,crit_mult_up:50}};
  const setup=()=>{
    const {api,d,calls}=fixture(),simulate=api.simulate;
    d.rounds=Array.from({length:3},()=>({damage:100,rateCapped:'a',byUnit:{a:99}}));
    api.state=start;
    api.read=async()=>({...start,battleLeft:9.5-clock/1000});
    api.simulate=async(...args)=>{clock+=424;return simulate(...args);};
    api.previewPower=api.dose=assert.fail;
    return {api,d,calls};
  };
  const {api,d,calls}=setup(),now=51000;
  assert.ok(d.beforeForecast(start,now));
  for(const patch of [{paused:true},{focused:true},{phase:'result'},{mode:'challenge'},{raidBest:6},
    {battleLeft:8.99},{view:'gear'},{skillActive:true},{fever:{charge:1750}},
    {items:{...start.items,attack_up:23}},{items:{...start.items,crit_mult_up:97}}])
    assert.equal(d.beforeForecast({...start,...patch},now),false);
  for(const edit of [d=>d.rounds.pop(),d=>d.rounds[1].rateCapped='b',d=>d.rounds[2].byUnit.a=98,
    d=>d.saved.study={},d=>d.saved.pending={},d=>d.speedProof={},d=>d.hold.attack_up=52000,
    d=>d.powerWaitUntil={crit_mult_up:52000}]) {
    const {d}=setup();
    edit(d);
    assert.equal(d.beforeForecast(start,now),false);
  }
  const e=await d.prepare(api,start,now,()=>false);
  assert.equal(e.pair.ready,true);
  assert.equal(calls.length,12);
  assert.equal(clock,5088);
  assert.equal(d.beforeForecast(start,now),false);
  assert.equal(d.prepared.pair.damage,undefined);
  assert.equal(d.saved.pending,undefined);
  const late=setup();
  clock=2200;
  const behind=await late.d.prepare(late.api,await late.api.read(),now,()=>false);
  assert.equal(behind.ready,true);
  assert.equal(behind.pair,undefined);
  assert.equal(late.calls.length,6);
});

test('reserve four seconds for handoff across all isolated well shortlist sizes',async t=>{
  let elapsed=0;
  t.mock.method(performance,'now',()=>elapsed);
  for (const [diff,delay,budget] of [[{},537,3600],[{battleLeft:7},600,3000],
      [{battleLeft:7},601,3000],[{battleLeft:6.99},537,1550],[{stage20Pack:true},537,2400],
      [{well:null},537,2400],[{items:{attack_up:24,crit_mult_up:95}},537,4400],
      [{items:{attack_up:73,crit_mult_up:55}},828,4400],
      [{items:{attack_up:73,crit_mult_up:55},battleLeft:8},801,4000],
      [{items:{attack_up:73,crit_mult_up:55},battleLeft:7.1},645,3200],
      [{items:{attack_up:97,crit_mult_up:55}},645,3200],
      [{items:{attack_up:0,crit_mult_up:97}},537,2400],
      [{items:{attack_up:0,crit_mult_up:2}},630,3600],
      [{items:{attack_up:0,crit_mult_up:4}},630,3600],
      [{items:{attack_up:0,crit_mult_up:6},battleLeft:7.1},616.4,3100],
      [{items:{attack_up:0,crit_mult_up:6},battleLeft:7.08},616.4,3080],
      [{items:{attack_up:0,crit_mult_up:23}},720,3600],
      [{items:{attack_up:24,crit_mult_up:6}},630,3000],
      [{items:{attack_up:1,crit_mult_up:3},battleLeft:7},600,3000],
      [{items:{attack_up:0,crit_mult_up:2},battleLeft:6.99},630,1550],
      [{items:{attack_up:25,crit_mult_up:2}},630,2400]]) {
    const {api,calls}=fixture(),simulate=api.simulate;
    const state={...s,well:{},stage20Pack:false,supply20:false,items:{attack_up:14,crit_mult_up:95},...diff};
    api.state=state;
    api.simulate=async(...args)=>{elapsed+=delay;return simulate(...args);};
    const report={};
    const offer=await screenPower(api,state,'crit_mult_up',()=>false,report);
    assert.equal(!!offer,5*delay<=budget);
    if (budget>=3000) assert.equal(report.budget,budget);
    if (!offer) assert.equal(report.reason,'time budget');
    else {
      assert.equal(calls.length,6);
      assert.deepEqual(offer.ids,['a','e','b']);
      assert.equal(offer.elapsed,Math.round(6*delay));
    }
  }
});
