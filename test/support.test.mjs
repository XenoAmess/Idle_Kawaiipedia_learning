import test from 'node:test';
import assert from 'node:assert/strict';
import { reaches, supportPairs, supportPlans, indirectSpeedPlans, combinedSupports, revisitSupports, compareSupports, extensions, jointOptions, compareJoint } from '../support.mjs';

test('respect diagonal, horizontal and row targets, including grid edges',()=>{
  assert.ok(reaches('row up_left up up_right',32,28));
  assert.ok(reaches('row up_left up up_right',32,30));
  assert.ok(reaches('right',31,32));
  assert.ok(!reaches('right',29,30));
  assert.ok(!reaches('down_left',30,34));
  assert.ok(!reaches('row',30,30));
  assert.ok(!reaches('self',29,28));
});

test('new support can reach a stationary carry without sacrificing its dark row',()=>{
  const units=['dark','dark','dark','dark','dark','fire','light'].map((element,position)=>({
    id:String(position),position,element,trait:{target:position>4?'right':'self'}
  }));
  const dps={0:0,1:500,2:300,3:0,4:0,5:20,6:1};
  const before=structuredClone(units);
  assert.deepEqual(supportPairs(units,dps),[['0','6']]);
  assert.deepEqual(supportPairs([...units].reverse(),dps),[['6','0']]);
  assert.deepEqual(units,before);
});

test('both members may need to change elements to move a supporter and preserve both bonuses',()=>{
  const units=Array.from({length:10},(_,position)=>{
    const element=position<5?'fire':'water';
    return {id:String(position),name:'U'+position,position,element,
      elementOptions:position%5===0?['fire','water']:[element],
      trait:{target:position===5?'right':'self'}};
  });
  const dps=Object.fromEntries(units.map(u=>[u.id,[1,2].includes(u.position)?500:10]));
  const original=structuredClone(units);
  assert.deepEqual(supportPairs(units,dps),[]);
  assert.deepEqual(supportPlans(units,dps),[{names:['U0','U5'],swaps:[['0','5']],
    elements:{0:'water',5:'fire'},positions:{0:5,5:0},rows:2}]);
  assert.deepEqual(supportPlans(units,dps,['5']),[]);
  assert.deepEqual(units,original);
  units[0].elementOptions=['fire'];
  assert.deepEqual(supportPlans(units,dps),[]);
});

test('require a verified snapshot before screening support combinations',async()=>{
  await assert.rejects(compareSupports(null,{}),/matching native reference/);
  await assert.rejects(compareJoint({}, {}, null),/matching native reference/);
});

test('extend a virtual support chain when the original neighbor gives no useful buff',async()=>{
  const roster=Array.from({length:15},(_,position)=>({position,id:String(position),name:'n'+position,
    element:'dark',trait:{type:'attack_mult',target:'self'}}));
  roster[11].trait.target='right';
  roster[12].trait={type:'trait_potency_add',target:'down'};
  const dps=Object.fromEntries(roster.map(u=>[u.id,Number([6,8].includes(u.position))]));
  const extend=['n11','n5'];
  const options={explore:true,extend,protectedIds:['7','1','3']};
  const before=structuredClone(roster);
  assert.ok(!supportPairs(roster,dps,options).some(([a,b])=>a==='0' && b==='12'));
  const groups=extensions(roster,dps,extend,options);
  assert.deepEqual(groups,[[['11','5'],['0','12']]]);
  assert.deepEqual(roster,before);
  const nested=structuredClone(roster);
  nested[11].trait.type='trait_potency_add';
  assert.deepEqual(extensions(nested,dps,extend,options),[]);
  for (const bad of [['n11','n6'],['n7','n11'],['n11','n11'],['n11'],['n5','unknown']])
    assert.throws(()=>extensions(roster,dps,bad,options));
  const units=Object.fromEntries(roster.map(u=>[u.id,u]));
  const reference={damage:1000,dps};
  for (const prefix of [1100,990]) {
    const report=await compareJoint({world:{units},reference},options,async swaps=>
      !swaps.length?reference:{damage:swaps.length===1?prefix:1200});
    assert.equal(report.results[0].qualifies,prefix===1100);
    assert.equal(report.results[0].gains.length,2);
  }
  roster[11].element='fire';
  assert.throws(()=>extensions(roster,dps,extend,options),/protected row/);
});

test('disjoint groups must still preserve the lead row after each swap',()=>{
  const units=Array.from({length:10},(_,position)=>({
    position,id:String(position),element:position<2?'dark':'light'
  }));
  const dps=Object.fromEntries(units.map(u=>[u.id,Number(['2','3'].includes(u.id))]));
  const a=['0','5'], b=['1','6'], c=['7','8'], d=['6','9'];
  assert.deepEqual(jointOptions(units,dps,[a,b,c],{explore:true}),[]);
  assert.deepEqual(jointOptions(units,dps,[a,b,c,d],{explore:true}),[[a,c,d]]);
  assert.deepEqual(jointOptions(units,dps,[a,b,c,['0','9']],{explore:true}),[]);
});

test('an apparent winner fails on a weak prefix or a longer sample run',async()=>{
  const roster=Array.from({length:10},(_,position)=>({
    position,id:String(position),name:'n'+position,element:'dark',
    trait:{target:position>=5?'up':'self'}
  }));
  // Each of the three donors can move onto a different cell in the carry row.
  for (const u of roster.slice(5)) u.trait.target='row';
  const units=Object.fromEntries(roster.map(u=>[u.id,u]));
  const dps=Object.fromEntries(roster.map(u=>[u.id,Number(u.position<2)]));
  const reference={dps,damage:1000};
  for (const bad of ['prefix','later','short','none']) {
    const calls=new Set();
    let active=0,peak=0;
    const result=await compareJoint({world:{units},reference},{},async(swaps,n,h)=>{
      const key=JSON.stringify([swaps,n,h]);
      assert.ok(!calls.has(key),'duplicate simulation '+key);
      calls.add(key);
      peak=Math.max(++active,peak);
      await new Promise(resolve=>setImmediate(resolve));
      active--;
      if (!swaps.length) return reference;
      if (bad==='prefix' && swaps.length===2) return {damage:995};
      if (bad==='later' && n===160 && h===30) return {damage:1120};
      if (bad==='short' && n===40 && h===10) return {damage:1080};
      return {damage:1000+60*swaps.length};
    });
    assert.ok(result.groups>0);
    assert.ok(peak>1);
    assert.equal(result.results.length,3);
    assert.ok(result.results.every(r=>r.qualifies===(bad==='none')));
  }
});

test('exploration may break a secondary row but never moves protected units or breaks a carry row',()=>{
  const units=Array.from({length:15},(_,position)=>({
    position,id:String(position),element:['fire','water','dark'][Math.floor(position/5)],
    trait:{target:position===12?'down':position===14?'left':'self'}
  }));
  const dps=Object.fromEntries(units.map(u=>[u.id,Number([6,7].includes(u.position))]));
  assert.deepEqual(supportPairs(units,dps),[]);
  const pairs=supportPairs(units,dps,{explore:true});
  assert.ok(pairs.some(([x,y])=>x==='1' && y==='12'));
  assert.ok(!pairs.flat().includes('14'));
  assert.deepEqual(supportPairs(units,dps,{explore:true,protectedIds:['12']}),[]);
});

test('enumerate the eleven combinations of four disjoint exchanges, rejecting collisions and duplicates',()=>{
  const units=Array.from({length:10},(_,i)=>({id:String(i),position:i,element:'water',elementOptions:['water']}));
  const plans=[0,1,2,3].map(i=>({names:['u'+i,'u'+(i+5)],swaps:[[String(i),String(i+5)]],elements:{}}));
  const list=combinedSupports(units,plans);
  assert.equal(list.length,11);
  assert.equal(list.filter(p=>p.swaps.length===3).length,4);
  assert.equal(list.at(-1).rows,2);
  assert.equal(list.at(-1).positions['8'],3);
  assert.equal(combinedSupports(units,[plans[0],plans[1],plans[0]]).length,1);
  assert.deepEqual(combinedSupports(units,[plans[0],{...plans[1],swaps:[['0','6']]}]),[]);
  assert.deepEqual(combinedSupports(units,[plans[0],{...plans[1],elements:{1:'dark'}}]),[]);
  assert.throws(()=>combinedSupports(units,[...plans,plans[0]]),/four/);
});

test('two individually valid exchanges must not jointly remove the last color from a row',()=>{
  const units=['fire','fire','light','light','light','fire','fire','fire','light','light']
    .map((element,i)=>({id:String(i),position:i,element,elementOptions:[element]}));
  const plans=[0,1].map(i=>({swaps:[[String(i),String(i+8)]],elements:{}}));
  assert.deepEqual(combinedSupports(units,plans),[]);
  units[2].element='fire';
  units[2].elementOptions=['fire'];
  assert.equal(combinedSupports(units,plans).length,1);
});

test('only the offline history comparison can include an earlier support and its legal recoloring',async()=>{
  const units=Array.from({length:10},(_,position)=>{
    const element=position<5?'fire':'water';
    return {id:String(position),name:'U'+position,position,element,
      elementOptions:position%5===0?['fire','water']:[element],
      trait:{target:position===5?'right':'self'}};
  });
  const dps=Object.fromEntries(units.map(u=>[u.id,[1,2].includes(u.position)?500:10]));
  const data={world:{units},rows:[[0,{}],[1,{}]],reference:{damage:100,dps}};
  const original=structuredClone(data);
  const workers=(s,run,{count})=>{
    assert.equal(count,2);
    return run(async p=>p.swaps?{damage:105}:s.reference);
  };
  assert.equal((await revisitSupports(data,['4'],workers)).screened,0);
  const result=await revisitSupports(data,['5'],workers);
  assert.equal(result.screened,1);
  assert.deepEqual(result.results[0].elements,{0:'water',5:'fire'});
  assert.equal(result.combined,0);
  assert.deepEqual(data,original);
});

test('indirect speed can strengthen a stationary support through legal element switches',()=>{
  const units=Array.from({length:10},(_,position)=>{
    const element=position<5?'fire':'water';
    return {id:String(position),name:'N'+position,position,element,
      elementOptions:position%5===0?['fire','water']:[element],
      trait:{type:'attack_mult',target:position===1?'right':'self'}};
  });
  const dps=Object.fromEntries(units.map(u=>[u.id,u.position===2?100:u.position===8?50:1]));
  const speed=units[5];
  speed.trait={type:'speed_share',target:'right'};
  const original=structuredClone(units);
  const plans=indirectSpeedPlans(units,dps);
  assert.deepEqual(plans,[{names:['N5','N0'],helps:['N1'],swaps:[['5','0']],
    elements:{0:'water',5:'fire'},positions:{0:5,5:0},rows:2}]);
  assert.deepEqual(units,original);
  assert.deepEqual(indirectSpeedPlans(units.toReversed(),dps),plans);
  speed.trait.target='row';
  assert.deepEqual(indirectSpeedPlans(units,dps),[]);
  speed.trait={type:'attack_mult',target:'right'};
  assert.deepEqual(indirectSpeedPlans(units,dps),[]);
  speed.trait={type:'all_share',target:'right'};
  speed.elementOptions=['water'];
  assert.deepEqual(indirectSpeedPlans(units,dps),[]);
});
