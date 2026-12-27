import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { local } from './game.mjs';
import { median } from './rounds.mjs';
import { attackReserve } from './policy.mjs';

const seconds=(a,b)=>(Date.parse(b.time)-Date.parse(a.time))/1000;
const interruption=e=>['attached','stopped','control-change','disconnected','invite','solo','fever'].includes(e.event) ||
  (e.event==='paused' && e.reason!=='dialog');

// Convert projected damage into seconds at a constant normal-round damage rate.
// Only credit each fraction after its verified dose. This is a time estimate,
// not an observation of what would have happened without the repeat.
export function breakEven(cost,steps) {
  if (!(Number.isFinite(cost) && cost>0)) return;
  let rate=0,t=0,remaining=cost;
  for (const {delay,gain} of steps) {
    if (!(Number.isFinite(delay) && delay>=t && Number.isFinite(gain) && gain>0)) return;
    if (rate*(delay-t)>=remaining) return t+remaining/rate;
    remaining-=rate*(delay-t);
    rate+=gain;
    t=delay;
  }
  if (rate>0) return t+remaining/rate;
}

// Allocate bottles in acquisition order. A pickup after the reward cannot
// displace either the starting inventory or the reward itself.
export function delivery(events,start,reward) {
  let ahead=start.receipt?.items?.attack_up,left=reward;
  if (!Number.isSafeInteger(ahead) || ahead<0 || !Number.isSafeInteger(left) || left<1) return;
  const steps=[];
  for (const e of events) {
    if (e.event==='control-change' || e.event==='paused' && ['player','grace'].includes(e.reason)) return;
    if (e.event!=='elixir' || e.item!=='attack_up') continue;
    const n=e.amount;
    if (!e.verified || !Number.isSafeInteger(n) || n<1 || !(e.before?.stock>=ahead+left) ||
        e.before.stock-n!==e.after?.stock || !(e.gain>0 && e.baseline>0)) return;
    const part=Math.min(left,Math.max(0,n-ahead));
    ahead=Math.max(0,ahead-n);
    if (part) steps.push({delay:seconds(start,e),amount:part,gain:part/n*e.gain/e.baseline});
    left-=part;
    if (!left) return steps;
  }
}

// Replay confirmed demand for one repeat cooldown after each dose. Ignore
// pickups, including all seal rewards. Overlapping windows are descriptive.
export function auditReserve(events) {
  const valid=e=>e.verified===true && Number.isSafeInteger(e.amount) && e.amount>0 &&
    Number.isSafeInteger(e.after?.stock) && e.after.stock>=0 && e.before?.stock===e.after.stock+e.amount;
  const attack=e=>e.event==='elixir' && e.item==='attack_up';
  const windows=[];
  outer: for (const [i,start] of events.entries()) {
    if (!attack(start) || !valid(start)) continue;
    let demand=0,last=0;
    for (let j=i+1;j<events.length;j++) {
      const e=events[j],age=seconds(start,e);
      if (!(age>=last) || ['attached','stopped','control-change','disconnected'].includes(e.event) ||
          e.event==='paused' && ['player','grace'].includes(e.reason)) continue outer;
      if (age>=180) {
        windows.push({stock:start.after.stock,demand});
        continue outer;
      }
      if (attack(e)) {
        if (!valid(e)) continue outer;
        demand+=e.amount;
      }
      last=age;
    }
  }
  const stocked=windows.filter(w=>w.stock>=attackReserve);
  return {threshold:attackReserve,windows:windows.length,peak:windows.length?Math.max(...windows.map(w=>w.demand)):null,
    stocked:stocked.length,exceeded:stocked.filter(w=>w.demand>w.stock).length};
}

export function auditFarm(events) {
  const intervals=[],runs=[],damages=[];
  let prior;
  for (const [i,e] of events.entries()) {
    if (!['round','fever-round','excluded-round'].includes(e.event)) continue;
    if (e.event==='round' && e.damage>0) damages.push(e.damage);
    const a=prior;
    prior=i;
    if (a===undefined || events[a].event!=='round' || e.event!=='round') continue;
    const within=events.slice(a+1,i);
    if (within.some(interruption)) continue;
    const ticks=e.endTick-events[a].endTick;
    const gap=seconds(events[a],e);
    const starts=within.filter(x=>x.event==='start');
    if (!starts.length && ticks===100 && gap>0) intervals.push(gap);
    if (starts.length!==1 || ![400,401].includes(ticks) || !(gap>0)) continue;
    const [start]=starts;
    if (!start.success || start.target!==7 || start.prediction?.item!=='attack_up') continue;
    const outcomes=within.filter(x=>x.event==='outcome' && x.action==='start');
    const [outcome]=outcomes;
    if (outcomes.length!==1 || outcome.stage!==7 || outcome.result!=='observed' || !outcome.won ||
        !outcome.inventoryConfirmed || !(seconds(start,outcome)>0)) continue;
    const reward=outcome.rewards?.find(r=>r.item==='attack_up' && !r.bonus)?.count;
    if (reward!==start.prediction.count || !(reward>0)) continue;
    const after=events.slice(a+1+within.indexOf(outcome)+1);
    const steps=delivery(after,start,reward);
    runs.push({time:start.time,gap,reward,steps});
  }
  const normal=median(intervals.slice(-100));
  const gap=median(runs.map(r=>r.gap));
  const cost=normal && gap>normal ? gap-normal : null;
  for (const run of runs) if (run.steps) run.payback=breakEven(cost,run.steps);
  const completed=runs.filter(r=>r.payback>0);
  return {normal,gap,cost,lostRounds:cost?cost/normal:null,observed:runs.length,completed:completed.length,
    reserve:auditReserve(events),latestDamage:median(damages.slice(-18)),runs};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const lines=fs.readFileSync(path.join(local,'events.jsonl'),'utf8').trim().split(/\r?\n/);
  console.log(JSON.stringify(auditFarm(lines.filter(Boolean).map(line=>JSON.parse(line))),null,2));
}
