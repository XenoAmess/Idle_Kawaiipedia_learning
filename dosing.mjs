import { compareElixirs } from './elixirs.mjs';

// A short run of normal battles can be very noisy. Limit its influence over the 40-sample estimate.
export function selectRecipient(finalists, rounds) {
  if (rounds.length < 3) return;
  const contenders = [];
  for (const plan of finalists) {
    if (!(plan.share > 0)) continue;
    const rate = plan.item === 'crit_rate_up';
    if (rate ? !(plan.screen >= 0 && plan.gain >= 0 && plan.expectedGain > 0) :
        !(plan.screen > 0 && plan.gain > 0)) continue;
    const actual = rounds.map(r=>r.byUnit[plan.id] || 0);
    const observedShare = actual.reduce((a,b)=>a+b,0) / rounds.reduce((n,r)=>n+r.damage,0);
    if (!(observedShare > 0)) continue;
    const weight = Math.max(0.8, Math.min(1.2, 0.8 + 0.2 * observedShare / plan.share));
    const gain = rate ? plan.expectedGain : plan.gain;
    contenders.push({...plan, observedShare, actual, score:gain * weight / plan.amount});
  }
  return contenders.sort((a,b)=>b.score-a.score)[0];
}

export class Dosing {
  rounds = [];
  hold = {};
  next = 0;
  constructor(saved = {}, persist = () => {}) {
    this.saved = saved;
    this.persist = persist;
  }
  record(s, sample) {
    if (this.formation !== s.formation || this.equipped !== s.equipped || this.epoch !== s.epoch) {
      this.rounds = [];
      this.formation = s.formation;
      this.equipped = s.equipped;
      this.epoch = s.epoch;
    }
    if (sample?.event !== 'round' || !s.contributions) return;
    this.rounds.push({ damage:sample.damage, byUnit:s.contributions, critReturns:s.critReturns });
    if (this.rounds.length > 6) this.rounds.shift();
  }
  pick(s, now) {
    if (this.saved.pending || this.rounds.length < 3 || now < this.next ||
        now - (this.saved.last ?? -Infinity) < 120000 || s.paused || s.focused ||
        s.mode !== 'normal' || s.view !== 'home' || s.phase !== 'result' || s.resultLeft < 6 ||
        s.invites.length || s.fever.running || s.fever.ready || s.skillActive) return;
    return ['attack_up','speed_up','crit_mult_up','crit_rate_up']
      .find(item => s.items[item] > 0 && !(now < this.hold[item]));
  }
  async attempt(api, s, now, stopped = () => false) {
    const item = this.pick(s,now);
    if (!item || !api.canDose || stopped()) return;
    this.next = now + 12000;
    let comparison;
    try { comparison = await compareElixirs(api,item,item === 'speed_up' ? 1 : 3,this.rounds); }
    catch (err) { return {event:'elixir-deferred',item,reason:err.message.slice(0,140)}; }
    if (stopped()) return;
    const plan = selectRecipient(comparison.finalists || [],this.rounds);
    if (!plan) {
      this.hold[item] = now + 300000;
      return {event:'elixir-deferred',item,reason:'insufficient evidence'};
    }
    const {epoch, endTick, formation, equipped, levels} = s;
    const {stock, baseline} = comparison;
    const pending = {id:plan.id, item, amount:plan.amount, used:plan.used, stock, endTick, now};
    // Any lost reply leaves a durable hold, even across reconnects. Never blindly repeat a dose.
    this.saved.pending = pending;
    this.persist(this.saved);
    const result = await api.dose({...pending,epoch,formation,equipped,levels});
    if (!result || result.verified) delete this.saved.pending;
    if (result?.verified) {
      this.saved.last = Date.now();
      this.saved.recent = {...pending,name:plan.name,beforeShare:plan.observedShare,after:result.after};
      this.rounds = [];
    }
    this.persist(this.saved);
    return {event:result ? 'elixir' : 'elixir-deferred',...plan,baseline,endTick, ...result,
      reason:result ? undefined : 'stale or interrupted'};
  }
}
