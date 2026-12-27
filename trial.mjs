import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { attach, local } from './game.mjs';
import { bind } from './renderer.mjs';

const args = process.argv.slice(2);
const undo = args.length === 1 && args[0] === 'undo';
if (!undo && (args.length !== 2 || args[0] === args[1])) throw new Error('Expected two distinct character names or undo');
fs.mkdirSync(local, {recursive:true});
const backup = path.join(local,'formation-trial.json');

async function trial(api) {
  const first = await api.read();
  const safe = s => !s.paused && !s.focused && s.epoch === first.epoch && s.mode === 'normal'
    && s.view === 'home' && !s.fever.running && !s.fever.ready && s.invites.length === 0;
  if (!safe(first)) throw new Error('Wait for idle normal play');
  let pair, record;
  if (undo) {
    record = JSON.parse(fs.readFileSync(backup,'utf8'));
    pair = record.pair.map((u,i) => ({...u,pos:record.pair[1-i].pos}));
  } else {
    if (fs.existsSync(backup)) throw new Error('Review the active trial before starting another');
    const base = await api.simulate([],80,null,null,30,null,first.favoriteTimes);
    if (!base || base.epoch !== first.epoch) throw new Error('Interrupted');
    pair = args.map(name => {
      const matches = base.units.filter(u => u.name === name);
      if (matches.length !== 1) throw new Error('Need a unique recruited unit');
      return matches[0];
    });
    const proposed = await api.simulate([pair.map(u=>u.id)],80,null,null,30,null,first.favoriteTimes);
    if (!proposed || proposed.epoch !== first.epoch || proposed.damage < base.damage * 1.15)
      throw new Error('Interrupted or less than 15% predicted improvement');
    record = { time:new Date().toISOString(), pair, units:base.units.map(({id,pos,element})=>({id,pos,element})),
      before:base.damage, after:proposed.damage, roster:first.roster };
  }
  for (let i=0;i<45;i++) {
    const s = await api.read();
    if (!safe(s) || s.equipped !== first.equipped || s.roster !== first.roster)
      throw new Error('Control or game state changed');
    if (s.phase === 'result') {
      if (!undo) fs.writeFileSync(backup,JSON.stringify(record,null,2),{flag:'wx'});
      const done = await api.swap(pair, first.epoch);
      if (!done) {
        if (!undo) fs.renameSync(backup, backup + '.skipped-' + Date.now());
        throw new Error('Swap not confirmed');
      }
      if (undo) fs.renameSync(backup,backup + '.restored-' + Date.now());
      console.log({ action:undo?'restored':'trial', pair:pair.map(p=>p.name), before:record.before, after:record.after });
      return;
    }
    await sleep(400);
  }
  throw new Error('No safe result window');
}

const {cdp} = await attach();
try { await trial(await bind(cdp)); } finally { cdp.close(); }
