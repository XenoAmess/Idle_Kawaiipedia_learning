import test from 'node:test';
import assert from 'node:assert/strict';
import {checkedRecommendation} from '../renderer.mjs';

function fixture() {
  const request={action:'equip',view:'bulk',bestUnits:['x','y'],epoch:5};
  const snapshot={...request,mode:'normal'};
  const pair={unitId:'x',slot:'weapon',from:'a',to:'b'};
  const node={dataset:{unit:'x'},getAttribute:()=> 'true'};
  const row={...pair,ability:false,losesOwn:false,node};
  const screen={rows:[row],chosen:new Set([row]),root:{contains:n=>n===node}};
  const items=['a','b'].map(instanceId=>({instanceId,slot:'weapon',quality:4,ownerUnitId:'x'}));
  const owner={items,equipped:{weapon:'a'}};
  const state={units:{x:{id:'x',name:'Example',constellation:2}},equipment:{byUnit:{x:owner}}};
  const context={support:Array.from({length:28},(_,i)=>i),supportRate:2};
  const calls=[],blocks=[],gains=[.01,.04218,-.06735];
  const control={snapshot:()=>snapshot,click:(req,omit)=>{calls.push([req.action,omit]);return true;}};
  const run=()=>checkedRecommendation.call(control,request,[pair],screen,state,()=>context,(_equipment,_units,place)=>{
    const {support,supportRate}=place();
    assert.equal(supportRate,2);
    if (support.length===7) return [{...row,gain:blocks[support[0]/7]}];
    const index=support.length===28?0:support[0]===0?1:2;
    return [{...row,gain:gains[index]}];
  });
  return {request,snapshot,pair,row,screen,items,owner,context,gains,run,calls,blocks,control,state};
}

test('hold only an exact recent reverse when the two support windows favor different weapons',()=>{
  const f=fixture();
  const r=f.run();
  assert.deepEqual(f.calls,[['equip',['x']]]);
  assert.deepEqual(r.checks,[{id:'x',name:'Example',gains:f.gains,hold:true}]);
  assert.equal(f.context.support.length,28);
  for(const patch of [{omitOwner:'y'},{omitInactive:['y']}]) {
    const g=fixture();
    Object.assign(g.request,patch);
    assert.equal(g.run().action,'cancel');
    assert.deepEqual(g.calls,[['cancel',['x']]]);
  }
});

test('exclude neither new items nor stable, coupled, unsupported or signature recommendations',()=>{
  for (const change of [f=>f.row.to='new',f=>f.owner.equipped.weapon='other',
    f=>f.row.slot='jewel',f=>f.row.ability=true,f=>f.row.losesOwn=true,f=>f.items[0].locked=true,
    f=>f.items[1].quality=7,f=>f.screen.chosen.clear(),f=>f.screen.root.contains=()=>false,
    f=>f.row.node.dataset.unit='y',f=>f.context.support.pop(),f=>f.request.bestUnits.push('x'),
    f=>f.gains[1]=NaN,f=>f.gains[2]=.015,f=>f.gains[1]=-.01]) {
    const f=fixture();
    change(f);
    assert.deepEqual(f.run().omitted,[]);
    assert.deepEqual(f.calls,[['equip',[]]]);
  }
});

test('do not submit anything across a takeover or a changing recommendation list',()=>{
  for (const diff of [{focused:true},{paused:true},{epoch:6},{mode:'challenge'},{view:'gear'},{bestUnits:['y']}]) {
    const f=fixture();
    Object.assign(f.snapshot,diff);
    assert.equal(f.run().success,false);
    assert.equal(f.calls.length,0);
  }
});

test('preserve only an exact single-slot measured reversal while the review is fresh',()=>{
  for (const edit of ['none','later','new','pair','different slot']) {
    const f=fixture();
    f.row.slot=f.pair.slot='jewel';
    f.owner.equipped={jewel:'a'};
    for (const item of f.items) item.slot='jewel';
    f.pair.retention=[.015,.016];
    f.pair.expires=Date.now()+(edit==='later'?-1:60000);
    if (edit==='new') f.row.to='new';
    if (edit==='pair') f.request.bestUnits.push('x');
    if (edit==='different slot') f.row.slot='weapon';
    const result=f.run();
    assert.deepEqual(result.omitted,edit==='none'?['x']:[]);
    assert.equal(result.action,'equip');
  }
});
test('a native one-row mean needs matching raw moments and each subset must be averaged again',()=>{
  const exercise=(fault,values=Array(14).fill(-4).concat(Array(14).fill(6)))=>{
    const f=fixture(),{pair,row,request,control,screen,state,context}=f;
    pair.repeated=true;
    const moments=values.map(x=>[x]);
    const mean=xs=>[[xs.reduce((sum,[value])=>sum+value,0)/xs.length]];
    context.support=mean(moments);
    if (fault==='mismatch') context.support[0][0]++;
    if (fault==='short') moments.pop();
    if (fault==='invalid') moments[27]=null;
    const seen=[];
    const received={of(id){assert.equal(id,'x');return moments;}};
    const result=checkedRecommendation.call(control,request,[pair],screen,state,()=>context,
      (equipment,units,place)=>{
        const {support,supportRate}=place();
        assert.equal(supportRate,2);
        assert.equal(support.length,1);
        const gain=support[0][0]/100;
        seen.push(gain);
        return [{...row,gain}];
      },fault==='missing'?undefined:received,fault==='no mean'?undefined:mean);
    return {seen,result};
  };
  for(const fault of ['mismatch','short','missing','no mean','invalid']) {
    const {seen,result}=exercise(fault);
    assert.deepEqual(seen,[]);
    assert.deepEqual(result.omitted,[]);
  }
  const mixed=exercise();
  assert.deepEqual(mixed.seen,[.01,-.04,.06]);
  assert.equal(mixed.result.checks[0].moments,28);
  assert.deepEqual(mixed.result.omitted,['x']);
  const stable=exercise(null,Array(14).fill(2).concat(Array(14).fill(6)));
  assert.deepEqual(stable.seen,[.04,.02,.06,.02,.02,.06,.06]);
  assert.deepEqual(stable.result.omitted,[]);
});

test('only a repeated plain Q6 weapon pair with a reproduced native gain can be held',()=>{
  const make=()=>{
    const f=fixture();
    for(const item of f.items) Object.assign(item,{quality:6,firstSpecial:false,extraSpecialEffects:[]});
    f.pair.repeated=true;
    f.row.gain=f.gains[0];
    return f;
  };
  const held=make().run();
  assert.deepEqual(held.omitted,['x']);
  assert.equal(held.checks[0].quality,6);
  const stable=make();
  stable.gains[2]=.03;
  assert.deepEqual(stable.run().omitted,[]);
  for(const edit of [f=>delete f.pair.repeated,f=>f.items[1].quality=5,f=>f.items[0].signature=0,
    f=>f.items[1].specialEffect='echo',f=>f.items[1].extraSpecialEffects.push('echo'),
    f=>f.items[0].firstSpecial=true,f=>f.items[0].secondSpecialEffect='heavy',
    f=>f.items[1].reforge={},f=>f.items[0].locked=true,f=>f.owner.pending={},
    f=>f.items.push({...f.items[1]}),f=>f.row.ability=true,f=>f.row.gain=.011,
    f=>f.row.losesOwn=true,f=>f.row.to='new',f=>f.request.bestUnits.push('x')]){
    const f=make();
    edit(f);
    const r=f.run();
    assert.deepEqual(r.checks,[]);
    assert.deepEqual(r.omitted,[]);
  }
});

test('only a repeated pair uses seven-sample blocks to detect hidden disagreement',()=>{
  for (const [blocks,hold] of [
    [[.06,-.004,.03,-.002],true],
    [[.05,-.02,.01,.04],true],
    [[.02,-.001,.01,.04],false],
    [[.01,.02,.01,.04],false],
    [[.01,.02,.01,NaN],false]
  ]) {
    const f=fixture();
    f.pair.repeated=true;
    f.gains.splice(0,3,.015,.01,.02);
    f.blocks.push(...blocks);
    const r=f.run();
    assert.equal(r.checks[0].hold,hold);
    assert.deepEqual(r.omitted,hold?['x']:[]);
    assert.equal(r.checks[0].blocks?.length,Number.isFinite(blocks[3])?4:undefined);
    assert.equal(f.context.support.length,28);
  }
});

test('only a repeated exact reversal can be held on two disjoint support windows priced with current stats',()=>{
  const moments=tag=>Array.from({length:28},()=>[{type:tag,value:1}]);
  function twoWindows(edit=()=>{},pooled=-.01) {
    const f=fixture();
    const {control,request,pair,row,screen,state,owner,context,snapshot}=f;
    snapshot.formation='one';
    state.traitClockMs=1000;
    const first=context.support=moments('first');
    const run=()=>checkedRecommendation.call(control,request,[pair],screen,state,()=>context,
      (_equipment,[unit],place)=>{
        const {support,supportRate}=place();
        const old=support[0]===first[0] && pair.to==='a';
        if (old) assert.equal(unit.constellation,3);
        if (support.length===56) {
          assert.equal(supportRate,3);
          assert.equal(support[28][0].type,'second');
        }
        return [{...row,gain:support.length===56?pooled:old?-.04:.02}];
      });
    assert.ok(run().success);
    assert.equal(control.weaponWindows.size,1);
    control.weaponWindows.get('x').at-=300000;
    Object.assign(pair,{from:'b',to:'a',repeated:true});
    Object.assign(row,pair);
    owner.equipped.weapon='b';
    state.units.x.constellation++;
    state.traitClockMs+=28*4300;
    Object.assign(context,{support:moments('second'),supportRate:4});
    edit(f,first);
    const result=run();
    assert.equal(context.support.length,28);
    assert.equal(context.supportRate,4);
    return result;
  }
  for (const gain of [-.01,0,.001]) {
    const x=twoWindows(undefined,gain);
    assert.equal(x.checks[0].prior,-.04);
    assert.equal(x.checks[0].pooled,gain);
    assert.deepEqual(x.omitted,gain<=0?['x']:[]);
  }
  for (const edit of [
    f=>f.state.traitClockMs--,f=>f.snapshot.formation='changed',f=>f.owner.equipped.jewel='other',
    f=>f.pair.repeated=false,f=>f.snapshot.epoch=f.request.epoch=6,
    (f,first)=>f.context.support[27]=first[5],
    f=>f.control.weaponWindows.get('x').at-=1800001,
    f=>f.control.weaponWindows.get('x').from='other',
    f=>f.control.weaponWindows.clear()
  ]) {
    const x=twoWindows(edit);
    assert.deepEqual(x.omitted,[]);
    assert.equal(x.checks[0].pooled,undefined);
  }
});
