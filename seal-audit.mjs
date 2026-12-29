import {recentEvents} from './event-log.mjs';
import { battleSeal } from './seals.mjs';
import { pathToFileURL } from 'node:url';
import { local } from './game.mjs';
import { nextBattle } from './carry.mjs';
import { median } from './rounds.mjs';

const models=['decision','baseline','base50','withCarry','carry50','withSurge','surge50','frame','frame50'];
const positive=n=>Number.isFinite(n) && n>0;
const time=e=>Date.parse(e.time);

export function matchSealPrediction(window) {
  const round=window[0],outcome=window.at(-1);
  const starts=window.filter(e=>e.event==='start');
  const predictions=window.filter(e=>e.event==='seal-projection');
  if (round?.event!=='round' || starts.length!==1 || predictions.length!==1) return;
  const [start]=starts,[prediction]=predictions;
  const {stage,endTick,remaining,model}=prediction;
  const epoch=start.receipt?.epoch;
  if (!Number.isInteger(epoch) || !Number.isInteger(endTick) || endTick!==round.endTick ||
      !(battleSeal(stage) && start.target===stage && outcome.target===stage) ||
      outcome.resumed || outcome.forecast!==start.receipt.forecast ||
      !(remaining>1 && remaining<=30) || window.indexOf(start)>window.indexOf(prediction) ||
      !(time(round)<=time(start) && time(start)<time(prediction) && time(prediction)<time(outcome)) ||
      !(time(prediction)-time(start)<26000 && time(outcome)-time(start)<60000)) return;
  const observed=nextBattle({stage,endTick,last:round.damage,time:time(start),epoch},window);
  if (observed?.stage!==stage || !positive(observed.actual) || observed.actual!==outcome.damage) return;
  const estimates=Object.fromEntries(models.map(k=>[k,k==='decision'?outcome.forecast:model?.[k]]));
  if (!models.every(k=>positive(estimates[k]))) return;
  const detail=start.sealEstimate;
  if (detail?.estimate===outcome.forecast && Number.isInteger(detail.rounds) && detail.rounds>0 &&
      detail.rounds<=18 && positive(detail.native) && positive(detail.observed) &&
      detail.weight===Math.min(5,detail.rounds)*0.06 &&
      Math.round(detail.native*(1-detail.weight)+detail.observed*detail.weight)===detail.estimate &&
      Math.round(detail.native*0.7+detail.observed*0.3)===detail.fixedWeight) {
    estimates.nativeAtDecision=detail.native;
    estimates.fixedWeight=detail.fixedWeight;
    estimates.scaledWeight=detail.estimate;
  }
  const hz=model?.frameHz,range=model?.frameRange;
  const tagged=Number.isSafeInteger(hz) && hz>0;
  const band=tagged && Array.isArray(range) && range.length===4 &&
    range.every((n,i)=>positive(n) && (!i || n>=range[i-1])) &&
    range[1]<=model.frame50 && model.frame50<=range[2] &&
    range[0]<=model.frame && model.frame<=range[3];
  return {stage,endTick,leadMs:time(outcome)-time(prediction),actual:observed.actual,
    ...(tagged?{frameHz:hz}:{}),...(band?{frameRange:range}:{}),
    error:Object.fromEntries(Object.entries(estimates).map(([k,v])=>[k,v-observed.actual]))};
}

// Score the recorded live predictions only. A later replay must not become a holdout.
export function auditSeals(events) {
  const rows=[],seen=new Set();
  let window=[];
  for (const e of events) {
    if (e.event==='round') window=[e];
    else if (window.length) window.push(e);
    if (e.event!=='outcome' || e.action!=='start') continue;
    const match=matchSealPrediction(window);
    const key=window[0]?.time+'/'+match?.endTick;
    if (match && !seen.has(key)) {
      seen.add(key);
      rows.push(match);
    }
    window=[];
  }
  const summary=[],coverage=[];
  // Compare all models on the same launch group. Never assign a tick
  // rate to historical predictions whose worker did not report one.
  const groups=Map.groupBy(rows,r=>r.stage+'/'+(r.frameHz??'unknown'));
  for (const records of groups.values()) {
    const {stage,frameHz}=records[0];
    const groupKey={stage,...(frameHz?{frameHz}:{})};
    const band=records.filter(r=>r.frameRange);
    if (band.length) {
      const below=i=>band.filter(r=>r.actual<r.frameRange[i]).length;
      const above=i=>band.filter(r=>r.actual>r.frameRange[i]).length;
      coverage.push({...groupKey,samples:band.length,belowMin:below(0),belowMiddle:below(1),
        insideMiddle:band.length-below(1)-above(2),aboveMiddle:above(2),aboveMax:above(3)});
    }
    for (const model of [...models,'nativeAtDecision','fixedWeight','scaledWeight']) {
      const group=records.filter(r=>Number.isFinite(r.error[model]));
      const samples=group.length;
      if (!samples) continue;
      const errors=group.map(r=>r.error[model]);
      const pct=group.map(r=>100*r.error[model]/r.actual);
      summary.push({...groupKey,model,samples,mae:Math.round(errors.reduce((n,v)=>n+Math.abs(v),0)/samples),
        meanAbsPct:+(pct.reduce((n,v)=>n+Math.abs(v),0)/samples).toFixed(3),
        medianSignedPct:+median(pct).toFixed(3),over:errors.filter(e=>e>0).length});
    }
  }
  return {rows,summary,coverage};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const events=recentEvents(local);
  console.log(JSON.stringify(auditSeals(events),null,2));
}
