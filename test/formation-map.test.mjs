import test from 'node:test';
import assert from 'node:assert/strict';
import {rowVariant} from '../row-audit.mjs';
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

test('price room-enhanced rows and add or remove the light-only damage factor after a color change',()=>{
  const data=fixture();
  const rule=multipliers=>({multipliers});
  const rules=data.rowRules={fire:rule({attack:1.5}),wind:rule({speed:2.0735999999999994}),
    dark:rule({critMult:2}),water:rule({critRate:2,critMult:1.2})};
  for (const [color,bonus] of Object.entries(rules))
    rules[color+'+']=rule({...bonus.multipliers,damage:1.1});
  data.rows=[[0,structuredClone(rules['water+'])]];
  data.world.units[1].elementOptions.push('water');
  const {effects}=formationData(data);
  assert.equal(effects.wind,'速度 ×2.0736');
  assert.equal(effects['water+'],'暴击率 ×2 · 暴击倍率 ×1.2 · 伤害 ×1.1');
  const plan=elements=>({positions:{},elements,rows:1});
  const pure=rowVariant(data,plan({1:'water'})).next;
  assert.deepEqual(pure.rows,[[0,rules.water]]);
  const mixed=rowVariant(pure,plan({1:'light'})).next;
  assert.deepEqual(mixed.rows,data.rows);
  const colors={};
  for (const u of data.world.units.slice(0,5)) {
    u.elementOptions.push('wind');
    colors[u.id]='wind';
  }
  assert.deepEqual(rowVariant(data,plan(colors)).next.rows,[[0,rules.wind]]);
  assert.equal(data.world.units[1].element,'light');
  for (const change of [m=>m.rows[0][1].multipliers.critMult=1,m=>m.rowRules.fire.multipliers.attack=0,
      m=>m.rowRules.wind.multipliers.speed=Infinity,m=>delete m.rowRules['dark+']]) {
    const m=structuredClone(data);
    change(m);
    assert.throws(()=>formationData(m),/row/);
  }
});

test('reject mismatched native multipliers, missing rows, duplicate positions and unselectable colors',()=>{
  for (const change of [s=>s.rows[0][1].multipliers.critRate=1,s=>s.rows=[],
    s=>s.world.units[2].position=1,s=>s.world.units[2].elementOptions=['wind']]) {
    const s=fixture();
    change(s);
    assert.throws(()=>formationData(s));
  }
});
