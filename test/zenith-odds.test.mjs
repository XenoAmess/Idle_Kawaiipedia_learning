import test from 'node:test';
import assert from 'node:assert/strict';
import {zenithOdds,zenithRoll} from '../zenith-odds.mjs';
import {RoundTracker} from '../rounds.mjs';

const base={battleMode:'normal',battlePhase:'result',totalDamage:200,currentEnemy:{maxHp:100},
  lastBattleDamage:{total:200},lastBattleDrops:{totalDamage:200,defeated:true},battleZenithTier:'c',zenith:{units:{a:true}}};
const price={overkill:2,boost:25,acquisition:5,qualityBonus:3};
const native=Function('return ('+zenithRoll.toString()+')')();
const read=(patch={},rates=()=>price,chance=v=>v===price ? .002 : NaN,target=()=>10)=>
  native({...base,...patch},rates,chance,target);

test('observe only genuine post-first settlement prices, retaining the native multipliers',()=>{
  assert.deepEqual(read(),{tier:'c',chance:.002,targeted:true});
  assert.deepEqual(read({},undefined,undefined,()=>1),{tier:'c',chance:.002,targeted:false});
  for (const patch of [{battleZenithTier:null},{totalDamage:80,lastBattleDamage:{total:80},lastBattleDrops:{totalDamage:80,defeated:false}}])
    assert.deepEqual(read(patch),{tier:null,chance:0});
  for (const patch of [{battleMode:'challenge'},{battlePhase:'battle'},{skillRun:true},{battleZenithTier:'future'},
      {zenith:{units:{}}},{totalDamage:250},{currentEnemy:null},{lastBattleDrops:null},{battleZenithTier:undefined}])
    assert.equal(read(patch),undefined);
  for (const rates of [()=>({...price,overkill:1}),()=>{throw Error('missing')},null])
    assert.equal(read({},rates,()=>.001),undefined);
  for (const p of [-1,NaN,Infinity,1.01]) assert.equal(read({},undefined,()=>p),undefined);
});

test('one price per tracked result, independent of damage screening, never on takeover',()=>{
  const r=new RoundTracker();
  const s={mode:'normal',endTick:1,epoch:1,phase:'result',lastDamage:123,fever:{round:0},zenith:{roll:read()}};
  assert.equal(r.observe({...s,focused:true}),undefined);
  const first=r.observe(s);
  assert.equal(first.event,'excluded-round');
  assert.deepEqual(first.zenithRoll,s.zenith.roll);
  assert.equal(r.observe(s),undefined);
});

test('only count priced opportunities, with separate fever, directed and incidental rates',()=>{
  const sample=(patch={})=>({event:'round',zenithRoll:read(),...patch});
  const x=zenithOdds([sample(),sample({event:'excluded-round',feverRound:1}),
    sample({zenithRoll:read({},undefined,()=>.001,()=>1)}),
    sample({zenithRoll:read({battleZenithTier:null})}),sample({event:'other'}),
    sample({zenithRoll:undefined}),sample({zenithRoll:{tier:'c',chance:NaN}})]);
  assert.equal(x.observed,4);
  assert.equal(x.rolls,3);
  assert.equal(x.perThousand,1.25);
  assert.ok(Math.abs(x.zeroProbability-.998**2*.999)<1e-12);
  assert.deepEqual(x.groups.map(g=>g.mode),['targeted','fever','other']);
  assert.equal(zenithOdds([]).zeroProbability,null);
  assert.equal(zenithOdds([]).perThousand,null);
});
