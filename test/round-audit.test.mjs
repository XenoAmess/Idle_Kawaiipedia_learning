import assert from 'node:assert/strict';
import test from 'node:test';
import {scoreRolls,roundInputs} from '../round-audit.mjs';

test('score individual damage rolls by rank, nearest-rank interval and median error',()=>{
  const values=[10,20,30,40,50,50,70,80,90,100].reverse();
  assert.deepEqual(scoreRolls(50,values),{
    mean:54,median:50,rank:.5,p10:10,p90:90,inside:true,absoluteError:0
  });
  assert.equal(scoreRolls(90,values).inside,true);
  assert.equal(scoreRolls(101,values).rank,1);
  assert.equal(scoreRolls(5,values).inside,false);
  assert.equal(scoreRolls(5,values).absoluteError,45);
  assert.equal(values[0],100);
  for (const bad of [0,Infinity,NaN,-1]) {
    assert.throws(()=>scoreRolls(bad,values));
    assert.throws(()=>scoreRolls(1,[...values,bad]));
  }
  assert.throws(()=>scoreRolls(1,values.slice(1)));
});

test('evaluate the first linked snapshot per settlement, skipping upgrades and challenges',()=>{
  const time=t=>new Date(t).toISOString();
  const rounds=[1,2,3,4].map(i=>({time:time(i*20000),event:'round',endTick:i*100,damage:i*500}));
  const data=rounds.map(r=>({endTick:r.endTick,last:r.damage,time:Date.parse(r.time)+1000,surgeReadyAt:1}));
  const files=[...data.toReversed(),{...data[0],time:25000}];
  assert.deepEqual(roundInputs(files,rounds).map(x=>[x.data.time,x.actual]),
    [[21000,1000],[41000,1500],[61000,2000]]);
  for (const event of ['paused','control-change','progress-change','gear-change','elixir','start']) {
    const events=[rounds[0],{event,time:time(30000),success:true,target:7},...rounds.slice(1)];
    assert.equal(roundInputs(files,events).length,2);
  }
  assert.equal(roundInputs([{...data[0],stage:7},{...data[1],surgeReadyAt:null}],rounds).length,0);
});
