import {pathToFileURL} from 'node:url';
import {readEvents} from './event-log.mjs';
import {local} from './game.mjs';
import {median} from './rounds.mjs';

const boundary=new Set(['row-applied','row-deferred','roster-or-formation-change','control-change',
  'log-gap','paused','disconnected','crashed']);
const mean=a=>a.reduce((sum,x)=>sum+x,0)/a.length;

// Consecutive observations share buffs and cooldowns. Report descriptive changes only.
// Include the final ordinary fight that earned a collection upgrade,
// but retain its marker and never mix FEVER or a partial opening into it.
function window(events,index,direction,limit,roster) {
  const samples=[],seen=new Set();
  let gear=0,build=0,doses=0,bottles=0,attached=0,fever=0,partial=0,reason='log end';
  for (let i=index+direction;events[i];i+=direction) {
    const e=events[i],k=e.event;
    if (boundary.has(k)) { reason=k;break; }
    if (k==='stopped' && events[i-1]?.event!=='maintenance') {reason='stopped';break;}
    if (k==='attached') attached++;
    if (k==='gear-change') gear++;
    if (k==='progress-change') build++;
    if (k==='elixir' && e.verified) {
      doses++;
      if (Number.isSafeInteger(e.amount) && e.amount>0) bottles+=e.amount;
    }
    if (!['round','excluded-round','fever-round'].includes(k)) continue;
    if (e.roster!==roster) { reason='roster';break; }
    if (e.feverRound || k==='fever-round') { fever++;continue; }
    const reward=k==='excluded-round' && e.reason==='build' && e.collectionDrops?.length>0;
    if ((k!=='round' && !reward) || !(e.firstLeft>=6.5 && e.firstLeft<=10.01) ||
        !Number.isSafeInteger(e.endTick) || !(e.damage>0 && Number.isFinite(e.damage))) {
      partial++;
      continue;
    }
    if (seen.has(e.endTick)) continue;
    if (samples.length && (e.endTick-samples.at(-1).endTick)*direction<0) { reason='clock';break; }
    seen.add(e.endTick);
    samples.push({time:e.time,endTick:e.endTick,damage:e.damage,levels:e.levels,reward:!!reward,
      gear,build,doses,bottles,attached,fever,partial});
    if (samples.length===limit) {reason='limit';break;}
  }
  return {samples,reason};
}

function summary(samples) {
  const {endTick,damage,reward,...edge}=samples.at(-1);
  const values=samples.map(x=>x.damage).sort((a,b)=>a-b);
  return {...edge,collectionRounds:samples.filter(x=>x.reward).length,mean:mean(values),
    median:median(values),low:values[0],high:values.at(-1),trimmed:mean(values.slice(1,-1))};
}

export function rowResults(events,limit=24) {
  if (!Number.isSafeInteger(limit) || limit<4 || limit>240) throw Error('Expected 4–240 rounds per side');
  const index=events.findLastIndex(e=>e.event==='row-applied' && e.verified===true);
  if (index<0) return;
  const e=events[index],change=events[index+1];
  const native=e.gains?.find(x=>x.seconds===10);
  const result={time:e.time,requested:limit,forecast:native?.gain,forecastSamples:native?.samples};
  const elapsed=Date.parse(change?.time)-Date.parse(e.time);
  if (change?.event!=='roster-or-formation-change' || !Number.isSafeInteger(change.roster) ||
      change.roster<1 || !(elapsed>=0 && elapsed<=5000)) return {...result,reason:'missing formation receipt'};
  const a=window(events,index,-1,limit,change.roster);
  const b=window(events,index+1,1,limit,change.roster);
  const n=Math.min(a.samples.length,b.samples.length);
  Object.assign(result,{available:[a.samples.length,b.samples.length],boundaries:[a.reason,b.reason],perSide:n});
  if (n<4) return {...result,reason:'insufficient ordinary rounds'};
  const before=summary(a.samples.slice(0,n)),after=summary(b.samples.slice(0,n));
  const observed=Object.fromEntries(['mean','median','trimmed'].map(k=>[k,after[k]/before[k]-1]));
  return {...result,before,after,observed};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const limit=Number(process.argv[2]??24);
  console.log(JSON.stringify(rowResults(readEvents(local),limit)??{reason:'no verified formation change'},null,2));
}
