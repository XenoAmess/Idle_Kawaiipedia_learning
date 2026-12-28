import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {health,recordHealth} from '../health.mjs';
import {parseEvents} from '../event-log.mjs';

const stamp=n=>new Date(n*1000).toISOString();
const e=(n,event='round',other={})=>({time:stamp(n),event,...other});
const report=(events,sec,opts={},diff={},ledger={})=>health(events,
  {time:stamp(sec),items:{attack_up:0,crit_mult_up:0,speed_up:13,crit_rate_up:0},...diff},ledger,
  {worker:true,monitor:true,now:sec*1000,...opts});
const rounds=(from,to)=>Array.from({length:(to-from)/20},(_,i)=>e(from+(i+1)*20));

test('two hours and a day need real result continuity, not just recent process activity',()=>{
  const events=[e(0,'attached'),...rounds(0,86400)];
  const status=report(events,86400);
  assert.deepEqual(status.issues,[]);
  assert.equal(status.session.day,true);
  assert.equal(status.session.twoHours,true);
  assert.equal(status.session.longestGap,20);
  assert.equal(status.session.settlements,4320);
  assert.equal(report(events,86399).session.day,false);
  for(const [opts,diff,ledger,issue] of [
    [{monitor:false},{},{},'monitor-absent'],[{worker:false},{},{},'worker-absent'],
    [{stop:true},{},{},'stopping'],[{now:86431000},{},{},'stale-status'],
    [{},{focused:true},{},'paused'],[{},{},{pending:{amount:13}},'unconfirmed-dose']]) {
    const r=report(events,86400,opts,diff,ledger);
    assert.equal(r.session.twoHours,false);
    assert.ok(r.issues.includes(issue));
  }
  const noProgress=[e(0,'attached'),...rounds(0,7200),e(7260,'normal'),e(7320,'normal')];
  assert.ok(report(noProgress,7321).issues.includes('missing-settlement'));
  assert.ok(report([...noProgress,e(7380,'normal')],7381).issues.includes('missing-settlement'));
  assert.ok(report(noProgress.slice(0,-2),7321).issues.includes('missing-heartbeat'));
});

test('never bridge a restart, takeover, stall, unreadable record or stale attachment',()=>{
  const prior=[e(0,'attached'),...rounds(0,7200)];
  for(const marker of ['control-change','paused','worker-lost','maintenance','disconnected','game-closed','stopped']) {
    const events=[...prior,e(7210,marker,{reason:'player'})];
    assert.equal(report(events,7210).session.twoHours,false);
    const after=report([...events,e(7220,'attached'),e(7240)],7240);
    assert.equal(after.session.seconds,20);
    assert.equal(after.session.settlements,1);
    assert.equal(after.retainedEvents.restarts,Number(marker==='worker-lost'));
  }
  const active=report([...prior,e(7210,'paused',{reason:'player'}),e(7330,'normal'),e(7350)],7350);
  assert.equal(active.session.seconds,20);
  const dialog=report([...prior,e(7210,'paused',{reason:'dialog'}),e(7215,'normal'),e(7220)],7220);
  assert.equal(dialog.session.twoHours,true);
  const gap=report([...prior,e(7330)],7330);
  assert.equal(gap.session.reason,'observation-gap');
  assert.equal(gap.session.seconds,0);
  const text=JSON.stringify(e(0,'attached'))+'\npartial\n'+JSON.stringify(e(20))+'\n{"time":';
  const parsed=parseEvents(text);
  assert.deepEqual(parsed.map(x=>x.event),['attached','log-gap','round']);
  assert.ok(report(parsed,20).issues.includes('no-current-session'));
  assert.ok(report([...prior,e(7210,'attached')],7200,{now:7210000}).issues.includes('no-current-session'));
});

test('only matched receipts count and an unresolved disconnect invalidates the older snapshot',()=>{
  const used=e(7190,'elixir',{id:'a',item:'attack_up',amount:50,endTick:30,verified:true,
    before:{stock:50,used:10,stat:30},after:{stock:0,used:60,stat:80}});
  const events=[e(0,'attached'),...rounds(0,7180),used,used,e(7200)];
  const r=report(events,7200);
  assert.equal(r.elixirs.spent,50);
  assert.equal(r.elixirs.duplicates,1);
  assert.ok(r.issues.includes('receipt-mismatch'));
  assert.equal(r.session.twoHours,false);
  assert.ok(report([...events,e(7202,'disconnected')],7200,{now:7202000}).issues.includes('no-current-session'));
});

test('after two rotations only a matching retained session can earn and keep a daily milestone',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pilot-health-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const connectedAt=1000;
  const events=[e(120,'normal',{connectedAt}),...rounds(120,86520)];
  const run=(rows=events,at=connectedAt)=>report(rows,86520,{},{connectedAt:at});
  const current=run();
  assert.ok(current.session.day);
  assert.equal(current.session.seconds,86400);
  assert.equal(current.session.settlements,4320);
  assert.equal(current.session.reason,'retained-window');
  assert.equal(run(events,2000).session.day,false);
  assert.equal(run(events.slice(1)).session.day,false);
  for(const event of ['log-gap','worker-stalled','stopped','disconnected','paused']) {
    assert.equal(run([e(110,event,{reason:'player'}),...events]).session.day,false);
    assert.equal(run([...events,e(86520,event,{reason:'player'})]).session.day,false);
  }
  recordHealth(dir,current);
  recordHealth(dir,run(events.slice(1)));
  const saved=JSON.parse(fs.readFileSync(path.join(dir,'health.json')));
  assert.equal(saved.current.session.day,false);
  assert.equal(saved.twoHours.session.seconds,86400);
  assert.equal(saved.day.session.from,stamp(120));
});

test('25-hour replay rejects unconfirmed local actions and recovers only after verified receipts',async t=>{
  const {pendingActions}=await import('../health.mjs');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'active-health-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const set=(key,data)=>fs.writeFileSync(path.join(dir,key+'.json'),JSON.stringify(data));
  const events=[e(0,'attached'),...rounds(0,90000)];
  const run=()=>report(events,90000,{unresolved:pendingActions(dir)});
  set('row-trial-16',{pending:{action:'apply'}});
  set('zenith',{pending:true});
  set('gear-trial',{status:'pending'});
  const bad=run();
  assert.deepEqual(bad.issues.sort(),['unconfirmed-gear','unconfirmed-rows','unconfirmed-zenith']);
  assert.equal(bad.session.day,false);
  set('gear-trial',{status:'active'});
  set('zenith',{pending:false,receipt:{verified:true}});
  set('row-trial-16',{apply:{verified:true}});
  assert.equal(run().session.day,true);
  assert.equal(run().session.settlements,4500);
  fs.writeFileSync(path.join(dir,'zenith.json'),'{');
  assert.deepEqual(run().issues,['unreadable-zenith']);
});
