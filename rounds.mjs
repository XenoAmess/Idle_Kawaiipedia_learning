export function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a,b) => a-b);
  const i = Math.floor(sorted.length/2);
  return values.length % 2 ? sorted[i] : (sorted[i-1] + sorted[i])/2;
}

// Account for time spent simulating or applying an action before sleeping.
// Observe the new phase shortly after the displayed timer runs out.
export function pollDelay(s,workMs,hasJob=false) {
  if (hasJob) return 500;
  if (s.paused || s.focused || s.view!=='home' || s.mode!=='normal' || s.skillActive) return 2400;
  const remaining=s.phase==='battle'?s.battleLeft:s.phase==='result'?s.resultLeft:null;
  if (!Number.isFinite(remaining) || remaining<0 || !Number.isFinite(workMs) || workMs<0) return 2400;
  const target=Math.min(2400,Math.round(remaining*1000)+250);
  return Math.max(250,Math.round(target-workMs));
}

// damageClockSeconds advances in combat, then stops for the result screen.
// Match a round by its projected end tick, never by its damage.
export class RoundTracker {
  active;
  lastEnd;
  constructor(events=[],pid,now=Date.now(),initial) {
    if (!Number.isInteger(pid) || pid<1) return;
    // A reconnect can land on a settlement already logged by the previous worker.
    // Restore only its identity, never evidence for a new decision.
    const sample=events.findLastIndex(e=>['round','fever-round','excluded-round'].includes(e.event));
    if (sample<0) return;
    const previous=events[sample];
    const elapsed=now-Date.parse(previous.time);
    // An open selector can suspend the result timer for much longer than a normal settlement.
    const sameResult=initial?.mode==='normal' && initial.phase==='result' &&
      initial.endTick===previous.endTick && previous.damage>0 && initial.lastDamage===previous.damage;
    if (!(elapsed>=0 && Number.isFinite(previous.endTick)) || (elapsed>12000 && !sameResult)) return;
    for (let i=events.length-1;i>=0;i--) {
      const e=events[i];
      if (e.event==='game-closed') return;
      if (e.event!=='attached') continue;
      if (e.pid!==pid) return;
      if (i<sample) {
        this.lastEnd=previous.endTick;
        return;
      }
    }
  }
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
        equipped:s.equipped, progress:s.progress, firstLeft:s.battleLeft,
        reject:Number.isFinite(s.battleLeft) && s.battleLeft>=6.5 ? null : 'late' };
    }
    const a = this.active;
    // Preserve pre-drop evidence for the dose study only. All live decisions require the new build.
    const autoEquip=a && !a.reject && s.phase==='result' && !s.fever.round &&
      s.epoch===a.epoch && s.endTick===a.endTick && s.formation===a.formation &&
      s.progress===a.progress && s.equipped!==a.equipped &&
      typeof s.beforeAutoEquip==='string' && s.beforeAutoEquip===a.equipped;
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
    if (a?.endTick===s.endTick && Number.isFinite(a.firstLeft))
      result.firstLeft=Number(a.firstLeft.toFixed(3));
    if (autoEquip) result.autoEquip=true;
    if (!reject || autoEquip) {
      // Only carry the first observation in memory. Avoid copying the roster to every JSONL event.
      Object.defineProperty(result,'opening',{value:{ranks:a.ranks,favoriteTimes:a.favoriteTimes}});
    }
    return result;
  }
}
