import assert from 'node:assert/strict';
import test from 'node:test';
import {confirmedRateBatch} from '../rate-batch.mjs';
import {selectRecipient} from '../dosing.mjs';

const small={id:'m',item:'crit_rate_up',amount:3,share:.96,used:79,expectedGain:351954472,
  screen:6070432749,gain:1534411040,
  expansion:{stock:148,amount:6,screen:6523855773,gain:1941126943,expectedGain:703908944},
  dozen:{stock:148,amount:12,screen:7409632594,gain:2742896544,expectedGain:1407817888}};
const rival={id:'r',gain:10348290};
const rounds=[.00069,.00036,.00159].map((v,i)=>({
  damage:100,byUnit:{m:93+i},rateCurves:{m:[v,2*v,4*v]}
}));

test('allow a discrete jump only with three measured curves and two consistent marginal panels',()=>{
  const pick=selectRecipient([small,rival],rounds);
  assert.equal(pick.amount,12);
  assert.equal(pick.intervalRate,true);
  assert.equal(confirmedRateBatch(pick),true);
  assert.equal(selectRecipient([small,rival],rounds.map(r=>({...r,rateCurves:null}))).amount,3);
  const guard=Function('return ('+confirmedRateBatch.toString()+')')();
  assert.equal(guard(pick),true);
  const c=pick.curve;
  for (const change of [{item:'speed_up'},{used:8},{stock:71},{share:.79},{observedShare:.79},
      {smallGain:42},{secondGain:42},{expectedGain:4},{rivalGain:250000000},
      {curve:{...c,intervals:c.intervals.slice(1)}},{curve:{...c,intervals:[...c.intervals.slice(1),null]}},
      {curve:{...c,screen:[150,180,240]}},{curve:{...c,gain:[100,101,102]}}])
    assert.equal(guard({...pick,...change}),false);
  for (const invalid of [[0,0,0],[.1,.2,.21],[.1,.2,NaN],[.1,-.1,.4],[]]) {
    const inputs=[...rounds.slice(0,2),{...rounds[2],rateCurves:{m:invalid}}];
    assert.equal(selectRecipient([small,rival],inputs).amount,3);
  }
});
