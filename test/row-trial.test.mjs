import test from 'node:test';
import assert from 'node:assert/strict';
import {commitRows} from '../renderer.mjs';
import {supportRechecks} from '../support-combinations.mjs';
import {auditRows,auditRowGroup,auditCandidates,auditShortlist,confirmationPlans,rowVariant,frameEvidence,pairedFrames} from '../row-audit.mjs';
import {invitationDue,liveComparison,matchesReview,confirmedPairs} from '../row-trial.mjs';

const before=[{id:'4',position:4,element:'water'},{id:'5',position:5,element:'dark'}];
const after=[{id:'4',position:5,element:'water'},{id:'5',position:4,element:'fire'}];
function fixture() {
  const guard={formation:'a',equipped:'b',progress:'c',levels:6,roster:6,endTick:100,epoch:2};
  const live={...guard,mode:'normal',phase:'result',resultLeft:9,invites:[],fever:{charge:1},view:'home'};
  const all=['fire','fire','fire','fire','water','dark','dark'].map((element,position)=>({
    element,position,id:String(position),elementOptions:[element,'fire'],constellation:position===6?0:1}));
  const state={units:Object.fromEntries(all.map(u=>[u.id,u]))};
  const rows=units=>units.filter(u=>u.position<5).every(u=>u.element==='fire') ?
    new Map([[0,{multipliers:{attack:1.5}}]]) : new Map();
  const places=cells=>new Map(all.map(u=>[u.id,cells.includes(u.id)?cells.indexOf(u.id):u.position]));
  let calls=0;
  const apply=({cells,elements})=>{
    calls++;
    const pos=places(cells);
    for (const u of all) {u.position=pos.get(u.id);u.element=elements[u.id]??u.element;}
    return true;
  };
  const run=(override={},map=places)=>commitRows.call({snapshot:()=>live},state,apply,map,rows,
    {before,after,guard,...override});
  return {run,live,state,calls:()=>calls};
}
test('a single native formation application covers both color and position and permits exact undo',()=>{
  const f=fixture();
  const original=structuredClone(f.state);
  assert.deepEqual(f.run(),{verified:true,from:0,to:1});
  assert.equal(f.calls(),1);
  assert.equal(f.run(),null);
  assert.equal(f.run({before:after,after:before}),null);
  assert.deepEqual(f.run({before:after,after:before,undo:true}),{verified:true,from:1,to:0});
  assert.deepEqual(f.state,original);
});
test('an audited support exchange must preserve the native bonus of every active row',()=>{
  const f=fixture();
  const pair=before.map(u=>({...u,element:'fire'}));
  for (const u of pair) f.state.units[u.id].element='fire';
  const exchange={before:pair,after:pair.map((u,i)=>({...u,position:pair[1-i].position}))};
  assert.equal(f.run(exchange),null);
  assert.equal(f.run({...exchange,support:true,after:pair}),null);
  assert.equal(f.run({...exchange,support:true,after:[exchange.after[0],{...exchange.after[1],element:'dark'}]}),null);
  assert.equal(f.calls(),0);
  assert.deepEqual(f.run({...exchange,support:true}),{verified:true,from:1,to:1});
  assert.equal(f.calls(),1);
});

test('switch a new support to the required element in the same exchange',()=>{
  const f=fixture();
  f.state.units['4'].element='fire';
  const start=[{...before[0],element:'fire'},before[1]];
  const next=after.map(u=>({...u,element:'fire'}));
  assert.equal(f.run({before:start,after:next}),null);
  assert.deepEqual(f.run({before:start,after:next,support:true}),{verified:true,from:1,to:1});
  assert.equal(f.state.units['5'].element,'fire');
});

test('no mutation after a player edit, stale settlement, unknown color, collision or bench movement',()=>{
  for (const diff of [{focused:true},{paused:true},{epoch:5},{phase:'battle'},{formation:'edited'},
    {resultLeft:1},{invites:[4]},{fever:{running:true}},{levels:10},{progress:'new'}]) {
    const f=fixture();
    Object.assign(f.live,diff);
    assert.equal(f.run(),null);
    assert.equal(f.calls(),0);
  }
  const f=fixture();
  for (const diff of [{position:5},{element:'wind'},{id:'6'},{id:'4'}])
    assert.equal(f.run({after:[after[0],{...after[1],...diff}]}),null);
  assert.equal(f.run({},cells=>new Map([...cells.map((id,i)=>[id,i]),['6',4]])),null);
  assert.equal(f.calls(),0);
});
test('independent confirmation records a new seed window without weakening the sample minimum',()=>{
  assert.deepEqual(frameEvidence(),{seedStart:260,samples:48});
  assert.deepEqual(frameEvidence(900,96),{seedStart:900,samples:96});
  for (const values of [[100,48],[260,20],[300,49],[300,162],[Number.MAX_SAFE_INTEGER,160]])
    assert.throws(()=>frameEvidence(...values),/independent/);
});

test('three wins cannot mask one large loss, and the seed is reproducible',()=>{
  const report=pairedFrames([100,100,100,100],[102,35,108,103],900);
  assert.equal(report.wins,3);
  assert.ok(report.gain<0);
  assert.deepEqual(report.worst,{seed:901,before:100,after:35,delta:-65});
  assert.deepEqual(report.best,{seed:902,before:100,after:108,delta:8});
});

test('reject invalid permutations and unavailable elements offline',()=>{
  const {state}=fixture();
  const s={world:state,rows:[]};
  for (const plan of [{positions:{4:5},elements:{}},{positions:{4:20},elements:{}},
    {positions:{},elements:{5:'wind'}}]) assert.throws(()=>rowVariant(s,plan));
});
test('skip an invitation due during the next comparison before starting any preview',async()=>{
  const {live}=fixture();
  assert.ok(invitationDue({...live,phase:'battle',battleLeft:9.8,waiting:[[4,15],[5,1085]]}));
  assert.equal(invitationDue({...live,waiting:[[4,31]]}),false);
  await assert.rejects(liveComparison({}, {...live,waiting:[[4,6]]},before,after),/invitation/);
});

test('live comparison checks current membership and stops on a changed settlement',async()=>{
  const {live}=fixture();
  const api={read:async()=>live,previewRows:async layout=>({epoch:live.epoch,damage:layout?110:100,
    units:before.map(u=>({...u,pos:u.position}))})};
  assert.equal((await liveComparison(api,live,before,after)).length,3);
  await assert.rejects(liveComparison(api,live,after,before),/original/i);
  await assert.rejects(liveComparison(api,{...live,endTick:42},before,after),/interrupted/i);
});

test('one worker per layout sees the full holdout and both must supply complete paired frames',async()=>{
  const {state}=fixture();
  const formation=Object.values(state.units).map(u=>u.position+':'+u.element).join('|');
  const source={world:state,rows:[],reference:{damage:100,dps:{}},epoch:1,formation};
  const plan={positions:{4:5,5:4},elements:{},rows:0};
  const settings={seedStart:2400,samples:96};
  const started=[];
  const run=trim=>(snapshot,task,{count})=>{
    assert.equal(count,1);
    const original=snapshot===source;
    started.push(original);
    return task(async request=>{
      if (!request.frames) return {damage:original?100:102,dps:{}};
      assert.deepEqual(request,{frames:true,...settings});
      assert.deepEqual(started,[true,false]);
      const hits=Array(96).fill(original?100:102);
      const wrong=trim===(original?'control':'candidate');
      return {seedStart:settings.seedStart+Number(wrong),firstTen:hits,
        results:!original && trim===true ? hits.slice(1) : hits};
    });
  };
  const result=await auditRows(source,plan,settings,run(false));
  assert.ok(result.eligible);
  const live={formation,epoch:1,roster:7,positions:Object.fromEntries(Object.values(state.units).map(u=>[u.id,u.position]))};
  assert.ok(matchesReview(live,result));
  assert.equal(matchesReview(live,{}),false);
  for (const change of [{epoch:3},{formation:'stale'},{roster:8},
    {positions:{...live.positions,0:1,1:0}},{positions:{...live.positions,0:undefined,new:0}}])
    assert.equal(matchesReview({...live,...change},result),false);
  await assert.rejects(auditRows({...source,formation:'other'},plan,settings,run(false)),/formation mismatch/);
  assert.equal(result.native.length,4);
  assert.equal(result.frames[0].wins,96);
  assert.equal(result.frames[1].worst.seed,2400);
  started.length=0;
  await assert.rejects(auditRows(source,plan,settings,run(true)),/Incomplete/);
  for (const side of ['control','candidate']) {
    started.length=0;
    await assert.rejects(auditRows(source,plan,settings,run(side)),/seeds/);
  }
});

test('reject paired round-off even when native forecasts and all individual pairs win',async()=>{
  const {state}=fixture();
  const source={world:state,rows:[],reference:{damage:100,dps:{}}};
  const plan={positions:{4:5,5:4},elements:{},rows:0};
  const check=gain=>auditRows(source,plan,{seedStart:9000,samples:96},(snapshot,task)=>
    task(async request=>{
      const trial=snapshot!==source;
      if (!request.frames) return {damage:trial?100.12:100,dps:{}};
      const hits=x=>Array(96).fill(trial?100*(1+x):100);
      return {seedStart:9000,firstTen:hits(7.09e-14),results:hits(gain)};
    }));
  const tiny=await check(8.23e-14);
  assert.ok(tiny.frames.every(h=>h.wins===96 && h.gain>2*h.standardError));
  assert.equal(tiny.eligible,false);
  assert.equal((await check(.00011)).eligible,true);
});

test('audit a shortlist on one common control and reject partial or duplicate comparisons',async()=>{
  const {state}=fixture();
  const source={world:state,rows:[],reference:{damage:100,dps:{}}};
  const plans=[4,3,2].map(i=>({positions:{[i]:5,5:i},elements:{},rows:0}));
  const settings={seedStart:23000,samples:48};
  let controls=0,checks=0;
  const run=bad=>(snapshot,task,{count})=>{
    const index=snapshot===source?0:5-snapshot.world.units[5].position;
    assert.equal(count,1);
    if (!index) controls++;
    return task(async request=>{
      if (!request.frames) return {damage:100+index,dps:{}};
      checks++;
      const hits=Array(48).fill(index===2?99:100+index);
      return {seedStart:23000+Number(bad&&index===3),firstTen:hits,results:hits};
    });
  };
  const reports=await auditRowGroup(source,plans,settings,run(false));
  assert.equal(controls,1);
  assert.equal(checks,4);
  assert.deepEqual(reports.map(r=>r.eligible),[true,false,true]);
  assert.deepEqual(reports.map(r=>r.frames[0].mean[1]),[101,99,103]);
  await assert.rejects(auditRowGroup(source,[plans[0],plans[0]],settings,run(false)),/Duplicate/);
  await assert.rejects(auditRowGroup(source,[...plans,plans[1]],settings,run(false)),/1 to 3/);
  await assert.rejects(auditRowGroup(source,plans,settings,run(true)),/seeds/);
});

test('audit an alternative to the dominant pair, then a different color and avoid repeated layouts',async()=>{
  const plans=Array.from({length:8},(_,i)=>({
    i,color:i<5?'wind':i===5?'dark':'water',
    positions:{a:i},elements:{},swaps:[['a',String(i)],i===1?['y','b']:['b',i<4?'y':String(i+10)]],
    gains:Object.fromEntries([10,30,60].map(n=>[n+'s@160',.01-i*.001]))
  }));
  const list=[{...plans[7],gains:{'30s@160':.2}},...plans.toReversed(),structuredClone(plans[0])];
  assert.deepEqual(auditCandidates(list).map(p=>p.i),[0,4,5]);
  const calls=[];
  const run=async (_,selected,settings)=>{
    calls.push([settings.seedStart,settings.samples,selected.map(p=>p.i)]);
    return selected.map(p=>({eligible:p.i===6}));
  };
  const reports=await auditShortlist({},list,1000,run);
  assert.equal(reports.length,6);
  assert.deepEqual(calls,[[1000,96,[0,4,5]],[1096,96,[1,6,7]]]);
  assert.equal(reports.filter(r=>r.eligible).length,1);
  assert.equal((await auditShortlist({},list,2000,async (_,selected)=>
    selected.map(()=>({eligible:true})))).length,3);
  assert.deepEqual(await auditShortlist({},[],2000,run),[]);
  await assert.rejects(auditShortlist({},list,2000,async()=>[]),/incomplete/i);
});

test('atomic support changes require disjoint reciprocal swaps and preserve each active bonus',()=>{
  const f=fixture();
  const start=Array.from({length:6},(_,i)=>({id:String(i),position:i,element:'fire'}));
  for (const u of start) Object.assign(f.state.units[u.id],u);
  const swap={before:start,after:start.map((u,i)=>({...u,position:i^1})),support:true};
  assert.equal(f.run(swap),null);
  assert.equal(f.run({...swap,pairs:2}),null);
  const cycle=start.map((u,i)=>({...u,position:(i+1)%6}));
  assert.equal(f.run({...swap,pairs:3,after:cycle}),null);
  assert.equal(f.run({...swap,pairs:3,after:swap.after.map(u=>u.id==='5'?{...u,element:'dark'}:u)}),null);
  assert.equal(f.calls(),0);
  assert.deepEqual(f.run({...swap,pairs:3}),{verified:true,from:1,to:1});
  assert.equal(f.calls(),1);
  assert.deepEqual(f.run({before:swap.after,after:start,undo:true}),{verified:true,from:1,to:1});
  assert.equal(f.calls(),2);
});

function completedGroup() {
  const start=Array.from({length:6},(_,i)=>({id:String(i),position:i,element:'fire'}));
  const record={time:new Date(20000).toISOString(),before:start,
    after:start.map((u,i)=>({...u,position:i^1})),eligible:true,from:1,to:1,
    holdout:{seedStart:900,samples:128},guard:{epoch:3,formation:'original',positions:{a:3}},
    native:[[30,40],[10,160],[30,160],[60,160]].map(([seconds,samples])=>({seconds,samples,gain:.02})),
    frames:[0,1].map(()=>({wins:96,samples:128,halves:[.01,.03],gain:.02,standardError:.004}))};
  const old={...structuredClone(record),time:new Date(10000).toISOString(),holdout:{seedStart:772,samples:128}};
  return {record,old};
}

test('two complete independent audits of the very same support changes are necessary',()=>{
  const {record,old}=completedGroup();
  assert.equal(confirmedPairs(record,old),3);
  assert.equal(confirmedPairs(old,record),undefined);
  assert.equal(confirmedPairs(record),undefined);
  for (const edit of [o=>o.guard.epoch++,o=>o.before[0].element='wind',o=>o.after[1].position++,
    o=>o.holdout.seedStart++,o=>o.holdout.samples=48,o=>o.eligible=false,o=>o.native[2].gain=-.01,
    o=>o.frames[1].wins=64,o=>o.frames[0].halves[1]=0,o=>o.frames[0].standardError=.02,
    o=>o.frames.forEach(h=>Object.assign(h,{gain:8e-14,standardError:1e-14}))]) {
    const test=structuredClone(old);
    edit(test);
    assert.equal(confirmedPairs(record,test),undefined);
  }
  const cycle=record.before.map((u,i)=>({...u,position:(i+1)%6}));
  assert.equal(confirmedPairs({...record,after:cycle},{...old,after:cycle}),undefined);
});

test('pilot joins two audits to one guarded position and element change, preserving an undo receipt',async t=>{
  const {autoRows,trialFile}=await import('../row-trial.mjs');
  const fs=await import('node:fs'),os=await import('node:os'),path=await import('node:path');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'row-trial-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const {live:s,run,calls}=fixture();
  s.positions=Object.fromEntries(Array.from({length:6},(_,i)=>[i,i]));
  const record={time:new Date(20000).toISOString(),equipped:s.equipped,before,after,eligible:true,from:0,to:1,
    holdout:{seedStart:900,samples:96},guard:{epoch:s.epoch,formation:s.formation,positions:s.positions},
    native:[[30,40],[10,160],[30,160],[60,160]].map(([seconds,samples])=>({seconds,samples,gain:.02})),
    frames:[0,1].map(()=>({wins:70,samples:96,halves:[.01,.03],gain:.02,standardError:.004}))};
  const api={read:async()=>s,applyRows:run,previewRows:async next=>({epoch:s.epoch,damage:next?110:100,
    units:before.map(u=>({...u,pos:u.position}))})};
  const attempt=()=>autoRows(api,s,record,30000,()=>false,dir);
  assert.equal(await attempt(),undefined);
  record.confirmation={...record,time:new Date(10000).toISOString(),holdout:{seedStart:650,samples:96}};
  record.confirmation.equipped='stale';
  assert.equal(await attempt(),undefined);
  record.confirmation.equipped=s.equipped;
  record.equipped='stale';
  assert.equal(await attempt(),undefined);
  record.equipped=s.equipped;
  s.focused=true;
  assert.equal(await attempt(),undefined);
  s.focused=false;
  assert.equal((await attempt()).verified,true);
  assert.equal(calls(),1);
  assert.equal(JSON.parse(fs.readFileSync(trialFile(dir,true))).apply.verified,true);
});

test('two-sided support pricing verifies native short panels and never carries a partial review',async()=>{
  const {supportComparison}=await import('../row-trial.mjs');
  const {live:s,state}=fixture();
  delete state.units['6'];
  s.positions=Object.fromEntries(Object.values(state.units).map(u=>[u.id,u.position]));
  s.favoriteTimes={4:60};
  state.units['4'].favoriteSeconds=120;
  const guard={epoch:s.epoch,formation:s.formation,positions:s.positions};
  const r={guard,from:0,to:0,before,after:before.map((u,i)=>({...u,position:before[1-i].position}))};
  let fault,panels;
  const api={capture:async()=>({world:structuredClone(state),rows:[]}),
    read:async()=>fault==='focus'&&panels?{...s,focused:true}:fault==='tick'&&panels?{...s,endTick:s.endTick+1}:s,
    previewRows:async(layout,samples,seconds,fav,tick)=>{
      panels++;
      assert.deepEqual([samples,seconds,fav,tick],[80,10,s.favoriteTimes,s.endTick]);
      return {epoch:s.epoch,damage:layout?110:100,
        units:Object.values(state.units).map(u=>({...u,pos:u.position,dps:u.id==='4'?1:0}))};
    }};
  const workers=(data,task,{count})=>{
    assert.ok([1,2,3].includes(count));
    const moved=data.world.units['4'].position===5;
    assert.equal(data.world.units['4'].favoriteSeconds,60);
    return task(async({seconds})=>({damage:seconds===60 && fault==='empty'?0:moved?110:100,
      dps:{4:fault===(moved?'proposed':'original')?2:1}}));
  };
  const attempt=()=>{panels=0;return supportComparison(api,s,r,()=>fault==='stop',workers);};
  const gains=await attempt();
  assert.deepEqual(gains.map(g=>[g.seconds,g.samples]),[[10,80],[30,80],[60,40]]);
  assert.ok(gains.every(g=>g.gain>.09));
  assert.equal(panels,2);
  assert.equal(state.units['4'].favoriteSeconds,120);
  for (fault of ['original','proposed','empty','focus','tick','stop']) {
    await assert.rejects(attempt(),/support/i);
    if (fault==='focus'||fault==='tick') assert.equal(panels,1);
  }
  fault=undefined;
  s.favoriteTimes[4]=121;
  await assert.rejects(attempt(),/favorite/i);
  assert.equal(panels,0);
});

test('negligible all-horizon gains cannot occupy a replay slot or end the shortlist',async()=>{
  const make=(i,a,b,c)=>({i,positions:{a:i},elements:{},swaps:[],
    gains:{'10s@160':a,'30s@160':b,'60s@160':c}});
  const tiny=make(1,1.02e-14,1.11e-14,1.04e-14);
  const almost=make(2,.000099,.000003,.000045);
  const possible=make(3,1e-12,.0001,.000001);
  assert.deepEqual(auditCandidates([tiny,almost,possible]),[possible]);
  assert.deepEqual(await auditShortlist({},[tiny,almost],300,()=>assert.fail('unexpected replay')),[]);
});

test('only re-audit exact first-pass finalists and preserve full gear refresh options',async()=>{
  const a={positions:{a:2,b:1},elements:{a:'water'},swaps:[['a','b']],
    gains:{'30s@160':.1,'10s@160':.1,'60s@160':.1}};
  const b={...a,elements:{}},c={...a,positions:{},elements:{b:'light'},swaps:[]};
  const list=[a,b,c];
  const previous={eligible:true,before:[{id:'b',position:2,element:'water'},{id:'a',position:1,element:'light'}],
    after:[{id:'b',position:1,element:'water'},{id:'a',position:2,element:'water'}]};
  const single={eligible:true,before:[previous.before[0]],after:[{id:'b',position:2,element:'light'}]};
  assert.equal(confirmationPlans(list),list);
  assert.deepEqual(confirmationPlans(list,[single,previous]),[a,c]);
  const confirm=confirmationPlans(list,[previous]);
  assert.deepEqual(confirm,[a]);
  assert.equal(list.length,3);
  await auditShortlist({},confirm,4000,async(_,plans,options)=>{
    assert.deepEqual(plans,[a]);
    assert.deepEqual(options,{samples:96,seedStart:4000});
    return [{eligible:false}];
  });
  for(const passes of [[],[previous,previous],[{...previous,eligible:false}],
      [{...previous,before:[previous.before[0]]}],[{...previous,after:previous.before}],
      [{...previous,after:previous.after.toReversed()}],[{eligible:true,before:[{}],after:[{}]}]])
    assert.equal(confirmationPlans(list,passes),list);
  const duplicate=[a,b,a];
  assert.equal(confirmationPlans(duplicate,[previous]),duplicate);
});

test('the conditional priority marker follows only the nominated eight-person layout',async()=>{
  const units=Object.fromEntries(Array.from({length:10},(_,i)=>{
    const element=i%2?'water':'fire';
    return [String(i),{id:String(i),position:i,element,elementOptions:[element]}];
  }));
  const source={world:{units},rows:[],reference:{damage:100,dps:{}}};
  const plan=(offset,n)=>({conditional:true,joint:true,swaps:Array(n).fill([]),rows:0,elements:{},
    positions:Object.fromEntries(Array.from({length:n*2},(_,i)=>[String(i+offset),(i+offset)^1]))});
  const reports=await auditRowGroup(source,[plan(0,1),plan(0,4),{...plan(2,4),conditional:false}],
    {seedStart:3000,samples:96},(snapshot,task)=>task(async request=>{
      const damage=snapshot===source?100:115,hits=Array(96).fill(damage);
      return request.frames?{seedStart:3000,firstTen:hits,results:hits}:{damage,dps:{}};
    }));
  assert.deepEqual(reports.map(r=>r.conditional),[undefined,true,undefined]);
  assert.deepEqual(reports.map(r=>r.eligible),[true,true,true]);
});

test('live screening drops only failed lanes, with identical full evidence for the survivor',async()=>{
  const {state}=fixture();
  const source={world:state,rows:[],reference:{damage:100,dps:{}}};
  const plans=[4,3,2].map(i=>({positions:{[i]:5,5:i},elements:{},rows:0}));
  const settings={seedStart:23000,samples:96};
  async function run(screen,allFlat=false,bad=false) {
    const calls=[[],[],[],[]];
    let open=0;
    const workers=async (snapshot,task,{count})=>{
      assert.equal(count,1);
      const id=snapshot===source?0:5-snapshot.world.units[5].position;
      open++;
      try {
        return await task(async r=>{
          calls[id].push(r.frames?'frames':r.seconds);
          let damage=id===0?100:allFlat||id===1?100+1e-12:id===2&&r.seconds===10?99:105;
          if (bad && !id) damage=99;
          if (!r.frames) return {damage,dps:{}};
          const hits=Array(settings.samples).fill(id===0?100:105);
          return {seedStart:r.seedStart,firstTen:hits,results:hits};
        });
      } finally {open--;}
    };
    try {
      const reports=await auditRowGroup(source,plans,{...settings,screen},workers);
      return {calls,reports};
    } finally {assert.equal(open,0);}
  }
  const full=await run(false),filtered=await run(true);
  assert.deepEqual(filtered.calls,[[30,10,30,60,'frames'],[30],[30,10],[30,10,30,60,'frames']]);
  assert.deepEqual(filtered.reports[2],full.reports[2]);
  assert.equal(filtered.reports[2].eligible,true);
  for (const report of filtered.reports.slice(0,2)) {
    assert.ok(report.skippedFrames);
    assert.equal(report.eligible,false);
    assert.equal(report.holdout,undefined);
    assert.equal(report.frames,undefined);
  }
  assert.deepEqual((await run(true,true)).calls,[[30],[30],[30],[30]]);
  await assert.rejects(run(true,true,true),/reference mismatch/);
});

test('a phase confirmation requires 96 matched offset samples on every lane',async()=>{
  const {state}=fixture();
  const source={world:state,rows:[],reference:{damage:100,dps:{}}};
  const plan={positions:{4:5,5:4},elements:{},rows:0};
  const settings={seedStart:1900,samples:96,spreadWarmup:true};
  const workers=bad=>(snapshot,task)=>task(async req=>{
    const changed=snapshot!==source;
    if (!req.frames) return {damage:changed?120:100,dps:{}};
    assert.equal(req.spreadWarmup,true);
    const results=Array(req.samples).fill(changed?120:100);
    const firstTen=results.map((n,i)=>changed && i>=47?99:n);
    return {firstTen,results,seedStart:req.seedStart,spreadWarmup:bad && changed?undefined:true};
  });
  const [r]=await auditRowGroup(source,[plan],settings,workers(false));
  assert.equal(r.holdout.spreadWarmup,true);
  assert.equal(r.frames[0].wins,47);
  assert.equal(r.eligible,false);
  await assert.rejects(auditRowGroup(source,[plan],settings,workers(true)),/warmup/);
  await assert.rejects(auditRowGroup(source,[plan],{...settings,samples:48},workers(false)),/96 phase/);
});

test('a settled automatic group may nominate separate reversals only on its entire unchanged layout',()=>{
  const {record:r,old}=completedGroup();
  const other={id:'6',position:6,element:'water'};
  const guard={epoch:3,formation:[...r.before,other].map(u=>u.position+':'+u.element).join('|'),
    positions:Object.fromEntries([...r.before,other].map(u=>[u.id,u.position]))};
  const iso=n=>new Date(n).toISOString();
  const entry={...r,automatic:true,guard,confirmation:{...old,guard},
    apply:{action:'apply',time:iso(30000),verified:true}};
  const units=Object.fromEntries([...r.after,other].map(u=>[u.id,{...u}]));
  const data={epoch:3,time:iso(1830000),world:{units},rows:[[0,{}]]};
  const run=(state={},record={},settled=['1'],fixed=[])=>supportRechecks(
    {...data,...state},{...entry,...record},new Set(['1']),new Set(settled),fixed);
  assert.deepEqual(run().map(p=>p.swaps),[[['0','1']],[['2','3']],[['4','5']]]);
  assert.deepEqual(run({}, {},[],['2']),[{swaps:[['4','5']],positions:{4:4,5:5},elements:{},rows:1,recheck:true}]);
  for (const patch of [{epoch:4},{time:iso(1829999)},{rows:[]}]) assert.deepEqual(run(patch),[]);
  for (const patch of [{automatic:false},{pending:{}},{undo:{}},{apply:{...entry.apply,verified:false}},
    {confirmation:undefined}]) assert.deepEqual(run({},patch),[]);
  units[6].element='fire';
  assert.deepEqual(run(),[]);
  units[6].element='water';
  units[1].position=1;
  assert.deepEqual(run(),[]);
  units[1].position=0;
  // Reinstating just one of two exchanges can remove a row on its own.
  for(const trial of [entry,entry.confirmation]) {
    trial.before[4].element='water';
    trial.after[4].element='water';
  }
  units[4].element='water';
  guard.formation=guard.formation.replace('4:fire','4:water');
  assert.deepEqual(run().map(p=>p.swaps),[[['0','1']],[['2','3']]]);
});
