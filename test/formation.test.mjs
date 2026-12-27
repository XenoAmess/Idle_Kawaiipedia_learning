import test from 'node:test';
import assert from 'node:assert/strict';
import { plans } from '../formation.mjs';
import { rowElement } from '../elements.mjs';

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

test('light complements exactly one other element, never an empty, incomplete or mixed row',()=>{
  const dark={element:'dark'},light={element:'light'},fire={element:'fire'};
  assert.equal(rowElement([dark,light,light,light,light]),'dark');
  for (const row of [[],[dark,light,light,light],Array(5).fill(light),[dark,fire,light,light,light]])
    assert.equal(rowElement(row),undefined);
  const units=[dark,light,light,light,light,fire,fire,light,fire,dark,light].map((u,pos)=>({
    ...u,pos,id:String(pos),target:'right',dps:100-pos
  }));
  assert.deepEqual(plans(units),[[['9','10']]]);
});
