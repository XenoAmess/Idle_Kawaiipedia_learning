import {bagWindow} from './bag-plan.mjs';

// A normal drop can raise a level. During an active elixir comparison
// require a completed sample and a level-neutral, otherwise idle settlement.
export function observationSlot(s,study) {
  return !!study && [1,2].includes(study.after?.length) && study.lastTick===s.endTick &&
    study.endTick<s.endTick && s.epoch===study.epoch && s.ranks?.[study.id]===study.rank &&
    ['formation','equipped','progress'].every(k=>s[k]===study[k]);
}

// Only the current star and hunt targets can claim an earlier settlement.
// Native planning still recomputes space and ownership before both steps.
export function urgentBag(s,skip=[]) {
  if (!(s.resultLeft>=7) || !s.collection?.bags) return;
  const {starId,huntIds,bags}=s.collection;
  return [starId,...(huntIds??[])].find(id=>{
    const n=bags[id]?.free;
    return !!id && !skip.includes(id) && bagWindow(s,id) && Number.isSafeInteger(n) && n>=0 && n<=4;
  });
}

export class BagWatch {
  constructor(state,persist) {
    this.state=state;
    this.persist=persist;
    this.backoff=new Map();
    this.next=0;
    this.urgentTick=undefined;
  }
  save(state) {
    this.persist(state);
    this.state=state;
  }
  // A star with no eligible pieces can remain full for several minutes.
  // Give another tracked bag one chance at the next settlement instead.
  urgentTarget(s,now,trials=[]) {
    if (!urgentBag(s) || this.urgentTick===s.endTick || trials.some(t=>t.status==='pending')) return;
    return urgentBag(s,this.exclusions(s,now,trials).skip);
  }
  exclusions(s,now,trials) {
    const skip=[],protect=[];
    for (const t of trials.filter(t=>t.status==='active')) {
      const c=t.change;
      if (c.quality===6 && c.from && c.to && c.from!==c.to && s.worn?.[c.unitId]?.[c.slot]===c.to)
        protect.push(c);
      else skip.push(c.unitId);
    }
    for (const [id,delay] of this.backoff) {
      // A new drop can be either a removable item or a stronger witness.
      // Only a negative inventory scan expires early. A prior receipt or
      // a level-changing rehearsal always keeps its own cooldown.
      const free=s.collection?.bags?.[id]?.free;
      const changed=Number.isSafeInteger(free) && free>=0 && free<delay.free;
      if (!changed && delay.until>now) skip.push(id);
      else this.backoff.delete(id);
    }
    return {skip,protect};
  }
  async poll(api,s,now,trials,log,stopped,steady=false,target) {
    if (!bagWindow(s,target) || stopped() || (!target && now<this.next) || !api.bagStep ||
        trials.some(t=>t.status==='pending')) return false;
    const {last,pending}=this.state;
    if (pending) {
      if (!this.warned) log({event:'bag-unconfirmed',name:pending.summary.name});
      this.warned=true;
      return false;
    }
    if (last && (last.endTick===s.endTick || now<last.next)) return false;
    const {skip,protect}=this.exclusions(s,now,trials);
    if (target) {
      if (target!==urgentBag(s,skip) || this.urgentTick===s.endTick) return false;
      this.urgentTick=s.endTick;
    } else this.next=now+60000;
    const req={epoch:s.epoch,endTick:s.endTick,skip,steady,protect,...(target?{target}:{})};
    const offer=await api.bagStep(req);
    if (!offer || stopped()) return false;
    this.next=now+16000;
    if (offer.soon) return false;
    if (offer.wouldLevel) {
      this.backoff.set(offer.id,{until:now+40000});
      return false;
    }
    if (offer.blocked) {
      const free=s.collection?.bags?.[offer.id]?.free;
      const blocked=Number.isSafeInteger(free) && free>=0 && free<=4 ? free : undefined;
      this.backoff.set(offer.id,{until:now+300000,free:blocked});
      log({event:'bag-protected',name:offer.name,free:blocked});
      return false;
    }
    const {plan,summary}=offer;
    if ((target && plan.id!==target) || plan.id!==summary.id || skip.includes(plan.id) || !plan.ids.length ||
        protect.some(c=>c.unitId===plan.id && (plan.ids.includes(c.from) || plan.ids.includes(c.to))) ||
        summary.count!==plan.ids.length || !Number.isInteger(summary.highest) ||
        summary.highest<1 || summary.highest>5 || (summary.highest===5)!==(summary.q5>0) ||
        ![plan.coveredLow,plan.coveredQ5,plan.coveredSingle].every(n=>Number.isSafeInteger(n) && n>=0) ||
        plan.eligible!==plan.coveredLow+plan.coveredQ5+plan.coveredSingle ||
        plan.q5!==summary.q5 || plan.singleCount!==summary.singleCount ||
        !Number.isSafeInteger(plan.extraCount) || plan.extraCount<0 || plan.extraCount>summary.count ||
        plan.extraCount!==summary.extraCount ||
        summary.q5!==Math.min(plan.coveredQ5,Math.max(0,summary.count-plan.coveredLow)) ||
        summary.singleCount!==Math.max(0,summary.count-plan.coveredLow-plan.coveredQ5) ||
        summary.singleCount>plan.coveredSingle ||
        !Number.isSafeInteger(summary.freeAfter) || summary.freeAfter>32 ||
        !Number.isSafeInteger(plan.free) || plan.free<0 || plan.free>4 || summary.freeAfter<plan.free ||
        plan.witnesses.length!==plan.ids.length || plan.witnesses.some(k=>plan.ids.includes(k)))
      throw Error('Unexpected bag plan');
    const intent={...req,commit:plan,summary};
    this.save({last,pending:intent});
    // An exception, timeout or crash leaves the exact intent on disk.
    // Only a definite precondition failure is safe to discard here.
    const receipt=stopped()?null:await api.bagStep(intent);
    if (receipt===null) {
      this.save({last});
      return false;
    }
    const verified=receipt?.verified===true && receipt.saved===true &&
      Object.entries(summary).every(([k,v])=>receipt[k]===v);
    if (verified) {
      this.save({last:{...summary,endTick:s.endTick,at:now,next:now+(last?16000:60000)}});
      this.backoff.set(plan.id,{until:now+60000});
    }
    log({event:'bag-salvage',...summary,verified,saved:receipt?.saved,steady,...(target?{priority:true}:{})});
    return true;
  }
}
