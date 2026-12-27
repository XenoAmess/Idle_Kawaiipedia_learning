import test from 'node:test';
import assert from 'node:assert/strict';
import {combatCounts} from '../combat-counts.mjs';

const state={battleMode:'normal',battlePhase:'result',damageClockSeconds:1380.00000001,
  lastBattleDamage:{total:1157444706593,byUnit:{a:1144451158388,b:100}}};
const a={attacks:6,crits:4,echoCount:4};
const log={bucket:137,value:1157444706592.9,byUnit:{a:1144451158387.89,b:101},combatByUnit:{a,b:a}};

test('only join a complete damage bucket on both total and personal damage',()=>{
  const counts=(unit={},diff={})=>combatCounts({...state,...unit},{buckets:[{...log,...diff},{bucket:138,value:0}]});
  assert.deepEqual(counts(),{a});
  assert.deepEqual(combatCounts(state,{buckets:[log]}),{a});
  for(const diff of [{battleFever:1},{skillRun:{}},{battlePhase:'battle'},{battleMode:'challenge'},
    {damageClockSeconds:1379.8},{damageClockSeconds:1390}])assert.equal(counts(diff),undefined);
  for(const diff of [{special:'other'},{special:'fever'},{value:1157444706594},{bucket:136},
    {byUnit:null},{combatByUnit:null}])assert.equal(counts({},diff),undefined);
  for(const diff of [{crits:7},{crits:-1},{attacks:0},{echoCount:undefined},{attacks:6.1}])
    assert.equal(counts({},{combatByUnit:{a:{...a,...diff}}}),undefined);
  assert.equal(combatCounts(state,null),undefined);
});
