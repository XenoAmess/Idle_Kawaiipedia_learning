import {pendingPack} from './elixir-flow.mjs';
import {analysisChild} from './analysis-child.mjs';
import {fork} from 'node:child_process';
import os from 'node:os';
import {pathToFileURL} from 'node:url';
import {nearRecruit} from './rounds.mjs';
import {evaluateSpeedBatch} from './speed-curve.mjs';
import {matchesSpeedProof} from './speed-batch.mjs';

export function speedTarget(stock,rate=0) {
  if (!Number.isSafeInteger(stock) || stock<2 || !Number.isFinite(rate) || rate<0) return 0;
  // A second audit costs two independent frame blocks even for a tiny
  // remainder. Include it in the proposal if it cannot fill the next lot.
  // With no observed arrivals there is no reason to reserve half the
  // initial stack for a second frame review. A failed trial spends nothing.
  if (rate===0) return stock;
  const minimum=20;
  const amount=Math.max(minimum,Math.ceil(stock/2+6*rate));
  return stock-amount<minimum ? stock : amount;
}

// The failed 26-bottle price used for another stage-20 refill expires
// on a power dose. Delay only a fresh, smaller refill while both power
// stacks await comparison. Never reuse a failure to nominate or refill.
function pendingPower(s,saved,now) {
  const {flow,usedAt}=saved,stock=s.items?.speed_up;
  const used=usedAt?.speed_up;
  if (![13,26].includes(stock) || !Number.isSafeInteger(s.epoch) || flow?.epoch!==s.epoch ||
      !(s.fever?.charge<1600) || nearRecruit(s,220) || !Number.isFinite(used) ||
      !(now>used && now-used<900000) || !Array.isArray(flow.changes) ||
      !['speed_up','attack_up','crit_mult_up'].every(k=>s.items[k]===flow.stock?.[k] &&
        Number.isSafeInteger(s.items[k]) && (k==='speed_up' || s.items[k]>=24)) ||
      !flow.changes.some(e=>e.at===used && e.item==='speed_up' && e.count<=-39)) return;
  const incoming=flow.changes.filter(e=>e.item==='speed_up' && e.at>used);
  const at=incoming.at(-1)?.at;
  if (!(now>=at && now-at<75000) || incoming.length*13!==stock ||
      !incoming.every(e=>e.count===13 && e.at<=at)) return;
  if (['attack_up','crit_mult_up'].every(k=>
    flow.changes.some(e=>e.at===at && e.item===k && e.count>=24) &&
    !flow.changes.some(e=>e.at>=at && e.item===k && e.count<0))) return at+75000;
}

// A nomination cannot grow after capture. Under sustained simultaneous
// drops, price the stock closer to the next turn. Reserve at least the
// measured audit duration in a busy four-item rotation.
export function speedWindowPlan(s,saved,supply,now,elapsed=140000,batch,placing=false) {
  const rates=supply?.items;
  const last=saved.usedAt?.speed_up;
  const busy=rates?.speed_up.rate>=2 && ['attack_up','crit_mult_up','crit_rate_up']
    .every(k=>rates[k]?.rate>=2);
  // With a short measured review, collect one more normal round of drops
  // before freezing the dose. Do not lose the last opening before FEVER.
  const limit=elapsed>0 && elapsed<=100000 && s.fever?.charge<1660 ? 120000 : 100000;
  // With evidence of a double settlement the next rotation can take
  // only three normal observation periods. Leave one battle of slack
  // for the next proof, but only with high intake on all four items.
  const paired=busy && elapsed>0 && elapsed<=140000 && saved.flow?.epoch===s.epoch &&
    ['attack_up','crit_mult_up','crit_rate_up','speed_up'].every(k=>rates[k].rate>=48) &&
    saved.flow?.changes.some((e,i,a)=>e.count<=-24 && ['attack_up','crit_mult_up'].includes(e.item) &&
      now>=e.at && now-e.at<300000 && a[i-1]?.count<=-20 && a[i-1].item!==e.item &&
      e.at>=a[i-1].at && e.at-a[i-1].at<10000);
  const delay=busy ? Math.min(limit,Math.max(0,(paired?160000:300000)-elapsed)) : 0;
  const wait=!!(delay && last && now-last<delay && !nearRecruit(s,220) &&
    saved.flow?.changes.filter(e=>e.item==='speed_up' && e.count>0 && now-e.at<300000).length>=2);
  // Do not start a long layout job in the short hand-off between a
  // nomination and consumption if more speed stock is already waiting.
  const reserved=wait || (placing && s.items.speed_up>=2 && !nearRecruit(s,120)) || !!(batch && now-batch.captured<360000 &&
    (busy || s.items.speed_up-batch.amount>=2));
  const powerUntil=!batch && !placing && !wait && (pendingPack(s,saved,now) ?? pendingPower(s,saved,now));
  return powerUntil ? {wait:true,reserved,powerUntil} : {wait,reserved};
}

const idleHome=s=>s.view==='home' && s.mode==='normal' && !s.paused && !s.focused &&
  !s.fever.ready && !s.fever.running && !s.skillActive && !nearRecruit(s,120);
const free=s=>s.phase==='battle' && idleHome(s);
const launch=()=>fork(import.meta.filename,[],{
  windowsHide:true,execArgv:['--experimental-vm-modules'],stdio:['ignore','ignore','ignore','ipc']
});

export class SpeedReview {
  constructor(spawn=launch) { this.spawn=spawn; }
  next=0;
  close() {
    const child=this.child;
    this.child=undefined;
    child?.kill();
  }
  // A refresh retires the refill quote immediately. Keep only the old
  // timing and gain for scheduling an identical repeat behind a joint
  // confirmation. No identity, stats, or dose proof travel with it.
  get repeatHint() {
    const low=this.lowGain;
    if (!low) return this.refreshHint;
    if (low.refill && low.refill.amount===low.amount)
      return {at:low.at,epoch:low.epoch,amount:low.amount,gain:low.refill.gain};
  }
  observe(s,now,log,saved,lastSeal) {
    if (this.refreshHint && (s.focused || s.paused || s.epoch!==this.refreshHint.epoch ||
        s.items?.speed_up!==this.refreshHint.amount || now-this.refreshHint.at>=300000))
      this.refreshHint=undefined;
    if (!this.child) {
      // Two small restocks can cross the minimum gain together. Expire
      // only the timer for the smaller native rejection. All comparisons
      // and both frame groups must start again from a new capture.
      const low=this.lowGain,stock=s.items?.speed_up;
      if (low?.weak && !low.reported && now>=this.next && free(s) && s.battleLeft>=6 &&
          s.fever.charge<1680 && this.starting?.progress!==s.progress && this.repeatedSmall(s,now)) {
        log({event:'speed-audit-small-hold',stock,remaining:300000-(now-low.at)});
        low.reported=true;
      }
      if (low && this.next===low.at+120000 && now>=low.at+5000 && now<this.next &&
          s.epoch===low.epoch && free(s) && s.fever.charge<1680 && s.battleLeft>=6 &&
          Number.isSafeInteger(stock) && stock>=Math.max(20,low.amount+Math.min(13,Math.ceil(low.amount/2)))) {
        log({event:'speed-audit-refill',from:low.amount,stock,remaining:this.next-now});
        this.next=now;
        this.lowGain=undefined;
      } else if (low?.refill && this.next===low.at+120000 && now>=low.at+5000 &&
          this.next-now>10000 && s.epoch===low.epoch && free(s) && s.battleLeft>=6 &&
          s.fever.charge<1620 && (s.supply20 || s.supply20Extra) &&
          stock===low.amount && stock===low.refill.amount && stock>13 &&
          [s.items.attack_up,s.items.crit_mult_up,s.items.crit_rate_up].every(n=>Number.isSafeInteger(n) && n>=0) &&
          s.items.attack_up+s.items.crit_mult_up+(s.surplusCarry?0:s.items.crit_rate_up)<=6 &&
          now-lastSeal>=160000 && saved && !saved.pending) {
        const a=this.starting;
        const duringStudy=saved.recent?.verified && saved.last>low.at && now>=saved.last &&
          ['attack_up','crit_mult_up','crit_rate_up'].includes(saved.recent.item) &&
          saved.study?.epoch===s.epoch && saved.study.after?.length===1 &&
          s.endTick===saved.study.lastTick+100 && s.progress && s.progress===saved.study.progress &&
          a?.progress && a.progress!==s.progress;
        // A new collectible can retire a refill without changing equipped
        // gear or levels. Only advance the next review, never restore the
        // stale proof. Require a forward revision on the same control.
        const revisions=['revision','starRevision'];
        const collectionChanged=revisions.every(k=>Number.isSafeInteger(a?.collection?.[k]) &&
          Number.isSafeInteger(s.collection?.[k]) && s.collection[k]>=a.collection[k]) &&
          revisions.some(k=>s.collection[k]>a.collection[k]);
        const changed=!saved.study && a?.epoch===s.epoch && a.formation===s.formation &&
          now-lastSeal>=180000 && now-low.at>=30000 && s.progress && s.equipped &&
          a.progress && a.equipped && (a.progress!==s.progress || a.equipped!==s.equipped || collectionChanged) &&
          !(saved.usedAt?.speed_up>=this.started) && !this.current(s,now,saved.usedAt?.speed_up);
        if (!duringStudy && !changed) return;
        log({event:'speed-audit-refresh',stock,remaining:this.next-now,
          ...(duringStudy?{item:saved.recent.item}:{reason:collectionChanged?'collection revision':'stale refill'})});
        this.refreshHint=this.repeatHint;
        this.next=now;
        this.lowGain=undefined;
      }
      return;
    }
    const a=this.starting;
    const stale=s.epoch!==a.epoch || s.formation!==a.formation ||
      s.collection?.revision!==a.collection.revision || s.collection?.starRevision!==a.collection.starRevision ||
      s.items.speed_up<this.amount || ['weapon','jewel'].some(k=>s.worn?.[this.id]?.[k]!==a.worn[this.id]?.[k]);
    if (!stale && now-this.started<900000) return;
    this.close();
    this.next=now+5000;
    log({event:'speed-audit-discarded',reason:stale?'build or control':'expired'});
  }
  current(s,now,lastUse) {
    const proof=this.proof;
    if (proof && !(lastUse>=proof.captured) && matchesSpeedProof(proof,s,now)) return proof;
  }
  // A failed full-stack native comparison can authorize one additional
  // supply quote, never a dose. Changes to the build retire this evidence.
  refill(s,now,saved) {
    const low=this.lowGain,a=this.starting;
    if (!low?.refill || this.child || !a || saved.pending || saved.study ||
        saved.usedAt?.speed_up>=this.started || s.paused || s.focused ||
        !(now>=low.at && now-this.started<900000) || low.amount!==s.items.speed_up ||
        !(s.supply20 || s.supply20Extra) || !s.formation || !s.progress || !s.collection ||
        ['epoch','formation','progress','equipped'].some(k=>a[k]!==s[k]) ||
        s.collection.revision!==a.collection.revision || s.collection.starRevision!==a.collection.starRevision ||
        this.current(s,now,saved.usedAt?.speed_up)) return;
    return low.refill;
  }
  // An unmounted drop can advance the board revision even though
  // combat uses exactly the same pieces. This exception can only
  // postpone a rejected small review, never validate a refill or dose.
  sameSmallBoard(s,now) {
    const a=this.starting.collection,b=s.collection,low=this.lowGain;
    if (a?.revision===b?.revision) return true;
    if (!low.weak || now-low.at>=300000 || s.rateCapped!==this.id || s.smallCarrySpeed!==low.speed ||
        !Number.isSafeInteger(a?.revision) || !Number.isSafeInteger(b?.revision) || b.revision<=a.revision ||
        !Array.isArray(a.boards) || !a.boards.length) return false;
    // Several drops can advance inventory without changing any full
    // board. Only extend the scheduling hint for a tiny rejected stack.
    if (b.revision>a.revision+1 && !(low.amount<=13 && a.boards.every(board=>
        board?.pin===0 && board.sticker===0 && Array.isArray(board.placed) && board.placed.length))) return false;
    return Number.isSafeInteger(a.nextId) && a.nextId===b.nextId &&
      a.mounted && b.mounted &&
      JSON.stringify(a.mounted)===JSON.stringify(b.mounted) && JSON.stringify(a.boards)===JSON.stringify(b.boards);
  }
  // A previous sub-1% screen can defer an identical small stack only.
  // Never turn a rejected quote into a proof, or delay a larger refill.
  repeatedSmall(s,now) {
    const low=this.lowGain,a=this.starting;
    const well=low?.wellOnly && s.well && s.stage20Pack===false && s.supply20===false &&
      (low.amount<=39 || (low.wellTier===s.raidBest && [8,9,10].includes(s.raidBest) && s.surplusCarry===this.id)) &&
      s.rateCapped===this.id && s.smallCarrySpeed===low.speed;
    return low && a && (low.amount<=13 || well) && low.amount===s.items.speed_up &&
      now>=low.at && now-low.at<(well?300000:600000) && this.next===low.at+120000 &&
      Number.isSafeInteger(a.ranks?.[this.id]) && s.ranks?.[this.id]===a.ranks[this.id] &&
      ['epoch','formation','equipped'].every(k=>a[k]===s[k]) &&
      a.collection?.starRevision===s.collection?.starRevision && this.sameSmallBoard(s,now) &&
      (a.progress===s.progress || (low.weak && now-low.at<300000 && s.rateCapped===this.id &&
        s.smallCarrySpeed===low.speed));
  }
  eligible(s,now) {
    return !this.repeatedSmall(s,now) && !this.child && now>=this.next && s.items.speed_up>=2 && free(s) &&
      s.battleLeft>=6 && s.fever.charge<1680 && !!s.collection;
  }
  // Draining a frame worker can take the entire four-second capture
  // window. This can only request a pause, never grant a speed start.
  preparePause(s,now) {
    return s.phase==='result' && s.resultLeft>0 && s.resultLeft<=4 && idleHome(s) &&
      !this.child && s.items.speed_up>=2 && !!s.collection && s.fever.charge<1675 &&
      this.next<=now+s.resultLeft*1000 && !this.repeatedSmall(s,now);
  }
  // Recruitment can invalidate a fresh result during the brief retry
  // delay. Keep the next opening free without starting an audit early.
  reserve(s,now) {
    return this.eligible(s,now+15000);
  }
  // One large incoming speed stack can otherwise wait for an entire
  // queue of unrelated board previews. Give the board the first minute.
  boardPriority(s,now,saved) {
    const {flow}=saved;
    if (!this.eligible(s,now) || saved.pending || flow?.epoch!==s.epoch ||
        flow?.stock.speed_up!==s.items.speed_up ||
        !['attack_up','crit_mult_up','crit_rate_up'].every(k=>s.items[k]===0)) return false;
    const old=flow.changes.filter(e=>e.item==='speed_up' && e.at>(saved.usedAt?.speed_up??0) &&
      now-e.at>=60000 && now-e.at<900000);
    // At high speed even three separate 13-bottle drops can block
    // stage 20. Give the accumulated stack the same bounded audit slot.
    return (s.items.speed_up>=48 && old.some(e=>e.count>=48)) ||
      (s.supply20Extra===true && s.items.speed_up>26 && old.filter(e=>e.count===13).length>=3);
  }
  holdBoard(s,now,batch) {
    // Stop reserving as soon as the audit fails, becomes stale or uses
    // its three normal cycles. This cannot extend on later polls.
    return !!(this.boardStart===this.started && Number.isFinite(this.started) &&
      now>=this.started && now-this.started<60000 && (this.child || batch?.captured===this.started) &&
      !s.focused && !s.paused && s.epoch===this.starting.epoch && s.mode==='normal' &&
      s.collection?.revision===this.starting.collection.revision && !nearRecruit(s,120) &&
      !s.fever.ready && !s.fever.running && s.items.speed_up>=this.amount);
  }
  canExpand(s,prior,rate) {
    // Do not chase every incoming bottle. Reprice a small nomination once
    // when new stock can fund at least another complete speed lot.
    return !!prior && prior===this.proof && this.expanded!==prior.captured && prior.amount<20 &&
      speedTarget(s.items.speed_up,rate)-prior.amount>=20;
  }
  async start(api,s,now,log,rate,stopped,prior) {
    const full=speedTarget(s.items.speed_up,rate);
    const last=this.declined;
    const cold=!prior && (rate??0)===0 && full>=40;
    const retry=cold && last?.amount===full && now>=last.at && now-last.at<900000 &&
      ['epoch','formation','equipped','progress'].every(k=>s[k]===last.state[k]);
    let amount=retry?Math.ceil(full/2):full;
    if (!amount || !this.eligible(s,now) || stopped() ||
        (prior && !this.canExpand(s,prior,rate))) return;
    this.next=now+15000;
    const data=await api.capture();
    if (!data || stopped()) return;
    const base=await api.simulate([],8);
    if (!base || base.epoch!==s.epoch || stopped() ||
        JSON.stringify(data)!==JSON.stringify(await api.capture())) return;
    const end=await api.read();
    if (!free(end) || stopped() || ['epoch','endTick','formation','equipped','progress','levels']
      .some(k=>s[k]!==end[k]) || end.items.speed_up<amount) return;
    const carry=base.units.toSorted((a,b)=>b.dps-a.dps)[0];
    if (!carry || !(carry.dps*30>=base.damage*.7) || !s.worn?.[carry.id]) {
      this.next=now+180000;
      return;
    }
    const speed=data.stats?.[carry.id]?.speed;
    const used=data.world.units[carry.id]?.permanentItemUses?.speed_up;
    // A split below 2% of base speed can leave both halves below the
    // native 1% threshold. Screen the whole remaining stack in that band.
    if (!retry && Number.isFinite(speed) && s.items.speed_up<=Math.ceil(speed/50)+13 &&
        end.items.speed_up>=s.items.speed_up) amount=s.items.speed_up;
    data.time=new Date(now).toISOString();
    data.formation=s.formation;
    data.epoch=s.epoch;
    data.referenceSamples=8;
    data.reference={damage:base.damage,dps:Object.fromEntries(base.units.map(u=>[u.id,u.dps]))};
    const miss=this.marginMiss??this.marginTrial;
    const priced=!!this.marginMiss;
    this.marginMiss=this.marginTrial=undefined;
    const compatible=!prior && !retry && miss && s.supply20Extra && now>=miss.at && now-miss.at<300000 &&
      carry.id===miss.id && amount===miss.amount && amount===s.items.speed_up &&
      speed===miss.speed && used===miss.used && this.starting &&
      Number.isSafeInteger(s.epoch) && this.starting.epoch===s.epoch &&
      ['formation','equipped'].every(k=>s[k] && this.starting[k]===s[k]) &&
      s.collection.revision===this.starting.collection.revision &&
      s.collection.starRevision===this.starting.collection.starRevision;
    const rejectedGain=compatible && priced ? miss.gain : undefined;
    const child=this.child=this.spawn();
    if (prior) {
      this.expanded=prior.captured;
      this.proof=undefined;
    }
    this.declined=undefined;
    this.lowGain=this.refreshHint=undefined;
    this.started=now;
    this.starting=s;
    this.id=carry.id;
    this.amount=amount;
    this.next=now+120000;
    const fail=e=>log({event:'speed-audit-error',reason:String(e).slice(0,120)});
    child.on('error',fail);
    child.on('message',msg=>{
      if (this.child!==child) return;
      if (msg.error) return fail(msg.error);
      const proof=msg.proof;
      const finished=Date.now();
      const valid=proof?.captured===now && proof.id===carry.id && proof.amount===amount &&
        matchesSpeedProof(proof,s,finished);
      if (valid) {
        this.proof=proof;
        this.elapsed=finished-now;
      }
      // One fresh, independent smaller review after a cold full-stack
      // rejection. No reuse of the failed seeds or of stale approval.
      if (cold && !retry && !valid && !proof && Array.isArray(msg.blocks) && msg.blocks.length===2)
        this.declined={at:finished,amount,state:{epoch:s.epoch,formation:s.formation,
          equipped:s.equipped,progress:s.progress}};
      if (!prior && !proof && amount===s.items.speed_up &&
          Array.isArray(msg.blocks) && msg.blocks.length===2 &&
          ['fast','full','extended'].some(k=>msg.blocks.every(b=>b?.failed===k+'-below-1pct'))) {
        this.lowGain={at:finished,amount,epoch:s.epoch};
        const gain=msg.blocks[0].gain;
        // Other doses change progress. For a very weak small stack on
        // the same dominant carry, give the next supply five minutes.
        // This hint cannot create a refill quote or authorize spending.
        // Larger well drops can also be far below the 1% threshold.
        // Revisit in five minutes at most, or on any new inventory.
        // Later wells can accumulate more than 39 while still missing
        // even the 0.5% marginal screen. Require headroom both on base
        // speed and the measured gain. A restock invalidates this hint.
        const late=amount>39 && [8,9,10].includes(s.raidBest) && s.surplusCarry===carry.id &&
          speed>=210*amount && gain<=.00475;
        const well=s.well && s.stage20Pack===false && s.supply20===false &&
          (late || (amount>13 && amount<=39 && speed>=250*amount && gain<=.004));
        if ((well || (amount<=13 && speed>=400*amount && gain<=.0025)) &&
            s.rateCapped===carry.id && s.smallCarrySpeed===speed && Number.isFinite(speed) && gain>0 &&
            msg.blocks.every(b=>b.failed==='fast-below-1pct' && b.gain===gain)) {
          if (well) this.lowGain.wellOnly=true;
          if (late) this.lowGain.wellTier=s.raidBest;
          this.lowGain.weak=true;
          this.lowGain.speed=speed;
        }
        if (amount>13 && Number.isFinite(speed) && amount<=Math.ceil(speed/50) &&
            Number.isSafeInteger(used) && used>=0 && gain>0 && gain<.01 && msg.blocks[1].gain===gain) {
          this.lowGain.refill={id:carry.id,amount,speed,used,captured:now,gain};
          // A pair of matching full reviews can also cost a minute.
          // Combine only independent seed ranges, never two retries of
          // the cheap refill check. A rejection cannot authorize a dose.
          if (amount>=39 && Number.isFinite(gain) && gain>=.005 && gain<=.0055 &&
              msg.blocks.every((b,i)=>b.failed==='fast-below-1pct' && b.audit==='firstTen-margin' &&
                b.seed===now+i*160 && b.directGauge===true && b.firstTen>0 && b.full>0)) {
            const elapsed=finished-now;
            const previous=compatible && !priced && now-miss.start>=320 &&
              Math.abs(miss.gain-gain)<=1e-9 ? miss.at-miss.start : 0;
            const record={at:finished,id:carry.id,amount,speed,used,gain};
            if (gain<=.00515 || elapsed>=60000 || (elapsed>0 && elapsed+previous>=60000))
              this.marginMiss=record;
            else if (elapsed>0 && s.supply20Extra) this.marginTrial={...record,start:now};
          }
          this.declined=undefined;
        }
      }
      this.next=finished+(valid?10000:this.declined?15000:120000);
      log({event:'speed-audit',amount,name:carry.name,elapsed:finished-now,accepted:valid,
        blocks:msg.blocks,native:proof?.native});
    });
    child.on('exit',code=>{
      if (this.child!==child) return;
      this.child=undefined;
      if (prior && !this.proof) {
        // The caller rechecks expiry, use history, inventory and build.
        this.proof=prior;
        log({event:'speed-audit-fallback',amount:prior.amount,captured:prior.captured});
      }
      if (code) fail('Exit '+code);
    });
    child.send({data,name:carry.name,amount,seeds:[now,now+160],...(rejectedGain?{rejectedGain}:{})});
    log({event:'speed-audit-start',amount,stock:s.items.speed_up,name:carry.name,rate,
      ...(prior?{replaces:prior.amount}:retry?{retryOf:full}:{})});
    return true;
  }
}

// If the extra frame checks reject a sub-percent estimate, keep the
// original native rejection for restocking. It can never certify a dose.
export function batchBlocks({proof,reports}) {
  return reports.map(({rows:[r]})=>{
    const low=!proof && r.subPercent && ['fast','full','extended'].find(k=>
      r.gains[k]>0 && r.gains[k]<.01);
    const failed=low?low+'-below-1pct':r.failedAt;
    return {failed,gain:r.gains[failed?.split('-')[0]],...(low?{audit:r.failedAt}:{}),
      ...(r.repeatMargin?{repeatMargin:true}:{}),
      firstTen:r.holdout?.firstTen.gain,full:r.holdout?.full.gain,
      seed:r.holdout?.seedStart,directGauge:r.directGauge};
  });
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href && process.send) {
  os.setPriority(0,os.constants.priority.PRIORITY_BELOW_NORMAL);
  analysisChild(async ({data,name,amount,seeds,rejectedGain})=>{
    const {proof,reports}=await evaluateSpeedBatch(data,name,amount,seeds,undefined,rejectedGain);
    return {proof,blocks:batchBlocks({proof,reports})};
  });
}
