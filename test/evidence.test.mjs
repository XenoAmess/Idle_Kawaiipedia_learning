import test from 'node:test';
import assert from 'node:assert/strict';
import { Evidence } from '../evidence.mjs';
import { Policy } from '../policy.mjs';

test('do not credit a click with a gain before the game confirms it', () => {
  const e = new Evidence();
  const s = { roster:109, epoch: 1 };
  e.expect(s, {action:'recruit', value:'r'}, 0);
  assert.deepEqual(e.update(s, 3000), []);
  assert.equal(e.update({...s,roster:110}, 4500)[0].result,'observed');
  assert.deepEqual(e.update({...s,roster:110}, 7000), []);
  e.expect(s, {action:'recruit',value:'s'}, 8000);
  assert.equal(e.update({...s,roster:111,epoch:2}, 9000)[0].result,'interrupted');
});

test('challenge results match the attempted stage, even on loss', () => {
  const e = new Evidence();
  e.expect({}, {action:'start',value:7}, 1000, 700);
  assert.deepEqual(e.update({challengeResult:{stage:5}}, 34000), []);
  const result = e.update({challengeResult:{stage:7,damage:450,won:false}}, 35000)[0];
  assert.equal(result.forecast,700);
  assert.equal(result.won,false);
});

test('delayed confirmation times out with no credit', () => {
  const e = new Evidence();
  e.expect({equipped:'a'}, {action:'equip'}, 0);
  assert.equal(e.update({equipped:'a'}, 16000)[0].result,'unconfirmed');
});

test('challenge estimate falls back to observed median without simulation', () => {
  const p = new Policy();
  p.damage = [120,260,100,2000,150];
  assert.equal(p.estimate(),450);
  p.forecast = 300;
  assert.equal(p.estimate(),345);
});
