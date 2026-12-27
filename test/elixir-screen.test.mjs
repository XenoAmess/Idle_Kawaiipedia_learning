import test from 'node:test';
import assert from 'node:assert/strict';
import {Dosing} from '../dosing.mjs';
import {compareElixirs} from '../elixirs.mjs';

const s={view:'home',mode:'normal',phase:'battle',battleLeft:9,invites:[],fever:{},epoch:2,
  endTick:100,levels:18,items:{attack_up:47},contributions:{a:99,b:1},formation:'f',progress:'p',equipped:'e',roster:5};
const units=['a','b','c','d','e'].map((id,i)=>({id,dps:i?5-i:990,uses:{attack_up:60},
  rawAttack:500,base:{critRate:20,critMult:2}}));
const result={...s,levels:19,phase:'result',resultLeft:9};
function fixture(){
  const d=new Dosing({last:0});
  for(let i=0;i<2;i++) d.record(s,{event:'round',damage:100});
  const calls=[];
  const api={canDose:true,state:s,read:async()=>api.state,
    simulate:async(_,n,p)=>{
      calls.push([n,p?.id,p?.amount]);
      const gain=p?.id==='a'?(api.state===s?200:100):p?.id==='e'?3:1;
      return {epoch:api.state.epoch,units,damage:30000+(p?.amount||0)*gain};
    },dose:async p=>({verified:true,before:{stock:p.stock},after:{stock:p.stock-p.amount}})};
  return {api,d,calls};
}

test('use only screened identities once, reprice the carry and its rivals after leveling',async()=>{
  const {api,d,calls}=fixture();
  assert.equal((await d.prepare(api,s,42000,()=>false)).ready,true);
  assert.equal(await d.prepare(api,s,43000,()=>false),undefined);
  assert.equal(calls.length,6);
  calls.length=0;
  api.state=result;
  d.record(result,{event:'round',damage:100});
  const e=await d.attempt(api,result,52000);
  assert.ok(e.verified);
  assert.equal(e.amount,47);
  assert.equal(e.after.stock,0);
  for (const n of [8,40]) assert.deepEqual(calls.filter(([m,id])=>m===n && id==='a').map(c=>c[2]),[3,11,22,47]);
  assert.equal(e.prescreen.saved,2);
  assert.equal(e.gain,4700);
  assert.equal(e.rivalGain,9);
  for(const n of [8,40])assert.deepEqual(calls.filter(([m,,a])=>m===n && a===3).map(([,id])=>id).sort(),['a','b','e']);
});

test('skip an unsafe preview and ignore stale shortlists without skipping a normal comparison',async()=>{
  const {api,d,calls}=fixture();
  for(const diff of [{phase:'result'},{fever:{ready:true}},{focused:true},{paused:true},
    {battleLeft:6},{waiting:[[5,10]]},{invites:[5]},{skillActive:true}])
    assert.equal(await d.prepare(api,{...s,...diff},42000,()=>false),undefined);
  assert.equal(await d.prepare(api,s,42000,()=>true),undefined);
  assert.equal(calls.length,0);
  await d.prepare(api,s,42000,()=>false);
  for (const diff of [{epoch:4},{progress:'p2'},{formation:'f2'},{equipped:'e2'},{endTick:200},{items:{attack_up:46}}]) {
    api.state={...result,...diff};
    calls.length=0;
    const c=await compareElixirs(api,'attack_up',3,d.rounds,false,[],false,0,d.prepared);
    assert.equal(c.prescreen,undefined);
    assert.equal(calls.filter(([n,,a])=>n===8 && a===3).length,5);
  }
});
