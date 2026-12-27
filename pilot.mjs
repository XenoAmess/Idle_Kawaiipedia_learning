import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { attach, local, ended } from './game.mjs';
import { bind } from './renderer.mjs';
import { Policy } from './policy.mjs';
import { Journal } from './journal.mjs';
import { Evidence } from './evidence.mjs';
import { RoundTracker } from './rounds.mjs';
import { Dosing } from './dosing.mjs';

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
  const ledger = file('doses.json');
  const dosing = new Dosing(fs.existsSync(ledger) ? JSON.parse(fs.readFileSync(ledger,'utf8')) : {}, saved=>{
    fs.writeFileSync(ledger+'.tmp',JSON.stringify(saved));
    fs.renameSync(ledger+'.tmp',ledger);
  });
  if (fs.existsSync(checkpoint)) {
    const saved = JSON.parse(fs.readFileSync(checkpoint, 'utf8'));
    if (saved.soloAt && typeof saved.soloAt === 'object') policy.soloAt = saved.soloAt;
    for (const key of ['lastGear','lastSeal','lastSolo','gearId'])
      if (Number.isFinite(saved[key])) policy[key] = saved[key];
  }
  let lastLog = 0, lastState, failures = 0, attachedPid;
  try {
    while (!fs.existsSync(stop)) {
      let client;
      try {
        client = await attach();
        attachedPid = client.pid;
        const api = await bind(client.cdp);
        const evidence = new Evidence();
        let forecastAt = 0;
        let lastFormation;
        let lastEquipment;
        const rounds = new RoundTracker();
        dosing.rounds = [];
        policy.damage = [];
        policy.forecast = null;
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
          const outcomes = evidence.update(s, now);
          if (s.fever.running) {
            policy.forecast = null;
            forecastAt = now + 5000;
          }
          for (const outcome of outcomes) {
            logEvent(outcome);
            if (outcome.result === 'observed' && ['recruit','equip','solo'].includes(outcome.action)) {
              forecastAt = now + 10000;
              policy.forecast = null;
            }
          }
          if (lastFormation && (s.formation !== lastFormation || s.equipped !== lastEquipment)) {
            policy.damage = [];
            policy.forecast = null;
            forecastAt = now + 10000;
            logEvent({ event: s.formation !== lastFormation ? 'roster-or-formation-change' : 'gear-change',
              roster: s.roster });
          }
          lastFormation = s.formation;
          lastEquipment = s.equipped;
          const sample = rounds.observe(s);
          dosing.record(s,sample);
          if (sample) {
            const recent = dosing.saved.recent;
            if (recent && sample.event === 'round' && s.contributions)
              sample.recipient = { id:recent.id, damage:s.contributions[recent.id] || 0 };
            logEvent(sample);
          }
          if (sample?.event === 'round') {
            policy.damage.push(sample.damage);
            if (policy.damage.length > 18) policy.damage.shift();
          }
          const { equipped, formation, contributions, ...publicState } = s;
          fs.writeFileSync(file('status.json'), JSON.stringify({ time: new Date().toISOString(),
            ...publicState, forecast: policy.forecast, estimate: policy.estimate() }));
          const req = policy.decide(s, now);
          let success = false;
          if (req && !fs.existsSync(stop)) {
            success = await api.click(req);
            if (success) evidence.expect(s, req, now, policy.estimate());
            policy.done(s, req, success, Date.now());
            if (success && req.action === 'solo') {
              policy.damage = [];
              forecastAt = now + 35000;
            }
            if (success && ['start','back','solo'].includes(req.action)) {
              const { lastGear, lastSeal, gearId, lastSolo, soloAt } = policy;
              fs.writeFileSync(checkpoint, JSON.stringify({ lastGear, lastSeal, gearId, lastSolo, soloAt }));
            }
            logEvent({ event: req.action, target: req.value, success, changes: s.changes, prediction:req.prediction });
          } else if (now >= forecastAt && !s.paused && !s.fever.running &&
                     s.mode === 'normal' && s.view === 'home' && !policy.job) {
            const sim = await api.forecast();
            policy.forecast = sim?.damage ?? null;
            policy.candidates = sim?.candidates ?? [];
            if (sim) logEvent({ event: 'forecast', damage: sim.damage, solo:sim.candidates.length });
            forecastAt = now + (sim ? 300000 : 15000);
          } else if (!policy.job && now >= policy.next) {
            const event = await dosing.attempt(api,s,now,()=>fs.existsSync(stop));
            if (event) logEvent(event);
            if (event?.event === 'elixir') {
              policy.damage = [];
              policy.forecast = null;
              policy.candidates = [];
              forecastAt = 0;
              outcomes.push({...event,action:'elixir',result:event.verified?'observed':'unconfirmed'});
            }
          }
          journal.record(s, policy, req, success, now, outcomes);
          await sleep(policy.job ? 500 : 2400);
        }
      } catch (err) {
        policy.job = null;
        if (attachedPid && ended(attachedPid)) {
          logEvent({ event: 'game-closed' });
          break;
        }
        logEvent({ event: 'disconnected', message: err.message.slice(0,240) });
        if (++failures >= 4) throw err;
        await sleep(3500);
      } finally { client?.cdp.close(); }
    }
  } finally {
    fs.rmSync(lock, { force: true });
    logEvent({ event: 'stopped' });
    journal.stop();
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
    const { equipped, formation, contributions, ...state } = await api.read();
    console.log(JSON.stringify({ running: running(), pid, port, ...state }, null, 2));
  } finally { cdp.close(); }
} else throw new Error('Use status, run or stop');
