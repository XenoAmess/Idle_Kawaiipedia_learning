import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { attach } from './game.mjs';
import { bind } from './renderer.mjs';
import { rowElement } from './elements.mjs';

// Recommend only. Preserve the carry's position and avoid breaking other full matching rows.
export function plans(units, limit = 12) {
  const row = u => Math.floor(u.pos / 5);
  const group = u => units.filter(x => row(u) === row(x));
  const complete = u => !!rowElement(group(u));
  const fits = (u,lead) => u.element===lead.element || u.element==='light';
  const sorted = [...units].sort((a,b) => b.dps - a.dps);
  const lead = sorted.find(u => u.element!=='light' && !complete(u) && group(u).length === 5 &&
    group(u).filter(x => fits(x,u)).length >= 3);
  if (!lead) return [];
  const gaps = group(lead).filter(x => !fits(x,lead))
    .sort((a,b) => Math.abs(a.pos - lead.pos) - Math.abs(b.pos - lead.pos));
  const donors = units.filter(u => fits(u,lead) && row(u) !== row(lead) && !complete(u));
  function rank(donor, gap) {
    const direction = donor.target.split(' ');
    const adjacent = Math.abs(lead.pos - gap.pos) === 1;
    const supports = direction.includes('row') ||
      (adjacent && direction.includes(lead.pos > gap.pos ? 'right' : 'left'));
    return (supports ? 2 : 0) + (donor.dps || 0) / Math.max(lead.dps,1);
  }
  function fill(i, chosen, score) {
    if (i === gaps.length) return [{ swaps:chosen, score }];
    const gap = gaps[i];
    return donors.filter(u => !chosen.some(pair => pair[1] === u.id))
      .flatMap(u => fill(i+1, [...chosen, [gap.id,u.id]], score+rank(u,gap)));
  }
  return fill(0, [], 0).sort((a,b) => b.score - a.score).slice(0,limit).map(x => x.swaps);
}

async function compare(api) {
  const state = await api.read();
  if (state.paused || state.fever.running || state.view !== 'home' || state.mode !== 'normal')
    throw new Error('Game busy or FEVER in progress');
  let initial;
  const signature = result => JSON.stringify(result.units.map(u => [u.id,u.pos,u.element]));
  async function measure(swaps, samples) {
    await sleep(80);
    const result = await api.simulate(swaps,samples,null,null,30,null,state.favoriteTimes);
    if (!result || result.epoch !== state.epoch || (initial && signature(result) !== signature(initial)))
      throw new Error('Control or roster changed. Discard comparison.');
    return result;
  }
  initial = await measure([], 8);
  const queue = [];
  for (const swaps of plans(initial.units)) {
    const {damage} = await measure(swaps, 8);
    queue.push({swaps,damage});
  }
  const baseline = (await measure([],48)).damage;
  const finalists = [];
  for (const {swaps} of queue.sort((a,b)=>b.damage-a.damage).slice(0,3)) {
    const result = await measure(swaps,48);
    const names = swaps.map(pair => pair.map(id=>initial.units.find(u=>u.id===id).name));
    finalists.push({ swaps:names, damage:result.damage, gainPercent:+((result.damage/baseline-1)*100).toFixed(2) });
  }
  const end = await api.read();
  if (state.equipped !== end.equipped || end.epoch !== state.epoch || end.roster !== state.roster)
    throw new Error('Game changed during comparison');
  return { baseline, samples:48, screened:queue.length, finalists:finalists.sort((a,b)=>b.damage-a.damage) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const {cdp} = await attach();
  try { console.log(JSON.stringify(await compare(await bind(cdp)),null,2)); }
  finally { cdp.close(); }
}
