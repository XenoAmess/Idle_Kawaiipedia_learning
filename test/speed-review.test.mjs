import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {SpeedReview,speedTarget,speedWindowPlan} from '../speed-review.mjs';
import {evaluateSpeedBatch} from '../speed-curve.mjs';
import {matchesSpeedProof} from '../speed-batch.mjs';

const s={view:'home',phase:'battle',mode:'normal',fever:{charge:600},invites:[],battleLeft:9,
  epoch:8,endTick:20,formation:'1:water',progress:'p',equipped:'e',levels:40,roster:1,
  positions:{a:1},worn:{a:{}},collection:{revision:2,starRevision:3},items:{speed_up:200}};
const data={world:{pinboard:{revision:2},stars:{revision:3},equipment:{byUnit:{}},itemInventory:s.items,
  units:{a:{id:'a',name:'A',element:'water',position:1,permanentItemUses:{speed_up:61}}}},
  stats:{a:{speed:271}}};
function fixture(){
  const child=new EventEmitter();
  const review=new SpeedReview(()=>child);
  child.send=m=>child.message=m;
  child.kill=()=>child.killed=true;
  const events=[];
  const api={read:async()=>s,capture:async()=>structuredClone(data),
    simulate:async()=>({damage:30000,epoch:8,units:[{id:'a',name:'A',dps:1000}]})};
  const start=(state=s)=>review.start(api,state,Date.now(),e=>events.push(e),5,()=>false);
  return {api,start,events,review,child};
}

test('speed proposals scale past twenty and allow the full available amount',()=>{
  for (const [stock,rate,n] of [[0,0,0],[1,8,0],[4,0,4],[24,0,24],[39,0,39],[40,0,40],[51,0,51],[256,0,256],
      [103,103/15,103],[128,128/15,128],
      [51,8,51],[200,5,130],[2000,160,1960],[45,NaN,0]]) assert.equal(speedTarget(stock,rate),n);
});

test('two frame groups and independent fresh stock are mandatory above twenty',async()=>{
  const {review,events,child,start}=fixture();
  assert.equal(await start(),true);
  const {data,name,amount,seeds}=child.message;
  const sent=[];
  const pool=async (snapshot,run)=>run(o=>{
    sent.push(o);
    if (!o.frames) return o.speedId?{damage:33000}:data.reference;
    const hits=Array(160).fill(o.speedId?110:100);
    return {seedStart:o.seedStart,firstTen:hits,results:hits};
  });
  const {proof}=await evaluateSpeedBatch(data,name,amount,seeds,pool);
  assert.equal(proof.amount,130);
  assert.equal(sent.filter(o=>o.frames).length,4);
  assert.ok(sent.every(o=>o.frames ? !o.speedPrefix : o.speedPrefix===true));
  assert.equal(sent.filter(o=>!o.frames && o.amount===130).length,7);
  assert.ok(matchesSpeedProof(proof,s,Date.now()));
  assert.ok(!matchesSpeedProof(proof,{...s,items:{speed_up:129}},Date.now()));
  child.emit('message',{proof});
  child.emit('exit',0);
  assert.ok(events.at(-1).accepted);
  assert.equal(review.proof,proof);
  assert.equal(review.current(s,Date.now()),proof);
  assert.equal(review.current(s,Date.now(),proof.captured),undefined);
  assert.equal(review.current({...s,epoch:9},Date.now()),undefined);
  assert.equal(review.current(s,proof.captured+900000),undefined);
  await assert.rejects(evaluateSpeedBatch(data,name,201,seeds,pool),/inventory/);
  await assert.rejects(evaluateSpeedBatch(data,name,130,[300,459],pool),/disjoint/);
});

test('avoid player control and discard changed context without cancelling for unrelated attack doses',async()=>{
  for(const diff of [{paused:true},{focused:true},{phase:'result'},{invites:[5]},
    {waiting:[[5,110]]},{fever:{running:true}},{fever:{charge:1680}},{battleLeft:3}]) {
    const {start,child}=fixture();
    assert.equal(await start({...s,...diff}),undefined);
    assert.equal(child.message,undefined);
  }
  for(const diff of [{epoch:9},{collection:{revision:3,starRevision:3}},{formation:'2:water'},
    {worn:{a:{weapon:'changed'}}},{items:{speed_up:129}}]) {
    const {review,start,child}=fixture();
    await start();
    review.observe({...s,progress:'new',levels:55},Date.now(),()=>assert.fail());
    review.observe({...s,...diff},Date.now(),()=>{});
    assert.equal(child.killed,true);
    child.emit('message',{proof:{}});
    assert.equal(review.proof,undefined);
  }
});

test('time repeated speed snapshots to avoid pricing an empty queue or losing an imminent invite',()=>{
  const now=500000;
  const saved={usedAt:{speed_up:now-40000},flow:{changes:[1,2].map(i=>({item:'speed_up',at:now-i*60000,count:4}))}};
  const supply={items:Object.fromEntries(['attack_up','crit_rate_up','crit_mult_up','speed_up'].map(k=>[k,{rate:4}]))};
  const plan=(time=now,elapsed=140000,state=s,proof)=>speedWindowPlan(state,saved,supply,time,elapsed,proof);
  assert.deepEqual(plan(),{wait:true,reserved:true});
  assert.equal(plan(now+60000).wait,false);
  assert.equal(plan(now+60000,100000).wait,true);
  assert.equal(plan(now+60000,100001).wait,false);
  assert.equal(plan(now+80000,50000).wait,false);
  assert.equal(plan(now+60000,50000,{...s,fever:{charge:1660}}).wait,false);
  assert.equal(plan(now+60000,50000,{...s,waiting:[[5,220]]}).wait,false);
  assert.equal(plan(now,270000).wait,false);
  assert.equal(plan(now,140000,{...s,waiting:[[5,160]]}).wait,false);
  saved.flow.changes.pop();
  assert.equal(plan().wait,false);
  assert.equal(plan(now,140000,s,{captured:now-120000,amount:130}).reserved,true);
  assert.equal(plan(now,140000,s,{captured:now-360000,amount:130}).reserved,false);
  assert.equal(plan(now,140000,s).reserved,false);
});

test('a pending board placement cannot give a long layout scan the next speed opening',()=>{
  const reserve=state=>speedWindowPlan(state,{},undefined,1000,undefined,undefined,true).reserved;
  assert.equal(reserve(s),true);
  assert.equal(reserve({...s,items:{speed_up:1}}),false);
  assert.equal(reserve({...s,waiting:[[5,80]]}),false);
  assert.equal(speedWindowPlan(s,{},undefined,1000).reserved,false);
});

test('the speed slot is visible before capture and expires on a stale clock or interrupted build',async()=>{
  const {review,api,start,child}=fixture();
  assert.ok(review.eligible(s,Date.now()));
  for(const diff of [{focused:true},{phase:'result'},{battleLeft:5},{items:{speed_up:1}},
    {fever:{charge:1680}},{waiting:[[5,99]]}])
    assert.equal(review.eligible({...s,...diff},Date.now()),false);
  api.capture=async()=>null;
  await start();
  assert.equal(child.message,undefined);
  assert.equal(review.eligible(s,Date.now()),false);
  assert.ok(review.eligible(s,Date.now()+16000));
});

test('a stale nomination reserves a short retry window without skipping the next capture guard',async()=>{
  const {review,child,start}=fixture();
  const now=Date.now();
  review.next=now+10000;
  assert.equal(review.reserve(s,now),true);
  assert.equal(review.eligible(s,now),false);
  assert.equal(await start(),undefined);
  assert.equal(child.message,undefined);
  assert.equal(review.reserve({...s,focused:true},now),false);
  assert.equal(review.reserve({...s,waiting:[[5,60]]},now),false);
  assert.equal(review.reserve({...s,items:{speed_up:1}},now),false);
  review.next=now+120000;
  assert.equal(review.reserve(s,now),false);
});

test('one larger quote after a windfall keeps the original age and falls back only on failure',async()=>{
  for (const outcome of ['declined','replaced','invalidated']) {
    const {review,api,events,child}=fixture();
    const prior=review.proof={amount:10,captured:Date.now()-60000};
    assert.equal(review.canExpand(s,prior,5),true);
    assert.equal(review.canExpand({...s,items:{speed_up:29}},prior,5),false);
    assert.equal(review.canExpand(s,{...prior},5),false);
    assert.equal(await review.start(api,s,Date.now(),e=>events.push(e),5,()=>false,prior),true);
    assert.equal(events.at(-1).replaces,10);
    assert.equal(review.proof,undefined);
    if (outcome==='invalidated') review.observe({...s,epoch:9},Date.now(),()=>{});
    else if (outcome==='replaced') {
      const {data,name,amount,seeds}=child.message;
      const {proof}=await evaluateSpeedBatch(data,name,amount,seeds,async (_,run)=>run(o=>{
        if (!o.frames) return o.speedId?{damage:33000}:data.reference;
        const hits=Array(160).fill(o.speedId?110:100);
        return {seedStart:o.seedStart,firstTen:hits,results:hits};
      }));
      child.emit('message',{proof});
    } else child.emit('message',{blocks:[]});
    child.emit('exit',0);
    if (outcome==='declined') {
      assert.equal(review.proof,prior);
      assert.equal(review.canExpand(s,prior,5),false);
      assert.equal(events.at(-1).event,'speed-audit-fallback');
    } else assert.equal(review.proof?.amount,outcome==='replaced'?130:undefined);
  }
});

test('one declined startup stack gets a fresh half-size review only on the same build',async()=>{
  for (const variant of ['same','gear','control','income','timeout','error']) {
    const {api,events}=fixture();
    const children=[];
    const review=new SpeedReview(()=>{
      const child=new EventEmitter();
      child.send=data=>child.message=data;
      children.push(child);
      return child;
    });
    const start=(now,rate,state=s)=>{
      api.read=async()=>state;
      api.simulate=async()=>({damage:30000,epoch:state.epoch,units:[{id:'a',name:'A',dps:1000}]});
      return review.start(api,state,now,e=>events.push(e),rate,()=>false);
    };
    assert.equal(await start(Date.now(),0),true);
    const [first]=children;
    assert.equal(first.message.amount,200);
    first.emit('message',variant==='error'?{error:'interrupted'}:{blocks:[{},{}]});
    first.emit('exit',0);
    assert.equal(review.proof,undefined);
    const state={...s,...(variant==='gear'?{equipped:'changed'}:variant==='control'?{epoch:9}:{})};
    const at=review.next+(variant==='timeout'?900000:0);
    assert.equal(await start(at,variant==='income'?5:0,state),true);
    const second=children[1];
    assert.equal(second.message.amount,variant==='same'?100:variant==='income'?130:200);
    assert.ok(second.message.seeds[0]-first.message.seeds[1]>=160);
    if(variant==='same'){
      assert.equal(events.at(-1).retryOf,200);
      second.emit('message',{blocks:[{},{}]});
      second.emit('exit',0);
      assert.equal(review.proof,undefined);
      assert.equal(review.declined,undefined);
    }
  }
});

test('reject a sub-percent nomination at the first mandatory horizon, before any frame blocks',async()=>{
  for (const [seconds,expected,priced] of [[10,'fast',2],[30,'full',6],[60,'extended',7]]) {
    const {start,child}=fixture();
    await start();
    const {data,name,seeds}=child.message;
    const calls=[];
    const pool=async (_,run)=>run(o=>{
      assert.ok(!o.frames);
      if (!o.speedId) return data.reference;
      calls.push(o);
      // Keep the prefix positive, with later evidence stronger. Only the
      // 160-sample nomination threshold can rule this trial out.
      return {damage:o.samples===160 && o.seconds===seconds?30240:30300};
    });
    const {proof,reports}=await evaluateSpeedBatch(data,name,2,seeds,pool);
    assert.equal(proof,undefined);
    assert.equal(calls.length,priced);
    for(const r of reports) {
      assert.equal(r.rows[0].failedAt,expected+'-below-1pct');
      assert.equal(r.rows[0].gains[expected],.008);
      assert.equal(r.rows[0].holdout,undefined);
    }
  }
});

test('reprice a sub-percent thirteen-bottle award after a second restock, never reuse the failed evidence',async()=>{
  for (const reason of ['fast-below-1pct','full-below-1pct','extended-below-1pct','firstTen-split','preview']) {
    const {api,review,child,events,start}=fixture();
    const before={...s,items:{speed_up:13}};
    api.read=async()=>before;
    assert.ok(await start(before));
    assert.equal(child.message.amount,13);
    child.emit('message',{blocks:[{failed:reason},{failed:reason}]});
    child.emit('exit',0);
    const due=review.next;
    const after={...s,items:{speed_up:26}};
    const watch=(diff,at=due-95000)=>review.observe({...after,...diff},at,e=>events.push(e));
    watch({},due-116000);
    for(const diff of [{items:{speed_up:19}},{epoch:9},{paused:true},{focused:true},
        {phase:'result'},{waiting:[[5,60]]},{fever:{charge:1700}}]) watch(diff);
    assert.equal(review.next,due);
    watch({});
    if (reason.endsWith('1pct')) {
      assert.equal(review.next,due-95000);
      assert.equal(review.eligible(after,due-95000),true);
      assert.deepEqual(events.at(-1),{event:'speed-audit-refill',from:13,stock:26,remaining:95000});
    } else assert.equal(review.next,due);
    assert.equal(review.current(after,due-95000),undefined);
    const n=events.length;
    watch({});
    assert.equal(events.length,n);
  }
});

test('price speed earlier only after a recent pair of verified debits and sustained high intake',()=>{
  const now=900000;
  const drops=[1,2].map(i=>({item:'speed_up',at:now-i*60000,count:96}));
  const pair=[{item:'attack_up',count:-210,at:now-60000},{item:'crit_mult_up',count:-156,at:now-56000}];
  const state={...s,epoch:3,fever:{charge:200}};
  const decide=(age,elapsed=140000,changes=pair,epoch=3,attack=48)=>{
    const saved={usedAt:{speed_up:now-age},flow:{epoch,changes:[...drops,...changes]}};
    const items={attack_up:{rate:attack},speed_up:{rate:96},crit_rate_up:{rate:48},crit_mult_up:{rate:48}};
    return speedWindowPlan(state,saved,{items},now,elapsed).wait;
  };
  assert.equal(decide(19999),true);
  assert.equal(decide(20000),false);
  assert.equal(decide(99999,60000),true);
  assert.equal(decide(100000,60000),false);
  assert.equal(decide(100000,40000),true);
  assert.equal(decide(20000,140001),true);
  assert.equal(decide(20000,140000,pair,4),true);
  assert.equal(decide(20000,140000,pair,3,47.9),true);
  for(const changes of [[],pair.slice(1),pair.toReversed(),
    pair.map(e=>({...e,at:e.at-300000})),[pair[0],{...pair[1],count:-23}],
    [pair[0],{...pair[1],item:pair[0].item}],[pair[0],{...pair[1],at:now-50000}],
    [{...pair[0],count:210},pair[1]]])
    assert.equal(decide(20000,140000,changes),true);
});

test('old speed-only awards may start ahead of pins, with a bounded board hold',async()=>{
  const {review,start,child}=fixture();
  const now=Date.now();
  const items={...s.items,attack_up:0,crit_mult_up:0,crit_rate_up:0};
  const state={...s,items};
  const drop={item:'speed_up',at:now-60000,count:113};
  const flow={epoch:s.epoch,stock:items,changes:[drop]};
  assert.equal(review.boardPriority(state,now,{flow}),true);
  const stock={...items,speed_up:39};
  const changes=[0,1,2].map(i=>({...drop,count:13,at:drop.at-i*200000}));
  const many={flow:{...flow,stock,changes}};
  assert.equal(review.boardPriority({...state,items:stock},now,many),false);
  const ready={...state,supply20Extra:true,items:stock};
  assert.equal(review.boardPriority(ready,now,many),true);
  assert.equal(review.boardPriority(ready,now-1,many),false);
  assert.equal(review.boardPriority(ready,now,{...many,usedAt:{speed_up:changes[2].at}}),false);
  assert.equal(review.boardPriority(state,now-1,{flow}),false);
  assert.equal(review.boardPriority(state,now+840000,{flow}),false);
  for (const diff of [{pending:{}},{flow:{...flow,epoch:9}},{usedAt:{speed_up:drop.at}},
    {flow:{...flow,changes:[{...drop,count:47}]}}])
    assert.equal(review.boardPriority(state,now,{flow,...diff}),false);
  for (const diff of [{paused:true},{focused:true},{waiting:[[5,120]]},{items:{...items,attack_up:1}},
    {items:{...items,speed_up:130}},{fever:{charge:1680}}])
    assert.equal(review.boardPriority({...state,...diff},now,{flow}),false);
  assert.ok(await start(state));
  const at=review.started;
  assert.equal(review.holdBoard(state,at+10000),false);
  review.boardStart=at;
  assert.equal(review.holdBoard(state,at+10000),true);
  for(const diff of [{epoch:9},{focused:true},{paused:true},{invites:[5]},{waiting:[[5,120]]},
      {collection:{revision:4}},{items:{speed_up:10}},{fever:{running:true}}])
    assert.equal(review.holdBoard({...state,...diff},at+10000),false);
  assert.equal(review.holdBoard(state,at+60000),false);
  child.emit('exit',0);
  assert.equal(review.holdBoard(state,at+10000),false);
  assert.equal(review.holdBoard(state,at+20000,{captured:at}),true);
  assert.equal(review.holdBoard(state,at+20000,{captured:at-1}),false);
});

test('a fresh full-stock low gain may request one restock without authorizing a dose',async()=>{
  const {api,child,events,review}=fixture();
  const state={...s,supply20Extra:true,items:{speed_up:52}};
  api.read=async()=>state;
  api.capture=async()=>({...structuredClone(data),stats:{a:{speed:5458}}});
  const at=Date.now();
  assert.ok(await review.start(api,state,at,e=>events.push(e),.9,()=>false));
  assert.equal(child.message.amount,52);
  const block={failed:'fast-below-1pct',gain:.00888};
  assert.equal(review.refill(state,at,{}),undefined);
  child.emit('message',{blocks:[block,block]});
  child.emit('exit',0);
  const now=review.next-110000;
  const allow=(diff={},saved={},time=now)=>review.refill({...state,...diff},time,saved);
  assert.deepEqual(allow(),{id:'a',amount:52,speed:5458,used:61,captured:at,gain:.00888});
  assert.equal(review.current(state,now),undefined);
  for (const diff of [{paused:true},{focused:true},{epoch:9},{progress:'other'},{equipped:'gear'},
    {formation:'other'},{items:{speed_up:51}},{items:{speed_up:65}},{supply20Extra:false},
    {collection:{...state.collection,revision:3}},{collection:{...state.collection,starRevision:4}}])
    assert.equal(allow(diff),undefined);
  for(const saved of [{pending:{}},{study:{}},{usedAt:{speed_up:at}}]) assert.equal(allow({},saved),undefined);
  assert.equal(allow({},{},at+900000),undefined);
  const log=e=>events.push(e);
  review.observe({...state,items:{speed_up:64}},now,log);
  assert.equal(review.next,now+110000);
  review.observe({...state,items:{speed_up:65}},now,log);
  assert.equal(review.next,now);
  assert.equal(allow(),undefined);
  assert.equal(review.current({...state,items:{speed_up:65}},now),undefined);
});

test('a partial, inconclusive or out-of-band trial cannot extend the supply limit',async()=>{
  const block={failed:'full-below-1pct',gain:.008};
  for (const [speed,blocks] of [[5458,[block]],[5458,[block,{...block,gain:.005}]],
    [5458,[block,{...block,failed:'firstTen-split'}]],[5458,[block,{...block,gain:0}]],
    [5458,[{...block,gain:.011},{...block,gain:.011}]],[1458,[block,block]],[2100,[block,block]]]) {
    const {api,child,review}=fixture();
    const state={...s,supply20Extra:true,items:{speed_up:52}};
    api.read=async()=>state;
    api.capture=async()=>({...structuredClone(data),stats:{a:{speed}}});
    assert.ok(await review.start(api,state,Date.now(),()=>{},.9,()=>false));
    assert.equal(child.message.amount,speed===1458?32:52);
    child.emit('message',{blocks});
    child.emit('exit',0);
    assert.equal(review.refill(state,review.next-110000,{}),undefined);
  }
});

test('small rejected lots idle for ten minutes, with release on stock, control or build change',()=>{
  const r=new SpeedReview();
  r.lowGain={at:100,amount:5};
  r.next=120100;
  r.id='a';
  r.starting={...s,ranks:{a:612},items:{speed_up:5}};
  const state=r.starting;
  assert.equal(r.eligible(state,120100),false);
  assert.equal(r.eligible(state,600100),true);
  for(const change of [{items:{speed_up:6}},{epoch:9},{progress:'new'},{ranks:{a:613}}])
    assert.equal(r.eligible({...state,...change},120100),true);
});

test('a small high-speed stack cannot bypass later screens after passing its early horizon',async()=>{
  for (const reject of ['preview','long','none']) {
    const {start,child}=fixture();
    await start();
    const {data,name,seeds}=child.message;
    data.stats.a.speed=3700;
    const calls=[];
    const {proof}=await evaluateSpeedBatch(data,name,26,seeds,async(_,run)=>run(o=>{
      if (!o.frames) {
        if (!o.speedId) return data.reference;
        calls.push([o.seconds,o.samples]);
        return {damage:(reject==='preview' && o.samples===8) ||
          (reject==='long' && o.seconds===60 && o.samples===24) ? 30000:31000};
      }
      assert.equal(reject,'none');
      const hits=Array(160).fill(o.speedId?110:100);
      return {seedStart:o.seedStart,firstTen:hits,results:hits};
    }));
    assert.deepEqual(calls.slice(0,2),[[10,24],[10,160]]);
    assert.equal(calls.length,{preview:3,long:5,none:7}[reject]);
    assert.equal(!!proof,reject==='none');
  }
});

test('a verified dose invalidates the previous restock quote before the third result',()=>{
  const at=1000000,now=at+73000;
  const build={...s,progress:'after',endTick:200,supply20Extra:true,items:{
    attack_up:0,crit_mult_up:4,crit_rate_up:27,speed_up:36},surplusCarry:'a',rateCapped:'a'};
  const saved={last:at+49000,recent:{verified:true,item:'attack_up',amount:50,after:{stock:0}},
    study:{progress:'after',epoch:s.epoch,after:[{}],lastTick:100}};
  const attempt=(edit=()=>{})=>{
    const r=new SpeedReview(),events=[];
    r.started=at-4000;
    r.starting={...s,progress:'before'};
    r.next=at+120000;
    r.lowGain={at,amount:36,epoch:s.epoch,refill:{id:'a',amount:36,gain:.00495,used:200}};
    assert.deepEqual(r.repeatHint,{at,amount:36,epoch:s.epoch,gain:.00495});
    const v={s:structuredClone(build),saved:structuredClone(saved),seal:now-300000,r};
    edit(v);
    r.observe(v.s,now,e=>events.push(e),v.saved,v.seal);
    assert.equal(r.current(v.s,now),undefined);
    assert.equal(r.refill(v.s,now,v.saved),undefined);
    return {r,events};
  };
  const {r,events}=attempt();
  assert.equal(r.next,now);
  assert.equal(r.lowGain,undefined);
  assert.deepEqual(r.repeatHint,{at,amount:36,epoch:s.epoch,gain:.00495});
  for (const patch of [{items:{speed_up:49}},{epoch:s.epoch+1},{paused:true},{focused:true}]) {
    const next=attempt().r;
    next.observe({...build,...patch},now+1,()=>{},saved,now-300000);
    assert.equal(next.repeatHint,undefined);
  }
  assert.equal(attempt(v=>v.r.lowGain.refill.amount=37).r.repeatHint,undefined);
  assert.deepEqual(events,[{event:'speed-audit-refresh',stock:36,remaining:47000,item:'attack_up'}]);
  r.observe(build,now+1,e=>events.push(e),saved,now-300000);
  assert.equal(events.length,1);
  for (const edit of [v=>v.s.focused=true,v=>v.s.epoch++,v=>v.saved.pending={},
    v=>v.s.progress='other',v=>v.saved.study.after.push({}),v=>v.saved.study.lastTick--,
    v=>v.saved.recent.verified=false,v=>v.saved.recent.item='speed_up',v=>v.saved.last=at-1,
    v=>v.s.items.crit_mult_up=7,v=>v.s.items.speed_up--,v=>v.s.supply20Extra=false,
    v=>v.s.fever.charge=1660,v=>v.s.battleLeft=4,v=>v.seal=now-90000,
    v=>v.r.lowGain.refill=undefined,v=>v.r.next++,v=>v.r.starting.progress='after']) {
    const out=attempt(edit);
    assert.notEqual(out.r.next,now);
    assert.equal(out.events.length,0);
  }
});

test('postpone a fresh small refill until power pricing without reserving unrelated work',()=>{
  const now=1000000,at=now-30000,used=now-400000;
  const fixture=stock=>{
    const state={...s,items:{speed_up:stock,attack_up:50,crit_mult_up:52}};
    const changes=[{item:'speed_up',at:used,count:-39},
      ...(stock>=26?[{item:'speed_up',count:13,at:used+60000}]:[]),
      {item:'speed_up',count:13,at},{item:'attack_up',count:50,at},{item:'crit_mult_up',count:50,at}];
    return {state,saved:{usedAt:{speed_up:used},flow:{epoch:8,stock:{...state.items},changes}}};
  };
  const run=({state,saved},time=now,proof,placing)=>speedWindowPlan(state,saved,undefined,time,0,proof,placing);
  for(const n of [13,26]){
    const f=fixture(n);
    assert.deepEqual(run(f),{wait:true,reserved:false,powerUntil:at+75000});
    assert.equal(run(f,at+75000).wait,false);
    assert.equal(run(f,at-1).wait,false);
    assert.equal(run(f,now,{captured:now-100,amount:n}).wait,false);
    assert.equal(run(f,now,null,true).wait,false);
  }
  assert.equal(run(fixture(39)).wait,false);
  for(const edit of [
    f=>f.state.epoch++,f=>f.saved.flow.stock.speed_up--,f=>f.state.fever={charge:1600},
    f=>f.state.waiting=[[5,20]],f=>f.saved.usedAt.speed_up++,
    f=>f.saved.flow.changes[0].count=-26,f=>f.saved.flow.changes[1].count=12,
    f=>f.saved.flow.changes.at(-1).at--,f=>f.saved.flow.changes.at(-1).count=23,
    f=>f.state.items.attack_up=f.saved.flow.stock.attack_up=0,
    f=>f.saved.flow.changes.push({item:'attack_up',count:-40,at:at+200})
  ]) {
    const data=fixture(26);
    edit(data);
    assert.equal(run(data).wait,false);
  }
});

test('only a very weak fast screen can defer rechecks across doses on an unchanged dominant carry',async()=>{
  const make=async(gain=.0025,speed=5200,other=gain,failed='fast-below-1pct')=>{
    const {api,start,review,child,events}=fixture();
    const before={...s,ranks:{a:900},rateCapped:'a',smallCarrySpeed:speed,items:{speed_up:13}};
    api.read=async()=>before;
    api.capture=async()=>({...structuredClone(data),stats:{a:{speed}}});
    assert.ok(await start(before));
    child.emit('message',{blocks:[{failed,gain},{failed,gain:other}]});
    child.emit('exit',0);
    return {r:review,state:{...before,progress:'other dose'},due:review.next,events};
  };
  const {r,state,due,events}=await make();
  assert.equal(r.eligible(state,due),false);
  assert.equal(r.eligible(state,due+179999),false);
  assert.equal(r.eligible(state,due+180000),true);
  assert.equal(r.current(state,due),undefined);
  assert.equal(r.refill({...state,supply20:true},due,{}),undefined);
  for (const diff of [{items:{speed_up:14}},{epoch:9},{formation:'other'},{equipped:'new'},
    {smallCarrySpeed:5201},{smallCarrySpeed:undefined},{rateCapped:'b'},{ranks:{a:901}},
    {collection:{...s.collection,revision:3}},{collection:{...s.collection,starRevision:4}}])
    assert.equal(r.eligible({...state,...diff},due),true);
  const board={...s.collection,nextId:202,boards:[{board:1,placed:[{id:1,x:2}]}],mounted:{'pin/a':1}};
  const x=await make(.00139,9345);
  x.r.starting.collection=board;
  const fresh={...x.state,collection:{...structuredClone(board),revision:3}};
  assert.equal(x.r.eligible(fresh,x.due),false);
  assert.equal(x.r.eligible(fresh,x.due+180000),true);
  assert.equal(x.r.refill({...fresh,supply20:true},x.due,{}),undefined);
  assert.equal(x.r.current(fresh,x.due),undefined);
  for (const diff of [{revision:4},{revision:1},{nextId:203},{starRevision:4},{mounted:{}},
    {boards:[{board:1,placed:[{id:1,x:3}]}]}])
    assert.equal(x.r.eligible({...fresh,collection:{...fresh.collection,...diff}},x.due),true);
  for (const diff of [{items:{speed_up:26}},{rateCapped:'b'},{smallCarrySpeed:9346}])
    assert.equal(x.r.eligible({...fresh,...diff},x.due),true);
  // Two unmounted drops between reviews of the same 13 bottles.
  const full=await make(.001266,10273);
  const start=full.r.starting.collection={...board,revision:74,
    boards:[{...board.boards[0],pin:0,sticker:0}]};
  const after={...full.state,collection:{...structuredClone(start),revision:76}};
  assert.equal(full.r.eligible(after,full.due),false);
  assert.equal(full.r.preparePause({...after,phase:'result',resultLeft:3},full.due),false);
  assert.equal(full.r.eligible(after,full.due+180000),true);
  assert.equal(full.r.refill({...after,supply20:true},full.due,{}),undefined);
  assert.equal(full.r.current(after,full.due),undefined);
  for (const diff of [{revision:73},{revision:76.5},{starRevision:9},{nextId:203},{mounted:{}},
    {boards:[{...start.boards[0],placed:[{id:1,x:3}]}]}])
    assert.equal(full.r.eligible({...after,collection:{...after.collection,...diff}},full.due),true);
  for (const k of ['pin','sticker']) {
    start.boards[0][k]=after.collection.boards[0][k]=1;
    assert.equal(full.r.eligible(after,full.due),true);
    start.boards[0][k]=after.collection.boards[0][k]=0;
  }
  const n=events.length;
  for (const at of [due,due+1]) r.observe(state,at,e=>events.push(e));
  assert.deepEqual(events.slice(n),[{event:'speed-audit-small-hold',stock:13,remaining:180000}]);
  for (const args of [[.002501],[0],[.002,5199],[.002,5200,.0021],[.002,5200,.002,'full-below-1pct']]) {
    const t=await make(...args);
    assert.equal(t.r.eligible(t.state,t.due),true);
  }
});

test('a changed build can retire one stale full-stack refill delay without a dose study',()=>{
  const at=1_000_000,now=at+47000;
  const attempt=(patch={},saved={},lastSeal=now-600000,time=now)=>{
    const r=new SpeedReview(),events=[];
    const state={...s,items:{speed_up:26,attack_up:0,crit_mult_up:0,crit_rate_up:5},
      supply20:true,equipped:'new',...patch};
    r.started=at-3500;
    r.starting={...state,progress:'p',equipped:'e',formation:s.formation,epoch:s.epoch};
    r.next=at+120000;
    r.lowGain={at,amount:26,epoch:s.epoch,refill:{id:'a',amount:26,captured:r.started}};
    r.observe(state,time,e=>events.push(e),saved,lastSeal);
    r.observe(state,time+1,e=>events.push(e),saved,lastSeal);
    assert.equal(r.current(state,time),undefined);
    return {r,events,state};
  };
  for(const diff of [{},{equipped:'e',progress:'new'}]){
    const {r,events,state}=attempt(diff);
    assert.equal(r.next,now);
    assert.equal(r.lowGain,undefined);
    assert.equal(r.refill(state,now,{}),undefined);
    assert.deepEqual(events,[{event:'speed-audit-refresh',stock:26,remaining:73000,reason:'stale refill'}]);
    assert.equal(r.eligible(state,now),true);
  }
  for(const args of [[{equipped:'e'}],[{paused:true}],[{focused:true}],[{epoch:9}],
    [{formation:'new'}],[{supply20:false}],[{fever:{charge:1620}}],[{battleLeft:5}],
    [{items:{speed_up:26,attack_up:2,crit_mult_up:0,crit_rate_up:5}}],
    [{},{pending:{}}],[{},{study:{}}],[{},{usedAt:{speed_up:at}}],[{},{},now-179998],
    [{},{},now-300000,at+29998],[{},{},now-300000,at+110000]]) {
    const {events,r}=attempt(...args);
    assert.deepEqual(events,[]);
    assert.equal(r.next,at+120000);
  }
});

test('the tail of settlement may drain a row worker but cannot start a speed audit',async()=>{
  const {review,child}=fixture(),now=Date.now(),tail={...s,phase:'result',resultLeft:4};
  assert.ok(review.preparePause(tail,now));
  assert.equal(review.reserve(tail,now),false);
  assert.equal(review.eligible(tail,now),false);
  assert.equal(await review.start({capture:()=>assert.fail()},tail,now,()=>{},5,()=>false),undefined);
  assert.equal(child.message,undefined);
  for(const patch of [{phase:'battle'},{resultLeft:4.01},{resultLeft:0},{paused:true},{focused:true},
      {mode:'challenge'},{skillActive:true},{invites:[1]},{waiting:[[1,120]]},{collection:null},
      {fever:{charge:1675}},{fever:{charge:0,running:true}},{items:{speed_up:1}}])
    assert.equal(review.preparePause({...tail,...patch},now),false);
  review.next=now+4001;
  assert.equal(review.preparePause(tail,now),false);
  review.next=now+3999;
  assert.ok(review.preparePause(tail,now));
  review.child=child;
  assert.equal(review.preparePause(tail,now),false);
});

test('a repeated narrow miss reprices the fast panel but cannot create a speed nomination',async()=>{
  const now=Date.now(),m=structuredClone(data),gain=.0051;
  m.time=new Date(now).toISOString();
  m.epoch=8;
  m.formation='1:water';
  m.reference={damage:30000,dps:{a:1000}};
  m.stats.a.speed=7500;
  m.world.itemInventory.speed_up=39;
  for(const [previous,short,skip] of [[gain,153,true],[gain,162,false],[.0054,162,true],[.0056,168,false],
    [undefined,153,false],[NaN,153,false],['0.0051',153,false]]) {
    const seen=[];
    const pool=async (_,run)=>run(async q=>{
      seen.push(q);
      if(!q.frames)return q.speedId?{damage:30000+short}:m.reference;
      const hits=Array(q.samples).fill(q.speedId?30300:30000);
      return {seedStart:q.seedStart,results:hits,firstTen:hits};
    });
    const {proof,reports}=await evaluateSpeedBatch(m,'A',39,[now,now+160],pool,previous);
    assert.equal(seen.filter(q=>q.seconds===10 && q.samples===160).length,2);
    assert.equal(seen.filter(q=>q.frames).length,skip?0:4);
    assert.equal(!!proof,!skip);
    if(skip)for(const report of reports){
      assert.equal(report.rows[0].failedAt,'fast-below-1pct');
      assert.ok(report.rows[0].repeatMargin);
      assert.equal(report.rows[0].holdout,undefined);
    }
  }
});

test('only the next compatible reprice can use two failed independent opening margins',async()=>{
  for(const fault of ['seed','mixed','gauge','stock','gear','age','board','control','used','speed','supply',null]){
    const {review,child,api,start}=fixture();
    const state={...structuredClone(s),items:{speed_up:39},supply20Extra:true};
    const snapshot=structuredClone(data);
    snapshot.stats.a.speed=7500;
    snapshot.world.itemInventory.speed_up=39;
    api.read=async()=>state;
    api.capture=async()=>structuredClone(snapshot);
    assert.ok(await start(structuredClone(state)));
    const gain=.0051;
    child.emit('message',{blocks:child.message.seeds.map((seed,i)=>({
      failed:'fast-below-1pct',gain,firstTen:gain,full:gain,seed:fault==='seed'?9:seed,
      directGauge:fault!=='gauge',audit:fault==='mixed' && i?'full-margin':'firstTen-margin'}))});
    child.emit('exit',0);
    if(fault==='gear')state.equipped='new';
    if(fault==='age')review.marginMiss.at-=300001;
    if(fault==='stock')snapshot.world.itemInventory.speed_up=state.items.speed_up=52;
    if(fault==='board')state.collection.revision++;
    if(fault==='control')state.epoch++;
    if(fault==='used')snapshot.world.units.a.permanentItemUses.speed_up++;
    if(fault==='speed')snapshot.stats.a.speed++;
    if(fault==='supply')state.supply20Extra=false;
    state.progress='new';
    api.simulate=async()=>({damage:30000,epoch:state.epoch,units:[{id:'a',name:'A',dps:1000}]});
    review.next=0;
    assert.ok(await start(state));
    assert.equal(child.message.rejectedGain,fault?undefined:gain,fault);
    assert.equal(review.marginMiss,undefined);
  }
});

test('a broader refill-only margin requires a slow full review and a pair of independent misses',async t=>{
  const at=1800000;
  let clock=at;
  t.mock.method(Date,'now',()=>clock);
  for(const [ms,gain,eligible] of [[59999,.00537653,false],[60000,.00537653,true],
    [140382,.0055,true],[140382,.005501,false],[15000,.0051,true]]) {
    clock=at;
    const {review,api,child,start}=fixture();
    const state={...structuredClone(s),supply20Extra:true,items:{speed_up:42}};
    const copy=structuredClone(data);
    copy.stats.a.speed=7774;
    copy.world.itemInventory.speed_up=42;
    api.read=async()=>state;
    api.capture=async()=>structuredClone(copy);
    assert.ok(await start(structuredClone(state)));
    clock+=ms;
    child.emit('message',{blocks:child.message.seeds.map(seed=>({
      failed:'fast-below-1pct',audit:'firstTen-margin',directGauge:true,
      firstTen:gain,full:gain,gain,seed}))});
    child.emit('exit',0);
    assert.equal(!!review.marginMiss,eligible);
    assert.equal(review.proof,undefined);
    clock+=121000;
    state.progress='new';
    assert.ok(await start(state));
    assert.equal(child.message.rejectedGain,eligible?gain:undefined);
    assert.equal(review.marginMiss,undefined);
  }
});

test('two independent matching 42-bottle reviews can share a minute only for the next refill',async t=>{
  let now=1000000;
  t.mock.method(Date,'now',()=>now);
  for (const fault of ['short','gear','uses','gain','age','stock','audit','gauge','focus','expired',null]) {
    const {review,api,start}=fixture();
    let worker;
    review.spawn=()=>{
      worker=new EventEmitter();
      worker.send=msg=>worker.message=msg;
      return worker;
    };
    const state={...structuredClone(s),items:{speed_up:42},supply20Extra:true};
    const copy=structuredClone(data);
    copy.stats.a.speed=8046;
    copy.world.itemInventory.speed_up=42;
    api.read=async()=>state;
    api.capture=async()=>structuredClone(copy);
    const gain=.005219993567523164;
    const run=async (ms,failed)=>{
      assert.ok(await start(structuredClone(state)));
      assert.equal(worker.message.rejectedGain,undefined);
      now+=ms;
      worker.emit('message',{blocks:worker.message.seeds.map((seed,i)=>({
        seed,failed:'fast-below-1pct',firstTen:.00523,full:.00524,
        gain:failed==='gain'?gain+.00001:gain,audit:failed==='audit' && i?'full-margin':'firstTen-margin',
        directGauge:failed!=='gauge'}))});
      worker.emit('exit',0);
      assert.equal(review.proof,undefined);
      now+=121000;
    };
    await run(37160);
    assert.equal(review.marginMiss,undefined);
    if (fault==='gear') state.equipped='new';
    if (fault==='uses') copy.world.units.a.permanentItemUses.speed_up++;
    if (fault==='age') now+=200000;
    if (fault==='stock') state.items.speed_up=copy.world.itemInventory.speed_up=43;
    if (fault==='focus') state.epoch++;
    api.simulate=async()=>({damage:30000,epoch:state.epoch,units:[{id:'a',name:'A',dps:1000}]});
    state.progress='new';
    await run(fault==='short'?22839:39050,fault);
    if (fault==='expired') now+=200000;
    assert.ok(await start(structuredClone(state)));
    assert.equal(worker.message.rejectedGain,fault?undefined:gain,fault);
    assert.equal(review.marginMiss,undefined);
    assert.equal(review.marginTrial,undefined);
    assert.equal(review.proof,undefined);
  }
});

test('a weak speed stack can wait for the unspent part of a recent stage 20 pack, without reserving work',()=>{
  const at=800000;
  const make=(n=39)=>{
    const items={attack_up:56,crit_mult_up:0,crit_rate_up:100,speed_up:n};
    const changes=['attack_up','crit_mult_up','crit_rate_up','speed_up'].map(item=>
      ({at,item,count:item==='speed_up'?13:50}));
    changes.push({at:at+23000,item:'crit_mult_up',count:-50});
    const state={...s,items,rateCapped:'a',smallCarrySpeed:8296,stage20Pack:true};
    return {state,flow:{stock:{...items},changes,epoch:s.epoch}};
  };
  const run=({state,flow},delay=30000,batch,placing)=>speedWindowPlan(state,{flow},null,at+delay,0,batch,placing);
  for (const n of [26,39]) {
    const f=make(n);
    assert.deepEqual(run(f),{wait:true,reserved:false,powerUntil:at+150000});
    assert.equal(run(f,149999).wait,true);
    assert.equal(run(f,150000).wait,false);
    assert.equal(run(f,-1).wait,false);
    assert.equal(run(f,30000,{captured:at,amount:n}).wait,false);
    assert.equal(run(f,30000,null,true).wait,false);
  }
  for (const n of [13,38,40,52]) assert.equal(run(make(n)).wait,false);
  for (const edit of [
    f=>f.state.stage20Pack=false,f=>f.state.rateCapped=null,f=>f.state.smallCarrySpeed=8033,
    f=>f.state.epoch++,f=>f.state.items.crit_rate_up++,f=>f.state.fever={charge:1600},
    f=>f.state.waiting=[[1,60]],f=>f.flow.changes[2].at++,f=>f.flow.changes[3].count=12,
    f=>f.flow.changes.push({at:at+1,item:'speed_up',count:1}),
    f=>f.flow.changes.push({at:at+1,item:'attack_up',count:-25}),
    f=>f.state.items.attack_up=f.flow.stock.attack_up=23,
  ]) {
    const f=make(); edit(f); assert.equal(run(f).wait,false);
  }
});

test('a changed collection alone can retire the delay on a 39-bottle refill but never validate it',()=>{
  const at=1_000_000,now=at+35000;
  const before={...s,collection:{revision:1210,starRevision:681},supply20Extra:true,
    surplusCarry:'a',rateCapped:'a',items:{attack_up:0,crit_mult_up:0,speed_up:39,crit_rate_up:919}};
  for(const [revision,starRevision,expected] of [[1212,681,true],[1210,682,true],[1213,682,true],
    [1210,681,false],[1211,680,false],[1209,682,false],[undefined,682,false],[1213,null,false]]) {
    const state={...before,collection:{revision,starRevision}},r=new SpeedReview(),events=[];
    r.started=at-4502;
    r.starting=before;
    r.next=at+120000;
    r.lowGain={at,epoch:s.epoch,amount:39,refill:{id:'a',amount:39,captured:r.started,gain:.0043}};
    assert.ok(r.refill(before,now,{}));
    for (const t of [now-5001,now,now+1]) r.observe(state,t,e=>events.push(e),{},at-300000);
    assert.equal(events.length,Number(expected));
    assert.equal(r.next,expected?now:at+120000);
    if(expected) {
      assert.equal(events[0].reason,'collection revision');
      assert.equal(events[0].remaining,85000);
      assert.equal(r.refill(state,now,{}),undefined);
      assert.equal(r.current(state,now),undefined);
      assert.equal(r.eligible(state,now),true);
    }
  }
});

test('unchanged weak well speed can yield a repeat, never a refill or a dose',async()=>{
  const make=async(gain=.003449,speed=10151,amount=35,patch={})=>{
    const {api,start,review,child}=fixture();
    const state={...s,ranks:{a:999},rateCapped:'a',smallCarrySpeed:speed,items:{speed_up:amount},
      well:{},stage20Pack:false,supply20:false,...patch};
    api.read=async()=>state;
    api.capture=async()=>({...structuredClone(data),stats:{a:{speed}}});
    assert.ok(await start(state));
    const block={failed:'fast-below-1pct',gain};
    child.emit('message',{blocks:[block,block]});
    child.emit('exit',0);
    return {state,r:review,now:review.next};
  };
  const {r,state,now}=await make();
  assert.equal(r.eligible(state,now),false);
  assert.equal(r.eligible({...state,progress:'dose'},now+179999),false);
  assert.equal(r.eligible(state,now+180000),true);
  assert.equal(r.current(state,now),undefined);
  assert.equal(r.refill(state,now,{}),undefined);
  for (const diff of [{well:null},{stage20Pack:true},{supply20:true},{epoch:7},{items:{speed_up:36}},
      {equipped:'new'},{rateCapped:'b'},{smallCarrySpeed:10152},{ranks:{a:900}},
      {collection:{...s.collection,starRevision:4}}])
    assert.equal(r.eligible({...state,...diff},now),true);
  const late={raidBest:8,surplusCarry:'a'};
  const replay=await make(.004604,10214,47,late);
  const after={...replay.state,progress:'new dose'};
  assert.equal(replay.r.eligible(after,replay.now),false);
  assert.equal(replay.r.eligible(after,replay.now+179999),false);
  assert.equal(replay.r.eligible(after,replay.now+180000),true);
  assert.equal(replay.r.current(after,replay.now),undefined);
  assert.equal(replay.r.refill(after,replay.now,{}),undefined);
  for(const diff of [{raidBest:9},{surplusCarry:undefined},{items:{speed_up:48}},{smallCarrySpeed:10215},
    {equipped:'new'},{formation:'new'},{epoch:9},{collection:{...s.collection,starRevision:9}}])
    assert.equal(replay.r.eligible({...after,...diff},replay.now),true);
  for (const args of [[.004751,10214,47,late],[.00460,9869,47,late],
    [.00460,10214,47,{raidBest:8}],[.00460,10214,47,{...late,raidBest:7}],
    [.00401],[.003449,8749],[.003449,10151,40],[.003449,10151,35,{well:null}]]) {
    const x=await make(...args);
    assert.equal(x.r.eligible(x.state,x.now),true);
  }
});
