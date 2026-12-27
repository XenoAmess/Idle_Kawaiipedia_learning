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
      endTick:50,levels:10,items:{[item]:100},contributions:{a:98,b:2}};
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
