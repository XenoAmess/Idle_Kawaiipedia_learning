import test from 'node:test';
import assert from 'node:assert/strict';
import {optimizeHunts,pityBonus} from '../hunt-value.mjs';

test('truncated first-copy expectation includes natural drops exactly once',()=>{
  assert.equal(pityBonus(0,250),1/250);
  assert.equal(pityBonus(1,600),0);
  assert.ok(Math.abs(pityBonus(.2,2)+.2-1/1.8)<1e-12);
  assert.ok(pityBonus(.001,20)>pityBonus(.001,600));
});

test('grouping matches exhaustive enumeration with a room CD, star and guarantee in any group',()=>{
  for (let seed=0;seed<12;seed++) {
    const rows=Array.from({length:10},(_,i)=>({id:i+1,rare:i%3,name:String(i),eligible:i!==7,
      on:Math.abs(Math.sin(i+seed)),off:Math.abs(Math.cos(i+seed))*.1,
      searches:[{id:i+1,kind:'star',bonus:i===seed%10?1:.01}]}));
    const odds=ids=>{
      const weights=rows.map(u=>(4-u.rare)*(ids.includes(u.id)?8:1)*(u.id===1?2:u.id===5?1.5:1));
      return weights.map(x=>x/weights.reduce((a,b)=>a+b));
    };
    const {best,bySize,combinations}=optimizeHunts(rows,3,odds,{ids:[1,3],star:1,cd:5});
    const exhaustive=[0,0,0,0];
    for (let mask=1;mask<1024;mask++) {
      const list=rows.filter((u,i)=>(mask>>i)&1);
      if (list.length>3 || list.some(u=>!u.eligible)) continue;
      const a=odds(list.map(u=>u.id));
      const score=rows.reduce((sum,u,i)=>sum+a[i]*(list.includes(u)?u.on:u.off),0)+
        Math.max(...list.map(u=>a[u.id-1]*u.searches[0].bonus));
      exhaustive[list.length]=Math.max(exhaustive[list.length],score);
    }
    assert.equal(combinations,129);
    for (const n of [1,2,3]) assert.ok(Math.abs(exhaustive[n]-bySize[n].score)<1e-12);
    assert.ok(Math.abs(best.score-exhaustive[3])<1e-12);
  }
});

test('the native limit wins even when fewer targets earn more, including future slot counts',()=>{
  const rows=Array.from({length:5},(_,i)=>({id:i+1,rare:1,name:String(i),eligible:i<4,
    on:i===0?100:5-i,off:0,searches:[]}));
  const odds=ids=>rows.map(u=>ids.includes(u.id)?1/ids.length:0);
  for (const capacity of [1,2,3,4,5]) {
    const {best,required,bySize}=optimizeHunts(rows,capacity,odds,{ids:[1]});
    assert.equal(required,Math.min(capacity,4));
    assert.deepEqual(best.ids,[1,2,3,4].slice(0,required));
    if (capacity>1) assert.ok(best.score<bySize[1].score);
  }
});
