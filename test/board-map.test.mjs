import test from 'node:test';
import assert from 'node:assert/strict';
import { layoutBoard } from '../board-layout.mjs';
import { auditOrders,boardMapWriter,inspectBoard,renderPlan } from '../board-map.mjs';

test('all feasible nonempty sticker and pin prefixes on a fresh board stay clear',()=>{
  const slots=layoutBoard([]);
  const before=structuredClone(slots);
  // Sum of binomial(p+s, p) over 0..15 pins and 0..6 stickers, minus the empty prefix.
  assert.deepEqual(auditOrders(slots,[]),{mixes:[{pin:15,sticker:6}],orders:245155,states:112});
  assert.deepEqual(slots,before);
});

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
  assert.match(text,/无重叠还能放 15 枚徽章和 6 张贴纸/);
  assert.match(text,/含局部重叠共可再放 30 枚徽章和 10 张贴纸/);
  assert.equal(text.match(/tabindex="0"/g).length,40);
  assert.doesNotMatch(text,/internal_details|<script|https?:\/\//);
});

test('publish a new local map only after placement changes, and retry a failed write',()=>{
  const slots=layoutBoard([]);
  const saved={layouts:{attack:slots}};
  const board={board:'attack',placed:[]};
  const c={boards:[board]};
  const events=[],pages=[];
  let locked=false;
  const write=boardMapWriter(event=>events.push(event),html=>{
    if (locked) throw new Error('unavailable');
    pages.push(html);
  });
  write(null,saved,0);
  write(c,saved,1);
  write({...structuredClone(c),free:[{count:2}],revision:5},saved,2);
  assert.equal(pages.length,1);
  board.placed.push({...slots[0],id:42,name:'<img src=x> & A'});
  write(c,saved,3);
  assert.match(pages[1],/01<\/b> 徽章 · &lt;img src=x&gt; &amp; A #42/);
  assert.doesNotMatch(pages[1],/<img/);
  locked=true;
  board.placed[0].x+=0.005;
  write(c,saved,4);
  locked=false;
  write(c,saved,60003);
  assert.equal(pages.length,2);
  assert.deepEqual(events,[{event:'board-map-error'}]);
  write(c,saved,60004);
  assert.match(pages[2],/位于规划格外/);
  assert.deepEqual(saved.layouts.attack,layoutBoard([]));
});
