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
    if (error) req.reject(new Error(error.message));
    else req.resolve(result);
  }
  ws.onmessage = ({ data }) => {
    const msg = JSON.parse(data);
    finish(msg.id ?? msg.method, msg.result ?? msg.params, msg.error);
  };
  ws.onclose = () => {
    for (const id of pending.keys()) finish(id, null, new Error('CDP disconnected'));
  };
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error('CDP connection failed'));
    AbortSignal.timeout(5000).onabort = () => reject(new Error('CDP connection timeout'));
  });
  function wait(id, ms) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(id, null, new Error('No CDP reply for ' + id)), ms);
      pending.set(id, { resolve, reject, timer });
    });
  }
  function send(method, params = {}) {
    const id = ++serial;
    const reply = wait(id, 8000);
    ws.send(JSON.stringify({ id, method, params }));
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
