import assert from 'node:assert/strict';
import test from 'node:test';
import {criticalRefill,doseTarget,observeSupply,supplyRates,recordSpend,kinds} from '../elixir-flow.mjs';
import {Dosing} from '../dosing.mjs';

const m=60000;
const state=(attack_up=0)=>({epoch:2,items:{crit_rate_up:0,attack_up,crit_mult_up:0,speed_up:0}});
const receipt=(stock,n)=>({verified:true,before:{stock},after:{stock:stock-n}});

test('measure confirmed consumption separately and reset across discontinuities',()=>{
  let f=observeSupply(null,state(10),7,0);
  f=observeSupply(f,state(20),7,m);
  const r=receipt(20,12);
  assert.equal(recordSpend(f,'attack_up',{...r,verified:false},2*m),undefined);
  assert.equal(recordSpend(f,'attack_up',receipt(18,12),2*m),undefined);
  f=recordSpend(f,'attack_up',r,2*m);
  assert.deepEqual(supplyRates(f,10*m).items.attack_up,{incoming:10,spent:12,net:-2,rate:1});
  f=observeSupply(f,state(38),7,11*m);
  assert.deepEqual(supplyRates(f,12*m).items.attack_up,{incoming:40,spent:12,net:28,rate:6});
  assert.deepEqual(supplyRates(f,17*m).items.attack_up,{incoming:30,spent:0,net:30,rate:2});
  for (const [s,pid,time] of [[state(38),8,12],[state(34),7,12],[state(50),7,28],
    [{...state(42),epoch:3},7,12],[state(40),7,10]])
    assert.deepEqual(observeSupply(f,s,pid,time*m).changes,[]);
  for(const s of [state(-1),state(1.2),{...state(),focused:true}]) assert.equal(observeSupply(f,s,7,12*m),undefined);
});

test('only carry a current large critical arrival to the same game and control window',()=>{
  const bump=n=>({...state(),items:{...state().items,crit_rate_up:n}});
  let f=observeSupply(null,bump(0),7,0);
  f=observeSupply(f,bump(48),7,m);
  assert.equal(criticalRefill(f,7,m),undefined);
  f=observeSupply(f,bump(144),7,2*m);
  f=observeSupply(f,bump(148),7,3*m);
  assert.deepEqual(criticalRefill(f,7,6*m),{amount:96,epoch:2});
  assert.equal(criticalRefill(f,7,7*m),undefined);
  assert.equal(criticalRefill(f,8,4*m),undefined);
  assert.equal(criticalRefill(f,7,m),undefined);
  f=observeSupply(f,bump(198),7,4*m);
  assert.deepEqual(criticalRefill(f,7,4*m),{amount:50,epoch:2});
  const fresh=observeSupply(f,{...bump(198),epoch:3},7,4*m);
  assert.equal(criticalRefill(fresh,7,4*m),undefined);
});

test('rising supply can accelerate a low stock rotation after restart',()=>{
  const d=new Dosing({last:0});
  d.track(state(3),7,0);
  d.track(state(9),7,m);
  const current=new Dosing(structuredClone(d.saved));
  const s={...state(9),phase:'result',view:'home',mode:'normal',invites:[],fever:{}};
  assert.equal(current.due(s,m),'attack_up');
  current.track({...s,focused:true},7,m);
  assert.equal(current.due(s,m),undefined);
  assert.equal(doseTarget('attack_up',240,0),120);
  assert.equal(doseTarget('attack_up',240,20),240);
  assert.equal(doseTarget('crit_rate_up',256,0),192);
  assert.equal(doseTarget('crit_rate_up',256,20,120),96);
  assert.equal(doseTarget('crit_rate_up',256,20,40),24);
  assert.equal(doseTarget('crit_rate_up',256,20,23),12);
  assert.equal(doseTarget('crit_rate_up',23,0),12);
  assert.equal(doseTarget('crit_rate_up',12,0),12);
  assert.equal(doseTarget('crit_rate_up',24,0),24);
  assert.equal(doseTarget('crit_rate_up',23,2,11),0);
  assert.equal(doseTarget('crit_mult_up',17,0),17);
  assert.equal(doseTarget('attack_up',11,0),11);
  assert.equal(doseTarget('attack_up',3,2),0);
  assert.equal(doseTarget('attack_up',117,22.6),117);
  assert.equal(doseTarget('crit_mult_up',113,22.6),113);
  assert.equal(doseTarget('attack_up',80,4,40),36);
  assert.equal(doseTarget('attack_up',125,125/15),125);
  assert.equal(doseTarget('attack_up',125,125/15,124),120);
  for(const item of ['attack_up','crit_mult_up']) {
    assert.equal(doseTarget(item,59,0),59);
    assert.equal(doseTarget(item,60,0),48);
    assert.equal(doseTarget(item,59,0,58),48);
  }
  assert.equal(doseTarget('speed_up',400,30),0);
});

// Planning pressure only. One opportunity per item per five minutes.
// Assume all large comparisons pass and no small fallback is spent.
test('size proposals under doubled, sustained and rising supply for an hour',()=>{
  for (const item of kinds.slice(0,3)) for (const rate of [4,8,24,48,'step']) {
    const s=state();
    let stock=256,spent=0,incoming=0,peak=0;
    s.items[item]=stock;
    let f=observeSupply(null,s,7,0);
    for(let t=1;t<=60;t++) {
      const n=rate==='step'?(t<=30?4:48):rate;
      incoming+=n;
      stock+=n;
      s.items[item]=stock;
      f=observeSupply(f,s,7,t*m);
      if (t%5) continue;
      const amount=doseTarget(item,stock,supplyRates(f,t*m).items[item].rate);
      assert.ok(amount<=stock);
      if (!amount) continue;
      f=recordSpend(f,item,receipt(stock,amount),t*m);
      stock-=amount;
      spent+=amount;
      peak=Math.max(peak,amount);
    }
    assert.equal(stock,256+incoming-spent);
    assert.ok(spent>incoming && stock<256);
    if(process.env.PRESSURE) console.log({item,rate,incoming,spent,stock,peak});
  }
});

test('scattered partial inventories still sustain the accelerated cadence',()=>{
  const d=new Dosing({last:0,usedAt:{attack_up:500,crit_mult_up:200,crit_rate_up:100,speed_up:600}});
  const s={...state(20),phase:'result',view:'home',mode:'normal',invites:[],fever:{}};
  s.items.crit_mult_up=9;
  s.items.crit_rate_up=19;
  assert.equal(d.due(s,m),'crit_rate_up');
  s.items.crit_rate_up--;
  assert.equal(d.due(s,m),undefined);
});
