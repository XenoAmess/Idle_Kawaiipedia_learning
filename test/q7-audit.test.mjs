import test from 'node:test';
import assert from 'node:assert/strict';
import {challengeCost,previewUpgrade,compareUpgrades} from '../q7-audit.mjs';

const q7={cost:100,chance:.08,sure:20,openStage:40};
function fixture() {
  const world={equipment:{byUnit:{u:{equipped:{weapon:'a'},items:[
    {slot:'weapon',instanceId:'a',quality:6},{slot:'jewel',instanceId:'b',quality:6}
  ]}},reforgeCrystals:2},units:{u:{name:'M',id:'u',favoriteSeconds:1}}};
  const m={world,reference:{damage:300,dps:{u:10}},rows:[]};
  const equipment={
    q7Status:(w,u,key)=>{
      assert.equal(w.challengeProgress.stages[40].cleared,true);
      assert.equal(w.equipment.reforgeCrystals,100);
      assert.equal(key,'a');
      assert.equal(w.units.u,u);
      return {left:2};
    },
    challengeQ7(w,u,id,{random}) {
      assert.equal(random(),0);
      w.equipment.reforgeCrystals-=100;
      w.equipment.byUnit.u.items[0].q7=true;
      return {ok:true,success:true,equipped:true};
    }
  };
  const estimate=async w=>new Map([['u',w.equipment.byUnit.u.items[0].q7?30:10]]);
  return {engine:{q7,equipment,estimate},m};
}

test('guarantee is per item and includes the final paid attempt',()=>{
  assert.deepEqual(challengeCost(q7,1),{nextChance:1,limit:100,meanCrystals:100});
  assert.deepEqual(challengeCost(q7,2),{nextChance:.08,limit:200,meanCrystals:192});
  assert.ok(Math.abs(challengeCost(q7,20).meanCrystals-1250*(1-.92**20))<1e-8);
  for (const n of [0,21,1.5,NaN]) assert.throws(()=>challengeCost(q7,n));
});

test('price only worn Q6 using isolated native success scenarios',async()=>{
  const {engine,m}=fixture(),before=structuredClone(m);
  const result=await compareUpgrades(engine,m,['M','M'],160);
  assert.deepEqual(result.results,[{name:'M',slot:'weapon',...challengeCost(q7,2),successGain:2}]);
  assert.deepEqual(m,before);
  for (const change of [{q7:true},{legacy:true},{quality:5}]) {
    const copy=structuredClone(m);
    Object.assign(copy.world.equipment.byUnit.u.items[0],change);
    assert.equal(previewUpgrade(engine,copy,'u','weapon'),undefined);
  }
});

test('refuse stale controls and changed upgrade behavior',async()=>{
  const {engine,m}=fixture();
  m.reference.dps.u=9;
  await assert.rejects(compareUpgrades(engine,m,['M']),/mismatch/);
  engine.equipment.challengeQ7=()=>({ok:true,success:true,equipped:true});
  assert.throws(()=>previewUpgrade(engine,m,'u','weapon'),/Unexpected/);
});
