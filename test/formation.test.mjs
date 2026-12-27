import test from 'node:test';
import assert from 'node:assert/strict';
import { plans } from '../formation.mjs';

test('only borrow from incomplete rows, avoid duplicate donors and keep the main damage dealer', () => {
  const units = Array.from('AAABBAAAAACAA', (element,pos) => ({
    element,pos,id:String(pos),target:'left',dps:pos === 2 ? 1000 : 20
  }));
  const choices = plans(units);
  assert.equal(choices.length,2);
  for (const plan of choices) {
    assert.deepEqual(plan.map(x=>x[0]),['3','4']);
    assert.deepEqual(plan.map(x=>x[1]).sort(),['11','12']);
  }
  assert.equal(plans(units.slice(0,11)).length,0);
});
