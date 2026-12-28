import test from 'node:test';
import assert from 'node:assert/strict';
import {scenario} from '../growth.mjs';

test('Zenith replaces base and ability values on a private copy, refunding excess rate',()=>{
  const s={world:{units:{a:{constellation:1,trait:{value:1},baseAttack:10,baseSpeed:100,
    baseCritRate:10,baseCritMult:2,permanentItemUses:{attack_up:1,speed_up:1,crit_rate_up:3500,crit_mult_up:100}}},
    stars:{byUnit:{a:{count:199}}}},stats:{a:{attack:110,speed:101,critRate:80,critMult:3}}};
  const old=structuredClone(s);
  const change={zenith:{attack:130,speed:120,critMult:3,critRate:70,ability:3},stars:5};
  const m=scenario(s,'a',change);
  assert.deepEqual(m.stats.a,{attack:230,speed:121,critRate:100,critMult:4});
  assert.equal(m.world.units.a.trait.value,3);
  assert.equal(m.world.units.a.permanentItemUses.crit_rate_up,1500);
  assert.equal(m.world.stars.byUnit.a.count,200);
  assert.deepEqual(s,old);
  s.stats.a.attack=150;
  assert.throws(()=>scenario(s,'a',change),/base stat/);
});
