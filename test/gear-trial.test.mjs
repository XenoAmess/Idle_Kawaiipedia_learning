import test from 'node:test';
import assert from 'node:assert/strict';
import {FormationWatch} from '../formation-watch.mjs';
import {RowGearPrices} from '../gear-evidence.mjs';
import { automaticReversal,filterTrial, heldPair, measuredReversal, monitorTrial, permitsRowReview, rowCheckNeeded, priorRetention, reviewRetention, tryGear } from '../gear-trial.mjs';

const change={unitId:'x',slot:'weapon',from:'a',to:'b'};
const back={...change,from:'b',to:'a'};
const record={change,status:'active',until:200};
const eq={action:'equip',view:'bulk'};
const state=()=>({view:'home',epoch:4,mode:'normal',phase:'result',resultLeft:9,levels:8,
  invites:[],fever:{charge:500},worn:{x:{weapon:'a'}}});

test('recover only an observed automatic reversal once, never after player control or a stale trial',async()=>{
  const trial={...record,status:'slot-changed',review:{estimates:[10,30].map(seconds=>({seconds,current:103,prior:100}))}};
  const events=[{event:'equip',success:true,time:new Date(300).toISOString()},
    {event:'gear-release',reason:'slot-changed',time:new Date(800).toISOString()},
    {event:'outcome',action:'equip',result:'observed',equipmentChanged:true}];
  assert.ok(automaticReversal(trial,events,900));
  for (const event of ['control-change','attached','disconnected','equip','paused'])
    assert.equal(automaticReversal(trial,[...events,{event,reason:'player'}],900),false);
  assert.equal(automaticReversal(trial,events.slice(0,2),900),false);
  assert.equal(automaticReversal(trial,events,600800),false);
  assert.equal(automaticReversal({...trial,recovered:true},events,900),false);
  const s=state();
  const api={canWear:true,read:async()=>s,simulate:async(_,n,_e,_p,_sec,g)=>{
    assert.equal(n,160);
    return {epoch:4,damage:g?103:100};
  },wear:async()=>{s.worn.x.weapon='b';return true;}};
  const result=await tryGear(api,structuredClone(s),change,false,()=>{},()=>false,true);
  assert.equal(result.recovered,true);
  assert.equal(result.status,'active');
});

test('protect only an exact reversal and release on player changes or timeout',()=>{
  const s=state();
  assert.equal(monitorTrial(record,s,100),'slot-changed');
  s.worn.x.weapon='b';
  assert.equal(monitorTrial(record,s,100),undefined);
  assert.equal(monitorTrial(record,s,200),'expired');
  s.recommendations=[back];
  assert.equal(filterTrial(eq,record,s).action,'cancel');
  s.recommendations.push({...back,slot:'jewel'});
  assert.deepEqual(filterTrial(eq,record,s).omit,back);
  s.recommendations=[{...back,to:'new'}];
  assert.equal(filterTrial(eq,record,s),eq);
  assert.equal(filterTrial(eq,{...record,status:'expired'},{recommendations:[back]}),eq);
});

test('trial requires both gains, no focus or build change, and verified readback',async()=>{
  for (const mode of ['ok','focus','levels','short','long','lost','stopped']) {
    const s=state(), statuses=[];
    let calls=0, wear=0;
    const api={canWear:true,read:async()=>s,
      simulate:async(_swaps,_samples,_elixir,_pin,sec,g)=>{
        if (++calls===2 && mode==='focus') s.epoch++;
        if (calls===4 && mode==='levels') s.levels++;
        const bad=(sec===10 && mode==='short') || (sec===30 && mode==='long');
        return {epoch:4,damage:g && !bad?110:100};
      },
      wear:async p=>{wear++;assert.deepEqual(p,change);if(mode==='ok')s.worn.x.weapon=p.to;return true;}
    };
    const run=tryGear(api,structuredClone(s),change,false,r=>statuses.push(r.status),()=>mode==='stopped');
    if (mode==='ok') assert.equal((await run).status,'active');
    else await assert.rejects(run);
    assert.equal(wear,Number(['ok','lost'].includes(mode)));
    assert.deepEqual(statuses,mode==='ok'?['pending','active']:mode==='lost'?['pending']:[]);
  }
});

test('renew only a verified two-horizon advantage over the exact old item without a live equip',async()=>{
  for (const mode of ['ok','short','long','slot','epoch','change','expired','missing','stop']) {
    const s={...state(),phase:'battle',battleLeft:9,endTick:50,worn:{x:{weapon:'b'}}};
    let calls=0;
    const api={read:async()=>s,canWear:true,wear:()=>assert.fail(),simulate:async(_,n,_e,_p,seconds,g)=>{
      calls++;
      assert.equal(n,80);
      if (g) assert.deepEqual(g,back);
      if (calls===2 && mode==='slot') s.worn.x.weapon='c';
      if (calls===3 && mode==='epoch') s.epoch++;
      if (calls===4 && mode==='change') s.endTick++;
      if (mode==='missing') return null;
      const bad=mode==='short'&&seconds===10 || mode==='long'&&seconds===30;
      return {epoch:4,damage:g?100:bad?101:105};
    }};
    const run=t=>reviewRetention(t,api,structuredClone(s),100,()=>mode==='stop' && calls>=3,
      ()=>mode==='expired'?200:190);
    const r=await run(record);
    if (['ok','short','long'].includes(mode)) {
      assert.equal(calls,4);
      assert.equal(r.review.renew,mode==='ok');
      assert.equal(r.until,mode==='ok'?1800190:200);
      assert.equal(await run({...record,...r}),undefined);
      assert.equal(calls,4);
    } else assert.equal(r,undefined);
    assert.equal(record.until,200);
  }
});

test('no retention simulation outside the final three minutes or without a clean opening',async()=>{
  const s={...state(),phase:'battle',battleLeft:9,worn:{x:{weapon:'b'}}};
  const api={canWear:true,simulate:()=>assert.fail()};
  for(const [trial,diff] of [[{...record,until:180101},{}],[{...record,until:100},{}],
    [{...record,status:'expired'},{}],[record,{focused:true}],[record,{invites:[4]}],
    [record,{waiting:[[4,32]]}],[record,{battleLeft:6}],[record,{fever:{running:true}}]])
    assert.equal(await reviewRetention(trial,api,{...s,...diff},100,()=>false),undefined);
});

test('confirm a smaller two-horizon advantage once with 160 fresh samples, never equip on expiry',async()=>{
  const trial={...record,until:900,status:'expired',review:{renew:false,at:300,endTick:20,until:900,
    estimates:[{seconds:10,current:9386812246,prior:8949502901},{seconds:30,current:28921752350,prior:27777481602}]}};
  const s={...state(),worn:{x:{weapon:'b'}},phase:'battle',battleLeft:9,endTick:30};
  assert.equal(monitorTrial(trial,s,950),undefined);
  assert.equal(monitorTrial(trial,{...s,worn:{x:{weapon:'a'}}},950),'slot-changed');
  assert.equal(filterTrial(eq,trial,{recommendations:[back]}),eq);
  let current=103,calls=0;
  const api={canWear:true,read:async()=>s,wear:()=>assert.fail(),simulate:async(_,n,_e,_p,seconds,g)=>{
    assert.equal(n,160);
    calls++;
    return {epoch:s.epoch,damage:g?100:seconds===10?current:103};
  }};
  const run=(t=trial,start=950,first=s)=>reviewRetention(t,api,first,start,()=>false,()=>start+5);
  const weak=structuredClone(trial);
  weak.review.estimates[0].current=9000000000;
  assert.equal(await run(weak),undefined);
  assert.equal(await run(trial,180900),undefined);
  assert.equal(await run(trial,950,{...s,endTick:20}),undefined);
  assert.equal(await run(trial,950,{...s,focused:true}),undefined);
  assert.equal(calls,0);
  const renewed=await run();
  assert.equal(renewed.status,'active');
  assert.equal(renewed.until,1800955);
  assert.equal(renewed.review.confirmed,true);
  assert.equal(renewed.review.renew,true);
  current=101;
  const failed=await run();
  assert.equal(failed.review.renew,false);
  assert.equal(failed.until,900);
  assert.equal(await run({...trial,...failed},2000,{...s,endTick:40}),undefined);
  assert.equal(calls,8);
});

test('a pending 160-sample check cannot lose its weapon to an automatic reversal',()=>{
  const s={...state(),worn:{x:{weapon:'b'}},recommendations:[back]};
  const review={samples:80,at:100,until:200,renew:false,confirmed:false,estimates:[
    {seconds:10,current:103,prior:100},{seconds:30,current:104,prior:100}]};
  const trial={...record,review};
  const now=trial.until+151906;
  assert.equal(monitorTrial(trial,s,now),undefined);
  assert.equal(filterTrial(eq,trial,s).action,'cancel');
  assert.equal(monitorTrial(trial,s,trial.until+180000),'expired');
  assert.equal(monitorTrial(trial,{...s,worn:{x:{weapon:'other'}}},now),'slot-changed');
  assert.equal(filterTrial(eq,trial,{...s,recommendations:[{...back,to:'better'}]}),eq);
  for (const diff of [{confirmed:true},{samples:160},{until:201},{renew:true},
    {estimates:[review.estimates[0],{seconds:30,current:101,prior:100}]}])
    assert.equal(monitorTrial({...trial,review:{...review,...diff}},s,now),'expired');
  assert.equal(filterTrial(eq,{...trial,status:'expired'},s),eq);
});

test('protect a retained owner when the new dialog does not identify affected slots',()=>{
  const req={...eq,bestUnits:['x']};
  assert.equal(filterTrial(req,record,{bestUnits:['x']}).action,'cancel');
  assert.equal(filterTrial(eq,record,{bestUnits:['y']}),eq);
  assert.equal(filterTrial(req,{...record,status:'expired'},{bestUnits:['x']}),req);
});

test('retain only the protected owner in a mixed best-gear selection',()=>{
  for(const ids of [['x','y'],['x','y','x','y']]){
    const req={...eq,bestUnits:ids};
    assert.deepEqual(filterTrial(req,record,{bestUnits:ids}),{...req,omitOwner:'x'});
    assert.equal(filterTrial(req,record,{bestUnits:['x','x']}).action,'cancel');
    assert.equal(filterTrial(req,record,{bestUnits:['y','x']}).action,'cancel');
  }
});

test('do not submit an empty set after excluding both inactive and protected owners',()=>{
  const req={...eq,bestUnits:['x','z','z'],omitInactive:['z','z']};
  assert.equal(filterTrial(req,record,req).action,'cancel');
  req.bestUnits.push('y');
  assert.deepEqual(filterTrial(req,record,req),{...req,omitOwner:'x'});
});

test('only a fully evidenced first term may reconfirm a 1–2 percent advantage for one renewal',async()=>{
  const opening={...state(),phase:'battle',battleLeft:9,endTick:50,worn:{x:{weapon:'b'}}};
  const horizon={samples:160,wins:130,standardError:.001,gain:.011,halves:[.011,.012]};
  const trial={...record,at:1,until:1800001,samples:160,
    estimates:[10,30].map(seconds=>({seconds,before:1000,after:1015})),
    evidence:{eligible:true,native:[.015,.016,.015],blocks:[300,460].map(seedStart=>({
      seedStart,short:horizon,full:horizon}))}};
  let current=1015;
  const api={canWear:true,read:async()=>opening,wear:()=>assert.fail(),
    simulate:async(_,samples,_e,_p,seconds,g)=>({epoch:4,damage:g?1000:samples===80?1015:current})};
  const run=(t,at)=>reviewRetention(t,api,opening,at,()=>false,()=>at+2);
  const first=await run(trial,1700000);
  assert.equal(first.review.samples,80);
  assert.equal(first.review.renew,false);
  const pending={...trial,...first};
  assert.equal(monitorTrial(pending,opening,1800002),undefined);
  assert.equal(await run(pending,1750000),undefined);
  opening.endTick++;
  for (const change of [p=>p.evidence.blocks.pop(),p=>p.evidence.blocks[0].short.wins=80,
    p=>p.evidence.blocks[1].seedStart--,p=>p.evidence.native[0]=.009,p=>p.estimates[0].after=1009,
    p=>p.review.estimates[0].current=1009,p=>p.status='expired',p=>p.at--,p=>p.review.epoch++]) {
    const weak=structuredClone(pending);
    change(weak);
    assert.equal(await run(weak,1800002),undefined);
  }
  current=1009;
  assert.equal((await run(pending,1800002)).review.renew,false);
  current=1015;
  const result=await run(pending,1800002);
  assert.equal(result.review.samples,160);
  assert.equal(result.review.renew,true);
  assert.equal(result.until,3600004);
  const renewed={...trial,...result};
  opening.endTick++;
  const again=await run(renewed,3500000);
  assert.equal(again.review.renew,false);
  opening.endTick++;
  assert.equal(await run({...renewed,...again},3500050),undefined);
});

test('after trial expiry nominate only a recent measured reverse in the same control period',async()=>{
  const horizon={samples:160,wins:130,standardError:.001,gain:.011,halves:[.011,.012]};
  const trial={...record,status:'expired',at:5,until:3600000,samples:160,
    estimates:[10,30].map(seconds=>({seconds,before:1000,after:1015})),
    evidence:{eligible:true,native:[.015,.016,.015],blocks:[300,460].map(seedStart=>({
      seedStart,short:horizon,full:horizon}))},
    review:{until:3600000,at:3500000,samples:80,epoch:4,confirmed:false,renew:false,
      estimates:[10,30].map(seconds=>({seconds,current:1015,prior:1000}))}};
  const request={...eq,epoch:4,bestUnits:['x','y']},s={epoch:4,worn:{x:{weapon:'b'}}};
  const candidate=(t=trial,r=request,world=s,now=3700000)=>measuredReversal(t,r,world,now);
  assert.deepEqual(candidate(),{...back,retention:[1.015-1,1.015-1],expires:5300000});
  for (const change of [v=>v.status='active',v=>v.review.at-=180000,v=>v.review.epoch++,
    v=>v.estimates[1].after=1008,v=>v.evidence.blocks.pop(),v=>v.review.estimates[0].current=1009]) {
    const t=structuredClone(trial);change(t);
    assert.equal(candidate(t),undefined);
  }
  assert.equal(candidate(trial,{...request,bestUnits:['x','x']}),undefined);
  assert.equal(candidate(trial,request,{...s,epoch:5}),undefined);
  assert.equal(candidate(trial,request,state()),undefined);
  assert.equal(candidate(trial,request,s,5300000),undefined);
  const checked={success:true,checks:[{id:'x',slot:'weapon',hold:true,retention:[.015,.015]}]};
  assert.ok(heldPair(trial,checked));
  assert.ok(!heldPair(trial,{...checked,success:false}));
  assert.ok(!heldPair(trial,{...checked,checks:[{id:'x',slot:'weapon',hold:true}]}));
  const world={...state(),...s,phase:'battle',battleLeft:9,endTick:200};
  let gain=1.013;
  const api={canWear:true,read:async()=>world,simulate:async(_,n,a,b,seconds,gear)=>{
    assert.equal(n,160);
    return {epoch:4,damage:gear?100:100*gain};
  }};
  const refresh=(t=trial,held=5000000,at=5200000,first=world)=>
    reviewRetention(t,api,first,at,()=>false,()=>at+1,held);
  for (const [held,at] of [[0,5200000],[5000000,5100000],[5300000,5310000],[5000000,5480000]])
    assert.equal(await refresh(trial,held,at),undefined);
  for (const change of [{epoch:5},{focused:true},{battleLeft:7},{worn:{}}])
    assert.equal(await refresh(trial,5000000,5200000,{...world,...change}),undefined);
  const parallel=async(mode='ok')=>{
    const first={...world,favoriteTimes:{x:60}};
    const source={world:{units:{x:{id:'x',favoriteSeconds:61}},
      equipment:{byUnit:{x:{equipped:{weapon:'b'}}}}},
      pool:{x:mode==='missing'?[]:[{slot:'weapon',instanceId:'a'}]}};
    const end=structuredClone(first),logs=[],jobs=[];
    const readOnly={canWear:true,read:async()=>end,capture:async gear=>{assert.equal(gear,true);return source;},
      simulate:async(_,n,a,b,seconds,gear,times)=>{
        assert.equal(n,40);
        assert.equal(gear,undefined);
        assert.deepEqual(times,first.favoriteTimes);
        return {epoch:4,damage:1013,units:[{id:'x',dps:1}]};
      }};
    const run=async (snapshot,fn)=>{
      assert.equal(snapshot.world.units.x.favoriteSeconds,60);
      const result=await fn(async ({seconds,samples,gear,gearPanel,gearControl})=>{
        assert.equal(gearPanel,true);
        jobs.push(samples);
        if(gearControl) return {damage:mode==='weak'?1001:1013,
          control:{damage:1013,dps:{x:mode==='mismatch'?2:1}}};
        if(gear) assert.deepEqual(gear,back);
        return {damage:gear?1000:mode==='weak'?1001:1013};
      });
      if (mode==='focus') end.focused=true;
      if (mode==='late') end.battleLeft=.9;
      if (mode==='gear') end.gear=5;
      return result;
    };
    const response=await reviewRetention(trial,readOnly,first,5200000,()=>false,()=>5205500,
      5000000,run,e=>logs.push(e));
    if(mode!=='missing') assert.deepEqual(jobs,[160,160,160,160]);
    if(['focus','late','gear','mismatch'].includes(mode)) assert.equal(logs[0]?.event,'gear-review-deferred');
    return response;
  };
  const fresh=await parallel();
  assert.deepEqual(fresh.recheck.estimates,[10,30].map(seconds=>({seconds,current:1013,prior:1000,pass:true})));
  assert.equal(fresh.recheck.elapsed,5500);
  assert.equal(fresh.recheck.parallel,true);
  assert.equal(candidate({...trial,...await parallel('weak')},request,s,5300000),undefined);
  for (const mode of ['focus','late','gear','missing','mismatch']) assert.equal(await parallel(mode),undefined);
  const priced={...trial,...await refresh()};
  assert.equal(priced.status,'expired');
  assert.equal(candidate(priced,request,s,5300000).expires,7000001);
  assert.equal(candidate(priced,request,s,7000001),undefined);
  const next={status:'active',change:{...change,unitId:'y'}};
  assert.equal(priorRetention(priced,change,s,5400000),undefined);
  assert.equal(priorRetention(priced,next.change,{...s,epoch:5},5400000),undefined);
  assert.equal(priorRetention(priced,next.change,s,7000001),undefined);
  next.retained=priorRetention(priced,next.change,s,5400000);
  assert.deepEqual(candidate(next,request,s,5500000),candidate(priced,request,s,5500000));
  assert.equal(candidate(next,{...request,omitOwner:'x'},s,5500000),undefined);
  assert.equal(candidate(next,request,{...s,worn:{}},5500000),undefined);
  assert.equal(candidate(next,request,s,7000001),undefined);
  assert.deepEqual(priorRetention(next,{unitId:'z'},s,5500000),priced);
  assert.equal(priorRetention({...priced,retained:trial},next.change,s,5500000).retained,undefined);
  assert.equal(await refresh(priced,5000000,6900000),undefined);
  assert.ok((await refresh(priced,5500000,6900000)).recheck);
  gain=1.009;
  const weak={...trial,...await refresh()};
  assert.equal(candidate(weak,request,s,5200002),undefined);
  assert.equal(await refresh(weak,5300000,6900000),undefined);
});
test('a fully renewed item admits only two fresh matching loadouts away from its owner',()=>{
  const horizon={samples:160,wins:130,standardError:.001,gain:.011,halves:[.011,.012]};
  const trial={...record,at:1,until:3600000,samples:160,review:{at:1800000,renew:true,
    confirmed:true,samples:160,epoch:4,estimates:[10,30].map(seconds=>({seconds,current:1015,prior:1000,pass:true}))},
    evidence:{eligible:true,native:[.015,.016,.015],blocks:[300,460].map(seedStart=>({
      seedStart,short:horizon,full:horizon}))}};
  const s={...state(),worn:{x:{weapon:'b'}},equipped:'a|b'};
  const audit=ms=>({equipped:s.equipped,time:new Date(ms).toISOString(),guard:{epoch:4},
    from:48,to:48,before:[{id:'y'},{id:'z'}],after:[{id:'y'},{id:'z'}]});
  const pick={...audit(1800001),confirmation:audit(1700000)};
  const now=1810000;
  assert.equal(permitsRowReview(trial,s,pick,now),true);
  assert.equal(permitsRowReview(null,s,pick,now),true);
  assert.equal(permitsRowReview({...trial,status:'expired'},s,pick,now),true);
  assert.equal(permitsRowReview(trial,s,pick,3420000),false);
  assert.equal(permitsRowReview(trial,s,undefined,now),false);
  for (const mutate of [t=>t.review.renew=false,t=>t.review.confirmed=false,t=>t.review.samples=80,
    t=>t.review.estimates[0].current=1005,t=>t.review.epoch++,t=>t.at=1700001,t=>t.until++,
    t=>t.evidence.blocks.pop(),t=>t.recovered=true,(_,v)=>v.worn.x.weapon='d',(_,v)=>v.equipped='b|c',
    (_,v,p)=>p.confirmation.equipped='a|c',(_,v,p)=>delete p.confirmation,(_,v,p)=>p.before[0].id='x',
    (_,v,p)=>p.after[0].id='x',(_,v,p)=>p.from--,(_,v,p)=>p.confirmation.guard.epoch++]) {
    const args=structuredClone([trial,s,pick,now]);
    mutate(...args);
    assert.equal(permitsRowReview(...args),false,String(mutate));
  }
  assert.equal(filterTrial({...eq,bestUnits:['x']},trial,{bestUnits:['x']}).action,'cancel');
});

test('a strong short renewal requests one separate 160-sample check only for an actionable swap',async()=>{
  const horizon={samples:160,wins:130,standardError:.001,gain:.011,halves:[.011,.012]};
  const trial={...record,at:1,until:3600000,samples:160,review:{at:1800000,renew:true,
    confirmed:false,samples:80,endTick:1,epoch:4,
    estimates:[10,30].map(seconds=>({seconds,current:1080,prior:1000,pass:true}))},
    evidence:{eligible:true,native:[.015,.016,.015],blocks:[300,460].map(seedStart=>({
      seedStart,short:horizon,full:horizon}))}};
  const s={...state(),phase:'battle',battleLeft:9,endTick:2,formation:'rows',
    worn:{x:{weapon:'b'},u:{weapon:'v'}},equipped:'a|b'};
  const audit=ms=>({eligible:true,equipped:s.equipped,time:new Date(ms).toISOString(),guard:{epoch:4,formation:'rows'},
    from:48,to:48,before:[{id:'y'},{id:'z'}],after:[{id:'y'},{id:'z'}]});
  const pick={...audit(1800001),confirmation:audit(1700000)};
  const now=1810000;
  assert.equal(permitsRowReview(trial,s,pick,now),false);
  assert.equal(rowCheckNeeded(trial,s,pick,now),trial);
  for(const change of [{confirmation:null},{eligible:false},{equipped:'old'},{from:47},
      {before:[{id:'x'},{id:'z'}]},{guard:{epoch:4,formation:'old'}}])
    assert.equal(rowCheckNeeded(trial,s,{...pick,...change},now),undefined);
  assert.equal(rowCheckNeeded(trial,s,pick,now+600000),undefined);
  assert.equal(rowCheckNeeded({...trial,partner:{status:'pending'}},s,pick,now),undefined);
  const partner={...trial,change:{...change,unitId:'u',to:'v'}};
  trial.partner=partner;
  const api={canWear:true,read:()=>s,simulate:(swaps,n,elements,elixir,seconds,gear)=>{
    assert.equal(n,160);
    return {epoch:s.epoch,damage:gear?100:102};
  }};
  const run=t=>reviewRetention(t,api,s,now,()=>false,()=>now+1,0,null,()=>{},pick);
  const extra=await run(trial);
  assert.deepEqual(Object.keys(extra),['rowReview']);
  Object.assign(trial,extra);
  assert.equal(await run(trial),undefined);
  assert.equal(rowCheckNeeded(trial,s,pick,now+2),partner);
  assert.equal(permitsRowReview(trial,s,pick,now+2),false);
  Object.assign(partner,await run(partner));
  assert.equal(permitsRowReview(trial,s,pick,now+2),true);
  assert.equal(trial.review.samples,80);
  assert.equal(trial.until,3600000);
  partner.rowReview.estimates[0].current=100.9;
  assert.equal(permitsRowReview(trial,s,pick,now+2),false);
  assert.equal(rowCheckNeeded(trial,s,pick,now+2),undefined);
});

test('first term requires a controlled reversal on the exact proposed layout without extending the trial',async()=>{
  const horizon={samples:160,wins:130,standardError:.001,gain:.011,halves:[.011,.012]};
  const trial={...record,at:1000,until:1801000,samples:160,endTick:1,
    estimates:[10,30].map(seconds=>({seconds,before:100,after:105})),
    evidence:{eligible:true,native:[.03,.03,.03],blocks:[300,460].map(seedStart=>({
      seedStart,short:horizon,full:horizon}))}};
  const s={...state(),phase:'battle',battleLeft:9,endTick:2,formation:'rows',
    worn:{x:{weapon:'b'}},equipped:'a|b',favoriteTimes:{}};
  const before=[{id:'y',position:1,element:'water'},{id:'z',position:2,element:'fire'}];
  const after=before.map(u=>({...u,position:3-u.position}));
  const audit=ms=>({eligible:true,equipped:s.equipped,time:new Date(ms).toISOString(),guard:{epoch:4,formation:'rows'},
    from:0,to:0,before,after});
  const pick={...audit(3000),confirmation:audit(2000)},now=4000;
  const units=[{id:'x',position:0,element:'fire'},...before];
  const snapshot={rows:[],world:{units:Object.fromEntries(units.map(u=>[u.id,{...u,elementOptions:[u.element]}])),
    equipment:{byUnit:{x:{equipped:{weapon:'b'}}}}},pool:{x:[{slot:'weapon',instanceId:'a'}]}};
  const workers=(next,run)=>{
    assert.equal(next.world.units.y.position,2);
    return run(async req=>({damage:req.gear?1000:1050,
      control:req.gearControl?{damage:1050,dps:{x:35,y:0,z:0}}:undefined}));
  };
  const api={canWear:true,read:()=>s,capture:()=>structuredClone(snapshot),
    previewRows:(layout,n,seconds,fav)=>{
      assert.deepEqual([layout,n,seconds,fav],[after,40,30,{}]);
      return {epoch:4,damage:1050,units:units.map(({id})=>({id,dps:id==='x'?35:0}))};
    }};
  const run=overrides=>reviewRetention(trial,{...api,...overrides},s,now,()=>false,()=>now+1,0,workers,()=>{},pick);
  assert.equal(permitsRowReview(trial,s,pick,now),false);
  assert.equal(rowCheckNeeded(trial,s,pick,now),trial);
  for (const d of [{samples:80},{estimates:[]},{until:1801001},{estimates:trial.estimates.map(v=>({...v,after:100.2}))}])
    assert.equal(rowCheckNeeded({...trial,...d},s,pick,now),undefined);
  assert.equal(await run({previewRows:null}),undefined);
  assert.equal(await run({previewRows:(...args)=>({...api.previewRows(...args),damage:900})}),undefined);
  const prices=new RowGearPrices(),events=[];
  let controls=0;
  const detached=(first,read=()=>first)=>reviewRetention(trial,{...api,read,
    previewRows:(...args)=>{ controls++;return api.previewRows(...args); }},
    first,now,()=>false,()=>now+1,0,workers,e=>events.push(e),pick,undefined,prices);
  assert.equal(await detached(s),undefined);
  assert.equal(events[0].event,'gear-row-prepare');
  await prices.pending;
  assert.equal(controls,0);
  const next={...s,endTick:3};
  assert.equal(await detached({...next,focused:true}),undefined);
  assert.equal(controls,0);
  let reads=0;
  assert.equal(await detached(next,()=>++reads===1?next:{...next,paused:true}),undefined);
  assert.equal(controls,1);
  assert.equal(events.at(-1).reason,'Gear review interrupted');
  assert.equal(await detached({...next,phase:'result',resultLeft:7}),undefined);
  assert.equal(prices.pending,undefined);
  assert.equal(await detached({...next,phase:'result',resultLeft:9}),undefined);
  assert.equal(events.at(-1).settlement,true);
  await prices.pending;
  assert.equal(await detached({...next,phase:'result',resultLeft:8}),undefined);
  assert.equal(controls,1);
  const fresh=await detached({...s,endTick:4});
  assert.equal(fresh.rowReview.endTick,4);
  assert.ok(fresh.rowReview.replayMs>=0);
  assert.equal(controls,2);
  // A settlement can speculate about the next minute but cannot price
  // a live swap. No second detached job if the next battle matches.
  const projected=new RowGearPrices(),seen=[];
  const repeat=first=>reviewRetention(trial,{...api,read:()=>first,capture:(gear,opening)=>{
    assert.equal(gear,true);
    assert.equal(opening,first.phase==='result');
    const data=structuredClone(snapshot);
    data.world.units.x.favoriteSeconds=first.favoriteTimes.x??0;
    data.openingTimes={x:opening?60:120};
    return data;
  },previewRows:(layout,n,seconds,fav)=>{
    seen.push(fav);
    return api.previewRows(layout,n,seconds,{});
  }},first,now,()=>false,()=>now+1,0,workers,e=>seen.push(e.event),pick,undefined,projected);
  assert.equal(await repeat({...next,phase:'result',resultLeft:9}),undefined);
  await projected.pending;
  assert.deepEqual(seen,['gear-row-prepare']);
  const minute=await repeat({...s,endTick:4,favoriteTimes:{x:60}});
  assert.ok(minute.rowReview);
  assert.equal(minute.rowReview.sameBattle,undefined);
  assert.deepEqual(seen,['gear-row-prepare',{x:60}]);
  const extra=await run();
  assert.deepEqual(extra.rowReview.estimates,fresh.rowReview.estimates);
  assert.deepEqual(Object.keys(extra),['rowReview']);
  Object.assign(trial,extra);
  assert.equal(permitsRowReview(trial,s,pick,now+2),true);
  assert.equal(permitsRowReview(trial,s,{...pick,after:before},now+2),false);
  assert.equal(trial.until,1801000);
  assert.equal(trial.review,undefined);
});

test('a timed out retention confirmation yields one battle for this exact active review only',async()=>{
  const review={renew:false,at:10000,endTick:20,until:180000,
    estimates:[10,30].map(seconds=>({seconds,current:105,prior:100}))};
  const t={...record,until:review.until,review};
  const s={...state(),phase:'battle',battleLeft:9,endTick:120,
    worn:{x:{weapon:'b'}},favoriteTimes:{x:60},equipped:'gear'};
  const retries=new WeakMap(),logs=[];
  const api={canWear:true,capture:async()=>({world:{units:{x:{id:'x',favoriteSeconds:60}},
    equipment:{byUnit:{x:{equipped:{weapon:'b'}}}}},pool:{x:[{slot:'weapon',instanceId:'a'}]}})};
  const run=(at,first=s,trial=t,reason='Equipment review timed out')=>
    reviewRetention(trial,{...api,read:async()=>first},first,at,()=>false,()=>at+8000,0,
      async()=>{throw Error(reason);},e=>logs.push(e),undefined,retries);
  assert.equal(await run(20000),undefined);
  assert.equal(logs[0].retryMs,30000);
  assert.equal(logs[0].slot,'weapon');
  assert.equal(logs[0].id,'x');
  await run(40000);
  assert.equal(logs.length,1);
  await run(40000,s,{...t});
  assert.equal(logs.length,2);
  await run(58000);
  assert.equal(logs.length,3);
  await run(62000,{...s,epoch:5});
  await run(63000,{...s,epoch:5,equipped:'new'});
  t.review={...review};
  await run(64000,{...s,epoch:5,equipped:'new'});
  assert.equal(logs.length,6);
  await run(100000);
  assert.equal(logs.at(-1).retryMs,12000);
  await run(119999);
  assert.equal(logs.length,7);
  await run(120000);
  assert.equal(logs.length,8);
  assert.equal(logs.at(-1).retryMs,undefined);
  await run(181000);
  assert.equal(logs.length,9);
  assert.equal(logs.at(-1).retryMs,undefined);
  assert.equal(t.until,180000);
  assert.equal(t.review.renew,false);
  t.review={...review,samples:80};
  await run(189000);
  assert.equal(logs.at(-1).retryMs,30000);
  await run(209000);
  assert.equal(logs.length,10);
  await run(229000);
  assert.equal(logs.length,11);
  await run(281000);
  assert.equal(logs.at(-1).retryMs,11000);
  await run(299999);
  assert.equal(logs.length,12);
  await run(300000);
  assert.equal(logs.at(-1).retryMs,undefined);
  assert.equal(logs.length,13);
  await run(360000);
  assert.equal(logs.length,13);
  assert.equal(t.until,180000);
  assert.equal(monitorTrial(t,s,360000),'expired');
  const other={...t};
  await run(30000,s,other,'Live gear control mismatch');
  assert.equal(retries.get(other),undefined);
});

test('after takeover a joint swap needs both fresh current and proposed gear comparisons on separate battles',async()=>{
  const horizon={samples:160,wins:130,standardError:.001,gain:.011,halves:[.011,.012]};
  const trial={...record,at:1000,until:1900000,samples:160,
    review:{renew:true,confirmed:true,samples:160,epoch:3,endTick:1,at:100000,
      estimates:[10,30].map(seconds=>({seconds,current:105,prior:100,pass:true}))},
    evidence:{eligible:true,native:[.03,.03,.03],blocks:[300,460].map(seedStart=>({
      seedStart,short:horizon,full:horizon}))}};
  const s={...state(),phase:'battle',battleLeft:9,endTick:2,formation:'rows',
    worn:{x:{weapon:'b'}},equipped:'a|b',favoriteTimes:{}};
  const before=Array.from({length:4},(_,i)=>({id:String(i),position:i+1,element:i%2?'fire':'water'}));
  const after=before.map((u,i)=>({...u,position:1+(i^1)}));
  const audit=(ms,seedStart)=>({time:new Date(ms).toISOString(),eligible:true,equipped:s.equipped,
    before,after,from:0,to:0,holdout:{seedStart,samples:96},guard:{epoch:4,formation:'rows',positions:{}},
    native:[[30,40],[10,160],[30,160],[60,160]].map(([seconds,samples])=>({seconds,samples,gain:.02})),
    frames:[0,1].map(()=>({wins:71,samples:96,halves:[.02,.04],gain:.03,standardError:.005}))});
  const pick={...audit(120000,400),confirmation:audit(110000,300)};
  const units=[{id:'x',position:0,element:'fire'},...before];
  const snapshot={rows:[],world:{units:Object.fromEntries(units.map(u=>[u.id,{...u,elementOptions:[u.element]}])),
    equipment:{byUnit:{x:{equipped:{weapon:'b'}}}}},pool:{x:[{slot:'weapon',instanceId:'a'}]}};
  const layouts=[],live=[];
  const workers=(next,run)=>{
    layouts.push(next.world.units['0'].position);
    return run(async req=>({damage:req.gear?1000:1050,
      control:req.gearControl?{damage:1050,dps:{x:35,0:0,1:0,2:0,3:0}}:undefined}));
  };
  const measure=k=>{
    live.push(k);
    return {epoch:4,damage:1050,units:units.map(({id})=>({id,dps:id==='x'?35:0}))};
  };
  const api={canWear:true,read:()=>s,capture:()=>structuredClone(snapshot),simulate:()=>measure('base'),
    previewRows:layout=>{assert.deepEqual(layout,after);return measure('proposed');}};
  const run=(now,overrides)=>reviewRetention(trial,{...api,...overrides},s,now,()=>false,
    ()=>now+5,0,workers,()=>{},pick);
  assert.equal(permitsRowReview(trial,s,pick,130000),false);
  assert.equal(rowCheckNeeded(trial,s,pick,130000),trial);
  assert.equal(await run(130000,{previewRows:null}),undefined);
  assert.equal(rowCheckNeeded({...trial,review:{...trial.review,epoch:5}},s,pick,130000),undefined);
  const first=await run(130000);
  assert.deepEqual(Object.keys(first),['rowControl']);
  Object.assign(trial,first);
  assert.equal(permitsRowReview(trial,s,pick,130010),false);
  assert.equal(await run(130011),undefined);
  s.endTick+=100;
  const second=await run(150000);
  assert.deepEqual(Object.keys(second),['rowReview']);
  Object.assign(trial,second);
  assert.equal(permitsRowReview(trial,s,pick,150010),true);
  assert.deepEqual(layouts,[1,2]);
  assert.deepEqual(live,['base','proposed']);
  assert.equal(trial.review.epoch,3);
  assert.equal(trial.until,1900000);

  const watch=new FormationWatch();
  watch.candidate=pick;
  const hold=(t,at=310000,patch={})=>watch.holdEquipment({...s,...patch},t,at);
  const control={...trial,rowReview:undefined,rowControl:{...trial.rowControl,at:290000}};
  const checked={...control,rowReview:{...trial.rowReview,at:305000}};
  const partner={...trial,rowControl:undefined,rowReview:undefined,change:{...change,unitId:'y'}};
  s.worn.y={weapon:'b'};
  assert.equal(hold(partner,299999),true);
  assert.equal(hold(partner,300000),false);

  // First captured at 110s, second at 341s. The second completes
  // around 422s, already past the normal first-pass reservation.
  const panel=(ms,seed)=>{
    const r=audit(ms,seed);
    const members=Array.from({length:8},(_,i)=>({id:String(i),position:i+1,element:'water'}));
    return {...r,before:members,after:members.map((u,i)=>({...u,position:1+(i^1)})),conditional:true,
      native:r.native.map((h,i)=>({...h,gain:[.13,.23,.127,.034][i]})),
      frames:r.frames.map(h=>({...h,gain:.20,halves:[.18,.22]}))};
  };
  const late={...panel(341000,400),confirmation:panel(110000,300)};
  watch.candidate=late;
  assert.equal(hold(partner,495000),true);
  assert.equal(permitsRowReview(partner,s,late,495000),false);
  assert.equal(hold(partner,521000),false);
  assert.equal(hold({...partner,undo:true},495000),false);
  for (const patch of [{focused:true},{paused:true},{epoch:5},{equipped:'new'}])
    assert.equal(hold(partner,495000,patch),false);
  for (const mutate of [p=>p.confirmation.native[2].gain=.119,p=>p.frames[1].gain=.09,
      p=>p.confirmation.conditional=false,p=>p.confirmation.holdout.seedStart=350,
      p=>p.after[0].position=99,p=>p.confirmation.time=new Date(75000).toISOString()]) {
    watch.candidate=structuredClone(late);
    mutate(watch.candidate);
    assert.equal(hold(partner,495000),false);
  }
  watch.candidate=pick;
  assert.equal(hold(control),true);
  assert.equal(hold(control,380000),false);
  assert.equal(hold({...checked,partner},390000),true);
  assert.equal(hold({...checked,partner},395000),false);
  assert.equal(hold({...checked,partner:{status:'pending'}}),false);
  assert.equal(hold({...checked,partner:{...partner,undo:true}}),false);
  assert.equal(hold({...checked,rowReview:{...checked.rowReview,at:400000}},420000),false);
  for (const patch of [{focused:true},{paused:true},{epoch:5},{formation:'x'},{equipped:'x'}])
    assert.equal(hold(checked,310000,patch),false);
  for (const delta of [{epoch:3},{pick:'old'},{samples:80},{at:310001},{renewedAt:2000}])
    assert.equal(hold({...control,rowControl:{...control.rowControl,...delta}}),false);
  for(const corrupt of [a=>a.rowControl.epoch=3,a=>a.rowReview.endTick=a.rowControl.endTick,
      a=>a.rowControl.estimates[0].current=1015,a=>a.rowReview.samples=80,a=>a.rowReview.layout='other',
      a=>a.rowControl.parallel=false,a=>a.rowControl.at=a.rowReview.at,a=>a.rowControl.pick='old']){
    const bad=structuredClone(trial);
    corrupt(bad);
    assert.equal(permitsRowReview(bad,s,pick,150010),false);
  }
});

test('large Q6 renewals retain all 80 samples per price with an independent live prefix',async()=>{
  const trial={...record,until:1000000,change:{...change,quality:6}};
  const s={...state(),phase:'battle',battleLeft:9.7,endTick:8100,worn:{x:{weapon:'b'}},
    favoriteTimes:{x:60},gear:135,formation:'lineup',progress:'build',roster:282};
  for(const mode of ['pass','below','focus','gear','drift','missing','overrun']) {
    const end=structuredClone(s),requests=[],log=[];
    const api={canWear:true,read:async()=>end,capture:async()=>({
      world:{units:{x:{id:'x',favoriteSeconds:60}},equipment:{byUnit:{x:{equipped:{weapon:'b'}}}}},
      pool:{x:[{slot:'weapon',instanceId:mode==='missing'?'lost':'a'},{instanceId:'other'}],y:[{}]}}),
      simulate:async(_,n,a,b,seconds,gear)=>{
        assert.equal(n,40);
        assert.equal(gear,undefined);
        return {epoch:4,damage:1200,units:[{id:'x',dps:40}]};
      }};
    const workers=async(snapshot,run)=>{
      assert.deepEqual(snapshot.pool,{x:[{slot:'weapon',instanceId:'a'}]});
      const rows=await run(async q=>{
        requests.push(q);
        assert.equal(q.samples,80);
        assert.equal(q.gearPanel,true);
        if(q.gearControl) return {damage:1200,control:{damage:1200,dps:{x:mode==='drift'?39:40}}};
        if(q.gear) assert.deepEqual(q.gear,back);
        return {damage:q.gear?(mode==='below'?1170:1000):1200};
      });
      if(mode==='focus') end.focused=true;
      if(mode==='gear') end.gear++;
      if(mode==='overrun') end.battleLeft=.9;
      return rows;
    };
    const result=await reviewRetention(trial,api,s,900000,()=>false,()=>904000,0,workers,e=>log.push(e));
    assert.equal(requests.length,mode==='missing'?0:4);
    if(mode==='pass' || mode==='below'){
      assert.equal(result.review.renew,mode==='pass');
      assert.equal(result.review.parallel,true);
      assert.equal(result.review.samples,80);
      assert.equal(result.review.confirmed,false);
    }else assert.equal(result,undefined);
  }
});
