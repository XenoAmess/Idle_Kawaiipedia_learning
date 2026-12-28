import test from 'node:test';
import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function fixture(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'analysis-child-'));
  const file=path.join(dir,'job.mjs');
  fs.writeFileSync(file,`
    import {analysisChild} from '${new URL('../analysis-child.mjs',import.meta.url)}';
    import {Worker} from 'node:worker_threads';
    analysisChild(async task=>{
      if (task==='fail') throw new Error('simulation failed');
      if (task==='hold') {
        const thread=new Worker('setInterval(()=>{},1000)',{eval:true});
        await new Promise(resolve=>thread.once('online',resolve));
        process.send({waiting:true});
        await new Promise(()=>{});
      }
      return {task};
    });
  `);
  const child=fork(file,[],{windowsHide:true,execArgv:[],stdio:['ignore','ignore','inherit','ipc']});
  const exit=once(child,'exit');
  t.after(async()=>{
    if (child.exitCode===null) child.kill();
    await exit;
    fs.rmSync(dir,{recursive:true,force:true});
  });
  const send=async task=>{
    const reply=once(child,'message');
    child.send(task);
    return (await reply)[0];
  };
  return {exit,send,child};
}

test('analysis forks deliver the final response before closing the channel',{timeout:10000},async t=>{
  for (const task of ['success','fail']) {
    const {send,exit}=fixture(t);
    assert.deepEqual(await send(task),task==='fail'?{error:'simulation failed'}:{task});
    assert.deepEqual(await exit,[0,null]);
  }
});

test('a lost pilot cannot leave an idle compute thread or held queue behind',{timeout:10000},async t=>{
  const {send,child,exit}=fixture(t);
  assert.deepEqual(await send('hold'),{waiting:true});
  child.disconnect();
  assert.deepEqual(await exit,[1,null]);
});
