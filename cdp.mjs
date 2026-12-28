import { setTimeout as delay } from 'node:timers/promises';

export async function until(read, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = await read();
    if (value) return value;
    await delay(125);
  }
  throw new Error('Timed out waiting for the game');
}

export class ConnectionLost extends Error {}

export async function connect(url) {
  if (!/^ws:\/\/127\.0\.0\.1:\d+\//.test(url)) throw new Error('Loopback only');
  const ws = new WebSocket(url);
  let serial = 0;
  const pending = new Map();
  function finish(id, result, error) {
    const req = pending.get(id);
    if (!req) return;
    pending.delete(id);
    clearTimeout(req.timer);
    if (error) req.reject(error instanceof ConnectionLost ? error : new Error(error.message));
    else req.resolve(result);
  }
  ws.onmessage = ({ data }) => {
    const msg = JSON.parse(data);
    finish(msg.id ?? msg.method, msg.result ?? msg.params, msg.error);
  };
  const lost=()=>{
    for (const id of pending.keys()) finish(id,null,new ConnectionLost('CDP disconnected'));
  };
  await new Promise((resolve,reject)=>{
    const failed=()=>{
      clearTimeout(timer);
      reject(new ConnectionLost('CDP connection failed'));
    };
    const timer=setTimeout(()=>{
      reject(new ConnectionLost('CDP connection timeout'));
      ws.close();
    },5000);
    ws.onerror=ws.onclose=failed;
    ws.onopen=()=>{
      clearTimeout(timer);
      ws.onerror=ws.onclose=lost;
      resolve();
    };
  });
  function wait(id, ms) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(id, null, new ConnectionLost('No CDP reply for ' + id)), ms);
      pending.set(id, { resolve, reject, timer });
    });
  }
  function send(method, params = {}) {
    if (ws.readyState!==WebSocket.OPEN) return Promise.reject(new ConnectionLost('CDP disconnected'));
    const id = ++serial;
    const message=JSON.stringify({id,method,params});
    const reply = wait(id, 8000);
    try { ws.send(message); }
    catch { finish(id,null,new ConnectionLost('CDP send failed')); }
    return reply;
  }
  async function evaluate(expression, frame) {
    const { result, exceptionDetails } = frame
      ? await send('Debugger.evaluateOnCallFrame', { callFrameId: frame.callFrameId, expression, returnByValue: true })
      : await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: false });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
    return result.value;
  }
  return { send, wait, evaluate, close: () => ws.close() };
}
