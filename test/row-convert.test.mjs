import test from 'node:test';
import assert from 'node:assert/strict';
import {conversions} from '../row-convert.mjs';
import {rowVariant} from '../row-audit.mjs';
import {confirmedConversion,confirmedPairs} from '../row-trial.mjs';
import {commitRows} from '../renderer.mjs';
import {elementRows} from '../elements.mjs';

const stats={water:{critRate:2},wind:{speed:1.2}};
const positions=units=>new Map(units.map(u=>[u.id,u.position]));
const bonuses=units=>new Map([...elementRows(units,positions(units))].map(([i,c])=>[i,{multipliers:stats[c]}]));
function fixture() {
  const all=Array.from({length:11},(_,position)=>{
    const element=position===4?'light':position<5?'water':'wind';
    return {position,element,id:String(position),name:'n'+position,constellation:1,
      elementOptions:position>0&&position<4?['water','wind']:[element]};
  });
  const units=Object.fromEntries(all.map(u=>[u.id,u]));
  const dps=Object.fromEntries(all.map(u=>[u.id,[6,7].includes(u.position)?1000:1]));
  const s={world:{units},rows:[...bonuses(all)],reference:{dps}};
  const plans=conversions(s,0,'wind');
  assert.equal(plans.length,1);
  const {before,after}=rowVariant(s,plans[0]);
  const guard={epoch:2,formation:'old',positions:Object.fromEntries(positions(all))};
  const old={eligible:true,before,after,from:2,to:2,guard,time:new Date(5000).toISOString(),
    native:[[30,40],[10,160],[30,160],[60,160]].map(([seconds,samples])=>({seconds,samples,gain:.15})),
    frames:[0,1].map(()=>({wins:86,samples:128,halves:[.15,.16],gain:.155,standardError:.025})),
    holdout:{samples:128,seedStart:900}};
  const next={...structuredClone(old),time:new Date(12000).toISOString(),holdout:{samples:128,seedStart:1028}};
  return {s,old,next,all};
}

test('single donor conversion leaves every other active bonus and both leaders in place',()=>{
  const {s,next}=fixture();
  assert.deepEqual(next.after.map(v=>[v.id,v.position,v.element]),
    [['0',10,'water'],['10',0,'wind'],['1',1,'wind'],['2',2,'wind'],['3',3,'wind']]);
  assert.deepEqual(conversions(s,0,'water'),[]);
  assert.deepEqual(conversions(s,0,'fire'),[]);
  assert.deepEqual(conversions(s,2,'wind'),[]);
  s.world.units['2'].elementOptions=['water'];
  assert.deepEqual(conversions(s,0,'wind'),[]);
  s.world.units['2'].elementOptions.push('wind');
  s.reference.dps[0]=1100;
  assert.deepEqual(conversions(s,0,'wind'),[]);
});

test('a conversion needs two matching independent audits and a single reciprocal exchange',()=>{
  const {old,next}=fixture();
  assert.deepEqual(confirmedConversion(next,old),{row:0,from:'water',to:'wind'});
  assert.equal(confirmedPairs(next,old),undefined);
  assert.equal(confirmedConversion(next),undefined);
  for (const edit of [a=>a.holdout.seedStart++,a=>a.frames[0].wins=64,a=>a.native[0].gain=-1,
    a=>a.guard.epoch++,a=>a.after[3].element='light',a=>a.time=next.time]){
    const b=structuredClone(old);
    edit(b);
    assert.equal(confirmedConversion(next,b),undefined);
  }
  for (const edit of [a=>a.after[1].position=10,a=>a.after[2].element='fire',a=>a.after[3].id='8',
    a=>a.before[0].position=9,a=>a.after[0].element='wind']){
    const x=structuredClone(next),y=structuredClone(old);
    edit(x);edit(y);
    assert.equal(confirmedConversion(x,y),undefined,String(edit));
  }
});

test('native conversion validates the exact changed row then applies once, with reversible switches',()=>{
  const {all,s,old,next}=fixture();
  const {before,after,guard}=next;
  const live={...guard,view:'home',mode:'normal',phase:'result',resultLeft:8,invites:[],fever:{}};
  const original=structuredClone(all);
  const places=cells=>new Map(cells.map((id,i)=>[id,i]));
  let calls=0;
  const apply=({cells,elements})=>{
    calls++;
    for (const u of all) {u.position=cells.indexOf(u.id);u.element=elements[u.id]??u.element;}
    return true;
  };
  const conversion=confirmedConversion(next,old);
  const run=(over={},rows=bonuses)=>commitRows.call({snapshot:()=>live},s.world,apply,places,rows,
    {before,after,guard,support:true,conversion,...over});
  for (const over of [{conversion:null},{conversion:{...conversion,row:1}},{conversion:{...conversion,to:'fire'}},
    {support:false},{pairs:2},{after:after.map(v=>v.id==='2'?{...v,element:'water'}:v)}]) assert.equal(run(over),null);
  assert.equal(run({},units=>{
    const entries=bonuses(units);
    if (units[2].element==='wind') entries.set(1,{multipliers:{speed:1.4}});
    return entries;
  }),null);
  assert.equal(calls,0);
  assert.deepEqual(run(),{verified:true,from:2,to:2});
  assert.equal(calls,1);
  assert.deepEqual(run({before:after,after:before,undo:true}),{verified:true,from:2,to:2});
  assert.deepEqual(all,original);
});
