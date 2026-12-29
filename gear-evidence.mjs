import fs from 'node:fs';
import os from 'node:os';
import {pathToFileURL} from 'node:url';
import {gearOptions} from './gear-scout.mjs';
import {sameForecast} from './replay.mjs';
import {withReplayWorkers} from './replay-worker.mjs';
import {pairedDamage} from './rounds.mjs';
import {isDeepStrictEqual} from 'node:util';

// Damage is an estimate, not an inventory count. A 1% threshold is
// vastly larger than rounding error above 2^53. Bound the sums as well.
const damage=n=>Number.isInteger(n) && n>0 && Number.isFinite(n*160*2);
function build(snapshot) {
  const w=snapshot.world;
  // Ordinary level-ups are priced again on the live roster before any change.
  return {units:Object.values(w.units).map(u=>[u.id,u.position,u.element,u.baseAttack??null,u.trait?.value??null,u.permanentItemUses,
    w.equipment.byUnit[u.id]?.equipped??null,w.stars.byUnit[u.id]?.count??0,
    w.satellite.byUnit[u.id]?.equipped??0]),board:w.pinboard.placed,
    relics:w.relics.revision,sacraments:w.sacraments.revision,
    milestones:Object.keys(w.achievements.earned||{}).filter(k=>w.achievements.earned[k]).sort()};
}

export function provenGearPanels({native,blocks}={}) {
  const passes=h=>h?.samples===160 && Number.isFinite(h.gain) && h.gain>=.01 &&
    Number.isFinite(h.standardError) && h.standardError>=0 && h.gain>2*h.standardError &&
    Number.isInteger(h.wins) && h.wins>80 && h.wins<=160 && Array.isArray(h.halves) &&
    h.halves.length===2 && h.halves.every(v=>Number.isFinite(v) && v>0);
  return Array.isArray(native) && native.length===3 && native.every(g=>Number.isFinite(g) && g>=.01) &&
    Array.isArray(blocks) && blocks.length===2 && blocks.every((b,i)=>
      Number.isSafeInteger(b?.seedStart) && b.seedStart>=(i?blocks[0].seedStart+160:256) &&
      Number.isSafeInteger(b.seedStart+160) && passes(b.short) && passes(b.full));
}

export function gearEvidence(data) {
  const {panels,pairs}=data??{};
  if (!Array.isArray(panels) || panels.length!==3 || !Array.isArray(pairs) || pairs.length!==2 ||
      panels.some(p=>!Array.isArray(p) || p.length!==2 ||
      !p.every(damage))) throw new Error('Incomplete equipment panels');
  const native=panels.map(([a,b])=>b/a-1);
  let end=256;
  const blocks=pairs.map(pair=>{
    const seedStart=pair?.[0]?.seedStart;
    if (!Array.isArray(pair) || pair.length!==2 || !Number.isSafeInteger(seedStart) || seedStart<end ||
        !Number.isSafeInteger(seedStart+160) || pair.some(p=>p?.seedStart!==seedStart ||
          p.samples!==160 || p.seconds!==30 || p.carry!==false ||
          !Array.isArray(p.firstTen) || !Array.isArray(p.results) ||
          p.firstTen.length!==160 || p.results.length!==160)) throw new Error('Invalid gear holdout');
    end=seedStart+160;
    return {seedStart,short:pairedDamage(pair[0].firstTen,pair[1].firstTen),
      full:pairedDamage(pair[0].results,pair[1].results)};
  });
  return {native,blocks,eligible:provenGearPanels({native,blocks})};
}

// The game computes only a small live control. The current roster and
// candidate are priced on isolated copies, using the same native estimator.
export async function priceGear(snapshot,change,control,workers,budgetMs) {
  const estimates=await compareGear(snapshot,change,control,workers,budgetMs);
  if (!estimates.every(({before,after})=>after>=before*1.01))
    throw new Error('Insufficient current gear gain');
  return estimates;
}

// Retention compares the worn item to its exact prior alternative.
// Keep negative and inconclusive gains so the old veto can expire.
export async function compareGear(snapshot,change,control,workers=withReplayWorkers,budgetMs=8000) {
  const deadline=performance.now()+budgetMs;
  return workers(snapshot,async send=>{
    const remaining=deadline-performance.now();
    if (!(remaining>0)) throw new Error('Equipment review timed out');
    // Queue the long comparisons first. The 40-sample control can run as
    // soon as one of the two shorter tasks releases a worker.
    const prices=Promise.all([
      control(),
      ...[30,10].map(async seconds=>{
        const [before,after]=await Promise.all([null,change].map(async gear=>
          (await send({gear,seconds,samples:160,gearPanel:true})).damage));
        if (![before,after].every(damage)) throw new Error('Invalid equipment comparison');
        return {seconds,before,after};
      }),
      send({seconds:30,samples:40,gearPanel:true})
    ]);
    let timer;
    try {
      const timeout=new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(new Error('Equipment review timed out')),remaining);
      });
      const [live,long,short,reference]=await Promise.race([prices,timeout]);
      if (!live || !sameForecast(live,reference)) throw new Error('Live gear control mismatch');
      return [short,long];
    } finally { clearTimeout(timer); }
  });
}

export async function reviewGear(snapshot,name,slot,to,start,workers=withReplayWorkers) {
  const options=gearOptions(snapshot).filter(c=>c.name===name && c.slot===slot && c.to===to);
  if (options.length!==1 || !Number.isSafeInteger(start) || start<256 || !Number.isSafeInteger(start+320) ||
      !Number.isSafeInteger(snapshot.epoch) || snapshot.epoch<0 || !Number.isFinite(Date.parse(snapshot.time)))
    throw new Error('Expected one available same-quality swap and a new seed range');
  const [change]=options;
  return workers(snapshot,async send=>{
    if (!snapshot.reference || !sameForecast(snapshot.reference,await send({seconds:30,samples:40})))
      throw new Error('Native gear control mismatch');
    const panels=await Promise.all([10,30,60].map(seconds=>Promise.all([null,change].map(async gear=>
      (await send({gear,seconds,samples:160})).damage))));
    const pairs=await Promise.all([start,start+160].map(seedStart=>Promise.all([null,change].map(gear=>
      send({gear,frames:true,seedStart,samples:160})))));
    if (pairs.some((pair,i)=>pair.some(p=>p.seedStart!==start+i*160))) throw new Error('Wrong replay seeds');
    const data={time:snapshot.time,epoch:snapshot.epoch,build:build(snapshot),change,panels,pairs};
    return {...data,...gearEvidence(data)};
  });
}

export function confirmGearEvidence(data,snapshot,epoch,now) {
  const age=now-Date.parse(data?.time);
  if (!snapshot?.pool || !Number.isSafeInteger(epoch) || epoch<0 || data?.epoch!==epoch || !(age>=0 && age<900000) ||
      !isDeepStrictEqual(build(snapshot),data.build) ||
      !gearOptions(snapshot).some(c=>isDeepStrictEqual(c,data.change))) return;
  const evidence=gearEvidence(data);
  if (evidence.eligible) return evidence;
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  os.setPriority(0,os.constants.priority.PRIORITY_BELOW_NORMAL);
  const [file,name,slot,to,start]=process.argv.slice(2);
  const snapshot=JSON.parse(fs.readFileSync(file,'utf8'));
  console.log(JSON.stringify(await reviewGear(snapshot,name,slot,to,Number(start))));
}
