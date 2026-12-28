import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {watchPilot} from '../supervisor.mjs';
import {observe} from '../renderer.mjs';
import {eventWriter,recentEvents} from '../event-log.mjs';
import {writeState} from '../state-file.mjs';
import {auditElixirs,missingReceipt} from '../elixir-audit.mjs';

// Keep the same simulated renderer alive across two actual Node processes.
// Synchronous native mutations compete with a controller crash, never a real game.
async function drill(t,crash) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'receipt-restart-'));
  const file=name=>path.join(dir,name);
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const worker=new URL('../bench/receipt-worker.mjs',import.meta.url);
  fs.writeFileSync(file('worker.mjs'),"import {exercise} from '"+worker+"';await exercise(import.meta.dirname,'"+crash+"');");
  globalThis.window={battleStageReady:true,addEventListener(){},gameApi:{onWindowState(fn){fn({focused:false});}}};
  globalThis.document={hasFocus:()=>false,querySelector:()=>null,querySelectorAll:()=>[]};
  t.after(()=>{delete globalThis.window;delete globalThis.document;});
  const a={id:'a',constellation:1,position:1,element:'water',permanentItemUses:{attack_up:0}};
  const state={starterSelectionDone:true,endingState:{},battleMode:'normal',battlePhase:'result',
    damageClockSeconds:10,battleTimer:0,resultTimer:8,fever:{},units:{a},equipment:{byUnit:{}},
    itemInventory:{attack_up:7},challengeProgress:{stages:{}}};
  let calls=0;
  const renderer=observe(state,()=>[],null,()=>false,()=>null,()=>1,null,
    u=>({attack:100+u.permanentItemUses.attack_up}),null,null,null,null,null,null,(id,item,n)=>{
      calls++;state.itemInventory[item]-=n;a.permanentItemUses[item]+=n;return true;
    });
  window[Symbol.for('kawaiipedia.background.guard.v1')].idleAt=0;
  writeState(file('state.json'),{...renderer.snapshot(),pid:process.pid});
  const serve=setInterval(()=>{
    for(const action of ['dose','receipt']) {
      const req=file(action+'.request'),reply=file(action+'.reply');
      if(!fs.existsSync(req) || fs.existsSync(reply)) continue;
      const {value}=JSON.parse(fs.readFileSync(req,'utf8'));
      const result=action==='dose'?renderer.dose(value):renderer.doseReceipt(value);
      writeState(reply,result);
    }
  },5);
  try {
    await watchPilot(dir,dir,file('worker.mjs'),eventWriter(dir),{delay:async()=>{}});
  } finally { clearInterval(serve); }
  const ledger=JSON.parse(fs.readFileSync(file('doses.json'),'utf8'));
  const events=recentEvents(dir);
  const snapshot={time:new Date().toISOString(),items:{attack_up:state.itemInventory.attack_up,
    crit_mult_up:0,crit_rate_up:0,speed_up:0}};
  const report=auditElixirs(events,snapshot,0);
  assert.equal(events.filter(e=>e.event==='worker-lost').length,1);
  assert.equal(events.filter(e=>e.event==='attached').length,2);
  assert.equal(ledger.pending,undefined);
  assert.equal(calls,crash==='saved'?0:1);
  assert.equal(state.itemInventory.attack_up,7-3*calls);
  assert.equal(a.permanentItemUses.attack_up,3*calls);
  assert.equal(report.duplicates,0);
  assert.equal(report.invalid,0);
  assert.equal(report.spent,3*calls);
  assert.equal(missingReceipt(ledger,events),undefined);
  const backfilled=events.filter(e=>e.fromLedger);
  assert.equal(backfilled.length,Number(crash==='settled'));
  if(crash==='settled') {
    const [receipt]=backfilled;
    assert.equal(Date.parse(receipt.time),ledger.last);
    assert.equal(receipt.token,undefined);
    assert.equal(receipt.ticket,undefined);
    const prior=events.filter(e=>!e.fromLedger);
    for (const recent of [{verified:false},{before:{...ledger.recent.before,used:9}},
      {token:undefined},{stock:1},{now:ledger.last+1000}])
      assert.equal(missingReceipt({...ledger,recent:{...ledger.recent,...recent}},prior),undefined);
    assert.equal(missingReceipt(ledger,[]),undefined);
    assert.equal(missingReceipt({...ledger,pending:{}},prior),undefined);
    assert.equal(missingReceipt({...ledger,usedAt:{attack_up:0}},prior),undefined);
  }
}

for (const stage of ['saved','sent','settled','logged'])
  test('recover a real child exit at the '+stage+' boundary',t=>drill(t,stage));
