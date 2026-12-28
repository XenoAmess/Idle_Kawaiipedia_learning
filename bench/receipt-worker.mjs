// Test worker. All state and simulated renderer requests are confined to
// the directory supplied by the isolated recovery drill.
import fs from 'node:fs';
import path from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {superviseConnection} from '../connection.mjs';
import {managedPilot} from '../supervisor.mjs';
import {Dosing} from '../dosing.mjs';
import {eventWriter,recentEvents} from '../event-log.mjs';
import {missingReceipt} from '../elixir-audit.mjs';
import {writeState} from '../state-file.mjs';

export async function exercise(dir,crash) {
  const file=name=>path.join(dir,name);
  const log=eventWriter(dir);
  const disk=file('doses.json');
  const load=()=>fs.existsSync(disk)?JSON.parse(fs.readFileSync(disk,'utf8')):{};
  const send=async(action,value)=>{
    const response=file(action+'.reply');
    writeState(file(action+'.request'),{value});
    for(let n=0;n<500 && !fs.existsSync(response);n++) await sleep(10);
    return JSON.parse(fs.readFileSync(response,'utf8'));
  };
  await managedPilot(dir,dir,async(expected,onReady)=>{
    const state=JSON.parse(fs.readFileSync(file('state.json'),'utf8'));
    const api={
      read:async()=>state,
      dose:async plan=>{
        const result=await send('dose',plan);
        if(crash==='sent') process.exit(42);
        return result;
      },
      doseReceipt:(token,cancel)=>send('receipt',{token,cancel})
    };
    const attach=async()=>({pid:state.pid,browser:'fixture',cdp:{close(){}}});
    const saved=load();
    const missing=missingReceipt(saved,recentEvents(dir,true));
    if (missing) log(missing);
    const d=new Dosing(saved,value=>{
      writeState(disk,value,{flush:!!value.pending});
      if(!expected && crash==='saved' && value.pending) process.exit(42);
    });
    await superviseConnection({expected,onReady,attach,log,bind:async()=>api,
      stopped:()=>false,ended:()=>false},async(controller,initial,pid,healthy)=>{
      log({event:'attached',pid});
      if (!expected) {
        await sleep(30);
        const receipt=await d.commitDose(controller,initial,Date.now(),
          {id:'a',item:'attack_up',name:'A',amount:3,used:0},{stock:7},{});
        if(crash==='settled') process.exit(42);
        log(receipt);
        process.exit(42);
      }
      const recovered=await d.reconcile(controller,initial,Date.now());
      if(recovered) log(recovered);
      healthy();
    });
  });
}
