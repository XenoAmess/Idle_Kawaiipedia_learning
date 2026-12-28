import test from 'node:test';
import assert from 'node:assert/strict';
import { connect,ConnectionLost } from '../cdp.mjs';
import { superviseConnection } from '../connection.mjs';
import { Dosing } from '../dosing.mjs';

function fixture() {
  const events=[];
  const f={events,now:0,connections:0,closes:0,reads:0,closed:false,stop:false,
    pid:42,browser:'original',live:true,
    attach:async()=>{
      f.connections++;
      return {pid:f.pid,browser:f.browser,cdp:{close(){f.closes++;}}};
    },
    bind:async()=>({read:async()=>({count:++f.reads})}),
    stopped:()=>f.stop,ended:()=>f.closed,isAlive:()=>f.live,
    log:e=>events.push(e),clock:()=>f.now,delay:async ms=>{
      assert.equal(f.closes,f.connections);
      f.now+=ms;
    }};
  return f;
}
const offline=()=>{throw new ConnectionLost('offline');};

test('same session survives eight consecutive outages and drops back to the shortest wait',async()=>{
  const f=fixture();
  await superviseConnection(f,async(api,s,pid,healthy)=>{
    assert.equal(pid,42);
    if(s.count<9) offline();
    healthy();
    if(s.count===9) offline();
  });
  assert.equal(f.connections,10);
  assert.equal(f.closes,10);
  assert.deepEqual(f.events.filter(e=>e.event==='disconnected').map(e=>e.retry),
    [3500,7000,14000,28000,30000,30000,30000,30000,3500]);
  assert.deepEqual(f.events.filter(e=>e.event==='connection-restored'),[
    {event:'connection-restored',attempts:8,elapsed:172500},
    {event:'connection-restored',attempts:1,elapsed:3500}]);
});

test('stop, closure, replacement, startup failure and application errors stay bounded',async()=>{
  for (const mode of ['stop','close','gone','pid','browser','startup','logic']) {
    const f=fixture();
    if(mode==='startup') f.bind=offline;
    if(mode==='stop') f.delay=async ms=>{f.now+=ms;f.stop=true;};
    const run=()=>superviseConnection(f,async()=>{
      if(mode==='logic') throw new Error('invalid schema');
      if(mode==='close') f.closed=true;
      if(mode==='gone') f.live=false;
      if(mode==='pid') f.pid=43;
      if(mode==='browser') f.browser='replacement';
      offline();
    });
    if(['startup','logic'].includes(mode)) {
      await assert.rejects(run(),mode==='startup'?ConnectionLost:/invalid schema/);
      assert.equal(f.connections,4);
      assert.equal(f.events.at(-1).retry,0);
    } else {
      await run();
      assert.equal(f.reads,1);
      if(mode==='stop') assert.equal(f.now,250);
      else assert.equal(f.events.at(-1).event,['close','gone'].includes(mode)?'game-closed':'game-changed');
    }
    assert.equal(f.closes,f.connections);
  }
});

test('a lost dose reply across discovery failures reconciles once from the renderer, even after takeover',async()=>{
  const f=fixture(),attach=f.attach;
  let lost=6,attempts=0,lookups=0,writes=0;
  f.attach=async()=>f.reads && lost-->0 ? offline() : attach();
  const state={view:'home',mode:'normal'};
  const p={token:'T',id:'carry',item:'attack_up',amount:50,stock:50,used:100,now:0,endTick:12,epoch:1};
  const d=new Dosing({},()=>{writes++;});
  const api={doseReceipt:async token=>{
    lookups++;
    assert.equal(token,p.token);
    return {...p,result:{verified:true,before:{used:100,stock:50,stat:25},after:{used:150,stock:0,stat:35}}};
  }};
  await superviseConnection(f,async(_,s,pid,healthy)=>{
    if(s.count===1) {
      attempts++;
      d.saved.pending=p;
      offline();
    }
    assert.equal(await d.reconcile(api,{...state,focused:true},f.now),undefined);
    assert.equal(lookups,0);
    const event=await d.reconcile(api,state,f.now);
    assert.ok(event.recovered && event.verified);
    assert.equal(event.amount,50);
    assert.equal(await d.reconcile(api,state,f.now+20000),undefined);
    healthy();
  });
  assert.deepEqual([attempts,lookups,writes],[1,1,1]);
  assert.equal(f.events.at(-1).attempts,7);
  assert.equal(d.saved.pending,undefined);
});

test('transport loss releases outstanding CDP requests and rejects further writes',async t=>{
  const old=globalThis.WebSocket;
  let ws,sent=0;
  globalThis.WebSocket=class {
    static OPEN=1;
    constructor(){ws=this;this.readyState=1;queueMicrotask(()=>this.onopen());}
    send(){sent++;}
    close(){this.readyState=3;this.onclose();}
  };
  t.after(()=>{globalThis.WebSocket=old;});
  const cdp=await connect('ws://127.0.0.1:1/test');
  const first=cdp.send('Runtime.evaluate');
  ws.onmessage({data:JSON.stringify({id:1,error:{message:'invalid parameter'}})});
  await assert.rejects(first,e=>!(e instanceof ConnectionLost) && /invalid parameter/.test(e.message));
  const next=cdp.send('Runtime.evaluate');
  const other=cdp.wait('Event');
  ws.close();
  await assert.rejects(next,ConnectionLost);
  await assert.rejects(other,ConnectionLost);
  await assert.rejects(cdp.send('Runtime.evaluate'),ConnectionLost);
  assert.equal(sent,2);
});

test('a recovery child never binds a replacement browser even if the PID matches',async()=>{
  for(const expected of [{pid:56,browser:'original'},{pid:42,browser:'different'}]) {
    const f=fixture();
    f.expected=expected;
    await superviseConnection(f,()=>assert.fail());
    assert.equal(f.reads,0);
    assert.equal(f.closes,1);
    assert.equal(f.events[0].event,'game-changed');
  }
});
