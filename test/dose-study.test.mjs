import test from 'node:test';
import assert from 'node:assert/strict';
import { beginStudy, protectStudy } from '../dose-study.mjs';
import { Dosing } from '../dosing.mjs';
import { RoundTracker } from '../rounds.mjs';
import { Policy } from '../policy.mjs';

const s = {epoch:1,endTick:300,play:600,formation:'f',equipped:'e',progress:'p',ranks:{a:6},contributions:{a:35}};
const plan = {id:'a',item:'attack_up',amount:3};
const first = {damage:100,byUnit:{a:10},ranks:{a:6}};
const baseline = [first,{...first,ranks:{a:5}},first,first];
const normal = {event:'round',damage:110};
const make = () => beginStudy(s,plan,'p',baseline);

test('only the existing dose study may use damage settled just before an empty slot is filled',()=>{
  for (const diff of [{},{beforeAutoEquip:'other'},{progress:'new'},{fever:{round:1}},{epoch:2}]) {
    const d=new Dosing({study:make()});
    d.record({...s,endTick:400},normal);
    d.record({...s,endTick:500},normal);
    const tracker=new RoundTracker();
    const battle={...s,phase:'battle',mode:'normal',endTick:600,battleLeft:9,fever:{round:0}};
    tracker.observe(battle);
    const end={...battle,phase:'result',lastDamage:125,equipped:'new',beforeAutoEquip:'e',...diff};
    const sample=tracker.observe(end);
    assert.equal(sample.event,'excluded-round');
    const report=d.record(end,sample);
    const eligible=!Object.keys(diff).length;
    assert.equal(report.after.count,eligible?3:2);
    assert.equal(report.reason==='complete',eligible);
    assert.equal(d.rounds.length,0);
    assert.equal(d.saved.study,undefined);
    assert.equal(tracker.observe(end),undefined);
  }
});

test('an exact collection drop may close the old study but never feeds new decisions',()=>{
  for (const mode of ['first','third','mid-round','other-progress','gear','fever','late','takeover']) {
    const d=new Dosing({study:make()});
    const partial=mode==='first';
    if (!partial) for (const endTick of [400,500]) d.record({...s,endTick},normal);
    const tracker=new RoundTracker();
    const battle={...s,phase:'battle',mode:'normal',endTick:partial?400:600,
      battleLeft:mode==='late'?2:9,fever:{round:mode==='fever'?2:0}};
    tracker.observe(battle);
    if (mode==='mid-round') tracker.observe({...battle,progress:'changed'});
    const end={...battle,phase:'result',lastDamage:125,progress:'new',collectionDrops:['relic'],
      beforeCollection:mode==='other-progress'?'different':'p',equipped:mode==='gear'?'other':'e',
      epoch:mode==='takeover'?2:battle.epoch};
    const sample=tracker.observe(end);
    assert.equal(sample.event,'excluded-round');
    const report=d.record(end,sample);
    assert.equal(report.after.count,partial ? 1 : mode==='third'?3:2);
    assert.equal(report.reason==='complete',mode==='third');
    assert.equal(d.rounds.length,0);
    assert.equal(d.followup,undefined);
    assert.equal(d.saved.study,undefined);
  }
});

test('a mid-battle or earlier gear change cannot be attributed to a new reward',()=>{
  const battle={...s,phase:'battle',mode:'normal',endTick:600,battleLeft:9,fever:{round:0}};
  const tracker=new RoundTracker();
  tracker.observe(battle);
  tracker.observe({...battle,equipped:'other'});
  const end={...battle,phase:'result',lastDamage:125,equipped:'new',beforeAutoEquip:'e'};
  const sample=tracker.observe(end);
  assert.equal(sample.autoEquip,undefined);
  const d=new Dosing({study:make()});
  assert.equal(d.record(end,sample).after.count,0);
});

test('prevent recommendation in the dosing result without blocking player control or invitations',()=>{
  const study=make();
  const end={...s,phase:'result',mode:'normal',view:'home',fever:{},play:605,
    resultLeft:5.3,gear:2414,invites:[]};
  const p=new Policy();
  const decide=state=>p.decide(state,400000,false,protectStudy(study,state));
  assert.equal(p.decide(end,400000).action,'gear');
  assert.equal(protectStudy(study,end),true);
  assert.equal(decide(end),undefined);
  assert.equal(decide({...end,invites:[4]}).action,'invite');
  assert.equal(decide({...end,fever:{ready:true}}).action,'fever');
  assert.equal(decide({...end,focused:true}),undefined);
  for (const diff of [{play:610},{endTick:400},{ranks:{a:7}},{formation:'other'},
    {equipped:'other'},{progress:'other'},{paused:true},{focused:true},{epoch:2}])
    assert.equal(protectStudy(study,{...end,...diff}),false);
  assert.equal(decide({...end,endTick:400,play:620}).action,'gear');
});

test('only give an active, comparable post-dose settlement a short equipment and solo hold',()=>{
  const study=make();
  const end={...s,phase:'result',mode:'normal',fever:{},play:620};
  assert.ok(!protectStudy(study,end));
  study.after.push({});
  assert.ok(protectStudy(study,end));
  study.after.push({});
  assert.ok(protectStudy(study,{...end,play:679}));
  for (const diff of [{play:680},{play:599},{epoch:2},{endTick:400},{fever:{running:true}},
    {paused:true},{phase:'battle'},{mode:'solo'}]) assert.ok(!protectStudy(study,{...end,...diff}));
  assert.ok(!protectStudy({...study,before:{count:2}},end));
  study.after.push({});
  assert.ok(!protectStudy(study,end));
  assert.ok(!protectStudy(undefined,end));
});

test('track identical builds across controller restarts and exclude the dosing result and FEVER',()=>{
  let disk;
  const d=new Dosing({study:make()},x=>{disk=structuredClone(x);});
  assert.equal(d.record(s,normal),undefined);
  d.record({...s,endTick:400},{event:'fever-round'});
  d.record({...s,endTick:500},normal);
  assert.equal(disk.study.after.length,1);
  const restarted=new Dosing(disk);
  restarted.record({...s,endTick:500},normal);
  restarted.record({...s,endTick:600},normal);
  const report=restarted.record({...s,endTick:700},normal);
  assert.equal(report.reason,'complete');
  assert.equal(report.before.count,3);
  assert.equal(report.before.share,0.1);
  assert.equal(report.after.share,35/110);
  assert.equal(report.after.personalMedian,35);
  assert.equal(restarted.saved.study,undefined);
});

test('terminate before crediting a change of control, recipient level, roster, gear or progression',()=>{
  for (const [change,reason] of [[{epoch:3},'interrupted'],[{focused:true},'interrupted'],
    [{ranks:{a:7}},'level'],[{equipped:'new'},'gear'],[{progress:'solo'},'progress'],
    [{formation:'more'},'formation'],[{play:5},'expired']]) {
    const d = new Dosing({study:make()});
    d.record({...s,endTick:400},normal);
    const report = d.record({...s,endTick:500,...change},normal);
    assert.equal(report.reason,reason);
    assert.equal(report.after.count,1);
    assert.equal(d.saved.study,undefined);
  }
});

test('retain raw outcomes and report estimated damage without the opening favorite multiplier',()=>{
  const study=beginStudy(s,plan,'p',[{...first,byUnit:{a:102},favoriteTimes:{a:3600}}]);
  assert.equal(study.before.personalMedian,102);
  assert.equal(study.before.personalMedianWithoutFavorite,100);
  const d=new Dosing({study});
  const opening={ranks:{a:6},favoriteTimes:{a:7200}};
  d.record({...s,contributions:{a:104},endTick:500,favoriteTimes:{a:7260}},{...normal,opening});
  const report=d.record({...s,endTick:600},{...normal,opening:{ranks:{a:5}}});
  assert.equal(report.reason,'level');
  assert.equal(report.after.personalMedian,104);
  assert.equal(report.after.personalMedianWithoutFavorite,100);
  assert.deepEqual(report.after.favoriteSeconds,[7200]);
});

test('three post-dose rounds cannot replace a missing same-level baseline',()=>{
  const study=beginStudy(s,plan,'p',[{...first,ranks:{a:5}},first]);
  const d=new Dosing({study});
  for (const endTick of [400,500]) d.record({...s,endTick},normal);
  const result=d.record({...s,endTick:600},normal);
  assert.equal(result.reason,'short-baseline');
  assert.equal(result.before.count,1);
  assert.equal(result.after.count,3);
  assert.equal(d.saved.study,undefined);
});

test('only credit the final pre-level fight with matching opening and settlement evidence',()=>{
  for (const mode of ['normal','achievement','other-unit','partial','wrong-start','wrong-end','extra','gear','fever','takeover']) {
    const d=new Dosing({study:make()});
    const partial=mode==='partial',id=mode==='other-unit'?'b':'a';
    const start={...s,phase:'battle',mode:'normal',endTick:partial?400:600,battleLeft:9,
      fever:{round:mode==='fever'?1:0},ranks:{a:6,b:6}};
    if (!partial) for (const endTick of [400,500]) d.record({...s,endTick},normal);
    const tracker=new RoundTracker();
    tracker.observe(start);
    const levelReward={id,before:mode==='wrong-start'?5:6,after:mode==='wrong-end'?8:7};
    const end={...start,phase:'result',lastDamage:140,ranks:{...start.ranks,[id]:7},levelReward};
    if (['achievement','other-unit','extra'].includes(mode)) {
      levelReward.milestone='level';
      end.beforeMilestone=mode==='extra'?'other':'p';
      end.progress='new';
    }
    if (mode==='gear') end.equipped='new';
    if (mode==='takeover') end.epoch++;
    const sample=tracker.observe(end);
    const report=d.record(end,sample);
    const complete=['normal','achievement','other-unit'].includes(mode);
    assert.equal(report.reason==='complete',complete,mode);
    assert.equal(report.after.count,partial?1:complete?3:2,mode);
    assert.equal(d.followup,undefined);
    assert.equal(d.saved.study,undefined);
    if (mode==='achievement'||mode==='other-unit') {
      assert.equal(sample.event,'excluded-round');
      assert.equal(d.rounds.length,0);
    }
  }
});

test('sum attack history for only the recipient and omit incomplete groups',()=>{
  const beforeCounts={attacks:6,crits:5,echoCount:4};
  const afterCounts={attacks:8,crits:6,echoCount:5};
  for(const missing of ['none','before','after']){
    const d=new Dosing();
    const row=counts=>({...s,combatCounts:counts?{a:counts,b:{attacks:100}}:undefined});
    for(let i=0;i<3;i++)d.record(row(i===1&&missing==='before'?null:beforeCounts),normal);
    d.saved.study=beginStudy(s,plan,'p',d.rounds);
    let report;
    for(let i=0;i<3;i++)report=d.record({...row(i===0&&missing==='after'?null:afterCounts),endTick:400+i*100},normal);
    assert.equal(report.reason,'complete');
    assert.deepEqual(report.before.counts,missing==='before'?undefined:{attacks:18,crits:15,echoCount:12});
    assert.deepEqual(report.after.counts,missing==='after'?undefined:{attacks:24,crits:18,echoCount:15});
  }
});

test('reserve the first clean sample only for a priced batch due two settlements ahead',()=>{
  const d=new Dosing({last:1000000,quickDoses:0});
  const state={...s,phase:'result',mode:'normal',view:'home',resultLeft:9,gear:1,invites:[],fever:{},
    items:{attack_up:10,crit_mult_up:0,crit_rate_up:0,speed_up:0}};
  const policy=new Policy();
  d.track({...state,items:{...state.items,attack_up:4}},7,900000);
  d.track(state,7,955000);
  const now=1016500;
  assert.equal(d.reserve(state,now),false);
  d.record(state,normal);
  const reserve=d.reserve(state,now);
  assert.equal(reserve,true);
  assert.equal(policy.decide(state,now).action,'gear');
  assert.equal(policy.decide(state,now,reserve),undefined);
  assert.equal(policy.decide({...state,invites:[5]},now,reserve).action,'invite');
  assert.equal(policy.decide({...state,fever:{ready:true}},now,reserve).action,'fever');
  assert.equal(d.pick(state,now),undefined);
  for (const diff of [{invites:[5]},{paused:true},{focused:true},{items:{speed_up:50}},{items:{attack_up:2}}])
    assert.equal(d.reserve({...state,...diff},now),false);
  d.saved.quickDoses=2;
  assert.equal(d.reserve(state,now),false);
  d.saved.quickDoses=0;
  d.record({...state,endTick:400},normal);
  assert.equal(d.pick(state,now+20000),undefined);
  d.record({...state,endTick:500},normal);
  assert.equal(d.pick(state,now+40000),'attack_up');
});

test('a pending board placement can share only protected early rounds with a large speed review',()=>{
  const now=900000;
  const d=new Dosing({last:now-7000,study:make()});
  const state={...s,phase:'battle',mode:'normal',view:'home',battleLeft:9,invites:[],fever:{},
    play:607,endTick:400,items:{speed_up:116,attack_up:157,crit_rate_up:59,crit_mult_up:0}};
  assert.equal(d.speedDuringStudy(state,now),true);
  for(const diff of [{paused:true},{focused:true},{epoch:2},{formation:'other'},{equipped:'other'},
      {ranks:{a:7}},{progress:'new'},{endTick:500},{phase:'result'},{fever:{running:true}},
      {items:{speed_up:116}},{items:{speed_up:19,attack_up:157}},{invites:[5]},{battleLeft:5}])
    assert.equal(d.speedDuringStudy({...state,...diff},now),false);
  d.saved.quickDoses=2;
  assert.equal(d.speedDuringStudy(state,now),false);
  d.saved.quickDoses=1;
  d.record({...state,phase:'result'},normal);
  assert.ok(d.speedDuringStudy({...state,endTick:500},now+20000));
  d.record({...state,phase:'result',endTick:500},normal);
  assert.equal(d.speedDuringStudy({...state,endTick:600},now+40000),false);
  delete d.saved.study;
  assert.equal(d.speedDuringStudy(state,now),false);
});

test('keep a measured rate window behind a small speed stack when gear would erase it',()=>{
  const last=1000000,now=last+12636;
  const d=new Dosing({last,quickDoses:0,usedAt:{speed_up:last-150000,crit_rate_up:last-90000}});
  const state={...s,phase:'result',mode:'normal',view:'home',resultLeft:9.4,gear:1,invites:[],fever:{},
    items:{attack_up:0,crit_mult_up:0,crit_rate_up:50,speed_up:13}};
  const round={damage:1000,byUnit:{a:999},rateCurves:{a:[.00042,.00085,.00170,.0034]}};
  d.rounds=[round];
  const policy=new Policy();
  assert.equal(d.due(state,now,39400),'speed_up');
  assert.equal(d.due(state,now,39400,true),'crit_rate_up');
  assert.equal(policy.decide(state,now).action,'gear');
  assert.equal(d.reserve(state,now),true);
  assert.equal(policy.decide(state,now,d.reserve(state,now)),undefined);
  assert.equal(d.pick(state,now),undefined);
  for(const diff of [{focused:true},{invites:[4]},{fever:{ready:true}},
    {items:{...state.items,crit_rate_up:11,speed_up:50}}])
    assert.equal(d.reserve({...state,...diff},now),false);
  for (const partial of [{byUnit:{a:890}},{rateCurves:{}},{rateCurves:{a:[.001,.002]}},
    {rateCurves:{a:[0,.002,.004]}},{rateCurves:{a:[NaN,.002,.004]}}]){
    d.rounds=[{...round,...partial}];
    assert.equal(d.reserve(state,now),false);
  }
});
