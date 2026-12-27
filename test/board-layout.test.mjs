import test from 'node:test';
import assert from 'node:assert/strict';
import { layoutBoard, nextSlot, slotImpact } from '../board-layout.mjs';
import { PinController } from '../collection.mjs';

function fill(slots,anchors,stickerFirst) {
  const placed=structuredClone(anchors);
  const fixed=JSON.stringify(slots);
  for (const kind of stickerFirst?['sticker','pin']:['pin','sticker']) {
    let next;
    while ((next=nextSlot(slots,placed,kind))) {
      assert.ok(next.overlap<=0.36 && placed.length<40);
      assert.equal(slotImpact(next,placed),next.overlap);
      for (const old of placed) {
        const dx=Math.abs(old.x-next.x)*2.84,dy=Math.abs(old.y-next.y)*1.64;
        assert.ok(Math.max(dx,dy)>=0.04+(old.kind==='sticker'||kind==='sticker'?0.27:0.21));
      }
      placed.push(next);
    }
  }
  assert.equal(JSON.stringify(slots),fixed);
  assert.deepEqual(placed.slice(0,anchors.length),anchors);
  assert.equal(placed.filter(p=>p.kind==='sticker').length,10);
  assert.equal(placed.filter(p=>p.kind!=='sticker').length,30);
  return placed.slice(anchors.length).map(p=>p.slot).sort((a,b)=>a-b);
}

test('reserve a full board once and keep all positions when the drop order is reversed',()=>{
  const anchors=[0,1,2,3,4,5].map((i)=>({id:i+1,kind:i%2?'sticker':'pin',x:0.05+0.18*i,y:0.06}));
  for (const previous of [[],anchors]) {
    const slots=layoutBoard(previous);
    assert.equal(slots.length,40);
    assert.equal(new Set(slots.map(p=>p.slot)).size,40);
    assert.deepEqual(slots,layoutBoard([...previous].reverse()));
    for (const p of previous) {
      const stored=slots.find(s=>s.anchor===p.id);
      assert.equal(stored.x,p.x);
      assert.equal(stored.y,p.y);
    }
    assert.deepEqual(fill(slots,previous,true),fill(slots,previous,false));
  }
});

test('restore the plan after restart, preserve a manual move, and only plan newly acquired boards',()=>{
  const original={id:1,x:0.15,y:0.2,kind:'pin'};
  const boards=[{board:'attack',placed:[original]}];
  const c={mounted:{'pin/unit':1},free:[],boards};
  let disk;
  const controller=new PinController({mounted:c.mounted},saved=>disk=JSON.stringify(saved));
  controller.observe(c);
  const stored=JSON.parse(disk).layouts.attack;
  const next=nextSlot(stored,boards[0].placed,'pin');
  const moved={...original,x:next.x,y:next.y};
  const restored=new PinController(JSON.parse(disk),saved=>disk=JSON.stringify(saved));
  boards[0].placed=[moved];
  boards.push({board:'critRate',placed:[]});
  restored.observe(c);
  const now=JSON.parse(disk).layouts;
  assert.deepEqual(now.attack,stored);
  assert.equal(now.critRate.length,40);
  assert.equal(slotImpact(next,[moved]),null);
  assert.notEqual(nextSlot(now.attack,[moved],'pin').slot,next.slot);
  assert.deepEqual(boards[0].placed,[moved]);
});

test('reject invalid positions and protect the centre of an existing angled sticker',()=>{
  const p={slot:1,kind:'pin',x:0,y:0};
  for (const diff of [{slot:0},{slot:41},{x:NaN},{x:1.1},{y:-0.1},{y:Infinity}])
    assert.equal(slotImpact({...p,...diff},[]),null);
  assert.equal(slotImpact(p,[{x:0.12,y:0,kind:'sticker',r:30}]),null);
  assert.equal(nextSlot([p],[p],'pin'),undefined);
});
