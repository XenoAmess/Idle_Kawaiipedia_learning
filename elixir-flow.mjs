import {nearRecruit} from './rounds.mjs';

export const kinds=['crit_rate_up','crit_mult_up','attack_up','speed_up'];
const minute=60000;
const windowMs=15*minute;

// Changes between reliable reads, never estimates of loot during player
// control. Debits enter only through a verified transaction receipt.
export function observeSupply(prior,s,pid,now) {
  if (s.focused || !Number.isSafeInteger(s.epoch) || !Number.isSafeInteger(pid) || pid<1 ||
      !kinds.every(k=>Number.isSafeInteger(s.items?.[k]) && s.items[k]>=0)) return;
  const stock=Object.fromEntries(kinds.map(k=>[k,s.items[k]]));
  if (!prior || prior.pid!==pid || prior.epoch!==s.epoch || now<prior.last ||
      now-prior.last>windowMs || kinds.some(k=>stock[k]<prior.stock[k]))
    return {pid,epoch:s.epoch,since:now,last:now,stock,changes:[]};
  const changes=kinds.filter(k=>stock[k]>prior.stock[k])
    .map(item=>({at:now,item,count:stock[item]-prior.stock[item]}));
  if (!changes.length && now-prior.last<minute) return prior;
  return {...prior,last:now,stock,changes:prior.changes.filter(x=>now-x.at<windowMs).concat(changes)};
}

export function recordSpend(flow,item,result,now) {
  if (!flow || !kinds.includes(item) || result?.verified!==true || !Number.isSafeInteger(result.after?.stock) || now<flow.last || result.before?.stock!==flow.stock[item] ||
      !(result.after?.stock>=0 && result.after.stock<flow.stock[item])) return;
  const count=result.after.stock-flow.stock[item];
  return {...flow,last:now,stock:{...flow.stock,[item]:result.after.stock},
    changes:flow.changes.concat({at:now,item,count})};
}

export function supplyRates(flow,now) {
  if (!flow) return;
  const elapsed=Math.min(windowMs,Math.max(0,now-flow.since))/minute;
  const items={};
  for (const item of kinds) {
    let incoming=0,spent=0,recent=0;
    for (const x of flow.changes) {
      if (x.item!==item || now<x.at || now-x.at>=windowMs) continue;
      if (x.count<0) spent-=x.count;
      else {
        incoming+=x.count;
        if (now-x.at<5*minute) recent+=x.count;
      }
    }
    const rate=Math.max(incoming/Math.max(1,elapsed),recent/Math.max(1,Math.min(5,elapsed)));
    items[item]={incoming,spent,net:incoming-spent,rate};
  }
  return {minutes:elapsed,items};
}

// Add just one possible total beyond the dense 48-bottle preview.
// This is a price point only, never a change to spendable inventory.
export function criticalRefill(flow,pid,now) {
  if (!flow || flow.pid!==pid || !Number.isSafeInteger(flow.epoch) || now<flow.last) return;
  const refill=flow.changes.findLast(e=>e.item==='crit_rate_up' && Number.isSafeInteger(e.count) &&
    e.count>48 && e.count<=5000 && e.at<=now && now-e.at<5*minute);
  if (refill) return {amount:refill.count,epoch:flow.epoch};
}

// A busy four-type rotation can take six minutes. Size to the faster
// observed supply window plus half the existing queue, within stock.
// This is the amount to simulate. It cannot authorize consumption.
export function doseTarget(item,stock,rate=0,room=Infinity) {
  if (!Number.isSafeInteger(stock) || stock<1 || !Number.isFinite(rate) || rate<0) return 0;
  const limit=Math.min(stock,room,item==='crit_rate_up'?5000:Infinity);
  const demand=stock/2+6*rate;
  if (item==='crit_rate_up') {
    if (!(limit>=12)) return 0;
    let amount=limit>=24?24:12;
    while (amount<demand && amount*2<=limit) amount*=2;
    return amount;
  }
  if (!['attack_up','crit_mult_up'].includes(item) || limit<4) return 0;
  // Price the exact stock when the rounded proposal would exhaust it.
  const available=room>=stock ? stock : 12*Math.floor(limit/12);
  const rounded=Math.min(available,12*Math.max(4,Math.ceil(demand/12)));
  // Include a remainder smaller than the next lot in this same trial.
  return room>=stock && stock-rounded<12 ? stock : rounded;
}

// An early rejection on 26 or 39 bottles becomes unusable as soon as
// either power dose lands. Wait briefly for that exact pack to settle
// on a very fast carry. This is a scheduling hint, never a refill price.
export function pendingPack(s,saved,now) {
  const stock=s.items?.speed_up,flow=saved.flow;
  if (![26,39].includes(stock) || !s.stage20Pack || !s.rateCapped ||
      !Number.isFinite(s.smallCarrySpeed) || s.smallCarrySpeed<206*stock ||
      !Number.isSafeInteger(s.epoch) || flow?.epoch!==s.epoch || !Array.isArray(flow.changes) ||
      !(s.fever?.charge<1600) || nearRecruit(s,220)) return;
  const power=['attack_up','crit_mult_up'];
  const items=[...power,'crit_rate_up','speed_up'];
  if (!items.every(k=>Number.isSafeInteger(s.items[k]) && s.items[k]>=0 &&
      flow.stock?.[k]===s.items[k])) return;
  const last=flow.changes.findLast(e=>e.item==='speed_up');
  const at=last?.at;
  if (last?.count!==13 || !Number.isSafeInteger(at) || !(now>=at && now-at<150000) ||
      !items.slice(0,3).every(k=>flow.changes.some(e=>e.at===at && e.item===k && e.count>=50))) return;
  if (power.some(k=>s.items[k]>=24 && !flow.changes.some(e=>e.at>=at && e.item===k && e.count<0)))
    return at+150000;
}
