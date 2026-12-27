import { test } from 'node:test';
import assert from 'node:assert/strict';
import { choices, priority, compareElixirs } from '../elixirs.mjs';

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
