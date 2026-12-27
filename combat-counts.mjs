// Sent to the renderer. Native history groups damage into ten-second
// buckets. A boundary or special battle can make a bucket unusable.
export function combatCounts(state,history) {
  const battle=state.lastBattleDamage;
  const tick=Math.round(state.damageClockSeconds*60);
  if (state.battleMode!=='normal' || state.battlePhase!=='result' || state.battleFever ||
      state.skillRun || !battle?.byUnit || !(battle.total>0) || !Number.isSafeInteger(tick) ||
      tick<=0 || tick%600 || !Array.isArray(history?.buckets)) return;
  const target=tick/600-1;
  const bucket=history.buckets.slice(-2).find(b=>b?.bucket===target);
  if (!bucket?.combatByUnit || bucket.special || !bucket.byUnit ||
      Math.round(bucket.value)!==Math.round(battle.total)) return;
  const counts={};
  for (const [id,damage] of Object.entries(battle.byUnit)) {
    if (!(damage>0) || Math.round(damage)!==Math.round(bucket.byUnit[id])) continue;
    const row=bucket.combatByUnit[id];
    if (!row) continue;
    const {attacks,crits,echoCount}=row;
    if ([attacks,crits,echoCount].every(n=>Number.isSafeInteger(n) && n>=0) &&
        attacks>0 && crits<=attacks) counts[id]={attacks,crits,echoCount};
  }
  if (Object.keys(counts).length) return counts;
}
