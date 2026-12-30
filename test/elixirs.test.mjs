import os from 'node:os';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { choices, priority, compareElixirs, measuredCritical } from '../elixirs.mjs';
import { selectRecipient } from '../dosing.mjs';

const unit = {id:'a',dps:200,uses:{attack_up:2},rawAttack:100,base:{critRate:20,critMult:3,speed:100}};

test('skip two expansion simulations if the strongest rival already disqualifies the rate batch',async()=>{
  const units=[{...unit,uses:{crit_rate_up:9},name:'Mina',dps:76277309},
    {...unit,id:'b',name:'Melancia',dps:26457567,uses:{crit_rate_up:55}}];
  const rounds=Array(3).fill({byUnit:{a:670,b:240},damage:1000,
    critReturns:{a:3367620/(90*units[0].dps),b:0.0001}});
  for (const gain of [2411888,2260000,2245080]) {
    const calls=[];
    const api={
      read:async()=>({view:'home',epoch:1,mode:'normal',fever:{},levels:2,items:{crit_rate_up:68}}),
      simulate:async(_,n,p)=>{
        calls.push([n,p?.amount]);
        const delta=p?.id==='a'?2272158*p.amount/3:p?gain:0;
        return {epoch:1,units,damage:3343211358+delta};
      }
    };
    const {finalists}=await compareElixirs(api,'crit_rate_up',3,rounds,true);
    const plan=selectRecipient(finalists,rounds);
    assert.equal(plan.id,'a');
    assert.equal(plan.amount,3);
    assert.equal(plan.expectedGain,3367620);
    assert.equal(plan.rateReview.rival.name,'Melancia');
    assert.equal(plan.rateReview.rival.gain,gain);
    assert.equal(plan.rateReview.reason,gain>2245080?'rival':'tested');
    assert.equal(calls.length,gain>2245080?6:8);
    if (gain===2245080) assert.equal(plan.rateReview.secondGain,2272158);
    else assert.ok(!calls.some(([,n])=>n===6));
  }
});

test('crit rate expansion requires cap room, a repeated recipient and both measured and simulated margins',async()=>{
  const rounds=Array(3).fill({byUnit:{a:500,b:20},damage:1000,critReturns:{a:0.001,b:0.001}});
  const api=(stock,critRate,used)=>({
    read:async()=>({view:'home',epoch:1,mode:'normal',fever:{},levels:2,items:{crit_rate_up:stock}}),
    simulate:async(_,n,plan)=>({epoch:1,units:[
      {...unit,uses:{crit_rate_up:used},base:{...unit.base,critRate}},
      {...unit,id:'b',dps:20}],damage:12000+(plan?.amount||0)*(plan?.id==='a'?6:1)})
  });
  for (const [stock,critRate,used,amount] of [[12,99.88,9,6],[11,25,9,3],[60,99.9,9,3],[60,25,6,3]]) {
    const {finalists}=await compareElixirs(api(stock,critRate,used),'crit_rate_up',3,rounds,true);
    const plan=selectRecipient(finalists,rounds);
    assert.equal(plan.amount,amount);
    assert.equal(plan.expectedGain,amount*6);
    if (amount!==6) continue;
    const [a,b]=finalists;
    assert.equal(plan.score,6);
    for (const rival of [{gain:13},{expectedGain:13}])
      assert.equal(selectRecipient([a,{...b,...rival}],rounds).amount,3);
    for (const diff of [{screen:0},{gain:0},{expansion:{...a.expansion,gain:32}}])
      assert.equal(selectRecipient([{...a,...diff},b],rounds).amount,3);
    assert.equal(selectRecipient([a],rounds.map(r=>({...r,byUnit:{a:199}}))).amount,3);
  }
});
test('high stock only doubles a proven six-bottle rate batch with stable marginal gains',async()=>{
  const rounds=Array(3).fill({byUnit:{a:700,b:100},damage:1000,critReturns:{a:0.001,b:0.001}});
  const api={
    read:async()=>({view:'home',epoch:1,mode:'normal',fever:{},levels:3,items:{crit_rate_up:36}}),
    simulate:async(_,n,p)=>({epoch:1,units:[
      {...unit,uses:{crit_rate_up:24}},{...unit,id:'b',dps:20}],
      damage:10000+(p?.amount||0)*(p?.id==='a'?6:1)})
  };
  const {finalists}=await compareElixirs(api,'crit_rate_up',3,rounds,true);
  const [a,b]=finalists;
  const plan=selectRecipient(finalists,rounds);
  assert.equal(plan.amount,12);
  assert.equal(plan.expectedGain,72);
  assert.equal(plan.score,6.2);
  assert.deepEqual(plan.curve,{screen:[18,36,72],gain:[18,36,72]});
  for (const diff of [{stock:35},{screen:69},{gain:75},{expectedGain:70}])
    assert.equal(selectRecipient([{...a,dozen:{...a.dozen,...diff}},b],rounds).amount,6);
  for (const diff of [{used:23},{share:0.49},{screen:17}])
    assert.equal(selectRecipient([{...a,...diff},b],rounds).amount,6);
  assert.equal(selectRecipient([a,{...b,gain:10}],rounds).amount,6);
  assert.equal(selectRecipient(finalists,rounds.map(r=>({...r,byUnit:{a:499}}))).amount,6);
});
test('prior elixirs reduce marginal attack share, critical rate caps correctly',()=>{
  assert.ok(priority(unit,'attack_up')<priority({...unit,uses:{attack_up:0}},'attack_up'));
  assert.equal(choices([unit],{},'attack_up').length,0);
  const near={...unit,base:{...unit.base,critRate:99.96}};
  assert.equal(choices([near],{crit_rate_up:18},'crit_rate_up')[0].amount,2);
  assert.equal(choices([{...unit,base:{...unit.base,critRate:100}}],{crit_rate_up:18},'crit_rate_up').length,0);
});

test('abort a virtual elixir assessment if actual progression changes between samples',async()=>{
  let level=1;
  const api={
    read:async()=>({epoch:1,mode:'normal',view:'home',fever:{},levels:level++,items:{attack_up:5}}),
    simulate:async()=>({epoch:1,units:[unit],damage:900})
  };
  await assert.rejects(compareElixirs(api,'attack_up'),/Discard comparison/);
});

test('critical-rate expectation tracks damage-weighted modifiers, including caps',()=>{
  const rounds=[
    {byUnit:{a:30},critReturns:{a:0}},
    {byUnit:{a:10},critReturns:{a:0.01}},
    {byUnit:{a:1000},critReturns:null}
  ];
  const [adjusted]=measuredCritical([unit],rounds);
  assert.equal(adjusted.critMarginal,0.0025);
  assert.equal(priority(adjusted,'crit_rate_up'),0.5);
  assert.equal(priority({...adjusted,critMarginal:0},'crit_rate_up'),0);
});

test('pair an unchanged fixed-seed preview with positive critical expectation only',async()=>{
  const rounds=Array(3).fill({byUnit:{a:500},damage:1000,critReturns:{a:0.001}});
  const api={
    read:async()=>({view:'home',epoch:1,mode:'normal',fever:{},levels:2,items:{crit_rate_up:5}}),
    simulate:async()=>({epoch:1,units:[{...unit,critMarginal:0}],damage:12000})
  };
  const result=await compareElixirs(api,'crit_rate_up',3,rounds);
  const [plan]=result.finalists;
  assert.equal(plan.gain,0);
  assert.equal(plan.expectedGain,18);
  assert.equal(selectRecipient([plan],rounds).id,'a');
  for(const override of [{item:'attack_up'},{gain:-1},{screen:-1},{expectedGain:0}])
    assert.equal(selectRecipient([{...plan,...override}],rounds),undefined);
});

test('a close rate rival permits only a repeatable six on high stock and two strong shares',async()=>{
  const rounds=Array(3).fill({byUnit:{a:400,b:380},damage:1000,critReturns:{a:0.001,b:0.001}});
  const api={
    read:async()=>({view:'home',epoch:1,mode:'normal',fever:{},levels:3,items:{crit_rate_up:72}}),
    simulate:async(_,n,p)=>({epoch:1,units:[
      {...unit,uses:{crit_rate_up:24}},{...unit,id:'b',dps:175}],
      damage:15000+(p?.amount||0)*(p?.id==='a'?6:5)})
  };
  const {finalists:[a,b]}=await compareElixirs(api,'crit_rate_up',3,rounds,true);
  const plan=selectRecipient([a,b],rounds);
  assert.equal(plan.rateReview.reason,'stable trial');
  assert.equal(plan.stableRate,true);
  assert.equal(plan.amount,6);
  assert.equal(plan.rivalGain,16);
  assert.deepEqual(plan.curve,{screen:[18,36],gain:[18,36]});
  for (const diff of [{used:23},{share:0.29},{gain:16},{screen:15},{expectedGain:15},
    ...[{screen:35},{gain:37},{amount:12},{stock:71},{expectedGain:38}].map(change=>({
      expansion:{...a.expansion,...change}
    }))]) assert.equal(selectRecipient([{...a,...diff},b],rounds).amount,3);
  const reduced=rounds.map(r=>({...r,byUnit:{a:299,b:100}}));
  assert.equal(selectRecipient([a,b],reduced).amount,3);
});

test('pass one opening time to small, paired and long dose panels across a minute rollover',async()=>{
  for(const item of ['attack_up','speed_up','crit_rate_up']) {
    let minute=59;
    const readings=[];
    const s={epoch:0,mode:'normal',view:'home',fever:{},items:{[item]:6}};
    const api={read:async()=>({...s,favoriteTimes:{a:minute++}}),
      simulate:async(_,n,p,pin,seconds,gear,times)=>{
        readings.push(times.a);
        return {units:[unit],epoch:0,damage:10000+(p?10:0)};
      },elixirPanels:async(p,times)=>{
        readings.push(times.a);
        return {epoch:0,screen:10010,damage:10010};
      }};
    await compareElixirs(api,item,item==='speed_up'?1:3);
    assert.equal(readings.length,item==='speed_up'?7:3);
    assert.ok(readings.every(v=>v===59));
  }
});

test('stop a comparison before writing a pending receipt for a later or expiring settlement',async()=>{
  const s={epoch:0,mode:'normal',view:'home',fever:{},items:{attack_up:3},phase:'result',resultLeft:9,endTick:510};
  for(const change of [{phase:'battle'},{endTick:610},{resultLeft:1.19}]) {
    let calls=0;
    const api={read:async()=>calls++?{...s,...change}:s,
      simulate:async(...args)=>{
        assert.equal(args[7],510);
        return {units:[unit],epoch:0,damage:10000};
      },elixirPanels:async(p,times,tick)=>{
        assert.equal(tick,510);
        return {epoch:0,screen:10010,damage:10010};
      }};
    await assert.rejects(compareElixirs(api,'attack_up',3,[],true),/settlement expired/);
  }
});

test('cap singles, fallback trials and the primary batch by effective critical room',async()=>{
  const item='crit_rate_up';
  const s={mode:'normal',view:'home',phase:'result',resultLeft:9,epoch:1,fever:{},items:{[item]:128}};
  const rows=Array(3).fill({damage:1000,byUnit:{a:990,b:10},critReturns:{a:.0002,b:.0001},
    rateCurves:{a:[3,6,12,24,48,96].map(n=>.0002*n)}});
  for (const room of [0,1,2,4,10,24]) {
    const sizes=[];
    const units=[{...unit,dps:9900,uses:{[item]:100},rateRoom:room},{...unit,id:'b',dps:100}];
    const api={read:async()=>s,simulate:async(_,n,p)=>{
      if (p?.id==='a') sizes.push(p.amount);
      return {units,epoch:1,damage:300000+(p?.amount||0)*(p?.id==='a'?60:1)};
    }};
    const report=await compareElixirs(api,item,3,rows,true,undefined,true);
    const best=selectRecipient(report.finalists,rows);
    assert.equal(best.id,room?'a':'b');
    assert.ok(sizes.every(n=>n<=room));
    if (room===1 || room===2 || room===24) assert.equal(best.amount,room);
  }
});

test('speed horizons need exact live prefix and full counters for both variants, otherwise reprice live',async t=>{
  t.mock.method(os,'availableParallelism',()=>32);
  const s={epoch:6,mode:'normal',view:'home',phase:'result',endTick:90,resultLeft:9,
    fever:{},items:{speed_up:26,attack_up:50},favoriteTimes:{},roster:3};
  const hint={id:'a',amount:26,blocks:[{},{}],speed:100,used:0,position:0};
  const rounds=Array(3).fill({damage:1000,byUnit:{a:1000}});
  const panel=n=>({screen:n,damage:n,epoch:6,counters:Object.fromEntries([8,40].map(k=>
    [k,[['a',k*n],['b',0],['c',0]]]))});
  let calls=0,change;
  const api={read:async()=>s,previewSpeed:async()=>{
    const p={before:panel(6000),after:panel(6060),elapsed:800,seconds:{10:[2000,2040],60:[12000,12120]}};
    change?.(p);return p;
  },elixirControl:async()=>({...panel(6000),units:[{...unit,pos:0}],prefixDps:[200]}),
    elixirPanels:async()=>panel(6060),simulate:async(_,n,plan)=>{
      calls++;return {epoch:6,damage:6000+(plan?180:0)};
    }};
  const price=async()=>(await compareElixirs(api,'speed_up',1,rounds,true,[hint])).finalists[0];
  const p=await price();
  assert.deepEqual(p.horizons,{10:.02,60:.01});
  assert.equal(p.speedPreview.matched,true);
  s.items.attack_up=0;
  assert.equal((await price()).speedPreview.matched,true);
  assert.equal(calls,0);
  for (change of [p=>p.before.counters[8][0][1]++,p=>p.after.counters[40][2][1]++,
    p=>p.seconds[10].pop(),()=>{throw Error('timeout');}]) {
    calls=0;
    const out=await price();
    assert.equal(out.speedPreview.matched,false);
    assert.deepEqual(out.horizons,{10:.03,60:.03});
    assert.equal(calls,4);
  }
});
