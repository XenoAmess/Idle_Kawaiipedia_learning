import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {FormationWatch,formationControls,strongSwap,canPriceSwap,reviewPlans,splitRepairs,formationOrder,formationWorkers,olderRepairs,earlySupport} from '../formation-watch.mjs';

function trial() {
  const s={epoch:1,positions:{a:0},formation:'0:water',phase:'battle',mode:'normal',view:'home',
    battleLeft:8,invites:[],fever:{},roster:1,endTick:19};
  const snapshot={rows:[],world:{units:{a:{id:'a',position:0,element:'water'}}}};
  const sim={damage:30,units:[{id:'a',dps:1}],epoch:1};
  const api={capture:async()=>structuredClone(snapshot),simulate:async()=>sim,read:async()=>s};
  const child=new EventEmitter();
  const sent=[],saved=[],logs=[],maps=[];
  child.send=data=>sent.push(data);
  child.kill=()=>{child.killed=true;};
  const watch=new FormationWatch({spawn:()=>child,map:data=>maps.push(data),save:(k,v)=>saved.push([k,v])});
  const poll=(now=50000,allow=true)=>watch.poll(api,s,now,x=>logs.push(x),allow);
  const complete=()=>{
    child.emit('message',{time:sent[0].time,results:[],roster:1,active:0});
    child.emit('exit',0);
  };
  return {s,sim,child,sent,saved,maps,logs,watch,poll,complete,api};
}

test('maintenance keeps the original swap deadline through takeover without bringing back candidates',async()=>{
  const start=2_000_000,until=start+1_800_000;
  const receipt={event:'row-applied',time:new Date(start+5000).toISOString(),verified:true};
  const restore=(history,now=start+600000,focus=false)=>{
    const f=trial();
    f.watch.resume(321,{...f.s,focused:focus},now,()=>{},()=>undefined,history);
    return f;
  };
  const saved={...receipt,cooldownUntil:until};
  const f=restore([saved,{event:'row-deferred'}],start+600000,true);
  assert.equal(f.watch.cooldown,until);
  assert.equal(f.watch.candidate,undefined);
  f.watch.close();
  await f.poll(start+700000);
  assert.equal(f.sent.length,1);
  assert.equal(f.watch.cooldown,until);
  assert.equal(restore([receipt]).watch.cooldown,until+5000);
  assert.equal(restore([saved],until-1).watch.cooldown,until);
  assert.equal(restore([saved],until).watch.cooldown,undefined);
  assert.equal(restore([{...saved,cooldownUntil:until+60000}]).watch.cooldown,until+5000);
  for(const change of [{event:'row-deferred'},{verified:false},{time:'bad'},{time:new Date(until).toISOString()}])
    assert.equal(restore([{...saved,...change}]).watch.cooldown,undefined);
});

test('refresh once per formation and publish matching offline evidence only',async()=>{
  const f=trial();
  await f.poll();
  assert.equal(f.maps.length,1);
  assert.equal(f.sent[0].epoch,f.s.epoch);
  assert.equal(f.sent[0].formation,f.s.formation);
  assert.deepEqual(f.sent[0].reference,{damage:30,dps:{a:1}});
  await f.poll(60000);
  assert.equal(f.sent.length,1);
  f.complete();
  await f.poll(200000);
  assert.deepEqual(f.saved.map(([k])=>k),['row-review-snapshot','row-review']);
  await f.poll(600000);
  assert.equal(f.sent.length,1);
  f.s.formation='0:wind';
  await f.poll(610000);
  assert.equal(f.sent.length,2);
});

test('prioritize a newly recruited formation at the next battle without starving speed analysis',async()=>{
  const f=trial();
  f.s.battleLeft=6.98;
  await f.poll(50000);
  assert.equal(f.watch.deferSpeed(f.s,50000),true);
  assert.equal(f.watch.deferSpeed(f.s,75000),false);
  f.s.battleLeft=9;
  await f.poll(80000);
  assert.equal(f.watch.deferSpeed(f.s,81000),true);
  f.complete();
  await f.poll(82000);
  assert.equal(f.watch.deferSpeed(f.s,82000),false);
  f.s.formation='0:fire';
  await f.poll(85000);
  assert.equal(f.sent.length,2);
});

test('abandon a pending report on player takeover or any positional edit',async()=>{
  for (const change of [s=>s.epoch++,s=>s.formation='0:dark',s=>s.positions={b:0}]) {
    const f=trial();
    await f.poll();
    change(f.s);
    await f.poll(80000);
    assert.ok(f.child.killed);
    f.complete();
    assert.equal(f.saved.length,0);
    assert.equal(f.logs.at(-1).event,'row-review-discarded');
  }
});

test('no new comparison under a pause, near a result or when sampling is interrupted',async()=>{
  for (const edit of [f=>f.s.focused=true,f=>f.s.paused=true,f=>f.s.battleLeft=4,
    f=>f.s.fever.ready=true,f=>f.s.view='invite',f=>f.sim.epoch++,f=>f.s.invites.push(4),
    f=>f.api.read=async()=>({...f.s,endTick:20}),f=>f.api.capture=async()=>null]) {
    const f=trial();
    edit(f);
    await f.poll();
    assert.equal(f.maps.length+f.sent.length,0);
  }
  const f=trial();
  await f.poll(80000,false);
  assert.equal(f.sent.length,0);
});

test('look for supports in the last two rows and element switches on mixed rows',()=>{
  const colors=['fire','fire','fire','water','fire','water','water','water','water','water'];
  const units=colors.map((element,position)=>({id:String(position),name:'u'+position,element,position,
    elementOptions:position===3?[element,'fire']:[element],
    trait:{target:position===8?'right':'self'}}));
  const dps=Object.fromEntries(units.map(u=>[u.id,[4,7].includes(u.position)?500:10]));
  const plans=reviewPlans({world:{units},reference:{dps},rows:[[1,{}]]});
  assert.equal(plans.choices.length,1);
  assert.deepEqual(plans.choices[0].elements,{3:'fire'});
  assert.ok(plans.support.some(p=>p.names.join(',')==='u3,u8'));
  for (const id of ['3','8']) {
    const guarded=reviewPlans({world:{units},reference:{dps},rows:[[1,{}]]},new Set([id]));
    assert.ok(!guarded.support.some(p=>p.swaps.flat().includes(id)));
    assert.deepEqual(guarded.choices,plans.choices);
  }
  assert.equal(plans.fill.length,0);
});

test('an incomplete row can supply four members without touching active or protected rows',()=>{
  const elements=['water','fire','fire','fire','fire',...Array(15).fill('dark'),
    'water','water','water','wind'];
  const units=elements.map((element,position)=>({id:String(position),name:'u'+position,
    position,element,elementOptions:position===23?['water','wind']:[element]}));
  const dps=Object.fromEntries(units.map(u=>[u.id,[11,12].includes(u.position)?500:10]));
  const data={world:{units},reference:{dps},rows:[[1,{}],[2,{}],[3,{}]]};
  const plans=reviewPlans(data).fill;
  assert.equal(plans.length,24);
  for (const p of plans) {
    assert.equal(p.row,0);
    assert.equal(p.rows,4);
    assert.equal(p.elements[23],'water');
    assert.ok(p.swaps.every(([a,b])=>Number(a)<5 && Number(b)>=20));
  }
  dps[1]=2000;
  assert.deepEqual(reviewPlans(data).fill,[]);
  dps[1]=10;
  dps[16]=2000;
  assert.deepEqual(reviewPlans(data).fill,[]);
});

test('an analysis error cannot stop the pilot',async()=>{
  const f=trial();
  f.api.simulate=async()=>{throw new Error('interrupted');};
  await f.poll();
  assert.equal(f.logs[0].event,'row-review-error');
  assert.equal(f.sent.length,0);
});

test('a full mixed last row can supply an earlier row without losing a switch or duplicating a repair',()=>{
  const colors=['fire','water','dark','dark','water',...Array(15).fill('dark'),
    'water','water','water','wind','wind'];
  const units=colors.map((element,position)=>({id:String(position),name:'u'+position,
    position,element,elementOptions:position===24?['water','wind']:[element]}));
  const dps=Object.fromEntries(units.map(u=>[u.id,[11,12].includes(u.position)?500:10]));
  const data={world:{units},reference:{dps},rows:[[1,{}],[2,{}],[3,{}]]};
  const {donors}=reviewPlans(data);
  assert.equal(donors.length,24);
  assert.ok(donors.every(p=>p.row===0 && p.rows===4 && p.swaps.length===3));
  assert.equal(donors.filter(p=>p.elements[24]==='water').length,18);
  dps[1]=2000;
  assert.deepEqual(reviewPlans(data).donors,[]);
  dps[1]=10;
  for (const i of [0,2,3]) units[i].elementOptions=[units[i].element='wind'];
  units[24].elementOptions=['wind'];
  const other=reviewPlans(data);
  assert.ok(other.fill.some(p=>p.rows===5));
  const key=p=>JSON.stringify(Object.entries(p.positions).sort());
  const known=new Set(other.fill.map(key));
  assert.ok(other.donors.every(p=>!known.has(key(p))));
});

test('a single new light member can complete the preceding row with two flexible partners from an intact row',()=>{
  const colors=[...Array(15).fill('water'),'fire','fire','fire','light','light',
    'dark','dark','fire','fire','wind','light'];
  const units=colors.map((element,position)=>({id:String(position),name:'u'+position,
    position,element,elementOptions:[element]}));
  const dps=Object.fromEntries(units.map(u=>[u.id,[6,7].includes(u.position)?500:10]));
  const data={world:{units},reference:{dps},rows:[0,1,2,3].map(i=>[i,{}])};
  const plans=reviewPlans(data);
  assert.equal(plans.fill.length,0);
  assert.equal(plans.mixed.length,2);
  for (const p of plans.mixed) {
    assert.equal(p.row,4);
    assert.equal(p.rows,5);
    assert.equal(p.color,'dark');
    assert.equal(p.positions[25],24);
    assert.deepEqual(p.swaps.map(([,id])=>id).sort(),['18','19','25']);
  }
  assert.deepEqual(reviewPlans(data,['18']).mixed,[]);
  for (let i=26;i<30;i++) units.push({id:String(i),name:'u'+i,position:i,element:'wind',elementOptions:['wind']});
  data.rows.push([5,{}]);
  const completed=reviewPlans(data);
  assert.equal(completed.fill.length,0);
  assert.equal(completed.mixed.length,2);
  assert.ok(completed.mixed.every(p=>p.rows===6 && p.positions[25]===24 && p.positions[24]===25));
  assert.deepEqual(reviewPlans(data,['25']).mixed,[]);
  dps[24]=600;
  assert.deepEqual(reviewPlans(data).mixed,[]);
});

test('skip new scans in the last two rounds before recruitment, including after capture',async()=>{
  const f=trial();
  f.s.waiting=[[4,1200],[5,40]];
  let captures=0;
  const capture=f.api.capture;
  f.api.capture=async()=>{captures++;return capture();};
  await f.poll();
  assert.equal(captures,0);
  assert.equal(f.watch.deferSpeed(f.s,50000),true);
  f.s.waiting=[[5,41]];
  f.api.read=async()=>({...f.s,waiting:[[5,40]]});
  await f.poll(51000);
  assert.equal(captures,2);
  assert.equal(f.sent.length,0);
  f.s.formation='0:light';
  f.s.waiting=[];
  f.api.read=async()=>f.s;
  await f.poll(73000);
  assert.equal(f.sent.length,1);
});

test('an imminent invitation preserves completed evidence but blocks a new speed scan',async()=>{
  const f=trial();
  await f.poll();
  f.complete();
  f.s.waiting=[[4,2]];
  await f.poll(65000);
  assert.equal(f.saved.length,2);
  assert.equal(f.watch.deferSpeed(f.s,65000),true);
  f.s.waiting=[[4,700]];
  f.s.invites=[4];
  assert.equal(f.watch.deferSpeed(f.s,70000),true);
  f.s.invites=[];
  assert.equal(f.watch.deferSpeed(f.s,71000),false);
});

test('an active penultimate row still supplies a gap using only established members',()=>{
  // Two spare light members, a fire member that can switch to dark,
  // and an incompatible last recruit. Protect the first three rows.
  const colors=[...Array(15).fill('wind'),'fire','fire','fire','fire','light',
    'dark','dark','fire','fire','fire','fire','fire','fire','fire','light','wind'];
  const units=colors.map((element,position)=>({id:String(position),name:'u'+position,
    position,element,elementOptions:position===18?[element,'dark']:[element]}));
  const dps=Object.fromEntries(units.map(u=>[u.id,[6,7].includes(u.position)?500:10]));
  const data={world:{units},reference:{dps},rows:[0,1,2,3,5].map(i=>[i,{}])};
  const plans=reviewPlans(data);
  const dark=p=>p.color==='dark';
  assert.equal(plans.mixed.length,0);
  assert.equal(plans.earlier.filter(dark).length,6);
  for (const p of plans.earlier.filter(dark)) {
    assert.equal(p.row,4);
    assert.equal(p.rows,6);
    assert.equal(p.elements[18],'dark');
    assert.deepEqual(p.swaps.map(([,id])=>id).sort(),['18','19','29']);
  }
  assert.equal(reviewPlans(data,['19']).earlier.filter(dark).length,0);
  units.pop();
  const full=reviewPlans(data);
  assert.equal(full.earlier.filter(dark).length,0);
  assert.equal(full.mixed.filter(dark).length,6);
  for (const u of units.slice(20,22)) u.elementOptions=[u.element='fire'];
  data.rows.push([4,{}]);
  assert.deepEqual(reviewPlans(data).earlier,[]);
});

test('last row excludes protected donors, yet can trade its own partners or supply a prior gap',()=>{
  const colors=[...Array(15).fill('water'),'fire','fire','fire','fire','light',
    'dark','dark','dark','dark','fire'];
  const units=colors.map((element,position)=>({id:String(position),name:'u'+position,
    position,element,elementOptions:[element]}));
  const dps=Object.fromEntries(units.map(u=>[u.id,[6,7].includes(u.position)?500:10]));
  const data={world:{units},reference:{dps},rows:[0,1,2,3].map(i=>[i,{}])};
  const dark=p=>p.color==='dark';
  assert.equal(reviewPlans(data,['24']).fill.filter(dark).length,1);
  assert.equal(reviewPlans(data,['19']).fill.filter(dark).length,0);
  for (let i=15;i<25;i++) units[i].position=i<20?i+5:i-5;
  data.rows[3]=[4,{}];
  const supplied=reviewPlans(data,['24']);
  assert.equal(supplied.mixed.filter(dark).length,1);
  assert.equal(reviewPlans(data,['19']).mixed.filter(dark).length,0);
});

test('separate a small one-swap pool from the two-sample cut without duplication',()=>{
  const singles=Array.from({length:18},()=>({swaps:[['a','b']]}));
  const others=Array.from({length:520},()=>({swaps:[['a','b'],['c','d']]}));
  assert.deepEqual(splitRepairs([...singles,...others]),{singles,others});
  assert.deepEqual(splitRepairs(singles),{singles:[],others:singles});
});

test('a recruit during a long row review gets the first free battle before speed starts',async()=>{
  const f=trial();
  f.watch.deferSpeed(f.s,49000);
  await f.poll(50000);
  Object.assign(f.s,{roster:2,phase:'result',view:'other',paused:true,formation:'0:water,1:wind'});
  await f.poll(184000);
  assert.equal(f.logs.at(-1).event,'row-review-discarded');
  assert.equal(f.child.killed,true);
  f.complete();
  Object.assign(f.s,{phase:'battle',view:'home',paused:false,endTick:119,battleLeft:9.7});
  await f.poll(192000);
  assert.equal(f.watch.deferSpeed(f.s,192000),true);
  assert.equal(f.sent.length,2);
  assert.equal(f.maps.length,2);
  assert.equal(f.saved.length,0);
});

test('complete two adjacent full rows with one additional loan even after the next recruit',()=>{
  const colors=[...Array(15).fill('water'),'dark','dark','light','dark','dark',
    'fire','light','wind','water','dark','wind','wind','fire','light','fire'];
  const units=colors.map((element,position)=>({id:String(position),position,name:'u'+position,
    element,elementOptions:position===23?['water','wind']:[element]}));
  const dps=Object.fromEntries(units.map(u=>[u.id,[6,7].includes(u.position)?500:10]));
  const data={world:{units},reference:{dps},rows:[0,1,2,3].map(i=>[i,{}])};
  const original=structuredClone(units);
  const {paired}=reviewPlans(data);
  assert.ok(paired.length>0);
  const key=p=>JSON.stringify([Object.entries(p.positions).sort(),Object.entries(p.elements).sort()]);
  assert.equal(new Set(paired.map(key)).size,paired.length);
  for (const p of paired) {
    assert.equal(p.rows,6);
    assert.equal(p.swaps.length,3);
    assert.equal(new Set(p.swaps.flat()).size,6);
    assert.equal(p.elements[23],'wind');
    assert.equal(p.positions[17],24);
    const placed=units.map(u=>({...u,position:p.positions[u.id]??u.position,element:p.elements[u.id]??u.element}));
    assert.equal(new Set(placed.map(u=>u.position)).size,30);
    for (const [row,color] of [[3,'dark'],[p.row,p.color],[p.secondRow,p.secondColor]]) {
      const group=placed.filter(u=>Math.floor(u.position/5)===row);
      assert.ok(group.every(u=>u.element===color||u.element==='light'));
    }
  }
  assert.deepEqual(units,original);
  assert.deepEqual(reviewPlans(data,['17']).paired,[]);
  assert.deepEqual(reviewPlans(data,['24']).paired,[]);
  units.push({id:'30',position:30,element:'wind',elementOptions:['wind']});
  dps[30]=10;
  assert.deepEqual(reviewPlans(data).paired,paired);
  dps[26]=999;
  assert.deepEqual(reviewPlans(data).paired,[]);
});

test('reserve two-pair candidates in a large mixed pool without checking them twice',()=>{
  const make=(n,size)=>Array.from({length:n},()=>({swaps:Array(size).fill(['a','b'])}));
  const singles=make(2,1),doubles=make(126,2),others=make(900,3);
  assert.deepEqual(splitRepairs([...singles,...doubles,...others]),{singles,doubles,others});
  assert.equal(splitRepairs([...doubles,...others.slice(0,100)]).doubles,undefined);
  assert.equal(splitRepairs([...make(1001,2),...others]).doubles,undefined);
});

test('publish early findings separately and still wait for a matching final review',async()=>{
  const f=trial();
  await f.poll();
  const result={swaps:[['a','b'],['c','d']],gains:{'30s@160':.01,'60s@160':.02}};
  const msg={partial:true,time:f.sent[0].time,roster:1,fill:5000,doubles:460,results:[result]};
  f.child.emit('message',{...msg,results:[{...result,gains:{}}]});
  assert.equal(f.watch.partial,undefined);
  f.child.emit('message',msg);
  await f.poll(60000);
  assert.deepEqual(f.saved.map(([key])=>key),['row-first-snapshot','row-first']);
  assert.equal(f.watch.complete,undefined);
  assert.equal(f.watch.child,f.child);
  assert.equal(f.logs.at(-1).passed,1);
  f.complete();
  await f.poll(80000);
  assert.deepEqual(f.saved.slice(2).map(([key])=>key),['row-review-snapshot','row-review']);
  assert.ok(f.watch.complete);
  const second=trial();
  await second.poll();
  second.child.emit('message',msg);
  second.s.epoch++;
  await second.poll(60000);
  assert.deepEqual(second.saved,[]);
  assert.equal(second.watch.partial,undefined);
});

async function queueAudit() {
  const f=trial();
  await f.poll();
  const source=f.sent[0].time;
  f.child.emit('message',{time:source,roster:1,results:[{swaps:[],positions:{},elements:{},gains:{'10s@160':.01,'30s@160':.01,'60s@160':.01}}]});
  f.child.emit('exit',0);
  const second=new EventEmitter();
  second.kill=()=>{second.killed=true;};
  second.send=data=>f.sent.push(data);
  f.watch.spawn=()=>second;
  f.s.battleLeft=4;
  await f.poll(60000);
  f.s.battleLeft=9;
  f.s.endTick+=100;
  const answer=()=>{
    const {snapshot}=f.sent[1];
    return {source,time:snapshot.time,results:[{time:snapshot.time,eligible:true,
      guard:{epoch:snapshot.epoch,formation:snapshot.formation}}]};
  };
  return {...f,second,source,answer};
}

test('a running row audit can hold a reload until publication but never past the bounded grace',async()=>{
  const f=await queueAudit();
  const holds=(now,diff)=>f.watch.finishingAudit({...f.s,...diff},now);
  assert.equal(holds(70000),false);
  await f.poll(70000);
  assert.equal(holds(69999),false);
  assert.equal(holds(124000),true);
  assert.equal(holds(220000),false);
  for(const diff of [{focused:true},{paused:true},{epoch:2},{formation:'other'}])
    assert.equal(holds(124000,diff),false);
  f.second.emit('message',f.answer());
  f.second.emit('exit',0);
  assert.equal(holds(140000),true);
  await f.poll(140000);
  assert.equal(holds(140001),false);
  const other=trial();
  await other.poll();
  assert.equal(other.watch.finishingAudit(other.s,60000),false);
});

test('take a new unattended snapshot for frame comparisons and publish only matching results',async()=>{
  const f=await queueAudit();
  assert.equal(f.sent.length,1);
  f.s.waiting=[[5,100]];
  await f.poll(70000);
  f.s.waiting=[];
  f.s.fever.charge=1700;
  await f.poll(71000);
  assert.equal(f.sent.length,1);
  f.s.fever.charge=0;
  f.sim.damage=45;
  await f.poll(72000);
  assert.equal(f.sent[1].source,f.source);
  assert.equal(f.sent[1].snapshot.reference.damage,45);
  assert.notEqual(f.sent[1].snapshot.time,f.source);
  assert.equal(f.maps.length,1);
  f.second.emit('message',{...f.answer(),source:'unrelated'});
  assert.equal(f.logs.at(-1).event,'row-audit-error');
  assert.equal(f.watch.audited,undefined);
  f.second.emit('message',f.answer());
  f.second.emit('exit',0);
  await f.poll(207000);
  assert.deepEqual(f.saved.map(([k])=>k),['row-review-snapshot','row-review','row-audit-snapshot','row-audit']);
  assert.equal(f.logs.at(-1).passed,1);
  await f.poll(400000);
  assert.equal(f.sent.length,2);
});

test('cancel queued or finished audits on a control change, even with unchanged formation',async()=>{
  for (const stage of ['queue','running','done']) {
    const f=await queueAudit();
    if (stage!=='queue') await f.poll(70000);
    if (stage==='done') {
      f.second.emit('message',f.answer());
      f.second.emit('exit',0);
    }
    f.s.epoch++;
    await f.poll(80000);
    if (stage==='running') {
      assert.equal(f.second.killed,true);
      f.second.emit('message',f.answer());
    }
    await f.poll(85000);
    assert.equal(f.saved.length,2);
    assert.equal(f.watch.queue,undefined);
    assert.equal(f.watch.audited,undefined);
  }
});

test('an equipped direction adds legal support options once and respects prior partners',()=>{
  const units=Array.from({length:10},(_,position)=>({id:String(position),name:'u'+position,
    element:'fire',elementOptions:['fire'],position,trait:{target:position===8?'right':'self'}}));
  const dps=Object.fromEntries(units.map(u=>[u.id,[1,4].includes(u.position)?500:10]));
  const data={world:{units,equipment:{8:['up']}},reference:{dps},rows:[[0,{}],[1,{}]]};
  const engine={
    getEquipmentModifiers:(inventory,id)=>inventory[id]||[],
    getEquipmentAbilityProfile:(u,mods)=>[u.trait.target,...mods],
    abilityReachTokens:p=>p,
    equipmentTargetPositions:(from,tokens)=>tokens.map(k=>k==='right'?from+1:k==='up'?from-5:from)
  };
  const copy=structuredClone(data);
  const plans=reviewPlans(data,[],engine);
  assert.deepEqual(plans.support.map(p=>p.names),[['u0','u8'],['u3','u8']]);
  assert.deepEqual(plans.equipped.map(p=>p.names),[['u6','u8'],['u8','u9']]);
  assert.deepEqual(reviewPlans(data,['8'],engine).equipped,[]);
  assert.deepEqual(data,copy);
  data.world.equipment={};
  assert.deepEqual(reviewPlans(data,[],engine).equipped,[]);
});

async function interruptedReview() {
  const first=trial();
  first.watch.resume(321,first.s,40000,()=>{},()=>{});
  await first.poll();
  const plan={elements:{a:'wind'},positions:{},swaps:[],gains:{'10s@160':.02,'30s@160':.01,'60s@160':.03}};
  first.child.emit('message',{time:first.sent[0].time,roster:1,results:[plan]});
  first.child.emit('exit',0);
  await first.poll(60000);
  assert.equal(first.sent.length,2);
  first.watch.close();
  return Object.fromEntries(first.saved);
}

test('maintenance resumes an unfinished shortlist only with a new snapshot, native forecast and seed',async()=>{
  const files=await interruptedReview();
  const f=trial();
  f.watch.resume(321,f.s,70000,e=>f.logs.push(e),k=>files[k]);
  assert.equal(f.logs[0].event,'row-audit-resumed');
  f.s.fever.ready=true;
  await f.poll(80000);
  f.s.fever.ready=false;
  f.s.waiting=[[5,60]];
  await f.poll(90000);
  assert.equal(f.sent.length,0);
  f.s.waiting=[];
  f.sim.damage=99;
  await f.poll(110000);
  const [msg]=f.sent;
  assert.equal(msg.source,files['row-review'].time);
  assert.equal(msg.seedStart,110000);
  assert.notEqual(msg.snapshot.time,msg.source);
  assert.equal(msg.snapshot.reference.damage,99);
  assert.equal(f.maps.length,0);
  assert.deepEqual(msg.plans,files['row-review'].results);
  assert.deepEqual(f.saved,[]);
  f.s.epoch++;
  await f.poll(120000);
  assert.equal(f.child.killed,true);
  f.sim.epoch=f.s.epoch;
  await f.poll(121000);
  assert.equal(f.maps.length,1);
  assert.equal(f.sent[1].plans,undefined);
});

test('never revive a reviewed, stale, corrupt or mismatched formation queue',async()=>{
  const files=await interruptedReview();
  for(const change of [x=>x.pid++,x=>x.s.epoch++,x=>x.s.focused=true,x=>x.s.paused=true,
    x=>x.s.positions={b:0},x=>x.s.formation='0:fire',x=>x.s.roster++,
    x=>x.now=950001,x=>x.now=49999,x=>x.audit={source:x.report.time},
    x=>delete x.report.resume,x=>x.report.results=[],x=>x.report.results=[{}],
    x=>x.read=()=>{throw Error('truncated file');}]){
    const f=trial();
    const x={pid:321,s:f.s,now:110000,report:structuredClone(files['row-review'])};
    change(x);
    f.watch.resume(x.pid,x.s,x.now,e=>f.logs.push(e),x.read??(k=>k==='row-review'?x.report:x.audit));
    assert.equal(f.watch.queue,undefined);
    assert.equal(f.watch.complete,undefined);
    assert.equal(f.sent.length,0);
  }
});

test('a speed review waits for its own pause acknowledgement and resumes the same row search',async()=>{
  const f=trial(),reserve=want=>f.watch.reserveSpeed(want,e=>f.logs.push(e));
  assert.equal(reserve(true),true);
  await f.poll();
  assert.equal(reserve(true),false);
  assert.equal(reserve(true),false);
  assert.deepEqual(f.sent.slice(1),[{hold:1}]);
  reserve(false);
  f.child.emit('message',{yielded:1});
  assert.equal(reserve(true),false);
  f.child.emit('message',{yielded:1});
  assert.equal(reserve(true),false);
  f.child.emit('message',{yielded:2});
  assert.equal(reserve(true),true);
  assert.equal(reserve(true),true);
  reserve(false);
  assert.deepEqual(f.sent.slice(1),[{hold:1},{hold:0},{hold:2},{hold:0}]);
  assert.equal(f.child.killed,undefined);
  f.complete();
  await f.poll(80000);
  assert.equal(f.saved[1][0],'row-review');
  assert.equal(f.logs.filter(e=>e.event==='row-paused').length,1);
});

test('takeover invalidates a held search and ignores a late acknowledgement',async()=>{
  const f=trial();
  await f.poll();
  f.watch.reserveSpeed(true,()=>{});
  f.s.epoch++;
  await f.poll(80000);
  f.child.emit('message',{yielded:1});
  assert.ok(f.child.killed);
  assert.equal(f.watch.child,undefined);
  assert.equal(f.logs.at(-1).event,'row-review-discarded');
});

test('interrupt one poll delay on acknowledgement, cancellation or child exit',async()=>{
  for(const stage of ['ack','early','exit','close','timeout']) {
    const f=trial();
    await f.poll();
    assert.equal(f.watch.reserveSpeed(true,()=>{}),false);
    if(stage==='early') f.child.emit('message',{yielded:1});
    let done=false;
    const wake=f.watch.waitForSpeed(stage==='timeout'?5:1500).then(()=>{done=true;});
    if(stage!=='early') {
      f.child.emit('message',{yielded:99});
      await Promise.resolve();
      assert.equal(done,false);
      assert.ok(f.watch.wake);
    }
    if(stage==='ack') f.child.emit('message',{yielded:1});
    if(stage==='close') f.watch.close();
    if(stage==='exit') f.child.emit('exit',0);
    if(stage!=='timeout') {
      await new Promise(resolve=>setImmediate(resolve));
      assert.ok(done);
    }
    await wake;
    assert.equal(f.watch.wake,undefined);
    if(stage==='timeout') assert.equal(f.watch.reserveSpeed(true,()=>{}),false);
  }
});

test('use at most four low-priority workers and only widen the expensive sweep with spare CPUs',()=>{
  const large=[Array(15625),Array(40)];
  assert.equal(formationWorkers([Array(500),Array(1)],32),2);
  assert.equal(formationWorkers(large,16),2);
  assert.equal(formationWorkers(large,32),4);
  assert.equal(formationWorkers(large,128),4);
  assert.equal(formationWorkers([],32),2);
});

test('recover a partial coarse sweep only for the original game and reprice all audits live',async()=>{
  const f=trial();
  f.watch.resume(321,f.s,40000,()=>{},()=>{});
  await f.poll();
  const source=f.sent[0];
  const checkpoint={damages:Array(1024).fill(30)};
  f.child.emit('message',{time:source.time,progress:checkpoint});
  const files=Object.fromEntries(f.saved);
  assert.equal(files['row-progress'].snapshot.time,source.time);
  f.watch.close();
  const g=trial();
  g.watch.resume(321,g.s,70000,()=>{},k=>files[k]);
  g.s.focused=true;
  await g.poll(71000);
  assert.equal(g.sent.length,0);
  g.s.focused=false;
  await g.poll(72000);
  assert.deepEqual(g.sent[0],{frozen:source,checkpoint});
  assert.equal(g.watch.candidate,undefined);
  g.child.emit('message',{time:source.time,roster:1,results:[{swaps:[],elements:{a:'wind'},positions:{},gains:{'10s@160':.01,'30s@160':.01,'60s@160':.01}}]});
  g.child.emit('exit',0);
  g.sim.damage=60;
  await g.poll(73000);
  assert.equal(g.sent[1].source,source.time);
  assert.equal(g.sent[1].snapshot.reference.damage,60);
  assert.notEqual(g.sent[1].snapshot.time,source.time);
  assert.equal(g.watch.candidate,undefined);
  for (const change of [x=>x.pid++,x=>x.s.epoch++,x=>x.s.positions={a:1},x=>x.s.roster++,
    x=>x.now=950001,x=>x.s.paused=true,x=>x.report={time:source.time}]) {
    const h=trial();
    const x={pid:321,now:70000,s:h.s};
    change(x);
    h.watch.resume(x.pid,x.s,x.now,()=>{},k=>k==='row-review'?x.report:files[k]);
    assert.equal(h.watch.sweep,undefined);
  }
});

test('a pause racing a final row report neither writes again nor masks a missing report',async()=>{
  for (const delivered of [true,false]) {
    const f=trial();
    const reserve=()=>f.watch.reserveSpeed(true,e=>f.logs.push(e));
    await f.poll();
    let calls=0;
    f.child.send=(_msg,cb)=>{
      calls++;
      cb(Object.assign(new Error('write EPIPE'),{code:'EPIPE'}));
    };
    assert.equal(reserve(),false);
    if (delivered) {
      f.child.emit('message',{time:f.sent[0].time,roster:1,results:[]});
      assert.equal(reserve(),true);
      assert.equal(f.watch.reserveSpeed(false,()=>{}),true);
    }
    f.child.emit('exit',0);
    assert.equal(calls,1);
    assert.equal(f.logs.some(e=>e.event==='row-review-error' && e.message==='write EPIPE'),!delivered);
    assert.equal(reserve(),true);
  }
});

test('earlier inactive rows can complete two bonuses or exchange one member and switch element',()=>{
  const units=['fire','fire','fire','water','water','water','water','water','fire','fire']
    .map((element,position)=>({id:String(position),position,element,elementOptions:[element]}));
  const plans=olderRepairs(units,[],()=>new Set(),[],[]);
  assert.equal(plans.length,2);
  assert.ok(plans.every(p=>p.rows===2 && p.swaps.length===2));
  assert.equal(olderRepairs(units,[],()=>new Set(),[],plans).length,0);
  assert.equal(olderRepairs(units,[],()=>new Set(['8']),[1],[]).length,0);
  units[3].elementOptions.push('fire');
  const options=olderRepairs(units,[],()=>new Set(['9']),[1],[]);
  assert.equal(options.length,1);
  assert.deepEqual(options[0].swaps,[['4','8']]);
  assert.deepEqual(options[0].elements,{'3':'fire'});
  assert.equal(options[0].rows,1);
});

test('bound supplemental plans across many gaps and reserve room for later targets',()=>{
  const units=Array.from({length:20},(_,i)=>[...Array(4).fill(i%2?'fire':'water'),i%2?'water':'fire'])
    .flat().map((element,position)=>({id:String(position),position,element,elementOptions:[element]}));
  const plans=olderRepairs(units,[],()=>new Set(),[],[]);
  assert.equal(plans.length,64);
  assert.equal(new Set(plans.map(p=>p.row)).size,20);
});

test('defer the large group only for a shortlisted, consistently strong two-person support change',()=>{
  const plan={positions:{a:1,b:0},swaps:[['a','b']],elements:{a:'fire'},rows:48,
    gains:{'10s@80':.019,'10s@160':.025,'30s@160':.028,'60s@160':.026}};
  assert.ok(earlySupport([plan],48));
  for(const change of [p=>p.rows++,p=>p.swaps.push(['c','d']),p=>p.elements.c='water',
    p=>p.gains['10s@80']=.0009,p=>p.gains['60s@160']=.009,p=>p.gains['30s@160']=0]) {
    const copy=structuredClone(plan);
    change(copy);
    assert.equal(earlySupport([copy],48),false);
  }
});

test('a deferred large group starts once with a fresh control after a failed independent audit',async()=>{
  const files=await interruptedReview();
  const report=files['row-review'];
  report.deferredEarlier=true;
  const f=trial();
  f.watch.resume(321,f.s,70000,()=>{},k=>files[k]);
  await f.poll(72000);
  const {snapshot,source}=f.sent[0];
  assert.ok(snapshot);
  assert.equal(f.sent[0].earlierOnly,undefined);
  f.child.emit('message',{source,time:snapshot.time,results:[{time:snapshot.time,eligible:false,
    guard:{epoch:f.s.epoch,formation:f.s.formation}}]});
  f.child.emit('exit',0);
  f.sim.damage=82;
  await f.poll(210000);
  const rest=f.sent[1];
  assert.equal(rest.earlierOnly,true);
  assert.equal(rest.frozen.reference.damage,82);
  assert.notEqual(rest.frozen.time,snapshot.time);
  assert.equal(f.watch.candidate,undefined);
  assert.equal(rest.plans,undefined);
  f.child.emit('message',{time:rest.frozen.time,roster:1,earlierOnly:true,results:[]});
  f.child.emit('exit',0);
  await f.poll(350000);
  assert.equal(f.sent.length,2);
});

test('after an early audit a restart can resume only the remaining group, never a pending change',async()=>{
  const files=await interruptedReview();
  const report=files['row-review'];
  report.deferredEarlier=true;
  files['row-audit']={source:report.time};
  const f=trial();
  f.watch.resume(321,f.s,70000,()=>{},k=>files[k]);
  assert.equal(f.watch.queue,undefined);
  assert.equal(f.watch.candidate,undefined);
  await f.poll(71000);
  assert.equal(f.sent[0].earlierOnly,true);
  f.s.epoch++;
  await f.poll(73000);
  assert.equal(f.child.killed,true);
  assert.equal(f.watch.earlierOnly,false);
});

test('a restart between passing and confirming repeats both audits without inheriting a decision',async()=>{
  const files=await interruptedReview(),report=files['row-review'];
  report.deferredEarlier=true;
  const boot=(f,at)=>f.watch.resume(321,f.s,at,e=>f.logs.push(e),k=>files[k]);
  async function finish(f,at) {
    const {snapshot,source,seedStart}=f.sent.at(-1);
    f.child.emit('message',{source,time:snapshot.time,results:[{time:snapshot.time,eligible:true,
      guard:{epoch:f.s.epoch,formation:f.s.formation},holdout:{samples:96,seedStart},frames:[{gain:.001},{gain:.003}],
      before:[{id:'a',element:'water'}],after:[{id:'a',element:'wind'}]}]});
    f.child.emit('exit',0);
    await f.poll(at,false);
    Object.assign(files,Object.fromEntries(f.saved));
  }
  const a=trial();
  boot(a,70000);
  await a.poll(72000);
  await finish(a,85000);
  assert.equal(files['row-audit'].confirmationDue,true);
  assert.equal(a.watch.queue.confirmations.length,1);
  report.confirmations=a.watch.queue.confirmations;
  for (const invalid of [{confirmationDue:false},{time:'invalid'},{results:[]},
    {results:[{...files['row-audit'].results[0],frames:[{gain:7e-14},{gain:8e-14}]}]}]) {
    const f=trial();
    f.watch.resume(321,f.s,87000,()=>{},k=>k==='row-audit'?{...files[k],...invalid}:files[k]);
    assert.equal(f.watch.queue,undefined);
  }
  const b=trial();
  b.s.equipped='new';
  b.sim.damage=203;
  boot(b,90000);
  assert.equal(b.logs.at(-1).event,'row-confirmation-restarted');
  assert.equal(b.watch.queue.confirmations,undefined);
  assert.equal(b.watch.candidate,undefined);
  await b.poll(91000);
  assert.equal(b.sent[0].snapshot.reference.damage,203);
  assert.equal(b.sent[0].seedStart,91000);
  assert.equal(b.sent[0].spreadWarmup,false);
  await finish(b,100000);
  assert.equal(b.watch.candidate,undefined);
  assert.equal(b.watch.queue.confirmations[0].equipped,'new');
  await b.poll(110000);
  assert.equal(b.sent.at(-1).spreadWarmup,true);
  await finish(b,130000);
  assert.equal(files['row-audit'].confirmationDue,false);
  assert.equal(b.watch.candidate.confirmation.holdout.seedStart,91000);
  assert.equal(b.watch.candidate.holdout.seedStart,110000);
  const c=trial();
  boot(c,140000);
  assert.equal(c.watch.candidate,undefined);
  assert.equal(c.watch.queue,undefined);
  assert.equal(c.watch.earlierOnly,true);
});

test('a strong swap interrupted after equipment checks only restarts independent audits',async()=>{
  const files=await interruptedReview(),time=new Date(63000).toISOString();
  const r={time,eligible:true,holdout:{samples:96},guard:{epoch:1,formation:'0:water'},
    before:[{id:'a'},{id:'b'}],after:[{id:'a'},{id:'b'}],from:48,to:48,
    native:[[30,40,.00662],[10,160,.03143],[30,160,.01278],[60,160,.01493]]
      .map(([seconds,samples,gain])=>({seconds,samples,gain})),frames:[{gain:.06029},{gain:.05556}]};
  files['row-audit']={time,results:[r],confirmationDue:false,source:files['row-review'].time};
  const check={event:'gear-row-check',pick:time};
  const boot=(history,at=70000)=>{
    const {watch,s}=trial();
    watch.resume(321,s,at,()=>{},k=>files[k],history);
    assert.equal(watch.candidate,undefined);
    return watch.queue;
  };
  assert.ok(strongSwap(r));
  const {s}=trial(),pick={...r,confirmation:r};
  Object.assign(s,{progress:'p',equipped:'e',battleLeft:9});
  const study={progress:'p',equipped:'e',epoch:s.epoch,formation:s.formation,lastTick:s.endTick-100};
  assert.equal(canPriceSwap(s,pick,study),true);
  const result={...s,phase:'result',resultLeft:9,play:140};
  const measured={...study,before:{count:3},after:[{}],lastTick:s.endTick,play:100};
  for (const after of [[{}],[{},{}]])
    assert.equal(canPriceSwap(result,pick,{...measured,after}),true);
  for (const patch of [{lastTick:s.endTick-100},{after:[]},{after:[{},{},{}]},{before:{count:2}},
      {equipped:'changed'},{formation:'other'},{progress:'other'},{epoch:0},{play:60}])
    assert.equal(canPriceSwap(result,pick,{...measured,...patch}),false);
  for (const patch of [{paused:true},{focused:true},{resultLeft:7.9},{skillActive:true},
      {fever:{ready:true}},{fever:{running:true}},{invites:['a']},{mode:'challenge'},{view:'equipment'}])
    assert.equal(canPriceSwap({...result,...patch},pick,measured),false);
  assert.equal(canPriceSwap(result,r,measured),false);
  const {watch}=trial(),first={...r,equipped:'e',time:new Date(1000).toISOString()};
  watch.candidate={...r,equipped:'e',confirmation:first};
  const hold=(patch={},at=64000)=>watch.holdEquipment({...s,...patch},null,at);
  assert.ok(hold());
  assert.equal(hold({},243000),false);
  assert.equal(hold({},62000),false);
  for(const edit of [{paused:true},{focused:true},{equipped:'new'},{epoch:3},{formation:'new'}])
    assert.equal(hold(edit),false);
  assert.equal(watch.holdEquipment(s,{status:'pending'},64000),false);
  first.eligible=false;
  assert.equal(hold(),false);
  first.eligible=true;
  assert.equal(canPriceSwap(s,r,study),false);
  for(const diff of [{focused:true},{paused:true},{phase:'result'},{battleLeft:7.9},{endTick:study.lastTick},
    {epoch:99},{formation:'new'},{progress:'new'},{equipped:'new'}])
    assert.equal(canPriceSwap({...s,...diff},pick,study),false);
  assert.deepEqual(boot([check]),{time:files['row-review'].time,results:files['row-review'].results});
  const newer=new Date(1200000).toISOString();
  const newerCheck={...check,pick:newer};
  r.time=files['row-audit'].time=newer;
  assert.ok(boot([newerCheck],1500000));
  assert.equal(boot([],1500000),undefined);
  files['row-audit'].confirmationDue=true;
  assert.deepEqual(boot([],1500000),{time:files['row-review'].time,results:files['row-review'].results});
  assert.equal(boot([],1800001),undefined);
  r.eligible=false;
  assert.equal(boot([],1500000),undefined);
  r.eligible=true;
  files['row-audit'].confirmationDue=false;
  assert.equal(boot([newerCheck],1800001),undefined);
  r.time=files['row-audit'].time=new Date(1750000).toISOString();
  assert.equal(boot([{...check,pick:r.time}],1900000),undefined);
  r.time=files['row-audit'].time=time;
  for(const history of [[],[{...check,pick:'other'}],[check,{event:'row-applied'}],
    [check,{event:'row-deferred'}]]) assert.equal(boot(history),undefined);
  for(const edit of [p=>p.eligible=false,p=>p.before.pop(),p=>p.to++,p=>p.holdout.samples=48,
    p=>p.frames[0].gain=.019,p=>p.native[1].gain=.009,p=>p.native[0].gain=Infinity,
    p=>p.native[0].gain=.0009,p=>p.native[2].gain=.009,p=>p.native[3].gain=.009,
    p=>p.native[2].samples=40,p=>p.native[3].seconds=30,p=>p.native.reverse()]){
    const bad=structuredClone(r);
    edit(bad);
    assert.equal(strongSwap(bad),false);
    files['row-audit'].results=[bad];
    assert.equal(boot([check]),undefined);
  }
});

test('a gear change keeps only a current passing audit, bounds retries and discards stale candidates',async()=>{
  for (const when of ['between','during','twice','after','expired']) {
    const files=await interruptedReview(),f=trial();
    f.s.equipped='old';
    f.watch.resume(321,f.s,70000,()=>{},k=>files[k]);
    const finish=async at=>{
      const {source,snapshot,seedStart}=f.sent.at(-1);
      f.child.emit('message',{source,time:snapshot.time,results:[{time:snapshot.time,eligible:true,
        guard:{epoch:f.s.epoch,formation:f.s.formation},holdout:{samples:96,seedStart},
        before:[{id:'a',element:'water'}],after:[{id:'a',element:'wind'}]}]});
      f.child.emit('exit',0);
      await f.poll(at,false);
    };
    await f.poll(71000);
    await finish(85000);
    if (!['during','after'].includes(when)) f.s.equipped='new';
    await f.poll(91000);
    if (when==='during') f.s.equipped='new';
    await finish(when==='expired'?1900000:105000);
    if (when==='after') {
      assert.equal(f.watch.candidate.equipped,'old');
      f.s.equipped='new';
      await f.poll(106000,false);
    }
    assert.equal(f.watch.candidate,undefined);
    const event=f.logs.findLast(e=>e.event==='row-gear-change');
    if (when==='expired') {
      assert.equal(event.scheduled,false);
      assert.equal(f.watch.queue,undefined);
      continue;
    }
    assert.equal(event.scheduled,true);
    const retained=['between','twice'].includes(when);
    assert.equal(event.retained,retained?1:0);
    assert.equal(f.watch.queue.confirmations?.[0]?.equipped,retained?'new':undefined);
    if (when==='twice') f.s.equipped='newer';
    await f.poll(110000);
    await finish(130000);
    if (when==='twice') {
      assert.equal(f.watch.queue,undefined);
      assert.equal(f.watch.candidate,undefined);
      assert.equal(f.logs.findLast(e=>e.event==='row-gear-change').scheduled,false);
      continue;
    }
    if (!retained) {
      assert.equal(f.watch.candidate,undefined);
      await f.poll(140000);
      await finish(155000);
    }
    assert.equal(f.watch.candidate.equipped,'new');
    assert.equal(f.watch.candidate.confirmation.equipped,'new');
    assert.equal(f.watch.candidate.confirmation.holdout.seedStart,retained?91000:110000);
  }
});

test('screen old supports with live reach and both element switches without duplicating recent or gear-only plans',()=>{
  const units=Array.from({length:20},(_,position)=>{
    const element=position<5?'fire':'water';
    return {position,id:String(position),name:'u'+position,element,
      elementOptions:[0,8].includes(position)?['fire','water']:[element],
      trait:{target:[8,18].includes(position)?'right':'self'}};
  });
  const dps=Object.fromEntries(units.map(u=>[u.id,[1,4].includes(u.position)?500:10]));
  const data={world:{units,equipment:{}},reference:{dps},rows:[0,1,2,3].map(i=>[i,{}])};
  const engine={getEquipmentModifiers:(_,id)=>id,getEquipmentAbilityProfile:u=>[u.trait.target],
    abilityReachTokens:p=>p,equipmentTargetPositions:(from,tokens)=>tokens.map(k=>k==='right'?from+1:from)};
  const has=plans=>plans.find(p=>p.names.join(',')==='u0,u8');
  const result=reviewPlans(data,[],engine);
  assert.deepEqual(has(result.established).elements,{0:'water',8:'fire'});
  assert.equal(has(result.established).rows,4);
  assert.equal(has(result.support),undefined);
  assert.equal(has(result.equipped),undefined);
  assert.equal(has(reviewPlans(data,['8'],engine).established),undefined);
  assert.equal(has(reviewPlans(data,[],{...engine,equipmentTargetPositions:()=>[]}).established),undefined);
  assert.equal(has(reviewPlans(data).established),undefined);
  const keys=[...result.support,...result.equipped,...result.established].map(p=>JSON.stringify([p.swaps,p.elements]));
  assert.equal(new Set(keys).size,keys.length);
  const pick=has(result.established);
  pick.gains={'10s@80':.1,'10s@160':.11,'30s@160':.3,'60s@160':.09};
  assert.equal(earlySupport([pick],4,.1),false);
  pick.gains['60s@160']=.1;
  assert.equal(earlySupport([pick],4,.1),true);
});

test('a timed out row comparison yields subsequent battles only for that slot and pick',()=>{
  const watch=new FormationWatch(),slot={at:5},other={at:6};
  watch.candidate={time:'first'};
  assert.equal(watch.priceReady(slot,0),true);
  assert.equal(watch.priceTimeout(slot,1000),30000);
  assert.equal(watch.priceReady(slot,30999),false);
  assert.equal(watch.priceReady(other,1001),true);
  assert.equal(watch.priceReady(slot,31000),true);
  assert.equal(watch.priceTimeout(slot,31001),60000);
  assert.equal(watch.priceTimeout(slot,91001),90000);
  assert.equal(watch.priceTimeout(slot,181001),90000);
  watch.candidate={time:'second'};
  assert.equal(watch.priceReady(slot,181002),true);
  assert.equal(watch.priceTimeout(slot,181002),30000);
});

test('only one battle per minute can give a queued joint audit priority over the next speed scan',async()=>{
  const f=trial(),{watch,s}=f;
  s.fever.charge=800;
  const p={joint:true,gains:{'10s@160':.11,'30s@160':.13,'60s@160':.12}};
  const boot=at=>{
    watch.layout=JSON.stringify([s.formation,s.positions]);
    watch.epoch=s.epoch;
    watch.queue={time:new Date(at).toISOString(),results:[p]};
  };
  boot(0);
  const opening=(patch={},at=80000)=>watch.auditOpening({...s,...patch},at);
  assert.equal(opening({},59999),false);
  for (const patch of [{phase:'result'},{focused:true},{paused:true},{epoch:2},{formation:'different'},
      {battleLeft:6.9},{endTick:null},{fever:{charge:1680}},{waiting:[['a',120]]}])
    assert.equal(opening(patch),false);
  p.joint=false;
  assert.equal(opening(),false);
  p.joint=true;
  p.gains['60s@160']=.09;
  assert.equal(opening(),false);
  p.gains['60s@160']=.12;
  assert.equal(opening(),true);
  await f.poll(80000);
  assert.equal(f.logs.at(-1).priority,true);
  assert.ok(watch.child);
  assert.equal(opening({battleLeft:6.1},82000),true);
  assert.equal(opening({endTick:s.endTick+100},82000),false);
  assert.equal(opening({},90000),false);
  assert.equal(watch.reserveSpeed(true,e=>f.logs.push(e)),false);
  assert.ok(f.sent.at(-1).hold);
  f.child.emit('exit',0);
  boot(0);
  watch.next=0;
  assert.equal(opening({},139999),false);
  assert.equal(opening({},140000),true);
  watch.close();
  assert.equal(opening({},140001),false);
});

test('reserve routine gear briefly while a strong first result is waiting and being confirmed',async()=>{
  const files=await interruptedReview(),f=trial(),{s,watch,child}=f;
  s.equipped='current';
  watch.resume(321,s,70000,()=>{},k=>files[k]);
  const hold=(now=85000,patch={})=>watch.holdEquipment({...s,...patch},null,now);
  const finish=async(at,eligible)=>{
    const {snapshot,source}=f.sent.at(-1);
    const r={time:snapshot.time,eligible,holdout:{samples:96},guard:{epoch:s.epoch,formation:s.formation},
      before:[{id:'a'},{id:'b'}],after:[{id:'b'},{id:'a'}],from:48,to:48,
      native:[[30,40],[10,160],[30,160],[60,160]].map(([seconds,samples])=>({seconds,samples,gain:.2})),
      frames:[{gain:.2},{gain:.2}]};
    child.emit('message',{source,time:snapshot.time,results:[r]});
    child.emit('exit',0);
    await f.poll(at,false);
  };
  await f.poll(71000);
  assert.equal(hold(),false);
  await finish(85000,true);
  assert.ok(hold());
  assert.equal(watch.candidate,undefined);
  assert.equal(watch.holdEquipment(s,{status:'pending'},85000),false);
  for(const patch of [{equipped:'other'},{paused:true},{focused:true},{epoch:3},{formation:'other'}])
    assert.equal(hold(85000,patch),false);
  await f.poll(91000);
  assert.equal(watch.queue,undefined);
  assert.ok(hold(100000));
  assert.equal(hold(251000),false);
  await finish(120000,false);
  assert.equal(hold(120001),false);
  assert.equal(watch.candidate,undefined);
});

test('a resumed shortlist with no winner can scan a changed build again after the original half hour',async()=>{
  for(const mode of ['same','gear','zenith','legacy']) {
    const files=await interruptedReview(),f=trial();
    if(mode==='legacy')delete files['row-review'].resume.effects;
    if(mode==='gear')f.s.equipped='later';
    f.watch.resume(321,f.s,70000,()=>{},k=>files[k]);
    assert.ok(f.watch.queue);
    await f.poll(71000);
    const {snapshot,source}=f.sent[0];
    f.child.emit('message',{source,time:snapshot.time,results:[{eligible:false,
      time:snapshot.time,guard:{epoch:f.s.epoch,formation:f.s.formation}}]});
    f.child.emit('exit',0);
    await f.poll(90000);
    if(mode==='zenith')f.s.zenith={raised:1};
    assert.equal(f.watch.queue,undefined);
    assert.equal(f.watch.candidate,undefined);
    await f.poll(1849999);
    assert.equal(f.sent.length,1);
    await f.poll(1850000);
    assert.equal(f.sent.length,mode==='same'?1:2,mode);
    if(mode!=='same') {
      assert.equal(f.sent.at(-1).plans,undefined);
      assert.equal(f.sent.at(-1).time,new Date(1850000).toISOString());
    }
  }
});

test('an early pause acknowledgement is usable at the opening only while the same child is held',async()=>{
  const f=trial(),log=e=>f.logs.push(e);
  await f.poll();
  assert.equal(f.watch.reserveSpeed(true,log,true),false);
  assert.equal(f.logs.at(-1).early,true);
  const {hold}=f.sent.at(-1);
  f.child.emit('message',{yielded:hold});
  assert.equal(f.watch.reserveSpeed(true,log),true);
  assert.equal(f.sent.length,2);
  f.watch.reserveSpeed(false,log);
  f.child.emit('message',{yielded:hold});
  assert.equal(f.watch.reserveSpeed(true,log),false);
  assert.notEqual(f.sent.at(-1).hold,hold);
});

test('one immutable search shares only identical native control panels',async()=>{
  const calls=[];
  const measure=async q=>{calls.push(q);return {damage:calls.length}};
  const send=formationControls(measure);
  const base={seconds:30,samples:40};
  const results=await Promise.all([send(base),send({...base,swaps:undefined,elements:undefined})]);
  assert.deepEqual(results,[{damage:1},{damage:1}]);
  for(const patch of [{seconds:10},{samples:160},{seconds:60,samples:8}]){
    const n=calls.length;
    const x={...base,...patch};
    assert.equal((await send(x)).damage,n+1);
    assert.equal((await send(x)).damage,n+1);
  }
  for(const extra of [{swaps:[]},{elements:{}},{elements:{a:'fire'}},{swaps:[['a','b']]},
      {frames:true},{gear:{}},{speedId:'x'},{seedStart:16},{samples:17}]){
    const n=calls.length;
    const x={...base,...extra};
    assert.equal((await send(x)).damage,n+1);
    assert.equal((await send(x)).damage,n+2);
  }
  assert.equal((await send(base)).damage,1);
  assert.notEqual((await formationControls(measure)(base)).damage,1);
});

test('a failed control aborts its own search without contaminating the next one',async()=>{
  const q={seconds:10,samples:160};
  const bad=formationControls(async()=>{throw Error('worker exit')});
  await assert.rejects(bad(q),/worker exit/);
  const fresh=formationControls(async()=>({damage:500}));
  assert.equal((await fresh(q)).damage,500);
});

test('joint priority with a smaller late advantage requires both strong short panels',()=>{
  const {watch,s}=trial();
  s.fever.charge=800;
  const gains={'10s@160':.25,'30s@160':.16,'60s@160':.06};
  const p={joint:true,shortLead:true,gains};
  watch.epoch=s.epoch;
  watch.layout=JSON.stringify([s.formation,s.positions]);
  watch.queue={time:new Date(0).toISOString(),results:[p]};
  for(const [k,n] of [['10s@160',.149],['30s@160',.119],['60s@160',.049]]){
    p.gains={...gains,[k]:n};
    assert.equal(watch.auditOpening(s,80000),false);
  }
  p.gains=gains;
  assert.equal(watch.auditOpening(s,80000),true);
});

test('a high-gain joint confirmation can briefly finish before a low-yield speed repeat',()=>{
  const {watch,s}=trial(),logs=[];
  s.equipped='gear';
  s.fever.charge=300;
  s.items={speed_up:42};
  const record={time:new Date(1000).toISOString(),eligible:true,from:48,to:48,
    equipped:s.equipped,guard:{formation:s.formation,epoch:s.epoch},holdout:{samples:96},
    before:Array(8).fill({}),after:Array(8).fill({}),
    frames:[{gain:.68},{gain:.29}],
    native:[[30,40,.16],[10,160,.26],[30,160,.16],[60,160,.062]].map(
      ([seconds,samples,gain])=>({seconds,samples,gain}))};
  const low={epoch:s.epoch,at:90000,amount:42,gain:.00537};
  watch.child={};
  watch.confirming=record;
  watch.confirmationStarted=105000;
  const check=(now,patch={},prior=low)=>watch.deferRepeat({...s,...patch},now,prior,e=>logs.push(e));
  assert.equal(check(104999),false);
  assert.equal(check(119000),true);
  assert.equal(check(204999),true);
  assert.equal(logs.length,1);
  assert.equal(watch.holdEquipment(s,null,204999),true);
  assert.equal(check(205000),false);
  assert.equal(watch.holdEquipment(s,null,205000),false);
  for(const patch of [{epoch:2},{focused:true},{paused:true},{view:'gear'},{mode:'challenge'},
      {invites:[1]},{equipped:'new'},{formation:'new'},{fever:{charge:1550}},{waiting:[['x',120]]},
      {items:{speed_up:55}}])assert.equal(check(119000,patch),false);
  for(const patch of [{epoch:2},{amount:26},{at:119001},{at:-181000},{gain:.011},{gain:undefined},{gain:'.003'}])
    assert.equal(check(119000,{},{...low,...patch}),false);
  watch.confirmationStarted=175000;
  assert.equal(check(240999),true);
  assert.equal(check(241000),false);
  watch.finished=true;
  assert.equal(check(190000),false);
  watch.finished=false;
  record.frames[1].gain=.09;
  assert.equal(check(190000),false);
  record.frames[1].gain=.29;
  record.native[3].gain=.049;
  assert.equal(check(190000),false);
});

test('a strong joint pass on the newest loadout can earn just one extra confirmation',async()=>{
  const {watch,logs}=trial(),log=e=>logs.push(e);
  const time=new Date(63000).toISOString();
  const r={time,eligible:true,holdout:{samples:96},guard:{epoch:1,formation:'0:water'},
    before:[{id:'a'},{id:'b'},{id:'c'},{id:'d'}],after:[{id:'b'},{id:'a'},{id:'d'},{id:'c'}],
    from:48,to:48,equipped:'new',
    native:[[30,40],[10,160],[30,160],[60,160]].map(([seconds,samples])=>({seconds,samples,gain:.1})),
    frames:[{gain:.2},{gain:.2}]};
  const files=await interruptedReview(),report=files['row-review'];
  const prior={...report,confirmations:[{...r,equipped:'old'}],rechecked:true};
  watch.refreshGear(prior,[],70000,log);
  assert.equal(watch.queue,undefined);
  watch.refreshGear(prior,[r],70000,log);
  assert.deepEqual(watch.queue.confirmations,[r]);
  assert.equal(watch.queue.finalGear,true);
  assert.equal(watch.candidate,undefined);
  const final=watch.queue;
  watch.queue=undefined;
  watch.refreshGear(final,[r],72000,log);
  assert.equal(logs.at(-1).scheduled,false);
  assert.equal(watch.queue,undefined);
  files['row-audit']={time,results:[r],source:report.time,confirmationDue:false};
  const stop={event:'row-gear-change',scheduled:false},done={event:'row-audit',source:report.time,
    time:new Date(70000).toISOString(),passed:1};
  const boot=(history,at=80000)=>{
    const f=trial();
    f.watch.resume(321,f.s,at,()=>{},k=>files[k],history);
    assert.equal(f.watch.candidate,undefined);
    return f.watch.queue;
  };
  const q=boot([stop,done]);
  assert.equal(q.finalGear,true);
  assert.equal(q.confirmations,undefined);
  for(const history of [[done],[stop,{...done,passed:0}],[stop,{...done,source:'wrong'}],
      [{...stop,finalGear:true},done],[stop,done,{event:'row-confirmation-restarted'}],
      [stop,done,{event:'control-change'}],[stop,done,{event:'row-applied'}]])
    assert.equal(boot(history),undefined);
  assert.equal(boot([stop,done],663000),undefined);
  const f=trial(),timestamp=new Date(76000).toISOString();
  const progress=files['row-progress']={...report.resume,roster:1,time:timestamp,earlierOnly:true,
    snapshot:{epoch:1,formation:'0:water',reference:{},time:timestamp},checkpoint:{damages:Array(1024)}};
  f.watch.resume(321,f.s,80000,()=>{},k=>files[k],[stop,done]);
  assert.equal(f.watch.sweep,progress);
  assert.equal(f.watch.queue.finalGear,true);
  await f.poll(81000);
  assert.equal(f.sent[0].snapshot.time,new Date(81000).toISOString());
  assert.equal(f.watch.sweep,progress);
  delete files['row-progress'];
  files['row-audit'].finalGear=true;
  assert.equal(boot([stop,done]),undefined);
});

test('a fresh joint result can renominate only the exact layout after a slow scan consumed half an hour',async()=>{
  const files=await interruptedReview(),source=files['row-review'];
  const at=Date.parse(source.time)+2050000,time=new Date(at-90000).toISOString();
  const before=['a','b','c','d'].map((id,position)=>({id,element:'water',position}));
  const after=before.map(u=>({...u,position:u.position^1}));
  const pick={...source.results[0],positions:{a:1,b:0,c:3,d:2},elements:{}};
  source.results.push(pick);
  const r={time,eligible:true,holdout:{samples:96},guard:{epoch:1,formation:'0:water'},
    before,after,from:48,to:48,equipped:'old',
    native:[[30,40],[10,160],[30,160],[60,160]].map(([seconds,samples])=>({seconds,samples,gain:.1})),
    frames:[{gain:.55},{gain:.38}]};
  const history=[{event:'row-gear-change',scheduled:false},
    {event:'row-audit',source:source.time,time:new Date(at-1000).toISOString(),passed:1}];
  const boot=(patch={},when=at)=>{
    const f=trial();
    files['row-audit']={time,source:source.time,confirmationDue:false,results:[{...r,...patch}]};
    f.watch.resume(321,f.s,when,()=>{},k=>files[k],history);
    assert.equal(f.watch.candidate,undefined);
    return f.watch.queue;
  };
  assert.equal(boot({frames:[{gain:.2},{gain:.05}]}),undefined);
  assert.equal(boot({guard:{epoch:2,formation:'0:water'}}),undefined);
  assert.equal(boot({after:before}),undefined);
  assert.equal(boot({},at+510000),undefined);
  const queue=boot();
  assert.deepEqual(queue.results,[pick]);
  assert.equal(queue.confirmations,undefined);
  assert.equal(queue.finalGear,true);
  const {watch,s}=trial();
  watch.resume(321,s,at,()=>{},k=>files[k],history);
  assert.equal(watch.beforeGearScan(s,at,{}),true);
  assert.equal(watch.beforeGearScan(s,at,{nominee:{}}),false);
  assert.equal(watch.beforeGearScan(s,at+180000,{}),false);
  assert.equal(watch.beforeGearScan({...s,epoch:2},at,{}),false);
  watch.queue=undefined;
  watch.refreshGear(source,[],at,()=>{},[r]);
  assert.deepEqual(watch.queue,queue);
  const final=watch.queue;
  watch.queue=undefined;
  watch.refreshGear(final,[],at+1,()=>{},[r]);
  assert.equal(watch.queue,undefined);
  const recover=(patch={},events=history)=>{
    const f=trial();
    const audit={...files['row-audit'],confirmationDue:true,finalGear:true,...patch};
    f.watch.resume(321,f.s,at,()=>{},k=>k==='row-audit'?audit:files[k],events);
    return f.watch.queue;
  };
  assert.deepEqual(recover(),{...queue,interrupted:true});
  assert.equal(recover({interrupted:true}),undefined);
  assert.equal(recover({confirmationDue:false}),undefined);
  for(const event of ['row-audit-start','row-confirmation-restarted','row-deferred','row-applied','control-change'])
    assert.equal(recover({},[...history,{event}]),undefined);
  // A first pass is published while its one-second delay still holds.
  // The speed scout would otherwise launch before the second capture.
  s.equipped='old';
  s.fever.charge=500;
  watch.next=at+1000;
  watch.queue=queue;
  assert.equal(watch.deferSpeed(s,at),true);
  watch.queue={...queue,prioritizeUntil:at,confirmations:[r]};
  assert.equal(watch.deferSpeed(s,at),true);
  assert.equal(watch.deferSpeed({...s,equipped:'new'},at),false);
  assert.equal(watch.deferSpeed({...s,epoch:2},at),false);
  assert.equal(watch.deferSpeed({...s,focused:true},at),false);
  assert.equal(watch.deferSpeed(s,at,{status:'pending'}),false);
  watch.next=at+100000;
  assert.equal(watch.deferSpeed(s,at+90000),false);
  source.results.push(pick);
  assert.equal(boot(),undefined);
});

test('only a marked four-pair candidate can reserve on the conditional horizon thresholds',()=>{
  const {watch,s}=trial();
  s.fever.charge=800;
  s.equipped='gear';
  const gains={'10s@160':.2407,'30s@160':.1344,'60s@160':.0399};
  const p={joint:true,conditional:true,swaps:Array(4).fill([]),gains};
  watch.epoch=s.epoch;
  watch.layout=JSON.stringify([s.formation,s.positions]);
  watch.queue={time:new Date(0).toISOString(),results:[p]};
  for (const patch of [{conditional:false},{joint:false},{swaps:[[]]},
      ...Object.keys(gains).map((k,i)=>({gains:{...gains,[k]:[.199,.119,.029][i]}}))]){
    watch.queue.results=[{...p,...patch}];
    assert.equal(watch.auditOpening(s,80000),false);
  }
  watch.queue.results=[p];
  assert.equal(watch.auditOpening(s,80000),true);
  watch.child={};
  watch.confirmationStarted=105000;
  const record={time:new Date(1000).toISOString(),eligible:true,from:48,to:48,
    equipped:s.equipped,guard:{formation:s.formation,epoch:s.epoch},holdout:{samples:96},
    before:Array(8).fill({}),after:Array(8).fill({}),conditional:true,
    frames:[{gain:.524},{gain:.254}],
    native:[[30,40,.14],[10,160,.2408],[30,160,.1335],[60,160,.0396]].map(
      ([seconds,samples,gain])=>({seconds,samples,gain}))};
  watch.confirming=record;
  assert.equal(watch.jointConfirmation(s,186000),true);
  assert.equal(watch.holdEquipment(s,null,186000),true);
  assert.equal(watch.jointConfirmation({...s,equipped:'changed'},186000),false);
  assert.equal(watch.jointConfirmation(s,205000),false);
  record.conditional=false;
  assert.equal(watch.jointConfirmation(s,186000),false);
  record.conditional=true;
  record.native[2].gain=.119;
  assert.equal(watch.jointConfirmation(s,186000),false);
});

test('a large last row cannot bury the support panel or drop deferred repairs',()=>{
  const set={support:['s'],choices:['c'],others:Array.from({length:45216},(_,i)=>i),
    paired:[],singles:[],doubles:[],equipped:['e'],established:['p'],donors:['d'],
    mixed:[],older:['o'],earlier:['r']};
  const first=formationOrder(set);
  const before=first.groups.slice(0,-first.deferred.length);
  assert.deepEqual(before.flat(),['s','c','e','p']);
  assert.deepEqual(first.deferred.flat(),['d','o',...set.others,'r']);
  assert.deepEqual(formationOrder(set,undefined,true).groups,first.deferred);
  const prefix={total:45218};
  const legacy=formationOrder(set,prefix,true);
  assert.ok(legacy.legacy);
  assert.deepEqual(legacy.groups.at(-2),['s','c',...set.others]);
  assert.deepEqual(formationOrder(set,{total:45216},true).groups,first.deferred);
  const small=formationOrder({...set,others:[1,2]});
  assert.deepEqual(small.groups[3],['s','c',1,2]);
  assert.deepEqual(small.deferred,[set.earlier]);
});

test('park a mixed prefix across a support nomination and restart only its fresh audit',async()=>{
  const f=trial();
  f.watch.resume(321,f.s,40000,()=>{},()=>{});
  await f.poll();
  const frozen=f.sent[0],checkpoint={damages:Array(1024).fill(30),total:45228};
  f.child.emit('message',{time:frozen.time,progress:checkpoint});
  const files=Object.fromEntries(f.saved);
  const g=trial();
  g.watch.resume(321,g.s,70000,()=>{},k=>files[k]);
  await g.poll(72000);
  const nominee={swaps:[],elements:{a:'wind'},positions:{},gains:{'10s@160':.02,'30s@160':.02,'60s@160':.02}};
  g.child.emit('message',{time:frozen.time,roster:1,deferredEarlier:true,results:[nominee]});
  g.child.emit('exit',0);
  g.sim.damage=60;
  await g.poll(73000);
  assert.equal(g.sent[1].snapshot.reference.damage,60);
  assert.equal(g.watch.sweep.checkpoint,checkpoint);
  Object.assign(files,Object.fromEntries(g.saved));
  const h=trial();
  h.watch.resume(321,h.s,74000,()=>{},k=>files[k]);
  h.sim.damage=80;
  await h.poll(75000);
  assert.equal(h.sent[0].snapshot.reference.damage,80);
  assert.equal(h.sent[0].source,frozen.time);
  assert.equal(h.watch.sweep.checkpoint,checkpoint);
  h.child.emit('message',{source:frozen.time,time:h.sent[0].snapshot.time,results:[
    {time:h.sent[0].snapshot.time,guard:{epoch:1,formation:h.s.formation},eligible:false}]});
  h.child.emit('exit',0);
  await h.poll(210000);
  assert.deepEqual(h.sent[1],{frozen,checkpoint,earlierOnly:true});
  assert.equal(h.watch.candidate,undefined);
});

test('keep a recently saved main repair sweep across the battle wait at minute 15',async()=>{
  const f=trial();
  f.watch.resume(321,f.s,40000,()=>{},()=>{});
  await f.poll();
  const frozen=f.sent[0],checkpoint={damages:Array(32768).fill(30),total:39220,
    signature:'a'.repeat(64),digest:'0'.repeat(64)};
  f.child.emit('message',{time:frozen.time,progress:checkpoint});
  const now=50000+921359;
  const progress={...Object.fromEntries(f.saved)['row-progress'],savedAt:now-49218};
  f.watch.close();
  const restore=(t,data=progress)=>{
    const g=trial();
    g.watch.resume(321,g.s,t,()=>{},k=>k==='row-progress'?data:undefined);
    return g;
  };
  const waiting=restore(now);
  const precedes=(state={},gear={},at=now)=>waiting.watch.beforeGearScan({...waiting.s,...state},at,gear);
  assert.equal(precedes(),true);
  for (const key of ['nominee','review','ready','child']) assert.equal(precedes({},{[key]:{}}),false);
  for (const state of [{epoch:2},{roster:2},{formation:'changed'},{focused:true},{paused:true},
    {phase:'result'},{battleLeft:6},{fever:{running:true}}]) assert.equal(precedes(state),false);
  assert.equal(precedes({},{},progress.savedAt+300001),false);
  // A completed 8,632-row group was only 34 s old at a 15m46s restart.
  const complete={...checkpoint,total:8632,damages:Array(8632).fill(30)};
  const at=50000+946315,medium={...progress,checkpoint:complete,savedAt:at-33683};
  const fresh=restore(at,medium);
  assert.equal(fresh.watch.beforeGearScan(fresh.s,at,{}),true);
  assert.equal(fresh.watch.beforeGearScan(fresh.s,at,{nominee:{}}),false);
  await fresh.poll(at);
  assert.equal(fresh.sent[0].checkpoint,complete);
  for(const patch of [{earlierOnly:true},{savedAt:at-300001},{savedAt:at+1},
      {checkpoint:{...complete,digest:'bad'}},{checkpoint:{...complete,damages:Array(8192)}}])
    assert.equal(restore(at,{...medium,...patch}).watch.sweep,undefined);
  const stale=restore(at,medium);
  await stale.poll(50000+1200001);
  assert.equal(stale.sent[0].checkpoint,undefined);
  const small=restore(50000+899000,{...progress,checkpoint:{...checkpoint,damages:Array(1024)}});
  assert.equal(small.watch.beforeGearScan(small.s,50000+899000,{}),false);
  await waiting.poll(now);
  assert.equal(waiting.sent[0].checkpoint,checkpoint);
  assert.equal(precedes(),false);
  const g=restore(50000+899000);
  await g.poll(now);
  assert.deepEqual(g.sent[0],{frozen,checkpoint});
  g.child.emit('message',{time:frozen.time,roster:1,results:[
    {swaps:[],elements:{a:'wind'},positions:{},gains:{'10s@160':.01,'30s@160':.01,'60s@160':.01}}]});
  g.child.emit('exit',0);
  g.sim.damage=80;
  await g.poll(now+1);
  assert.equal(g.sent[1].snapshot.reference.damage,80);
  assert.equal(g.watch.candidate,undefined);
  const limit=50000+30*60000;
  assert.equal(restore(limit,{...progress,savedAt:limit-300000}).watch.sweep.checkpoint,checkpoint);
  assert.equal(restore(limit+1,{...progress,savedAt:limit}).watch.sweep,undefined);
  for (const patch of [{savedAt:now+1},{savedAt:now-300001},{savedAt:undefined},{earlierOnly:undefined},
      {checkpoint:{...checkpoint,damages:Array(19456)}},{checkpoint:{...checkpoint,signature:'bad'}}])
    assert.equal(restore(now,{...progress,...patch}).watch.sweep,undefined);
  const delayed=restore(now);
  await delayed.poll(progress.savedAt+300001);
  assert.equal(delayed.sent[0].checkpoint,undefined);
  assert.notEqual(delayed.sent[0].time,frozen.time);
});

test('a late main sweep needs a complete sibling and active two-thirds checkpoint on dispatch',async()=>{
  const f=trial();
  f.watch.resume(321,f.s,40000,()=>{},()=>{});
  await f.poll();
  const frozen=f.sent[0],start=Date.parse(frozen.time),now=start+35*60000;
  const sibling={damages:Array(4370).fill(20),total:4370,signature:'b'.repeat(64),digest:'1'.repeat(64)};
  const checkpoint={damages:Array(27648).fill(30),total:39220,signature:'a'.repeat(64),
    digest:'0'.repeat(64),additional:[sibling]};
  f.child.emit('message',{time:frozen.time,progress:checkpoint});
  const progress=Object.fromEntries(f.saved)['row-progress'];
  f.watch.close();
  const restore=(t,patch={},savedAt=t-1)=>{
    const g=trial();
    g.watch.resume(321,g.s,t,()=>{},k=>k==='row-progress'?
      {...progress,savedAt,checkpoint:{...checkpoint,...patch}}:undefined);
    return g;
  };
  // At the earlier restart 18432 + 4370 of 43590 prices were complete.
  const restart=start+20*60000,partial={damages:Array(18432).fill(30)};
  const combined=restore(restart,partial);
  assert.equal(combined.watch.beforeGearScan(combined.s,restart,{}),true);
  await combined.poll(restart+200000);
  assert.deepEqual(combined.sent[0],{frozen,checkpoint:{...checkpoint,...partial}});
  assert.equal(combined.watch.candidate,undefined);
  for (const patch of [{damages:Array(16384)},{additional:[]},{additional:[sibling,sibling]},
      {additional:[{...sibling,signature:checkpoint.signature}]},{additional:[{...sibling,digest:'bad'}]},
      {additional:[{...sibling,damages:Array(4096)}]}])
    assert.equal(restore(restart,{...partial,...patch}).watch.sweep,undefined);
  assert.equal(restore(restart,partial,restart-300001).watch.sweep,undefined);
  const boundary=start+30*60000,cutoff=restore(boundary,partial);
  assert.ok(cutoff.watch.sweep);
  await cutoff.poll(boundary+1);
  assert.equal(cutoff.sent[0].checkpoint,undefined);
  const g=restore(now);
  await g.poll(now+1);
  assert.deepEqual(g.sent[0],{frozen,checkpoint});
  assert.equal(g.watch.candidate,undefined);
  for (const patch of [{damages:Array(25600)},{additional:[]},{additional:null},
      {additional:[{...sibling,damages:Array(4096)}]},{additional:[{...sibling,digest:'bad'}]},
      {additional:[{...sibling,signature:checkpoint.signature}]}])
    assert.equal(restore(now,patch).watch.sweep,undefined);
  assert.equal(restore(now,{},now-300001).watch.sweep,undefined);
  const limit=start+45*60000,late=restore(limit);
  assert.ok(late.watch.sweep);
  await late.poll(limit+1);
  assert.equal(late.sent[0].checkpoint,undefined);
  assert.equal(restore(limit+1).watch.sweep,undefined);
});

test('extend only a substantial deferred coarse prefix, with a fixed deadline and fresh audits',async()=>{
  const f=trial();
  f.watch.resume(321,f.s,40000,()=>{},()=>{});
  await f.poll();
  const frozen=f.sent[0],checkpoint={damages:Array(12288).fill(30),total:45216,
    signature:'a'.repeat(64),digest:'0'.repeat(64)};
  f.child.emit('message',{time:frozen.time,progress:checkpoint});
  const progress={...Object.fromEntries(f.saved)['row-progress'],earlierOnly:true};
  f.watch.close();
  const restore=(data=progress,age=20*60000)=>{
    const h=trial();
    h.watch.resume(321,h.s,50000+age,()=>{},k=>k==='row-progress'?data:undefined);
    return h;
  };
  const g=restore();
  await g.poll(50000+45*60000);
  assert.deepEqual(g.sent[0],{frozen,checkpoint,earlierOnly:true});
  g.child.emit('message',{time:frozen.time,roster:1,earlierOnly:true,results:[
    {swaps:[],elements:{a:'wind'},positions:{},gains:{'10s@160':.01,'30s@160':.01,'60s@160':.01}}]});
  g.child.emit('exit',0);
  g.sim.damage=80;
  await g.poll(50001+45*60000);
  assert.equal(g.sent[1].snapshot.reference.damage,80);
  assert.equal(g.watch.candidate,undefined);
  for (const patch of [{total:30000},{damages:Array(11264)},{damages:Array(13000)},
    {damages:Array(46080)},{digest:''},{signature:undefined}]) {
    assert.equal(restore({...progress,checkpoint:{...checkpoint,...patch}}).watch.sweep,undefined);
  }
  assert.equal(restore({...progress,earlierOnly:false}).watch.sweep,undefined);
  assert.equal(restore(progress,45*60000+1).watch.sweep,undefined);
  const late=75*60000,now=50000+late;
  const additional={...checkpoint,total:15625,signature:'b'.repeat(64)};
  const dual={...progress,savedAt:now-300000,checkpoint:{...checkpoint,
    damages:Array(checkpoint.total).fill(30),additional:[additional]}};
  const multi=restore(dual,late);
  assert.equal(multi.watch.sweep,dual);
  await multi.poll(now);
  assert.equal(multi.sent[0].checkpoint,dual.checkpoint);
  assert.equal(multi.watch.candidate,undefined);
  assert.equal(restore({...dual,savedAt:now},late+1).watch.sweep,undefined);
  for (const bad of [{savedAt:now+1},{savedAt:now-300001},{savedAt:undefined},
    {checkpoint:{...checkpoint,additional:[additional]}},
    {checkpoint:{...dual.checkpoint,additional:[checkpoint]}},
    {checkpoint:{...dual.checkpoint,additional:[{...additional,digest:'bad'}]}},
    {checkpoint:{...dual.checkpoint,additional:undefined}}])
    assert.equal(restore({...dual,...bad},late).watch.sweep,undefined);
  const delayed=restore();
  await delayed.poll(50001+45*60000);
  assert.equal(delayed.sent[0].checkpoint,undefined);
  assert.notEqual(delayed.sent[0].frozen.time,frozen.time);
});
