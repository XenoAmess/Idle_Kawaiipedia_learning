import assert from 'node:assert/strict';
import test from 'node:test';
import {confirmedRateBatch} from '../rate-batch.mjs';
import {selectRecipient} from '../dosing.mjs';

const small={id:'m',item:'crit_rate_up',amount:3,share:.96,used:79,expectedGain:351954472,
  screen:6070432749,gain:1534411040,
  expansion:{stock:148,amount:6,screen:6523855773,gain:1941126943,expectedGain:703908944},
  dozen:{stock:148,amount:12,screen:7409632594,gain:2742896544,expectedGain:1407817888}};
const rival={id:'r',gain:10348290};
const rounds=[.00069,.00036,.00159].map((v,i)=>({
  damage:100,byUnit:{m:93+i},rateCurves:{m:[v,2*v,4*v]}
}));

test('allow a discrete jump only with three measured curves and two consistent marginal panels',()=>{
  const pick=selectRecipient([small,rival],rounds);
  assert.equal(pick.amount,12);
  assert.equal(pick.intervalRate,true);
  assert.equal(confirmedRateBatch(pick),true);
  assert.equal(selectRecipient([small,rival],rounds.map(r=>({...r,rateCurves:null}))).amount,3);
  const guard=Function('return ('+confirmedRateBatch.toString()+')')();
  assert.equal(guard(pick),true);
  const c=pick.curve;
  for (const change of [{item:'speed_up'},{used:8},{stock:71},{share:.79},{observedShare:.79},
      {smallGain:42},{secondGain:42},{expectedGain:4},{rivalGain:250000000},
      {curve:{...c,intervals:c.intervals.slice(1)}},{curve:{...c,intervals:[...c.intervals.slice(1),null]}},
      {curve:{...c,screen:[150,180,240]}},{curve:{...c,gain:[100,101,102]}}])
    assert.equal(guard({...pick,...change}),false);
  for (const invalid of [[0,0,0],[.1,.2,.21],[.1,.2,NaN],[.1,-.1,.4],[]]) {
    const inputs=[...rounds.slice(0,2),{...rounds[2],rateCurves:{m:invalid}}];
    assert.equal(selectRecipient([small,rival],inputs).amount,3);
  }
});

import {Dosing} from '../dosing.mjs';

test('larger rate panels compare discrete rolls with real interval returns before spending',async()=>{
  const d=new Dosing();
  const s={mode:'normal',view:'home',phase:'result',resultLeft:9,invites:[],fever:{},epoch:8,
    endTick:100,levels:10,items:{crit_rate_up:258},contributions:{a:99,b:1}};
  const intervals=[.00054,.00108,.00216,.00432,.00864];
  d.rounds=Array.from({length:3},()=>({byUnit:s.contributions,damage:100,
    critReturns:{a:.00018,b:.00006},rateCurves:{a:intervals}}));
  const unit={base:{critRate:17.18,critMult:5.77},uses:{crit_rate_up:109}};
  const calls=[];
  const api={canDose:true,read:async()=>s,simulate:async(_,n,p)=>{
    const large={8:[18789,37240,75964],40:[18158,63355,101721]};
    const i=[12,24,48].indexOf(p?.amount);
    const delta=!p?0:p.id==='b'?10:i>=0?large[n][i]:p.amount*1200;
    if(i>=0) calls.push([n,p.amount]);
    return {epoch:8,damage:11634735+delta,units:[{...unit,id:'a',dps:384000},{...unit,id:'b',dps:3800}]};
  },dose:async p=>{
    assert.equal(d.saved.pending.amount,48);
    assert.equal(confirmedRateBatch(p),true);
    return {verified:true};
  }};
  const e=await d.attempt(api,s,Date.now());
  assert.equal(e.amount,48);
  assert.equal(e.verified,true);
  assert.deepEqual(calls,[[8,12],[40,12],[8,24],[40,24],[8,48],[40,48]]);
  const check=Function('return ('+confirmedRateBatch.toString()+')')();
  assert.equal(check(e),true);
  for (const diff of [{item:'attack_up'},{stock:47},{amount:49},{used:71},{share:.89},{observedShare:.89},
    {rivalGain:0},{rivalGain:e.expectedGain/4},{expectedGain:1},{screen:e.screen+1},{gain:e.gain-1},
    {curve:{...e.curve,gain:[69,1,e.gain]}},{curve:{...e.curve,screen:[1,2,e.screen]}},
    {curve:{...e.curve,intervals:[intervals,intervals]}},
    {curve:{...e.curve,intervals:[intervals,intervals,[...intervals.slice(0,4),.005]]}}])
    assert.equal(check({...e,...diff}),false);
});

test('an inconclusive large trial still admits its separately validated small dose',()=>{
  const p={...small,largeRate:{amount:48,stock:250,gain:0}};
  const rows=rounds.map(r=>({...r,rateCurves:{m:[...r.rateCurves.m,0.01,0.011]}}));
  const selected=selectRecipient([p,rival],rows);
  assert.equal(selected.amount,12);
  assert.equal(selected.largeRate,undefined);
});

test('recheck 192 bottles on both panels only when all three battles covered that much',async()=>{
  for (const limit of [4,5,6,7]) {
    const d=new Dosing();
    const s={mode:'normal',view:'home',phase:'result',resultLeft:9,invites:[],fever:{},epoch:8,
      endTick:100,levels:10,items:{crit_rate_up:208},contributions:{a:99,b:1}};
    const row=Array.from({length:7},(_,i)=>.0006*2**i);
    d.rounds=[7,limit,7].map(n=>({byUnit:s.contributions,damage:100,
      critReturns:{a:.0002,b:.00001},rateCurves:{a:row.slice(0,n)}}));
    const unit={base:{critRate:18.26,critMult:6.13},uses:{crit_rate_up:163}};
    const api={canDose:true,read:async()=>s,simulate:async(_,n,p)=>({
      epoch:8,damage:300000+(p?.amount||0)*(p?.id==='a'?60:1),
      units:[{...unit,id:'a',dps:9900},{...unit,id:'b',dps:100}]
    }),dose:async p=>{
      assert.ok(confirmedRateBatch(p));
      assert.equal(p.amount,3*2**(limit-1));
      return {verified:true};
    }};
    assert.equal((await d.attempt(api,s,Date.now())).amount,3*2**(limit-1));
  }
});

test('a disputed 24 uses a directly measured six or twelve, never a fraction of the final price',()=>{
  const baseline=46546735721621;
  const s={...small,screen:19580834103,gain:48587499449,damage:baseline+48587499449,
    expectedGain:22846885603,used:364,share:.99867,expansion:undefined,dozen:undefined};
  const curve={screen:[39161668205,78323336411,156646672822],gain:[94022335523,135308028825,312601268562],
    intervals:[.00043404,.00039878,.00062430].map(n=>[n,n*2,n*4,n*8])};
  const a={amount:24,stock:34,expectedGain:8*s.expectedGain,rivalGain:13577906,curve,
    gain:curve.gain[2],screen:curve.screen[2],damage:baseline+curve.gain[2]};
  const r=curve.intervals.map(v=>({damage:1000,byUnit:{m:999},rateCurves:{m:v}}));
  const pick=(p,unit=s)=>selectRecipient([{...unit,largeRate:p},{id:'b',gain:a.rivalGain}],r);
  const six=pick(a);
  assert.equal(six.amount,6);
  assert.equal(six.gain,94022335523);
  assert.equal(six.damage,baseline+six.gain);
  assert.equal(six.expectedGain,2*s.expectedGain);
  for(const diff of [{stock:23},{damage:a.damage+1},{amount:48},{curve:{}},
    {curve:{...curve,gain:[s.gain,1,a.gain]}}]) assert.equal(pick({...a,...diff}).amount,3);
  const linear={screen:[2*s.screen,4*s.screen,a.screen],gain:[2*s.gain,4*s.gain,a.gain]};
  const dozen=pick({...a,curve:linear});
  assert.equal(dozen.amount,12);
  assert.ok(confirmedRateBatch(dozen));
  assert.equal(confirmedRateBatch({...dozen,observedShare:.89}),false);
});

test('isolate an early eight-sample jump only when the remaining 32 support all three steps',()=>{
  const screen=[255864600407,308354568364,413334504277];
  const gain=[117668989264,165562068957,275854657017];
  const intervals=[.000386217,.00079019,.000431735].map(n=>[n,n*2,n*4,n*8]);
  const largeRate={amount:24,stock:31,expectedGain:286895910183,rivalGain:62333295,
    screen:screen[2],gain:gain[2],curve:{screen,gain,intervals}};
  const observed=intervals.map(v=>({damage:1000,byUnit:{m:999},rateCurves:{m:v}}));
  const selected=selectRecipient([{...small,used:367,share:.999,largeRate},rival],observed);
  assert.equal(selected.amount,24);
  assert.equal(selected.rateReview.splitSamples,true);
  const guard=Function('return ('+confirmedRateBatch.toString()+')')();
  assert.equal(guard(selected),true);
  const check=(s,g,changes)=>guard({...selected,screen:s[2],gain:g[2],...changes,
    curve:{screen:s,gain:g,intervals}});
  assert.equal(check(screen,[52000000000,gain[1],gain[2]]),false);
  assert.equal(check(screen,[gain[0],135000000000,gain[2]]),false);
  assert.equal(check(screen,[gain[0],gain[1],205000000000]),false);
  assert.equal(check([screen[0],355000000000,screen[2]],gain),false);
  assert.equal(check(screen,gain,{expectedGain:190000000000}),false);
  assert.equal(check(screen,gain,{rivalGain:5000000000}),false);
  assert.equal(guard({...selected,amount:48,stock:48,curve:{screen,gain,
    intervals:intervals.map(v=>[...v,v.at(-1)*2])}}),false);
});

test('a dominant carry can spend the measured dozen below 24 without estimating unobserved intervals',async()=>{
  const run=async ({stock=23,cap=22.88,used=394,row=[.0006,.0012,.0024],end=930,share=99}={})=>{
    const s={mode:'normal',view:'home',phase:'result',resultLeft:9,invites:[],fever:{},epoch:8,
      endTick:100,levels:10,items:{crit_rate_up:stock},contributions:{a:share,b:100-share}};
    const d=new Dosing();
    d.rounds=Array.from({length:3},(_,i)=>({byUnit:s.contributions,damage:100,
      critReturns:{a:.0002,b:.00006},rateCurves:{a:i===1?row:[.0006,.0012,.0024]}}));
    const unit={base:{critRate:cap,critMult:9.19},uses:{crit_rate_up:used}};
    const values=(n,p)=>!p?0:p.id==='b'?3:p.amount===12 && n===40?end:p.amount*60;
    const api={canDose:true,read:async()=>s,simulate:async(_,n,p)=>({
      epoch:8,damage:300000+values(n,p),units:[{...unit,id:'a',dps:9990},{...unit,id:'b',dps:10}]
    }),dose:async p=>{
      if(p.amount===12) assert.ok(confirmedRateBatch(p));
      return {verified:true};
    }};
    return d.attempt(api,s,Date.now());
  };
  for(const stock of [12,19,23]) {
    const pick=await run({stock});
    assert.equal(pick.amount,12);
    assert.equal(pick.gain,930);
    const guard=Function('return ('+confirmedRateBatch.toString()+')')();
    for(const diff of [{smallGain:1},{secondGain:1},{used:71},{stock:11},{share:.89},
      {observedShare:.89},{rivalGain:100},{curve:{...pick.curve,intervals:[]}},
      {curve:{...pick.curve,gain:[180,225,930]},secondGain:45}])
      assert.equal(guard({...pick,...diff}),false);
  }
  for(const opts of [{cap:99.77},{row:[]},{row:[.0006,.0012,.0014]},
    {used:71},{stock:11},{share:89},{end:270}]) assert.ok((await run(opts)).amount<=6);
});

test('an intermediate dose needs measured primary and additional points in every damage window',async()=>{
  async function run(stock,missing=false,cap=20,horizon=stock) {
    const d=new Dosing();
    const s={mode:'normal',view:'home',phase:'result',resultLeft:9,invites:[],fever:{},epoch:8,
      endTick:100,levels:10,items:{crit_rate_up:stock,attack_up:0,speed_up:0,crit_mult_up:0},
      contributions:{a:990,b:10},critReturns:{a:.0002,b:.00001}};
    const now=Date.now();
    d.track({...s,items:{...s.items,crit_rate_up:0}},9,now-60000);
    d.track(s,9,now);
    const doses=n=>Array.from({length:10},(_,i)=>n*2**i).filter(v=>v<=horizon).map(v=>.0002*v);
    const both={primary:doses(3),midpoints:doses(9),lower:doses(15),upper:doses(21)};
    for(const tick of [100,200,300]) {
      s.endTick=tick;
      for(const i of [1,2,3,4]) {
        const row=missing && tick===200 && i===3 ?
          missing===true?both.primary:{...both,[missing]:undefined} : both;
        d.record({...s,phase:'battle',battleLeft:10-2*i,rateWindow:{a:[i*200,.0002,row]}});
      }
      d.record({...s,rateCurves:{a:both}},{event:'round',damage:1000,endTick:tick});
    }
    const calls=[];
    const unit={base:{critRate:cap,critMult:5},uses:{crit_rate_up:200}};
    const api={canDose:true,read:async()=>s,simulate:async(_,n,p)=>{
      if(p?.id==='a' && n===40) calls.push(p.amount);
      return {epoch:8,damage:300000+(p?.amount||0)*(p?.id==='a'?60:1),
        units:[{...unit,id:'a',dps:9900},{...unit,id:'b',dps:100}]};
    },dose:async p=>{
      assert.equal(confirmedRateBatch(p),true);
      return {verified:true};
    }};
    const e=await d.attempt(api,s,now);
    assert.deepEqual(calls,[3,e.amount/4,e.amount/2,e.amount]);
    return e;
  }
  const check=Function('return ('+confirmedRateBatch.toString()+')')();
  for(const n of [36,72,144,288]) {
    const e=await run(n);
    assert.equal(e.amount,n);
    assert.ok(check(e));
    const rows=e.curve.midpoints;
    for(const midpoints of [null,rows.slice(1),[...rows.slice(1),rows[0].slice(1)],
      rows.map(r=>r.map(x=>x*.8)),rows.map(r=>[...r.slice(0,-1),NaN])])
      assert.equal(check({...e,curve:{...e.curve,midpoints}}),false);
  }
  for(const n of [60,84,120,168,240,336,480,672,960,1344]) {
    const e=await run(n);
    assert.equal(e.amount,n);
    assert.ok(check(e));
    const rows=e.curve.quarters;
    for(const quarters of [null,rows.slice(1),[...rows.slice(1),rows[0].slice(1)],
      rows.map(r=>r.map(x=>x*.8)),rows.map(r=>[...r.slice(0,-1),NaN])])
      assert.equal(check({...e,curve:{...e.curve,quarters}}),false);
    assert.equal(check({...e,stock:n-1}),false);
    assert.equal(check({...e,curve:{...e.curve,midpoints:rows}}),false);
    assert.equal(check({...e,curve:{...e.curve,step:3}}),false);
  }
  assert.equal((await run(336,'upper')).amount,288);
  assert.equal((await run(240,'lower')).amount,192);
  assert.equal((await run(336,false,94)).amount,288);
  // A measured tier above inventory must never reach the proposal or transaction.
  assert.equal((await run(160,false,20,320)).amount,144);
  assert.equal((await run(288,true)).amount,192);
  assert.equal((await run(288,false,96)).amount,192);
});

test('price the exact critical remainder only with matching measured windows and both live panels',async()=>{
  async function run(stock,change={}) {
    const d=new Dosing();
    const s={mode:'normal',view:'home',phase:'result',resultLeft:9,invites:[],fever:{},epoch:8,
      levels:10,items:{crit_rate_up:stock},contributions:{a:990,b:10},critReturns:{a:.0002,b:.00001}};
    const step=Math.floor(stock/4);
    const sizes=[step,2*step,stock];
    const tail={amount:stock,values:sizes.map(n=>n*.0002)};
    const tiers=n=>Array.from({length:11},(_,i)=>n*2**i).filter(x=>x<=stock).map(x=>x*.0002);
    const series={tails:[tail],primary:tiers(3),midpoints:tiers(9),lower:tiers(15),upper:tiers(21)};
    const now=Date.now();
    if (change.incoming) {
      d.track({...s,items:{crit_rate_up:0,attack_up:0,crit_mult_up:0,speed_up:0}},7,now-60000);
      d.track({...s,items:{...s.items,attack_up:0,crit_mult_up:0,speed_up:0}},7,now);
    }
    for(const tick of [100,200,300]) {
      s.endTick=tick;
      for(const i of [1,2,3,4]) {
        const other={amount:stock-2,values:[.0002,.0004,.0002*(stock-2)]};
        const row=tick===200 && i===2 && change.drop?{...series,tails:[change.drop]}:
          change.loot && (tick<300 || i<=2)?{...series,tails:[other,tail]}:series;
        d.record({...s,phase:'battle',battleLeft:10-2*i,rateWindow:{a:[i*200,.0002,row]}});
      }
      d.record({...s,rateCurves:{a:series}},{event:'round',damage:1000,endTick:tick});
    }
    const calls=[];
    const unit={base:{critRate:change.cap??20,critMult:5},uses:{crit_rate_up:200}};
    const api={canDose:true,read:async()=>s,simulate:async(_,n,p)=>{
      if(p?.id==='a' && p.amount!==3) calls.push([n,p.amount]);
      const gain=p?.amount===stock && n===40 && change.bad ? 50:(p?.amount||0)*(p?.id==='a'?60:1);
      return {epoch:8,damage:300000+gain,units:[{...unit,id:'a',dps:9900},{...unit,id:'b',dps:100}]};
    },dose:async p=>{
      if(p.amount>3) assert.ok(confirmedRateBatch(p));
      return {verified:true};
    }};
    const e=await d.attempt(api,s,Date.now());
    if(e.amount===stock)
      assert.deepEqual(calls,sizes.filter(n=>n!==3).flatMap(n=>[[8,n],[40,n]]));
    return e;
  }
  const guard=Function('return ('+confirmedRateBatch.toString()+')')();
  for(const n of [4,5,6,7,8,9,10,11,13,17,23,25,29,33,35,37,43,47]) {
    const e=await run(n);
    assert.equal(e.amount,n);
    assert.ok(guard(e));
    const curve=e.curve;
    for(const diff of [{used:71},{stock:n+1},{observedShare:.89},{share:.89},{rivalGain:100},
      {smallGain:1},{secondGain:1},{screen:2},{gain:3},{expectedGain:2},
      {curve:{...curve,step:curve.step+1}},{curve:{...curve,intervals:curve.intervals.slice(1)}},
      {curve:{...curve,intervals:[[.01,.02,.121],...curve.intervals.slice(1)]}},
      {curve:{...curve,screen:[1,2,e.screen]}},{curve:{...curve,gain:[100,101,e.gain]}}])
      assert.equal(guard({...e,...diff}),false);
  }
  for(const drop of [{},{amount:8,values:[.0002,.0004,.0014]},
    {amount:7,values:[.0002,.0004,0]},{amount:7,values:[.0002,.0004]}])
    assert.equal((await run(7,{drop})).amount,3);
  for (const n of [49,53,59,67,83,95,108,191,239,330,432]) {
    const e=await run(n,{incoming:true});
    assert.equal(e.amount,n);
    assert.ok(e.curve.tail && guard(e));
    assert.equal(guard({...e,curve:{...e.curve,quarters:e.curve.intervals}}),false);
  }
  assert.equal((await run(53,{drop:{}})).amount,48);
  assert.equal((await run(108)).amount,96);
  assert.equal((await run(432)).amount,384);
  for (const n of [9,10]) {
    assert.equal((await run(n,{loot:true})).amount,n);
    assert.equal((await run(n,{loot:true,drop:{amount:n-2,values:[.0002,.0004,.0014]}})).amount,3);
  }
  assert.equal((await run(7,{cap:99.88})).amount,3);
  assert.equal((await run(7,{bad:true})).amount,3);
  assert.equal((await run(19,{drop:{}})).amount,12);
  assert.equal((await run(35,{drop:{}})).amount,24);
  assert.equal((await run(47,{drop:{}})).amount,36);
});

test('the new recipient must build a dose history and prove every early increment on both panels',()=>{
  const guard=Function('return ('+confirmedRateBatch.toString()+')')();
  const capped={id:'a',rate:100,native:[3000000,2970000,27000],rounds:Array(3).fill([1000,990,9])};
  for (const [amount,used] of [[12,12],[24,24],[48,72]]) {
    const step=amount/4;
    const gain=[step,step*2,amount].map(n=>10*n);
    const intervals=Array(3).fill([3,6,12,24,48].filter(n=>n<=amount).map(n=>n/2700));
    const curve={step,capped,intervals,screen:gain,gain};
    const plan={id:'b',item:'crit_rate_up',amount,stock:300,used,share:.009,observedShare:.009,
      smallGain:gain[0],secondGain:gain[0],gain:gain[2],screen:gain[2],rivalGain:3,expectedGain:gain[2],curve};
    assert.ok(guard(plan));
    assert.equal(guard({...plan,used:used-1}),false);
    assert.equal(guard({...plan,curve:{...curve,capped:undefined}}),false);
    if (used<72) {
      assert.equal(guard({...plan,curve:{...curve,step:undefined}}),false);
      assert.equal(guard({...plan,curve:{...curve,screen:[gain[0],gain[0]*1.4,gain[2]]}}),false);
      assert.equal(guard({...plan,curve:{...curve,gain:[gain[0],gain[0]*1.4,gain[2]]}}),false);
    }
  }
});

test('an early unreliable 24 can fall back to a directly measured 12 with a separate expectation',()=>{
  const capped={id:'a',rate:100,native:[3000000,2970000,27000],rounds:Array(3).fill([1000,990,9])};
  const rows=capped.rounds.map(()=>({byUnit:{a:990,b:9,c:1},damage:1000,rateCapped:'a',
    rateCurves:{b:[3,6,12,24].map(n=>n/2700)}}));
  const original={item:'crit_rate_up',id:'b',amount:3,used:24,damage:3000030,gain:30,screen:30,
    share:.009,expectedGain:30};
  const curve={capped,step:6,screen:[60,120,288],gain:[60,120,288],intervals:rows.map(r=>r.rateCurves.b)};
  const largeRate={amount:24,stock:100,screen:288,gain:288,expectedGain:240,damage:3000288,rivalGain:3,curve};
  const pick=(trial=largeRate,samples=rows)=>selectRecipient([{...original,largeRate:trial}],samples);
  const smaller=pick();
  assert.ok(confirmedRateBatch(smaller));
  assert.equal(smaller.amount,12);
  assert.equal(smaller.expectedGain,120);
  assert.equal(smaller.damage,3000120);
  assert.deepEqual(smaller.curve.gain,[30,60,120]);
  assert.equal(pick({...largeRate,damage:3000289}).amount,3);
  assert.equal(pick({...largeRate,curve:{...curve,screen:[60,61,288]}}).amount,3);
  assert.equal(pick(largeRate,[...rows.slice(1),{...rows[0],rateCurves:{}}]).amount,3);
  assert.equal(selectRecipient([{...original,used:48,largeRate}],rows).amount,24);
});

test('after overflow saturation only a repeatable winner of three equal 48-bottle trials may expand',async()=>{
  const guard=Function('return ('+confirmedRateBatch.toString()+')')();
  const s={mode:'normal',view:'home',phase:'result',resultLeft:9,invites:[],fever:{},epoch:8,
    endTick:100,levels:10,items:{crit_rate_up:155},rateCapped:'a'};
  const units=['a','b','c','d'].map((id,i)=>({id,dps:[999000,500,350,150][i],
    rateRoom:i===0?0:500,base:{critRate:40,critMult:5},uses:{crit_rate_up:72}}));
  const byUnit={a:999000,b:500,c:350,d:150};
  const rows=[1,2,3].map(()=>({byUnit,damage:1000000,rateCapped:'a',
    critReturns:{a:0,b:.001,c:.001,d:.001},rateCurves:{b:[.003,.006,.012]}}));
  const calls=[];
  const d=new Dosing();
  d.rounds=rows;
  let request;
  const api={canDose:true,read:async()=>s,simulate:async()=>({epoch:8,damage:30000000,units}),
    elixirPanels:async p=>{
      calls.push([p.id,p.amount]);
      const damage=30000000+p.amount*({b:15,c:10,d:5})[p.id];
      return {epoch:8,damage,screen:damage};
    },dose:async p=>{request=p;return {verified:true};}};
  const result=await d.attempt(api,s,Date.now());
  assert.equal(result.amount,48);
  assert.equal(result.id,'b');
  assert.deepEqual(calls.slice(-3),[['b',48],['c',48],['d',48]]);
  assert.ok(guard(request));
  const {curve}=request;
  const other=curve.comparison.map(p=>p.id==='c'?{...p,screen:705}:p);
  for (const change of [{small:[14,15]},{comparison:other},{comparison:other.slice(0,2)},
      {intervals:curve.intervals.slice(1)},{capped:{...curve.capped,room:1}},
      {capped:{...curve.capped,rounds:[[1000,950,30],...curve.capped.rounds]}}])
    assert.equal(guard({...request,curve:{...curve,...change}}),false);
  for (const change of [{amount:24},{used:23},{stock:47},{expectedGain:5000},{gain:710}])
    assert.equal(guard({...request,...change}),false);
});

test('price equal secondary stacks once, reject noise and recheck the winner in the renderer',async()=>{
  const guard=Function('return ('+confirmedRateBatch.toString()+')')();
  const s={mode:'normal',view:'home',phase:'result',resultLeft:9,invites:[],fever:{},epoch:8,
    endTick:100,levels:10,items:{crit_rate_up:1456},rateCapped:'a'};
  const units=['a','b','c','d'].map((id,i)=>({id,dps:[999000,390,380,70][i],
    rateRoom:i===0?0:500,base:{critRate:40,critMult:5},uses:{crit_rate_up:3}}));
  const byUnit={a:999000,b:390,c:380,d:70};
  const curve=[.003,.006,.012,.024,.048,.096,.192];
  const d=new Dosing();
  d.rounds=[1,2,3].map(()=>({byUnit,damage:1000000,rateCapped:'a',
    critReturns:{a:0,b:.001,c:.001,d:.001},rateCurves:{b:curve},settledRates:{c:curve,d:curve}}));
  const calls=[];
  let request;
  const api={canDose:true,read:async()=>s,simulate:async()=>({epoch:8,damage:30000000,units}),
    elixirPanels:async p=>{
      calls.push(p.amount);
      const damage=30000000+({b:2000,c:2100,d:400})[p.id];
      return {epoch:8,damage,screen:damage};
    },dose:async p=>{request=p;return {verified:true};}};
  const result=await d.attempt(api,s,Date.now());
  assert.equal(result.amount,192);
  assert.equal(result.id,'c');
  assert.equal(result.curve.windows,0);
  assert.deepEqual(calls,[192,192,192]);
  assert.ok(guard(request));
  const {trials}=request.curve;
  for (const change of [{amount:96},{stock:191},{expectedGain:2},{screen:1},
    {curve:{...request.curve,intervals:[.19,.19]}},
    {curve:{...request.curve,trials:trials.map(t=>t.id==='b'?{...t,screen:2400,gain:2400}:t)}},
    {curve:{...request.curve,trials:trials.slice(1)}}]) assert.equal(guard({...request,...change}),false);
});

test('a new contributor with no prior doses can compete against thin residual damage after Zenith',async()=>{
  for (const leader of [8900,9520]) {
    const d=new Dosing(),s={mode:'normal',view:'home',phase:'result',resultLeft:9,invites:[],fever:{},
      epoch:8,endTick:100,levels:10,items:{crit_rate_up:343},rateCapped:'a'};
    const byUnit={a:99990000,b:leader,c:230,d:38,e:22,f:3};
    const units=Object.entries(byUnit).map(([id,dps],i)=>({id,dps,
      rateRoom:[0,250,19,2000,3500,500][i],base:{critRate:40,critMult:5},uses:{crit_rate_up:0}}));
    const curve=[.003,.006,.012,.024,.048,.096,.192];
    d.rounds=[1,2,3].map(()=>({byUnit,damage:1e8,rateCapped:'a',rateCurves:{b:curve},
      settledRates:{d:{primary:curve},e:curve,f:curve}}));
    const calls=[];
    const api={canDose:true,read:async()=>s,simulate:async()=>({epoch:8,damage:3e9,units}),
      elixirPanels:async p=>{
        calls.push([p.id,p.amount]);
        const damage=3e9+Math.round(byUnit[p.id]*30*.19);
        return {epoch:8,damage,screen:damage};
      },dose:async p=>({verified:confirmedRateBatch(p)})};
    const result=await d.attempt(api,s,Date.now());
    assert.equal(result.id,'b');
    assert.equal(result.verified,true);
    assert.deepEqual(calls,[['b',192],['d',192],['e',192]]);
  }
});

test('a stronger residual 48 outranks a weaker 192 without spending an extra comparison',async()=>{
  const d=new Dosing(),s={mode:'normal',view:'home',phase:'result',resultLeft:9,invites:[],fever:{},
    epoch:8,endTick:100,levels:10,items:{crit_rate_up:257},rateCapped:'a'};
  const byUnit={a:99990000,b:8900,c:30,d:38,e:22};
  const units=Object.entries(byUnit).map(([id,dps],i)=>({id,dps,
    rateRoom:[0,58,2000,2000,3500][i],base:{critRate:40,critMult:5},uses:{crit_rate_up:i===1?192:0}}));
  const curve=[.003,.006,.012,.024,.048,.096,.192];
  d.rounds=[1,2,3].map(()=>({byUnit,damage:1e8,rateCapped:'a',rateCurves:{b:curve.slice(0,5)},
    settledRates:{c:curve,d:curve,e:curve}}));
  const calls=[];
  const api={canDose:true,read:async()=>s,simulate:async()=>({epoch:8,damage:3e9,units}),
    elixirPanels:async p=>{
      calls.push(p.amount);
      const damage=3e9+Math.round(byUnit[p.id]*30*.048);
      return {epoch:8,damage,screen:damage};
    },dose:async p=>({verified:confirmedRateBatch(p)})};
  const result=await d.attempt(api,s,Date.now());
  assert.equal(result.id,'b');
  assert.equal(result.verified,true);
  assert.deepEqual(calls,[48,48,48]);
});
