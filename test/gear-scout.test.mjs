import test from 'node:test';
import assert from 'node:assert/strict';
import { compareGear,gearOptions } from '../gear-scout.mjs';

function data() {
  const item={ownerUnitId:'a',slot:'jewel',quality:5,instanceId:'old'};
  const owner={equipped:{jewel:'old'},items:[item]};
  const world={units:{a:{id:'a',name:'Test',constellation:1}},equipment:{byUnit:{a:owner}}};
  const pool={a:[{...item,instanceId:'new'}]};
  return {world,pool,reference:{damage:1000,dps:{a:50}}};
}

test('only same-owner and same-slot ordinary gear, excluding locked and legacy equipment',()=>{
  const s=data();
  assert.equal(gearOptions(s).length,1);
  assert.throws(()=>gearOptions({...s,pool:null}),/--gear/);
  for (const invalid of [{quality:6},{quality:4},{ownerUnitId:'b'},{locked:true},
    {legacy:true},{slot:'weapon'},{instanceId:'old'}]) {
    const c=structuredClone(s);
    Object.assign(c.pool.a[0],invalid);
    assert.deepEqual(gearOptions(c),[]);
  }
  s.world.equipment.byUnit.a.items[0].locked=true;
  assert.deepEqual(gearOptions(s),[]);
});

test('independent later seeds and short/long runs can veto a strong team mean',async()=>{
  const s=data(),before=structuredClone(s);
  await assert.rejects(compareGear(s,async()=>({damage:1000,dps:{a:51}})),/mismatch/);
  for (const weak of ['short','long','late','none']) {
    const r=await compareGear(s,async(snapshot,h,n)=>{
      if (snapshot===s) return s.reference;
      const owner=snapshot.world.equipment.byUnit.a;
      assert.equal(owner.equipped.jewel,'new');
      assert.equal(owner.items[0].instanceId,'new');
      if (weak==='short' && h===10 && n===80) return {damage:1049};
      if (weak==='long' && h===60) return {damage:995};
      if (weak==='late' && h===30 && n===80) return {damage:1140};
      return {damage:1070};
    });
    assert.equal(r.results[0].qualifies,weak==='none');
    assert.deepEqual(s,before);
  }
});

test('a strong short candidate survives a low rank in the first 30s screen',async()=>{
  const s=data();
  for (let i=0;i<24;i++) s.pool.a.push({...s.pool.a[0],instanceId:'other'+i});
  const report=await compareGear(s,async(snapshot,h,n)=>{
    if (snapshot===s) return s.reference;
    const candidate=snapshot.world.equipment.byUnit.a.equipped.jewel==='new';
    return {damage:candidate ? (n===8 && h===30 ? 999 : 1100) : 1001};
  });
  assert.equal(report.screened,25);
  assert.equal(report.results[0].change.to,'new');
  assert.ok(report.results[0].qualifies);
});
