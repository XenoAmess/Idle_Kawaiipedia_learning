import test from 'node:test';
import assert from 'node:assert/strict';
import { layoutBoard } from '../board-layout.mjs';
import { inspectBoard,renderPlan } from '../board-map.mjs';

test('report real occupancy, free capacity and user moves without touching the plan',()=>{
  const slots=layoutBoard([]);
  const state={board:'attack',placed:[{...slots[0],id:1},{...slots[31],id:2}]};
  const before=JSON.stringify({slots,state});
  const report=inspectBoard(state,slots);
  assert.equal(report.used,2);
  assert.equal(report.missing,0);
  assert.deepEqual(report.room,{pin:29,sticker:9});
  assert.deepEqual(report.other,[]);
  assert.equal(JSON.stringify({slots,state}),before);
  state.placed[1].x+=0.005;
  assert.equal(inspectBoard(state,slots).other.length,1);
  assert.throws(()=>inspectBoard(state,slots.slice(1)),/invalid/);
});

test('the static report is local and contains only display fields',()=>{
  const status={time:'2026-12-27T10:00:00Z',collection:{boards:[{board:'attack',placed:[]}]}};
  const text=renderPlan({...status,secret:'internal_details'},{layouts:{attack:layoutBoard([])}});
  assert.ok(text.includes('已挂 0 件'));
  assert.equal(text.match(/tabindex="0"/g).length,40);
  assert.doesNotMatch(text,/internal_details|<script|https?:\/\//);
});
