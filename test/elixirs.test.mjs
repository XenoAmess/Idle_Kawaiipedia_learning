import { test } from 'node:test';
import assert from 'node:assert/strict';
import { choices, priority, compareElixirs, measuredCritical } from '../elixirs.mjs';
import { selectRecipient } from '../dosing.mjs';

const unit = {id:'a',dps:200,uses:{attack_up:2},rawAttack:100,base:{critRate:20,critMult:3,speed:100}};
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
