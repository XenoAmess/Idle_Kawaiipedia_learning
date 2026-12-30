import test from 'node:test';
import assert from 'node:assert/strict';
import {bagStep,bagWindow} from '../bag-plan.mjs';
import {BagWatch,observationSlot,urgentBag} from '../bag-watch.mjs';
import {bagPlan,auditBag} from '../bag-audit.mjs';

function example(n=224) {
  const list=Array.from({length:n},(_,i)=>({instanceId:String(i),slot:'weapon',quality:4,ownerUnitId:'a',
    baseType:'haste',source:'battle',createdAt:i,score:i}));
  const owner={items:list.slice(0,192),inbox:list.slice(192),sets:[null],equipped:{weapon:'111'},suspended:16};
  const all=({byUnit},id)=>byUnit[id]?[...byUnit[id].items,...byUnit[id].inbox]:[];
  const e={
    getEquipmentItems:all,createEquipmentState:()=>({byUnit:{},ledger:{mana:0,salvaged:0}}),
    equipmentFreeSpace:(s,id)=>Math.max(0,224-all(s,id).length),
    equipmentDominates:(a,b)=>a.score>=b.score,
    bulkSalvageCandidates:(s,[id])=>all(s,id).map(item=>({item})),
    salvageEquipment(s,id,ids){
      const kept=all(s,id).filter(i=>!ids.includes(i.instanceId));
      Object.assign(s.byUnit[id],{items:kept.slice(0,192),inbox:kept.slice(192)});
      return {ids,count:ids.length,mana:ids.length*5,crystals:0};
    }
  };
  return {owner,e};
}

test('rehearsal drains an overflowing inbox without changing originals, each witness survives',()=>{
  for (const n of [220,224,225]) {
    const {owner,e}=example(n),before=structuredClone(owner);
    const plan=bagPlan(e,'a',owner),report=auditBag(e,'a',owner);
    assert.equal(report.simulated,n-192);
    assert.equal(report.freeAfter,32);
    assert.ok(plan.witnesses.every(k=>!plan.ids.includes(k)));
    assert.deepEqual(before,owner);
  }
});

test('reject protected, special, saved, unidentified and non-strict alternatives',()=>{
  const {owner,e}=example();
  const exclusions=[{locked:true},{quality:5},{quality:6},{legacy:true},{reforge:{}},
    {signature:0},{specialEffect:'x'},{secondSpecialEffect:'x'},{extraSpecialEffects:['x']},
    {firstSpecial:true},{source:'reel'},{baseType:'other'},{slot:'jewel'},{score:223}];
  exclusions.forEach((diff,i)=>Object.assign(owner.items[i],diff));
  owner.sets=[null,{weapon:'14',jewel:'15'}];
  owner.equipped.weapon='16';
  const plan=bagPlan(e,'a',owner);
  assert.ok(plan.ids.every(k=>Number(k)>16));
  assert.equal(plan.ids.length,32);
  const other=example(219);
  assert.equal(bagPlan(e,'a',other.owner),undefined);
  for (const diff of [{pending:{}},{sets:null},{items:[...owner.items,owner.items[0]]}])
    assert.equal(bagPlan(e,'a',{...owner,...diff}),undefined);
  for (const diff of [{reforge:{pending:true}},{autoSalvage:true},{ownerUnitId:'other'}]) {
    const {e,owner}=example();
    Object.assign(owner.items[0],diff);
    assert.equal(bagPlan(e,'a',owner),undefined);
  }
});

test('stop a rehearsal if an unrelated item or a saved set changes',()=>{
  const {e,owner}=example(),salvage=e.salvageEquipment;
  e.salvageEquipment=(s,id,ids)=>{
    const receipt=salvage(s,id,ids);
    s.byUnit[id].sets=[];
    return receipt;
  };
  assert.throws(()=>auditBag(e,'a',owner),/Unexpected bag/);
  assert.deepEqual(owner.sets,[null]);
});

function setup() {
  const {owner,e}=example();
  const s={epoch:1,endTick:85,fever:{charge:15},view:'home',mode:'normal',phase:'result',resultLeft:7,
    invites:[],collection:{starId:'a',huntIds:['a']}};
  const state={units:{a:{id:'a',name:'A',constellation:4,mana:2}},
    equipment:{ledger:{mana:10,salvaged:5},reforgeCrystals:6,byUnit:{a:owner}}};
  const salvage=e.salvageEquipment;
  const calls=[],journal=[],events=[];
  Object.assign(e,{
    MAX_LEVEL:999,getManaRequirement:()=>200,collectionManaAmount:m=>m*1.5,
    salvageEquipment(eq,id,ids){
      const r=salvage(eq,id,ids);
      eq.ledger.mana+=r.mana;
      eq.ledger.salvaged+=r.count;
      if (eq===state.equipment) calls.push('live');
      return r;
    },
    addMana(u,m){
      calls.push('credit');
      u.mana+=m*1.5;
      if (u.mana>=200) {u.mana-=200; u.constellation++;}
    },
    onChange(){calls.push('change');},
    async save(){calls.push('save');return true;}
  });
  const api={bagStep:req=>bagStep.call({snapshot:()=>s},state,e,req,bagPlan,bagWindow)};
  const save=v=>journal.push(structuredClone(v));
  const watch=new BagWatch({},save);
  const poll=(trials=[],controller=watch,steady=false)=>controller.poll(api,s,1e6,trials,v=>events.push(v),()=>false,steady);
  return {s,state,owner,e,api,watch,save,poll,calls,journal,events};
}

test('one live removal after rehearsal, across a mana level, verifies and clears the intent',async()=>{
  const {state,poll,calls,journal,events}=setup();
  assert.ok(await poll());
  assert.equal(journal[0].pending.commit.ids.length,32);
  assert.deepEqual(calls,['live','credit','change','save']);
  assert.equal(events[0].verified,true);
  assert.equal(journal[1].last.freeAfter,32);
  assert.equal(journal[1].pending,undefined);
  assert.equal(state.units.a.constellation,5);
  assert.equal(state.units.a.mana,42);
  assert.equal(state.equipment.ledger.mana,170);
  assert.equal(await poll(),false);
});

test('abort when control, equipment protection or the settlement changes after planning',async()=>{
  for (const change of [({s})=>s.focused=true,({s})=>s.paused=true,({s})=>s.epoch++,
      ({s})=>s.endTick++,({s})=>s.resultLeft=2,({s})=>s.fever.ready=true,
      ({owner})=>owner.sets.push({weapon:'0'}),({owner})=>owner.items[0].locked=true,
      ({owner})=>owner.inbox.pop(),({owner})=>owner.items[0].specialEffect={id:5}]) {
    const t=setup(),step=t.api.bagStep;
    t.api.bagStep=req=>{if(req.commit) change(t);return step(req);};
    assert.equal(await t.poll(),false);
    assert.deepEqual(t.calls,[]);
    assert.equal(t.journal.at(-1).pending,undefined);
  }
  for (const status of ['active','pending']) {
    const t=setup();
    assert.equal(await t.poll([{status,change:{unitId:'a'}}]),false);
    assert.deepEqual(t.calls,[]);
  }
});

test('an ambiguous or mismatched receipt never retries after a restart',async()=>{
  for (const mode of ['offline','wrong-credit','timeout','saved-set']) {
    const t=setup();
    t.e.save=async()=>{
      if(mode==='timeout') throw Error('Timeout');
      if(mode==='saved-set') t.owner.sets=[];
      if(mode==='wrong-credit') t.state.units.a.mana++;
      return mode!=='offline';
    };
    if (mode==='timeout') await assert.rejects(()=>t.poll(),/Timeout/);
    else {
      assert.ok(await t.poll());
      assert.equal(t.events.at(-1).verified,false);
    }
    assert.ok(t.journal.at(-1).pending);
    assert.equal(await t.poll([],new BagWatch(t.journal.at(-1),t.save)),false);
    assert.equal(t.events.at(-1).event,'bag-unconfirmed');
    assert.equal(t.calls.filter(c=>c==='live').length,1);
  }
});

test('only admit intact post-dose observations without a next level or change in build',async()=>{
  const s={epoch:5,endTick:510,ranks:{a:42},formation:'f',progress:'p',equipped:'e'};
  const study={...s,id:'a',rank:42,lastTick:510,endTick:410,after:[{}]};
  assert.equal(observationSlot(s,study),true);
  for (const patch of [{after:[]},{after:[1,2,3]},{lastTick:410},{endTick:510},{epoch:4},
      {rank:41},{formation:'x'},{progress:'x'},{equipped:'x'}]) {
    assert.equal(observationSlot(s,{...study,...patch}),false);
  }
  const up=setup();
  assert.equal(await up.poll([],up.watch,true),false);
  assert.deepEqual(up.calls,[]);
  assert.deepEqual(up.journal,[]);
  for (const changed of [false,true]) {
    const t=setup();
    t.e.collectionManaAmount=m=>m;
    t.e.addMana=(u,m)=>u.mana+=m;
    t.api.bagStep=req=>bagStep.call({snapshot:()=>({...t.s})},t.state,t.e,req,bagPlan,bagWindow);
    if (changed) t.e.onChange=()=>t.s.progress='changed';
    assert.equal(await t.poll([],t.watch,true),true);
    assert.equal(t.events[0].verified,!changed);
    assert.equal(t.events[0].steady,true);
    assert.equal(!!t.journal.at(-1).pending,changed);
    assert.equal(t.state.units.a.constellation,4);
  }
});

test('keep a renewed Q6 trial and its rollback item through repeated bag pressure',async()=>{
  const change={unitId:'a',slot:'weapon',quality:6,from:'110',to:'111'};
  for (const fault of ['wrong quality','missing old','new lock on plan','changed slot',null]) {
    const t=setup();
    t.s.worn={a:{weapon:'111'}};
    t.owner.items[110].quality=t.owner.items[111].quality=6;
    const step=t.api.bagStep;
    t.api.bagStep=req=>{
      if (req.commit && fault==='wrong quality') t.owner.items[110].quality=4;
      if (req.commit && fault==='missing old') t.owner.items[110].instanceId='missing';
      if (req.commit && fault==='changed slot') t.owner.equipped.weapon='110';
      if (req.commit && fault==='new lock on plan') t.owner.items[0].locked=true;
      return step(req);
    };
    const ok=await t.poll([{status:'active',change}]);
    assert.equal(ok,!fault);
    if (fault) assert.deepEqual(t.calls,[]);
    else {
      assert.equal(t.events[0].freeAfter,32);
      assert.equal(t.events[0].verified,true);
      for (const k of ['110','111']) assert.ok(t.owner.items.some(i=>i.instanceId===k));
    }
  }
});

test('recheck a near-full bag on the next settlement without clearing early',async()=>{
  const t=setup();
  t.owner.inbox.splice(-5);
  assert.equal(await t.poll(),false);
  assert.equal(t.watch.next,1e6+16000);
  assert.deepEqual(t.calls,[]);
  assert.deepEqual(t.journal,[]);
});

test('prioritize the current target near capacity, never an idle unit or uncertain count',()=>{
  const {s}=setup();
  s.collection={starId:'b',huntIds:['a','b'],bags:{a:{free:4},b:{free:0},c:{free:0}}};
  assert.equal(urgentBag(s),'b');
  s.collection.bags.b.free=5;
  assert.equal(urgentBag(s),'a');
  for(const patch of [{focused:true},{paused:true},{resultLeft:6.9},{phase:'battle'},{invites:[1]},
      {fever:{ready:true,charge:1800}},{fever:{running:true,charge:0}}]) assert.equal(urgentBag({...s,...patch}),undefined);
  for(const n of [5,-1,undefined,3.2,'0']){
    s.collection.bags.a.free=n;
    assert.equal(urgentBag(s),undefined);
  }
});

test('priority skips only the idle scan interval and rechecks both the bag and the current target',async()=>{
  for (const fault of ['study','new target','new space','stopped','backoff','pending',null]) {
    const t=setup(),{watch,s}=t;
    s.collection.bags={a:{free:0}};
    watch.next=2e6;
    if(fault==='backoff')watch.backoff.set('a',{until:2e6});
    const step=t.api.bagStep;
    t.api.bagStep=req=>{
      assert.equal(req.target,'a');
      if(req.commit && fault==='new target')s.collection={starId:'b',huntIds:['b']};
      if(req.commit && fault==='new space')t.owner.inbox.splice(-5);
      return step(req);
    };
    const run=()=>watch.poll(t.api,s,1e6,fault==='pending'?[{status:'pending'}]:[],
      v=>t.events.push(v),()=>fault==='stopped',fault==='study','a');
    assert.equal(await run(),!fault);
    assert.equal(await run(),false);
    assert.equal(t.calls.filter(c=>c==='live').length,fault?0:1);
    if(!fault){
      assert.equal(t.events[0].priority,true);
      assert.equal(t.events[0].verified,true);
      assert.equal(t.events[0].freeAfter,32);
    }
  }
});

test('a priority hunt cleanup can coexist with detached pricing only at a stable level',async()=>{
  for (const fault of ['level','target','takeover',null]) {
    const t=setup(),{watch,s}=t;
    s.collection={huntIds:['a'],bags:{a:{free:2}}};
    t.owner.inbox.splice(-2);
    if (fault!=='level') {
      t.e.collectionManaAmount=m=>m;
      t.e.addMana=(u,m)=>u.mana+=m;
    }
    const step=t.api.bagStep;
    t.api.bagStep=req=>{
      if (req.commit && fault==='target') s.collection.huntIds=['b'];
      if (req.commit && fault==='takeover') s.focused=true;
      return step(req);
    };
    watch.next=2e6;
    const target=watch.urgentTarget(s,1e6);
    assert.equal(target,'a');
    const changed=await watch.poll(t.api,s,1e6,[],v=>t.events.push(v),()=>false,true,target);
    assert.equal(changed,!fault);
    assert.equal(t.state.units.a.constellation,4);
    if (fault) assert.deepEqual(t.calls,[]);
    else {
      const [receipt]=t.events;
      assert.ok(receipt.priority && receipt.steady && receipt.saved && receipt.verified);
      assert.equal(receipt.count,30);
      assert.equal(receipt.freeAfter,32);
    }
  }
});

test('target inventory counts never produce a removal plan, including under pressure',()=>{
  for(const n of [198,220,224,225]){
    const {owner,e}=example(n);
    owner.items[0].quality=5;
    owner.items[1].locked=true;
    owner.items[2].specialEffect='protected';
    owner.items[3].score=500;
    owner.sets=[{weapon:'4'}];
    const source=structuredClone(owner);
    const summary=bagPlan(e,'a',owner,true);
    assert.deepEqual(summary,{used:n,free:Math.max(224-n,0),high:1,protectedOrOther:4,single:0,coveredSingle:0,
      ordinary:n-5,covered:n-6,uncovered:1,ordinaryQ5:1,coveredQ5:0,spaceUpperBound:218});
    assert.equal(summary.ids,undefined);
    assert.equal(summary.witnesses,undefined);
    if(n===198){
      assert.equal(bagPlan(e,'a',owner),undefined);
      assert.equal(bagPlan(e,'a',owner,'true'),undefined);
    }else assert.equal(bagPlan(e,'a',owner).eligible,summary.covered);
    assert.deepEqual(owner,source);
    assert.equal(bagPlan(e,'a',{...owner,pending:true},true),undefined);
  }
});

test('a partial batch leaves free space below 32 when every other loose piece is unique',()=>{
  const {e,owner}=example(220);
  for(const item of e.getEquipmentItems({byUnit:{a:owner}},'a')){
    if(item.score>=23)item.baseType='unique'+item.instanceId;
  }
  const report=bagPlan(e,'a',owner,true);
  assert.equal(report.covered,22);
  assert.equal(report.spaceUpperBound,26);
  const result=auditBag(e,'a',owner);
  assert.equal(result.simulated,22);
  assert.equal(result.freeAfter,26);
});

test('a protected star gives the next settlement to another tracked bag under pressure',async()=>{
  const t=setup(),{s,watch}=t;
  s.collection={starId:'b',huntIds:['b','a'],bags:{a:{free:0},b:{free:0}}};
  const step=t.api.bagStep,offers=[];
  t.api.bagStep=req=>{
    if(!req.commit)offers.push(req.target);
    if(req.target==='b')return {blocked:true,id:'b',name:'B'};
    assert.equal(req.target,'a');
    assert.ok(req.skip.includes('b'));
    return step(req);
  };
  const run=now=>watch.poll(t.api,s,now,[],v=>t.events.push(v),()=>false,false,watch.urgentTarget(s,now));
  assert.equal(await run(1e6),false);
  assert.equal(watch.urgentTarget(s,1e6+100),undefined);
  assert.deepEqual(t.calls,[]);
  s.endTick+=100;
  assert.equal(watch.urgentTarget(s,1e6+20000),'a');
  assert.equal(await run(1e6+20000),true);
  assert.deepEqual(offers,['b','a']);
  assert.equal(t.events.at(-1).verified,true);
  assert.equal(t.events.at(-1).freeAfter,32);
  assert.equal(t.calls.filter(x=>x==='live').length,1);
  s.endTick+=100;
  s.collection.bags.a.free=32;
  assert.equal(watch.urgentTarget(s,1e6+299999),undefined);
  assert.equal(watch.urgentTarget(s,1e6+300000),'b');
});

test('a new drop reopens only a negative bag scan and still requires a fresh rehearsal',async()=>{
  const {watch,s,api,calls,events,owner}=setup();
  s.collection.bags={a:{free:4}};
  const next=api.bagStep;
  let scans=0;
  api.bagStep=req=>{
    if (!req.commit && ++scans===1) return {blocked:true,id:'a',name:'A'};
    return next(req);
  };
  const run=at=>watch.poll(api,s,at,[],e=>events.push(e),()=>false,false,watch.urgentTarget(s,at));
  assert.equal(await run(1e6),false);
  assert.equal(events[0].free,4);
  assert.deepEqual(calls,[]);
  s.endTick+=100;
  for (const free of [4,undefined,-1,'2',2.5]) {
    s.collection.bags.a.free=free;
    assert.equal(watch.urgentTarget(s,1020000),undefined);
  }
  owner.inbox.splice(-2);
  s.collection.bags.a.free=2;
  assert.equal(await run(1020000),true);
  assert.equal(scans,2);
  assert.ok(events[1].verified && events[1].saved);
  assert.equal(events[1].count,30);
  s.endTick+=100;
  s.collection.bags.a.free=0;
  assert.equal(watch.urgentTarget(s,1040000),undefined);
  assert.equal(watch.urgentTarget(s,1080000),'a');
});

test('skip multiple cooling or unverified targets but retain trial, manual and pending guards',async()=>{
  const {watch,s,api,calls}=setup();
  s.collection={starId:'b',huntIds:['b','c','a'],bags:{a:{free:0},b:{free:1},c:{free:2}}};
  watch.backoff.set('b',{until:2e6});
  const trials=[{status:'active',change:{quality:6,unitId:'c',slot:'weapon',from:'x',to:'y'}}];
  assert.equal(watch.urgentTarget(s,1e6,trials),'a');
  for(const patch of [{paused:true},{focused:true},{phase:'battle'},{resultLeft:6.9}])
    assert.equal(watch.urgentTarget({...s,...patch},1e6,trials),undefined);
  assert.equal(watch.urgentTarget(s,1e6,[...trials,{status:'pending'}]),undefined);
  s.worn={c:{weapon:'y'}};
  assert.equal(watch.urgentTarget(s,1e6,trials),'c');
  assert.equal(await watch.poll(api,s,1e6,trials,()=>{},()=>false,false,'a'),false);
  assert.deepEqual(calls,[]);
});

test('ordinary Q5 fills only the gap after Q1–4 even when a lower witness is itself replaced',async()=>{
  for(const low of [0,4,31,32,50]) {
    const t=setup(),{owner,e}=t;
    const all=e.getEquipmentItems(t.state.equipment,'a');
    all.forEach((v,i)=>v.quality=i<low?4:5);
    const plan=bagPlan(e,'a',owner),before=structuredClone(owner);
    const copy=auditBag(e,'a',owner);
    assert.deepEqual(before,owner);
    assert.equal(plan.coveredLow,low);
    assert.equal(copy.q5,Math.max(0,32-low));
    assert.equal(copy.freeAfter,32);
    assert.deepEqual(plan.ids,all.slice(0,32).map(v=>v.instanceId));
    assert.ok(plan.witnesses.every(id=>Number(id)>=32));
    assert.equal(await t.poll(),true);
    assert.equal(t.calls.filter(k=>k==='live').length,1);
    assert.equal(t.events[0].q5,copy.q5);
    assert.equal(t.events[0].highest,low>=32?4:5);
    assert.equal(t.events[0].verified,true);
    assert.equal(t.journal.at(-1).pending,undefined);
  }
});

test('a partial Q5 fallback protects special and saved gear, ties and all Q6',async()=>{
  const t=setup(),{owner,e}=t;
  const all=e.getEquipmentItems(t.state.equipment,'a');
  all.forEach((v,i)=>{v.quality=5;if(i>=20)v.baseType='sole-'+i;});
  const protectedItems=[{locked:true},{quality:6},{legacy:true},{reforge:{}},{signature:0},
    {specialEffect:'x'},{secondSpecialEffect:'x'},{extraSpecialEffects:['x']},
    {firstSpecial:true},{source:'reel'},{score:19},{slot:'jewel'}];
  protectedItems.forEach((diff,i)=>Object.assign(all[i],diff));
  owner.sets=[{weapon:'12',jewel:'13'}];
  owner.equipped.weapon='14';
  const plan=bagPlan(e,'a',owner);
  assert.deepEqual(plan.ids,['15','16','17','18']);
  assert.equal(plan.q5,4);
  assert.equal(await t.poll(),true);
  assert.equal(t.events[0].q5,4);
  assert.equal(t.events[0].verified,true);
  assert.equal(t.events[0].freeAfter,4);
});

test('cancel Q5 if a new low tier becomes available, protection changes or the proposal lies',async()=>{
  for(const fault of ['new low','lock','retained','highest','count','quality','tier order','crystals']) {
    const t=setup(),{e,owner,api}=t;
    const all=e.getEquipmentItems(t.state.equipment,'a');
    all.forEach(i=>i.quality=5);
    const step=api.bagStep;
    api.bagStep=async req=>{
      if(req.commit && fault==='new low') all[50].quality=3;
      if(req.commit && fault==='lock') all[2].locked=true;
      const offer=await step(req);
      if(fault==='highest') offer.summary.highest=6;
      if(fault==='count') offer.summary.q5--;
      if(fault==='retained') offer.plan.witnesses[0]=offer.plan.ids[1];
      return offer;
    };
    if(fault==='quality' || fault==='tier order'){
      if(fault==='tier order') all[0].quality=4;
      api.bagStep=req=>bagStep.call({snapshot:()=>t.s},t.state,e,req,(...args)=>{
        const plan=bagPlan(...args);
        if(fault==='quality')all[0].quality=6;
        else plan.ids.reverse();
        return plan;
      },bagWindow);
    }
    if(fault==='crystals'){
      const salvage=e.salvageEquipment;
      e.salvageEquipment=(...args)=>({...salvage(...args),crystals:1});
    }
    if(['new low','lock'].includes(fault)) assert.equal(await t.poll(),false);
    else await assert.rejects(t.poll(),/bag/);
    assert.deepEqual(t.calls,[]);
  }
});

function specialBag() {
  const t=setup(),list=t.e.getEquipmentItems(t.state.equipment,'a');
  for (const [i,item] of list.entries()) Object.assign(item,{
    quality:i<26?3:4,specialEffect:'rally',firstSpecial:false,
    effectParameters:{value:.58,target:null},secondSpecialEffect:null,secondEffectParameters:{},
    extraSpecialEffects:[],baseRoll:{stat:'attack',value:10+i},
    affixes:[{stat:'attack',value:5},{stat:'speed',value:3},{stat:'attack',value:2}]
  });
  return {...t,list};
}

test('clear only the last shortfall from single effects after ordinary Q1–4 and ordinary Q5',async()=>{
  for (const [low,high] of [[0,0],[0,3],[5,10],[3,29],[35,4]]) {
    const t=specialBag(),{owner,e,list}=t;
    for (const [i,x] of list.slice(120,120+low+high+1).entries())
      Object.assign(x,{specialEffect:null,effectParameters:{},quality:i<low?4:5});
    const before=structuredClone(owner),plan=bagPlan(e,'a',owner),report=bagPlan(e,'a',owner,true);
    const selected=plan.ids.map(k=>list[Number(k)]);
    const count=Math.max(0,32-low-high);
    assert.equal(plan.singleCount,count);
    assert.equal(plan.q5,Math.min(32-Math.min(low,32),high));
    assert.equal(selected.filter(i=>i.specialEffect).length,count);
    assert.ok(selected.slice(32-count).every(i=>i.specialEffect==='rally' && i.quality<=4));
    assert.equal(report.coveredSingle,plan.coveredSingle);
    assert.equal(report.ids,undefined);
    assert.equal(auditBag(e,'a',owner).freeAfter,32);
    assert.deepEqual(before,owner);
    assert.equal(await t.poll(),true);
    assert.equal(t.events[0].singleCount,count);
    assert.equal(t.events[0].verified,true);
    assert.equal(t.calls.filter(k=>k==='live').length,1);
    for (const [i,k] of plan.witnesses.entries()) {
      const better=owner.items.find(x=>x.instanceId===k);
      assert.ok(better && better.score>selected[i].score);
      assert.equal(better.specialEffect,selected[i].specialEffect);
    }
  }
});

test('same special, same target and a strict per-roll improvement are mandatory',()=>{
  const t=specialBag(),{list,owner,e}=t;
  for (const item of list.slice(2)) item.baseType='unique-'+item.instanceId;
  const [a,b]=list;
  b.affixes.reverse();
  const removal=()=>bagPlan(e,'a',owner).ids;
  assert.deepEqual(removal(),['0']);
  for(const [i,patch] of [
    [0,{firstSpecial:true}],[0,{locked:true}],[0,{signature:0}],[0,{reforge:{}}],[0,{quality:5}],
    [0,{secondSpecialEffect:'heavy'}],[0,{extraSpecialEffects:['heavy']}],[0,{secondEffectParameters:{value:1}}],
    [0,{source:'reel'}],[0,{effectParameters:{target:'down',value:.58}}],
    [0,{effectParameters:{value:.52,duration:1}}],[0,{specialEffect:'unknown'}],
    [1,{specialEffect:'heavy'}],[1,{secondSpecialEffect:'heavy'}],[1,{effectParameters:{value:.57}}],
    [1,{slot:'jewel'}],[1,{baseRoll:{stat:'speed',value:20}}],[1,{score:0}],
    [1,{affixes:[{stat:'attack',value:1},{stat:'attack',value:8},{stat:'speed',value:3}]}],
    [1,{baseRoll:{stat:'attack',value:10}}],[1,{baseRoll:{stat:'attack',value:9}}],
    [1,{affixes:[]}],[1,{effectParameters:{value:Infinity}}]
  ]) {
    const old=structuredClone(list[i]);
    Object.assign(list[i],patch);
    assert.deepEqual(removal(),[],JSON.stringify(patch));
    Object.assign(list[i],old);
    for(const k of Object.keys(patch)) if(!Object.hasOwn(old,k)) delete list[i][k];
  }
  b.baseRoll.value=a.baseRoll.value;
  b.effectParameters={value:.59};
  assert.deepEqual(removal(),['0']);
  owner.sets=[{weapon:'0'}];
  assert.deepEqual(removal(),[]);
});

test('cancel a single-effect proposal on a changed tier, lock, target, witness or count',async()=>{
  for(const change of ['lock','target','first','multi','quality','witness','ordinary','count','tier']) {
    const t=specialBag(),{api,list}=t;
    const step=api.bagStep;
    api.bagStep=async req=>{
      if (req.commit) {
        if (change==='lock') list[0].locked=true;
        if (change==='target') list[0].effectParameters.target='right';
        if (change==='first') list[0].firstSpecial=true;
        if (change==='multi') list[0].extraSpecialEffects.push('echo');
        if (change==='quality') list[0].quality=5;
        if (change==='witness') list[32].effectParameters.value=.55;
        if (change==='ordinary') for(const x of list.slice(-2)) x.specialEffect=null;
      }
      const offer=await step(req);
      if (change==='count') offer.summary.singleCount--;
      if (change==='tier') offer.plan.coveredQ5=1;
      return offer;
    };
    if (['count','tier'].includes(change)) await assert.rejects(t.poll(),/bag plan/);
    else assert.equal(await t.poll(),false,change);
    assert.deepEqual(t.calls,[]);
  }
});

test('only urgent tracked bags get a late pre-fever window, checked again on commit',async()=>{
  for (const fault of ['threshold','ready','focus','missing','switched',null]) {
    const t=setup(),{watch,s}=t;
    s.fever.charge=1785;
    s.collection.bags={a:{free:1}};
    t.owner.inbox.splice(-1);
    assert.equal(urgentBag(s),'a');
    assert.equal(bagWindow(s),false);
    assert.equal(bagWindow(s,'other'),false);
    assert.equal(bagWindow({...s,fever:{charge:1788}},'a'),false);
    const step=t.api.bagStep;
    t.api.bagStep=req=>{
      if (req.commit) {
        if (fault==='threshold') s.fever.charge=1788;
        if (fault==='ready') s.fever.ready=true;
        if (fault==='focus') s.focused=true;
        if (fault==='missing') delete s.collection.bags;
        if (fault==='switched') s.collection={starId:'b',huntIds:['b'],bags:s.collection.bags};
      }
      return step(req);
    };
    const ok=await watch.poll(t.api,s,1e6,[],e=>t.events.push(e),()=>false,false,'a');
    assert.equal(ok,!fault);
    assert.equal(t.calls.filter(c=>c==='live').length,fault?0:1);
  }
});

function extraPair(effect=false) {
  const t=specialBag(),[b,a]=t.list;
  for (const item of t.list.slice(2)) item.baseType='other-'+item.instanceId;
  b.affixes=[{stat:'speed',value:3},{stat:'attack',value:1}];
  a.affixes=[{stat:'attack',value:1},{stat:'critRate',value:5},{stat:'speed',value:3}];
  if (!effect) for (const item of [a,b])
    Object.assign(item,{quality:5,specialEffect:null,effectParameters:{value:0,target:null}});
  t.e.equipmentDominates=(x,y)=>x.affixes.length===y.affixes.length && x.score>=y.score;
  return {...t,a,b};
}

test('keep a strict projected replacement for ordinary Q5 and single-effect Q4, even after native save',async()=>{
  for (const effect of [false,true]) {
    const {a,b,e,owner,poll,events}=extraPair(effect);
    if (effect) a.quality=b.quality=4;
    const plan=Function('return ('+bagPlan.toString()+')')()(e,'a',owner);
    assert.deepEqual(plan.ids,['0']);
    assert.deepEqual(plan.witnesses,['1']);
    assert.equal(plan.extraCount,1);
    assert.equal(e.equipmentDominates(a,b),false);
    assert.equal(await poll(),true);
    assert.equal(events[0].extraCount,1);
    assert.ok(events[0].verified);
    assert.ok(owner.items.includes(a));
    assert.equal(a.affixes.length,3);
  }
});

test('an extra affix cannot buy a lower roll, create a tie-break or change the protected family',()=>{
  for (const effect of [false,true]) for (const change of [
    (a,b)=>a.baseRoll.value=b.baseRoll.value,
    (a,b)=>{a.baseRoll.value=b.baseRoll.value;a.affixes[1].stat='attack'},
    a=>a.affixes[2].value--,a=>a.baseRoll.value=9,a=>a.baseRoll.stat='speed',
    a=>a.affixes[1].value=0,a=>a.affixes[1].value=Infinity,a=>a.affixes[1].stat='unknown',
    a=>a.affixes.push({stat:'speed',value:2}),a=>a.slot='jewel',a=>a.baseType='force',
    a=>a.effectParameters.target='new',a=>a.quality--,a=>a.firstSpecial=true,
    a=>a.specialEffect='echo',a=>a.secondSpecialEffect='echo',a=>a.reforge={},
    a=>a.signature=1,a=>a.legacy=true,(a,b)=>b.locked=true,(a,b)=>b.quality=6,
    (a,b)=>b.signature=0,(a,b)=>b.reforge={},(a,b)=>b.firstSpecial=true,
    (a,b)=>b.affixes[1].stat='speed'
  ]) {
    const {a,b,e,owner}=extraPair(effect);
    change(a,b);
    assert.deepEqual(bagPlan(e,'a',owner).ids,[],String(change));
  }
});

test('stop before commit when the extra roll or its receipt changes',async()=>{
  for (const mismatch of [false,true]) {
    const {api,poll,a,calls}=extraPair(true),step=api.bagStep;
    api.bagStep=async req=>{
      if (req.commit) a.affixes[1].value=-1;
      const result=await step(req);
      if (mismatch && result) result.summary.extraCount=0;
      return result;
    };
    if (mismatch) await assert.rejects(poll(),/bag plan/);
    else assert.equal(await poll(),false);
    assert.deepEqual(calls,[]);
  }
});

test('two successive extra rolls never count as one direct replacement',()=>{
  const {a,b,list,e,owner}=extraPair(false);
  const c=list[2];
  Object.assign(c,structuredClone(a),{instanceId:'2',score:2,baseRoll:{stat:'attack',value:12}});
  b.affixes.pop();
  a.affixes.splice(1,1);
  const plan=bagPlan(e,'a',owner);
  assert.deepEqual(plan.ids,['1']);
  assert.deepEqual(plan.witnesses,['2']);
});

test('retain earned mana for Asterism at level 999 and on the promotion to 999',async()=>{
  for (const level of [998,999]) {
    const t=setup(),unit=t.state.units.a;
    t.state.asterism={version:1,units:{},rise:[]};
    unit.constellation=level;
    unit.mana=level===998?150:236096.06000000006;
    const before=unit.mana;
    t.e.addMana=(u,m)=>{
      u.mana+=m*1.5;
      if (u.constellation<999 && u.mana>=200) {u.mana-=200;u.constellation++;}
    };
    assert.equal(await t.poll(),true);
    assert.equal(unit.mana,before+240-(level===998?200:0));
    assert.equal(unit.constellation,999);
    assert.equal(t.events[0].verified,true);
    assert.equal(t.journal.at(-1).pending,undefined);
  }
  const t=setup();
  t.state.asterism={version:2};
  t.state.units.a.constellation=999;
  assert.equal(await t.poll(),false);
  assert.deepEqual(t.calls,[]);
});
