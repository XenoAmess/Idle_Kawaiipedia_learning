import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {elementRows} from '../elements.mjs';
import {repairs,screenRepairs,shortlist} from '../row-repair.mjs';
import {repairSweeps} from '../formation-watch.mjs';
import {trialFile} from '../row-trial.mjs';

function team() {
  return ['fire','fire','wind','water','water','water','water','water','water','light',
    'wind','wind','wind','wind','light'].map((element,position)=>({
    element,position,id:String(position),elementOptions:position===3?['fire','water']:[element]}));
}

test('fill a mixed row using two wildcards without breaking the donor rows',()=>{
  const units=team();
  const snapshot=structuredClone(units);
  const f=repairs(units).find(p=>p.row===0 && p.color==='fire');
  assert.equal(f.rows,3);
  assert.deepEqual(f.positions,{2:14,14:2,4:9,9:4});
  assert.deepEqual(f.elements,{3:'fire'});
  assert.deepEqual(snapshot,units);
  for (const id of ['2','3','9','14'])
    assert.ok(!repairs(units,new Set([id])).some(p=>p.color==='fire'));
});

test('only an explicit target can borrow three members from three working rows',()=>{
  const colors=['water','dark','wind'];
  const units=[...colors,'fire','fire',...colors.flatMap(c=>[c,c,c,c,'light'])]
    .map((element,position)=>({element,position,id:String(position),elementOptions:[element]}));
  assert.deepEqual(repairs(units),[]);
  assert.deepEqual(repairs(units,new Set(),1),[]);
  const plans=repairs(units,new Set(),0);
  assert.equal(plans.length,1);
  assert.equal(plans[0].color,'fire');
  assert.equal(plans[0].rows,4);
  assert.deepEqual(plans[0].swaps,[['0','9'],['1','14'],['2','19']]);
  for (const id of ['2','14']) assert.deepEqual(repairs(units,new Set([id]),0),[]);
});

test('do not sacrifice a working dark row when borrowing a wildcard',()=>{
  const units=team().slice(0,10);
  for (const u of units.slice(5)) u.elementOptions=[u.element='light'];
  units[5].elementOptions=[units[5].element='dark'];
  units[5].elementOptions.push('fire');
  units[2].elementOptions=[units[2].element='dark'];
  units[4].elementOptions=[units[4].element='fire'];
  const plans=repairs(units).filter(p=>p.color==='fire');
  assert.ok(plans.some(p=>p.swaps.flat().includes('9')));
  assert.ok(plans.every(p=>p.rows===2));
});

test('screen real element choices and positions together, reject late reversal',async()=>{
  const reference={damage:1000,dps:{}};
  const list=[1,2].map(i=>({swaps:[['x','y']],elements:{x:'water'},i}));
  let long=0;
  const result=await screenRepairs({reference},list,async ({seconds,swaps,elements})=>{
    if (!swaps) return reference;
    assert.equal(elements.x,'water');
    assert.deepEqual(swaps,[['x','y']]);
    return {damage:seconds===60 && long++ ? 900:1100};
  });
  assert.equal(result.length,1);
  assert.equal(result[0].i,1);
});

test('a fifth-ranked short preview can win the full review when the leaders reverse',async()=>{
  const reference={damage:1000,dps:{}};
  const plans=Array.from({length:6},(_,i)=>({i,swaps:[['a',String(i)]]}));
  const results=await screenRepairs({reference},plans,async ({swaps,samples})=>{
    if (!swaps) return reference;
    const i=Number(swaps[0][1]);
    return {damage:samples===160 && i<4 ? 999 : 1010-i};
  });
  assert.deepEqual(results.map(p=>p.i),[4,5]);
});

test('stack row trials and refuse to write past an uncertain application',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'row-trial-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  assert.throws(()=>trialFile(dir,true),/no row/i);
  const first=trialFile(dir);
  fs.writeFileSync(first,JSON.stringify({apply:{verified:true}}));
  const second=trialFile(dir);
  assert.notEqual(first,second);
  assert.equal(trialFile(dir,true),first);
  fs.writeFileSync(second,JSON.stringify({pending:true}));
  assert.throws(()=>trialFile(dir),/prior/);
  assert.throws(()=>trialFile(dir,true),/prior/);
  fs.writeFileSync(second,JSON.stringify({apply:{verified:true}}));
  assert.equal(trialFile(dir,true),second);
});

test('recheck shared donors together and count each newly completed row exactly once',()=>{
  const units=['fire','fire','fire','wind','wind','wind','wind','wind','fire','fire',
    'water','water','water','light','light','dark','dark','light'].map((element,position)=>({
      id:String(position),position,element,elementOptions:[element]
    }));
  const plans=repairs(units,new Set(),0);
  const pair=plans.find(p=>p.rows===3 && p.swaps.every(([,id])=>Number(id)<10));
  assert.ok(pair);
  assert.equal(pair.swaps.length,2);
  for(const p of plans) {
    const after=units.map(u=>({...u,element:p.elements[u.id]||u.element}));
    const rows=elementRows(after,new Map(after.map(u=>[u.id,p.positions[u.id]??u.position])));
    assert.equal(rows.size,p.rows);
    assert.equal(rows.get(0),p.color);
    assert.equal(rows.get(2),'water');
  }
});

test('keep a distinct donor and color when all four leaders depend on the same swap',()=>{
  const plans=Array.from({length:10},(_,i)=>({i,color:i<8?'wind':'fire',
    swaps:[['a',String(i)],i===1?['y','b']:['b',i<6?'y':String(i+10)]]}));
  const ids=list=>list.map(p=>p.i);
  assert.deepEqual(ids(shortlist(plans,4)),[0,1,2,3,6,8]);
  assert.deepEqual(ids(shortlist(plans,8)),[0,1,2,3,4,5,6,7,8]);
  assert.deepEqual(ids(shortlist(plans.slice(4),4)),[4,5,6,7]);
  assert.deepEqual(ids(shortlist(plans.slice(0,6),4)),[0,1,2,3]);
  assert.deepEqual(ids(plans),[0,1,2,3,4,5,6,7,8,9]);
});

test('reserve candidates must pass every stage, including the sixty-second forecast',async()=>{
  const reference={damage:1000,dps:{}};
  const plans=Array.from({length:80},(_,i)=>({i,color:i<70?'wind':'fire',
    swaps:[['a',String(i)],['b',i<50?'y':String(i+100)]]}));
  const checks=[];
  const results=await screenRepairs({reference},plans,async ({seconds,swaps,samples})=>{
    if (!swaps) return reference;
    const i=Number(swaps[0][1]);
    if (seconds===60) checks.push(i);
    return {damage:i===50 && samples===8 || i===70 && seconds===60 ? 999 : 1100-i};
  });
  assert.deepEqual(checks,[0,1,2,3,51,70]);
  assert.deepEqual(results.map(p=>p.i),[0,1,2,3,51]);
});

test('resume exactly the original coarse ranking and rerun every longer horizon',async()=>{
  const reference={damage:1000,dps:{}};
  const plans=Array.from({length:1365},(_,i)=>({i,swaps:[['a',String(i)]]}));
  const run=async(checkpoint,drift=false)=>{
    const blocks=[],long=[];
    let coarse=0;
    const sweep={checkpoint,save:block=>blocks.push(block)};
    const results=await screenRepairs({reference},plans,async ({swaps,samples,seconds})=>{
      if (!swaps) return reference;
      const i=Number(swaps[0][1]);
      if (samples===2) coarse++;
      else long.push([i,samples,seconds]);
      return {damage:1200+(i%80)+(drift && i===1023?1:0)};
    },sweep);
    return {blocks,coarse,long,results,reused:sweep.reused};
  };
  const all=await run();
  const first=all.blocks[0];
  assert.equal(first.damages.length,1024);
  const resumed=await run(first);
  assert.equal(resumed.coarse,1365-1024+2);
  assert.equal(resumed.reused,1024);
  assert.deepEqual(resumed.long,all.long);
  assert.deepEqual(resumed.results,all.results);
  assert.equal((await run(all.blocks.at(-1))).coarse,2);
  assert.equal((await run(first,true)).reused,0);
  assert.equal((await run({...first,signature:'different plans'})).reused,0);
  const damaged=structuredClone(first);
  damaged.damages[50]++;
  assert.equal((await run(damaged)).reused,0);
});

test('a late-roster supplemental search checks the live opening floor before any long panels',async()=>{
  const reference={damage:100000,dps:{}};
  const plans=['weak','strong'].map(id=>({id,swaps:[[id,'donor']]}));
  const inspected=[];
  const results=await screenRepairs({reference},plans,async ({swaps,samples,seconds})=>{
    if (!swaps) return reference;
    const id=swaps[0][0];
    inspected.push([id,seconds,samples]);
    return {damage:seconds===10 && samples===40 && id==='weak'?100099:100200};
  },undefined,true);
  assert.deepEqual(inspected.filter(([id])=>id==='weak'),[['weak',30,8],['weak',10,40]]);
  assert.deepEqual(results.map(p=>p.id),['strong']);
  assert.equal(results[0].gains['60s@160']>0,true);
});

test('a two-person support opening uses exactly its settlement panel and a matching control',async()=>{
  const reference={damage:100000,dps:{}};
  const plans=['pair','border','extra','added','many'].map(id=>({
    id,rows:id==='added'?2:1,swaps:[[id,'b']],positions:{[id]:4,b:5},elements:{[id]:'fire'}}));
  plans[2].elements.c='wind';
  plans[4].swaps.push(['c','d']);
  const opening=[];
  const results=await screenRepairs({reference,rows:[[0,{}]]},plans,async ({seconds,samples,swaps})=>{
    const id=swaps?.[0][0];
    if (seconds===10 && samples!==160) {
      opening.push([id,samples]);
      if (samples===80) return {damage:!id?120000:id==='border'?120119:122400};
      return {damage:!id?100000:id==='pair'?98730:101000};
    }
    return {damage:id?101000:100000,dps:{}};
  });
  assert.deepEqual(opening.filter(([id])=>!id).map(([,n])=>n).sort(),[40,80]);
  for (const id of ['pair','border','extra','added','many'])
    assert.deepEqual(opening.filter(([k])=>k===id),[[id,['pair','border'].includes(id)?80:40]]);
  assert.deepEqual(results.map(p=>p.id).sort(),['added','extra','many','pair']);
  const {gains}=results.find(p=>p.id==='pair');
  assert.ok(Math.abs(gains['10s@80']-.02)<1e-10);
  assert.equal(gains['10s@40'],undefined);
  assert.ok(gains['10s@160']>0 && gains['60s@160']>0);
});

test('recover each large group independently, rerun long panels and quarantine a changed order or corrupted sibling',async()=>{
  const reference={damage:1000,dps:{}};
  const first=Array.from({length:2051},(_,i)=>({i,swaps:[['a',String(i)]]}));
  const second=Array.from({length:1234},(_,i)=>({i,swaps:[['b',String(i)]]}));
  async function run(checkpoint,groups=[first,second]) {
    const saved=[],long=[],results=[],calls={a:0,b:0};
    const sweeps=repairSweeps([...groups,Array(500)],checkpoint,p=>saved.push(structuredClone(p)));
    assert.equal(sweeps.size,2);
    for (const plans of groups) results.push(await screenRepairs({reference},plans,async ({swaps,samples,seconds})=>{
      if (!swaps) return reference;
      const [key,i]=swaps[0];
      if (samples===2) calls[key]++;
      else long.push([key,i,samples,seconds]);
      return {damage:1200+Number(i)%50};
    },sweeps.get(plans)));
    return {calls,long,results,saved};
  }
  const original=await run(),full=original.saved.at(-1);
  assert.equal(full.damages.length,first.length);
  assert.equal(full.additional[0].damages.length,second.length);
  const cut=original.saved.at(-2);
  const resumed=await run(cut);
  assert.deepEqual(resumed.calls,{a:2,b:2+second.length-1024});
  assert.deepEqual(resumed.results,original.results);
  assert.deepEqual(resumed.long,original.long);
  assert.deepEqual((await run(original.saved[2])).calls,{a:2,b:second.length});
  assert.deepEqual((await run(full,[second,first])).calls,{a:2,b:2});
  assert.deepEqual((await run(full,[first,second.toReversed()])).calls,{a:2,b:second.length});
  const damaged=structuredClone(full);
  damaged.additional[0].damages[111]++;
  assert.deepEqual((await run(damaged)).calls,{a:2,b:second.length});
  const reverse=await run(undefined,[second,first]);
  assert.equal(reverse.saved[0].total,second.length);
  assert.deepEqual((await run(reverse.saved[1])).calls,{a:first.length,b:2});
});
