import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { Policy } from '../policy.mjs';
import { acceptMaintenance,maintenanceWindow,requestMaintenance,running,withPilotLock } from '../worker-lock.mjs';

function fixture(t) {
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'pilot-test-'));
  t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
  return temp;
}

test('maintenance waits for normal combat with no owned menu, takeover or dose in progress',()=>{
  const s={mode:'normal',phase:'battle',battleLeft:9.7,view:'home',items:{attack_up:8},
    endTick:500,fever:{},invites:[]};
  const dosing={saved:{attackStreak:2}};
  assert.ok(maintenanceWindow(s,null,dosing));
  assert.equal(maintenanceWindow(s,null,dosing,true),false);
  assert.equal(maintenanceWindow(s,{type:'gear'},dosing),false);
  for (const change of [{view:'gear'},{view:'bulk'},{view:'seals'},{phase:'result'},{battleLeft:8.99},
    {mode:'challenge'},{paused:true},{focused:true},{reason:'grace'},{invites:[4]},
    {skillActive:true},{fever:{ready:true}},{fever:{running:true}}])
    assert.equal(maintenanceWindow({...s,...change},null,dosing),false);
  for (const saved of [{study:{}},{pending:{}}]) assert.equal(maintenanceWindow(s,null,{saved}),false);
  dosing.followup={tick:500};
  assert.equal(maintenanceWindow(s,null,dosing),false);
  assert.ok(maintenanceWindow({...s,endTick:600},null,dosing));
});

test('only the requested live pilot may acknowledge before expiration and release its lock',async t=>{
  const dir=fixture(t);
  const file=path.join(dir,'maintenance');
  await assert.rejects(requestMaintenance(dir),/No active/);
  let waiting;
  await withPilotLock(dir,dir,async()=>{
    assert.equal(acceptMaintenance(dir),false);
    for (const value of ['bad', '1 1 10', process.pid+' '+process.pid+' 1']) {
      fs.writeFileSync(file,value);
      assert.equal(acceptMaintenance(dir,180001),false);
    }
    waiting=requestMaintenance(dir);
    assert.ok(acceptMaintenance(dir));
    assert.ok(running(dir));
  });
  await waiting;
  assert.equal(running(dir),false);
  assert.equal(fs.existsSync(file),false);
  assert.equal(fs.existsSync(file+'.accepted'),false);
});

test('explicit stop or a lost pilot never authorizes a replacement',async t=>{
  const dir=fixture(t);
  for (const stopped of [false,true]) {
    let waiting;
    await withPilotLock(dir,dir,async()=>{
      waiting=requestMaintenance(dir);
      if (stopped) {
        fs.writeFileSync(path.join(dir,'stop'),'');
        assert.equal(acceptMaintenance(dir),false);
      }
    });
    await assert.rejects(waiting,/not confirmed/);
  }
});

function tryChild(directory,profile) {
  const body=`import { withPilotLock } from '${new URL('../worker-lock.mjs',import.meta.url)}';
    try { await withPilotLock(process.argv[1],process.argv[2],()=>process.exit(42)); }
    catch(e) { if (e.message!=='Pilot already running') throw e; }`;
  const child=spawnSync(process.execPath,['--input-type=module','-e',body,directory,profile],
    {windowsHide:true,encoding:'utf8',timeout:5000});
  assert.equal(child.stderr,'');
  return child.status;
}

test('the same game profile excludes a second process even in a different checkout',async t=>{
  const dir=fixture(t), other=fixture(t);
  await withPilotLock(dir,dir,async()=>{
    assert.equal(running(dir),true);
    assert.equal(tryChild(other,dir),0);
    assert.equal(running(other),false);
    await assert.rejects(withPilotLock(dir,dir,()=>assert.fail()),/already running/);
  });
  assert.equal(running(dir),false);
});

test('a crashed worker leaves a recoverable PID and a failed startup releases the lock',async t=>{
  const dir=fixture(t);
  assert.equal(tryChild(dir,dir),42);
  assert.equal(fs.existsSync(path.join(dir,'worker.pid')),true);
  assert.equal(running(dir),false);
  fs.writeFileSync(path.join(dir,'stop'),'');
  await assert.rejects(withPilotLock(dir,dir,()=>{
    assert.equal(fs.existsSync(path.join(dir,'stop')),false);
    throw new Error('startup failed');
  }),/startup failed/);
  assert.equal(fs.existsSync(path.join(dir,'worker.pid')),false);
  await withPilotLock(dir,dir,()=>assert.ok(running(dir)));
});

test('legacy live owner and replacement PID records survive cleanup',async t=>{
  const dir=fixture(t), file=path.join(dir,'worker.pid');
  fs.writeFileSync(file,String(process.pid));
  await assert.rejects(withPilotLock(dir,dir,()=>assert.fail()),/already running/);
  assert.ok(running(dir));
  fs.unlinkSync(file);
  await withPilotLock(dir,dir,()=>fs.writeFileSync(file,'123'));
  assert.equal(fs.readFileSync(file,'utf8'),'123');
});

test('only a live reload may take the idle tail of an already recorded result',async t=>{
  const state={phase:'result',mode:'normal',view:'home',resultLeft:5.5,endTick:500,fever:{},invites:[],items:{attack_up:8}};
  const dosing={saved:{attackStreak:1}};
  const tail=(diff={})=>maintenanceWindow({...state,...diff},null,dosing,false,500);
  assert.equal(tail(),true);
  assert.equal(tail({resultLeft:2}),true);
  for (const diff of [{resultLeft:1.99},{resultLeft:5.51},{endTick:600},{focused:true},{paused:true},{invites:[5]}])
    assert.equal(tail(diff),false);
  assert.equal(maintenanceWindow(state,null,dosing,true,500),false);
  assert.equal(maintenanceWindow(state,null,dosing),false);
  dosing.followup={tick:600};
  assert.equal(tail(),false);
  const dir=fixture(t);
  for (const reload of [false,true]) {
    let waiting;
    await withPilotLock(dir,dir,async()=>{
      waiting=requestMaintenance(dir,reload);
      assert.equal(acceptMaintenance(dir,Date.now(),true),reload);
      if (!reload) assert.ok(acceptMaintenance(dir));
    });
    await waiting;
  }
});

test('only a newly finished three-round study can offer an early recorded result to a reload',()=>{
  const s={phase:'result',mode:'normal',view:'home',resultLeft:9.7,endTick:500,fever:{},invites:[],items:{attack_up:45}};
  const report={event:'elixir-study',reason:'complete',endTick:200,after:{count:3}};
  const ready=(patch={},status={},speed=false,dosing={saved:{}})=>
    maintenanceWindow({...s,...status},null,dosing,speed,500,undefined,0,{...report,...patch});
  assert.ok(ready());
  for(const patch of [{endTick:100},{after:{count:2}},{reason:'build'},{event:'round'}])
    assert.equal(ready(patch),false);
  for(const status of [{endTick:600},{resultLeft:10.01},{focused:true},{paused:true},{invites:[1]}])
    assert.equal(ready({},status),false);
  assert.equal(ready({},{},true),false);
  assert.equal(ready({},{},false,{saved:{study:{}}}),false);
  assert.equal(ready({},{},false,{saved:{attackStreak:1},followup:{tick:600}}),false);
});

test('a handoff after a dose cannot discard the current first-clear window',()=>{
  const now=1000000;
  const p=new Policy();
  p.forecast=1.66e16;
  p.damage=[2.46e15,8.7e14,5e15];
  const state={phase:'battle',battleLeft:9.8,mode:'normal',view:'home',endTick:500,fever:{charge:1440},
    invites:[],items:{},nextSeal:23,nextHp:1.6e16,nextGenerated:true,canChallenge:false,
    seals:Array.from({length:23},(_,i)=>[i===22?0:1,0])};
  const ready=(s=state)=>maintenanceWindow(s,null,{saved:{}},false,500,p,now);
  assert.equal(ready(),false);
  assert.equal(ready({...state,phase:'result',resultLeft:4.9}),false);
  assert.equal(state.canChallenge,false);
  p.lastSeal=now-79000;
  assert.equal(ready(),true);
  p.lastSeal=now-81000;
  assert.equal(ready(),false);
  p.damage=[];
  assert.equal(ready(),true);
});

test('only a matching reload can wait through a second supply cycle',async t=>{
  const dir=fixture(t),file=path.join(dir,'maintenance');
  let waiting,now=1000000;
  t.mock.method(Date,'now',()=>now);
  await withPilotLock(dir,dir,async()=>{
    for (const suffix of ['1','0 360000','1 999999']) {
      fs.writeFileSync(file,[process.pid,process.pid,now,suffix].join(' '));
      assert.equal(acceptMaintenance(dir,now+180000),false);
    }
    waiting=requestMaintenance(dir,true);
    assert.equal(acceptMaintenance(dir,now+360000),false);
    assert.equal(acceptMaintenance(dir,now+178000,true,true),false);
    assert.equal(acceptMaintenance(dir,now+269999,false,true),false);
    assert.equal(fs.existsSync(file+'.accepted'),false);
    now+=232000;
    // Let the caller recheck the lock after its previous timeout.
    await new Promise(resolve=>setTimeout(resolve,320));
    assert.equal(acceptMaintenance(dir,now+38000,true,true),true);
    assert.equal(acceptMaintenance(dir,now,true),true);
    assert.ok(running(dir));
  });
  await waiting;
  assert.equal(fs.existsSync(file),false);
});
