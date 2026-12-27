// Stage 11 always plays the ending. Above it, only stages whose normal
// victory flow is known are eligible, and only for the first clear.
export function battleSeal(id) {
  return Number.isInteger(id) && ((id>=1 && id<=10) || id===12 || id===13);
}

// Also sent to the renderer. Recheck the unlock and clear counts there
// in case the player completed the stage since the decision.
export function firstClear(s,allowed=battleSeal) {
  const id=s.nextSeal;
  if (!allowed(id) || !(s.nextHp>0) || s.seals[id-1]?.[0]) return false;
  if (id<=10) return true;
  return s.nextHp===(id===12?5e12:15e12) && s.seals[id-1]?.[0]===0 &&
    s.seals[10]?.[0]>0 && s.seals[id-2]?.[0]>0;
}
