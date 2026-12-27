import test from 'node:test';
import assert from 'node:assert/strict';
import { replay, sameForecast } from '../replay.mjs';

const unit={id:'a',position:0,favoriteSeconds:120};
const snapshot={world:{units:{a:unit},itemInventory:{speed_up:1}},rows:[[0,{}]],stats:{a:{speed:100}}};
test('replay uses an isolated speed preview, captured rows and the requested duration',async()=>{
  const before=structuredClone(snapshot);
  const estimator=async(world,seconds,{positions,samples},{getBaseStats,getRowBonuses})=>{
    assert.equal(seconds,10);
    assert.equal(positions.get('a'),0);
    assert.equal(samples,40);
    assert.ok(getRowBonuses().has(0));
    return new Map([['a',getBaseStats(world.units.a).speed]]);
  };
  assert.equal((await replay(estimator,snapshot,{seconds:10,speedId:'a'})).damage,1010);
  assert.equal((await replay(estimator,snapshot,{seconds:10})).damage,1000);
  assert.deepEqual(snapshot,before);
  await assert.rejects(replay(estimator,snapshot,{speedId:'unknown'}),/known character/);
});

test('reject stale captures without favorite time and detect individual errors even at equal totals',async()=>{
  const stale=structuredClone(snapshot);
  delete stale.world.units.a.favoriteSeconds;
  await assert.rejects(replay(null,stale),/favorite time/);
  const estimate={damage:1200,dps:{a:20,b:20}};
  assert.equal(sameForecast(estimate,{damage:1200,dps:{b:20,a:20,c:0}}),true);
  assert.equal(sameForecast(estimate,{damage:1200,dps:{b:21,a:19}}),false);
  assert.equal(sameForecast(estimate,{damage:1201,dps:estimate.dps}),false);
});

test('a virtual swap moves a complete row bonus, preserves the snapshot and refuses unknown bonuses',async()=>{
  const units=Object.fromEntries(['fire','light','fire','fire','fire','light','fire','fire','fire','dark']
    .map((element,position)=>[String(position),{element,position,id:String(position),favoriteSeconds:0}]));
  const bonus={multipliers:{attack:1.5}};
  const data={world:{units},rows:[[0,bonus]]};
  const before=structuredClone(data);
  const estimator=async(world,seconds,{positions},{getRowBonuses})=>{
    assert.equal(positions.get('9'),1);
    assert.deepEqual([...getRowBonuses()],[[1,bonus]]);
    return new Map([['9',100]]);
  };
  assert.equal((await replay(estimator,data,{swaps:[['1','9']]})).damage,3000);
  assert.deepEqual(data,before);
  await assert.rejects(replay(estimator,data,{swaps:[['1','unknown']]}),/Invalid replay swap/);
  await assert.rejects(replay(estimator,{...data,rows:[]},{swaps:[['1','9']]}),/Original row/);
  for (const i of [6,7,8]) units[i].element='light';
  units[5].element='fire';
  await assert.rejects(replay(estimator,data,{swaps:[['1','5']]}),/Missing native bonus/);
});
