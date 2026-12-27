import test from 'node:test';
import assert from 'node:assert/strict';
import {traceEngine,selectOutlier} from '../row-outliers.mjs';

test('trace a single surge draw without changing the prefix, warmup or duration of the measured window',()=>{
  let calls=0;
  const engine={
    comparisonDice:()=>({pick:choices=>{calls++;return choices[0];},cast:()=>17}),
    simulateCombatSecond:(...args)=>[args[5],args[7]]
  };
  const history=[],totals=new Map();
  const trace=traceEngine(engine,history,totals,302,10,true);
  const choices=[[{name:'first'}],[{name:'second'}]];
  const step=(ms,dealt=true)=>trace.simulateCombatSecond([],null,null,null,ms,'surge',null,dealt);
  const prefix=trace.comparisonDice([],301);
  assert.equal(prefix.pick(choices,20000),choices[0]);
  assert.deepEqual(step(20000),['surge',undefined]);
  assert.deepEqual(history,[]);
  const dice=trace.comparisonDice([],302);
  assert.equal(dice.cast(),17);
  assert.equal(dice.pick(choices,9000),choices[0]);
  assert.deepEqual(step(9000,false),[null,undefined]);
  assert.deepEqual(step(25000),[null,totals]);
  dice.pick(choices,25001);
  assert.deepEqual(step(25001),[null,undefined]);
  assert.deepEqual(history,[{ms:9000,unit:'first',candidates:2}]);
  assert.equal(calls,3);
});
test('pick only seeds tied to the original roster, audit and horizon',()=>{
  const a={id:'a',position:0,element:'wind'};
  const source={time:'t',reference:{},rows:[],world:{units:{a:{...a,elementOptions:['water','wind']}}}};
  const report={time:'t',before:[a],after:[{...a,element:'water'}],from:0,to:0,
    holdout:{seedStart:300,samples:48},frames:[{best:{seed:305}},{worst:{seed:347}}]};
  const {next,pair}=selectOutlier(source,report,10,'best');
  assert.equal(pair.seed,305);
  assert.equal(next.world.units.a.element,'water');
  assert.equal(source.world.units.a.element,'wind');
  assert.equal(selectOutlier(source,report,30,'worst').pair.seed,347);
  for(const diff of [{time:'other'},{from:1},{before:[{...a,position:1}]},
      {holdout:{seedStart:299,samples:48}}])
    assert.throws(()=>selectOutlier(source,{...report,...diff},30,'worst'));
});
