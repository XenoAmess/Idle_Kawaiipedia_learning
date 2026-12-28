import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {writeState} from '../state-file.mjs';
import {Dosing} from '../dosing.mjs';

function fixture(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pilot-state-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'sample.json');
  writeState(file,{version:1});
  return {file,read:()=>JSON.parse(fs.readFileSync(file,'utf8'))};
}
const fail=code=>{throw Object.assign(new Error(code),{code});};

test('replacement retries share one budget with staging and never corrupt a live ledger',t=>{
  const {file,read}=fixture(t);
  const waits=[];
  let writes=0,moves=0;
  const io={
    writeFileSync:(name,text,opt)=>{
      assert.equal(opt.flush,true);
      if (!writes++) fail('EBUSY');
      fs.writeFileSync(name,text,opt);
    },
    renameSync:(a,b)=>{
      if (!moves++) fail('EPERM');
      if (moves===2) fail('EACCES');
      fs.renameSync(a,b);
    }
  };
  assert.equal(writeState(file,{version:2},{flush:true,platform:'win32',io,wait:ms=>{
    assert.deepEqual(read(),{version:1});
    waits.push(ms);
  }}),3);
  assert.deepEqual(waits,[10,20,40]);
  assert.equal(writes,2);
  assert.deepEqual(read(),{version:2});
});

test('persistent access errors and exhausted disks preserve the previous full file',t=>{
  const {file,read}=fixture(t);
  for(const [code,platform,ms] of [['EPERM','win32',310],['EPERM','linux',0],
    ['ENOSPC','win32',0],['EIO','win32',0]]) {
    let total=0;
    const io={writeFileSync:fs.writeFileSync,renameSync:()=>fail(code)};
    assert.throws(()=>writeState(file,{version:2},{platform,io,wait:n=>total+=n}),{code});
    assert.equal(total,ms);
    assert.deepEqual(read(),{version:1});
  }
});

test('no dose can be submitted during a failed write or a stop while flushing intent',async t=>{
  for(const stop of [true,false]) {
    const {file,read}=fixture(t);
    let cancelled=false,sent=0;
    const io={writeFileSync:fs.writeFileSync,renameSync:(a,b)=>{
      if (!cancelled || !stop) fail('EPERM');
      fs.renameSync(a,b);
    }};
    const d=new Dosing({},saved=>writeState(file,saved,{io,platform:'win32',wait:()=>cancelled=true}));
    const attempt=()=>d.commitDose({dose:()=>{sent++;}}, {epoch:1,endTick:2},5000,
      {item:'attack_up',amount:6,id:'a',used:0},{stock:6},{stopped:()=>cancelled});
    if(stop) {
      assert.equal((await attempt()).reason,'stopped before submission');
      assert.equal(read().pending,undefined);
    } else {
      await assert.rejects(attempt(),{code:'EPERM'});
      assert.equal(read().version,1);
    }
    assert.equal(sent,0);
  }
});
