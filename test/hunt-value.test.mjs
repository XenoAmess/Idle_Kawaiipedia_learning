import test from 'node:test';
import assert from 'node:assert/strict';
import {optimizeHunts,pityBonus,dropValues} from '../hunt-value.mjs';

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
      searches:i===seed%5?[]:[{id:i+1,kind:'star',bonus:i===seed%10?1:.01}]}));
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
      const returns=list.flatMap(u=>u.searches.map(x=>a[u.id-1]*x.bonus));
      const score=rows.reduce((sum,u,i)=>sum+a[i]*(list.includes(u)?u.on:u.off),0)+
        (returns.reduce((s,x)=>s+x,0)+3*Math.max(0,...returns))/(3+returns.length);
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

test('keep non-gear choices with no modeled attack gain, value just one shared guarantee',()=>{
  const rows=[
    {id:'a',rare:1,name:'A',eligible:true,on:1,off:0,searches:[]},
    {id:'b',rare:1,name:'B',eligible:true,on:1,off:0,searches:[
      {id:'b',kind:'pin',wins:2,bonus:0},{id:'b',kind:'lamp',wins:400,bonus:0}]},
    {id:'c',rare:1,name:'C',eligible:true,on:1,off:0,searches:[
      {id:'c',kind:'star',wins:1,bonus:.4},{id:'c',kind:'sticker',wins:0,bonus:.8}]}
  ];
  const {best}=optimizeHunts(rows,3,()=>[.2,.3,.5],{ids:['a','b','c']});
  assert.deepEqual(best.queue.map(x=>[x.id,x.kind,x.turns]),[['c','sticker',4],['b','lamp',1]]);
  assert.ok(Math.abs(best.score-(1+.8*.5*4/5))<1e-12);
  rows[2].searches[0].bonus=rows[2].searches[1].bonus=0;
  const zero=optimizeHunts(rows,3,()=>[.2,.3,.5],{ids:['a','b','c']});
  assert.equal(zero.best.search.kind,'lamp');
  assert.deepEqual(zero.best.queue.map(x=>x.turns),[1,1]);
});

test('room-only and unpriced collection choices survive the real pricing filter',()=>{
  const zero=()=>0;
  const engine={stars:{starQualityBonus:zero,starFinalDropRate:zero,starAdjustedDropRate:zero},
    relics:{relicDropRate:zero},sacraments:{sacramentDropRate:zero},
    pinboard:{pinDropChance:zero,stickerDropChance:zero}};
  const missing=['cd','lamp','plate','sticker'].map((kind,i)=>({kind,wins:10*i}));
  const profile={quality:1,targetMultiplier:10,listed:[{id:'a',hp:10,rare:1,eligible:true,missing}]};
  const rows=dropValues(engine,profile,{},1000);
  assert.deepEqual(rows[0].searches.map(x=>x.kind),missing.map(x=>x.kind));
  assert.deepEqual(optimizeHunts(rows,1,()=>[1],{ids:['a']}).best.search,{id:'a',kind:'sticker'});
  profile.listed[0].missing=missing.slice(0,3);
  const room=dropValues(engine,profile,{},1000);
  assert.deepEqual(optimizeHunts(room,1,()=>[1],{ids:['a']}).best.search,{id:'a',kind:'plate'});
});
