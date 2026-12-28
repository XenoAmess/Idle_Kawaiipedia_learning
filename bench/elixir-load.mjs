// Offline only. Use the real rotation, contributions, curves, studies,
// dose gates and receipt ledger. Native responses and frame wins are
// synthetic, so these numbers are scheduling capacity, never gameplay.
import test from 'node:test';
import assert from 'node:assert/strict';
import {criticalRefill,kinds} from '../elixir-flow.mjs';
import {SpeedReview,speedTarget,speedWindowPlan} from '../speed-review.mjs';
import {Dosing} from '../dosing.mjs';
import {confirmedPowerBatch} from '../power-batch.mjs';
import {confirmedRateBatch} from '../rate-batch.mjs';
import {speedBatchReady} from '../speed-batch.mjs';

const fill=n=>Object.fromEntries(kinds.map(k=>[k,n]));
const stats={samples:160,wins:120,gain:.06,standardError:.01,halves:[.05,.07]};
const ticks=180;
async function run(t,rate,delay,interruptions=false,nearCap=false,fresh=false,scale=1,measureDelay=false,pair=false) {
  let now=900000,stock=fill(256),used=fill(100),income=0,job,stalls=0;
  if (nearCap) used.crit_rate_up=4488;
  const uses={a:used,b:fill(fresh?0:100),c:fill(100)};
  const critical={a:0,b:0,c:0};
  const spent=fill(0),largest=fill(0),count=fill(0);
  const d=new Dosing(),review=new SpeedReview();
  const bonus=fill(0),peak=fill(256),exposure=fill(0);
  let atHour,discarded=0,skipped=0;
  const declined=[];
  // Four 40-second challenges with the measured stage 15 reward size.
  // Nine FEVER rounds and two recruitment windows interrupt the hour.
  const awards=[15,60,105,150];
  const invitations=[54,123];
  const drops={attack_up:115,crit_rate_up:15,crit_mult_up:115,speed_up:104};
  t.mock.method(Date,'now',()=>now+5000);
  const s={view:'home',mode:'normal',phase:'result',resultLeft:9,epoch:3,items:stock,invites:[],fever:{},
    endTick:0,play:0,formation:'1:water',equipped:'e',positions:{a:1},worn:{a:{}},ranks:{a:5},
    progress:1,collection:{revision:2,starRevision:2},contributions:{a:990,b:9,c:1},critReturns:{a:.0002,b:1/2700,c:1/3000}};
  const price=p=>scale*(3000000+(p?.amount||0)*(p?.id==='a'?(p.item==='speed_up'?12000:600):p?.id==='b'?10:1));
  const api={canDose:true,read:async()=>s,
    simulate:async(_,n,p)=>({epoch:3,damage:price(p),units:Object.keys(uses).map((id,i)=>({
      id,pos:i+1,dps:s.contributions[id]*100*scale,uses:uses[id],rawAttack:100,
      base:{critRate:10+uses[id].crit_rate_up/50,critMult:5,speed:210+uses[id].speed_up}
    }))}),
    elixirPanels:async p=>({epoch:3,screen:price(p),damage:price(p)}),
    dose:async p=>{
      const {item,amount}=p;
      assert.equal(stock[item],p.stock);
      const recipient=uses[p.id];
      assert.equal(recipient[item],p.used);
      if (item==='crit_rate_up') {
        assert.ok(p.used+amount<=4500);
        if (fresh && p.id==='b' && p.used<72) {
          assert.ok(amount<=(p.used<12?3:p.used<24?12:24));
          if (amount>3) assert.ok(confirmedRateBatch(p));
        }
        critical[p.id]+=amount;
      }
      assert.ok(stock[item]>=amount && amount>0);
      if(amount>6) assert.ok(confirmedPowerBatch(p) || confirmedRateBatch(p) || speedBatchReady(p));
      stock[item]-=amount;
      spent[item]+=amount;
      recipient[item]+=amount;
      count[item]++;
      largest[item]=Math.max(largest[item],amount);
      if(item==='speed_up') job=undefined;
      return {verified:true,before:{stock:p.stock},after:{stock:stock[item],used:recipient[item]},progress:++s.progress};
    }};
  d.track(s,7,now);
  for(let tick=1;tick<=ticks+(interruptions?30:0);tick++) {
    now+=20000;
    s.endTick+=100;
    s.play+=20;
    if(tick<=ticks && tick%3===0) {
      const n=rate==='step'?(tick<=90?4:48):rate;
      for(const k of kinds) stock[k]+=n;
      income+=n;
    }
    if(interruptions) {
      if(awards.includes(tick)) for(const k of kinds) {
        stock[k]+=drops[k];
        bonus[k]+=drops[k];
      }
      s.mode=awards.some(n=>tick===n || tick===n-1)?'challenge':'normal';
      const next=invitations.find(n=>n>tick);
      s.waiting=next?[[5,(next-tick)*20]]:[];
      s.invites=invitations.includes(tick)?[5]:[];
      s.fever={running:tick>=90 && tick<99,charge:tick<90?tick*20:Math.max(0,tick-99)*20};
      if(s.invites.length) {
        s.formation+='|'+tick+':fire';
        if(job) discarded++;
        job=undefined;
      }
      if(tick>ticks) s.fever.charge=0;
      for(const k of kinds) peak[k]=Math.max(peak[k],stock[k]);
    }
    const rates=d.track(s,7,now);
    // The original scenarios have no timing evidence. In paired runs
    // reveal the audit duration only after the first complete review.
    if (measureDelay && job && now-job.captured>=delay) d.speedElapsed=delay;
    if(interruptions && tick<=ticks) for(const k of kinds) exposure[k]+=stock[k];
    if(interruptions && (s.invites.length || s.fever.running || s.mode!=='normal')) {
      d.record(s,{event:'excluded-round',endTick:s.endTick});
      assert.equal(await d.attempt(api,s,now),undefined);
      skipped++;
      continue;
    }
    const safe=!interruptions || review.eligible({...s,phase:'battle',battleLeft:9},now);
    if(!job && stock.speed_up>=2 && safe && !speedWindowPlan(s,d.saved,rates,now,delay).wait) {
      const amount=speedTarget(stock.speed_up,rates.items.speed_up.rate);
      job={id:'a',amount,used:used.speed_up,speed:210+used.speed_up,position:1,epoch:3,
        captured:now,boardRevision:2,starRevision:2,formation:s.formation,worn:{},
        native:{10:.06,30:.06,60:.06},blocks:[now,now+160].map(seedStart=>({seedStart,firstTen:stats,full:stats}))};
    }
    s.critReturns.a=used.crit_rate_up>=4500 ? 0 : .0002;
    s.rateCapped=used.crit_rate_up>=4500?'a':undefined;
    const id=s.rateCapped?'b':'a';
    const delta=s.critReturns[id];
    const stack=stock.crit_rate_up;
    const horizon=stack>=48?stack*2:48;
    const series=start=>Array.from({length:11},(_,i)=>start*2**i)
      .filter(n=>n<=Math.min(horizon,4500-uses[id].crit_rate_up)).map(n=>delta*n);
    const curve={primary:series(3),midpoints:series(9),lower:series(15),upper:series(21)};
    const addTail=amount=>{
      if (amount%12===0 && (amount<=48 || [48,60,72,84].some(k=>Number.isInteger(Math.log2(amount/k))))) return;
      const step=Math.floor(amount/4);
      (curve.tails??=[]).push({amount,values:[step,2*step,amount].map(n=>delta*n)});
    };
    const limit=Math.min(horizon,4500-uses[id].crit_rate_up);
    for(let amount=Math.max(Math.min(limit,stack),4);amount<=Math.min(limit,stack>=48?stack+48:47);amount++)
      addTail(amount);
    const jump=criticalRefill(d.saved.flow,7,now);
    if (jump?.epoch===s.epoch && stack+jump.amount<=limit) addTail(stack+jump.amount);
    for(const i of [1,2,3,4]) d.record({...s,phase:'battle',battleLeft:10-2*i,rateWindow:{[id]:[i*(id==='a'?200:2),delta,curve]}});
    d.record({...s,rateCurves:{[id]:curve}},{event:'round',damage:1000,endTick:s.endTick});
    const hints=job && now-job.captured>=delay?[job]:[];
    d.speedProof=hints[0];
    if (hints.length) d.resumeSpeed(s,now,job);
    const previous=d.rounds,opening=pair?structuredClone(s):null;
    let e=await d.attempt(api,s,now,()=>false,hints);
    if(e?.event==='elixir-deferred' && e.item==='speed_up'){
      if (e.reason==='no current frame-confirmed speed nominee') stalls++;
      else declined.push({tick,reason:e.reason,amount:e.amount,gainPercent:e.gainPercent});
      e=await d.attempt(api,s,now+250,()=>false,hints);
    }
    if(e) assert.equal(e.verified,true,JSON.stringify(e));
    if(pair && e) {
      const extra=await d.pairPower(api,opening,e,previous,()=>false);
      if(extra) {
        assert.equal(extra.verified,true);
        assert.notEqual(extra.item,e.item);
        assert.equal(extra.endTick,e.endTick);
        assert.equal(d.saved.study.pair.item,extra.item);
      }
    }
    if(tick===ticks) atHour={...stock};
    if(process.env.TRACE_DOSES && e)
      console.log(tick,e.item,e.amount,kinds.map(k=>stock[k]),job?.amount,job && (now-job.captured)/1000);
  }
  const mean=Object.fromEntries(kinds.map(k=>[k,Math.round(exposure[k]/ticks)]));
  const growing=kinds.filter(k=>atHour[k]>256);
  const extra=interruptions?{bonus,peak,atHour,growing,mean,discarded,skipped,declined,critical}:undefined;
  console.log(JSON.stringify({rate,delay,income,spent,stock,largest,count,stalls,...extra}));
  for(const k of kinds){
    assert.equal(stock[k],256+income+bonus[k]-spent[k]);
    assert.ok(count[k]>0 && !d.saved.pending);
  }
  return {spent,income,stock,largest,...extra};
}
for(const rate of [4,8,24,48,'step']) test('one hour with all four kinds at '+rate+' per minute',async t=>{
  const r=await run(t,rate,140000);
  for(const k of kinds) assert.ok(r.spent[k]>r.income,k+' grew under load');
});

for (const delay of [200000,240000]) test('delayed frame evidence at 48 bottles per type per minute, '+delay+' ms',async t=>{
  const r=await run(t,48,delay);
  for(const k of kinds) assert.ok(r.spent[k]>=r.income,k+' grew under load');
  assert.ok(r.spent.speed_up>r.income);
});

for (const [rate,delay] of [[8,140000],['step',140000],[48,240000]])
  test('bursts and interrupted rotation at '+rate+' per minute with a ten minute drain',async t=>{
    const r=await run(t,rate,delay,true);
    assert.equal(r.skipped,19);
    assert.deepEqual(r.bonus,{attack_up:460,crit_rate_up:60,crit_mult_up:460,speed_up:416});
    assert.ok(r.discarded>0);
    // Compare exposure to the measured interrupted baseline. A four-minute
    // speed proof alone accumulates 192 arrivals at the highest rate.
    // Individual growing queues at minute 60 remain visible in the report.
    const baseline={attack_up:167,crit_mult_up:161,crit_rate_up:138,speed_up:425};
    assert.ok(r.peak.speed_up<=728,'startup speed stack left a second review in the queue');
    assert.ok(Object.values(r.atHour).reduce((a,b)=>a+b)<256*kinds.length);
    for(const k of kinds) {
      assert.ok(r.mean[k]<=baseline[k],k+' regressed against the interrupted baseline');
      assert.equal(r.stock[k],0,k+' still queued after ten minutes with no arrivals');
    }
  });

test('a two-bottle rejection is not a delayed nomination',async t=>{
  const r=await run(t,1,240000,true);
  assert.deepEqual(r.declined,[{tick:199,reason:'speed live gain below 1%',amount:2,gainPercent:.8}]);
  assert.equal(r.stock.speed_up,2);
});

for(const [rate,limit] of [[48,311],[68,418]]) test('one-minute reviews with '+rate+' drops per item per minute',async t=>{
  const r=await run(t,rate,60000,true);
  assert.ok(r.mean.speed_up<=limit);
  assert.deepEqual(r.declined,[]);
  for(const k of kinds) assert.equal(r.stock[k],0);
});

test('a capped leader cannot consume the other two units’ critical allowance',async t=>{
  const r=await run(t,8,60000,true,true);
  assert.equal(r.critical.a,12);
  assert.equal(r.critical.c,0);
  assert.equal(r.critical.b,784);
  assert.equal(r.stock.crit_rate_up,0);
  assert.ok(r.mean.crit_rate_up<=65);
  assert.equal(r.critical.a+r.critical.b,r.spent.crit_rate_up);
  assert.equal(r.stock.crit_rate_up+r.spent.crit_rate_up,796);
});

test('a fresh second recipient grows from three bottles to a measured batch after the carry caps',async t=>{
  const r=await run(t,8,60000,true,true,true);
  assert.deepEqual(r.critical,{a:12,b:784,c:0});
  assert.ok(r.atHour.crit_rate_up<=8);
  assert.ok(r.mean.crit_rate_up<=336);
  assert.equal(r.stock.crit_rate_up,0);
});

test('rounded late-game damage leaves the entire interrupted rotation unchanged',async t=>{
  const normal=await run(t,48,60000,true);
  const large=await run(t,48,60000,true,false,false,2**40);
  assert.deepEqual(large,normal);
});

test('stock above the critical cap can reach the next recipient during the busy hour',async t=>{
  const r=await run(t,96,60000,true);
  assert.deepEqual(r.critical,{a:4400,b:1676,c:0});
  assert.ok(r.atHour.crit_rate_up<=96);
  assert.ok(r.mean.crit_rate_up<=295);
  assert.ok(r.peak.crit_rate_up<=768);
  assert.equal(r.stock.crit_rate_up,0);
});

for(const [rate,seconds,end,average,speed,peak] of [
  [48,60,432,732,292,584],[48,140,624,766,317,584],[48,240,768,891,425,728],
  [68,60,612,993,392,784],[96,60,864,1363,532,1064],[96,140,1248,1452,588,1064]
]) test('measured review at '+rate+' drops per type per minute and '+seconds+' seconds',async t=>{
  const r=await run(t,rate,seconds*1000,true,false,false,1,true);
  const sum=values=>Object.values(values).reduce((a,b)=>a+b,0);
  assert.equal(r.skipped,19);
  assert.ok(sum(r.atHour)<=end);
  if (seconds===60) assert.ok(r.atHour.crit_rate_up<=rate);
  assert.ok(sum(r.mean)<=average);
  assert.ok(r.mean.speed_up<=speed);
  assert.ok(r.peak.speed_up<=peak);
  assert.equal(sum(r.stock),0);
  assert.deepEqual(r.declined,[]);
});

for(const [rate,seconds,end,average,peak] of [
  [48,60,240,506,440],[48,140,480,594,536],[48,240,576,724,728],
  [68,60,340,698,580],[96,60,576,981,776],[96,140,960,1144,968]
]) test('two independent prices in one settlement at '+rate+' with '+seconds+'s reviews',async t=>{
  const r=await run(t,rate,seconds*1000,true,false,false,1,true,true);
  const sum=values=>Object.values(values).reduce((a,b)=>a+b,0);
  assert.equal(r.skipped,19);
  assert.ok(sum(r.atHour)<=end);
  assert.ok(sum(r.mean)<=average);
  assert.ok(r.peak.speed_up<=peak);
  assert.equal(sum(r.stock),0);
  assert.deepEqual(r.declined,[]);
});
