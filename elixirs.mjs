import os from 'node:os';
import { doseTarget } from './elixir-flow.mjs';
import { constantBystander, samePanels } from './power-preview.mjs';
import { confirmedRateBatch } from './rate-batch.mjs';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { attach } from './game.mjs';
import { bind } from './renderer.mjs';

const items = ['attack_up','crit_rate_up','crit_mult_up','speed_up'];

// Repeated 50 ms ticks can leave e.g. 5.79999999999998 at 5.8 s.
// Limit the tolerance to the quote budget, never the final write guard.
export function powerWindow(left,minimum) {
  return Number.isFinite(left) && left>=minimum-1e-10;
}

// Damage is a rounded estimate. At late-game magnitudes a few low bits
// may be lost summing forty runs and a full roster on each side. Never
// turn that noise into a positive return. Bottle counts remain exact.
function measuredGain(value,base,units) {
  const delta=value-base;
  if (delta>0 && value>Number.MAX_SAFE_INTEGER &&
      delta<=2*(units.length+40)*Number.EPSILON*value) return 0;
  return delta;
}

// An unchanged carry can dwarf every other unit. Subtract matched raw
// counters before summing so its rounding error never enters the gain.
// Validate coverage and the original panel totals in native iteration order.
function matchedGain(control,trial,n) {
  const roster=new Set(control.units.map(u=>u.id));
  function counters(panel) {
    const entries=panel.counters?.[n];
    const values=new Map();
    let dps=0;
    if (!Array.isArray(entries) || entries.length!==control.units.length) return;
    for (const pair of entries) {
      if (!Array.isArray(pair) || pair.length!==2) return;
      const [id,total]=pair;
      if (!roster.has(id) || values.has(id) || !Number.isFinite(total) || total<0) return;
      values.set(id,total);
      dps+=total/n/30;
    }
    if (Math.round(dps*30)===panel[n===8?'screen':'damage']) return values;
  }
  const before=counters(control),after=counters(trial);
  if (!before || !after) throw new Error('Incomplete per-unit simulation');
  let delta=0,scale=0,changed=0;
  for (const [id,v] of before) {
    const next=after.get(id);
    if (next===v) continue;
    delta+=(next-v)/n;
    scale+=Math.max(next,v)/n;
    changed++;
  }
  if (delta>0 && delta<=2*(changed+40)*Number.EPSILON*scale) return 0;
  return Math.round(delta);
}

// First-order screening only. Gear, attack thresholds and teammate interactions require simulation.
export function priority(u,item) {
  const { critRate,critMult,speed } = u.base;
  const expected = 1+critRate*(critMult-1)/100;
  switch (item) {
    case 'attack_up': return u.dps*100/(u.rawAttack+100*u.uses.attack_up);
    case 'crit_rate_up': return critRate >= 100 || u.rateRoom===0 ? 0 : u.dps*(u.critMarginal ?? (0.0002*(critMult-1)/expected));
    case 'crit_mult_up': return u.dps*critRate*0.0001/expected;
    case 'speed_up': return u.dps/speed;
    default: return 0;
  }
}

export function choices(units, inventory, item) {
  const stock = inventory[item] || 0;
  if (!items.includes(item) || !stock) return [];
  const ranked = units.map(u => ({ u, score:priority(u,item) }))
    .filter(x => Number.isFinite(x.score) && x.score > 0).sort((a,b) => b.score-a.score);
  const carry = [...ranked].sort((a,b)=>b.u.dps-a.u.dps)[0];
  return [...new Set([...ranked.slice(0,5),carry])].filter(Boolean).map(({u}) => ({
    id:u.id,name:u.name,item,amount:item==='crit_rate_up'
      ? Math.min(stock, u.rateRoom??Infinity, Math.ceil(Number(((100-u.base.critRate)*50).toFixed(6)))) : stock
  }));
}

export function measuredCritical(units, rounds) {
  return units.map(u=>{
    let damage = 0, gain = 0;
    for (const r of rounds) {
      const delta = r.critReturns?.[u.id];
      if (!Number.isFinite(delta)) continue;
      const dealt = r.byUnit[u.id] || 0;
      damage += dealt;
      gain += delta*dealt;
    }
    return damage ? {...u, critMarginal:gain/damage} : u;
  });
}

export function previewPlans(units,stock,item,hints) {
  if (item!=='speed_up' || stock!==1 || hints===undefined) return choices(units,{[item]:stock},item);
  const picks=hints.flatMap(h=>{
    const u=units.find(x=>x.id===h.id && x.pos===h.position && x.base.speed===h.speed &&
      (x.uses.speed_up || 0)===h.used);
    return u ? [{id:u.id,name:u.name,item,amount:h.blocks?h.amount:1,...(h.blocks?{speedProof:h}:{})}] : [];
  });
  // The scout can nominate a unit only. All damage numbers come from a new live comparison.
  return picks;
}

export function rivalFor(plan,finalists) {
  let rival={gain:0};
  for (const other of finalists) {
    if (other.id===plan.id) continue;
    const gain=plan.item==='crit_rate_up' ? Math.max(other.gain,other.expectedGain || 0) : other.gain;
    if (gain>rival.gain) rival={name:other.name,id:other.id,gain,simulated:other.gain,expected:other.expectedGain};
  }
  return rival;
}

// The battle preview only nominates IDs. Resolve ties below the team
// noise floor with rounded unit DPS, never use these prices to spend.
function previewGain(result,start) {
  const gain=measuredGain(result.damage,start.damage,start.units);
  if (start.damage<=Number.MAX_SAFE_INTEGER || !Array.isArray(result.units) ||
      result.units.length!==start.units.length) return gain;
  const before=new Map(start.units.map(u=>[u.id,u.dps]));
  let delta=0;
  for (const u of result.units) {
    const old=before.get(u.id);
    if (!Number.isFinite(old) || !Number.isFinite(u.dps)) return gain;
    delta+=(u.dps-old)*30;
    before.delete(u.id);
  }
  return delta;
}

export function sameOpening(a,b) {
  return ['epoch','formation','equipped','endTick','progress','roster'].every(k=>a[k]===b[k]) &&
    !b.paused && !b.focused && !b.skillActive && b.view==='home' && b.mode==='normal' &&
    !b.fever.running && !b.fever.ready && !b.invites?.length;
}

// Predict the shortlist during the last battle. Transfer only identifiers
// across level-ups. Every score used to spend is measured at settlement.
export async function screenPower(api,s,item,stopped,report={}) {
  const reject=reason=>{report.reason=reason;};
  if (!['attack_up','crit_mult_up'].includes(item) || !Number.isSafeInteger(s.items[item]) || s.items[item]<2 ||
      s.phase!=='battle' || !sameOpening(s,s)) return reject('opening');
  const tick=performance.now();
  // Two pending stacks can use the spare battle clock. Reserve three
  // seconds for the last in-flight sample and a new settlement read.
  const other=item==='attack_up'?'crit_mult_up':'attack_up';
  const pair=s.items[item]>=24 && s.items[other]>=24 && s.battleLeft>=4.8;
  // Small remainders still screen the full recipient pool. Never quote
  // a three-bottle comparison when only two bottles are available.
  // A small stack needs a separate full live trial after both quarter
  // points. Finish its ID screen in battle with at least four seconds
  // budgeted for the last in-flight trial and the settlement transition.
  const small=s.items[item]>=4 && s.items[item]<24;
  // In the well, isolated stacks of 2 through 96 scan the same pool.
  // Give them the same deadline for starting the last ID probe,
  // preserving four seconds for in-flight work and handoff.
  const isolated=s.well && s.stage20Pack===false && s.supply20===false &&
    s.items[item]<=96 && s.items[other]>=0 && s.items[other]<24 &&
    s.battleLeft>=7;
  // Two well drops can need more than 3.2 s just to shortlist the
  // first stack. Only borrow surplus time in a long battle opening.
  const wellPair=pair && s.well && s.stage20Pack===false && s.supply20===false &&
    s.battleLeft>=7.2 && s.items[item]<=96 && s.items[other]<=96;
  const budget=wellPair ? Math.min(4400,Math.floor(s.battleLeft*1000)-4000) :
    pair ? Math.min(3200,Math.floor(s.battleLeft*1000)-3000) :
    isolated ? Math.min(3600,Math.floor(s.battleLeft*1000)-4000) :
    s.battleLeft>=7 ? (small ? 3000 : 2400) : 1550;
  if (pair || isolated || s.items[item]<24) report.budget=budget;
  const base=await api.simulate([],8,null,null,30,null,s.favoriteTimes);
  if (base?.epoch!==s.epoch) return reject('control');
  const plans=choices(base.units,{[item]:Math.min(3,s.items[item])},item);
  if (plans.length<=3) return reject('already shortlisted');
  const pool=plans.map(p=>p.id);
  for (const p of plans) {
    if (stopped()) return reject('stopped');
    if (performance.now()-tick>budget) {
      report.elapsed=Math.round(performance.now()-tick);
      return reject('time budget');
    }
    const sim=await api.simulate([],8,p,null,30,null,s.favoriteTimes);
    if (!sim || sim.epoch!==s.epoch) return reject('interrupted');
    p.gain=previewGain(sim,base);
  }
  const end=await api.read();
  if (stopped() || !sameOpening(s,end) || end.phase!=='battle' || end.levels!==s.levels ||
      end.items[item]!==s.items[item]) return reject('opening changed');
  plans.sort((a,b)=>b.gain-a.gain);
  if (plans[0].id!==pool[0]) return reject('leader changed');
  if (!(plans[1].gain>0 && plans[0].gain>=4*plans[1].gain)) return reject('rival margin');
  const {epoch,formation,equipped,endTick,progress,roster}=s;
  return {item,epoch,formation,equipped,endTick,progress,roster,stock:s.items[item],
    pool,ids:plans.slice(0,3).map(p=>p.id),elapsed:Math.round(performance.now()-tick)};
}

function splitTrials(baseline,rounds,carry,stock,perUnit=false,ceiling=Infinity) {
  const recent=rounds.slice(-3);
  const residual=baseline.damage-carry.dps*30;
  // A new Zenith unit can take over nearly all remaining damage at
  // zero prior doses. Do not exclude it or require a prior small dose.
  // A tiny third contributor can fall below the old cutoff and block
  // *all* comparisons. Only widen when every counter will be checked.
  const floor=perUnit ? .000001 : .0005;
  const ranked=baseline.units.filter(u=>u!==carry && u.dps*30>=residual*floor &&
    rounds.every(r=>r.byUnit[u.id]>=(r.damage-r.byUnit[carry.id])*floor));
  // The strongest recipient may have only one small tier left before
  // saturation. Choose by expected total gain per settlement, then do
  // three equal live comparisons at that size, never mix their returns.
  let best;
  const tiers=stock<48 ? new Set([stock,24,12]) : perUnit
    ? new Set([...(stock<=1536?[stock]:[]),1536,768,384,192,96,48]) : [192,96,48];
  // Only the first-ranked near-cap unit can take a custom fill. Every
  // rival needs the same exact dose in all three settlement snapshots.
  const edges=new Set();
  if (perUnit && stock>=48) for (const {rateRoom:n} of ranked) {
    if (Number.isSafeInteger(n) && n>=12 && n<stock && n<1536 && !tiers.has(n) &&
        recent.every(r=>r.rateEdges?.[n])) edges.add(n);
  }
  for (const amount of [...tiers,...edges]) {
    if (amount>stock || amount>ceiling) continue;
    const fill=edges.has(amount);
    const index=Math.log2(amount/3);
    const pool=[];
    for (const unit of ranked) {
      if (!(unit.rateRoom>=amount && (100-unit.base.critRate)*50+1e-7>=amount)) continue;
      const quotes=recent.map(r=>r.settledRates?.[unit.id]);
      // A growing inventory may leave older quotes for different counts.
      // Never scale those prices or use a fractional index into a curve.
      const intervals=fill ? recent.map(r=>r.rateEdges[amount][unit.id]) :
        Number.isInteger(index) ? recent.map((r,i)=>r.rateCurves?.[unit.id]?.[index] ??
        (quotes[i]?.primary??quotes[i])?.[index]) :
        quotes.map(q=>q?.stack?.amount===amount ? q.stack.gain : undefined);
      if (!intervals.every(v=>Number.isFinite(v) && v>0)) continue;
      const expectedGain=Math.round(unit.dps*30*(intervals.reduce((a,b)=>a+b,0)/3));
      pool.push({unit,intervals,expectedGain,windows:recent.filter(r=>r.rateCurves?.[unit.id]?.[index]!=null).length});
    }
    if (pool.length<3) continue;
    pool.sort((a,b)=>b.expectedGain-a.expectedGain);
    if (fill && pool[0].unit.rateRoom!==amount) continue;
    if (!best || pool[0].expectedGain>best.pool[0].expectedGain) best={amount,pool:pool.slice(0,3),fill};
  }
  return best;
}

function rateRequests({pool,amount,fill}) {
  return pool.map(({unit},i)=>({id:unit.id,item:'crit_rate_up',amount,...(fill && !i?{toRoom:amount}:{})}));
}

// Only speculate on identities and amount. Rebuild the entire ranking
// from the live control before using any of the four worker prices.
function rateHint(first,rounds,stock,ceiling) {
  if (!first.rateRooms || !first.contributions || !(first.lastDamage>0)) return;
  const carry={id:first.rateCapped,dps:first.contributions[first.rateCapped]/30};
  if (!(carry.dps>0 && carry.dps*30<first.lastDamage)) return;
  const units=Object.entries(first.rateRooms).map(([id,{room,rate}])=>({
    id,rateRoom:room,dps:first.contributions[id]/30,base:{critRate:rate}
  }));
  return splitTrials({units,damage:first.lastDamage},rounds,carry,stock,true,ceiling);
}

export async function compareElixirs(api, item, limit = Infinity, rounds = [], expand = false, hints, allowPower = false, supply=0, prepared, secondPower=false, timing={}, opening) {
  // Only the current poll (or the separate post-dose poll) can open a
  // power comparison. Neither prices nor a pre-dose build cross a write.
  const age=Date.now()-opening?.at;
  const reuse=age>=0 && age<=50 && allowPower && expand && limit===3 &&
    api.elixirControl && api.elixirPanels && api.previewPower &&
    ['attack_up','crit_mult_up'].includes(item) && opening.state.phase==='result' &&
    opening.state.items[item]>=24;
  const first=reuse ? opening.state : await api.read();
  if (reuse) timing.pollAge=age;
  let finalPowerRead;
  const busy = s => s.paused || s.focused || s.skillActive || s.view !== 'home' || s.mode !== 'normal' || s.fever.running ||
    s.equipped !== first.equipped || s.epoch !== first.epoch || s.formation !== first.formation ||
    s.progress !== first.progress;
  if (busy(first)) throw new Error('Wait for uninterrupted normal play');
  // Guard the actual result phase rather than assuming wall time and
  // the game clock advance together under renderer load.
  const resultTick=expand && first.phase==='result' ? first.endTick : undefined;
  async function sample(n, plan, seconds=30) {
    await sleep(6);
    const result = await api.simulate([],n,plan,null,seconds,null,first.favoriteTimes,resultTick);
    if (!result || result.epoch !== first.epoch || !Number.isFinite(result.damage*8*5000) ||
        !(result.damage>0)) throw new Error('Simulation interrupted');
    return result;
  }
  async function panels(plan,detailed=false) {
    finalPowerRead=undefined;
    if (!api.elixirPanels) {
      const screen=(await sample(8,plan)).damage;
      return {screen,damage:(await sample(40,plan)).damage};
    }
    const result=await api.elixirPanels(plan,first.favoriteTimes,resultTick,detailed);
    if (!result || result.epoch!==first.epoch || !Number.isInteger(result.screen) ||
        result.screen<=0 || !Number.isInteger(result.damage) || result.damage<=0 ||
        !Number.isFinite(Math.max(result.screen,result.damage)*8*5000))
      throw new Error('Paired simulation interrupted');
    return result;
  }
  // Both controls start at seed zero on the same unmodified lineup.
  // Retain the separate eight-sample DPS for shortlisting and use the
  // full forty only for pricing. Discard an interrupted control outright.
  let start,control;
  const stock = first.items[item];
  const rate = item === 'crit_rate_up';
  const split=rate && first.rateCapped && (stock>=48 || (stock>=12 && api.elixirControl)) &&
    api.elixirPanels && allowPower && limit===3 &&
    resultTick!=null && rounds.length>=3 &&
    rounds.every(r=>r.rateCapped===first.rateCapped && r.byUnit[first.rateCapped]>=r.damage*.99);
  const power=allowPower && limit===3 && stock>=4 && api.elixirPanels &&
    (item==='attack_up' || item==='crit_mult_up');
  const other=item==='attack_up'?'crit_mult_up':'attack_up';
  // A missed pair can leave one large stack. With a current shortlist
  // it can start the full parallel comparison alongside the live control.
  const smallRemainder=allowPower && limit===3 && [2,3].includes(stock) && resultTick!=null &&
    ['attack_up','crit_mult_up'].includes(item) && !secondPower && api.previewRemainder &&
    api.elixirControl && api.elixirPanels && first.resultLeft>=8 && rounds.length>=3;
  const currentScreen=(power || smallRemainder) && prepared?.item===item && prepared.stock===stock &&
    prepared.ids?.length===3 && sameOpening(prepared,first) &&
    rounds.every(r=>r.damage>0 && r.byUnit[prepared.ids[0]]>=r.damage*.99);
  const largeOpening=(stock>96 || (stock>=24 && currentScreen)) &&
    first.resultLeft>=8 && os.availableParallelism()>=20;
  const smallPower=power && !secondPower && stock<24 && first.resultLeft>=8 && os.availableParallelism()>=20;
  // A partial dose always uses the original two quarter steps, even
  // after the well queue shrinks below the full-stack compact limit.
  const target=power ? doseTarget(item,stock,supply) : 0;
  const widePower=power && (stock>192 || (target>=48 && target<stock)) &&
    (secondPower || first.resultLeft>=8) && os.availableParallelism()>=20;
  const quartersPower=smallPower || widePower;
  // A delayed opening can cross 5.8 s. Never silently lose the parallel
  // comparison and run serial panels on an already short clock.
  const shortPair=secondPower && prepared?.compact===true && !powerWindow(first.resultLeft,5.8);
  if (secondPower) {
    timing.opening=first.resultLeft;
    if (shortPair) timing.shortPair=true;
    if (resultTick==null || (!shortPair && !powerWindow(first.resultLeft,api.elixirControl && api.elixirPanels ? 5.8 : 6)))
      throw Error('short settlement');
  }
  const pairedPower=power && api.elixirControl && api.previewPower && (smallPower || stock>=24) && (stock<=192 || widePower) &&
    resultTick!=null && (smallPower || secondPower || first.items[other]>=24 || largeOpening) &&
    (target===stock || (widePower && target>=stock/2 && target%12===0)) &&
    rounds.length>=3 && powerWindow(first.resultLeft,shortPair?5.4:5.8);
  // Only identities from the battle cross into this settlement. Capture
  // fresh inputs concurrently with the live control; discard all local
  // prices if the final shortlist or the dominant unit changes.
  const screened=pairedPower && currentScreen;
  const fullCheck=pairedPower && !quartersPower && os.availableParallelism()>=20 &&
    (secondPower ? screened && stock<=96 && (first.items[other]===0 ||
      (prepared.afterSpeed && first.items.speed_up===0)) : first.resultLeft>=8);
  if (shortPair && (!fullCheck || first.items[other]!==0 || !screened))
    throw Error('Short pair opening changed');
  const begin=performance.now();
  const preview=async ids=>{
    try {
      const step=Math.floor(target/4);
      const doses=quartersPower ? [step,2*step].filter(n=>n!==3) :
        [Math.floor(stock/2),...(fullCheck?[stock]:[])];
      const overlap=smallPower || (screened && fullCheck && !secondPower && stock<=96);
      timing.preview=overlap && first.resultLeft>=9?{overlapFull:true}:{};
      return await api.previewPower(first,[...ids.map(id=>({id,item,amount:3})),
        ...doses.map(amount=>({id:ids[0],item,amount}))],stock,timing.preview,target);
    } catch { return; }
  };
  const early=screened ? preview(prepared.ids) : undefined;
  const ratePreview=async requests=>{
    try { return await api.previewRate(first,requests,stock); }
    catch { return; }
  };
  const predicted=split && api.elixirControl && api.previewRate && first.resultLeft>=8 &&
    os.availableParallelism()>=16 && rateHint(first,rounds,stock,opening?.rateCeiling);
  const ahead=predicted && rateRequests(predicted);
  const rateWork=ahead && ratePreview(ahead);
  // A remainder has no intermediate doses. Reprice all three exact
  // amounts and an unmodified control during the two live panels.
  const remainder=smallRemainder && currentScreen && new Set(prepared.ids).size===3 ?
    Promise.resolve().then(()=>api.previewRemainder(first,
      prepared.ids.map(id=>({id,item,amount:stock})),stock)).catch(()=>undefined) : undefined;
  // A full speed stack can exhaust a settlement even on its own.
  // Overlap both extra horizons and recheck both sides at 8 and 40.
  const hint=item==='speed_up' && hints?.length===1 && hints[0];
  const speed=hint?.blocks && hint.amount===stock && stock>=20 && stock<=192 &&
    resultTick!=null && first.resultLeft>=8 &&
    rounds.length>=3 && rounds.slice(-3).every(r=>r.damage>0 && r.byUnit?.[hint.id]>=r.damage*.98) &&
    api.previewSpeed && api.elixirControl && api.elixirPanels && os.availableParallelism()>=20;
  const trial=speed ? Promise.resolve().then(()=>api.previewSpeed(first,{id:hint.id,item,amount:stock}))
    .catch(()=>undefined) : undefined;
  if (api.elixirControl && resultTick!=null && (!rate || split)) {
    control=await api.elixirControl(first.favoriteTimes,resultTick,!!(split || power || speed || remainder));
    if (power || split || speed || remainder) timing.control=Math.round(performance.now()-begin);
    if (!control || control.epoch!==first.epoch || !control.units?.length ||
        ![control.screen,control.damage].every(n=>Number.isInteger(n) && n>0 && Number.isFinite(n*8*5000)) ||
        !Array.isArray(control.prefixDps) || control.prefixDps.length!==control.units.length ||
        !control.prefixDps.every(n=>Number.isInteger(n) && n>=0) ||
        !control.units.every(u=>Number.isInteger(u.dps) && u.dps>=0))
      throw new Error('Paired simulation interrupted');
    start={damage:control.screen,units:control.units.map((u,i)=>({...u,dps:control.prefixDps[i]}))};
  } else start=await sample(8);
  const units = rate ? measuredCritical(start.units,rounds) : start.units;
  const gainOver=(value,base)=>measuredGain(value,base,units);
  let plans = previewPlans(units,Math.min(limit,stock),item,hints);
  let prescreen;
  if (prepared?.item===item && limit===3 && prepared.stock===stock &&
      first.phase==='result' && sameOpening(prepared,first) &&
      plans.length===prepared.pool.length && plans.every((p,i)=>p.id===prepared.pool[i])) {
    const shortlist=plans.filter(p=>prepared.ids.includes(p.id));
    // A tiny remainder has no expanded dose curve. Use the saved IDs
    // only when the new control and all three rounds agree on the carry.
    const leader=prepared.ids[0];
    const dominant=stock>=4 || (stock>=2 && rounds.length>=3 &&
      start.units.some(u=>u.id===leader && u.dps*30>=start.damage*.99) &&
      rounds.slice(-3).every(r=>r.damage>0 && r.byUnit?.[leader]>=r.damage*.99));
    if (shortlist.length===3 && dominant) {
      prescreen={elapsed:prepared.elapsed,saved:plans.length-shortlist.length,
        ...(prepared.refill?{refill:prepared.refill}:{})};
      plans=shortlist;
    }
  }
  if (shortPair && !prescreen) throw Error('Short pair shortlist changed');
  if (!plans.length) return {item,available:false};
  // Rate finalists are ranked by measured critical expectation, never
  // by the eight-sample screen. Avoid pricing rows we always discard.
  const paired=api.elixirPanels && (rate || plans.length<=3);
  // Even a decisive carry needs a measured positive rival to qualify
  // for a full batch. Reprice the finalists in both panels after ranking.
  const powerRivals=power && control?.damage>Number.MAX_SAFE_INTEGER &&
    control.units.some(u=>u.dps*30>=.9*control.damage);
  if (!paired) for (const p of (rate ? plans.slice(0,3) : plans)) {
    const result=await sample(8,p);
    p.screen = powerRivals ? previewGain(result,start) : gainOver(result.damage,start.damage);
  }
  // For tiny critical-rate increments retain the highest expected values even with zero changed rolls.
  const finalists = (rate || paired ? plans : plans.sort((a,b)=>b.screen-a.screen)).slice(0,3);
  const baseline = control ?? await sample(40);
  const base = baseline.damage;
  // With a saturated carry, rank complete equal-size trials directly.
  // A three-bottle roll is too small to screen the secondary units.
  const carry=rate && baseline.units.find(u=>u.id===first.rateCapped &&
    (u.rateRoom===0 || u.base.critRate>=100) && u.dps*30>=base*.99 && u.dps*30<base);
  if (carry && split) {
    const trials=splitTrials(baseline,rounds,carry,stock,!!control,opening?.rateCeiling);
    if (trials) {
      const {amount,pool}=trials;
      const prices=[];
      const requests=rateRequests(trials);
      // Run the first live challenger alongside four independent full
      // trajectories. Check both native prefixes per unit, even if the
      // rounded team totals are indistinguishable.
      const attempt=control && api.previewRate && (amount>=48 || amount===stock || trials.fill) && first.resultLeft>=8 &&
        first.roster===control.units.length;
      const match=ahead && ahead.every(p=>p.amount===amount &&
        requests.some(q=>q.id===p.id && q.toRoom===p.toRoom));
      if (attempt) timing.rateStart=match?'overlap':ahead?'reranked':'control';
      const parallel=attempt ? match ? rateWork : ratePreview(requests) : undefined;
      const live=await panels(requests[0],!!control);
      const raw=await parallel;
      let copy=match && raw?.length===4 ?
        [raw[0],...requests.map(q=>raw[1+ahead.findIndex(p=>p.id===q.id)])] : raw;
      if (copy && !samePanels(live,copy[1],first.roster)) {
        const aligned=constantBystander(control,live,copy,1,requests.map(p=>p.id),first.roster);
        if (aligned) { copy=aligned;timing.constantMatched=true; }
      }
      if (copy && (copy.length!==4 || !samePanels(control,copy[0],first.roster) ||
          !samePanels(live,copy[1],first.roster))) throw Error('Rate replay mismatch');
      if (attempt) timing.rate=copy?'matched':'unavailable';
      for (const [i,{unit,expectedGain}] of pool.entries()) {
        const sim=i===0 ? live : copy ? copy[i+1] : await panels(requests[i],!!control);
        prices.push({id:unit.id,amount,expectedGain,
          screen:control ? matchedGain(control,sim,8) : gainOver(sim.screen,start.damage),
          gain:control ? matchedGain(control,sim,40) : gainOver(sim.damage,base)});
      }
      const finalists=pool.map(({unit:u,intervals,windows},i)=>{
        const {id,expectedGain,screen,gain}=prices[i];
        const total=rounds.reduce((sum,r)=>sum+r.damage,0);
        return {id,name:u.name,item,amount,stock,used:u.uses[item]||0,screen,gain,expectedGain,
          share:u.dps*30/base,observedShare:rounds.reduce((sum,r)=>sum+r.byUnit[id],0)/total,
          damage:base+gain,gainPercent:100*gain/base,expectedPercent:100*expectedGain/base,
          curve:{trials:prices,intervals,windows,perUnit:!!control,...(trials.fill?{toRoom:amount}:{}),capped:{id:carry.id,rate:carry.base.critRate,room:carry.rateRoom,
            native:[base,carry.dps*30,u.dps*30],rounds:rounds.map(r=>[r.damage,r.byUnit[carry.id],r.byUnit[id]])}}};
      });
      if (copy) {
        // A different winner must also pass a full native live check.
        const winner=finalists.findIndex(confirmedRateBatch);
        if (winner>0 && !samePanels(await panels(requests[winner],true),copy[winner+1],first.roster))
          throw Error('Rate winner mismatch');
        timing.liveRate=winner>0?2:1;
      }
      const end=await api.read();
      if (busy(end) || end.items[item]!==stock || end.phase!=='result' || end.endTick!==resultTick ||
          end.rateCapped!==carry.id || end.levels!==first.levels || !(end.resultLeft>=1.2))
        throw new Error('Elixir settlement expired');
      return {item,stock,samples:40,baseline:base,roster:end.roster,levels:end.levels,finalists};
    }
  }
  // At a long first opening compare the complete full dose live while
  // the workers run. Also check the small dose with a native eight-seed
  // trial. Shorter openings still check the complete small dose first.
  let parallel,quarter,half,full;
  const cached=new Map();
  if (remainder && prescreen && finalists.length===3 && control.units.length===first.roster &&
      finalists.every(p=>p.amount===stock && prepared.ids.includes(p.id))) {
    const id=prepared.ids[0],plan=finalists.find(p=>p.id===id);
    if (plan && control.units.some(u=>u.id===id && u.dps*30>=base*.99)) {
      const recipient=await panels(plan,true),copy=await remainder;
      cached.set(id,recipient);
      timing.remainder='unavailable';
      if (copy) {
        if (copy.length!==4 || !samePanels(control,copy[0],first.roster) ||
            !samePanels(recipient,copy[1],first.roster)) throw Error('Remainder replay mismatch');
        // The selection weight is in [0.8,1.2]. Only shortcut when no
        // weighted rival can win. Otherwise price both rivals live too.
        const rival=Math.max(0,...copy.slice(2).map(r=>gainOver(r.damage,base)));
        const decisive=gainOver(recipient.screen,start.damage)>0 && gainOver(recipient.damage,base)>2*rival;
        timing.remainder=decisive?'matched':'close';
        if (decisive) {
          for (const i of [1,2]) cached.set(prepared.ids[i],copy[i+1]);
          prescreen.remainder='matched';
        }
      }
    }
  }
  if (powerRivals && pairedPower && finalists.length===3) {
    // Only a compact comparison substitutes the opening three for
    // the first quarter. A wide trial verifies both quarter steps
    // and still measures the entire proposed dose in the renderer.
    const carry=finalists.find(p=>p.amount===3 && baseline.units.some(u=>u.id===p.id &&
      u.dps*30>=base*.99 && u.uses[item]>=48 && (quartersPower || stock<=96 || stock*50<=u.uses[item])) && rounds.every(r=>r.byUnit[p.id]>=r.damage*.99));
    if (carry) {
      const ids=[carry.id,...finalists.filter(p=>p!==carry).map(p=>p.id)];
      const order=early && prescreen && prepared.ids[0]===carry.id && ids.every(id=>prepared.ids.includes(id)) ?
        prepared.ids : !early ? ids : undefined;
      const checkFull=!!order && fullCheck;
      const check=checkFull ? {...carry,amount:stock} : carry;
      // Run only one renderer trial at a time. If the detached workers
      // are still busy after the first full dose trial, use their tail
      // for the independent small-dose check. Both matches remain mandatory.
      let finished,small,completeDose;
      const local=order && (early ?? preview(order)).then(result=>{
        finished=performance.now();
        return result;
      });
      const [copy,actual]=await Promise.all([local,panels(check,true).then(async result=>{
        const at=performance.now();
        timing.live=Math.round(at-begin);
        // Short stacks still require an independent live full dose.
        // Start it as soon as the live three-bottle panel completes,
        // but discard it unless the worker comparison matches exactly.
        if (order && smallPower && first.resultLeft>=9 && finished===undefined) {
          completeDose=await panels({...carry,amount:stock});
          timing.fullOverlap=Math.round((finished??performance.now())-at);
        }
        if (checkFull && !secondPower && (first.items[other]>=24 || timing.preview?.overlapFull) && finished===undefined) {
          small=await sample(8,carry);
          timing.overlap=Math.round((finished??performance.now())-at);
        }
        return result;
      })]);
      if (!checkFull) cached.set(carry.id,actual);
      if (copy && !samePanels(actual,copy.panels[checkFull?4:0],baseline.units.length)) {
        const aligned=constantBystander(control,actual,copy.panels,checkFull?4:0,ids,baseline.units.length);
        if (aligned) { copy.panels=aligned;timing.constantMatched=true; }
      }
      const match=copy && samePanels(actual,copy.panels[checkFull?4:0],baseline.units.length) &&
        (!checkFull || (small ?? await sample(8,carry)).damage===copy.panels[0]?.screen);
      parallel={status:match?'matched':copy?'mismatch':order?'unavailable':'shortlist changed',
        elapsed:copy?.elapsed,early:!!early,checked:check.amount,...timing,
        ...(screened && prepared.afterSpeed?{afterSpeed:true}:{})};
      if (match) {
        if (completeDose) full={id:carry.id,amount:stock,result:completeDose};
        if (checkFull) {
          full={id:carry.id,amount:stock,result:actual};
          cached.set(carry.id,copy.panels[0]);
        }
        cached.set(order[1],copy.panels[1]);
        cached.set(order[2],copy.panels[2]);
        if (quartersPower) {
          // Keep the exact original quarter steps even for an odd stock.
          // The three-bottle panel was matched live. Price the full stack
          // separately in the renderer after the same recipient wins.
          const step=Math.floor(target/4);
          quarter={id:carry.id,amount:step,result:step===3?actual:copy.panels[3]};
          half={id:carry.id,amount:2*step,result:copy.panels.at(-1)};
        } else half={id:carry.id,amount:Math.floor(stock/2),result:copy.panels[3]};
      }
    }
  }
  if (shortPair) {
    if (parallel?.status!=='matched' || !parallel.early || full?.amount!==stock || !half)
      throw Error('Short pair control mismatch');
    parallel.shortPair=true;
  }
  let speedPanel;
  for (const plan of finalists) {
    const unit = baseline.units.find(u=>u.id === plan.id);
    plan.used = unit.uses[item] || 0;
    plan.share = unit.dps*30/base;
    const detailed=powerRivals && plan.share<.9;
    const sim = cached.get(plan.id) ?? (paired || powerRivals ? await panels(plan,!!(detailed || speed)) : await sample(40,plan));
    if (speed && plan.id===hint.id && plan.amount===stock) speedPanel=sim;
    if (paired || powerRivals) plan.screen=detailed ? matchedGain(control,sim,8) : gainOver(sim.screen,start.damage);
    plan.damage = sim.damage;
    plan.gain = detailed ? matchedGain(control,sim,40) : gainOver(sim.damage,base);
    plan.gainPercent = +(plan.gain/base*100).toFixed(3);
    if (rate) {
      const marginal = units.find(u=>u.id===plan.id).critMarginal;
      if (Number.isFinite(marginal)) {
        plan.expectedGain = Math.round(unit.dps * 30 * marginal * plan.amount);
        plan.expectedPercent = +(plan.expectedGain/base*100).toFixed(4);
      }
    }
  }
  // Price the largest eligible curve first. Reserve the end of the result
  // for the actual inventory transaction and fall back to the priced three.
  const cappedId=rate && first.rateCapped;
  const cappedUnit=cappedId && baseline.units.find(u=>u.id===cappedId && (u.base.critRate>=100 || u.rateRoom===0));
  const excluded=cappedUnit ? cappedUnit.dps*30 : 0;
  const pool=base-excluded;
  const nativeDamage=p=>baseline.units.find(u=>u.id===p.id).dps*30;
  const minimum=rate ? (cappedUnit?12:72) : 48;
  const leader=finalists.find(p=>p.id!==cappedId && pool>0 && nativeDamage(p)>=.9*pool &&
    p.share<=1 && p.amount===3 && p.screen>=0 && p.gain>=0 && p.used>=minimum);
  const recent=rounds.slice(-3);
  const primary=leader && recent.length===3 && recent.every(r=>{
    const eligible=r.damage-(cappedUnit?r.byUnit[cappedId]:0);
    return eligible>0 && r.byUnit[leader.id]>=eligible*.9;
  });
  const capped=cappedUnit && leader && {
    id:cappedId,rate:cappedUnit.base.critRate,room:cappedUnit.rateRoom,native:[base,excluded,nativeDamage(leader)],
    rounds:rounds.map(r=>r.rateCapped===cappedId?[r.damage,r.byUnit[cappedId],r.byUnit[leader.id]]:null)
  };
  // Once the carry exhausts overflow the remaining damage can be split.
  // Compare the same real stack on all three finalists. Only an established
  // recipient with a repeatable three-bottle return can scale this way.
  if (cappedUnit && !primary && allowPower && expand && limit===3 && paired &&
      first.phase==='result' && stock>=48 && excluded>=base*.99 && pool>0 &&
      recent.length===3 && finalists.length===3 && finalists.every(p=>p.amount===3 &&
        baseline.units.some(u=>u.id===p.id && u.rateRoom>=48)) &&
      rounds.every(r=>r.rateCapped===cappedId && r.byUnit[cappedId]>=r.damage*.99)) {
    const candidate=finalists.find(p=>p.used>=24 && p.screen>0 && p.gain>0 &&
      p.expectedGain>0 && p.expectedGain>=rivalFor(p,finalists).gain &&
      recent.every(r=>r.rateCurves?.[p.id]?.[2]>0));
    const live=candidate && await api.read();
    if (live && !busy(live) && live.phase==='result' && live.endTick===resultTick &&
        live.resultLeft>=4.8 && live.rateCapped===cappedId) {
      const prices=[];
      for (const p of finalists) {
        const sim=await panels({id:p.id,item,amount:48});
        prices.push({id:p.id,screen:gainOver(sim.screen,start.damage),gain:gainOver(sim.damage,base)});
      }
      const {id}=candidate;
      const {gain,screen}=prices.find(p=>p.id===id);
      const expectedGain=16*candidate.expectedGain;
      candidate.largeRate={stock,amount:48,screen,gain,damage:base+gain,
        gainPercent:gain/base*100,expectedGain,expectedPercent:expectedGain/base*100,
        rivalGain:rivalFor(candidate,finalists).gain,
        curve:{comparison:prices,small:[candidate.screen,candidate.gain],
          intervals:recent.map(r=>r.rateCurves[id].slice(0,3)),
          capped:{id:cappedId,rate:cappedUnit.base.critRate,room:cappedUnit.rateRoom,
            native:[base,excluded,nativeDamage(candidate)],
            rounds:rounds.map(r=>[r.damage,r.byUnit[cappedId],r.byUnit[id]])}}};
    }
  }
  if (allowPower && expand && limit===3 && primary && first.phase==='result' &&
      stock>=4 && (rate || ['attack_up','crit_mult_up'].includes(item))) {
    const rivalGain=rivalFor(leader,finalists).gain;
    const available=recent.map(r=>r.rateCurves?.[leader.id]);
    const unit=baseline.units.find(u=>u.id===leader.id);
    const permanent=rate?Math.floor((100-unit.base.critRate)*50+1e-7):Infinity;
    const cap=rate?Math.min(permanent,unit.rateRoom??Infinity):Infinity;
    const room=rate ? Math.min(3*2**(Math.min(...available.map(row=>row?.length??0))-1),cap) : Infinity;
    // Prove repeatability in smaller steps on a new recipient. Do not
    // jump from pricing a dozen to a high-volume stack.
    const learning=cappedUnit && leader.used<72;
    const ceiling=learning ? Math.min(room,leader.used<24?12:24) : room;
    let amount=doseTarget(item,stock,supply,ceiling);
    let intervals;
    // A temporary cap at the high end should not discard the supported
    // part of all three curves. Never extrapolate a larger dose.
    while (rate && amount>=12) {
      const length=Math.log2(amount/3)+1;
      intervals=available.map(row=>row.slice(0,length));
      if (intervals.every(row=>row.every((v,i)=>v>0 && v<1 &&
          (!i || Math.abs(v-2*row[i-1])<=row[i-1]*0.05)))) break;
      amount/=2;
    }
    // Check the largest measured intermediate dose first. Compare each
    // point with its primary counterpart, never infer it by interpolation.
    let midpoints,quarters;
    if (rate && !learning && amount>=24) {
      const limit=Math.min(stock,cap,Math.max(36,stock/2+6*supply));
      for (const [key,scale,offset] of [['upper',1.75,2],['midpoints',1.5,1],['lower',1.25,2]]) {
        const length=intervals[0].length-offset;
        if (length<3 || amount*scale>limit) continue;
        const extra=recent.map(r=>r.rateSeries?.[leader.id]?.[key]?.slice(0,length));
        if (!extra.every((row,j)=>row?.length===length && row.every((v,i)=>v>0 && v<1 &&
            Math.abs(v-scale*intervals[j][i+offset])<=.05*intervals[j][i+offset] &&
            (!i || Math.abs(v-2*row[i-1])<=row[i-1]*.05)))) continue;
        amount*=scale;
        if (offset===1) midpoints=extra;
        else quarters=extra;
        break;
      }
    }
    let tail=false;
    // Never widen by a quarter or more. Above an eleven-bottle remainder,
    // require sustained demand to cover the entire proposed dose as well.
    // Measure an exact final dose even when the inventory exceeds this recipient’s room.
    const limit=Math.min(stock,cap);
    const remainder=limit-amount;
    const toCap=rate && cap<stock ? unit.base.critRate : undefined;
    if (rate && cap===permanent && !learning && remainder>0 && (limit<48 ? remainder<12 :
        amount>=48 && remainder<amount/4 && (remainder<12 || limit<=stock/2+6*supply))) {
      const rows=recent.map(r=>r.rateSeries?.[leader.id]?.tails?.find(t=>t.amount===limit));
      const step=Math.floor(limit/4);
      if (rows.every(row=>row?.amount===limit && row.values?.length===3 &&
          row.values.every((v,i)=>Number.isFinite(v) && v>0 && v<1 &&
            Math.abs(v*step/[step,2*step,limit][i]-row.values[0])<=row.values[0]*.025))) {
        amount=limit;
        intervals=rows.map(row=>row.values);
        midpoints=undefined;
        quarters=undefined;
        tail=true;
      }
    }
    const ready=rate ? (tail || amount>=12) && leader.expectedGain>=8*rivalGain :
      amount>=4 && leader.gain>=4*rivalGain;
    const live=ready && rivalGain>0 && await api.read();
    leader.batchReview={amount,ready,rivalGain,resultLeft:live?.resultLeft,started:false};
    if (powerRivals) leader.batchReview.perUnitRivals=true;
    // The second transaction can only use a full power curve. At this
    // point at least 160 native samples are complete, with 80 or 120
    // remaining. Budget 55% or 80% of the measured time plus 1.5s for
    // the last read and write. Every panel still checks expiry.
    const spent=first.resultLeft-live?.resultLeft;
    const timed=secondPower && !rate && api.elixirPanels && finalists.length===3 &&
      Number.isFinite(spent) && spent>0 && powerWindow(first.resultLeft,control?5.8:6);
    // For an established carry the three-bottle comparison can itself
    // supply the first measured segment. Only two new panels are needed.
    // Above 96 require a matched live comparison and cap the dose at
    // 2% of prior usage. Otherwise keep the regular quarter-step test.
    const compact=powerRivals && amount===stock && amount>=24 && amount<=192 &&
      (amount<=96 || (parallel?.status==='matched' && amount*50<=leader.used)) &&
      leader.share>=.99 && leader.gain>0 && Math.abs(leader.screen-leader.gain)<=.15*leader.gain &&
      rounds.every(r=>r.byUnit[leader.id]>=.99*r.damage);
    // A first dose with at least 48 bottles would otherwise price 6 and
    // 12 here. The compact curve prices half and all with the same two
    // panels. Keep the final 1.2s transaction guard in either case.
    const sameCost=!secondPower && compact && amount>=48 && leader.screen>0 &&
      finalists.every(p=>p===leader || p.gain<leader.gain);
    const pricedSteps=quartersPower && amount===target && quarter?.id===leader.id &&
      quarter.amount===Math.floor(amount/4) && half?.id===leader.id && half.amount===2*quarter.amount;
    const midpoint=pricedSteps || (compact && half?.id===leader.id && half.amount===Math.floor(amount/2));
    // A fully matched first or second stack needs no more simulations.
    // Keep the independent final 1.2s gate even with all three points.
    const complete=midpoint && full?.id===leader.id && full.amount===amount &&
      parallel?.status==='matched' && ((secondPower && parallel.early) ||
        (parallel.early && parallel.checked===amount && fullCheck && timing.preview?.overlapFull) ||
        (smallPower && Number.isFinite(parallel.fullOverlap)));
    if (shortPair && !complete) throw Error('Incomplete short pair curve');
    const required=complete ? 2 : midpoint ? 3 : timed ? Math.min(4.2,Math.max(3.3,1.5+(compact ? .55 : .8)*spent)) :
      sameCost ? 3.6 : 4.2;
    if (secondPower || sameCost || midpoint) Object.assign(leader.batchReview,{opening:first.resultLeft,required});
    if (parallel) leader.batchReview.parallel={...parallel,midpoint:!!midpoint};
    if (live && !busy(live) && live.endTick===first.endTick && live.phase==='result' && powerWindow(live.resultLeft,required)) {
      leader.batchReview.started=true;
      // A matched full curve can finish synchronously on this read.
      // Any missing point calls panels(), invalidating the snapshot.
      if (power && parallel?.status==='matched' && midpoint && full?.amount===amount)
        finalPowerRead=live;
      const screen=[],gain=[];
      const step=compact ? 3 : Math.floor(amount/4);
      const middle=compact ? Math.floor(amount/2) : 2*step;
      for (const n of [step,middle,amount]) {
        if (n===leader.amount) {
          screen.push(leader.screen);
          gain.push(leader.gain);
          continue;
        }
        const plan={id:leader.id,item,amount:n};
        const result=pricedSteps && n===step ? quarter.result :
          midpoint && n===middle ? half.result :
          full?.id===leader.id && n===full.amount ? full.result : await panels(plan);
        screen.push(gainOver(result.screen,start.damage));
        gain.push(gainOver(result.damage,base));
      }
      const price={stock,amount,supply,screen:screen[2],gain:gain[2],damage:base+gain[2],
        gainPercent:+(gain[2]/base*100).toFixed(3),rivalGain};
      if (rate) {
        const damage=recent.map(r=>r.byUnit[leader.id]);
        const ratio=(quarters??midpoints??intervals).reduce((n,row,i)=>n+damage[i]*row.at(-1),0)/damage.reduce((a,b)=>a+b,0);
        const expectedGain=Math.round(ratio*leader.share*base);
        leader.largeRate={...price,expectedGain,expectedPercent:+(expectedGain/base*100).toFixed(4),
          ...(tail || amount===12?{smallGain:gain[0],secondGain:gain[1]-gain[0]}:{}),
          curve:{screen,gain,intervals,step,...(capped?{capped}:{}),...(tail?{tail:true,toCap}:{}),...(midpoints?{midpoints}:{}),...(quarters?{quarters}:{})}};
      } else {
        leader.largePower={...price,smallGain:gain[0],secondGain:gain[1]-gain[0],
          curve:{screen,gain,step,...(compact?{middle}:{})}};
      }
    }
  }
  if (!secondPower && !finalists.some(p=>p.largeRate) && !leader?.largePower && expand && limit===3 && ((item==='attack_up' && stock>=6) ||
      ((item==='crit_mult_up' || rate) && stock>=12))) {
    const [best]=[...finalists].sort((a,b)=>b.gain-a.gain);
    if (rate) for (const p of finalists) {
      const rival=rivalFor(p,finalists);
      const stable=p===best && stock>=72 && p.used>=24 && p.share>=0.3 &&
        p.expectedGain>=rival.gain && p.gain>=rival.gain && Math.abs(p.screen-p.gain)<=p.gain*0.15;
      const reason=p.used<9 ? 'usage' :
        p.amount!==3 || !baseline.units.some(u=>u.id===p.id && u.base.critRate<=99.88 && (u.rateRoom??6)>=6) ? 'cap' :
        !(p.gain>0 && p.screen>0 && p.expectedGain>0) ? 'nonpositive' :
        !(p.expectedGain>=rival.gain*1.5) ? (stable ? 'stable trial' : 'rival') :
        p!==best ? 'other simulation leader' : 'tested';
      p.rateReview={reason,rival};
    }
    if (best.used>=9 && best.gain>0 && best.screen>0 && (!rate || ['tested','stable trial'].includes(best.rateReview.reason))) {
      const extra = {...best,amount:6};
      const {screen:raw,damage}=await panels(extra);
      const screen=gainOver(raw,start.damage);
      best.expansion={amount:6,screen,damage,gain:gainOver(damage,base),gainPercent:+((damage/base-1)*100).toFixed(3)};
      if (allowPower && !rate && stock>=48 && best.used>=48 && best.share>=0.8 &&
          best.share<=1 && best.amount===3 && finalists.length>=2 &&
          best.expansion.gain-best.gain>=best.gain*0.9) {
        const full={...extra,amount:12};
        const {screen:raw12,damage:damage12}=await panels(full);
        const screen12=gainOver(raw12,start.damage);
        best.dozen={stock,amount:12,screen:screen12,damage:damage12,gain:gainOver(damage12,base),
          gainPercent:+((damage12/base-1)*100).toFixed(3)};
      }
      if (rate) {
        best.expansion.stock=stock;
        best.expansion.expectedGain=best.expectedGain*2;
        best.expansion.expectedPercent=+(best.expansion.expectedGain/base*100).toFixed(4);
        const rival=best.rateReview.rival.gain;
        if (stock>=36 && best.used>=24 && best.share>=0.5 && best.expectedGain>=2*rival &&
            best.gain>=2*rival && best.expansion.gain-best.gain>=2*rival &&
            baseline.units.some(u=>u.id===best.id && u.base.critRate<=99.76 && (u.rateRoom??12)>=12)) {
          const full={...extra,amount:12};
          const {screen:raw12,damage:damage12}=await panels(full);
          const screen12=gainOver(raw12,start.damage);
          best.dozen={stock,amount:12,screen:screen12,damage:damage12,gain:gainOver(damage12,base),
            gainPercent:+((damage12/base-1)*100).toFixed(3),expectedGain:best.expectedGain*4,
            expectedPercent:+(best.expectedGain*4/base*100).toFixed(4)};
        }
      }
    }
  }
  if (item === 'speed_up') {
    // A faster gauge can shift an attack or a buff past the end of a short simulation.
    const positive = finalists.filter(p=>p.gain>0 && p.screen>0);
    const result=speedPanel && positive.length===1 ? await trial : undefined;
    const matched=result && samePanels(result.before,control,first.roster) &&
      samePanels(result.after,speedPanel,first.roster) && [10,60].every(t=>
        result.seconds?.[t]?.length===2 && result.seconds[t].every(n=>Number.isInteger(n) && n>0));
    if (speedPanel && positive.length===1)
      timing.speedPreview=matched?'matched':result?'mismatch':'unavailable';
    for (const seconds of [10,60]) {
      if (!positive.length) break;
      const window=matched && result.seconds[seconds];
      const before=window ? window[0] : (await sample(24,null,seconds)).damage;
      for (const p of positive) {
        const after=window ? window[1] : (await sample(24,p,seconds)).damage;
        (p.horizons ??= {})[seconds] = gainOver(after,before) / before;
        if (speed) p.speedPreview={matched:!!matched,elapsed:result?.elapsed};
      }
    }
  }
  const end=finalPowerRead ?? await api.read();
  if (finalPowerRead) leader.batchReview.parallel.reusedFinal=true;
  if (resultTick!=null && (end.phase!=='result' || end.endTick!==resultTick || !(end.resultLeft>=1.2)))
    throw new Error('Elixir settlement expired');
  if (busy(end) || end.items[item] !== first.items[item] || end.levels !== first.levels)
    throw new Error('Inventory, level or lineup changed. Discard comparison.');
  return {item, stock, samples:40, baseline:base, roster:end.roster, levels:end.levels, prescreen,
    finalists:finalists.sort((a,b)=>b.damage-a.damage)};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const item = process.argv[2] ?? 'attack_up';
  if (!items.includes(item)) throw new Error('Expected one of ' + items.join(', '));
  const { cdp } = await attach();
  try { console.log(JSON.stringify(await compareElixirs(await bind(cdp), item), null, 2)); }
  finally { cdp.close(); }
}
