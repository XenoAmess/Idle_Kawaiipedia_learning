import test from 'node:test';
import assert from 'node:assert/strict';
import { filterTrial, monitorTrial, tryGear } from '../gear-trial.mjs';

const change={unitId:'x',slot:'weapon',from:'a',to:'b'};
const back={...change,from:'b',to:'a'};
const record={change,status:'active',until:200};
const eq={action:'equip',view:'bulk'};
const state=()=>({view:'home',epoch:4,mode:'normal',phase:'result',resultLeft:9,levels:8,
  invites:[],fever:{charge:500},worn:{x:{weapon:'a'}}});

test('protect only an exact reversal and release on player changes or timeout',()=>{
  const s=state();
  assert.equal(monitorTrial(record,s,100),'slot-changed');
  s.worn.x.weapon='b';
  assert.equal(monitorTrial(record,s,100),undefined);
  assert.equal(monitorTrial(record,s,200),'expired');
  s.recommendations=[back];
  assert.equal(filterTrial(eq,record,s).action,'cancel');
  s.recommendations.push({...back,slot:'jewel'});
  assert.deepEqual(filterTrial(eq,record,s).omit,back);
  s.recommendations=[{...back,to:'new'}];
  assert.equal(filterTrial(eq,record,s),eq);
  assert.equal(filterTrial(eq,{...record,status:'expired'},{recommendations:[back]}),eq);
});

test('trial requires both gains, no focus or build change, and verified readback',async()=>{
  for (const mode of ['ok','focus','levels','short','long','lost','stopped']) {
    const s=state(), statuses=[];
    let calls=0, wear=0;
    const api={canWear:true,read:async()=>s,
      simulate:async(_swaps,_samples,_elixir,_pin,sec,g)=>{
        if (++calls===2 && mode==='focus') s.epoch++;
        if (calls===4 && mode==='levels') s.levels++;
        const bad=(sec===10 && mode==='short') || (sec===30 && mode==='long');
        return {epoch:4,damage:g && !bad?110:100};
      },
      wear:async p=>{wear++;assert.deepEqual(p,change);if(mode==='ok')s.worn.x.weapon=p.to;return true;}
    };
    const run=tryGear(api,structuredClone(s),change,false,r=>statuses.push(r.status),()=>mode==='stopped');
    if (mode==='ok') assert.equal((await run).status,'active');
    else await assert.rejects(run);
    assert.equal(wear,Number(['ok','lost'].includes(mode)));
    assert.deepEqual(statuses,mode==='ok'?['pending','active']:mode==='lost'?['pending']:[]);
  }
});
