import {test} from 'node:test';
import assert from 'node:assert/strict';
import {collectionImpact,collectionVariants} from '../collection-impact.mjs';

function fixture(){
  const old={time:'2026-12-26T09:00:00Z',world:{units:{a:{name:'A',position:0}},
    stars:{selectedUnitId:'a',revision:5,byUnit:{a:{count:5}}},
    pinboard:{revision:1,placed:[{id:1,x:.5,y:.5,board:'attack'}]}}};
  const s=structuredClone(old);
  s.time='2026-12-26T10:00:00Z';
  s.reference={damage:160};
  s.world.units.b={name:'B',position:1};
  s.world.stars.byUnit.a.count++;
  s.world.stars.revision++;
  s.world.pinboard.placed.push({id:2,x:.25,y:.25,board:'critMult'});
  s.world.pinboard.revision++;
  return [old,s];
}

test('compare every star and board combination on the latest roster without adding percentages',async()=>{
  const [old,s]=fixture();
  const before=structuredClone([old,s]);
  const report=await collectionImpact(old,s,async v=>{
    assert.deepEqual(v.world.units,s.world.units);
    const more=v.world.stars.byUnit.a.count===6,newBoard=v.world.pinboard.placed.length===2;
    if (!more) assert.equal(v.world.stars.revision,7);
    if (!newBoard) assert.equal(v.world.pinboard.revision,3);
    if (!(more&&newBoard)) assert.equal(v.reference,undefined);
    return Array(4).fill(more?(newBoard?160:110):(newBoard?140:100));
  });
  assert.equal(report.added,1);
  assert.equal(report.gains[1].star,160/140-1);
  assert.equal(report.gains[1].placements,160/110-1);
  assert.equal(report.gains[1].starOnPriorBoard,110/100-1);
  assert.equal(report.gains[1].combined,160/100-1);
  assert.deepEqual([old,s],before);
});

test('reject changed targets, extra stars, duplicate or moved pieces, and mismatched control damage',async()=>{
  for (const edit of [v=>v.stars.selectedUnitId='b',v=>v.stars.byUnit.a.count++,
    v=>v.stars.byUnit.b={count:1},v=>v.pinboard.placed[0].x=.6,v=>v.pinboard.placed[1].id=1,
    v=>v.pinboard.placed.pop(),v=>delete v.stars.revision]){
    const [old,s]=fixture();
    edit(s.world);
    assert.throws(()=>collectionVariants(old,s));
  }
  const [old,s]=fixture();
  assert.throws(()=>collectionVariants(s,old));
  await assert.rejects(collectionImpact(old,s,async()=>[160,160,160]));
  await assert.rejects(collectionImpact(old,s,async()=>Array(4).fill(159)));
});

test('require an explicit matching count for multiple target stars across a restart',async()=>{
  const [old,s]=fixture();
  s.world.stars.byUnit.a.count=7;
  s.world.stars.revision=0;
  s.world.pinboard.revision=0;
  for (const count of [undefined,1,3,0,-2,1.5,'2',NaN])
    assert.throws(()=>collectionVariants(old,s,count));
  const report=await collectionImpact(old,s,async variant=>{
    const count=variant.world.stars.byUnit.a.count;
    assert.ok([5,7].includes(count));
    return Array(4).fill(count*20+10*variant.world.pinboard.placed.length);
  },2);
  assert.equal(report.copies,2);
  assert.equal(report.gains[0].star,160/120-1);
  assert.equal(report.gains[0].combined,160/110-1);
  assert.equal(s.world.stars.byUnit.a.count,7);
  s.world.stars.byUnit.b={count:1};
  assert.throws(()=>collectionVariants(old,s,2));
});
