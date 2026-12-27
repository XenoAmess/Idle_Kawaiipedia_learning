import test from 'node:test';
import assert from 'node:assert/strict';
import { observe } from '../renderer.mjs';

function setup(t) {
  const listeners = {};
  let count = 0;
  let focused = false;
  const elements = {};
  const window = { battleStageReady: true, addEventListener(k,fn) { listeners[k] = fn; },
    gameApi:{onWindowState(fn){fn({focused:false,mini:false});}} };
  Object.assign(globalThis, { window, document: {
    hasFocus: () => focused, querySelector: k => elements[k], querySelectorAll: () => []
  }, CSS:{escape: String} });
  t.after(() => { delete globalThis.window; delete globalThis.document; delete globalThis.CSS; });
  const state = { battleMode:'normal',starterSelectionDone:true,endingState:{} };
  const api = observe(state, () => [], null, () => false);
  const lock = window[Symbol.for('kawaiipedia.background.guard.v1')];
  lock.idleAt = 0;
  function button(key) {
    elements[key] = { checkVisibility:()=>true, closest:()=>null, click(){count++;} };
  }
  return { click:api.click, button, lock, state, listeners, count:()=>count, focus:()=>{focused=true;} };
}

test('reject the pending click if focus changes between decision and execution', t => {
  const f = setup(t);
  f.button('.fever-gauge.is-ready');
  const req = {view:'home',action:'fever',epoch:0};
  f.listeners.focus();
  f.listeners.blur();
  assert.equal(f.click(req),false);
  f.lock.idleAt = 0;
  assert.equal(f.click(req),false);
  f.focus();
  assert.equal(f.click({...req,epoch:f.lock.epoch}),false);
  assert.equal(f.count(),0);
});

test('both variants of offline results can be dismissed', t => {
  const f = setup(t);
  f.button('#offline-star-chart.is-open');
  const req = {view:'welcome',action:'collect',epoch:0};
  assert.equal(f.click(req),false);
  f.button('#offline-star-chart .osc-cta');
  assert.equal(f.click(req),true);
  f.button('#offline-star-chart .osc-continue');
  assert.equal(f.click(req),true);
  assert.equal(f.count(),2);
});
