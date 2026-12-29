import test from 'node:test';
import assert from 'node:assert/strict';
import {Dosing,compactPairWindow} from '../dosing.mjs';
import {auditElixirs} from '../elixir-audit.mjs';

const at=1000000;
const noop=()=>false;
async function setup(t) {
  let now=at, disk;
  t.mock.method(Date,'now',()=>now);
  const d=new Dosing({},value=>{disk=structuredClone(value);});
  const s={epoch:2,mode:'normal',phase:'result',view:'home',resultLeft:9.9,invites:[],fever:{},
    formation:'f',equipped:'e',progress:1,ranks:{a:480},levels:800,endTick:300,play:60,
    items:{attack_up:50,crit_mult_up:50,crit_rate_up:0,speed_up:0},contributions:{a:995,b:5}};
  const hits=[],calls=[];
  const api={
    canDose:true,read:async()=>structuredClone(s),
    simulate:async(_,n,plan)=>{
      hits.push([s.progress,plan?.item,plan?.amount,n]);
      const base=s.progress*300000;
      return {epoch:2,damage:base+(plan?.amount??0)*(plan?.id==='a'?600:10),
        units:['a','b'].map(id=>({id,name:id,dps:base*s.contributions[id]/30000,rawAttack:100,
          base:{critRate:50,critMult:6},uses:{attack_up:100,crit_mult_up:100}}))};
    },
    dose:async p=>{
      assert.deepEqual([disk.pending.token,p.progress,p.stock],[p.token,s.progress,s.items[p.item]]);
      hits.push('write');
      calls.push(p);
      s.resultLeft-=3.6;
      s.items[p.item]-=p.amount;
      now+=3600;
      return {verified:true,before:{used:p.used,stock:p.stock,stat:10},
        after:{used:p.used+p.amount,stock:s.items[p.item],stat:11},progress:++s.progress};
    }
  };
  for(let i=1;i<=3;i++) d.record({...s,endTick:100*i},{event:'round',damage:1000});
  d.track(s,8,now);
  const opening=await api.read(),before=d.rounds;
  const first=await d.attempt(api,opening,now);
  assert.equal(first.item,'crit_mult_up');
  assert.equal(first.verified,true);
  const pair=(stop=noop)=>d.pairPower(api,opening,first,before,stop);
  return {d,s,first,api,calls,hits,before,pair,saved:()=>disk,advance:ms=>now+=ms};
}

test('two tickets, a new control after the first write, and one joint observation',async t=>{
  const {d,s,first,pair,calls,hits,saved}=await setup(t);
  const second=await pair();
  assert.equal(second.item,'attack_up');
  assert.equal(second.verified,true);
  assert.equal(second.baseline,2*first.baseline);
  assert.deepEqual(second.paired,{item:first.item,amount:50});
  assert.notEqual(calls[0].token,calls[1].token);
  assert.deepEqual(hits.slice(hits.indexOf('write')+1,-1).filter(x=>x[1]===undefined).map(x=>x[3]),[8,40]);
  assert.equal(saved().quickDoses,0);
  assert.equal(saved().pending,undefined);
  assert.deepEqual(saved().flow.changes.map(e=>e.count),[-50,-50]);
  assert.equal(await pair(),undefined);
  assert.equal(calls.length,2);
  const time=new Date(Date.now()+1).toISOString();
  const audit=auditElixirs([first,second].map(x=>({...x,time})),{time,items:s.items},at);
  assert.equal(audit.spent,100);
  assert.equal(audit.invalid,0);
  let study;
  for(let i=1;i<=3;i++) study=d.record({...s,endTick:300+i*100,play:60+20*i},{event:'round',damage:1000});
  assert.equal(study.reason,'complete');
  assert.deepEqual(study.pair,{item:'attack_up',amount:50});
  assert.equal(study.before.count,3);
  assert.equal(study.after.count,3);
});

test('a short result, changed build or player control keeps only the first dose',async t=>{
  const {s,first,api,pair,d,calls,before,advance}=await setup(t);
  const clean=await api.read();
  for(const patch of [{endTick:400},{progress:1},{levels:801},{epoch:3},{equipped:'x'},{formation:'other'},
    {invites:[5]},{focused:true},{paused:true},{skillActive:true},{fever:{running:true}},
    {phase:'battle'},{view:'seals'},{waiting:[[5,12]]},{items:{...s.items,attack_up:51}}]) {
    api.read=async()=>({...clean,...patch});
    assert.equal(await pair(),undefined);
  }
  api.read=async()=>structuredClone(s);
  s.resultLeft=5.9;
  assert.equal((await pair()).reason,'short settlement');
  s.resultLeft=6.4;
  assert.equal(await pair(()=>true),undefined);
  before[0].damage=1500;
  assert.equal(await pair(),undefined);
  before[0].damage=1000;
  first.verified=false;
  assert.equal(await pair(),undefined);
  first.verified=true;
  let reads=0;
  api.read=async()=>({...s,resultLeft:++reads>2?3:6.4});
  const missed=await pair();
  assert.equal(missed.reason,'curve window closed');
  assert.equal(missed.review.resultLeft,3);
  assert.equal(missed.review.required,4.2);
  advance(1000);
  assert.equal(await pair(),undefined);
  assert.equal(calls.length,1);
  assert.equal(d.saved.study.pair,undefined);
  assert.equal(d.saved.pending,undefined);
});

test('a lost second receipt freezes only new writes and recovers once',async t=>{
  const {s,api,pair,saved,first,calls}=await setup(t);
  let receipt;
  const send=api.dose;
  api.dose=async p=>{
    receipt={...p,result:await send(p)};
    throw Error('lost reply');
  };
  await assert.rejects(pair(),/lost reply/);
  assert.deepEqual(saved().pending.paired,{item:first.item,amount:50});
  assert.equal(await pair(),undefined);
  const restart=new Dosing(saved());
  const lookup={doseReceipt:async()=>receipt};
  const restored=await restart.reconcile(lookup,s,Date.now());
  assert.equal(restored.verified,true);
  assert.equal(restored.paired.item,'crit_mult_up');
  assert.equal(restored.item,'attack_up');
  assert.equal(await restart.reconcile(lookup,s,Date.now()),undefined);
  assert.equal(calls.length,2);
  assert.equal(restart.saved.study,undefined);
});

test('a 5.95 second result may use both prefix controls but still requires a full new curve',async t=>{
  const {s,api,pair}=await setup(t);
  s.resultLeft=5.95;
  let controls=0;
  api.elixirControl=async()=>{
    const full=await api.simulate([],40);
    controls++;
    return {...full,screen:full.damage,prefixDps:full.units.map(u=>u.dps)};
  };
  api.elixirPanels=async p=>{
    const r=await api.simulate([],40,p);
    return {...r,screen:r.damage};
  };
  const result=await pair();
  assert.equal(controls,1);
  assert.equal(result.verified,true);
  assert.equal(result.amount,50);
  assert.equal(result.batchReview.opening,5.95);
  assert.equal(result.curve.gain.length,3);
});

test('honor the exact paired quote boundary despite fractional clock subtraction',async t=>{
  const {s,api,pair,calls}=await setup(t);
  api.elixirControl=async()=>{
    const result=await api.simulate([],40);
    return {...result,screen:result.damage,prefixDps:result.units.map(u=>u.dps)};
  };
  api.elixirPanels=async plan=>{
    const result=await api.simulate([],40,plan);
    return {screen:result.damage,damage:result.damage,epoch:result.epoch};
  };
  for (s.resultLeft of [5.75,5.79999,NaN,Infinity])
    assert.equal((await pair()).reason,'short settlement');
  s.resultLeft=5.79999999999998;
  assert.equal((await pair()).verified,true);
  assert.equal(calls.length,2);
});

test('a pending ten-person reprice also protects the second half of an ordinary power pair',async t=>{
  const {d,pair,calls,saved}=await setup(t);
  d.powerWaitUntil={attack_up:at+15000};
  assert.equal(await pair(),undefined);
  assert.equal(calls.length,1);
  assert.equal(saved().pending,undefined);
  assert.equal(saved().study.pair,undefined);
});

test('shorter second opening requires two compact screens and a fast matched full first panel',()=>{
  const first={verified:true,item:'attack_up',prescreen:{saved:2},amount:50,after:{stock:0},id:'a',
    batchReview:{parallel:{status:'matched',early:true,midpoint:true,live:3300,elapsed:3300,checked:50}}};
  const second={item:'crit_mult_up',stock:52,ids:['a','b','c']};
  assert.ok(compactPairWindow(first,second));
  for (const patch of [{verified:false},{id:'b'},{item:'speed_up'},{amount:97},{after:{stock:1}},{prescreen:null}])
    assert.ok(!compactPairWindow({...first,...patch},second));
  for (const patch of [{early:false},{elapsed:3301},{live:3301},{live:NaN},{checked:3},{status:'mismatch'},{midpoint:false}])
    assert.ok(!compactPairWindow({...first,batchReview:{parallel:{...first.batchReview.parallel,...patch}}},second));
  for (const patch of [{stock:97},{stock:23},{ids:['a','b','b']},{item:'attack_up'},{afterSpeed:true}])
    assert.ok(!compactPairWindow(first,{...second,...patch}));
});
