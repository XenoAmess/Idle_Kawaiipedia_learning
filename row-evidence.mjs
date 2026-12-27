import fs from 'node:fs';
import {isDeepStrictEqual} from 'node:util';
import {pathToFileURL} from 'node:url';

// Reconstruct absolute paired differences before pooling. Per-batch gains
// and standard errors use different denominators. Saved baseline means
// are rounded to whole damage points, so the result is approximate.
export function poolPaired(groups) {
  if (!Array.isArray(groups) || !groups.length) throw new Error('Missing paired comparisons');
  let samples=0,wins=0,base=0,delta=0,sumSquares=0;
  for (const h of groups) {
    const count=h?.samples,control=h?.mean?.[0];
    if (!Number.isSafeInteger(count) || count<4 || count%2 || !Number.isInteger(h.wins) ||
        h.wins<0 || h.wins>count || !Number.isFinite(control) || control<=0 ||
        !Number.isFinite(h.gain) || !Number.isFinite(h.standardError) || h.standardError<0)
      throw new Error('Invalid paired result');
    const d=control*h.gain, weight=count/(samples+count);
    sumSquares+=count*(count-1)*(control*h.standardError)**2+
      (d-delta)**2*samples*weight;
    base+=(control-base)*weight;
    delta+=(d-delta)*weight;
    samples+=count;
    wins+=h.wins;
  }
  const gain=delta/base,standardError=Math.sqrt(sumSquares/(samples-1)/samples)/base;
  if (!Number.isFinite(gain) || !Number.isFinite(standardError)) throw new Error('Invalid aggregate');
  return {samples,wins,gain,standardError,positive:wins>samples/2 && gain>2*standardError};
}

// This report cannot authorize a formation change. Include failed trials
// and disclose the outcomes of every distinct block, in seed order.
export function summarizeRows(reports) {
  if (reports.length<2) throw new Error('Expected multiple row audits');
  const first=reports[0],blocks=[];
  let end=0;
  for (const r of reports.toSorted((a,b)=>a.holdout?.seedStart-b.holdout?.seedStart)) {
    const {seedStart,samples}=r.holdout || {};
    if (!r.guard?.formation || !r.guard.positions || !Number.isInteger(r.guard.epoch) ||
        !r.before?.length || r.after?.length!==r.before.length ||
        ['guard','before','after','from','to'].some(k=>!isDeepStrictEqual(r[k],first[k])))
      throw new Error('Mismatched formation or control period');
    if (!Number.isSafeInteger(seedStart) || seedStart<260 || seedStart<end ||
        !Number.isSafeInteger(samples) || samples<48 || samples>160 || !Number.isSafeInteger(seedStart+samples) ||
        !Array.isArray(r.frames) || r.frames.length!==2 || r.frames.some(h=>h?.samples!==samples) ||
        typeof r.eligible!=='boolean' || !Number.isFinite(Date.parse(r.time)))
      throw new Error('Incomplete or overlapping row evidence');
    end=seedStart+samples;
    blocks.push({time:r.time,seedStart,samples,passed:r.eligible});
  }
  const [firstTen,full]=[0,1].map(i=>poolPaired(reports.map(r=>r.frames[i])));
  return {blocks,firstTen,full};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const reports=process.argv.slice(2).map(file=>JSON.parse(fs.readFileSync(file,'utf8')));
  console.log(JSON.stringify(summarizeRows(reports),null,2));
}
