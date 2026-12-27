import test from 'node:test';
import assert from 'node:assert/strict';
import {formationData,formationMap} from '../formation-map.mjs';

function fixture() {
  const units=['water','light','water','water','water','fire'].map((element,i)=>({
    id:i,position:i,name:i===0?'</script>':String(i),element,
    elementOptions:i===2?['wind','water']:[element],trait:{target:'right',label:'A'}
  }));
  return {world:{units,equipment:{secret:'private-inventory'}},time:new Date(0).toISOString(),
    rows:[[0,{multipliers:{critRate:2}}]],reference:{dps:{0:80,2:20}}};
}

test('show the active native row, remaining member and all legal switches without including inventory',()=>{
  const data=fixture();
  const parsed=formationData(data);
  assert.equal(parsed.active,1);
  assert.equal(parsed.units.length,6);
  assert.deepEqual(parsed.units[2].options,['wind','water']);
  const html=formationMap(data);
  assert.equal(html.match(/<\/script>/g).length,1);
  assert.ok(!html.includes('private-inventory'));
  assert.doesNotThrow(()=>new Function(html.match(/<script>([\s\S]*?)<\/script>/)[1]));
});

test('reject mismatched native multipliers, missing rows, duplicate positions and unselectable colors',()=>{
  for (const change of [s=>s.rows[0][1].multipliers.critRate=1,s=>s.rows=[],
    s=>s.world.units[2].position=1,s=>s.world.units[2].elementOptions=['wind']]) {
    const s=fixture();
    change(s);
    assert.throws(()=>formationData(s));
  }
});
