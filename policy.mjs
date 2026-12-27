// Prefer immediate expected damage. A modest bonus breaks ties for useful team buffs.
export function score(o) {
  const crit = Math.min(100, o.crit) / 100;
  const support = /share|potency|speed_mult/.test(o.trait) ? 1.15 : 1;
  return o.attack * o.speed * (1 + (o.level - 1) * 100 / 998) * (1 + crit * (o.mult - 1)) * support;
}

export class Policy {
  job = null;
  lastGear = -Infinity;
  lastSeal = -Infinity;
  gearId = -1;
  damage = [];
  lastHit = 0;
  next = 0;
  failures = 0;
  forecast = null;
  estimate() {
    if (!this.damage.length) return this.forecast;
    const sorted = [...this.damage].sort((a,b) => a - b);
    const observed = 3 * sorted[Math.floor(sorted.length / 2)];
    return this.forecast ? Math.round(this.forecast * 0.7 + observed * 0.3) : observed;
  }

  decide(s, now) {
    if (s.paused || s.focused || s.mode !== 'normal' || (this.job && this.job.epoch !== s.epoch)) {
      this.job = null;
      return;
    }
    if (s.phase === 'result' && !s.fever.running && s.lastDamage && s.lastDamage !== this.lastHit) {
      this.lastHit = s.lastDamage;
      this.damage.push(s.lastDamage);
      if (this.damage.length > 18) this.damage.shift();
    }
    if (now < this.next) return;
    const act = (action, value, after = 700) => ({ action, value, after, view: s.view, epoch: s.epoch });
    const job = this.job;
    if (job) {
      if (s.view === 'home') {
        this.job = null;
        this.next = now + 2000;
        return;
      }
      const age = now - job.since;
      if (job.type === 'invite' && s.view === 'invite') {
        if (s.stage === 'chosen' || s.stage === 'breaking') return;
        if (age > 90000 || s.stage === 'none') return act('leave');
        if (s.stage === 'sealed') return act('letter', null, 1400);
        if (s.stage === 'cards' && s.offers.length) {
          const [best] = [...s.offers].sort((a,b) => score(b) - score(a));
          return act('recruit', best.id, 3500);
        }
      }
      if (job.type === 'gear') {
        if (s.view === 'gear') return act(job.opened || age > 15000 ? 'back' : 'recommend');
        if (s.view === 'bulk' && job.opened) {
          if (s.bulkReady) return act('equip');
          if (age > 9000 || (s.changes && !s.changes.includes('…'))) return act('cancel');
        }
      }
      if (job.type === 'challenge' && s.view === 'seals') {
        if (age > 12000) return act('close');
        return act(s.selected === job.value ? 'start' : 'select', job.value);
      }
      if (age > 90000) this.job = null;
      return;
    }

    if (s.view === 'welcome') return act('collect', null, 2500);
    if (s.view !== 'home') return;
    if (s.fever.ready && !s.fever.running) return act('fever', null, 4000);
    if (s.invites.length) return act('invite', Math.max(...s.invites));
    if (now - this.lastGear > 300000 && this.gearId !== s.gear) return act('gear');
    // Normal rounds grow the rarity meter. Sample challenges only with enough normal damage.
    if (!s.canChallenge || s.fever.running || s.phase !== 'result' || this.damage.length < 5 ||
        now - this.lastSeal < 900000) return;
    const estimate = this.estimate();
    if (s.nextSeal !== 11 && s.nextHp > 0 && estimate >= s.nextHp * 0.95 &&
        !s.seals[s.nextSeal-1]?.[0]) return act('challenge', s.nextSeal);
    // Infrequent repeat for basic elixirs, balanced by current inventory.
    const options = [['attack_up', 4, 20500000], ['crit_rate_up', 5, 31500000], ['crit_mult_up', 6, 42000000]]
      .filter(([,id,hp]) => s.seals[id-1]?.[0] > 0 && estimate > hp*1.5)
      .sort(([a],[b]) => s.items[a] - s.items[b]);
    if (options.length && s.nextSeal <= 10) return act('challenge', options[0][1]);
  }

  done(s, request, success, now) {
    this.next = now + request.after;
    if (!success) {
      if (++this.failures >= 3) {
        this.job = null;
        this.next = now + 60000;
        this.failures = 0;
      }
      return;
    }
    this.failures = 0;
    const {action, value} = request;
    if (['gear','challenge','invite'].includes(action))
      this.job = { type: action, value, epoch: s.epoch, since: now };
    if (action === 'recommend') this.job.opened = true;
    if (action === 'back') { this.lastGear = now; this.gearId = s.gear; }
    if (action === 'start') this.lastSeal = now;
    if (['back','start','close','leave'].includes(action)) this.job = null;
  }
}
