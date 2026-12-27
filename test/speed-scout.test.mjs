import test from 'node:test';
import assert from 'node:assert/strict';
import { SpeedScout,currentHints,scout,stableSpeed } from '../speed-scout.mjs';
import { previewPlans } from '../elixirs.mjs';

const good={preview:0.001,check:0.00031,short:0.00103,long:0.00017,
  full:0.000268,fast:0.000326,extended:0.000229};

test('reject negative long-run results and early seed gains that disappear in later seeds',()=>{
  assert.ok(stableSpeed(good));
  for (const bad of [{full:-0.00052},{full:0.00004},{extended:0.000001},{fast:0.000001},
    {preview:0},{check:0},{short:-0.001},{long:0},{full:NaN}])
    assert.ok(!stableSpeed({...good,...bad}));
});

test('check reference and nominate only after all horizons and later seeds pass',async()=>{
  const data={world:{units:{a:{id:'a',position:9,permanentItemUses:{}},b:{id:'b'}},
    equipment:{byUnit:{}}},stats:{a:{speed:210}},reference:{damage:1000,dps:{a:1,b:2}}};
  await assert.rejects(scout(data,async()=>({damage:1000,dps:{a:2,b:1}})),/mismatch/);
  const result=await scout(data,async(id,sec,n)=>{
    if (!id) return data.reference;
    return {damage:id==='b' && sec===30 && n===160?999:1001};
  });
  assert.deepEqual(result.picks.map(p=>p.id),['a']);
  assert.equal(result.picks[0].used,0);
});

test('different seed baselines must not reverse the sign of the later damage gain',async()=>{
  const data={world:{units:{a:{id:'a',position:9,permanentItemUses:{}}},
    equipment:{byUnit:{}}},stats:{a:{speed:210}},reference:{damage:1000,dps:{a:1}}};
  // 40 * 100 = 4000 extra damage in the prefix. The later 120 add -160 or +160.
  for (const [base,delta,keep] of [[900,24,false],[1100,26,true]]) {
    const result=await scout(data,async(id,seconds,n)=>{
      if (seconds===30 && n===160) return {damage:base+(id?delta:0)};
      return id?{damage:1100}:data.reference;
    });
    assert.equal(result.picks.length,Number(keep));
  }
  for (const seconds of [10,60]) {
    const result=await scout(data,async(id,h,n)=>{
      if (h===seconds && n===160) return {damage:id?914:900};
      return id?{damage:1100}:data.reference;
    });
    assert.equal(result.picks.length,0);
  }
  // Observed 10s one-bottle comparison, 163 units. Only the 10s horizon is under test.
  const result=await scout(data,async(id,h,n)=>{
    if (h!==10) return id?{damage:1100}:data.reference;
    if (n===24) return {damage:339825227+(id?433082:0)};
    return {damage:354187424+(id?66280:0)};
  });
  assert.equal(result.picks.length,1);
});

test('fresh off-list hints only nominate one bottle and expire on slot, position, speed or dose change',()=>{
  const hint={id:'x',position:4,speed:210,used:0,worn:{weapon:'w'}};
  const report={time:new Date(1000).toISOString(),picks:[hint]};
  const s={positions:{x:4},worn:{x:{weapon:'w'}}};
  assert.deepEqual(currentHints(report,s,2000),[hint]);
  for (const change of [{positions:{x:5}},{worn:{x:{weapon:'new'}}}])
    assert.deepEqual(currentHints(report,{...s,...change},2000),[]);
  assert.deepEqual(currentHints(report,s,901000),[]);
  const units=Array.from('abcdex',(id,i)=>({id,name:id,pos:id==='x'?4:0,dps:100-i,
    uses:{speed_up:0},base:{speed:210}}));
  const picks=hints=>previewPlans(units,1,'speed_up',hints).map(p=>[p.id,p.amount]);
  assert.deepEqual(picks([hint]),[['x',1]]);
  for (const change of [{used:1},{position:5},{speed:211},{id:'unknown'}])
    assert.deepEqual(picks([{...hint,...change}]),picks([]));
  assert.equal(picks([]).length,5);
});

test('never start a scout at a busy screen, near settlement, or while the player controls the game',async()=>{
  const s={view:'home',phase:'battle',mode:'normal',battleLeft:8,fever:{},items:{speed_up:1}};
  let calls=0;
  const api={capture:async()=>{calls++;return null;}};
  for (const change of [{paused:true},{focused:true},{phase:'result'},{battleLeft:3},{view:'other'},
    {mode:'challenge'},{items:{}},{skillActive:true},{fever:{running:true}}])
    await new SpeedScout().start(api,{...s,...change},1);
  assert.equal(calls,0);
  const worker=new SpeedScout();
  await worker.start(api,s,1);
  await worker.start(api,s,2);
  assert.equal(calls,1);
});
