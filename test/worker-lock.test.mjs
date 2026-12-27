import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { running, withPilotLock } from '../worker-lock.mjs';

function fixture(t) {
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'pilot-test-'));
  t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
  return temp;
}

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
