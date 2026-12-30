import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { managedPilot,watchPilot,supervising,waitForMonitor } from '../supervisor.mjs';
import { running,withPilotLock } from '../worker-lock.mjs';

const make=(t,results)=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pilot-monitor-'));
  const entry=path.join(dir,'example.mjs'),record=path.join(dir,'started');
  const stop=path.join(dir,'stop');
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const source=[
    "import fs from 'node:fs';",
    "import {setTimeout as delay} from 'node:timers/promises';",
    "import {managedPilot} from '"+new URL('../supervisor.mjs',import.meta.url)+"';",
    "const dir=import.meta.dirname;",
    "await managedPilot(dir,dir,async(expected,ready,progress)=>{",
    "const file=dir+'/started';",
    "const n=fs.existsSync(file)?fs.readFileSync(file,'utf8').trim().split(',').length-1:0;",
    "const code="+JSON.stringify(results)+"[n]??71;",
    "fs.appendFileSync(file,String(expected?.pid??'new')+',');",
    "if(code===71)process.exit(71);",
    "if(n && expected?.browser!=='same')process.exit(72);",
    "ready({pid:321,browser:'same'});",
    "if(code===90){progress();await delay(30000);}",
    "await delay(30);",
    "if(code===80)fs.writeFileSync(dir+'/stop','');",
    "if(code===81)fs.writeFileSync(dir+'/maintenance','');",
    "if(code!==0)process.exit(code);",
    "});"
  ];
  fs.writeFileSync(entry,source.join('\n'));
  let time=0;
  const events=[];
  const run=(options={})=>watchPilot(dir,dir,entry,e=>events.push(e),{
    delay:async ms=>{time+=ms;},clock:()=>time,...options});
  return {dir,stop,run,events,starts:()=>fs.existsSync(record)?fs.readFileSync(record,'utf8'):''};
};

test('a real child crash releases the game lock and recovers only its original session',async t=>{
  const {dir,run,starts,events}=make(t,[42,0]);
  let ms=0;
  await run({delay:async n=>{
    assert.ok(supervising(dir));
    assert.equal(running(dir),false);
    ms+=n;
  }});
  assert.equal(ms,3000);
  assert.deepEqual(events,[{event:'worker-lost',code:42,signal:null,attempt:1,retry:3000}]);
  assert.equal(starts(),'new,321,');
  assert.equal(supervising(dir),false);
  assert.equal(running(dir),false);
  await waitForMonitor(dir);
});

test('normal exits, deliberate errors, failed startup, maintenance and stop are terminal',async t=>{
  for(const code of [0,70,71,80,81]) {
    const {run,starts,events}=make(t,[code,0]);
    if(code===70 || code===71) await assert.rejects(run(),/cannot be safely restarted/);
    else await run();
    assert.equal(starts(),'new,');
    assert.equal(events.filter(e=>e.event==='worker-lost').length,0);
  }
  await assert.rejects(managedPilot('','',()=>{}),/Missing supervisor/);
});

test('never restart in a stop gap or erase a user stop in the recovering worker',async t=>{
  const {dir,run,starts,stop}=make(t,[42,0]);
  await run({delay:async()=>fs.writeFileSync(stop,'')});
  assert.equal(starts(),'new,');
  await run({reload:true});
  await withPilotLock(dir,dir,()=>assert.fail(),{preserveStop:true});
  assert.ok(fs.existsSync(stop));
  assert.equal(starts(),'new,');
});

test('cap crash loops at three restarts per ten minutes, even after a ready signal',async t=>{
  const {run,starts,events}=make(t,[42,42,42,42,0]);
  await assert.rejects(run(),/cannot be safely restarted/);
  assert.equal(starts(),'new,321,321,321,');
  assert.deepEqual(events.filter(e=>e.event==='worker-lost').map(e=>e.retry),[3000,6000,12000]);
  assert.equal(events.at(-1).restarts,3);
});

test('a second monitor cannot spawn a worker during backoff',async t=>{
  const {run,starts}=make(t,[42,0]);
  let checked=false;
  await run({delay:async()=>{
    if (!checked) await assert.rejects(run(),/already running/);
    checked=true;
  }});
  assert.equal(checked,true);
  assert.equal(starts(),'new,321,');
});

test('a live child stalled after its first read is replaced by one worker on the same session',
    {timeout:10000},async t=>{
  const {dir,run,events,starts}=make(t,[90,0]);
  await run({checkMs:20});
  assert.equal(starts(),'new,321,');
  assert.equal(running(dir),false);
  assert.equal(events.filter(e=>e.event==='worker-stalled').length,1);
  assert.equal(events.find(e=>e.event==='worker-stalled').checks,13);
  assert.equal(events.filter(e=>e.event==='worker-lost').length,1);
});

test('a legacy review can finish after the old five-second handoff limit but a live monitor still blocks reload',async t=>{
  const {dir}=make(t,[]);
  const watch=path.join(dir,'watch'),file=path.join(watch,'worker.pid');
  fs.mkdirSync(watch);
  fs.writeFileSync(file,String(process.pid));
  let elapsed=0;
  await waitForMonitor(dir,async ms=>{
    elapsed+=ms;
    if (elapsed>=5803) fs.rmSync(file);
  });
  assert.equal(elapsed,5900);
  fs.writeFileSync(file,String(process.pid));
  elapsed=0;
  await assert.rejects(waitForMonitor(dir,async ms=>{elapsed+=ms;}),/Supervisor still running/);
  assert.equal(elapsed,60000);
  assert.ok(supervising(dir));
});
