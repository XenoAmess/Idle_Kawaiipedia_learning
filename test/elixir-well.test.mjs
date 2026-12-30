import {test} from 'node:test';
import assert from 'node:assert/strict';
import {takeWell,wellPlan} from '../elixir-well.mjs';

const ids=['attack_up','crit_rate_up','crit_mult_up','speed_up'];
const record=a=>Object.fromEntries(ids.map((k,i)=>[k,a[i]]));
function game() {
  return {epoch:3,endTick:77,focused:false,paused:false,mode:'normal',view:'home',phase:'result',
    resultLeft:8,fever:{charge:800},seals:[...[...Array(40)].map(()=>[1,1]),[0,0]],
    items:record([0,553,2,29]),well:record([2789.3,2789.3,2789.3,726.9])};
}
test('daily well production counts broken seals once and uses native speed rounding',()=>{
  const s=game();
  s.seals[19][0]=807;
  assert.deepEqual(wellPlan(s),{epoch:3,endTick:77,n:40,daily:[2775,2775,2775,723],
    ready:[2789,2789,2789,726],before:[0,553,2,29]});
  s.seals[40][0]=1;
  s.well=record([2850,2850,2850,741]);
  assert.deepEqual(wellPlan(s).daily,[2850,2850,2850,741]);
});
test('well waits through interruptions, invalid observations, and small or unnecessary claims',()=>{
  for(const patch of [{paused:true},{focused:true},{view:'other'},{mode:'raid'},{phase:'battle'},
    {resultLeft:5},{skillActive:true},{fever:{charge:1750}},{fever:{running:true,charge:0}},
    {invites:[1]},{waiting:[['a',40]]},{epoch:null},{seals:null},{seals:[[1],null]},
    {seals:game().seals.slice(0,15)},{items:{}},{well:null},{well:record([100,3,-1,NaN])},
    {well:record([47.99,48,48,15])},{items:record([24,0,0,1]),well:record([48,48,48,12])}])
    assert.equal(wellPlan({...game(),...patch}),undefined);
  assert.ok(wellPlan({...game(),well:record([48,48,48,12])}));
});

function transaction() {
  const s=game(),request=wellPlan(s),events=[];
  const view={open:true,seals:40,kinds:ids.map((id,i)=>({id,daily:request.daily[i],most:request.daily[i]*2,
    count:request.ready[i],exact:s.well[id]}))};
  function take() {
    events.push('take');
    for(const [i,id] of ids.entries()) {s.items[id]+=request.ready[i];s.well[id]-=request.ready[i];}
    return record(request.ready);
  }
  const run=(after=()=>true)=>takeWell.call({snapshot:()=>s},()=>view,take,
    async()=>{events.push('save');return after(s);},wellPlan,request);
  return {s,events,view,run};
}

test('well rechecks epoch, foreground, stock and all native payout terms before taking',async()=>{
  for(const change of [({s})=>s.epoch++,({s})=>s.focused=true,({s})=>s.endTick++,
    ({s})=>s.items.attack_up++,({s})=>s.well.speed_up++,({view})=>view.open=false,
    ({view})=>view.seals++,({view})=>view.kinds.reverse(),({view})=>view.kinds[3].most++,
    ({view})=>view.kinds[1].daily++,({view})=>view.kinds[2].count++,({view})=>view.kinds[0].exact++]) {
    const t=transaction();
    change(t);
    assert.equal(await t.run(),null);
    assert.deepEqual(t.events,[]);
  }
});
test('well verifies four inventory deltas plus residue and cannot repeat a stale claim',async()=>{
  const t=transaction();
  const reply=await t.run();
  assert.ok(reply.verified);
  assert.deepEqual(reply.after,[2789,3342,2791,755]);
  assert.equal(await t.run(),null);
  assert.deepEqual(t.events,['take','save']);
});
test('a failed save or an uncertain balance never triggers a second withdrawal',async()=>{
  for(const after of [()=>false,s=>{s.items.crit_rate_up--;},s=>{s.well.speed_up=1;}]) {
    const t=transaction();
    assert.equal((await t.run(after)).verified,false);
    assert.deepEqual(t.events,['take','save']);
  }
});
