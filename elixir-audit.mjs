import {recentEvents} from './event-log.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {local} from './game.mjs';
import {kinds} from './elixir-flow.mjs';
import {median} from './rounds.mjs';
import {confirmedPowerBatch} from './power-batch.mjs';
import {confirmedRateBatch} from './rate-batch.mjs';

function receipt(e) {
  const {item,amount,before,after}=e;
  return e.verified===true && kinds.includes(item) && e.id && Number.isSafeInteger(e.endTick) &&
    Number.isSafeInteger(amount) && amount>0 &&
    [before?.stock,before?.used,after?.stock,after?.used].every(x=>Number.isSafeInteger(x) && x>=0) &&
    before.stock-after.stock===amount && after.used-before.used===amount &&
    Number.isFinite(before.stat) && Number.isFinite(after.stat) && after.stat>before.stat;
}

// A completed write can outlive the worker that was about to log it.
// Preserve the original debit time and never emit the request token.
export function missingReceipt(saved,events,now=Date.now()) {
  const p=saved.recent,at=saved.last;
  if (saved.pending || !p?.token || !receipt(p) || !Number.isSafeInteger(at) ||
      !Number.isSafeInteger(p.now) || !(p.now<=at && at<=now) || saved.usedAt?.[p.item]!==at ||
      p.used!==p.before.used || p.stock!==p.before.stock ||
      !events.some(e=>e.event==='attached' && Date.parse(e.time)<=at)) return;
  const {id,item,name,amount,endTick,field,before,after,paired}=p;
  if (events.some(e=>e.event==='elixir' && e.id===id && e.endTick===endTick &&
      e.item===item && e.after?.used===after.used)) return;
  return {time:new Date(at).toISOString(),event:'elixir',id,item,name,amount,endTick,field,before,after,
    ...(paired?{paired}:{}),verified:true,recovered:true,fromLedger:true};
}

// Only receipts are summed across worker restarts and changes of control.
// Gross intake requires continuous inventory observations from the pilot.
export function auditElixirs(events,snapshot,since) {
  const end=Date.parse(snapshot.time);
  if (!Number.isFinite(since) || !(end>since)) throw new Error('Select a time before the snapshot');
  const rows=Object.fromEntries(kinds.map(k=>[k,{stock:snapshot.items[k],spent:0,batches:0,
    largest:0,skipped:0,skippedSinceLast:0,expired:0,insufficient:0,
    screenHits:0,perUnitBatches:0,compactBatches:0}]));
  const seen=new Set(),cost=[],audits=[],skips={};
  let first=Infinity,duplicates=0,invalid=0,confirmed=0;
  const pairs={confirmed:0,bottles:0,secondBottles:0,skipped:{},unmatched:0};
  const intervals=[];
  let prior;
  for(const e of events) {
    const at=Date.parse(e.time);
    if (!Number.isFinite(at) || at>end) continue;
    first=Math.min(first,at);
    if (at<since) continue;
    if (['paused','attached','stopped','disconnected','control-change','game-closed','round'].includes(e.event))
      prior=undefined;
    if (e.event==='elixir-pair-skipped' || (e.event==='elixir-deferred' && e.paired)) {
      const reason=e.reason||'unknown';
      pairs.skipped[reason]=(pairs.skipped[reason]||0)+1;
      prior=undefined;
    }
    if (e.event==='speed-audit' && Number.isFinite(e.elapsed)) {
      audits.push(e.elapsed);
      if (e.accepted) confirmed++;
    }
    if (e.event==='elixir-deferred' && kinds.includes(e.item)) {
      const row=rows[e.item];
      row.skipped++;
      row.skippedSinceLast++;
      const reason=e.reason || 'unknown';
      if (reason==='Elixir settlement expired') row.expired++;
      if (reason==='insufficient evidence') row.insufficient++;
      skips[reason]=(skips[reason]||0)+1;
    }
    if (e.event!=='elixir') continue;
    if (!receipt(e)) { invalid++;prior=undefined;continue; }
    const key=[e.id,e.endTick,e.item,e.after.used].join('/');
    if (seen.has(key)) { duplicates++;continue; }
    seen.add(key);
    // Count a pair only with two separately reconciled receipts in
    // this window. Never infer saved time or combine their gains.
    if (e.paired) {
      const gap=at-Date.parse(prior?.time);
      if (!e.recovered && prior && prior.endTick===e.endTick && prior.id===e.id &&
          prior.item===e.paired.item && prior.amount===e.paired.amount &&
          prior.item!==e.item && prior.after.stock===0 && gap>=0 && gap<10000) {
        pairs.confirmed++;
        pairs.bottles+=prior.amount+e.amount;
        pairs.secondBottles+=e.amount;
        intervals.push(gap);
      } else pairs.unmatched++;
    }
    prior=e.paired || e.recovered ? undefined : e;
    const item=rows[e.item];
    item.spent+=e.amount;
    item.batches++;
    item.skippedSinceLast=0;
    // Count a pricing method only on its own verified batch. An unpriced
    // recovery or a three-bottle fallback still counts as consumption.
    if (e.curve?.perUnit===true && e.curve.trials && confirmedRateBatch(e)) item.perUnitBatches++;
    if (e.batchReview?.perUnitRivals===true && e.curve?.step!=null && confirmedPowerBatch(e)) {
      item.perUnitBatches++;
      if (e.curve.middle!=null) item.compactBatches++;
    }
    item.largest=Math.max(item.largest,e.amount);
    if (e.prescreen?.saved>0) item.screenHits++;
    item.last=e.time;
    if (Number.isFinite(e.elapsed)) cost.push(e.elapsed);
  }
  const sum=field=>Object.values(rows).reduce((n,r)=>n+r[field],0);
  const minutes=(end-since)/60000;
  return {from:new Date(since).toISOString(),until:snapshot.time,startsLate:first>since,rows,
    stock:sum('stock'),spent:sum('spent'),batches:sum('batches'),invalid,duplicates,
    perMinute:+(sum('spent')/minutes).toFixed(2),medianMs:median(cost),skips,
    speed:{audits:audits.length,confirmed,medianMs:median(audits)},
    pairs:{...pairs,medianGapMs:median(intervals)},recent:snapshot.supply};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const read=name=>fs.readFileSync(path.join(local,name),'utf8');
  const snapshot=JSON.parse(read('status.json'));
  const input=process.argv[2] || '60';
  const since=/^\d+$/.test(input) ? Date.parse(snapshot.time)-Number(input)*60000 : Date.parse(input);
  const records=recentEvents(local);
  console.log(JSON.stringify(auditElixirs(records,snapshot,since),null,2));
}
