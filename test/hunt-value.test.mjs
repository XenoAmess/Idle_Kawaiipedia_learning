import test from 'node:test';
import assert from 'node:assert/strict';
import {optimizeHunts,pityBonus,dropValues,feverMix,feverDraws,huntRolls,huntOdds,firstKitRate,firstKitValue,jewelRate,priceJewels,confirmedStar,priceStar} from '../hunt-value.mjs';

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
    for (const u of rows) {
      u.targetOnly=seed%2===1 && [2,4,5,9].includes(u.id);
      if (u.targetOnly && seed>3) u.kit=u.id*.85;
      else if (seed>4) Object.assign(u,{upgrade:u.id*.4,offJewel:.003*u.id,onJewel:.08});
    }
    const stars={starEncounterProbabilities(pool,_,ids,star,cd) {
      const weights=pool.map(u=>(4-u.rare)*(ids.includes(u.id)?8:1)*(u.id===star?2:u.id===cd?1.5:1)/
        pool.filter(v=>v.rare===u.rare).length);
      return weights.map(x=>x/weights.reduce((a,b)=>a+b));
    }};
    const odds=ids=>huntOdds({stars},{listed:rows,star:1,cd:5},ids);
    assert.ok(odds([1,3]).every((n,i)=>!rows[i].targetOnly || n===0));
    const {best,bySize,combinations}=optimizeHunts(rows,3,odds,{ids:[1,3],star:1,cd:5});
    const exhaustive=[0,0,0,0];
    for (let mask=1;mask<1024;mask++) {
      const list=rows.filter((u,i)=>(mask>>i)&1);
      if (list.length>3 || list.some(u=>!u.eligible || !u.searches.length)) continue;
      const a=odds(list.map(u=>u.id));
      const returns=list.flatMap(u=>u.searches.map(x=>a[u.id-1]*x.bonus));
      const score=rows.reduce((sum,u,i)=>sum+a[i]*(list.includes(u)?u.on:u.off)+
        (list.includes(u)?firstKitRate(u,a[i]):0)+jewelRate(u,a[i],list.includes(u)),0)+
        (returns.reduce((s,x)=>s+x,0)+3*Math.max(0,...returns))/(3+returns.length);
      exhaustive[list.length]=Math.max(exhaustive[list.length],score);
    }
    assert.equal(combinations,92);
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

test('split seven and jackpot outcomes, and draw one mutually exclusive enemy boost',()=>{
  const enemies=[{chance:.02,multiplier:2},{chance:.005,multiplier:5}];
  const reel={odds:{seven:.003,double:.01,prism:.02,element:.05,pickup:.01},
    boost:{element:2.5,prism:4,double:6,pickup:6,seven:8,jackpot:25},
    trinityShare:.05,trinityBonusSeven:.6,bonusSeven:.3};
  const rolls=huntRolls(enemies,reel);
  const sum=f=>rolls.filter(f).reduce((v,r)=>v+r.weight,0);
  const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-12);
  near(sum(()=>true),1);
  near(sum(x=>x.boost>1),.093);
  near(sum(x=>x.boost===25),.003*.315);
  near(sum(x=>x.enemy===2),.02);
  near(sum(x=>x.enemy===5 && x.boost===6),.005*.02);
  assert.throws(()=>huntRolls([{chance:1,multiplier:1},enemies[1]],reel));
  assert.throws(()=>huntRolls(enemies,{...reel,odds:{...reel.odds,seven:1}}));
  assert.throws(()=>huntRolls(enemies,{...reel,trinityShare:NaN}));
});

test('boost acquisition before the native curve, cap before pin odds, and price Zenith separately',()=>{
  const zenith=[];
  const engine={stars:{starQualityBonus:q=>q,starFinalDropRate:({acquisition:a})=>a/40,
    starAdjustedDropRate:v=>v},relics:{relicDropRate:(o,a)=>a/50},
    sacraments:{sacramentDropRate:(o,a)=>a/100},pinboard:{pinDropChance:rate=>rate/2,
      stickerDropChance:({acquisition:a})=>a/80},
    zenith:{zenithDropChance:({acquisition,boost})=>{
      zenith.push([acquisition,boost]);
      return boost/(boost+acquisition);
    }}};
  const profile={quality:1,targetMultiplier:10,listed:[{id:'a',hp:10,tier:'c',missing:[]}]};
  const [row]=dropValues(engine,profile,{},1000,[{enemy:1,boost:1,weight:.5},{enemy:2,boost:4,weight:.5}]);
  assert.deepEqual(zenith,[[1,1],[2,4],[1,10],[2,40]]);
  assert.equal(row.rates.star,.625);
  assert.equal(row.rates.pin,.3125);
  assert.equal(row.rates.sacrament,.45);
  assert.equal(row.rates.sticker,.5625);
  assert.equal(row.rates.relic,.6);
  assert.equal(row.rates.zenith,.5*(10/11+40/42));
});

test('a near tie cannot idle the only guarantee or replace an equivalent incumbent',async()=>{
  const {searchPlan}=await import('../hunt.mjs');
  const ids=['carry','old','reserve'];
  const review=(shift,real=0)=>{
    const rows=['carry','a','b','old','reserve','collector'].map(id=>({
      id,rare:1,eligible:true,off:0,
      on:id==='carry'?2e-4:id==='reserve'?5e-5:id==='a'?1e-4+shift+real:id==='b'?1e-4-shift:1e-4,
      searches:id==='collector'?[{id,kind:'relic',wins:30,bonus:1e-6}]:[]
    }));
    return optimizeHunts(rows,3,list=>rows.map(r=>list.includes(r.id)?1/list.length:0),{ids,star:'carry'});
  };
  const run=real=>[-2e-18,2e-18,-2e-18].map(move=>review(move,real));
  const reviews=run(0),state={ids,search:null};
  const p=searchPlan(reviews,state);
  assert.deepEqual(p.next,['carry','old','collector']);
  assert.deepEqual(p.goal,{id:'collector',kind:'relic'});
  assert.ok(reviews.every(r=>r.best.score>r.current.score));
  const stronger=run(1e-9);
  assert.ok(searchPlan(stronger,state).next.includes('a'));
  assert.notEqual(stronger[0].best.score,stronger[1].best.score);
});

test('count a starter kit at most once, even with guaranteed repeated encounters',()=>{
  const u={targetOnly:true,kit:.09};
  assert.equal(firstKitRate(u,1),.001);
  assert.equal(firstKitRate(u,0),0);
  assert.ok(Math.abs(firstKitRate(u,.01)-.001*(1-.99**90))<1e-14);
  assert.equal(firstKitRate({...u,targetOnly:false},.9),0);
});

test('starter pricing needs two certain drops and automatic equips, checks bad rolls and caps outliers',async()=>{
  const u={id:'a',firstGear:true,targetOnly:true,eligible:true,hp:1};
  const owner={items:[],equipped:{}},p={quality:1,targetMultiplier:10};
  const m={world:{units:{a:u},equipment:{byUnit:{a:owner}}},reference:{damage:100}};
  const before=structuredClone(m);
  let calls=0,rate=1,equip=true;
  const e={gear:{equipmentDropRate:slot=>slot==='weapon'?rate:1},
    stars:{starAdjustedDropRate:n=>n,starQualityBonus:()=>1},equipment:{
      createEquipmentState:()=>({byUnit:{a:{items:[],index:++calls}}}),
      generateEquipment:(x,y,slot,o)=>({slot,value:o.random()}),
      receiveEquipment:(x,y,item)=>{x.byUnit.a.items.push(item);return {equipped:equip};}
    }};
  const delta=(v,n)=>{
    const trial=v.world.equipment.byUnit.a;
    assert.equal(trial.items.length,2);
    return n===40?.035:trial.index>6?100:trial.index*.01;
  };
  const run=fn=>{calls=0;return firstKitValue(e,m,p,u,fn??delta);};
  assert.equal(await run(),.035);
  assert.equal(calls,12);
  assert.equal(await run((v,n)=>n===40?-.002:delta(v,n)),0);
  assert.equal(await run(()=>0),0);
  assert.equal(calls,3);
  equip=false;
  assert.equal(await run(),0);
  equip=true;
  rate=.999;
  assert.equal(await run(),0);
  assert.equal(calls,0);
  assert.deepEqual(m,before);
});

test('Q6 probability is conditional on receiving a jewel, not multiplied by a reel twice',()=>{
  const zero=()=>0,engine={stars:{starQualityBonus:()=>2,starFinalDropRate:zero,starAdjustedDropRate:x=>x},
    relics:{relicDropRate:zero},sacraments:{sacramentDropRate:zero},
    pinboard:{pinDropChance:zero,stickerDropChance:zero},gear:{
      equipmentQualityProgress:o=>o/10,
      equipmentQualityWeights:v=>{assert.equal(v,3);return [0,0,0,0,92,8];},
      equipmentDropRate:(slot,o,t)=>Math.min(1,t/5)
    }};
  const u={id:'a',rare:1,hp:10,eligible:true,seekJewel:true,missing:[{kind:'relic',wins:0}]};
  const p={quality:1,targetMultiplier:10,listed:[u]};
  const calc=()=>dropValues(engine,p,{a:{upgrade:.12}},100,[{enemy:1,boost:3,weight:1}])[0];
  const row=calc();
  assert.ok(Math.abs(row.offJewel-.048)<1e-10);
  assert.equal(row.onJewel,.08);
  assert.equal(row.on,0);
  assert.equal(row.off,0);
  assert.equal(row.searches[0].kind,'relic');
  assert.ok(Math.abs(jewelRate(row,.2,true)-.12*(1-.984**90)/90)<1e-14);
  u.seekJewel=false;
  assert.equal(jewelRate(calc(),.2,true),0);
});

test('a private Q6 replacement needs both screens, consistent rolls and a second control',async()=>{
  const item={instanceId:'old',slot:'jewel',quality:3},owner={equipped:{jewel:'old'},items:[item]};
  const m={world:{units:{x:{id:'x'}},equipment:{byUnit:{x:owner}}}};
  const snapshot=structuredClone(m),u={id:'x',eligible:true,seekJewel:true};
  const e={equipment:{createEquipmentState:()=>({}),generateEquipment:(_w,unit,slot,o)=>
    ({slot,quality:o.quality,ownerUnitId:unit.id,roll:o.random()})}};
  for (const test of ['good','negative','weak','unverified','owned']) {
    const v={x:{}};
    let calls=0;
    await priceJewels(e,m,[{...u,seekJewel:test!=='owned'}],v,async(trial,n)=>{
      const o=trial.world.equipment.byUnit.x;
      assert.equal(o.items.length,1);
      assert.equal(o.items[0].quality,6);
      assert.equal(o.items[0].instanceId,o.equipped.jewel);
      if (test==='weak' && n===2) return .0001;
      if (test==='unverified' && n===40) return -1;
      if (n===8) return test==='negative' && !calls?-1:(++calls)/20;
      return .11;
    });
    assert.equal(v.x.upgrade,test==='good'?.11:undefined);
  }
  assert.deepEqual(m,snapshot);
});

test('a short support panel cannot make a confirmed gain into a large star penalty',()=>{
  assert.equal(confirmedStar(-.00626,.00106),0);
  assert.equal(confirmedStar(.015,-.001),0);
  assert.equal(confirmedStar(-.006,-.001),-.001);
  assert.equal(confirmedStar(.008,.01),.008);
});

test('a material short-panel error cannot displace a hunted star after a long reversal',async()=>{
  const options={chosen:true,priority:true,global:.00066};
  const calls=[];
  const probe=async n=>{calls.push(n);return ({8:-.028606,40:-.005475,160:.000716})[n];};
  assert.equal(await priceStar(.00057,probe,options),options.global);
  assert.deepEqual(calls,[8,40,160]);
  assert.equal(await priceStar(.02,n=>n===160?-.002:.004,options),0);
  assert.equal(await priceStar(.02,n=>n===160?.001:.004,options),.001);
  assert.equal(await priceStar(.02,n=>n===160?.0002:-.004,options),.0002);
});

test('two draws alone never impose a large penalty on a reserve or give it a personal bonus',async()=>{
  const options={chosen:false,review:true,global:.00066};
  const skip=()=>assert.fail('unexpected replay');
  assert.equal(await priceStar(-.1,skip,{...options,review:false}),0);
  assert.equal(await priceStar(.03,skip,options),options.global);
  assert.equal(await priceStar(-.1,n=>({8:-.0245,40:-.00723,160:-.00662})[n],options),-.00662);
  assert.equal(await priceStar(-.1,n=>({8:-.027,40:.00007})[n],options),0);
  assert.equal(await priceStar(-.1,()=>.003,options),options.global);
});

test('small star changes keep the ordinary shortlist and priority budgets',async()=>{
  for (const priority of [false,true]) {
    const calls=[];
    const gain=await priceStar(.001,n=>{calls.push(n);return n===8?.001:.0004;},
      {chosen:true,priority,global:.0001});
    assert.deepEqual(calls,priority?[8,40]:[8]);
    assert.equal(gain,priority?.0004:.001);
  }
});

test('learn FEVER encounter frequency from valid local settlements across extensions and build changes',()=>{
  const normal={event:'round',feverRound:0,damage:3};
  const hot={event:'excluded-round',feverRound:9,damage:4};
  const sample=[...Array(270).fill(normal),...Array(30).fill(hot)];
  assert.deepEqual(feverMix([...sample,{...hot,feverRound:10},{...hot,damage:NaN},
    {...normal,event:'outcome'}]),{observed:300,count:30,share:.1});
  assert.deepEqual(feverMix([...sample,{event:'log-gap'},...sample.slice(1)]),
    {observed:299,count:30,share:0});
  assert.deepEqual(feverMix([...sample,...Array(1200).fill(normal)]),{observed:1200,count:0,share:0});
});

test('FEVER uses the separate reel, native damage and drop boost, and never stacks the target bonus',()=>{
  const engine={fever:{damageMultiplier:3,dropMultiplier:100},reel:{
    trinityShare:.05,bonusSeven:.3,trinityBonusSeven:.6,
    feverOdds:{seven:0,double:0,prism:0,element:.25,pickup:0},
    feverBoost:{element:1.2,prism:1.4,double:1.6,pickup:1.6,seven:1.8,jackpot:2.5}},
    stars:{starQualityBonus:()=>0,starFinalDropRate:({acquisition:a})=>a/40,starAdjustedDropRate:n=>n},
    gear:{equipmentQualityProgress:n=>n,equipmentQualityWeights:n=>[0,0,0,0,0,n],equipmentDropRate:()=>1},
    relics:{relicDropRate:()=>0},sacraments:{sacramentDropRate:()=>0},
    pinboard:{pinDropChance:v=>v/2,stickerDropChance:()=>0},
    zenith:{zenithDropChance:({boost,overkill})=>boost/(boost+overkill)}};
  const p={quality:1,targetMultiplier:10,listed:[{id:'a',hp:10,tier:'c',seekJewel:true,missing:[]}],
    enemyBoost:[{chance:0,multiplier:2},{chance:0,multiplier:5}]};
  const f=feverDraws(engine,p,.1);
  assert.deepEqual(f.rolls,[{enemy:1,boost:100,weight:.75},{enemy:1,boost:120,weight:.25}]);
  const run=share=>dropValues(engine,p,{a:{zenith:1,upgrade:.1}},100,undefined,feverDraws(engine,p,share))[0];
  const row=run(.1),pure=run(1);
  const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-12);
  near(pure.off,pure.on);
  near(pure.off,.75*100/130+.25*120/150);
  near(row.on,.9*.5+.1*pure.on);
  near(row.off,.9/11+.1*pure.off);
  near(row.rates.star,.9*.25+.1);
  near(row.rates.pin,row.rates.star/2);
  near(row.onJewel,.9*.1+.1*.3);
  assert.equal(feverDraws(engine,p,0),undefined);
  assert.throws(()=>feverDraws(engine,p,1.1));
});

test('reprice a central tie on each panel using local probabilities and local non-gear choices',()=>{
  const rows=['a','b','c','d'].map(id=>({id,name:id,eligible:id!=='d',rare:id==='c'?2:1,
    on:id==='a'?2+Number.EPSILON*2:id==='c'?4:2,off:0,
    searches:[{id,kind:'sacrament',bonus:id==='c'?0:.2,wins:5}]}));
  const odds=ids=>rows.map(u=>ids.includes(u.id)?.05+.8/ids.length:.05);
  const price=preferred=>optimizeHunts(rows,2,odds,{ids:['a','c'],preferred});
  assert.deepEqual(price().best.ids,['a','c']);
  const other=price(['c','b']);
  assert.deepEqual(other.best.ids,['c','b']);
  assert.deepEqual(other.best.search,{id:'b',kind:'sacrament'});
  assert.equal(other.best.queue[0].rate,.45*.2);
  assert.equal(other.best,other.bySize[2]);
  assert.deepEqual(other.current.ids,['a','c']);
  for(const preferred of [['c'],['c','c'],['c','missing'],['d','c'],['a','b']])
    assert.deepEqual(price(preferred).best.ids,['a','c']);
  rows[1].on-=1e-10;
  assert.deepEqual(price(['c','b']).best.ids,['a','c']);
});

test('fill every possible non-equipment slot before comparing yields and preferred ties',async()=>{
  const {searchPlan}=await import('../hunt.mjs');
  const rows=['a','b','c','d','e','f'].map((id,i)=>({
    id,rare:1,eligible:i!==5,off:0,on:[200,300,1,8,5,999][i],
    searches:i<2?[]:[{id,kind:'plate',wins:0,bonus:0}]
  }));
  const odds=ids=>rows.map(u=>ids.includes(u.id)?1/ids.length:0);
  for (const capacity of [2,3,4,5,6]) {
    const ids=rows.slice(0,Math.min(5,capacity)).map(x=>x.id);
    const r=optimizeHunts(rows,capacity,odds,{ids});
    const plan=searchPlan([r,r,r],{ids,search:r.current.search});
    assert.equal(r.requiredSearches,Math.min(3,capacity));
    assert.deepEqual(plan.next.toSorted(),['d','e','c','b','a'].slice(0,capacity).sort());
    assert.equal(plan.queue.length,r.requiredSearches);
    if (capacity<5) assert.ok(r.best.score<r.current.score);
  }
  for (const row of rows) row.on=1;
  const ids=['a','b','c'];
  const r=optimizeHunts(rows,3,odds,{ids,preferred:ids});
  assert.equal(r.best.score,r.current.score);
  assert.equal(r.best.queue.length,3);
  assert.equal(searchPlan([r,r,{...r,requiredSearches:2}],{ids,search:r.current.search}),undefined);
});
