import test from 'node:test';
import assert from 'node:assert/strict';
import {huntPartitions,priceRoster,pricePartitions} from '../hunt-workers.mjs';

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

test('long star reviews share one control across rarities and stay with their owners',async()=>{
  const calls=[];
  const run=async task=>{
    calls.push(task);
    if (Array.isArray(task)) {
      const [id]=task;
      return {values:{[id]:{}},tiers:{},reviews:[{id,chosen:true,value:-.005,global:.00066}]};
    }
    return task.id===null?1000:task.id==='a'?1001:999;
  };
  const result=await pricePartitions([['a'],['b']],run);
  assert.equal(result[0].values.a.star,.00066);
  assert.equal(result[1].values.b.star,Math.log(.999));
  assert.deepEqual(calls,[['a'],['b'],{id:null},{id:'a'},{id:'b'}]);
  for (const id of [null,'a','b'])
    await assert.rejects(pricePartitions([['a'],['b']],t=>t.id===id?NaN:run(t)),/Invalid star replay/);
  await assert.rejects(pricePartitions([['a']],async()=>({values:{a:{}},tiers:{},reviews:[]})),/Missing star review/);
});

test('no long control for ordinary star quotes',async()=>{
  const expected={values:{x:{star:.0001}},tiers:{}};
  assert.deepEqual(await pricePartitions([[1]],async task=>{
    assert.deepEqual(task,[1]);
    return {...expected,reviews:[]};
  }),[expected]);
});

test('serial hunt pricing yields between slices and still rejects an unmatched native control',async()=>{
  const samples=[];
  const engine={estimate:async (_w,seconds,opts,_helpers,budget)=>{
    assert.equal(seconds,30);
    assert.equal(budget.sliceMs,25);
    assert.equal(typeof budget.yieldControl,'function');
    await budget.yieldControl();
    samples.push(opts.samples);
    return new Map([['a',10]]);
  }};
  const original=engine.estimate;
  const world={units:{a:{id:'a',position:0,favoriteSeconds:0}}};
  const snapshot={rows:[],world,reference:{damage:300,dps:{a:10}}};
  const result=await priceRoster(engine,snapshot,{listed:[]},8);
  assert.deepEqual(result,{workers:1,fallback:false,values:{},tiers:{}});
  assert.equal(engine.estimate,original);
  assert.deepEqual(samples,[2,8,40]);
  snapshot.reference.damage++;
  await assert.rejects(priceRoster(engine,snapshot,{listed:[]},8),/Hunt replay mismatch/);
});
