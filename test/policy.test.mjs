import test from 'node:test';
import assert from 'node:assert/strict';
import { Policy, score } from '../policy.mjs';

const normal = overrides => ({ view: 'home', mode: 'normal', phase: 'result', epoch: 2,
  gear: 11, invites: [], fever: {}, canChallenge: false, ...overrides });
function step(p, s, now = 0, ok = true) {
  const req = p.decide(s, now);
  if (req) p.done(s, req, ok, now);
  return req;
}

test('unowned dialogs, user control, focus changes and existing battles veto actions', () => {
  for (const changed of [{focused:true},{paused:true},{epoch:3},{mode:'challenge'}]) {
    const p = new Policy();
    assert.equal(step(p, normal()).action, 'gear');
    assert.equal(step(p, normal({view:'gear', ...changed}), 3000), undefined);
    assert.equal(p.job, null);
    assert.equal(step(p, normal({view:'gear'}), 5000), undefined);
  }
  for (const view of ['other','invite','bulk','seals'])
    assert.equal(step(new Policy(), normal({view})), undefined);
});

test('fever before high rarity invitations, then select by expected damage', () => {
  const p = new Policy();
  const s = normal({ invites:[2,4] });
  assert.equal(step(p, {...s, fever:{ready:true}}).action,'fever');
  assert.equal(step(p, s, 4100).value, 4);
  assert.equal(step(p, {...s, view:'invite', stage:'sealed'}, 5000).action,'letter');
  const a = {level:1,attack:2000,speed:200,crit:30,mult:2,id:'a'};
  const b = {...a,id:'b',level:35};
  assert.ok(score(b)>score(a));
  const cards = {...s,view:'invite',stage:'cards',offers:[a,b]};
  assert.equal(step(p, cards, 6600).value, 'b');
  assert.equal(step(p, cards, 6800), undefined);
  assert.equal(step(p, {...cards,stage:'chosen'}, 11200), undefined);
  assert.equal(step(p, {...cards,offers:[a]}, 12100).value, 'a');
});

test('a dose observation postpones equipment and solo but leaves invites, FEVER and first clears eligible',()=>{
  const p=new Policy();
  const s=normal({resultLeft:9,fever:{charge:100}});
  const decide=change=>p.decide({...s,...change},1,false,true);
  assert.equal(decide(),undefined);
  assert.equal(p.decide(s,1).action,'gear');
  p.gearId=s.gear;
  p.forecast=900e6;
  p.candidates=[{id:'m',gain:0.02,tier:8,best:7}];
  assert.equal(decide(),undefined);
  assert.equal(p.decide(s,1).action,'solo');
  assert.equal(decide({invites:[4]}).action,'invite');
  assert.equal(decide({fever:{ready:true}}).action,'fever');
  p.damage=Array(5).fill(250e6);
  assert.equal(decide({canChallenge:true,seals:[],nextSeal:7,nextHp:600e6}).advance,true);
});

test('gear confirmation needs a recommendation and a nonempty plan', () => {
  for (const ready of [false,true]) {
    const p = new Policy();
    step(p, normal());
    assert.equal(step(p, normal({view:'gear'}), 1000).action, 'recommend');
    assert.equal(step(p, normal({view:'bulk',changes:'…'}), 2000), undefined);
    assert.equal(step(p, normal({view:'bulk',bulkReady:ready,changes:'done'}), 4000).action,
      ready?'equip':'cancel');
    assert.equal(step(p, normal({view:'gear'}), 5000).action,'back');
    assert.equal(step(p, normal(), 400000), undefined);
  }
});

test('skip ending, challenge only when ready, and wait after start', () => {
  const p = new Policy();
  p.gearId = 11;
  p.damage = [1,2,3,4,5].map(n=>n*1e8);
  const s = normal({canChallenge:true,nextSeal:7,nextHp:6e8,seals:[],items:{},resultLeft:8,fever:{charge:200}});
  assert.equal(step(p, {...s, nextSeal:11}), undefined);
  assert.equal(step(p, {...s, phase:'battle'}), undefined);
  assert.equal(step(p, s).value, 7);
  assert.equal(step(p, {...s, view:'seals',ownSelector:true,selected:4}, 1000).action,'select');
  assert.equal(step(p, {...s, view:'seals',ownSelector:true,selected:7}, 2000).action,'start');
  assert.equal(step(p, s, 100000), undefined);
});

test('three rejected clicks trigger a cooldown', () => {
  const p = new Policy();
  for (const t of [0,1000,2000]) step(p, normal(), t, false);
  assert.equal(step(p, normal(), 40000), undefined);
});

test('reserve battle time for combat and defer opening long dialogs near the end of a result',()=>{
  for (const waiting of [{},{invites:[4]}]) {
    const p=new Policy();
    for (const change of [{phase:'battle'},{resultLeft:4},{skillActive:true}])
      assert.equal(p.decide(normal({...waiting,...change}),0),undefined);
    assert.equal(p.decide(normal({...waiting,resultLeft:8}),0).action,waiting.invites?'invite':'gear');
  }
  assert.equal(new Policy().decide(normal({phase:'battle',fever:{ready:true}}),0).action,'fever');
});

test('expire solo probability evidence on a level, control, ticket or time change',()=>{
  const p=new Policy();
  const s=normal({resultLeft:9,fever:{charge:100},ranks:{m:9}});
  p.gearId=s.gear;
  p.forecast=900e6;
  p.candidates=[{id:'m',gain:0.008,tier:9,best:8,chance:{},epoch:s.epoch,at:500,rank:9}];
  for (const change of [{epoch:4},{waiting:[[4,30]]},{ranks:{m:10}},{resultLeft:3}])
    assert.equal(p.decide({...s,...change},10000),undefined);
  assert.equal(p.decide(s,300500),undefined);
  assert.equal(p.decide(s,2000).action,'solo');
  p.soloAt.m=1000;
  assert.equal(p.decide(s,3000),undefined);
});

test('a lost launch reply cannot bypass a first-clear retry cooldown',()=>{
  const at=2000000;
  const launch={at,epoch:2,stage:24,advance:true,play:105938,items:{attack_up:6},forecast:3.4e16};
  const state=normal({lastLaunch:launch,play:launch.play+140,nextSeal:24,nextHp:32e15,nextGenerated:true,
    resultLeft:9,canChallenge:true,fever:{charge:1000},seals:Array.from({length:24},(_,i)=>i===23?[0,31e15]:[3,32e15])});
  const before=()=>Object.assign(new Policy(),{lastAdvance:at-1133750,lastSeal:at-530581,
    damage:Array(5).fill(1.3e16),forecast:3.4e16});
  const p=before();
  const now=at+140000;
  assert.ok(p.readyToAdvance(state,now));
  const record=p.recoverLaunch(state,66,now);
  assert.equal(record.recovered,true);
  assert.equal(record.receipt.pid,66);
  assert.equal(Date.parse(record.time),at);
  assert.equal(p.lastAdvance,at);
  assert.equal(p.readyToAdvance(state,now),false);
  assert.equal(p.readyToAdvance(state,at+899999),false);
  assert.equal(p.readyToAdvance(state,at+900000),true);
  assert.equal(p.recoverLaunch(state,66,now),undefined);
  for(const change of [{epoch:3},{stage:11},{stage:46},{advance:false},{at:now+1},{play:state.play+1},
      {forecast:Infinity},{items:undefined},{at:at-900000}]) {
    const q=before(),seal=q.lastSeal;
    assert.equal(q.recoverLaunch({...state,lastLaunch:{...launch,...change}},66,now),undefined);
    assert.equal(q.lastSeal,seal);
  }
});

test('a collection quote delays starting gear only, never the active dialog, FEVER, invites or a clear',()=>{
  const p=new Policy(),s=normal({resultLeft:9,fever:{charge:100}});
  const decide=change=>p.decide({...s,...change},1,false,false,false,true);
  assert.equal(decide(),undefined);
  assert.equal(decide({invites:[4]}).action,'invite');
  assert.equal(decide({fever:{ready:true}}).action,'fever');
  p.damage=Array(5).fill(250e6);
  assert.equal(decide({canChallenge:true,seals:[],nextSeal:7,nextHp:600e6}).advance,true);
  assert.equal(step(p,s).action,'gear');
  assert.equal(p.decide({...s,view:'gear'},1000,false,false,false,true).action,'recommend');
});
