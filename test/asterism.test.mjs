import test from 'node:test';
import assert from 'node:assert/strict';
import {Asterism,affordable,lightOnce,lightWindow,priceLight,confirmPanels} from '../asterism.mjs';

const row={id:'id',name:'unit',rare:4,level:999,lights:'',lit:0,mana:237740.36,size:9,cost:100000,complete:false};
const guard={epoch:1,formation:'f',equipped:'e',progress:'p',favoriteTimes:{},levels:1234};
const at=Date.now();
const reference={damage:30,dps:{id:1}};
const ready=()=>({...guard,summit:[{...row}],paused:false,focused:false,view:'home',mode:'normal',
  phase:'result',resultLeft:9,endTick:4,invites:[],waiting:[],fever:{charge:0}});
const off=()=>false;

test('validate each rarity, the rounded last price and full level',()=>{
  for (let rare=1;rare<=5;rare++) assert.ok(affordable({...row,rare,size:5+rare}));
  for (const bad of [{rare:0},{size:10},{level:998},{complete:true},{lit:1},{lights:'?'},
      {mana:99999},{mana:Infinity},{cost:99999},{lights:'a',lit:1}])
    assert.equal(affordable({...row,...bad}),false);
  assert.ok(affordable({...row,rare:1,size:6,lit:5,lights:'casch',mana:2e7,cost:6570000}));
});

test('a fresh control and a meaningful unanimous win are needed for an irreversible light',async()=>{
  const trial=async f=>priceLight(async q=>q.samples===24?reference:
    {damage:f(q.seconds,q.light?.lights)},row,reference);
  const win=await trial((s,k)=>k==='s'?400:300);
  assert.equal(win.letter,'s');
  assert.deepEqual(win.trials.map(t=>t.seconds),[10,30,60]);
  for (const f of [(s,k)=>k===(s===10?'s':'c')?400:300,(s,k)=>k?400:300,
      (s,k)=>k==='c'?1e18+128:1e18,(s,k)=>k?200:300])
    assert.equal((await trial(f)).letter,null);
  await assert.rejects(priceLight(async()=>({...reference,dps:{id:2}}),row,reference),/mismatch/);
});

function live() {
  const calls=[],s=ready(),unit={...row,constellation:999},state={units:{id:unit},asterism:{version:1,units:{},rise:[]}};
  const native={
    asterismView:()=>({...s.summit[0],mana:unit.mana}),
    lightStar:(world,u,path)=>{
      calls.push(path);
      u.mana-=100000;
      Object.assign(s.summit[0],{lights:'c',lit:1,mana:u.mana,cost:1330000});
      return {index:0,path,complete:false};
    },
    applyActiveBuffs:()=>calls.push('refresh'),markCollectionStatsDirty:()=>calls.push('dirty'),
    refreshCollectionReach:()=>calls.push('reach'),saveGame:async()=>{calls.push('save');return true}
  };
  const fn=Function('return ('+lightOnce.toString()+')')();
  const run=(req={row,guard,letter:'c',at,tick:4})=>fn.call({snapshot:()=>s},state,native,req,affordable,lightWindow);
  return {calls,run,s,unit,native,state};
}

test('charge once through the native callback, reject a replay or a changed receipt',async()=>{
  const q=live();
  const receipt=await q.run();
  assert.ok(receipt.verified);
  assert.equal(q.unit.mana,row.mana-row.cost);
  assert.deepEqual(q.calls,['critMult','refresh','dirty','reach','save']);
  assert.equal(await q.run(),null);
  assert.equal(q.calls.length,5);
  for(const mode of ['save','balance']) {
    const x=live();
    x.native.saveGame=async()=>{if(mode==='balance') x.unit.mana++;return mode!=='save'};
    assert.equal((await x.run()).verified,false);
  }
});

test('recheck current choice, identity, price, focus and tick immediately before lighting',async()=>{
  for(const change of [q=>q.s.focused=true,q=>q.s.paused=true,q=>q.s.epoch++,q=>q.s.endTick++,
      q=>q.s.levels++,q=>q.s.progress='new',q=>q.s.view='detail',q=>q.s.fever.running=true,
      q=>q.s.resultLeft=4,q=>q.s.summit[0].lights='h',q=>q.unit.constellation--,
      q=>q.unit.mana--,q=>q.state.asterism.version++,q=>q.native.asterismView=()=>({...row,cost:1})]) {
    const q=live();
    change(q);
    assert.equal(await q.run(),null);
    assert.deepEqual(q.calls,[]);
  }
});

function session(saved={}) {
  const q=live(),states=[],events=[];
  const tracker=new Asterism(saved,v=>states.push(structuredClone(v)),async()=>({letter:'c',trials:[]}),async()=>1);
  const api={
    read:async()=>structuredClone(q.s),
    capture:async()=>({world:q.state}),
    simulate:async()=>({epoch:1,damage:30,units:[{id:'id',dps:1}]}),
    light:async r=>{assert.equal(states.at(-1).pending.letter,'c');return q.run(r)}
  };
  const poll=async(battle,spend=true)=>{
    q.s.phase=battle?'battle':'result';
    q.s.battleLeft=9;
    return tracker.poll(api,structuredClone(q.s),Date.now(),e=>events.push(e),off,spend);
  };
  return {...q,tracker,api,states,events,poll};
}

test('price during observations, commit afterward, preserve a manual change across restart',async()=>{
  const q=session();
  await q.poll(true,false);
  assert.ok(q.tracker.job);
  await q.poll(false,false);
  assert.deepEqual(q.calls,[]);
  await q.poll(false);
  assert.ok(q.events.at(-1).verified);
  assert.equal(q.states.at(-1).units.id.lights,'c');
  const again=session(q.states.at(-1));
  Object.assign(again.s.summit[0],{lights:'h',lit:1,cost:1330000,mana:2e6});
  await again.poll(true);
  assert.ok(again.states.at(-1).units.id.manual);
  assert.equal(again.tracker.job,undefined);
  const manual=session();
  Object.assign(manual.s.summit[0],again.s.summit[0]);
  await manual.poll(true);
  assert.ok(manual.states.at(-1).units.id.manual);
});

test('takeover discards an appraisal and a lost write reply blocks retries including after restart',async()=>{
  for(const patch of [{paused:true},{epoch:3},{progress:'new'},{equipped:'new'}]) {
    const q=session();
    await q.poll(true);
    Object.assign(q.s,patch);
    await q.poll(false);
    assert.deepEqual(q.calls,[]);
    assert.equal(q.tracker.job,undefined);
  }
  const q=session();
  await q.poll(true);
  q.api.light=async()=>{throw Error('lost response')};
  await assert.rejects(q.poll(false),/lost response/);
  const pending=q.states.at(-1);
  assert.equal(pending.pending.id,'id');
  const restart=session(pending);
  await restart.poll(true);
  assert.equal(restart.tracker.job,undefined);
});

test('new levels and favorite minutes require a same-settlement confirmation and a fresh exact guard',async()=>{
  for (const mode of ['valid','runner','control','tick','time','manual','takeover']) {
    const q=session();
    await q.poll(true);
    q.s.levels+=3;
    q.s.favoriteTimes={u:60};
    q.s.endTick++;
    q.tracker.confirm=async(api,s,r,k)=>{
      assert.equal(s.levels,q.s.levels);
      if (mode==='tick') q.s.endTick++;
      if (mode==='time') q.s.favoriteTimes.u++;
      if (mode==='manual') q.s.summit[0].lights='s';
      if (mode==='takeover') q.s.focused=true;
      return confirmPanels(async p=>{
        if (!p.light) return mode==='control'?{damage:30,dps:{id:2}}:reference;
        return {damage:p.light.lights===(mode==='runner'?'h':'c')?60:45};
      },r,k,reference);
    };
    await q.poll(false);
    if(mode==='valid') assert.ok(q.events.at(-1).verified);
    else {
      assert.deepEqual(q.calls,[]);
      assert.equal(q.states.length,0);
    }
  }
});
