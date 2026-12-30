import test from 'node:test';
import assert from 'node:assert/strict';
import {RowGearPrices,gearPanelIssues,confirmGearEvidence,gearEvidence,reviewGear,priceGear} from '../gear-evidence.mjs';
import {tryGear} from '../gear-trial.mjs';

const gear=instanceId=>({instanceId,ownerUnitId:'x',slot:'weapon',quality:5});
function sample() {
  return {
    time:new Date().toISOString(),epoch:4,reference:{damage:1000,dps:{x:1}},
    world:{units:{x:{id:'x',name:'X',position:1,element:'wind',permanentItemUses:{},constellation:1}},
      stars:{byUnit:{}},satellite:{byUnit:{}},pinboard:{placed:[]},relics:{revision:0},
      sacraments:{revision:0},achievements:{earned:{}},
      equipment:{byUnit:{x:{items:[gear('a')],equipped:{weapon:'a'}}}}},
    pool:{x:[gear('b')]}
  };
}
const workers=(s,run)=>run(async({frames,gear,seedStart,gearControl})=>gearControl?
  {damage:s.reference.damage,control:s.reference}:frames?
  {seedStart,samples:160,seconds:30,carry:false,firstTen:Array(160).fill(gear?102:100),
    results:Array(160).fill(gear?306:300)}:gear?{damage:1020}:s.reference);
const review=s=>reviewGear(s,'X','weapon','b',500,workers);

test('review needs the native reference, two separate replay blocks and each horizon',async()=>{
  const s=sample(), d=await review(s);
  assert.equal(d.eligible,true);
  assert.deepEqual(d.blocks.map(b=>b.seedStart),[500,660]);
  for(const mutate of [
    q=>q.panels.pop(), q=>q.pairs.pop(), q=>q.pairs[1].forEach(p=>p.seedStart--),
    q=>q.pairs[1][1].seedStart++, q=>q.pairs[1][0].firstTen.pop(),
    q=>q.pairs[0][1].results.fill(0), q=>q.pairs[0][0].carry=true,
    q=>q.pairs[0][1].firstTen='1'.repeat(160)
  ]) {
    const q=structuredClone(d);
    mutate(q);
    assert.throws(()=>gearEvidence(q));
  }
  await assert.rejects(reviewGear(s,'X','weapon','b',-1,workers));
  await assert.rejects(reviewGear(s,'X','weapon','b',500,(_,run)=>run(()=>({damage:999}))));
  s.pool.x[0].quality=4;
  await assert.rejects(review(s));
});

test('recompute from raw pairs, reject insufficient wins, high variance, weak halves or panel',async()=>{
  const s=sample(),d=await review(s);
  for(const mutate of [
    q=>q.panels[2][1]=1000,
    q=>q.pairs[0][1].firstTen.fill(98,0,79),
    q=>q.pairs[0][1].firstTen.forEach((_,i,a)=>a[i]=i%2?104:100),
    q=>q.pairs[1][1].results[0]=90000,
    q=>q.pairs[1][1].results.fill(301)
  ]) {
    const q=structuredClone(d);
    mutate(q);
    assert.equal(gearEvidence(q).eligible,false);
    assert.equal(confirmGearEvidence(q,s,s.epoch,Date.now()),undefined);
  }
});

test('only the same build and control epoch within the fifteen minute review window qualify',async()=>{
  const s=sample(),d=JSON.parse(JSON.stringify(await review(s))),t=Date.parse(s.time);
  assert.ok(confirmGearEvidence(d,s,4,t));
  for(const [epoch,at] of [[3,t],[4,t-1],[4,t+900000],[undefined,t]])
    assert.equal(confirmGearEvidence(d,s,epoch,at),undefined);
  assert.equal(confirmGearEvidence(null,s,4,t),undefined);
  for(const mutate of [
    w=>w.stars.byUnit.x={count:1}, w=>w.units.x.position++,
    w=>w.units.x.permanentItemUses.attack_up=1,w=>w.equipment.byUnit.x.equipped.weapon='c',
    w=>w.pinboard.placed.push({}),w=>w.achievements.earned.v=true,w=>w.asterism={units:{x:{lights:'c'}}}
  ]){
    const other=structuredClone(s);
    mutate(other.world);
    assert.equal(confirmGearEvidence(d,other,4,t),undefined);
  }
  s.pool.x[0].locked=true;
  assert.equal(confirmGearEvidence(d,s,4,t),undefined);
});

test('reviewed trial still requires a fresh forecast, free control, exact slot and readback',async()=>{
  for(const mode of ['ok','focus','weak','wrong','stale','invite','ordinary','live','dps','late','roster','takeover']){
    const s=sample(),d=await review(s);
    const state={epoch:4,view:'home',mode:'normal',phase:'result',resultLeft:9,invites:[],
      fever:{charge:900},worn:{x:{weapon:'a'}}};
    const writes=[];
    if(mode==='invite')state.waiting=[[5,18]];
    if(mode==='stale')s.world.units.x.element='fire';
    const api={canWear:true,read:async()=>state,capture:async pool=>{
      assert.equal(pool,true);
      if(mode==='focus')state.focused=true;
      return s;
    },simulate:async(_,n,_e,_p,seconds,g)=>{
      if (mode==='ordinary') {
        assert.equal(n,80);
        return {epoch:4,damage:g?102:100};
      }
      assert.equal(n,40);
      assert.equal(g,undefined);
      return {epoch:4,damage:mode==='live'?999:1000,
        units:mode==='roster'?[]:[{id:'x',dps:mode==='dps'?2:1}]};
    },wear:async c=>{assert.equal(mode,'ok');state.worn.x.weapon=c.to;return true;}};
    const change=mode==='wrong'?{...d.change,to:'c'}:d.change;
    const run=tryGear(api,structuredClone(state),change,false,r=>writes.push(r.status),()=>false,
      false,mode==='ordinary'?undefined:d,async(snapshot,run)=>{
        assert.equal(snapshot,s);
        const result=await run(async({gear,seconds,samples,gearControl})=>{
          if (gearControl) return {damage:100,control:s.reference};
          assert.equal(samples,160);
          return {damage:gear && !(mode==='weak' && seconds===30)?102:100};
        });
        if (mode==='late')state.resultLeft=1;
        if (mode==='takeover')state.epoch++;
        return result;
      });
    if(mode==='ok') assert.ok((await run).evidence.eligible);
    else await assert.rejects(run);
    assert.deepEqual(writes,mode==='ok'?['pending','active']:[]);
  }
});

test('a slow worker cannot hold the pilot lock past its settlement budget',async()=>{
  const s=sample(),d=await review(s),jobs=[];
  let closed=false;
  const stalled=async(_,run)=>{
    try { return await run(({seconds,samples})=>{
      jobs.push([seconds,samples]);
      return new Promise(()=>{});
    }); } finally { closed=true; }
  };
  await assert.rejects(priceGear(s,d.change,()=>s.reference,stalled,50),/timed out/);
  assert.deepEqual(jobs,[[30,160],[30,160],[10,160],[10,160]]);
  assert.equal(closed,true);
  await assert.rejects(priceGear(s,d.change,()=>assert.fail(),workers,0),/timed out/);
});

test('post-30 damage scale supports same-quality verification and still rejects overflow',async()=>{
  const s=sample(),report=await review(s);
  report.panels=report.panels.map(row=>row.map(n=>n*1e16));
  assert.equal(gearEvidence(report).eligible,true);
  report.panels[1][1]=Number.MAX_VALUE;
  assert.throws(()=>gearEvidence(report));
});

test('direct support is kept in the gear shortlist even with negligible personal damage',async()=>{
  const {gearFocus}=await import('../gear-scout.mjs');
  const {nominateGear,GearWatch}=await import('../gear-watch.mjs');
  const s=sample();
  for(const id of ['a','b']){
    s.world.units[id]={id};
    s.pool[id]=[];
    s.reference.dps[id]=0;
  }
  assert.deepEqual(Object.keys(gearFocus(s,u=>u.id==='a').pool),['x','a']);
  const change={name:'support'};
  const gains={'10s80':.018,'30s80':.02,'10s160':.023,'30s160':.025,'60s160':.026};
  assert.equal(nominateGear([{change,gains}]),change);
  gains['60s160']=-.01;
  assert.equal(nominateGear([{change,gains}]),undefined);
  const watcher=new GearWatch();
  watcher.ready={time:s.time,epoch:1};
  const live={epoch:2,mode:'normal',view:'home',invites:[],fever:{},phase:'result'};
  await watcher.poll({canWear:true},live,Date.now(),null,null,null,()=>false);
  assert.equal(watcher.ready,undefined);
});

test('carry only an available gear identity across doses and reprice on a new protected snapshot',async()=>{
  const {GearWatch}=await import('../gear-watch.mjs');
  const {EventEmitter}=await import('node:events');
  for (const kind of ['apply','partner','stale','takeover','timeout','locked','other','failed','refused']) {
    const source=sample(),at=Date.now()-2000,seen=[],events=[],changes=[];
    const state={epoch:4,view:'home',mode:'normal',phase:'battle',battleLeft:9,invites:[],formation:'f',
      equipped:'original',fever:{charge:200},nextSeal:35,worn:{x:{weapon:'a'}}};
    const api={canWear:true,read:async()=>state,capture:async()=>structuredClone(source),
      simulate:async()=>({epoch:4,damage:1000,units:[{id:'x',dps:1}]}),
      wear:async change=>{assert.ok(['apply','partner'].includes(kind));state.worn.x.weapon=change.to;return true;}};
    const spawn=()=>{
      const thread=new EventEmitter();
      thread.send=data=>seen.push(data);
      thread.kill=()=>thread.emit('exit');
      return thread;
    };
    const watch=new GearWatch(spawn,workers);
    const log=e=>events.push(e.event);
    let prior;
    if (kind==='partner') {
      state.worn.y={jewel:'old'};
      prior={status:'active',change:{unitId:'y',slot:'jewel',to:'old'},samples:160,
        at:at-400000,until:at+1400000,evidence:gearEvidence(await review(source))};
    }
    const poll=now=>watch.poll(api,structuredClone(state),now,prior,t=>{
      assert.deepEqual(t.partner,prior);
      changes.push(t.status);
    },log,()=>false);
    await poll(at);
    assert.equal(seen[0].protectedId,prior?.change.unitId);
    assert.equal(watch.protect(state,at,log),false);
    const old=await review(seen[0].snapshot);
    watch.child.emit('message',{pick:old.change,checked:1});
    watch.child.emit('exit');
    source.world.units.x.permanentItemUses.attack_up=50;
    if (kind==='locked') source.pool.x[0].locked=true;
    await poll(at+1000);
    if (kind==='locked') {
      assert.equal(seen.length,1);
      assert.equal(events.at(-1),'gear-discarded');
      continue;
    }
    assert.equal(watch.protect(state,at+1100,log),true);
    assert.equal(seen[1].snapshot.world.units.x.permanentItemUses.attack_up,50);
    assert.deepEqual(seen[1].pick,old.change);
    const fresh=await review(seen[1].snapshot);
    if (kind==='takeover'||kind==='timeout') {
      state.focused=kind==='takeover';
      assert.equal(watch.protect(state,at+(state.focused?1200:181000),log),false);
      assert.equal(watch.child,undefined);
      assert.equal(events.at(-1),'gear-discarded');
      continue;
    }
    if (kind==='other') fresh.change.to='wrong';
    if (kind==='refused') fresh.eligible=false;
    watch.child.emit('message',kind==='failed'?{error:'interrupted'}:{report:fresh});
    watch.child.emit('exit');
    if (['other','failed','refused'].includes(kind)) {
      assert.equal(watch.protect(state,at+1300,log),false);
      assert.equal(watch.ready,undefined);
      continue;
    }
    Object.assign(state,{phase:'result',resultLeft:9.6});
    assert.equal(watch.protect(state,at+1400,log),true);
    if (kind==='stale') {
      source.world.units.x.permanentItemUses.attack_up++;
      await assert.rejects(poll(at+1500),/Stale/);
      assert.deepEqual(changes,[]);
    } else {
      await poll(at+1500);
      assert.deepEqual(changes,['pending','active']);
      assert.equal(state.worn.x.weapon,'b');
      assert.equal(events.at(-1),'gear-applied');
    }
    assert.equal(watch.protect(state,at+1600,log),false);
  }
});

test('a Q6 swap needs full independent evidence and a fresh current control before intent',async()=>{
  const s=sample();
  s.pool.x[0].quality=s.world.equipment.byUnit.x.items[0].quality=6;
  const report=await review(s);
  const state={epoch:4,mode:'normal',view:'home',phase:'result',resultLeft:9,
    invites:[],fever:{charge:0},worn:{x:{weapon:'a'}}};
  const writes=[];
  const api={canWear:true,read:async()=>state,capture:async()=>s,
    simulate:async()=>({epoch:4,damage:1000,units:[{id:'x',dps:1}]}),
    wear:async(change,guard)=>{
      assert.equal(guard.reviewedSix,true);
      assert.deepEqual(writes,['pending']);
      state.worn.x.weapon=change.to;
      return true;
    }};
  const run=(proof,recover=false)=>tryGear(api,state,report.change,false,x=>writes.push(x.status),
    ()=>false,recover,proof,workers);
  await assert.rejects(run(),/Q1-Q5/);
  await assert.rejects(run(undefined,true),/Q1-Q5/);
  await assert.rejects(run({...report,pairs:report.pairs.slice(1)}));
  assert.deepEqual(writes,[]);
  assert.equal((await run(report)).status,'active');
  assert.deepEqual(writes,['pending','active']);
});

test('only an already nominated high-gain item can start read-only confirmation during a dose study',async()=>{
  const {GearWatch}=await import('../gear-watch.mjs');
  const {EventEmitter}=await import('node:events');
  const now=Date.now(),source=sample(),report=await review(source),sent=[],events=[];
  const watch=new GearWatch(()=>Object.assign(new EventEmitter(),{send:m=>sent.push(m)}));
  const base={epoch:4,formation:'f',progress:'p',equipped:'gear'};
  const s={...base,view:'home',mode:'normal',phase:'battle',battleLeft:9,fever:{charge:600},
    endTick:500,invites:[],nextSeal:36,worn:{x:{weapon:'a'}},items:{attack_up:2,crit_mult_up:0}};
  const study={...base,lastTick:400,after:[{}]};
  const gains={'10s80':.03,'30s80':.05,'10s160':.08,'30s160':.095,'60s160':.08};
  const offer={...base,pick:report.change,gains,best:gains,at:now-100000};
  const api={canWear:true,read:async()=>s,capture:async()=>structuredClone(source),
    simulate:async()=>({epoch:4,damage:1000,units:[{id:'x',dps:1}]}),wear:()=>assert.fail()};
  const run=()=>watch.poll(api,s,now,null,()=>assert.fail(),e=>events.push(e),()=>false,study);
  await run();
  assert.equal(sent.length,0);
  for (const change of [{gains:null},{gains:{...gains,'10s80':.029}},{at:now-900000},{epoch:9}]) {
    watch.nominee={...offer,...change};
    await run();
    assert.equal(sent.length,0);
  }
  watch.nominee=offer;
  for (const diff of [{paused:true},{focused:true},{phase:'result'},{battleLeft:6},{worn:{}},{waiting:[[2,150]]},
    {endTick:600},{progress:'changed'},{items:{attack_up:4,crit_mult_up:0}}])
    assert.equal(watch.duringStudy({...s,...diff},study,now),false);
  for (const after of [[],[{},{},{}]]) assert.equal(watch.duringStudy(s,{...study,after},now),false);
  assert.equal(watch.duringStudy(s,{...study,after:[{},{}]},now),true);
  await run();
  assert.equal(sent.length,1);
  assert.deepEqual(sent[0].pick,report.change);
  assert.equal(events[0].observations,1);
  assert.equal(events[0].wait,100000);
  watch.child.emit('message',{report:await review(sent[0].snapshot)});
  watch.child.emit('exit');
  Object.assign(s,{phase:'result',resultLeft:10});
  await run();
  assert.equal(watch.ready.eligible,true);
});

test('price upstream support even if the intermediate unit has no spare gear',async()=>{
  const {gearFocus}=await import('../gear-scout.mjs');
  const s=sample();
  s.world.units.x.position=32;
  for (const [id,position] of [['far',40],['indirect',39],['direct',38],['other',37]]) {
    s.world.units[id]={id,position};
    if (id!=='direct') s.pool[id]=[{slot:'jewel'}];
    s.reference.dps[id]=0;
  }
  const routes=new Map([[38,32],[39,38],[40,39],[37,40]]);
  const check=()=>{
    const focus=gearFocus(s,(_,from,to)=>routes.get(from)===to);
    assert.deepEqual(Object.keys(focus.pool).sort(),['indirect','x']);
    assert.equal(focus.pool.indirect,s.pool.indirect);
    assert.equal(focus.world,s.world);
  };
  check();
  s.world.units=Object.fromEntries(Object.entries(s.world.units).reverse());
  check();
  routes.delete(38);
  assert.deepEqual(Object.keys(gearFocus(s,(_,from,to)=>routes.get(from)===to).pool),['x']);
});

test('two independent owners keep separate terms and a pending receipt protects both',async()=>{
  const {canPairGear,filterTrial,gearTrials,monitorTrial,permitsRowReview}=await import('../gear-trial.mjs');
  const s=sample(),report=await review(s),now=Date.now();
  const state={epoch:4,mode:'normal',view:'home',phase:'result',resultLeft:9,
    invites:[],fever:{charge:0},worn:{x:{weapon:'a'},y:{jewel:'d'}}};
  const first={change:{unitId:'y',slot:'jewel',from:'c',to:'d'},status:'active',samples:160,
    evidence:gearEvidence(report),at:now-400000,until:now+1400000};
  assert.equal(canPairGear(first,state,now,report.change),true);
  for (const patch of [{at:now-100},{until:now+180000},{samples:80},{status:'pending'},
    {evidence:{eligible:true}},{recovered:true},{undo:true}])
    assert.equal(canPairGear({...first,...patch},state,now,report.change),false);
  assert.equal(canPairGear(first,state,now,first.change),false);
  const writes=[],api={canWear:true,read:async()=>state,capture:async()=>s,
    simulate:async()=>({epoch:4,damage:1000,units:[{id:'x',dps:1}]}),
    wear:async change=>{state.worn.x.weapon=change.to;return true;}};
  const run=previous=>tryGear(api,state,report.change,false,x=>writes.push(structuredClone(x)),
    ()=>false,false,report,workers,previous);
  await assert.rejects(run({...first,status:'pending'}),/protected/);
  assert.equal(writes.length,0);
  const second=await run(first);
  assert.deepEqual(writes.map(t=>t.status),['pending','active']);
  assert.deepEqual(writes[0].partner,first);
  assert.deepEqual(second.partner,first);
  assert.equal(canPairGear(second,state,now+300000),false);
  const req={action:'equip',bestUnits:['x','y','y','z']};
  assert.equal(filterTrial(req,writes[0],req).action,'cancel');
  assert.deepEqual(filterTrial(req,second,req),{...req,omitOwner:'x',omitPartner:'y'});
  assert.equal(filterTrial({...req,omitInactive:['z']},second,req).action,'cancel');
  assert.equal(filterTrial({...req,bestUnits:['y','z']},second,req).action,'cancel');
  assert.deepEqual(gearTrials(second).map(t=>monitorTrial(t,state,first.until)),[undefined,'expired']);
  second.status='slot-changed';
  assert.equal(permitsRowReview(second,state,undefined,now+2000),false);
  assert.deepEqual(filterTrial(req,second,req),{...req,omitOwner:'y'});
  state.worn.y.jewel='manual';
  assert.equal(monitorTrial(second.partner,state,now+1),'slot-changed');
});

test('explain the failing independent gear block without saving the replay or inventory',async()=>{
  const data=await review(sample());
  assert.deepEqual(gearPanelIssues(data),[]);
  const row=data.blocks[1].short;
  Object.assign(row,{gain:.0385,standardError:.021,wins:80,halves:[.08,-.003]});
  const [issue]=gearPanelIssues(data);
  assert.deepEqual(issue,{seedStart:660,seconds:10,failed:['error','wins','halves'],
    gain:.0385,standardError:.021,wins:80,halves:[.08,-.003]});
  assert.equal(gearPanelIssues({...data,native:[.08,.07,0]})[0].reason,'native');
  data.blocks[1].seedStart--;
  assert.equal(gearPanelIssues(data)[0].reason,'seeds');
});

test('two independently renewed terms admit one reviewed Q6 carry and survive its undo',async()=>{
  const {canPairGear,gearTrials,filterTrial}=await import('../gear-trial.mjs');
  const {carrySixPool}=await import('../gear-watch.mjs');
  const s=sample(),now=Date.now();
  s.pool.x[0].quality=s.world.equipment.byUnit.x.items[0].quality=6;
  const report=await review(s);
  const term=unitId=>({status:'active',change:{unitId,slot:'jewel',from:'old',to:'current'},
    at:now-2400000,until:now+1200000,samples:160,evidence:gearEvidence(report),
    review:{renew:true,at:now-600000,epoch:4,samples:80,estimates:[10,30].map(seconds=>({
      seconds,pass:true,current:110,prior:100}))}});
  const state={epoch:4,mode:'normal',view:'home',phase:'result',resultLeft:9,
    invites:[],fever:{charge:0},worn:{x:{weapon:'a'},y:{jewel:'current'},z:{jewel:'current'}}};
  const pair={...term('y'),partner:term('z')};
  const admitted=t=>canPairGear(t,state,now,report.change);
  assert.equal(admitted(pair),true);
  assert.equal(canPairGear(pair,state,now,{...report.change,quality:5}),false);
  assert.equal(admitted({...pair,partner:term('y')}),false);
  for (const patch of [{epoch:5},{renew:false},{at:now+1},{estimates:[]},{samples:10}])
    assert.equal(admitted({...pair,partner:{...pair.partner,review:{...pair.partner.review,...patch}}}),false);
  assert.deepEqual(carrySixPool({pool:{x:[...s.pool.x,gear('c')],y:s.pool.x},
    reference:{damage:3000,dps:{x:95,y:5}}}),s.pool);
  assert.deepEqual(carrySixPool({pool:s.pool,reference:{damage:3000,dps:{x:80,y:20}}}),{});
  const writes=[],api={canWear:true,read:async()=>state,capture:async()=>s,
    simulate:async()=>({epoch:4,damage:1000,units:[{id:'x',dps:1}]}),
    wear:async(change,guard)=>{assert.ok(guard.reviewedSix);state.worn.x.weapon=change.to;return true;}};
  const save=r=>writes.push(structuredClone(r));
  const current=await tryGear(api,state,report.change,false,save,()=>false,false,report,workers,pair);
  assert.equal(current.partner.partner,undefined);
  assert.deepEqual(gearTrials(current).map(t=>t.change.unitId),['x','y','z']);
  assert.equal(canPairGear(current,state,now+300000),false);
  assert.equal(canPairGear(writes[0],state,now),false);
  const req={action:'equip',bestUnits:['x','y','z','other']};
  assert.equal(filterTrial(req,current,req).action,'cancel');
  const undone=await tryGear(api,state,{...report.change,from:'b',to:'a'},true,save,
    ()=>false,false,undefined,workers,current);
  assert.deepEqual(gearTrials(undone).map(t=>t.status),['restored','active','active']);
  assert.deepEqual(undone.third,pair.partner);
});

test('a large Q6 shortlist forwards only the identity after both 40-sample screens',async()=>{
  const {largeCarryPick}=await import('../gear-watch.mjs');
  const s=sample();
  s.pool.x[0].quality=s.world.equipment.byUnit.x.items[0].quality=6;
  s.pool.x.push({...s.pool.x[0],instanceId:'c'});
  const workers=(short,long)=>async(data,run)=>run(async({seconds,samples,gear})=>{
    assert.equal(samples,40);
    if (!gear) return data.reference;
    return {damage:gear.to==='c'?(seconds===10?short:long):1050};
  });
  const p=await largeCarryPick(s,workers(1500,3000));
  assert.equal(p.pick.to,'c');
  assert.equal(p.checked,2);
  assert.equal(p.gains,undefined);
  assert.equal(p.eligible,undefined);
  assert.equal(await largeCarryPick(s,workers(1100,3000)),undefined);
  assert.equal(await largeCarryPick(s,workers(1500,1100)),undefined);
  await assert.rejects(largeCarryPick(s,(d,run)=>run(async()=>({damage:999}))),/drift/);
});

test('a star during confirmation requeues only the Q6 identity twice, never across control or loadout changes',async()=>{
  const {GearWatch}=await import('../gear-watch.mjs');
  const w=new GearWatch(),now=Date.now(),pick={unitId:'x',name:'X',slot:'weapon',from:'a',to:'b',quality:6};
  const state={mode:'normal',view:'home',epoch:4,formation:'f',equipped:'e',invites:[],fever:{charge:0},
    collection:{revision:6,starRevision:9},worn:{x:{weapon:'a'}}};
  const event=[],offer={pick,checked:1,at:now-50000,best:{},gains:{},epoch:4,formation:'f'};
  function attempt(candidate,changes={}) {
    w.review={at:now-500,offer:candidate,stars:8,board:6,epoch:4,formation:'f',equipped:'e'};
    w.ready={eligible:true};
    assert.equal(w.protect({...state,...changes},now,r=>event.push(r)),false);
    assert.equal(w.ready,undefined);
    return w.nominee;
  }
  const first=attempt(offer);
  assert.deepEqual(first.pick,pick);
  assert.equal(first.gains,undefined);
  assert.equal(first.best,undefined);
  assert.equal(first.at,offer.at);
  const second=attempt(first);
  assert.equal(second.retries,2);
  assert.equal(attempt(second),undefined);
  assert.equal(attempt(offer,{collection:{revision:7,starRevision:8}}).retries,1);
  for (const diff of [{epoch:5},{focused:true},{paused:true},{equipped:'other'},{formation:'other'},
      {worn:{}},{collection:{revision:7}}]) assert.equal(attempt(offer,diff),undefined);
  assert.equal(attempt({...offer,at:now-900000}),undefined);
  assert.equal(attempt({...offer,pick:{...pick,quality:5}}),undefined);
});

test('board inventory may advance a gear confirmation without refreshing its deadline',async()=>{
  const {GearWatch}=await import('../gear-watch.mjs');
  const now=Date.now(),w=new GearWatch(),events=[],log=e=>events.push(e);
  const review={at:now-179000,board:8,stars:2,epoch:4,formation:'f',equipped:'e',progress:'mounted'};
  const s={mode:'normal',view:'home',epoch:4,formation:'f',equipped:'e',invites:[],fever:{charge:0},
    collection:{revision:10,starRevision:2},progress:'mounted'};
  w.review={...review};
  const ready=w.ready={eligible:true};
  assert.ok(w.protect(s,now,log));
  assert.ok(w.protect(s,now+999,log));
  assert.equal(w.ready,ready);
  assert.deepEqual(events.map(e=>[e.event,e.from,e.to]),[['gear-review-kept',8,10]]);
  assert.equal(w.protect(s,now+1000,log),false);
  assert.equal(w.ready,undefined);
  for (const diff of [{focused:true},{paused:true},{progress:'new mount'},{progress:undefined},
    {collection:{revision:9,starRevision:3}},{collection:{revision:7,starRevision:2}},
    {collection:{revision:10.5,starRevision:2}},{equipped:'other'},{formation:'other'},{epoch:5}]) {
    w.review={...review};
    assert.equal(w.protect({...s,...diff},now,log),false);
  }
  for (const progress of [undefined,'']) {
    w.review={...review,progress};
    assert.equal(w.protect({...s,progress},now,log),false);
  }
});

test('an exact collection drop on the wear settlement invalidates even a finished price',async()=>{
  const {GearWatch}=await import('../gear-watch.mjs');
  for (const kind of ['sacrament','relic','star']) {
    const w=new GearWatch(),now=Date.now(),pick={unitId:'x',slot:'weapon',from:'a',to:'b',quality:6};
    const s={mode:'normal',view:'home',phase:'result',epoch:4,formation:'f',equipped:'e',invites:[],
      fever:{charge:0},collection:{revision:6,starRevision:8},worn:{x:{weapon:'a'}},
      progress:'after',beforeCollection:'original',collectionDrops:[kind]};
    w.review={at:now-155000,offer:{pick,at:now-180000},stars:8,board:6,epoch:4,
      formation:'f',equipped:'e',progress:'original'};
    w.ready={eligible:true,change:pick};
    const log=[];
    assert.equal(w.protect(s,now,x=>log.push(x)),false);
    assert.deepEqual(log[0].drops,[kind]);
    assert.equal(w.ready,undefined);
    assert.equal(w.review,undefined);
    assert.equal(w.nominee.pick,pick);
    assert.equal(w.nominee.retries,1);
  }
});

test('an overwhelming Q6 still requires full independent panels and a matched fresh 40-pair reprice',async()=>{
  const {strongSix}=await import('../gear-evidence.mjs');
  const {canPairGear}=await import('../gear-trial.mjs');
  const snapshot=sample();
  snapshot.pool.x[0].quality=snapshot.world.equipment.byUnit.x.items[0].quality=6;
  const proof=await reviewGear(snapshot,'X','weapon','b',500,(s,run)=>run(async req=>{
    if (req.frames) {
      assert.equal(req.samples,160);
      return {seedStart:req.seedStart,samples:160,seconds:30,carry:false,
        firstTen:Array(160).fill(req.gear?400:100),results:Array(160).fill(req.gear?1200:300)};
    }
    if(req.gear) assert.equal(req.samples,160);
    return req.gear?{damage:4000}:s.reference;
  }));
  assert.ok(strongSix(proof.change,proof));
  assert.equal(strongSix({...proof.change,quality:5},proof),false);
  for (const patch of [{wins:143},{halves:[.09,2]},{standardError:.6},{gain:.19}]) {
    const weak=structuredClone(proof);
    Object.assign(weak.blocks[1].full,patch);
    assert.equal(strongSix(proof.change,weak),false);
  }
  for (const failure of ['live','weak',null]) {
    const s={epoch:4,view:'home',mode:'normal',phase:'result',resultLeft:9,invites:[],
      fever:{charge:30},worn:{x:{weapon:'a'}}};
    const writes=[],jobs=[];
    const api={canWear:true,read:async()=>s,capture:async()=>snapshot,
      simulate:async()=>({epoch:4,damage:1000,units:[{id:'x',dps:failure==='live'?2:1}]}),
      wear:async c=>{s.worn.x.weapon=c.to;return true;}};
    const run=()=>tryGear(api,s,proof.change,false,r=>writes.push(structuredClone(r)),
      ()=>false,false,proof,(m,cb)=>cb(async req=>{
        jobs.push(req);
        return req.gear?{damage:failure==='weak'?2400:4000}:m.reference;
      }));
    if (failure) {
      await assert.rejects(run(),/mismatch|Insufficient/);
      assert.deepEqual(writes,[]);
    } else {
      const trial=await run();
      assert.equal(trial.samples,40);
      assert.equal(s.worn.x.weapon,'b');
      assert.equal(canPairGear(trial,s,trial.at+200000),true);
      trial.estimates[1].after=2000;
      assert.equal(canPairGear(trial,s,trial.at+200000),false);
    }
    assert.equal(jobs.length,4);
    assert.ok(jobs.every(job=>job.samples===40 && job.gearPanel===true));
  }
});

test('a proven carry can test only its other Q6 slot with two current renewals and a live DPS lead',async()=>{
  const {canPairGear,gearTrials,filterTrial}=await import('../gear-trial.mjs');
  const {carrySixPool}=await import('../gear-watch.mjs');
  const m=sample(),now=Date.now(),owner=m.world.equipment.byUnit.x;
  m.reference={damage:3000,dps:{x:95}};
  owner.items[0].quality=6;
  owner.items.push({...gear('k'),slot:'jewel',quality:6});
  owner.equipped.jewel='k';
  const jewel={...gear('j'),slot:'jewel',quality:6};
  m.pool.x=[{...gear('b'),quality:6},jewel];
  const runners=(s,run)=>run(async r=>r.frames?
    {seedStart:r.seedStart,samples:160,seconds:30,carry:false,
      firstTen:Array(160).fill(r.gear?150:100),results:Array(160).fill(r.gear?450:300)}:
    r.gear?{damage:4500}:s.reference);
  const proof=await reviewGear(m,'X','weapon','b',500,runners);
  const renewal=unitId=>({status:'active',change:{unitId,slot:'jewel',from:'prev',to:'equipped'},
    at:now-2400000,until:now+1200000,samples:160,evidence:gearEvidence(proof),
    review:{renew:true,at:now-600000,epoch:4,samples:80,estimates:[10,30].map(seconds=>({
      seconds,pass:true,current:110,prior:100}))}});
  const lead={status:'active',change:proof.change,epoch:4,samples:40,evidence:gearEvidence(proof),
    at:now-300000,until:now+1500000,partner:renewal('y'),third:renewal('z'),
    estimates:[10,30].map(seconds=>({seconds,before:3000,after:4500}))};
  owner.equipped.weapon='b';
  owner.items[0]=m.pool.x[0];
  const state={epoch:4,mode:'normal',view:'home',phase:'result',resultLeft:9,invites:[],fever:{charge:0},
    worn:{x:{weapon:'b',jewel:'k'},y:{jewel:'equipped'},z:{jewel:'equipped'}}};
  const report=await reviewGear(m,'X','jewel','j',1000,runners);
  const c=report.change;
  assert.deepEqual(carrySixPool(m,lead.change),{x:[jewel]});
  assert.deepEqual(carrySixPool(m,{...lead.change,unitId:'y'}),{});
  assert.equal(canPairGear(lead,state,now),true);
  assert.equal(canPairGear(lead,state,now,c),true);
  assert.equal(canPairGear({...lead,epoch:undefined},state,now,c),true);
  assert.equal(canPairGear(lead,state,lead.at+179999,c),false);
  for(const diff of [{unitId:'w'},{slot:'weapon',from:'b'},{quality:5},{from:'stale'}])
    assert.equal(canPairGear(lead,state,now,{...c,...diff}),false);
  for(const diff of [{epoch:3},{review:{renew:false}},{until:now+180000},{estimates:[]},
    {third:{...lead.third,review:undefined}},{partner:{...lead.partner,status:'pending'}}])
    assert.equal(canPairGear({...lead,...diff},state,now,c),false);
  const writes=[],save=t=>writes.push(structuredClone(t));
  let dps=80;
  const api={canWear:true,read:async()=>state,capture:async()=>m,
    simulate:async()=>({epoch:4,damage:3000,units:[{id:'x',dps}]}),
    wear:async change=>{state.worn.x[change.slot]=change.to;return true;}};
  const apply=()=>tryGear(api,state,c,false,save,()=>false,false,report,runners,lead);
  await assert.rejects(apply(),/Carry changed/);
  assert.deepEqual(writes,[]);
  dps=95;
  const current=await apply();
  assert.deepEqual(gearTrials(current).map(t=>t.change.unitId),['x','x','y','z']);
  assert.equal(current.partner.third,undefined);
  assert.equal(canPairGear(current,state,now+300000),false);
  assert.equal(canPairGear(writes[0],state,now),false);
  const req={action:'equip',bestUnits:['x','y','free']};
  assert.deepEqual(filterTrial(req,current,req),{...req,omitOwner:'x',omitPartner:'y'});
  const undo=await tryGear(api,state,{...c,from:'j',to:'k'},true,save,()=>false,false,undefined,runners,current);
  assert.deepEqual(state.worn.x,{weapon:'b',jewel:'k'});
  assert.deepEqual(gearTrials(undo).map(t=>t.status),['restored','active','active','active']);
  assert.deepEqual(undo.fourth,lead.third);
  assert.equal(canPairGear(undo,state,Date.now(),c),true);
});

test('a renewed dual-slot carry can replace one Q6 with a fresh proof without adding a fifth trial',async()=>{
  const {canPairGear,gearTrials,doubleCarry}=await import('../gear-trial.mjs');
  const {largeCarryPick,carrySixPool,GearWatch}=await import('../gear-watch.mjs');
  const m=sample(),now=Date.now(),owner=m.world.equipment.byUnit.x;
  m.reference={damage:3000,dps:{x:95}};
  owner.items[0].quality=6;
  owner.items.push({...gear('j'),slot:'jewel',quality:6});
  owner.equipped.jewel='j';
  const gem=key=>({...gear(key),slot:'jewel',quality:6});
  m.pool.x=[gem('j2'),gem('j0'),gem('j-prev')];
  const jobs=[];
  const runs=(damage=3180)=>(s,run)=>run(async r=>{
    jobs.push(r);
    return r.frames ? {seedStart:r.seedStart,samples:160,seconds:30,carry:false,
      firstTen:Array(160).fill(r.gear?106:100),results:Array(160).fill(r.gear?318:300)}:
      r.gear?{damage}:r.gearControl?{damage:s.reference.damage,control:s.reference}:s.reference;
  });
  const proof=await reviewGear(m,'X','jewel','j2',500,runs()),c=proof.change;
  const renewed=(unitId,slot,from,to)=>({status:'active',change:{unitId,slot,from,to,quality:6},
    at:now-2400000,until:now+1200000,samples:160,evidence:gearEvidence(proof),
    review:{renew:true,at:now-600000,epoch:4,samples:80,estimates:[10,30].map(seconds=>({
      seconds,pass:true,current:110,prior:100}))}});
  const prior={...renewed('x','weapon','a0','a'),
    partner:{...renewed('x','jewel','j0','j'),excluded:['j-prev'],priorSlot:{old:true}},
    third:renewed('y','jewel','y0','yy'),fourth:renewed('z','weapon','z0','zz')};
  const state={epoch:4,mode:'normal',view:'home',phase:'result',resultLeft:9,invites:[],fever:{charge:0},
    worn:{x:{weapon:'a',jewel:'j'},y:{jewel:'yy'},z:{weapon:'zz'}}};
  const carry=doubleCarry(gearTrials(prior));
  assert.deepEqual(carrySixPool(m,carry),{x:[gem('j2')]});
  const filtered={...m,pool:carrySixPool(m,carry)};
  assert.equal((await largeCarryPick(filtered,runs(),true)).pick.to,'j2');
  assert.equal(await largeCarryPick(filtered,runs(3100),true),undefined);
  assert.equal(await largeCarryPick(filtered,runs()),undefined);
  assert.ok(canPairGear(prior,state,now,c));
  assert.ok(canPairGear({...prior,fourth:{...prior.fourth,status:'expired'}},state,now,c));
  assert.ok(canPairGear({...prior,third:undefined,fourth:undefined},state,now,c));
  for(const patch of [{to:'j-prev'},{to:'j0'},{from:'a'},{quality:5},{slot:'weapon'},{unitId:'z'}])
    assert.equal(canPairGear(prior,state,now,{...c,...patch}),false);
  for(const change of [t=>t.review.renew=false,t=>t.fourth.status='pending',t=>t.partner.undo=true,
    t=>t.partner.review.epoch++,t=>t.third.until=now+1000,t=>t.partner.change.slot='weapon',
    t=>t.partner.change.quality=5,t=>t.third.evidence.blocks.pop()]){
    const copy=structuredClone(prior);
    change(copy);
    assert.equal(canPairGear(copy,state,now,c),false);
  }
  let dps=88;
  const api={canWear:true,read:async()=>state,capture:async()=>m,
    simulate:async()=>({epoch:4,damage:3000,units:[{id:'x',dps}]}),
    wear:async change=>{state.worn.x[change.slot]=change.to;return true;}};
  const writes=[],save=t=>writes.push(structuredClone(t));
  const apply=(report=proof,workers=runs())=>tryGear(api,state,c,false,save,()=>false,false,report,workers,prior);
  await assert.rejects(apply(),/Carry changed/);
  dps=95;
  await assert.rejects(apply(proof,runs(3060)),/current successor/);
  const weak=structuredClone(proof);
  weak.panels[0][1]=3060;
  await assert.rejects(apply(weak),/successor evidence/);
  const watch=new GearWatch(()=>assert.fail('row audit owns the opening'));
  await watch.poll(api,{...state,phase:'battle',battleLeft:9,nextSeal:39},now,prior,save,()=>{},()=>false,null,true);
  assert.deepEqual(writes,[]);
  jobs.length=0;
  const current=await apply();
  assert.equal(jobs.filter(r=>r.samples===160).length,4);
  assert.equal(current.samples,160);
  assert.equal(writes[0].status,'pending');
  assert.equal(writes[1].status,'active');
  assert.equal(current.priorSlot.change.to,'j');
  assert.equal(current.priorSlot.priorSlot,undefined);
  assert.deepEqual(current.excluded,['j-prev','j0']);
  assert.deepEqual(gearTrials(current).map(q=>q.change.to),['j2','a','yy','zz']);
  assert.equal(canPairGear(current,state,Date.now()),false);
  const back=to=>tryGear(api,state,{...c,from:'j2',to},true,save,()=>false,false,undefined,runs(),current);
  await assert.rejects(back('j0'),/Wrong prior slot/);
  assert.equal((await back('j')).status,'restored');
  const restored=writes.at(-1);
  assert.equal(restored.until,prior.partner.until);
  assert.equal(restored.review.at,prior.partner.review.at);
  assert.deepEqual(gearTrials(restored).map(q=>q.change.to),['j','a','yy','zz']);
  assert.equal(restored.status,'active');
});

test('a long comparison returns the separate prefix control and rejects missing zero-damage rows',async()=>{
  const s=sample(),live={damage:1000,dps:{x:1,y:0}};
  for(const control of [undefined,{...live,dps:{x:1}},{...live,dps:{x:1,z:0}},
      {...live,dps:{x:1,y:1}},{...live,damage:1100},live]) {
    const requests=[];
    const workers=(snapshot,run)=>run(async req=>{
      requests.push(req);
      return {damage:req.gear?1200:1100,...(req.gearControl?{control}:{})};
    });
    const quote=priceGear(s,{unitId:'x'},()=>live,workers);
    if(control===live) assert.deepEqual((await quote).map(p=>p.before),[1100,1100]);
    else await assert.rejects(quote,/Live gear control mismatch/);
    assert.equal(requests.length,4);
    assert.equal(requests.filter(r=>r.gearControl).length,1);
    assert.ok(requests.every(r=>r.samples===160 && r.gearPanel));
    assert.equal(requests[0].gear,undefined);
    assert.equal(requests[0].seconds,30);
  }
});

test('row preparation runs four complete panels once and consumes the matching input only once',async()=>{
  const s=sample(),cache=new RowGearPrices(),change={unitId:'x',to:'b'};
  let calls=0,controls=0,finish;
  const gate=new Promise(resolve=>{finish=resolve;});
  const jobs=(source,run)=>run(async req=>{
    calls++;
    assert.equal(req.samples,160);
    assert.deepEqual(source.pool,{x:[gear('b')]});
    await gate;
    return {damage:req.gear?900:1100,control:req.gearControl?s.reference:undefined};
  });
  const run=()=>cache.poll(s,change,[4],1000,()=>{controls++;return s.reference;},jobs);
  assert.equal(await run(),undefined);
  assert.equal(await run(),undefined);
  assert.equal(calls,4);
  assert.equal(controls,0);
  finish();
  await cache.pending;
  s.pool.x.push(gear('c'));
  s.world.itemInventory={attack_up:50};
  const result=await run();
  assert.deepEqual(result.prices,[10,30].map(seconds=>({seconds,before:1100,after:900})));
  assert.equal(controls,1);
  assert.equal(await run(),undefined);
  assert.equal(calls,8);
  await cache.pending;
  await assert.rejects(cache.poll(s,change,[4],1001,()=>({...s.reference,dps:{x:2}}),jobs),/control mismatch/);
});

test('repeated level rewards leave the next settlement free for an exact row price',async()=>{
  const s=sample(),cache=new RowGearPrices(),change={unitId:'x',to:'b'};
  let jobs=0,controls=0;
  const run=(now,settlement=false)=>cache.poll(s,change,[4],now,()=>{
    controls++;return s.reference;
  },(data,send)=>{jobs++;return workers(s,send);},8000,settlement);
  const gain=(endTick,levels)=>cache.observe({endTick,levels,levelReward:{before:80,after:82}});
  gain(10,32881);
  assert.equal(cache.available('battle'),true);
  gain(110,32883);
  assert.equal(cache.available('battle'),false);
  assert.equal(await run(1000),undefined);
  assert.equal(jobs,0);
  await run(11000,true);
  await cache.pending;
  cache.job.replayMs=9000;
  s.world.units.x.favoriteSeconds=60;
  assert.equal(await run(21000),undefined);
  assert.equal(cache.available('battle'),false);
  assert.equal(jobs,1);
  assert.equal(controls,0);
  assert.equal(cache.available('result'),true);
  await run(31000,true);
  assert.equal(cache.available('battle'),true);
  const result=await run(41000);
  assert.deepEqual(result.prices.map(p=>p.after),[1020,1020]);
  assert.equal(jobs,2);
  assert.equal(controls,1);
  assert.equal(cache.available('battle'),false);
  cache.observe({endTick:210,levels:32883});
  assert.equal(cache.available('battle'),true);
  await run(51000);
  await cache.pending;
  assert.equal(jobs,3);
});

test('stale or changed row inputs must start over before any live comparison',async()=>{
  for(const mutate of [s=>s.world.units.x.favoriteSeconds=60,s=>s.world.units.x.position=9,
      s=>s.world.units.x.element='fire',s=>s.stats={x:{attack:5}},s=>s.world.equipment.byUnit.x.items[0].quality++,
      s=>s.pool.x[0].quality++,s=>s.world.pinboard.placed.push({}),s=>s.rows=[[1,{}]],
      (s,o)=>o.epoch++,(s,o)=>o.pick++,(s,o)=>o.now--,(s,o)=>o.now+=60000]) {
    const s=sample(),cache=new RowGearPrices(),o={now:1000,epoch:4,pick:9};
    let count=0;
    const run=()=>cache.poll(s,{unitId:'x',to:'b'},[o.epoch,o.pick],o.now,()=>assert.fail('stale'),
      (source,process)=>{count++;return workers(s,process);});
    assert.equal(await run(),undefined);
    await cache.pending;
    mutate(s,o);
    assert.equal(await run(),undefined);
    await cache.pending;
    assert.equal(count,2);
  }
});

test('detached errors cannot authorize a row or launch a live control',async()=>{
  const s=sample(),cache=new RowGearPrices();
  const run=()=>cache.poll(s,{unitId:'x',to:'b'},[],0,()=>assert.fail('late control'),
    async()=>{throw Error('worker failed');});
  assert.equal(await run(),undefined);
  await cache.pending;
  await assert.rejects(run(),/worker failed/);
  s.pool.x.push(gear('b'));
  await assert.rejects(run(),/Ambiguous/);
});

test('an unfinished settlement job overlaps only a matching live battle and still times out',async()=>{
  for (const slow of [false,true]) {
    const cache=new RowGearPrices(),s=sample();
    let finish,controls=0;
    const gate=new Promise(resolve=>{finish=resolve;});
    const job=async (_,run)=>{await gate;return workers(s,run);};
    const run=(epoch,settlement=false)=>cache.poll(s,{unitId:'x',to:'b'},[epoch],1000,
      ()=>{controls++;return s.reference;},job,slow?10:2000,settlement);
    assert.equal(await run(4,true),undefined);
    assert.equal(await run(4,true),undefined);
    assert.equal(await run(5),undefined);
    assert.equal(controls,0);
    assert.equal(cache.available('result'),false);
    const answer=run(4);
    assert.equal(controls,1);
    assert.equal(cache.available('battle'),false);
    if (slow) await assert.rejects(answer,/timed out/);
    finish();
    await cache.pending;
    if (!slow) assert.deepEqual((await answer).prices.map(p=>p.after),[1020,1020]);
    assert.equal(cache.job,undefined);
  }
});

test('an obsolete fast settlement can fund one fresh same-battle comparison, never reuse its damage',async()=>{
  const s=sample(),cache=new RowGearPrices(),change={unitId:'x',to:'b'};
  let calls=0,controls=0;
  const panel=(data,run)=>run(async opts=>{
    calls++;
    const value=data.world.units.x.favoriteSeconds??0;
    return {damage:1000+value-(opts.gear?90:0),control:opts.gearControl?
      {damage:1000+value,dps:{x:1}}:undefined};
  });
  const run=(now,settlement=false)=>cache.poll(s,change,[4],now,()=>{
    controls++;
    return {damage:1060,dps:{x:1}};
  },panel,8000,settlement);
  await run(1000,true);
  await cache.pending;
  s.world.units.x.favoriteSeconds=60;
  const result=await run(11000);
  assert.equal(result.sameBattle,true);
  assert.deepEqual(result.prices,[10,30].map(seconds=>({seconds,before:1060,after:970})));
  assert.equal(calls,8);
  assert.equal(controls,1);
  assert.equal(cache.job,undefined);
  await run(21000,true);
  await cache.pending;
  s.world.units.x.favoriteSeconds=120;
  assert.equal(await run(31000),undefined);
  await cache.pending;
  assert.equal(controls,1);
  assert.equal(calls,16);
});

test('only retry cheap stale preparations inside the same review window with a fresh matching native control',async()=>{
  for (const how of ['scope','age','slow','budget','error','mismatch','timeout']) {
    const s=sample(),cache=new RowGearPrices(),change={unitId:'x',to:'b'};
    let count=0;
    const panel=(data,run)=>run(async opts=>{
      if(how==='timeout' && data.world.units.x.favoriteSeconds) throw Error('Equipment review timed out');
      return {damage:900,control:opts.gearControl?s.reference:undefined};
    });
    const run=(settlement=false)=>cache.poll(s,change,[!settlement && how==='scope'?5:4],
      settlement?0:how==='age'?15000:10000,()=>{
        count++;
        return {...s.reference,dps:{x:9}};
      },panel,how==='budget'?6700:8000,settlement);
    await run(true);
    await cache.pending;
    if(how==='slow') cache.job.replayMs=7800;
    if(how==='error') cache.job.error=Error('worker exited');
    s.world.units.x.favoriteSeconds=60;
    if (how==='mismatch' || how==='timeout') {
      await assert.rejects(run(),how==='timeout'?/Same-battle/:/mismatch/);
      assert.equal(cache.job,undefined);
      assert.equal(count,1);
    } else {
      assert.equal(await run(),undefined);
      await cache.pending;
      assert.equal(count,0);
    }
  }
});

test('only a matching bulk receipt can send a displaced renewable Q6 to a new audit',async()=>{
  const {GearWatch,displacedGear}=await import('../gear-watch.mjs');
  const {EventEmitter}=await import('node:events');
  const now=Date.now(),pid=21,epoch=4;
  const trial={status:'expired',until:now-200000,change:{name:'old',unitId:'x',slot:'weapon',quality:6,to:'b'},
    review:{renew:true,samples:80,estimates:[10,30].map(seconds=>({seconds,current:1.2,prior:1,pass:true}))},
    evidence:{eligible:true}};
  const receipt={pid,epoch,time:new Date(now-5000).toISOString(),action:'equip',event:'outcome',
    result:'observed',equipmentChanged:true,slots:[{id:'x',slot:'weapon',from:'b',to:'a'}]};
  const s={epoch,formation:'f',progress:'p',equipped:'gear',view:'home',mode:'normal',phase:'battle',
    battleLeft:9,fever:{charge:600},endTick:500,invites:[],nextSeal:40,worn:{x:{weapon:'a'}}};
  const offer=(row=receipt,state=s,t=trial)=>displacedGear(t,state,pid,[row],now);
  for(const patch of [{pid:25},{epoch:1},{slots:[]},{result:'pending'},{equipmentChanged:false},
      {time:new Date(now-4000000).toISOString()},{slots:[...receipt.slots,...receipt.slots]}])
    assert.equal(offer({...receipt,...patch}),undefined);
  for(const patch of [{worn:{x:{weapon:'c'}}},{focused:true},{paused:true}])
    assert.equal(offer(receipt,{...s,...patch}),undefined);
  for(const patch of [{status:'active'},{review:null},{status:'pending'},{undo:true},{recovered:true}])
    assert.equal(offer(receipt,s,{...trial,...patch}),undefined);
  const src=sample(),sent=[],events=[];
  src.world.equipment.byUnit.x.items.forEach(i=>i.quality=6);
  src.pool.x[0].quality=6;
  const watch=new GearWatch(()=>Object.assign(new EventEmitter(),{send:m=>sent.push(m)}));
  watch.reconsider(trial,s,pid,[receipt],now,e=>events.push(e));
  const api={canWear:true,read:async()=>s,capture:async()=>structuredClone(src),
    simulate:async()=>({epoch,damage:1000,units:[{id:'x',dps:1}]}),wear:()=>assert.fail()};
  await watch.poll(api,s,now,trial,()=>assert.fail(),e=>events.push(e),()=>false);
  assert.deepEqual(sent[0]?.pick,{name:'X',unitId:'x',slot:'weapon',quality:6,from:'a',to:'b'});
  assert.equal(watch.ready,undefined);
  assert.equal(displacedGear(trial,s,pid,[receipt,...events],now),undefined);
});
