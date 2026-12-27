import test from 'node:test';
import assert from 'node:assert/strict';
import { publicStatus } from '../journal.mjs';

test('a settings panel blocks actions without classifying an unfocused game as active player input',()=>{
  const s={view:'other',epoch:4,focused:false,paused:false,reason:'settings',
    formation:'f',equipped:'q',ranks:{a:1},favoriteTimes:{a:120},progress:'p',beforeCollection:'old',contributions:{a:4}};
  const report=publicStatus(s,null);
  assert.equal(report.paused,true);
  assert.equal(report.focused,false);
  assert.equal(report.pauseReason,'设置面板仍打开');
  assert.equal(s.paused,false);
  for (const key of ['ranks','contributions','favoriteTimes','progress','beforeCollection','formation','equipped'])
    assert.equal(key in report,false);
});

test('only a matching multi-step job owns its dialog',()=>{
  const s={view:'bulk',epoch:4,paused:false};
  assert.equal(publicStatus(s,{type:'gear',epoch:4}).paused,false);
  for(const job of [null,{type:'gear',epoch:3},{type:'invite',epoch:4}])
    assert.equal(publicStatus(s,job).reason,'unowned');
  assert.equal(publicStatus({...s,reason:'player'},null).reason,'player');
  assert.equal(publicStatus({...s,view:'home'},null).paused,false);
  const page={...s,view:'seals',ownSelector:true};
  assert.equal(publicStatus(page,null).paused,false);
  assert.equal(publicStatus({...page,reason:'grace'},null).reason,'grace');
  assert.equal(publicStatus({...page,ownSelector:false},{type:'challenge',epoch:4}).reason,'unowned');
});
