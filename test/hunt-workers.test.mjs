import test from 'node:test';
import assert from 'node:assert/strict';
import {huntPartitions,priceRoster} from '../hunt-workers.mjs';

const listed=[43,49,61,74,48].flatMap((count,i)=>Array.from({length:count},(_,j)=>
  ({rare:i+1,id:i+'-'+j,tier:i===0?'c':null})));
const m={world:{units:Object.fromEntries(listed.map(u=>[u.id,{}]))}};
const p={listed:[...listed,{id:'absent',rare:6}]};

test('keep rarity shortlists intact and cap isolated hunt workers by available cores',()=>{
  assert.deepEqual(huntPartitions(listed,32),[[1],[4,5],[3,2]]);
  assert.equal(huntPartitions(listed,16).length,2);
  assert.equal(huntPartitions(listed,15),undefined);
  assert.equal(huntPartitions([...listed,listed[0]],32),undefined);
  assert.equal(huntPartitions([...listed,{id:'extra',rare:2,tier:'c',raised:true}],32),undefined);
  assert.equal(huntPartitions(listed.filter(x=>x.rare===1),32),undefined);
});

const tier={c:{id:'0-3',gain:.1}};
const quote=units=>({values:Object.fromEntries(units.map(u=>[u.id,{star:u.rare}])),
  tiers:units.some(u=>u.tier)?tier:{}});
const all=quote(listed);
const run=(_m,_p,parts)=>parts.map(part=>quote(listed.filter(u=>part.includes(u.rare))));

test('merge all owned units and per-tier rewards, including an unowned profile row only in the final odds',async()=>{
  assert.deepEqual(await priceRoster(null,m,p,32,run),{...all,workers:3});
  assert.deepEqual(await priceRoster(null,m,p,16,run),{...all,workers:2});
  assert.deepEqual(await priceRoster(null,m,p,8,run,()=>all),{...all,workers:1,fallback:false});
});

test('discard all results on worker failure, missing or misplaced values or a cross-partition tier',async()=>{
  for (const fault of [()=>{throw Error('gone')},r=>r.pop(),r=>delete r[0].values['0-0'],
    r=>[r[1],r[2]]=[r[2],r[1]],r=>r[1].tiers=tier]) {
    const broken=(...args)=>{const parts=run(...args);fault(parts);return parts;};
    assert.deepEqual(await priceRoster(null,m,p,32,broken,()=>all),{...all,workers:1,fallback:true});
    await assert.rejects(priceRoster(null,m,p,32,broken,()=>{throw Error('control')}),/control/);
  }
});
