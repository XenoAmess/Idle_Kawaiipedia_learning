import test from 'node:test';
import assert from 'node:assert/strict';
import { Policy } from '../policy.mjs';
import { Evidence } from '../evidence.mjs';

const s = {view:'home',mode:'normal',gear:3,invites:[],phase:'result',resultLeft:4,fever:{charge:500}};
const candidate = {id:'A',best:6,tier:7,gain:0.02,predicted:5500000};
const policy = () => Object.assign(new Policy(),{gearId:3,forecast:1e8,candidates:[candidate]});

test('solo respects FEVER, skills, the result window and per-character cooldown', () => {
  for (const override of [{paused:true},{focused:true},{fever:{charge:1760}},{fever:{running:true}},
    {phase:'battle'},{skillActive:true},{resultLeft:0.5},{view:'other'}])
    assert.equal(policy().decide({...s,...override},1000),undefined);
  const p = policy();
  const req = p.decide(s,1000);
  assert.equal(req.action,'solo');
  p.done(s,req,true,1000);
  p.forecast = 1e8;
  p.candidates = [candidate];
  assert.equal(p.decide(s,301000),undefined);
  assert.equal(p.decide(s,3602000).value,'A');
});

test('credit a solo only after a matching result and report actual equipped tier',()=>{
  const e = new Evidence();
  e.expect(s,policy().decide(s,0),0);
  assert.deepEqual(e.update({...s,mode:'solo',solo:{id:'B'}},20000),[]);
  const [r] = e.update({...s,mode:'solo',solo:{id:'A',before:6,best:7,equipped:6,damage:4900000}},24000);
  assert.equal(r.forecast,5500000);
  assert.equal(r.improved,false);
  assert.equal(r.targetTier,7);
});

test('a pending elixir review reserves the normal result ahead of solo, gear and repeat seals',()=>{
  const p=policy();
  assert.equal(p.decide(s,1000,true),undefined);
  assert.equal(p.decide({...s,gear:4,resultLeft:8},1000,true),undefined);
  assert.equal(p.decide({...s,invites:[3],resultLeft:8},1000,true).action,'invite');
  assert.equal(p.decide({...s,fever:{ready:true}},1000,true).action,'fever');
});
