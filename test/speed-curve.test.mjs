import {test} from 'node:test';
import assert from 'node:assert/strict';
import {nominateSpeed,speedCurve,speedAuditFailure} from '../speed-curve.mjs';
import {matchesSpeedProof,speedBatchReady} from '../speed-batch.mjs';
import {batchBlocks} from '../speed-review.mjs';
import {speedVariant} from '../replay-worker.mjs';

const snapshot={reference:{damage:1000,dps:{a:33}},world:{
  itemInventory:{speed_up:4},units:{a:{id:'a',name:'A'},b:{id:'b',name:'B'}}},stats:{a:{speed:200}}};

test('compare dose sizes against the same control and check independent samples only for stable amounts',async()=>{
  const before=structuredClone(snapshot);
  const frames=[];
  const command=async({speedId,seconds,samples,amount,frames:check})=>{
    if (check) {
      frames.push(amount);
      const firstTen=Array(48).fill(amount===3?90:100);
      return {seedStart:160,firstTen,results:Array(48).fill(amount?320:300)};
    }
    if (!speedId) return snapshot.reference;
    const fail=amount===1 && seconds===10 || amount===2 && samples===160 && seconds===60;
    return {damage:fail?990:1000+amount*10};
  };
  const {rows}=await speedCurve(snapshot,['A'],4,command);
  assert.deepEqual(frames,[undefined,3,4]);
  assert.deepEqual(rows.map(r=>r.passesFrames),[undefined,undefined,false,true]);
  assert.equal(rows[1].deltas.extended,-10);
  assert.equal(rows[3].gains.full,0.04);
  assert.equal(speedVariant(snapshot,'a',4).stats.a.speed,204);
  assert.deepEqual(snapshot,before);
});

test('refuse missing stock, invalid amounts, an ambiguous roster or an unmatched baseline',async()=>{
  for (const n of [0,-1,1.5,5,NaN,Infinity]) {
    assert.throws(()=>speedVariant(snapshot,'a',n));
    await assert.rejects(speedCurve(snapshot,['A'],n),/dose/);
  }
  for (const names of [[],['A','A'],['C']])
    await assert.rejects(speedCurve(snapshot,names,1),/distinct|ambiguous/);
  await assert.rejects(speedCurve(snapshot,['A'],1,async()=>({damage:1000,dps:{a:34}})),/mismatch/);
});

test('screening prunes only doses that the complete curve would disqualify',async()=>{
  const data={...snapshot,world:{...snapshot.world,itemInventory:{speed_up:8}}};
  const run=async screen=>{
    const visits=[];
    const report=await speedCurve(data,['A'],8,async ({amount,seconds,samples,frames})=>{
      if (frames) {
        const damage=Array(48).fill(amount?105:100);
        return {seedStart:160,firstTen:damage,results:damage};
      }
      if (!amount) return snapshot.reference;
      visits.push(amount);
      const index=['30/8','30/40','10/24','60/24','10/160','30/160','60/160'].indexOf(seconds+'/'+samples);
      // Positive full averages can still be below the prefix contribution.
      return {damage:amount===index+1 ? (index<4?990:1001) : 1010};
    },{screen});
    return {visits,rows:report.rows};
  };
  const all=await run(false),filtered=await run(true);
  assert.equal(all.visits.length,56);
  assert.equal(filtered.visits.length,35);
  assert.deepEqual(filtered.rows.map(r=>r.failedAt),['preview','check','short','long','fast','full','extended',undefined]);
  assert.deepEqual(filtered.rows.filter(r=>r.passesFrames),all.rows.filter(r=>r.passesFrames));
  assert.equal(filtered.rows.at(-1).passesFrames,true);
});

test('reject a frame comparison from the wrong seed group',async()=>{
  for(const wrong of [false,true]) {
    await assert.rejects(speedCurve(snapshot,['A'],1,async ({speedId,frames})=>frames
      ? {seedStart:!!speedId===wrong?159:160} : speedId ? {damage:1100} : snapshot.reference),/seeds/);
  }
});

test('audit only the selected speed doses with a verified second sample range',async()=>{
  const seen=[];
  const send=async({frames,samples,seedStart,speedId,amount})=>{
    if (!frames) return speedId?{damage:1010}:snapshot.reference;
    assert.equal(seedStart,17200);
    assert.equal(samples,160);
    seen.push(amount);
    const hits=Array(samples).fill(amount===4?105:100);
    return {seedStart,firstTen:hits,results:hits};
  };
  const settings={seedStart:17200,screen:true};
  const {rows}=await speedCurve(snapshot,['A'],[2,4],send,settings);
  assert.deepEqual(seen,[undefined,2,4]);
  assert.equal(rows[0].failedAt,'firstTen-split');
  assert.equal(rows[1].passesFrames,true);
  for (const doses of [[],[2,2],[1,5],[1.5]])
    await assert.rejects(speedCurve(snapshot,['A'],doses,send,settings),/dose/);
  for (const seedStart of [155,255,256.5,Number.MAX_SAFE_INTEGER])
    await assert.rejects(speedCurve(snapshot,['A'],[2],send,{seedStart}),/seed/);
});

test('screen both horizons for stability, paired wins and uncertainty',()=>{
  const good={samples:160,wins:101,gain:0.02293,standardError:0.00608,halves:[0.0098,0.03607]};
  for (const key of ['firstTen','full']) {
    for (const [patch,why] of [[{samples:96},'incomplete'],[{halves:[0,0.01]},'split'],
      [{wins:80},'wins'],[{gain:0.01330,standardError:0.00683},'uncertain']])
      assert.equal(speedAuditFailure({firstTen:good,full:good,[key]:{...good,...patch}}),key+'-'+why);
  }
  assert.equal(speedAuditFailure({firstTen:good,full:good}),undefined);
});

test('a nomination binds two completed audits to the original capture, checking inventory and expiry',async()=>{
  const now=Date.now();
  const data={...structuredClone(snapshot),time:new Date(now).toISOString(),epoch:8,formation:'1:water'};
  data.world={pinboard:{revision:2},stars:{revision:3},units:{a:{name:'A',id:'a',element:'water',position:1,permanentItemUses:{speed_up:1}}},
    itemInventory:{speed_up:8},equipment:{byUnit:{}}};
  const send=async ({frames,samples,seedStart,speedId})=>{
    if (!frames) return speedId?{damage:1030}:snapshot.reference;
    const hits=Array(samples).fill(speedId?103:100);
    return {seedStart,firstTen:hits,results:hits};
  };
  const audits=await Promise.all([800,960].map(seedStart=>speedCurve(data,['A'],[4],send,{screen:true,seedStart})));
  const p=nominateSpeed(data,audits,now+100);
  assert.equal(p.captured,now);
  assert.equal(p.amount,4);
  assert.equal(p.used,1);
  assert.deepEqual(p.native,{10:.03,30:.03,60:.03});
  assert.equal(nominateSpeed(data,audits,now+900000),undefined);
  assert.equal(nominateSpeed({...data,formation:'2:water'},audits,now),undefined);
  assert.equal(nominateSpeed(data,[audits[0],audits[0]],now),undefined);
  assert.equal(nominateSpeed(data,[audits[0],{...audits[1],time:'newer'}],now),undefined);
  data.world.itemInventory.speed_up=4;
  assert.deepEqual(nominateSpeed(data,audits,now),p);
  data.world.itemInventory.speed_up=3;
  assert.equal(nominateSpeed(data,audits,now),undefined);
});

test('send the trial with its control and stop both before starting the next stage',async()=>{
  const calls=[];
  const gate=Promise.withResolvers();
  const send=async ({speedId,seconds,samples})=>{
    calls.push([speedId,seconds,samples]);
    if (!speedId && samples===8) await gate.promise;
    return speedId?{damage:999}:snapshot.reference;
  };
  const report=speedCurve(snapshot,['A'],[2],send,{screen:true});
  await new Promise(resolve=>setImmediate(resolve));
  const before=calls.slice();
  gate.resolve();
  assert.equal((await report).rows[0].failedAt,'preview');
  assert.deepEqual(before,[[undefined,30,40],[undefined,30,8],['a',30,8]]);
  assert.deepEqual(calls,before);
});

test('overlap long comparisons only after strong screens and preserve the first failed gate',async()=>{
  for(const [amount,gain,expected] of [[24,30,6],[19,30,2],[24,10,2]]) {
    const data={...snapshot,world:{...snapshot.world,itemInventory:{speed_up:24}}};
    const gate=Promise.withResolvers();
    const calls=[];
    const task=speedCurve(data,['A'],[amount],async ({seconds,samples,speedId,frames})=>{
      assert.ok(!frames);
      if(samples===160) {
        calls.push([seconds,!!speedId]);
        await gate.promise;
        return speedId?{damage:950}:snapshot.reference;
      }
      return speedId?{damage:1000+gain}:snapshot.reference;
    },{screen:true,seedStart:320});
    await new Promise(resolve=>setImmediate(resolve));
    const launched=calls.length;
    gate.resolve();
    const {rows:[row]}=await task;
    assert.equal(launched,expected);
    assert.equal(row.failedAt,'fast');
    assert.equal(row.deltas.extended,undefined);
    assert.equal(row.holdout,undefined);
  }
});

test('only a full dominant speed stack with four precise paired horizons earns the smaller live floor',async()=>{
  const now=Date.now();
  const data={...structuredClone(snapshot),time:new Date(now).toISOString(),epoch:8,formation:'1:water'};
  data.stats.a.speed=5600;
  data.world={pinboard:{revision:2},stars:{revision:3},units:{a:{name:'A',id:'a',element:'water',position:1,
    permanentItemUses:{speed_up:1}}},itemInventory:{speed_up:39},equipment:{byUnit:{}}};
  const send=async ({frames,samples,seedStart,speedId})=>{
    if (!frames) return speedId?{damage:1007}:snapshot.reference;
    const hits=Array(samples).fill(speedId?1007:1000);
    return {seedStart,firstTen:hits,results:hits};
  };
  const audit=(d,amount,seedStart)=>speedCurve(d,['A'],[amount],send,{screen:true,seedStart,nomination:true});
  const reports=await Promise.all([800,960].map(seed=>audit(data,39,seed)));
  const proof=nominateSpeed(data,reports,now);
  assert.equal(proof.subPercent,true);
  assert.equal(batchBlocks({proof,reports})[0].failed,undefined);
  const state={epoch:8,formation:'1:water',collection:{revision:2,starRevision:3},worn:{a:{}},
    positions:{a:1},items:data.world.itemInventory};
  assert.equal(matchesSpeedProof(proof,state,now),true);
  for (const change of [p=>p.blocks[0].firstTen.wins=151,p=>p.blocks[1].full.halves[0]=.004,
    p=>p.blocks[1].firstTen.standardError=.0011,p=>p.blocks[0].full.gain=.0049,
    p=>p.native[30]=.0049,p=>p.amount=38,p=>p.subPercent=false]) {
    const bad=structuredClone(proof);
    change(bad);
    assert.equal(matchesSpeedProof(bad,state,now),false);
  }
  const plan={speedProof:proof,item:'speed_up',id:'a',amount:39,used:1,share:.999,
    observedShare:.999,gain:7,screen:7,gainPercent:.7,horizons:{10:.007,60:.006}};
  assert.equal(speedBatchReady(plan),true);
  for (const patch of [{share:.98},{observedShare:.98},{gainPercent:.5},{horizons:{10:.004,60:.007}}])
    assert.equal(speedBatchReady({...plan,...patch}),false);
  for (const change of [d=>d.reference.dps.a=32,d=>d.world.itemInventory.speed_up=40,d=>d.stats.a.speed=1000]){
    const other=structuredClone(data);
    change(other);
    const simulate=async opt=>opt.speedId?send(opt):other.reference;
    const trial=await speedCurve(other,['A'],[39],simulate,{screen:true,seedStart:800,nomination:true});
    assert.match(trial.rows[0].failedAt,/below-1pct$/);
  }
  reports[1].rows[0].failedAt='firstTen-margin';
  assert.equal(nominateSpeed(data,reports,now),undefined);
  const blocks=batchBlocks({reports});
  assert.equal(blocks[1].audit,'firstTen-margin');
  assert.ok(blocks.every(b=>b.failed==='fast-below-1pct' && b.gain===.007));
});

test('overlap full-stack speed horizons only after the decisive short and prefix screens',async()=>{
  const data=structuredClone(snapshot);
  data.stats.a.speed=8500;
  data.world.itemInventory.speed_up=52;
  for(const [fast,long,check,expected] of [
    [6,6,6,[60,60,30,30]], [5.4,6,6,[30,30]], [6,4,6,[30,30]], [6,6,4,[30,30]], [4,6,6,[]]
  ]) {
    const gate=Promise.withResolvers(),calls=[];
    const task=speedCurve(data,['A'],[52],async ({seconds,samples,speedId,frames})=>{
      assert.ok(!frames);
      if (samples===160 && seconds!==10) {
        calls.push(seconds);
        await gate.promise;
        return speedId ? {damage:990} : snapshot.reference;
      }
      const gain=seconds===60?long:seconds===30?check:fast;
      return speedId?{damage:1000+gain}:snapshot.reference;
    },{screen:true,seedStart:480,nomination:true});
    await new Promise(resolve=>setImmediate(resolve));
    const launched=calls.slice();
    gate.resolve();
    const {rows:[r]}=await task;
    assert.deepEqual(launched,expected);
    assert.equal(r.failedAt,fast<5?'fast-below-1pct':'full');
    assert.equal(r.deltas.extended,undefined);
    assert.equal(r.holdout,undefined);
  }
});
