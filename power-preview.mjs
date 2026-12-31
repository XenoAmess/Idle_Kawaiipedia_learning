import os from 'node:os';
import { Worker, parentPort, workerData, isMainThread } from 'node:worker_threads';
import { withReplayWorkers } from './replay-worker.mjs';
import { loadEstimator } from './replay.mjs';

// Run a full native series per variant. Splitting the seeds across
// workers would reset warm state and change the floating-point sums.
export function powerSeries(factory,{world,stats,rows},id,base,seconds=30,samples=40) {
  const positions=new Map(Object.values(world.units).map(u=>[u.id,u.position]));
  const dealt=new Map();
  const {steps}=factory(world,seconds,{getBaseStats:u=>u.id===id?base:stats[u.id],
    getRowBonuses:()=>new Map(rows)})(positions,samples,dealt);
  const counters={};
  let screen,damage;
  for (let n=1;n<=samples;n++) {
    for (const _ of steps(n-1)) { /* native generator */ }
    if (n!==8 && n!==samples) continue;
    counters[n]=[...dealt].map(([key,v])=>[String(key),v]);
    const total=Math.round([...dealt.values()].reduce((dps,v)=>dps+v/n/seconds,0)*seconds);
    if (n===8) screen=total;
    else damage=total;
  }
  return {screen,damage,counters};
}

if (!isMainThread && workerData?.power) {
  const {formationEstimator}=await loadEstimator({recruit:true});
  parentPort.on('message',({id,base,seconds,samples,snapshot=workerData.power})=>
    parentPort.postMessage(powerSeries(formationEstimator,snapshot,id,base,seconds,samples)));
}

// Long openings can absorb a slow first panel. Reserve more than the
// midpoint gate for the independent live check, final reads and write.
export function powerBudget(first,remaining,stock,count,overlap=false) {
  const left=Math.min(first,remaining);
  // With a long first opening we can run the last independent live
  // panel during the workers' tail. Leave 2.7s for validation and write.
  if (overlap && Number.isFinite(first) && first>=9 && Number.isFinite(remaining) && left>=6 &&
      Number.isSafeInteger(stock) && stock>=4 && stock<24 &&
      count===(Math.floor(stock/4)===3?4:5))
    return Math.min(6200,Math.floor(left*1000)-2700);
  if (!Number.isFinite(left) || left<8) return 3000;
  // The small curve also prices three rivals and two quarter steps
  // (one when the first step is already the three-bottle panel). It
  // still needs a separate live full dose after the workers return.
  if (Number.isSafeInteger(stock) && stock>=4 && stock<24 &&
      count===(Math.floor(stock/4)===3?4:5))
    return Math.min(4400,Math.floor(left*1000)-5000);
  if (count!==5 || !(stock>=24)) return 3000;
  // The live control, full stack and eight-draw check run alongside
  // these five panels. Reserve 2.5 s on the shorter settlement clock.
  if (overlap && first>=9 && stock<=96 && Number.isSafeInteger(stock))
    return Math.min(7200,Math.floor(left*1000)-2500);
  return Math.min(5200,Math.floor(left*1000)-3600);
}

function settings(snapshot,count) {
  return {count:Math.min(count,5,Math.floor(os.availableParallelism()/4)),limit:5,
    spawn:()=>new Worker(import.meta.filename,{workerData:{power:snapshot},
      execArgv:['--experimental-vm-modules','--no-warnings']})};
}

async function prices(send,variants,budget) {
  let timer;
  try {
    return await Promise.race([Promise.all(variants.map(send)),new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(Error('Power preview timeout')),budget);
    })]);
  } finally { clearTimeout(timer); }
}

export function parallelPanels(snapshot,variants,budget=3000) {
  return withReplayWorkers(null,send=>prices(send,variants,budget),settings(snapshot,variants.length));
}

// Reuse only the loaded estimator, once, in the same settlement. All
// workers receive the new world and new base stats for the second dose.
export function powerSession(workers=withReplayWorkers,lifetime=4500) {
  let idle;
  return (snapshot,variants,budget,first,trace)=>{
    if (os.availableParallelism()<16) return;
    const {epoch,endTick,formation,equipped,progress,items}=first;
    const item=variants[0].item,other=item==='attack_up'?'crit_mult_up':'attack_up';
    const previous=idle;
    idle=undefined;
    if (previous) {
      if (previous.item===other && items?.[other]===0 && previous.progress!==progress &&
          previous.epoch===epoch && previous.endTick===endTick && previous.formation===formation &&
          previous.equipped===equipped && performance.now()<previous.expires) {
        trace.reused=true;
        previous.release({variants:variants.map(v=>({...v,snapshot})),budget});
        return previous.pool;
      }
      previous.release();
    }
    const options=settings(snapshot,variants.length);
    if (options.count!==5 || !Number.isSafeInteger(epoch) || !Number.isSafeInteger(endTick) ||
        !progress || !(items?.[other]>=24) || !(first.resultLeft>=8))
      return workers(null,send=>prices(send,variants,budget),options);
    const start=Promise.withResolvers();
    const pool=workers(null,async send=>{
      const result=await prices(send,variants,budget);
      const next=Promise.withResolvers();
      const ticket=idle={item,epoch,endTick,formation,equipped,progress,pool,
        expires:performance.now()+lifetime,release:next.resolve};
      const timer=setTimeout(ticket.release,lifetime);
      start.resolve(result);
      try {
        const request=await next.promise;
        if (request) return await prices(send,request.variants,request.budget);
      } finally {
        if (idle===ticket) idle=undefined;
        clearTimeout(timer);
      }
    },options);
    pool.catch(start.reject);
    return start.promise;
  };
}

// The live carry dose is also computed offline. An exact match
// of both complete panels is required before using any other prices.
export function samePanels(expected,actual,size) {
  if (!Number.isSafeInteger(size) || size<3) return false;
  return [8,40].every(n=>{
    const key=n===8?'screen':'damage',a=expected?.counters?.[n],b=actual?.counters?.[n];
    return Number.isInteger(expected?.[key]) && expected[key]>0 && expected[key]===actual?.[key] &&
      Array.isArray(a) && a.length===size && Array.isArray(b) && b.length===size &&
      new Set(a.map(entry=>entry?.[0])).size===size &&
      a.every((entry,i)=>Array.isArray(entry) && entry.length===2 && typeof entry[0]==='string' &&
        Number.isFinite(entry[1]) && entry[1]>=0 && Array.isArray(b[i]) && b[i].length===2 &&
        entry[0]===b[i][0] && entry[1]===b[i][1]);
  });
}

// Validate the arithmetic of every returned price, including the smaller
// doses that only have an independent live check at eight samples.
function validPrice(panel,roster,seconds=30,samples=40) {
  return [8,samples].every(n=>{
    const total=panel?.[n===8?'screen':'damage'],rows=panel?.counters?.[n];
    return Number.isInteger(total) && total>0 && Array.isArray(rows) && rows.length===roster &&
      rows.every(row=>Array.isArray(row) && row.length===2 && typeof row[0]==='string' &&
        Number.isFinite(row[1]) && row[1]>=0) &&
      new Set(rows.map(([id])=>id)).size===roster &&
      Math.round(rows.reduce((sum,[,v])=>sum+v/n/seconds,0)*seconds)===total;
  });
}

// Different runtimes can round a constant bystander one representable
// double apart. Only substitute a single unchanged, untargeted unit,
// with identical 8-seed counters, identical rounded DPS and exactly zero
// delta on both sides. Recompute every team total before and after.
export function constantBystander(control,live,prices,index,ids,size) {
  const rows=p=>p?.counters?.[40];
  const checked=prices?.[index];
  if (!Array.isArray(prices) || prices.length<4 || !checked ||
      !Array.isArray(ids) || ids.length!==3 || new Set(ids).size!==3 ||
      !Number.isSafeInteger(size) || size<4 ||
      ![control,live,...prices].every(p=>validPrice(p,size)) ||
      !ids.every(id=>rows(live).some(([key])=>key===id))) return;
  const differences=rows(live).flatMap(([id,v],i)=>
    rows(checked)[i][0]!==id || rows(checked)[i][1]!==v ? [i] : []);
  if (differences.length!==1) return;
  const i=differences[0],[id,v]=rows(live)[i],u=rows(checked)[i][1];
  if (ids.includes(id) || !(v>0 && u>0) || Math.round(v/40/30)!==Math.round(u/40/30)) return;
  const [a,b]=new BigUint64Array(new Float64Array([v,u]).buffer);
  if (a-b!==1n && b-a!==1n) return;
  const prefix=live.counters[8][i][1];
  const fixed=(p,value)=>rows(p)[i][0]===id && rows(p)[i][1]===value &&
    p.counters[8][i][0]===id && p.counters[8][i][1]===prefix;
  if (!fixed(control,v) || !fixed(live,v) || !prices.every(p=>fixed(p,u))) return;
  const resolved=prices.map(p=>({...p,counters:{...p.counters,40:rows(p).with(i,[id,v])}}));
  if (resolved.every(p=>validPrice(p,size)) && samePanels(live,resolved[index],size)) return resolved;
}

export async function previewPower(capture,first,plans,stock,run=parallelPanels,trace={},target=stock) {
  const {epoch,endTick,favoriteTimes,roster}=first;
  const tick=performance.now();
  if (run===parallelPanels && os.availableParallelism()<16) return;
  try {
    const input=await capture({epoch,endTick,favoriteTimes,plans,stock,target});
    if (!input?.snapshot || input.variants?.length!==plans.length || ![4,5].includes(plans.length) ||
        !plans.every((p,i)=>['id','item','amount'].every(k=>p[k]===input.variants[i][k]))) return;
    const budget=powerBudget(first.resultLeft,input.remaining,stock,plans.length,trace.overlapFull===true);
    trace.capture=Math.round(performance.now()-tick);
    trace.budget=budget;
    const panels=await run(input.snapshot,input.variants,budget,first,trace);
    if (panels?.length!==plans.length || !panels.every(p=>validPrice(p,roster))) return;
    trace.valid=true;
    return {panels,elapsed:Math.round(performance.now()-tick)};
  } catch (error) {
    if (error?.message==='Power preview timeout') trace.timeout=true;
    return;
  } finally {
    trace.elapsed=Math.round(performance.now()-tick);
  }
}

// Run both sides of the extra speed horizons during the live 30 s trials.
// Start the two longest series first. No partial batch or shared worker state.
export async function previewSpeed(capture,first,plan,run=parallelPanels) {
  const {epoch,endTick,favoriteTimes,roster}=first;
  const stock=first.items?.speed_up,at=performance.now();
  if (run===parallelPanels && os.availableParallelism()<20) return;
  if (!plan?.id || plan.item!=='speed_up' || plan.amount!==stock ||
      !Number.isSafeInteger(stock) || stock<20 || stock>192) return;
  try {
    const input=await capture({epoch,endTick,favoriteTimes,plans:[plan],stock});
    const trial=input?.variants?.[0],base=input?.snapshot?.stats?.[plan.id];
    if (input?.variants?.length!==1 || !base || !trial?.base ||
        ['id','item','amount'].some(k=>trial[k]!==plan[k]) ||
        !Number.isFinite(base.speed) || trial.base.speed!==base.speed+stock ||
        ['attack','critRate','critMult'].some(k=>trial.base[k]!==base[k])) return;
    const variants=[60,30,10].flatMap(seconds=>[base,trial.base].map(stats=>({
      id:plan.id,base:stats,seconds,samples:seconds===30?40:24})));
    // All six series overlap the live pair. Reserve time for final reads
    // and mutation on the shorter of the two observed settlement clocks.
    const left=Math.min(first.resultLeft,input.remaining);
    const budget=Number.isFinite(left) && left>=8 ? Math.min(6400,Math.floor(left*1000)-2600) : 3000;
    const panels=await run(input.snapshot,variants,budget);
    if (panels?.length!==6 || !panels.every((p,i)=>validPrice(p,roster,variants[i].seconds,variants[i].samples) &&
        p.counters[8].every(([id])=>Object.hasOwn(input.snapshot.stats,id)) &&
        p.counters[variants[i].samples].every(([id])=>Object.hasOwn(input.snapshot.stats,id)))) return;
    const [longBefore,longAfter,before,after,shortBefore,shortAfter]=panels;
    return {before,after,seconds:{10:[shortBefore.damage,shortAfter.damage],60:[longBefore.damage,longAfter.damage]},
      elapsed:Math.round(performance.now()-at)};
  } catch { return; }
}

// Keep one complete 40-seed run per worker. The first variant is an
// unmodified control, independent of the three equal-size rate trials.
export async function previewRate(capture,first,plans,stock,run=parallelPanels) {
  const amount=plans?.[0]?.amount;
  if (plans?.length!==3 || !([48,96,192,384,768,1536].includes(amount) ||
        (amount===stock && stock>=12 && stock<=1536) ||
        (Number.isSafeInteger(amount) && amount>=12 && amount<1536 && stock>amount && plans[0]?.toRoom===amount)) ||
      !Number.isSafeInteger(stock) || stock<plans[0].amount ||
      !plans.every(p=>p?.item==='crit_rate_up' && p.amount===plans[0].amount) ||
      new Set(plans.map(p=>p.id)).size!==3) return;
  // A speculative opening starts before the live control. The capture
  // also bounds the budget by the actual remaining time minus 1.8 s.
  return equalPanels(capture,first,plans,stock,run,first.resultLeft>=8 ? 7200 : 4000);
}

// No dose expansion for a remainder. Keep the live control and live
// recipient, and quote exactly the same two or three bottles on all rivals.
export async function previewRemainder(capture,first,plans,stock,run=parallelPanels) {
  const item=plans?.[0]?.item;
  if (![2,3].includes(stock) || !(first.resultLeft>=8) || plans?.length!==3 ||
      !['attack_up','crit_mult_up'].includes(item) || new Set(plans.map(p=>p?.id)).size!==3 ||
      !plans.every(p=>p?.id && p.item===item && p.amount===stock)) return;
  // Use the shorter live clock and keep at least 1.8 s for the last
  // inventory/foreground checks and write. The full 40 draws are mandatory.
  const limit=Math.min(7800,Math.floor(first.resultLeft*1000)-1800);
  return equalPanels(capture,first,plans,stock,run,limit);
}

async function equalPanels(capture,first,plans,stock,run,limit) {
  const {epoch,endTick,favoriteTimes,roster}=first;
  if (run===parallelPanels && os.availableParallelism()<16) return;
  try {
    const input=await capture({epoch,endTick,favoriteTimes,plans,stock});
    if (!input?.snapshot || input.variants?.length!==3 || !(input.remaining>=4) ||
        !plans.every((p,i)=>input.snapshot.stats[p.id] && input.variants[i]?.base &&
          ['id','item','amount'].every(k=>p[k]===input.variants[i][k]))) return;
    const budget=Math.min(limit,Math.floor(input.remaining*1000)-1800);
    const panels=await run(input.snapshot,[{},...input.variants],budget);
    if (panels?.length!==4 || !panels.every(p=>validPrice(p,roster) &&
        [8,40].every(n=>p.counters[n].every(([id])=>Object.hasOwn(input.snapshot.stats,id))))) return;
    return panels;
  } catch { return; }
}
