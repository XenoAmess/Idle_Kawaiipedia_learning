import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyGroup,preview,groupHistory } from '../group-trial.mjs';

const names=['a','b','c','d'];
const units=names.map((id,pos)=>({id,name:id,pos}));
const first={epoch:1,view:'home',mode:'normal',phase:'result',resultLeft:9,levels:50,roster:4,
  fever:{charge:0},invites:[],progress:'p',equipped:'e',endTick:400,positions:{a:0,b:1,c:2,d:3}};
function fixture() {
  const state=structuredClone(first), writes=[], calls=[];
  const api={
    read:async()=>structuredClone(state),
    simulate:async swaps=>({epoch:1,units,damage:swaps.length?120:100}),
    swap:async([a,b],epoch,guard)=>{
      calls.push(a.id);
      assert.equal(epoch,state.epoch);
      assert.equal(guard.endTick,400);
      assert.equal(state.positions[a.id],a.pos);
      assert.equal(state.positions[b.id],b.pos);
      [state.positions[a.id],state.positions[b.id]]=[b.pos,a.pos];
      return true;
    }
  };
  return {api,state,calls,writes,save:r=>writes.push(structuredClone(r))};
}

test('persist each intent and receipt, then unwind only the recorded exchanges in reverse order',async()=>{
  const {api,state,calls,writes,save}=fixture();
  const group=await preview(api,first,names);
  await applyGroup(api,first,group,false,save);
  assert.equal(group.applied,2);
  assert.deepEqual(writes.map(r=>r.pending?.index),[0,undefined,1,undefined]);
  await applyGroup(api,structuredClone(state),group,true,save);
  assert.deepEqual(calls,['a','c','c','a']);
  assert.deepEqual(state.positions,first.positions);
});

test('a changed focus epoch blocks the second step, and player rearrangement blocks undo',async()=>{
  const {api,state,calls}=fixture();
  const group=await preview(api,first,names);
  await assert.rejects(applyGroup(api,first,group,false,r=>{if (r.applied===1) state.epoch++;}),/interrupted/);
  assert.deepEqual(calls,['a']);
  assert.equal(group.applied,1);
  state.positions.a=9;
  await assert.rejects(applyGroup(api,state,group,true,()=>{}),/position changed/);
  assert.deepEqual(calls,['a']);
});

test('no retry following a lost reply, and no operation after an upgrade or a weak short forecast',async()=>{
  const {api,state,writes,save}=fixture();
  await assert.rejects(preview(api,first,names,[units[0]]),/protected/);
  state.levels++;
  await assert.rejects(preview(api,first,names),/interrupted/);
  state.levels--;
  const group=await preview(api,first,names);
  api.swap=async()=>{throw new Error('lost');};
  await assert.rejects(applyGroup(api,first,group,false,save),/lost/);
  await assert.rejects(applyGroup(api,first,writes.at(-1),true,save),/Unknown previous/);
  api.simulate=async(swaps,n)=>({epoch:1,units,damage:swaps.length && n===80?120:100});
  await assert.rejects(preview(api,first,names),/forecast/);
});

test('append a disjoint trial without overwriting the first, undo the newest before the first',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'trials-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const {api,state,save}=fixture();
  const record=await preview(api,first,names);
  const original=groupHistory(dir,'new',first.positions).backup;
  assert.throws(()=>groupHistory(dir,'append',first.positions),/active groups/);
  fs.writeFileSync(original,JSON.stringify(record));
  assert.throws(()=>groupHistory(dir,'append',first.positions),/incomplete/);
  await applyGroup(api,first,record,false,save);
  fs.writeFileSync(original,JSON.stringify(record));
  assert.throws(()=>groupHistory(dir,'append',first.positions),/changed/);
  const next=groupHistory(dir,'append',state.positions);
  assert.deepEqual(next.protectedUnits.map(u=>u.name),names);
  assert.notEqual(next.backup,original);
  fs.writeFileSync(next.backup,'{}');
  assert.equal(groupHistory(dir,'undo').backup,next.backup);
  fs.renameSync(next.backup,next.backup+'.restored-1');
  assert.equal(groupHistory(dir,'undo').backup,original);
  assert.deepEqual(JSON.parse(fs.readFileSync(original)),record);
});
