import {bagWindow} from './bag-plan.mjs';

// A normal drop can raise a level. During an active elixir comparison
// require a completed sample and a level-neutral, otherwise idle settlement.
export function observationSlot(s,study) {
  return !!study && [1,2].includes(study.after?.length) && study.lastTick===s.endTick &&
    study.endTick<s.endTick && s.epoch===study.epoch && s.ranks?.[study.id]===study.rank &&
    ['formation','equipped','progress'].every(k=>s[k]===study[k]);
}

export class BagWatch {
  constructor(state,persist) {
    this.state=state;
    this.persist=persist;
    this.backoff=new Map();
    this.next=0;
  }
  save(state) {
    this.persist(state);
    this.state=state;
  }
  async poll(api,s,now,trials,log,stopped,steady=false) {
    if (!bagWindow(s) || stopped() || now<this.next || !api.bagStep ||
        trials.some(t=>t.status==='pending')) return false;
    const {last,pending}=this.state;
    if (pending) {
      if (!this.warned) log({event:'bag-unconfirmed',name:pending.summary.name});
      this.warned=true;
      return false;
    }
    if (last && (last.endTick===s.endTick || now<last.next)) return false;
    const skip=trials.filter(t=>t.status==='active').map(t=>t.change.unitId);
    for (const [id,until] of this.backoff) {
      if (until>now) skip.push(id);
      else this.backoff.delete(id);
    }
    this.next=now+60000;
    const req={epoch:s.epoch,endTick:s.endTick,skip,steady};
    const offer=await api.bagStep(req);
    if (!offer || stopped()) return false;
    this.next=now+16000;
    if (offer.wouldLevel) {
      this.backoff.set(offer.id,now+40000);
      return false;
    }
    if (offer.blocked) {
      this.backoff.set(offer.id,now+300000);
      log({event:'bag-protected',name:offer.name});
      return false;
    }
    const {plan,summary}=offer;
    if (plan.id!==summary.id || skip.includes(plan.id) || !plan.ids.length ||
        summary.count!==plan.ids.length || summary.highest>4 || summary.freeAfter>32 ||
        plan.free>4 || plan.witnesses.length!==plan.ids.length) throw Error('Unexpected bag plan');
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
      this.backoff.set(plan.id,now+60000);
    }
    log({event:'bag-salvage',...summary,verified,saved:receipt?.saved,steady});
    return true;
  }
}
