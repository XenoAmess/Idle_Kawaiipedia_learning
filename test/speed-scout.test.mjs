import test from 'node:test';
import assert from 'node:assert/strict';
import { speedWindow,SpeedScout,currentHints,scout,stableSpeed,passesFrames,confirmedSpeed } from '../speed-scout.mjs';
import { speedVariant } from '../replay-worker.mjs';
import { previewPlans } from '../elixirs.mjs';

const good={preview:0.001,check:0.00031,short:0.00103,long:0.00017,
  full:0.000268,fast:0.000326,extended:0.000229};

test('a second speed screen combines skipped runners-up and new candidates only after a veto',async()=>{
  const roster=Array.from({length:30},(_,i)=>({id:String(i+1),position:i,permanentItemUses:{}}));
  const units=Object.fromEntries(roster.map(u=>[u.id,u]));
  const stats=Object.fromEntries(roster.map(u=>[u.id,{speed:200}]));
  const reference={damage:10000,dps:{}};
  const data={world:{units,equipment:{byUnit:{}}},stats,reference};
  for (const win of ['1','8','19','29']) {
    const controls={};
    const r=await scout(data,async(id,sec,n)=>{
      if (!id) {
        const key=sec+'/'+n;
        controls[key]=(controls[key]||0)+1;
        return reference;
      }
      if (sec===30 && n===8) return {damage:10100-Number(id)};
      if (sec===30 && n===40) return {damage:id==='19'?10099:10080-Number(id)};
      return {damage:id===win?10100:9999};
    });
    assert.deepEqual(r.picks.map(p=>p.id),win==='29'?[]:[win]);
    assert.equal(r.checked,win==='1'?14:28);
    assert.equal(r.screened,win==='1'?7:14);
    for (const key of ['10/24','30/8','30/40']) assert.equal(controls[key],1);
    assert.equal(controls['60/24']??0,win==='29'?0:1);
  }
});

test('reject negative long-run results and early seed gains that disappear in later seeds',()=>{
  assert.ok(stableSpeed(good));
  for (const bad of [{full:-0.00052},{full:0.00004},{extended:0.000001},{fast:0.000001},
    {preview:0},{check:0},{short:-0.001},{long:0},{full:NaN}])
    assert.ok(!stableSpeed({...good,...bad}));
});

test('check reference and nominate only after all horizons and later seeds pass',async()=>{
  const data={world:{units:{a:{id:'a',position:9,permanentItemUses:{}},b:{id:'b'}},
    equipment:{byUnit:{}}},stats:{a:{speed:210}},reference:{damage:1000,dps:{a:1,b:2}}};
  await assert.rejects(scout(data,async()=>({damage:1000,dps:{a:2,b:1}})),/mismatch/);
  const result=await scout(data,async(id,sec,n)=>{
    if (!id) return data.reference;
    return {damage:id==='b' && sec===30 && n===160?999:1001};
  });
  assert.deepEqual(result.picks.map(p=>p.id),['a']);
  assert.equal(result.picks[0].used,0);
});

test('different seed baselines must not reverse the sign of the later damage gain',async()=>{
  const data={world:{units:{a:{id:'a',position:9,permanentItemUses:{}}},
    equipment:{byUnit:{}}},stats:{a:{speed:210}},reference:{damage:1000,dps:{a:1}}};
  // 40 * 100 = 4000 extra damage in the prefix. The later 120 add -160 or +160.
  for (const [base,delta,keep] of [[900,24,false],[1100,26,true]]) {
    const result=await scout(data,async(id,seconds,n)=>{
      if (seconds===30 && n===160) return {damage:base+(id?delta:0)};
      return id?{damage:1100}:data.reference;
    });
    assert.equal(result.picks.length,Number(keep));
  }
  for (const seconds of [10,60]) {
    const result=await scout(data,async(id,h,n)=>{
      if (h===seconds && n===160) return {damage:id?914:900};
      return id?{damage:1100}:data.reference;
    });
    assert.equal(result.picks.length,0);
  }
  // Observed 10s one-bottle comparison, 163 units. Only the 10s horizon is under test.
  const result=await scout(data,async(id,h,n)=>{
    if (h!==10) return id?{damage:1100}:data.reference;
    if (n===24) return {damage:339825227+(id?433082:0)};
    return {damage:354187424+(id?66280:0)};
  });
  assert.equal(result.picks.length,1);
});

const holdout={seedStart:160,firstTen:{samples:48,gain:0},full:{samples:48,gain:0.00001}};

test('independent frame checks must confirm a nonnegative short and positive full result',()=>{
  assert.ok(passesFrames(holdout));
  for (const change of [{seedStart:0},{firstTen:{samples:48,gain:-0.000001}},
    {full:{samples:48,gain:0}},{full:{samples:24,gain:1}},{firstTen:null},{full:{samples:48,gain:Infinity}}])
    assert.ok(!passesFrames({...holdout,...change}));
  const s={world:{itemInventory:{speed_up:1}},stats:{x:{speed:200,attack:10}}};
  assert.equal(speedVariant(s,null),s);
  assert.deepEqual(speedVariant(s,'x').stats.x,{speed:201,attack:10});
  assert.equal(s.stats.x.speed,200);
  assert.throws(()=>speedVariant(s,'y'));
  s.world.itemInventory.speed_up=0;
  assert.throws(()=>speedVariant(s,'x'));
});

test('a frame veto triggers the next shortlist and all finalists share one fresh control',async()=>{
  const roster=Array.from({length:15},(_,i)=>({id:String(i+1),position:i,permanentItemUses:{}}));
  const units=Object.fromEntries(roster.map(u=>[u.id,u]));
  const stats=Object.fromEntries(roster.map(u=>[u.id,{speed:200}]));
  const reference={damage:10000,dps:{}};
  const data={world:{units,equipment:{byUnit:{}}},stats,reference};
  const frames=[];
  const report=await scout(data,async(id,sec,n)=>{
    if (!id) return reference;
    if (sec===30 && n<=40) return {damage:10100-Number(id)};
    return {damage:['1','2','8'].includes(id)?10100:9999};
  },async (id,seedStart)=>{
    frames.push([id,seedStart]);
    return {seedStart,firstTen:Array(48).fill(id==='1'?99:100),
      results:Array(48).fill(id==='2'?299:id?301:300)};
  });
  assert.deepEqual(frames,[[null,160],['1',160],['2',160],['8',160],[null,208],['8',208]]);
  assert.deepEqual(report.picks.map(p=>p.id),['8']);
  assert.equal(report.checked,15);
});

test('fresh off-list hints only nominate one bottle and expire on slot, position, speed or dose change',()=>{
  const hint={id:'x',position:4,speed:210,used:0,worn:{weapon:'w'},holdout,confirmation:{...holdout,seedStart:208}};
  const team={formation:'positions+colors',equipped:'all',progress:'items',epoch:7};
  const report={time:new Date(1000).toISOString(),picks:[hint],team};
  const s={...team,positions:{x:4},worn:{x:{weapon:'w'}}};
  assert.deepEqual(currentHints(report,s,2000),[hint]);
  for (const confirmation of [undefined,holdout,{...hint.confirmation,full:{samples:48,gain:-0.00514}}])
    assert.deepEqual(currentHints({...report,picks:[{...hint,confirmation}]},s,2000),[]);
  for (const change of [{positions:{x:5}},{worn:{x:{weapon:'new'}}},{epoch:8},{progress:'new'},
    {formation:'new color'},{equipped:'different teammate'}])
    assert.deepEqual(currentHints(report,{...s,...change},2000),[]);
  assert.deepEqual(currentHints({...report,team:undefined},s,2000),[]);
  assert.deepEqual(currentHints(report,s,901000),[]);
  assert.deepEqual(currentHints({...report,picks:[{...hint,holdout:undefined}]},s,2000),[]);
  const units=Array.from('abcdex',(id,i)=>({id,name:id,pos:id==='x'?4:0,dps:100-i,
    uses:{speed_up:0},base:{speed:210}}));
  const picks=hints=>previewPlans(units,1,'speed_up',hints).map(p=>[p.id,p.amount]);
  assert.deepEqual(picks([hint]),[['x',1]]);
  for (const change of [{used:1},{position:5},{speed:211},{id:'unknown'}])
    assert.deepEqual(picks([{...hint,...change}]),picks([]));
  assert.deepEqual(picks([]),[]);
  assert.equal(picks(undefined).length,5);
});

test('only expedite a stale speed report when no other scout is running',()=>{
  const s={epoch:1,formation:'water',progress:'a',equipped:'sword'};
  const scout=new SpeedScout();
  scout.next=6000;
  scout.report={team:{...s}};
  scout.refreshIfStale(s,3000);
  assert.equal(scout.next,6000);
  scout.child={};
  s.equipped='axe';
  scout.refreshIfStale(s,4000);
  assert.equal(scout.next,6000);
  scout.child=undefined;
  scout.refreshIfStale(s,5000);
  assert.equal(scout.next,5000);
  assert.equal(scout.report,undefined);
});

test('never start a scout at a busy screen, near settlement, or while the player controls the game',async()=>{
  const s={view:'home',phase:'battle',mode:'normal',battleLeft:8,fever:{},items:{speed_up:1}};
  let calls=0;
  const api={capture:async()=>{calls++;return null;}};
  for (const change of [{paused:true},{focused:true},{phase:'result'},{battleLeft:3},{view:'other'},
    {mode:'challenge'},{items:{}},{skillActive:true},{fever:{running:true}}])
    await new SpeedScout().start(api,{...s,...change},1);
  assert.equal(calls,0);
  const worker=new SpeedScout();
  await worker.start(api,s,1);
  await worker.start(api,s,2);
  assert.equal(calls,1);
});

test('discard changing combat inputs even within the same formation before launching speed workers',async()=>{
  const s={view:'home',phase:'battle',mode:'normal',battleLeft:8,fever:{},items:{speed_up:1},
    epoch:1,endTick:20,formation:'f',progress:'p',equipped:'e',roster:211};
  const events=[];
  let captures=0;
  const changed={capture:async()=>({favoriteSeconds:++captures}),
    simulate:async()=>({epoch:1}),read:async()=>assert.fail('stale snapshot')};
  const worker=new SpeedScout();
  await worker.start(changed,s,1000,e=>events.push(e));
  assert.equal(captures,2);
  assert.equal(worker.next,16000);
  assert.equal(worker.child,undefined);
  assert.deepEqual(events,[{event:'speed-preview-discarded',reason:'snapshot',roster:211}]);
  await worker.start({...changed,capture:async()=>({favoriteSeconds:3}),
    read:async()=>({...s,skillActive:true})},s,16000,e=>events.push(e));
  assert.equal(worker.child,undefined);
  await assert.rejects(scout({reference:{damage:19,dps:{}}},async()=>({damage:18,dps:{}})),
    /reference 19, replay 18/);
});

test('reject speed gains that reverse on a disjoint second window and verify both worker seeds',async()=>{
  const data={world:{units:{a:{id:'a'},b:{id:'b'}},equipment:{byUnit:{}}},reference:{damage:10000,dps:{}}};
  const measure=async id=>id?{damage:10100}:data.reference;
  const starts=[];
  const frames=async(id,seedStart)=>{
    if (!id) starts.push(seedStart);
    const later=seedStart===208;
    const short=id==='a'&&later?99:100;
    const full=!id?300:later&&id==='b'?299:306;
    return {seedStart,firstTen:Array(48).fill(short),results:Array(48).fill(full)};
  };
  const r=await scout(data,measure,frames);
  assert.deepEqual(starts,[160,208]);
  assert.equal(r.finalists.length,2);
  assert.ok(r.finalists.every(p=>passesFrames(p.holdout) && !confirmedSpeed(p)));
  assert.deepEqual(r.picks,[]);
  for (const broken of [null,'a']) {
    await assert.rejects(scout(data,measure,(id,start)=>frames(id,id===broken?160:start)),/seeds/);
  }
});

test('a ready ticket resets its clock but still blocks a speed job before or during capture',async()=>{
  const s={view:'home',phase:'battle',mode:'normal',battleLeft:8,fever:{},items:{speed_up:1},
    epoch:1,endTick:20,formation:'f',progress:'p',equipped:'e',roster:216};
  for (const ticket of [{invites:[4],waiting:[[4,615]]},{invites:[],waiting:[[4,40]]}]) {
    let captures=0;
    const worker=new SpeedScout();
    const api={capture:async()=>{captures++;return {};},simulate:async()=>({epoch:1}),
      read:async()=>({...s,...ticket})};
    await worker.start(api,{...s,...ticket},1000);
    assert.equal(captures,0);
    await worker.start(api,s,1000);
    assert.equal(captures,2);
    assert.equal(worker.child,undefined);
  }
});

test('reserve two minutes for speed and ignore a late reply after the roster changes',async()=>{
  const {EventEmitter}=await import('node:events');
  const child=new EventEmitter();
  let killed=0;
  child.send=()=>{};
  child.kill=()=>{killed++;};
  const worker=new SpeedScout(()=>child);
  const s={view:'home',phase:'battle',mode:'normal',battleLeft:8,fever:{},items:{speed_up:1},
    epoch:1,endTick:20,formation:'f',progress:'p',equipped:'e',roster:219,waiting:[[4,120]]};
  let captures=0;
  const api={capture:async()=>{captures++;return {};},simulate:async()=>({epoch:1,units:[]}),read:async()=>s};
  const events=[],log=e=>events.push(e);
  await worker.start(api,s,1000,log);
  assert.equal(captures,0);
  s.waiting=[[4,121]];
  await worker.start(api,s,2000,log);
  assert.equal(worker.child,child);
  worker.observeFormation({...s,focused:true,epoch:2},2500,log);
  assert.equal(killed,0);
  const next={...s,roster:220,formation:'new'};
  worker.observeFormation(next,3000,log);
  worker.observeFormation(next,4000,log);
  assert.equal(killed,1);
  child.emit('message',{roster:219,picks:[],finalists:[]});
  assert.equal(worker.report,undefined);
  assert.equal(worker.next,3000);
  assert.equal(worker.child,child);
  child.emit('exit',1);
  assert.equal(worker.child,null);
  assert.deepEqual(events,[{event:'speed-preview-discarded',reason:'formation',roster:220}]);
});

test('skip only disqualified long runs and reuse the verified 8-sample control',async()=>{
  const units=Object.fromEntries(['a','b','c','d'].map(id=>[id,{id,permanentItemUses:{}}]));
  const reference={damage:10000,dps:{}};
  const data={reference,referenceSamples:8,world:{units,equipment:{byUnit:{}}},
    stats:Object.fromEntries(Object.keys(units).map(id=>[id,{speed:200}]))};
  const calls=[];
  const result=await scout(data,async(id,seconds,n)=>{
    calls.push([id,seconds,n]);
    if (!id) return reference;
    if (seconds===10) {
      if (n===24 && id==='a') return {damage:9999};
      if (n===160 && id==='b') return {damage:10001};
      if (id==='d') return {damage:10000};
    }
    return {damage:10100};
  });
  assert.deepEqual(result.picks.map(p=>p.id).sort(),['c','d']);
  assert.equal(calls.filter(([id,h,n])=>!id && h===30 && n===8).length,1);
  assert.deepEqual(calls.filter(([id,h,n])=>id && h===60 && n===24).map(x=>x[0]).sort(),['b','c','d']);
  assert.deepEqual(calls.filter(([id,h,n])=>id && h===60 && n===160).map(x=>x[0]).sort(),['c','d']);
});

test('open the speed window only when the next attack will not invalidate the report first',()=>{
  const s={fever:{charge:1679},items:{attack_up:3}};
  const dosing={saved:{attackStreak:2},hold:{}};
  assert.equal(speedWindow(s,dosing,100),false);
  assert.equal(speedWindow({...s,items:{}},dosing,100),true);
  dosing.hold.attack_up=200;
  assert.equal(speedWindow(s,dosing,100),true);
  assert.equal(speedWindow(s,dosing,200),false);
  dosing.saved.attackStreak=3;
  assert.equal(speedWindow(s,dosing,200),true);
  assert.equal(speedWindow({...s,fever:{charge:1680}},dosing,200),false);
  assert.equal(speedWindow({...s,fever:{ready:true}},dosing,200),false);
  dosing.saved.pending={};
  assert.equal(speedWindow(s,dosing,200),false);
});

test('discard stale build work once without relaunching or accepting late evidence',async()=>{
  const {EventEmitter}=await import('node:events');
  for (const reason of ['progress','equipped','epoch']) {
    const child=new EventEmitter(),events=[];
    let killed=0;
    child.send=()=>{};
    child.kill=()=>{killed++;};
    const worker=new SpeedScout(()=>child);
    const s={view:'home',phase:'battle',mode:'normal',battleLeft:8,fever:{},items:{speed_up:1},
      epoch:1,endTick:20,formation:'f',progress:'p',equipped:'e',roster:239};
    const api={capture:async()=>({}),simulate:async()=>({epoch:1,units:[]}),read:async()=>s};
    const log=e=>events.push(e);
    await worker.start(api,s,1000,log);
    worker.observeFormation({...s,levels:55},2000,log);
    assert.equal(killed,0);
    for(const now of [3000,4000]) worker.observeFormation({...s,[reason]:2},now,log);
    assert.equal(killed,1);
    child.emit('message',{roster:239,picks:[],finalists:[]});
    child.emit('exit',1);
    assert.equal(worker.report,undefined);
    assert.equal(worker.next,121000);
    assert.deepEqual(events,[{event:'speed-preview-discarded',reason,roster:239}]);
  }
});

test('speed variants can finish before their control without mixing candidates',async()=>{
  const units=Object.fromEntries(['a','b'].map(id=>[id,{id,permanentItemUses:{}}]));
  const reference={damage:1000,dps:{a:1,b:2}};
  const s={world:{units,equipment:{byUnit:{}}},stats:{a:{speed:210},b:{speed:220}},reference};
  let started=false;
  const result=await scout(s,async(id,sec,n)=>{
    if (sec===60 && n===160) {
      if (!id) {
        await new Promise(resolve=>setImmediate(resolve));
        assert.equal(started,true);
        return {damage:1500};
      }
      started=true;
      if (id==='a') await new Promise(resolve=>setImmediate(resolve));
      return {damage:id==='a'?1502:1499};
    }
    return id?{damage:id==='a'?1001:1002}:reference;
  });
  assert.deepEqual(result.picks.map(p=>p.id),['a']);
  assert.equal(result.picks[0].deltas.extended,2);
  assert.equal(result.picks[0].gains.extended,2/1500);
});

test('a windfall can reclaim the single-bottle lane without accepting a late reply or overlapping workers',async()=>{
  const {EventEmitter}=await import('node:events');
  for (const slow of [false,true]) {
    const child=new EventEmitter(),events=[];
    let killed=0;
    child.send=()=>{};
    child.kill=()=>{ killed++; if (!slow) queueMicrotask(()=>child.emit('exit',1)); };
    const worker=new SpeedScout(()=>child);
    const s={view:'home',phase:'battle',mode:'normal',battleLeft:8,fever:{},items:{speed_up:1},
      epoch:1,endTick:20,formation:'f',progress:'p',equipped:'e',roster:256};
    const api={capture:async()=>({}),simulate:async()=>({epoch:1,units:[]}),read:async()=>s};
    const log=e=>events.push(e);
    await worker.start(api,s,1000,log);
    await worker.yieldForBatch({...s,items:{speed_up:20}},log);
    assert.equal(killed,0);
    const arrival={...s,items:{speed_up:21}};
    const wait=worker.yieldForBatch(arrival,log);
    child.emit('message',{roster:s.roster,picks:[],finalists:[]});
    assert.equal(worker.report,undefined);
    await wait;
    await worker.yieldForBatch(arrival,log);
    assert.equal(killed,1);
    assert.equal(!!worker.child,slow);
    if (slow) child.emit('exit',1);
    assert.equal(worker.child,null);
    assert.equal(worker.next,121000);
    assert.deepEqual(events,[{event:'speed-preview-discarded',reason:'batch arrival',roster:256,before:1,stock:21}]);
  }
});
