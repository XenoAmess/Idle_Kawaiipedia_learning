import test from 'node:test';
import assert from 'node:assert/strict';
import { auditGearFrames,compareGear,gearOptions,compareGearFrames } from '../gear-scout.mjs';
import { pairedDamage } from '../rounds.mjs';

function data() {
  const item={ownerUnitId:'a',slot:'jewel',quality:5,instanceId:'old'};
  const owner={equipped:{jewel:'old'},items:[item]};
  const world={units:{a:{id:'a',name:'Test',constellation:1}},equipment:{byUnit:{a:owner}}};
  const pool={a:[{...item,instanceId:'new'}]};
  return {world,pool,reference:{damage:1000,dps:{a:50}}};
}

test('frame check rejects mismatched, locked or ambiguous item references before replay',async()=>{
  const s=data();
  const run=()=>compareGearFrames(null,s,'Test','jewel','new');
  await assert.rejects(compareGearFrames(null,s,'Test','weapon','new'),/replacement/);
  s.pool.a[0].locked=true;
  await assert.rejects(run(),/replacement/);
  s.pool.a[0].locked=false;
  s.pool.a.push({...s.pool.a[0]});
  await assert.rejects(run(),/replacement/);
});

test('an extended gear audit matches two fresh blocks by seed and rejects partial controls',async()=>{
  const s=data(),seen=[];
  const run=mode=>auditGearFrames(s,'Test','jewel','new',async (snapshot,work)=>work(async request=>{
    if (!request.frames) return mode==='stale' ? {...snapshot.reference,damage:100} : snapshot.reference;
    const {gear,seedStart,samples}=request;
    seen.push([gear?.to,seedStart,samples]);
    const firstTen=Array(samples).fill(gear ? (seedStart===320?12:8) : 10);
    const results=Array(samples).fill(gear?33:30);
    if (gear && mode==='partial') firstTen.pop();
    const wrong=mode===(gear?'candidate':'control') || mode==='repeat' && seedStart===416;
    return {firstTen,results,seedStart:wrong?seedStart-96:seedStart};
  }));
  await assert.rejects(run('stale'),/control mismatch/);
  const result=await run('complete');
  assert.deepEqual(seen,[[undefined,320,96],['new',320,96],[undefined,416,96],['new',416,96]]);
  assert.deepEqual(result.firstTen.halves,[0.2,-0.2]);
  assert.equal(result.firstTen.samples,192);
  assert.equal(result.full.gain,0.1);
  await assert.rejects(run('partial'),/Incomplete/);
  for (const mode of ['control','candidate','repeat']) await assert.rejects(run(mode),/seeds/);
});

test('paired estimates preserve ties, disjoint halves and variability in damage differences',()=>{
  const a=[10,10,30,30];
  const report=pairedDamage(a,[12,12,28,30]);
  assert.deepEqual(report.halves,[0.2,-1/30]);
  assert.deepEqual(report.mean,[20,21]);
  assert.equal(report.gain,0.025);
  assert.equal(report.wins,2);
  assert.ok(Math.abs(report.standardError-Math.sqrt(11/12)/20)<1e-12);
  assert.equal(pairedDamage(a,[11,11,31,31]).standardError,0);
  for (const b of [[1,2],[],[1,2,3,NaN],[1,2,3,0]])
    assert.throws(()=>pairedDamage(a,b),/matched/);
});

test('only same-owner and same-slot ordinary gear, excluding locked and legacy equipment',()=>{
  const s=data();
  assert.equal(gearOptions(s).length,1);
  assert.throws(()=>gearOptions({...s,pool:null}),/--gear/);
  for (const invalid of [{quality:6},{quality:4},{ownerUnitId:'b'},{locked:true},
    {legacy:true},{slot:'weapon'},{instanceId:'old'}]) {
    const c=structuredClone(s);
    Object.assign(c.pool.a[0],invalid);
    assert.deepEqual(gearOptions(c),[]);
  }
  const owner=s.world.equipment.byUnit.a;
  owner.items[0].quality=s.pool.a[0].quality=6;
  assert.equal(gearOptions(s)[0].quality,6);
  owner.pending={jewel:'new'};
  assert.deepEqual(gearOptions(s),[]);
  owner.pending=null;
  owner.items[0].quality=s.pool.a[0].quality=7;
  assert.deepEqual(gearOptions(s),[]);
  owner.items[0].quality=s.pool.a[0].quality=6;
  owner.items[0].locked=true;
  assert.deepEqual(gearOptions(s),[]);
});

test('independent later seeds and short/long runs can veto a strong team mean',async()=>{
  const s=data(),before=structuredClone(s);
  await assert.rejects(compareGear(s,async()=>({damage:1000,dps:{a:51}})),/mismatch/);
  for (const weak of ['short','long','late','none']) {
    const r=await compareGear(s,async(snapshot,h,n)=>{
      if (snapshot===s) return s.reference;
      const owner=snapshot.world.equipment.byUnit.a;
      assert.equal(owner.equipped.jewel,'new');
      assert.equal(owner.items[0].instanceId,'new');
      if (weak==='short' && h===10 && n===80) return {damage:1049};
      if (weak==='long' && h===60) return {damage:995};
      if (weak==='late' && h===30 && n===80) return {damage:1140};
      return {damage:1070};
    });
    assert.equal(r.results[0].qualifies,weak==='none');
    assert.deepEqual(s,before);
  }
});

test('a strong short candidate survives a low rank in the first 30s screen',async()=>{
  const s=data();
  for (let i=0;i<24;i++) s.pool.a.push({...s.pool.a[0],instanceId:'other'+i});
  const report=await compareGear(s,async(snapshot,h,n)=>{
    if (snapshot===s) return s.reference;
    const candidate=snapshot.world.equipment.byUnit.a.equipped.jewel==='new';
    return {damage:candidate ? (n===8 && h===30 ? 999 : 1100) : 1001};
  });
  assert.equal(report.screened,25);
  assert.equal(report.results[0].change.to,'new');
  assert.ok(report.results[0].qualifies);
});
