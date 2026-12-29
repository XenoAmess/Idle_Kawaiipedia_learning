import test from 'node:test';
import assert from 'node:assert/strict';
import {confirmedPowerBatch} from '../power-batch.mjs';
import {Dosing,selectRecipient} from '../dosing.mjs';

const stable={item:'attack_up',amount:12,used:496,stock:98,observedShare:0.97,share:0.99,
  screen:157107584748,gain:170765336952,smallGain:42263603576,secondGain:43958179829,rivalGain:1900000000,
  curve:{screen:[39276896187,78553792374,157107584748],gain:[42263603576,86221783405,170765336952]}};

test('a dozen needs independently proportional gains, strong dominance and ample stock',()=>{
  assert.equal(confirmedPowerBatch(stable),true);
  for(const diff of [{stock:47},{used:47},{amount:6},{item:'crit_rate_up'},{item:'speed_up'},
    {share:0.79},{share:1.01},{observedShare:0.79},{gain:1},{screen:1},{rivalGain:0},
    {rivalGain:13000000000},{rivalGain:NaN},{curve:{...stable.curve,screen:[3,6,12]}},
    {curve:{...stable.curve,gain:[5,10]}},{curve:{...stable.curve,screen:[1,2,stable.screen]}}])
    assert.equal(confirmedPowerBatch({...stable,...diff}),false);
});

test('fall back to six if the last half, alternative or observed share no longer supports twelve',()=>{
  const a={id:'a',item:'crit_mult_up',amount:3,gain:100,screen:90,share:0.9,used:65,
    expansion:{amount:6,gain:203,screen:180},dozen:{amount:12,stock:127,screen:360,gain:404}};
  const b={id:'b',item:'crit_mult_up',amount:3,gain:20,screen:12,share:0.1};
  const pick=(entry=a,rival=b,own=900)=>selectRecipient([entry,rival],Array(3).fill({damage:1000,byUnit:{a:own,b:100}}));
  assert.equal(pick().amount,12);
  for(const diff of [{stock:38},{screen:300},{gain:370},{gain:450}])
    assert.equal(pick({...a,dozen:{...a.dozen,...diff}}).amount,6);
  assert.equal(pick(a,{...b,gain:28}).amount,6);
  assert.equal(pick(a,b,700).amount,6);
});

test('compare and persist real high-stock plans only on the regular rotation',async()=>{
  for(const item of ['attack_up','crit_mult_up']){
    const s={mode:'normal',view:'home',phase:'result',resultLeft:9,invites:[],fever:{},epoch:0,
      endTick:50,levels:10,items:{[item]:100},contributions:{a:85,b:15}};
    const d=new Dosing();
    for(let i=0;i<3;i++)d.record(s,{event:'round',damage:100});
    const calls=[];
    const api={canDose:true,read:async()=>s,simulate:async(_,n,p)=>{
      calls.push([p?.amount,n]);
      const unit={rawAttack:100,uses:{[item]:50},base:{critRate:40,critMult:4}};
      return {epoch:0,damage:30000+(p?.amount||0)*(p?.id==='a'?100:2),
        units:[{...unit,id:'a',dps:980},{...unit,id:'b',dps:20}]};
    },dose:async p=>{
      assert.equal(confirmedPowerBatch(p),true);
      assert.equal(d.saved.pending.amount,12);
      return {verified:true};
    }};
    assert.equal((await d.attempt(api,s,Date.now())).amount,12);
    assert.equal(d.saved.pending,undefined);
    assert.deepEqual(calls.filter(([n])=>n===12),[[12,8],[12,40]]);
  }
});

test('size the first comparison to real stock and check all three power increments before spending',async()=>{
  for (const [item,stock,amount] of [['attack_up',59,59],['crit_mult_up',51,51],['attack_up',43,43],['crit_mult_up',93,48],['attack_up',240,120],['crit_mult_up',12,12],['attack_up',20,20],['crit_mult_up',5,5],['attack_up',9,9],['crit_mult_up',6,6],['attack_up',4,4]]) {
    const state={mode:'normal',view:'home',phase:'result',resultLeft:9,invites:[],fever:{},epoch:0,
      endTick:100,levels:10,items:{[item]:stock,crit_rate_up:200},contributions:{a:98,b:2},
      combatCounts:stock===43?{a:{attacks:7}}:undefined};
    const d=new Dosing({usedAt:{crit_rate_up:1000}});
    for(let i=0;i<3;i++)d.record(state,{event:'round',damage:100});
    const sizes=[];
    const api={canDose:true,read:async()=>state,simulate:async(_,n,p)=>{
      if (p?.id==='a' && n===40) sizes.push(p.amount);
      const unit={rawAttack:100,uses:{[item]:88},base:{critRate:40,critMult:4}};
      return {epoch:0,damage:30000+(p?.amount||0)*(p?.id==='a'?100:2),
        units:[{...unit,id:'a',dps:980},{...unit,id:'b',dps:20}]};
    },dose:async p=>{
      assert.equal(confirmedPowerBatch(p),true);
      assert.equal(d.saved.pending.amount,amount);
      for(const diff of [{stock:amount-1},{observedShare:.89},{gain:p.gain+1},
        {curve:{...p.curve,step:p.curve.step+1}},{rivalGain:1000},{amount:60}])
        assert.equal(confirmedPowerBatch({...p,...diff}),false);
      return {verified:true};
    }};
    assert.equal(d.allowDuringCollection(state,200000,{missing:2}),true);
    assert.equal(d.allowDuringCollection(state,200000,{missing:0}),false);
    assert.equal(d.allowDuringCollection({...state,focused:true},200000,{missing:2}),false);
    assert.equal((await d.attempt(api,state,200000)).amount,amount);
    const step=Math.floor(amount/4);
    assert.deepEqual(sizes,[...new Set([3,step,step*2,amount])]);
  }
});

test('a failed final power step can use six measured bottles only on the same control',()=>{
  const rounds=Array(3).fill({damage:100,byUnit:{a:99}});
  const p={item:'attack_up',id:'a',used:75,amount:3,screen:100,gain:100,damage:10100,share:.99};
  const price={amount:12,stock:12,curve:{step:3,screen:[100,200,235],gain:[100,202,240]},
    screen:235,gain:240,damage:10240,smallGain:100,secondGain:102,rivalGain:4};
  const pick=extra=>selectRecipient([{...p,largePower:{...price,...extra}},{id:'b',gain:4}],rounds);
  assert.equal(pick().amount,6);
  assert.equal(pick().gain,202);
  assert.equal(pick({damage:10239}).amount,3);
  assert.equal(pick({curve:{...price.curve,screen:[100,160,235]}}).amount,3);
  for (const scale of [2**40,2**50]) {
    const curve={step:3,screen:price.curve.screen.map(v=>v*scale),gain:price.curve.gain.map(v=>v*scale)};
    const largePower={...price,curve,screen:235*scale,gain:240*scale,damage:10240*scale,
      smallGain:100*scale,secondGain:102*scale,rivalGain:4*scale};
    const quote=extra=>selectRecipient([{...p,damage:p.damage*scale,gain:100*scale,screen:100*scale,
      largePower:{...largePower,...extra}},{id:'b',gain:4*scale}],rounds);
    assert.equal(quote().amount,6);
    assert.equal(quote().gain,202*scale);
    assert.equal(quote({damage:10239*scale}).amount,3);
    assert.equal(quote({stock:2**54}).amount,3);
    assert.equal(quote({curve:{...curve,gain:[100*scale,202*scale+scale/2**40,240*scale]}}).amount,3);
  }
});

test('shorten a dominant full batch only with three real segments and matching panels',()=>{
  const guard=Function('return ('+confirmedPowerBatch.toString()+')')();
  for (const amount of [24,49,50,51,96,97,150,154,192,193]) {
    const middle=Math.floor(amount/2),gain=[300,middle*100,amount*100];
    const curve={gain,screen:gain.map(v=>v*1.06),step:3,middle};
    const plan={item:'attack_up',amount,stock:amount,used:amount>96?50*amount:200,share:.999,observedShare:.999,
      smallGain:gain[0],secondGain:gain[1]-gain[0],gain:gain[2],screen:curve.screen[2],rivalGain:2,curve};
    if (amount===193) {assert.equal(guard(plan),false); continue;}
    assert.ok(guard(plan));
    if (amount>96) assert.equal(guard({...plan,used:amount*50-1}),false);
    for (const diff of [{amount:23,stock:23},{amount:97,stock:97,used:200},{stock:amount+1},{share:.98},
      {observedShare:.98},{rivalGain:76},{smallGain:301},{secondGain:1},{used:47},{item:'crit_rate_up'},
      {curve:{...curve,middle:middle+1}},{curve:{...curve,middle:undefined}},{curve:{...curve,step:4}},
      {curve:{...curve,screen:[300,...curve.screen.slice(1)]}},
      {curve:{...curve,screen:gain.map(v=>v*1.2)},screen:gain[2]*1.2},
      {curve:{...curve,gain:[310,...gain.slice(1)]},smallGain:310,secondGain:gain[1]-310}])
      assert.equal(guard({...plan,...diff}),false);
  }
});
