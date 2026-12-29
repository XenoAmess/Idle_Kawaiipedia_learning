import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewSolo} from '../solo-chance.mjs';
import {trainingReady} from '../raid-plan.mjs';
import {trainingBattle,trainingGate,chooseMembers,compareTraining,reliableStep} from '../raid-training.mjs';

function fixture() {
  const ids=['a','b','c','d','e'];
  const units=Object.fromEntries(ids.map((id,position)=>[id,{id,name:id,position,
    constellation:5,favoriteSeconds:0,permanentItemUses:{speed_up:0,crit_mult_up:0}}]));
  const byUnit=Object.fromEntries(ids.slice(0,3).map(id=>[id,{best:10,equipped:12}]));
  const world={units,satellite:{raid:{best:2},byUnit}};
  const stats=Object.fromEntries(ids.map(id=>[id,{speed:50,critMult:3}]));
  const snapshot={world,stats,rows:[],reference:{damage:300120,dps:{a:10000,b:1,c:1,d:1,e:1}}};
  const hit=(w,u,stats)=>{
    if (u.id==='a') return 5000;
    if (u.id==='d') return stats.speed>50?150:95;
    return w.satellite.byUnit.e?.best===9 && stats.critMult>=4.5?120:90;
  };
  const angels=Array.from({length:13},(_,i)=>({total:(i+1)*10,order:i+1,members:5,rematch:i>=10}));
  const engine={
    satelliteDefinition:()=>({angels,base:10,duration:20}),
    raidMemberIds:s=>Object.keys(s.byUnit).filter(k=>s.byUnit[k].best===10),
    isAngelUnit:()=>false,raidStageLimit:()=>3,seededRandom:x=>x,soloReach:hit,
    satelliteProgress:d=>({defeated:Math.min(10,Math.floor(d/10))}),
    soloFight:(w,u,stats,seed,opts)=>opts.step===.05?hit(w,u,stats):0,
    commitSatelliteResult(w,id,damage){
      const best=this.satelliteProgress(damage).defeated;
      return w.satellite.byUnit[id]={best,equipped:best===10?12:best,qualified:best===10};
    },
    commitRaidResult(w){
      w.satellite.byUnit.a.equipped=13;
      return w.satellite.raid={best:3};
    },
    estimateDpsByUnit:(w,h,opts,{getBaseStats})=>{
      const s=getBaseStats(w.units.a);
      return new Map(ids.map(id=>[id,id==='a'?10000+(w.satellite.raid.best-2)*300+
        (s.speed-50)+50*(s.critMult-3):1]));
    }
  };
  return {engine,snapshot};
}

test('a complete failed frame qualification can reprice remaining training within the same budget',async()=>{
  const {snapshot,engine}=fixture();
  const {world,stats}=snapshot;
  world.satellite.byUnit.e={best:9,equipped:9};
  world.units.e.permanentItemUses.crit_mult_up=110;
  stats.e.critMult=4.1;
  world.units.d.permanentItemUses.speed_up=1;
  stats.d.speed=51;
  const reach=engine.soloReach;
  engine.soloReach=(w,u,s)=>u.id==='e'?120:reach(w,u,s);
  const route={kind:'qualify',won:2,need:5,members:['a','b','c'],contenders:['d','e']};
  const path={id:'d',best:0,tier:10,predicted:150,route};
  const check=()=>reviewSolo(engine,{snapshot,path,watch:[],samples:24});
  const before=structuredClone(snapshot);
  const failed=await check();
  assert.equal(failed.qualification.accepted,false);
  assert.equal(failed.training.mult,40);
  assert.equal(failed.training.speed,0);
  assert.deepEqual(snapshot,before);
  path.predicted++;
  const stale=await check();
  assert.equal(stale.qualification,undefined);
  assert.equal(stale.training,undefined);
  path.predicted--;
  engine.soloFight=engine.soloReach;
  const pass=await check();
  assert.equal(pass.qualification.accepted,true);
  assert.equal(pass.training,undefined);
});

test('training uses detached native promotions and compares identical stock on the leader',async()=>{
  const {engine,snapshot}=fixture(),before=structuredClone(snapshot);
  const p=await compareTraining(engine,snapshot);
  assert.deepEqual(snapshot,before);
  assert.equal(p.speed,1);
  assert.equal(p.mult,150);
  assert.deepEqual(p.picks.map(x=>[x.id,!!x.prep]),[['d',false],['e',true]]);
  assert.equal(p.gain,(10004+300)/(10004+76)-1);
  assert.ok(p.upgraded>p.alternative && p.alternative>p.base);
  snapshot.world.satellite.byUnit.e={best:9,equipped:8};
  assert.equal(await compareTraining(engine,snapshot),undefined);
  snapshot.world.satellite.byUnit.e.equipped=9;
  assert.equal((await compareTraining(engine,snapshot)).picks[1].prep,undefined);
  snapshot.world.units.e.permanentItemUses.crit_mult_up=54;
  snapshot.stats.e.critMult=3.54;
  assert.equal((await compareTraining(engine,snapshot)).mult,96);
  snapshot.reference.damage++;
  await assert.rejects(compareTraining(engine,snapshot),/control mismatch/);
});

test('decline a weak half, an unfilled party or a plan that exceeds the preparation budget',()=>{
  const gate={members:['a','b','c'],need:5};
  const check={n:2048,hits:[922,1024],native:100};
  const pick={id:'d',check,speed:1,mult:0};
  assert.equal(reliableStep(check),true);
  for(const change of [{hits:[1024,921]},{n:512},{hits:[1025,1024]}])
    assert.equal(reliableStep({...check,...change}),false);
  const choice=chooseMembers(gate,[pick,{...pick,id:'e'},{...pick,id:'f',speed:0,mult:50}]);
  assert.deepEqual(choice.picks.map(p=>p.id),['d','f']);
  for(const list of [[pick],[pick,pick],[pick,{...pick,id:'e'}],[pick,{...pick,id:'e',speed:0,mult:151}]])
    assert.equal(chooseMembers(gate,list),undefined);
});

test('training is limited to the live five-person gate and respects a manual leader loadout',()=>{
  const {engine,snapshot:s}=fixture();
  assert.equal(trainingGate(s,engine).need,5);
  s.world.satellite.byUnit.a.equipped=10;
  assert.equal(trainingGate(s,engine),undefined);
  s.world.satellite.byUnit.a.equipped=12;
  s.world.satellite.raid.best=3;
  assert.equal(trainingGate(s,engine),undefined);
});

test('launch the actual prerequisite only after fresh party, estimate, and worn tier checks',async()=>{
  const {engine,snapshot}=fixture(),p=trainingBattle(await compareTraining(engine,snapshot),56,1000);
  const world=snapshot.world,angel=n=>({...engine.satelliteDefinition().angels[n-1],unitId:'angel-'+n});
  const price=id=>engine.soloReach(world,world.units[id],snapshot.stats[id]);
  assert.equal(p.id,'e');
  assert.equal(trainingReady(p,world,angel,price),true);
  for (const diff of [{best:1},{tier:10},{prep:{...p.prep,hits:[921,1024]}}])
    assert.equal(trainingReady({...p,...diff},world,angel,price),false);
  assert.equal(trainingReady(p,world,angel,id=>id==='e'?89:5000),false);
  world.satellite.byUnit.a.equipped=11;
  assert.equal(trainingReady(p,world,angel,price),false);
  world.satellite.byUnit.a.equipped=12;
  world.satellite.byUnit.d={best:10,equipped:12};
  assert.equal(trainingReady(p,world,angel,price),false);
});

test('charge a correction only if the first hit can settle in every sampled signature phase',async()=>{
  const {engine,snapshot}=fixture();
  const {world,stats}=snapshot;
  world.units.d.permanentItemUses.speed_up=1;
  stats.d.speed=51;
  world.units.e.permanentItemUses.crit_mult_up=150;
  stats.e.critMult=4.5;
  world.satellite.byUnit.d={best:9,equipped:9,bestDamage:93,attempts:1};
  world.satellite.byUnit.e={best:9,equipped:9};
  engine.getEquipmentModifiers=()=>({weaponSignature:{kind:'glass',seconds:5}});
  engine.soloFight=(w,u,s,seed,opts)=>{
    if(u.id!=='d')return engine.soloReach(w,u,s);
    const hit=opts.startMs+Math.ceil(20000/s.speed)*50;
    return Math.floor(hit/5000)<Math.floor((opts.startMs+20000)/5000)?150:93;
  };
  const r=await compareTraining(engine,snapshot);
  assert.equal(r.speed,16);
  assert.equal(r.mult,0);
  assert.deepEqual(r.picks.find(q=>q.id==='d').check.hits,[1024,1024]);
  engine.getEquipmentModifiers=()=>({weaponSignature:{kind:'pair',seconds:5}});
  assert.equal(await compareTraining(engine,snapshot),undefined);
});

test('a compatible weapon can avoid a training dose only with full clears and positive personal output',async()=>{
  const {engine,snapshot}=fixture(),w=snapshot.world;
  const weapon=id=>({slot:'weapon',instanceId:id,quality:6,ownerUnitId:'d'});
  w.equipment={byUnit:{d:{equipped:{weapon:'old'},items:[weapon('old')]}}};
  snapshot.pool={d:[weapon('new')]};
  w.satellite.byUnit.d={best:9,equipped:9};
  w.satellite.byUnit.e={best:10,equipped:12};
  const better=w=>w.equipment.byUnit.d.equipped.weapon==='new';
  engine.soloFight=w=>better(w)?160:90;
  engine.soloReach=(w,u)=>u.id==='a'?5000:better(w)?160:150;
  const measure=engine.estimateDpsByUnit;
  engine.estimateDpsByUnit=(w,...args)=>measure(w,...args).set('d',better(w)?2:1);
  const path={id:'d',tier:10,best:9,predicted:150,
    route:{kind:'qualify',need:5,won:2,members:['a','b','c','e'],contenders:['d']}};
  const review=()=>reviewSolo(engine,{snapshot,path,samples:24,watch:[]});
  const report=await review();
  assert.equal(report.qualification.accepted,false);
  assert.deepEqual(report.gear.clears,[1024,1024]);
  assert.equal(report.gear.change.to,'new');
  assert.equal(report.training,undefined);
  assert.equal(better(w),false);
  engine.estimateDpsByUnit=measure;
  assert.equal((await review()).gear,undefined);
});

function seven() {
  const {engine,snapshot:s}=fixture(),w=s.world;
  const ids=['a','b','c','d','e','f','g'];
  for (const id of ['f','g']) {
    w.units[id]={...w.units.d,id,name:id,permanentItemUses:{crit_rate_up:0,speed_up:0,crit_mult_up:0}};
    s.stats[id]={speed:50,critMult:3,critRate:48};
    if (id==='g') w.units[id].permanentItemUses.crit_rate_up=900;
  }
  w.satellite.raid.best=3;
  for (const id of ids.slice(0,5)) w.satellite.byUnit[id]={best:10,equipped:13};
  const angels=[...engine.satelliteDefinition().angels,{total:140,order:14,members:7,rematch:true}];
  engine.satelliteDefinition=()=>({angels,base:10,duration:20});
  engine.raidStageLimit=()=>4;
  engine.soloReach=(w,u,s)=>{
    if (u.id==='a') return 5000;
    if (!['f','g'].includes(u.id)) return 0;
    const enough=u.id==='f'?s.critMult>=5:s.critRate>=78 && s.critMult>=4;
    return w.satellite.byUnit[u.id]?.best===9 && enough?110:93;
  };
  engine.soloFight=engine.soloReach;
  engine.commitSatelliteResult=function(w,id,damage) {
    const best=this.satelliteProgress(damage).defeated;
    return w.satellite.byUnit[id]={best,equipped:best===10?13:best,qualified:best===10};
  };
  engine.commitRaidResult=w=>{
    w.satellite.byUnit.a.equipped=14;
    return w.satellite.raid={best:4};
  };
  const values=top=>ids.map(k=>[k,k==='a'?top:0]);
  engine.estimateDpsByUnit=(w,h,opts,{getBaseStats})=>
    new Map(values(10000+(w.satellite.raid.best-3)*300+50*(getBaseStats(w.units.a).critMult-3)));
  s.reference={damage:300000,dps:Object.fromEntries(values(10000))};
  s.rateCapped='a';
  return {s,w,engine,angel:n=>({...angels[n-1],unitId:'angel-'+n}),
    price:id=>engine.soloReach(w,w.units[id],s.stats[id])};
}

test('project a seven-member team but launch only the current unelevated solo',async()=>{
  const {s,w,engine,angel,price}=seven(),copy=structuredClone(s);
  const plan=await compareTraining(engine,s);
  assert.deepEqual(s,copy);
  assert.deepEqual([plan.need,plan.won,plan.rate,plan.mult,plan.speed],[7,3,1500,300,0]);
  assert.ok(plan.expected>=.01);
  const battle=trainingBattle(plan,7,123);
  assert.equal(battle.predicted,93);
  assert.equal(trainingReady(battle,w,angel,price),true);
  const bad=structuredClone(battle);
  bad.prep.hits[0]--;
  assert.equal(trainingReady(bad,w,angel,price),false);
  assert.equal(trainingReady(battle,w,n=>n===14?{...angel(n),members:8}:angel(n),price),false);
  w.satellite.byUnit.a.equipped=12;
  assert.equal(trainingReady(battle,w,angel,price),false);
  assert.equal(trainingGate(s,engine),undefined);
  w.satellite.byUnit.a.equipped=13;
  engine.commitSatelliteResult(w,battle.id,93);
  assert.equal(trainingReady(battle,w,angel,price),false);
  const next=trainingBattle(await compareTraining(engine,s),7,456);
  assert.notEqual(next.id,battle.id);
  engine.commitSatelliteResult(w,next.id,93);
  assert.equal(trainingBattle(await compareTraining(engine,s),7,789),undefined);
});

test('decline unsupported seventh-member plans, incomplete preparations and costly alternatives',async()=>{
  for (const edit of [
    ({s})=>delete s.rateCapped,({s})=>s.rateCapped='g',({s})=>s.stats.g.critRate=40,
    ({w})=>w.satellite.byUnit.g={best:8,equipped:7},
    ({w})=>w.units.g.permanentItemUses.crit_rate_up=2000,
    ({engine})=>engine.soloFight=(w,u,s,rand)=>rand==='preparation:24000'?0:engine.soloReach(w,u,s),
    ({engine})=>{
      const estimate=engine.estimateDpsByUnit;
      engine.estimateDpsByUnit=(...args)=>{
        const result=estimate(...args);
        if(result.get('a')===10150)result.set('a',10250);
        return result;
      };
    }
  ]) {
    const f=seven();
    edit(f);
    assert.equal(await compareTraining(f.engine,f.s),undefined);
  }
});

test('a failed second contender can finish a seven-member plan after both native estimates pass',async()=>{
  const {s,w,engine}=seven();
  for (const id of ['f','g']) {
    w.satellite.byUnit[id]={best:9,equipped:9};
    w.units[id].permanentItemUses.crit_mult_up=100;
    s.stats[id].critMult=4;
    s.reference.dps[id]=1;
  }
  w.units.g.permanentItemUses.crit_rate_up=2400;
  s.stats.g.critRate=78;
  s.reference.dps.a*=1000;
  s.reference.damage=s.reference.damage*1000+60;
  const measure=engine.estimateDpsByUnit,reach=engine.soloReach;
  engine.estimateDpsByUnit=(...args)=>{
    const result=measure(...args);
    return result.set('a',result.get('a')*1000).set('f',1).set('g',1);
  };
  engine.soloReach=(w,u,stats)=>u.id==='f'?103:reach(w,u,stats);
  const path={id:'g',tier:10,best:9,predicted:110,
    route:{kind:'qualify',need:7,won:3,members:['a','b','c','d','e'],contenders:['g','f']}};
  const check=()=>reviewSolo(engine,{snapshot:s,path,watch:[],samples:24});
  const failed=await check();
  assert.equal(failed.qualification.accepted,false);
  assert.deepEqual(failed.qualification.checks.map(c=>c.clears),[[256,256],[0,0]]);
  assert.equal(failed.training?.mult,100);
  assert.equal(failed.training.rate,0);
  assert.equal(failed.training.picks.find(q=>q.id==='f').mult,100);
  delete s.rateCapped;
  assert.equal((await check()).training,undefined);
  s.rateCapped='a';
  path.predicted++;
  assert.equal((await check()).training,undefined);
  path.predicted--;
  engine.soloFight=engine.soloReach;
  const passed=await check();
  assert.ok(passed.qualification.accepted);
  assert.equal(passed.training,undefined);
});

test('balance both worn allies by remaining packs, keeping partial uses across restarts',async()=>{
  const {s,w,engine}=seven();
  for (const id of ['f','g']) w.satellite.byUnit[id]={best:9,equipped:9};
  const spent={crit_rate_up:{g:350},crit_mult_up:{}};
  w.units.g.permanentItemUses.crit_rate_up=1400;
  s.stats.g.critRate=58;
  const old=engine.soloReach;
  engine.soloReach=engine.soloFight=(world,u,b)=>{
    if (u.id==='f' && b.critRate>=56 && b.critMult>=4.25) return 110;
    if (u.id==='g' && b.critMult>=4.75) return 110;
    return old(world,u,b);
  };
  const review=()=>compareTraining(engine,s,24,structuredClone(spent));
  const initial=await review();
  assert.equal(initial.rate,400);
  assert.equal(initial.mult,300);
  assert.deepEqual(initial.picks.map(q=>[q.id,q.rate,q.mult]),[['f',400,125],['g',0,175]]);
  for (const [rate,mult] of [[50,0],[100,0],[200,50],[350,125],[400,125]]) {
    spent.crit_rate_up.f=w.units.f.permanentItemUses.crit_rate_up=rate;
    w.units.f.permanentItemUses.crit_mult_up=mult;
    if (mult) spent.crit_mult_up.f=mult;
    s.stats.f.critRate=48+rate/50;
    s.stats.f.critMult=3+mult/100;
    const remaining=await review();
    assert.equal(remaining.rate,400-rate);
    assert.equal(remaining.mult,300-mult);
    assert.equal(remaining.picks.find(q=>q.id==='g').mult,175);
  }
  spent.crit_mult_up.f++;
  assert.equal(await review(),undefined);
  spent.crit_mult_up.f--;
  spent.crit_rate_up.outsider=1;
  assert.equal(await review(),undefined);
});
