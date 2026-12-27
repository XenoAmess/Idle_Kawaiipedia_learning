// Offline only. Use the real rotation, contributions, curves, studies,
// dose gates and receipt ledger. Native responses and frame wins are
// synthetic, so these numbers are scheduling capacity, never gameplay.
import test from 'node:test';
import assert from 'node:assert/strict';
import {kinds} from '../elixir-flow.mjs';
import {speedTarget,speedWindowPlan} from '../speed-review.mjs';
import {Dosing} from '../dosing.mjs';
import {confirmedPowerBatch} from '../power-batch.mjs';
import {confirmedRateBatch} from '../rate-batch.mjs';
import {speedBatchReady} from '../speed-batch.mjs';

const fill=n=>Object.fromEntries(kinds.map(k=>[k,n]));
const stats={samples:160,wins:120,gain:.06,standardError:.01,halves:[.05,.07]};
const ticks=180;
async function run(t,rate,delay) {
  let now=900000,stock=fill(256),used=fill(100),income=0,job,stalls=0;
  const spent=fill(0),largest=fill(0),count=fill(0);
  const d=new Dosing();
  t.mock.method(Date,'now',()=>now+5000);
  const s={view:'home',mode:'normal',phase:'result',resultLeft:9,epoch:3,items:stock,invites:[],fever:{},
    endTick:0,play:0,formation:'1:water',equipped:'e',positions:{a:1},worn:{a:{}},ranks:{a:5},
    progress:1,collection:{revision:2,starRevision:2},contributions:{a:990,b:10},critReturns:{a:.0002,b:.00001}};
  const price=p=>3000000+(p?.amount||0)*(p?.id==='a'?(p.item==='speed_up'?12000:600):10);
  const api={canDose:true,read:async()=>s,
    simulate:async(_,n,p)=>({epoch:3,damage:price(p),units:['a','b'].map((id,i)=>({
      id,pos:i+1,dps:i?1000:99000,uses:used,rawAttack:100,
      base:{critRate:10+used.crit_rate_up/50,critMult:5,speed:210+used.speed_up}
    }))}),
    elixirPanels:async p=>({epoch:3,screen:price(p),damage:price(p)}),
    dose:async p=>{
      const {item,amount}=p;
      assert.equal(stock[item],p.stock);
      assert.equal(used[item],p.used);
      assert.ok(stock[item]>=amount && amount>0);
      if(amount>6) assert.ok(confirmedPowerBatch(p) || confirmedRateBatch(p) || speedBatchReady(p));
      stock[item]-=amount;
      spent[item]+=amount;
      used[item]+=amount;
      count[item]++;
      largest[item]=Math.max(largest[item],amount);
      if(item==='speed_up') job=undefined;
      return {verified:true,before:{stock:p.stock},after:{stock:stock[item],used:used[item]},progress:++s.progress};
    }};
  d.track(s,7,now);
  for(let tick=1;tick<=ticks;tick++) {
    now+=20000;
    s.endTick+=100;
    s.play+=20;
    if(tick%3===0) {
      const n=rate==='step'?(tick<=90?4:48):rate;
      for(const k of kinds) stock[k]+=n;
      income+=n;
    }
    const rates=d.track(s,7,now);
    if(!job && stock.speed_up>=2 && !speedWindowPlan(s,d.saved,rates,now,delay).wait) {
      const amount=speedTarget(stock.speed_up,rates.items.speed_up.rate);
      job={id:'a',amount,used:used.speed_up,speed:210+used.speed_up,position:1,epoch:3,
        captured:now,boardRevision:2,starRevision:2,formation:s.formation,worn:{},
        native:{10:.06,30:.06,60:.06},blocks:[now,now+160].map(seedStart=>({seedStart,firstTen:stats,full:stats}))};
    }
    const curve=Array.from({length:11},(_,i)=>3*2**i).filter(n=>n<=stock.crit_rate_up).map(n=>.0002*n);
    for(const i of [1,2,3,4]) d.record({...s,phase:'battle',battleLeft:10-2*i,rateWindow:{a:[i*200,.0002,curve]}});
    d.record({...s,rateCurves:{a:curve}},{event:'round',damage:1000,endTick:s.endTick});
    const hints=job && now-job.captured>=delay?[job]:[];
    let e=await d.attempt(api,s,now,()=>false,hints);
    if(e?.event==='elixir-deferred' && e.item==='speed_up'){
      stalls++;
      e=await d.attempt(api,s,now+250,()=>false,hints);
    }
    if(e) assert.equal(e.verified,true,JSON.stringify(e));
  }
  console.log(JSON.stringify({rate,delay,income,spent,stock,largest,count,stalls}));
  for(const k of kinds){
    assert.equal(stock[k],256+income-spent[k]);
    assert.ok(count[k]>0 && !d.saved.pending);
  }
  return {spent,income,stock,largest};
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
