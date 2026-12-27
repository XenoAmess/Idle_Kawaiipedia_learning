import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { attach, local } from './game.mjs';
import { bind } from './renderer.mjs';
import { Policy } from './policy.mjs';
import { Journal } from './journal.mjs';

const mode = process.argv[2] || 'status';
fs.mkdirSync(local, { recursive: true });
const file = name => path.join(local, name);
const lock = file('worker.pid');
const stop = file('stop');
const log = file('events.jsonl');
function logEvent(event) {
  if (fs.existsSync(log) && fs.statSync(log).size > 4e6) fs.renameSync(log, log + '.old');
  fs.appendFileSync(log, JSON.stringify({ time: new Date().toISOString(), ...event }) + '\n');
}
function running() {
  if (!fs.existsSync(lock)) return false;
  const n = Number(fs.readFileSync(lock, 'utf8'));
  if (!Number.isSafeInteger(n) || n < 1) throw new Error('Bad worker.pid');
  try { process.kill(n, 0); return true; } catch (e) {
    if (e.code !== 'ESRCH') throw e;
    return false;
  }
}

async function run() {
  if (running()) throw new Error('Pilot already running');
  fs.rmSync(lock, { force: true });
  fs.writeFileSync(lock, String(process.pid), { flag: 'wx' });
  fs.rmSync(stop, { force: true });
  const policy = new Policy();
  const journal = new Journal();
  const checkpoint = file('cooldowns.json');
  if (fs.existsSync(checkpoint)) {
    const saved = JSON.parse(fs.readFileSync(checkpoint, 'utf8'));
    for (const key of ['lastGear','lastSeal','gearId'])
      if (Number.isFinite(saved[key])) policy[key] = saved[key];
  }
  let lastLog = 0, lastState, failures = 0;
  try {
    while (!fs.existsSync(stop)) {
      let client;
      try {
        client = await attach();
        const api = await bind(client.cdp);
        logEvent({ event: 'attached', pid: client.pid });
        while (!fs.existsSync(stop)) {
          const s = await api.read();
          failures = 0;
          const now = Date.now();
          const state = s.paused ? 'paused' : s.mode;
          if (state !== lastState || now - lastLog > 60000) {
            logEvent({ event: state, view: s.view, roster: s.roster, levels: s.levels, gear: s.gear,
              lastDamage: s.lastDamage, charge: s.fever.charge, unlock: s.unlock, nextSeal: s.nextSeal });
            lastLog = now;
            lastState = state;
          }
          fs.writeFileSync(file('status.json'), JSON.stringify({ time: new Date().toISOString(), ...s }));
          const req = policy.decide(s, now);
          let success = false;
          if (req && !fs.existsSync(stop)) {
            success = await api.click(req);
            policy.done(s, req, success, Date.now());
            if (success && ['start','back'].includes(req.action)) {
              const { lastGear, lastSeal, gearId } = policy;
              fs.writeFileSync(checkpoint, JSON.stringify({ lastGear, lastSeal, gearId }));
            }
            logEvent({ event: req.action, target: req.value, success, changes: s.changes });
          }
          journal.record(s, policy, req, success, now);
          await sleep(policy.job ? 500 : 2400);
        }
      } catch (err) {
        policy.job = null;
        logEvent({ event: 'disconnected', message: err.message.slice(0,240) });
        if (++failures >= 4) throw err;
        await sleep(3500);
      } finally { client?.cdp.close(); }
    }
  } finally {
    fs.rmSync(lock, { force: true });
    logEvent({ event: 'stopped' });
  }
}

if (mode === 'stop') {
  if (running()) fs.writeFileSync(stop, '');
  console.log('Stop requested. Game left open.');
} else if (mode === 'run') await run();
else if (mode === 'status') {
  const { cdp, pid, port } = await attach();
  try {
    const api = await bind(cdp);
    console.log(JSON.stringify({ running: running(), pid, port, ...await api.read() }, null, 2));
  } finally { cdp.close(); }
} else throw new Error('Use status, run or stop');
