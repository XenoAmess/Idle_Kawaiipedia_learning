import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {settledSupports,jointSupport} from '../support-combinations.mjs';
import {strongSwap} from '../formation-watch.mjs';
import {rowCheckNeeded,permitsRowReview} from '../gear-trial.mjs';

test('historical groups need an intact last known position, including later row corrections',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'supports-'));
  const write=(name,r)=>fs.writeFileSync(path.join(dir,name+'.json'),JSON.stringify(r));
  t.after(()=>{
    for (const name of ['formation-group.json','row-trial-3.json']) fs.rmSync(path.join(dir,name),{force:true});
    fs.rmdirSync(dir);
  });
  const units={a:{name:'A',position:7},b:{name:'B',position:0}};
  const group={time:new Date(1000),pairs:[[{id:'a',pos:0,name:'A'},{id:'b',pos:1,name:'B'}]],applied:1};
  write('formation-group',group);
  assert.deepEqual(settledSupports(units,dir),new Set(['b']));
  const row={after:[{id:'a',position:7}],apply:{verified:true,time:new Date(2000)}};
  write('row-trial-3',row);
  assert.deepEqual(settledSupports(units,dir),new Set(['a','b']));
  write('row-trial-3',{...row,pending:{}});
  assert.equal(settledSupports(units,dir).size,0);
  write('row-trial-3',row);
  write('formation-group',{...group,applied:0});
  assert.equal(settledSupports(units,dir).size,0);
});

test('rank the actual combined layout, retaining old rows and never adding separate gains',async()=>{
  const units=Object.fromEntries(Array.from({length:10},(_,i)=>[String(i),
    {id:String(i),position:i,element:'water',elementOptions:['water']}]));
  const m={world:{units},rows:[[0,{}],[1,{}]],reference:{damage:1000,dps:{a:1}}};
  const swap=(a,b)=>({names:[a,b],swaps:[[a,b]],positions:{[a]:+b,[b]:+a},elements:{},rows:2,
    gains:{'10s@160':.2,'30s@160':.2,'60s@160':.2}});
  const a=swap('0','1'),b=swap('2','3'),c=swap('4','5'),duplicate=swap('0','6');
  let gain=1500;
  const send=async({swaps,seconds,samples})=>{
    if (!swaps) return m.reference;
    if (swaps.length===1) return {damage:1200};
    const damage=swaps.length>2?1250:swaps[1][0]==='2'?gain:1100;
    return {damage:seconds===60 && samples===160 && gain===1600?1150:damage};
  };
  const nominate=(locked=[])=>jointSupport(m,[a],[b,c,duplicate],send,locked);
  const proposal=await nominate();
  assert.equal(proposal.joint,true);
  assert.deepEqual(proposal.swaps,[...a.swaps,...b.swaps]);
  assert.equal(proposal.gains['30s@160'],.5);
  assert.equal(await nominate(['2']),undefined);
  gain=1250;
  assert.equal(await nominate(),undefined);
  gain=1600;
  assert.equal(await nominate(),undefined);
});

test('joint moves require two independent matching reports and a reversal price on the entire layout',()=>{
  const before=['a','b','c','d'].map((id,position)=>({id,position,element:'wind'}));
  const after=before.map(u=>({...u,position:u.position^1}));
  const guard={epoch:4,formation:'rows',positions:{a:0,b:1,c:2,d:3}};
  const row=(at,seedStart)=>({time:new Date(at).toISOString(),before,after,guard,eligible:true,from:48,to:48,
    equipped:'kit',holdout:{samples:96,seedStart},
    native:[[30,40],[10,160],[30,160],[60,160]].map(([seconds,samples])=>({seconds,samples,gain:.3})),
    frames:[10,30].map(()=>({gain:.2,samples:96,standardError:.01,wins:94,halves:[.15,.22]}))});
  const pick={...row(1800001,700),confirmation:row(1700000,500)};
  assert.ok(strongSwap(pick));
  const horizon={samples:160,wins:130,standardError:.001,gain:.011,halves:[.011,.012]};
  const estimates=[10,30].map(seconds=>({seconds,current:1070,prior:1000,pass:true}));
  const trial={status:'active',at:1,until:3600000,samples:160,change:{unitId:'x',slot:'weapon',to:'b'},
    review:{at:1800000,renew:true,confirmed:true,samples:160,epoch:4,estimates},
    evidence:{eligible:true,native:[.015,.016,.015],blocks:[300,460].map(seedStart=>({
      seedStart,short:horizon,full:horizon}))}};
  const s={epoch:4,equipped:'kit',formation:'rows',worn:{x:{weapon:'b'}}},now=1810000;
  assert.equal(permitsRowReview(trial,s,pick,now),false);
  assert.equal(rowCheckNeeded(trial,s,pick,now),trial);
  trial.rowReview={at:now,pick:pick.time,renewedAt:1800000,epoch:4,estimates,samples:160,layout:JSON.stringify(after)};
  assert.ok(permitsRowReview(trial,s,pick,now));
  for (const mutate of [(t,q)=>q.confirmation.holdout.seedStart=680,
      (t,q)=>q.confirmation.guard.epoch++, (t,q)=>q.frames[1].gain=.015,(t,q)=>q.native[0].gain=.005,
      (t,q)=>q.before[0].id='x',(t,q)=>q.after[0].position=2,t=>delete t.rowReview.layout,
      t=>t.rowReview.layout='partial',t=>t.rowReview.estimates[0].pass=false]) {
    const [t,q]=structuredClone([trial,pick]);
    mutate(t,q);
    assert.equal(permitsRowReview(t,s,q,now),false);
  }
});

test('one strong exchange can gain support from smaller disjoint moves only after full layout comparisons',async()=>{
  const units=Object.fromEntries(Array.from({length:10},(_,i)=>[String(i),
    {id:String(i),position:i,element:'water',elementOptions:['water']}]));
  const m={world:{units},rows:[[0,{}],[1,{}]],reference:{damage:1000,dps:{a:1}}};
  const make=(a,b)=>({names:[a,b],swaps:[[a,b]],positions:{[a]:+b,[b]:+a},elements:{},rows:2,
    gains:{'10s@160':.096,'30s@160':.039,'60s@160':.026}});
  const main=make('0','1'),collision=make('8','1');
  const pool=[collision,make('2','3'),make('4','5'),make('6','7')];
  const price={0:1057,8:1055,2:1038,4:1030,6:1011},long={10:1269,30:1164,60:1061};
  let largest=0;
  const send=async({swaps,seconds,samples})=>{
    if(!swaps)return m.reference;
    if(swaps.length===1)return {damage:price[swaps[0][0]]};
    largest=Math.max(largest,swaps.length);
    return {damage:samples===160?long[seconds]:1000+30*swaps.length};
  };
  const run=(protectedIds=[])=>jointSupport(m,[main],pool,send,protectedIds);
  const winner=await run();
  assert.ok(winner.joint && winner.shortLead);
  assert.deepEqual(winner.swaps,[['0','1'],['2','3'],['4','5'],['6','7']]);
  assert.equal(await run(['2']),undefined);
  for(const [h,n] of [[10,1149],[30,1119],[60,1049]]){
    const old=long[h];
    long[h]=n;
    assert.equal(await run(),undefined);
    long[h]=old;
  }
  main.gains['60s@160']=.05;
  assert.equal(await run(),undefined);
  price[2]=1060;
  largest=0;
  await run();
  assert.equal(largest,2);
  price[0]=price[8]=price[2]=1049;
  largest=0;
  assert.equal(await run(),undefined);
  assert.equal(largest,0);
});

test('a losing swap of matching supports can complete an otherwise missed joint nomination',async()=>{
  const units=Object.fromEntries(Array.from({length:10},(_,i)=>[String(i),
    {id:String(i),position:i,element:'water',elementOptions:['water'],trait:{type:'speed_mult'}}]));
  const m={world:{units},rows:[[0,{}],[1,{}]],reference:{damage:1000,dps:{a:1}}};
  const swap=(a,b)=>({swaps:[[a,b]],names:[a,b],positions:{[a]:+b,[b]:+a},elements:{},rows:2,
    gains:{'10s@160':.087,'30s@160':.036,'60s@160':.024}});
  const main=swap('0','1'),pool=[swap('2','3'),swap('4','5'),swap('6','7'),swap('0','9')];
  const price={0:1057,2:1030,4:1011,6:987};
  const panels={'10/40':1294,'30/40':1142,'10/160':1240,'30/160':1137,'60/160':1039,'30/8':1104};
  const send=async({swaps,seconds,samples})=>{
    if (!swaps) return m.reference;
    if (swaps.length===1) return {damage:samples===40?1079:price[swaps[0][0]]};
    if (swaps.length<4) return {damage:1089};
    assert.equal(new Set(swaps.flat()).size,8);
    return {damage:panels[seconds+'/'+samples]};
  };
  const run=(locks=[])=>jointSupport(m,[main],pool,send,locks);
  const result=await run();
  assert.ok(result.joint && result.conditional);
  assert.deepEqual(result.swaps,[main,...pool.slice(0,3)].map(p=>p.swaps[0]));
  assert.equal(await run(['7']),undefined);
  units[7].trait.type='speed_share';
  assert.equal(await run(),undefined);
  units[7].trait.type='speed_mult';
  price[6]=949;
  assert.equal(await run(),undefined);
  price[6]=987;
  for(const [key,value] of Object.entries({'30/8':1089,'30/40':1132,'10/40':1149,
      '10/160':1199,'30/160':1119,'60/160':1029})) {
    const old=panels[key];
    panels[key]=value;
    assert.equal(await run(),undefined,key);
    panels[key]=old;
  }
  main.gains['60s@160']=.03;
  assert.equal(await run(),undefined);
});

test('replace a greedy neighbour and re-rank close four-pair layouts before two live audits',async()=>{
  const units=Object.fromEntries(Array.from({length:10},(_,i)=>[String(i),
    {id:String(i),position:i,element:'water',elementOptions:['water'],trait:{type:'speed_mult'}}]));
  const m={world:{units},rows:[[0,{}],[1,{}]],reference:{damage:10000,dps:{a:1}}};
  const swap=i=>({swaps:[[String(i),String(i+1)]],names:[String(i),String(i+1)],
    positions:{[i]:i+1,[i+1]:i},elements:{},rows:2,
    gains:{'10s@160':.021,'30s@160':.0327,'60s@160':.023}});
  const [main,...pool]=[0,2,4,6,8].map(swap);
  const short={0:10607,2:10304,4:10245,6:10109,8:9730,'04':10870,
    '0246':10493,'0468':10860,'0268':11046,'0248':11043};
  const long={0:10749,'04':11014,'0246':11104,'0468':11325,'0268':11129,'0248':11260};
  const full={10:12311,30:11228,60:10320};
  let prices=0;
  const send=async({swaps,seconds,samples})=>{
    if (!swaps) return m.reference;
    const key=swaps.map(([id])=>id).join('');
    if (samples===8) return {damage:short[key]??10000};
    if (samples===40 && seconds===30) {
      if (key==='0468') prices++;
      return {damage:long[key]};
    }
    return {damage:key==='0468'?(samples===40?12847:full[seconds]):10000};
  };
  const run=(guard=[])=>jointSupport(m,[main],pool,send,guard);
  const pick=await run();
  assert.ok(pick.joint && pick.conditional);
  assert.deepEqual(pick.swaps.map(([id])=>id),['0','4','6','8']);
  assert.equal(prices,1);
  assert.equal(await run(['8']),undefined);
  for (const [panel,key,value] of [[short,'0468',10700],[long,'04',11325],[long,'0246',11325],
      [long,'0246',NaN],[long,'0',10800],[full,60,10299],[full,30,11199],[full,10,11999],
      [main.gains,'10s@160',.08],[main.gains,'60s@160',.029]]) {
    const old=panel[key];
    panel[key]=value;
    assert.equal(await run(),undefined,key);
    panel[key]=old;
  }
});
