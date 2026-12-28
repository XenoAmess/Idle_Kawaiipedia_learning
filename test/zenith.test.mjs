import test from 'node:test';
import assert from 'node:assert/strict';
import {Zenith,rankZenith} from '../zenith.mjs';
import {zenithAction} from '../renderer.mjs';

function fixture() {
  const u={id:'x',baseAttack:2,trait:{value:1}};
  const z={stock:{c:1},units:{},raised:0};
  const s={zenith:z,epoch:3,phase:'result',resultLeft:9,mode:'normal',view:'home',invites:[],fever:{},roster:1,levels:4,
    endTick:100,formation:'f',equipped:'e',progress:'p',positions:{x:0}};
  const state={units:{x:u},zenith:z};
  const effects=[];
  const write=x=>{x.trait={value:3}; x.baseAttack=6;return true;};
  const reach=()=>{effects.push('upgrade');z.stock.c--;z.units.x=123;write(u);return {tier:'c',unitId:'x'};};
  const renderer={snapshot:()=>s,simulation:async(...args)=>({epoch:3,damage:args.at(-1).baseAttack})};
  const action=Function('return ('+zenithAction.toString()+')')();
  const api={read:async()=>s,simulate:async()=>({damage:2,epoch:3}),zenith:q=>action.call(renderer,state,
    ()=>'c',()=>z.stock.c>0,write,reach,()=>0,()=>{},()=>{},()=>[u],()=>{},()=>{},()=>effects.push('save'),q)};
  const c=new Zenith(null,v=>effects.push(v.pending));
  c.ready={key:JSON.stringify([3,1,'f',s.positions,'e',0,z.stock]),id:'x',tier:'c',at:100};
  return {c,s,u,z,api,effects,run:()=>c.poll(api,s,200,()=>{},()=>false)};
}
test('only an unchanged verified native upgrade may debit one earned material',async()=>{
  const f=fixture();
  await f.run();
  assert.deepEqual(f.effects,[true,'upgrade','save',false]);
  assert.equal(f.c.ledger.receipt.verified,true);
  assert.equal(f.z.stock.c,0);
  assert.equal(f.u.trait.value,3);
});
test('interruptions, manual changes and missing receipts never cause a retry',async()=>{
  for (const mutate of [s=>s.focused=true,s=>s.epoch++,s=>s.zenith.stock.c++,s=>s.progress='x']) {
    const f=fixture(),before=f.api.zenith;
    f.api.zenith=async q=>{const reply=await before(q);mutate(f.s);return reply;};
    await f.run();
    assert.deepEqual(f.effects,[]);
    assert.equal(f.u.baseAttack,2);
  }
  const f=fixture(),before=f.api.zenith;
  f.api.zenith=q=>{if(q.action==='apply') throw Error('lost reply');return before(q);};
  await assert.rejects(f.run(),/lost reply/);
  assert.equal(f.c.ledger.pending,true);
  assert.deepEqual(f.effects,[true]);
});
test('rank the repeatable gain over a lucky short run',async()=>{
  const snapshot={world:{units:{x:{},y:{}}}};
  const best=await rankZenith(snapshot,[{id:'x'},{id:'y'}],{x:{},y:{}},null,
    async(_,m,n)=>({damage:m==='x'?(n===8?9:1):m==='y'?4:2}),(_,id)=>id);
  assert.equal(best.id,'y');
});
