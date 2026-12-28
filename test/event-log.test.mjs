import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {readEvents,recentEvents,eventWriter} from '../event-log.mjs';
import {Evidence} from '../evidence.mjs';
import {RoundTracker} from '../rounds.mjs';

function fixture(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'event-read-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return {dir,file:path.join(dir,'events.jsonl')};
}
const at=n=>new Date(n).toISOString();

test('resume the same challenge and exclude the observed settlement across a rotation',t=>{
  const {dir,file}=fixture(t);
  const write=eventWriter(dir);
  write({event:'attached',time:at(10),pid:101});
  write({event:'round',time:at(100),endTick:42200,damage:10000});
  const rotate=eventWriter(dir,{limit:1});
  rotate({event:'start',time:at(150),success:true,target:20,
    receipt:{pid:101,epoch:5,play:1,forecast:1e16,items:{}}});
  const events=recentEvents(dir,true);
  assert.equal(new RoundTracker(events,101,1000).lastEnd,42200);
  assert.equal(new RoundTracker(events.slice(-1),101,1000).lastEnd,undefined);
  rotate({event:'challenge',time:at(200)});
  const recover=a=>{
    const ev=new Evidence();
    ev.resume(a,101,{phase:'battle',mode:'challenge',battleStage:20,epoch:5,play:4},3150);
    return ev.pending.length;
  };
  assert.equal(recover(recentEvents(dir,true)),1);
  assert.equal(recover(readEvents(dir).slice(-1)),0);
  fs.appendFileSync(file,'{"event":"control-ch');
  assert.equal(recover(recentEvents(dir,true)),0);
  assert.equal(recover(readEvents(dir)),1);
  eventWriter(dir)({event:'attached',time:at(3200),pid:101});
  assert.deepEqual(recentEvents(dir).map(e=>e.event),['attached']);
  assert.ok(readEvents(dir).some(e=>e.event==='log-gap'));
});

test('an open Windows reader only postpones rotation, while real write failures surface',t=>{
  for(const code of ['EPERM','EBUSY','EACCES']) {
    const {dir,file}=fixture(t);
    let count=0;
    const writer=eventWriter(dir,{limit:1,rotate:(a,b)=>{
      if (!count++) throw Object.assign(new Error('busy'),{code});
      fs.renameSync(a,b);
    }});
    writer({event:'one'});
    writer({event:'two'});
    assert.equal(fs.existsSync(file+'.old'),false);
    writer({event:'three'});
    assert.deepEqual(recentEvents(dir).map(e=>e.event),['one','two','three']);
    const broken=eventWriter(dir,{limit:1,rotate:()=>{throw Object.assign(new Error('io'),{code:'EIO'});}});
    assert.throws(()=>broken({event:'four'}),/io/);
  }
});

test('never resume evidence preceding a damaged older log, even before the first new event',t=>{
  const {dir,file}=fixture(t);
  fs.writeFileSync(file+'.old',JSON.stringify({time:at(1),event:'attached'})+'\npartial');
  assert.deepEqual(recentEvents(dir),[]);
  eventWriter(dir)({event:'normal',time:at(2)});
  assert.deepEqual(recentEvents(dir).map(e=>e.event),['normal']);
});
