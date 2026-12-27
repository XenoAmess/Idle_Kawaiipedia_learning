export function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a,b) => a-b);
  const i = Math.floor(sorted.length/2);
  return values.length % 2 ? sorted[i] : (sorted[i-1] + sorted[i])/2;
}

// damageClockSeconds advances in combat, then stops for the result screen.
// Match a round by its projected end tick, never by its damage.
export class RoundTracker {
  active;
  lastEnd;
  observe(s) {
    const valid = !s.paused && !s.focused && s.mode === 'normal' &&
      !s.skillActive && Number.isFinite(s.endTick);
    if (!valid) {
      if (this.active) this.active.reject ??= 'interrupted';
      return;
    }
    if (s.phase === 'battle' && s.endTick !== this.active?.endTick) {
      this.active = { endTick:s.endTick, epoch:s.epoch, formation:s.formation,
        ranks:s.ranks, favoriteTimes:s.favoriteTimes,
        equipped:s.equipped, progress:s.progress, reject:s.battleLeft < 6.5 ? 'late' : null };
    }
    const a = this.active;
    if (a) {
      if (s.epoch !== a.epoch) a.reject ??= 'focus';
      if (s.formation !== a.formation || s.equipped !== a.equipped || s.progress !== a.progress)
        a.reject ??= 'build';
    }
    if (s.phase !== 'result' || s.endTick === this.lastEnd || !s.lastDamage) return;
    this.lastEnd = s.endTick;
    this.active = null;
    const reject = a?.endTick !== s.endTick ? 'missing-start' : a.reject;
    const result = { event: reject ? 'excluded-round' : s.fever.round ? 'fever-round' : 'round',
      reason: reject || undefined, damage:s.lastDamage, roster:s.roster, levels:s.levels,
      feverRound:s.fever.round, endTick:s.endTick, rare:s.enemyRare, boost:s.reelBoost };
    if (!reject) {
      // Only carry the first observation in memory. Avoid copying the roster to every JSONL event.
      Object.defineProperty(result,'opening',{value:{ranks:a.ranks,favoriteTimes:a.favoriteTimes}});
    }
    return result;
  }
}
