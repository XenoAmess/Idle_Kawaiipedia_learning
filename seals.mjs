// Stage 11 always plays the ending. Above it, only stages whose normal
// victory flow is known are eligible, and only for the first clear.
export function battleSeal(id) {
  return Number.isInteger(id) && ((id>=1 && id<=10) || (id>=12 && id<=45));
}

// Also sent to the renderer. Recheck the unlock and clear counts there
// in case the player completed the stage since the decision.
export function firstClear(s,allowed=battleSeal) {
  const id=s.nextSeal;
  if (!allowed(id) || !(s.nextHp>0) || s.seals[id-1]?.[0]) return false;
  if (id<=10) return true;
  const hp=[5e12,15e12,30e12,60e12,125e12,250e12,500e12,1e15,2e15];
  // The first twenty definitions are static. The game extends stage 20
  // through three distinct growth ranges and seals everything after 45.
  if (id>20 && s.nextGenerated!==true) return false;
  const expected=id<=20 ? hp[id-12] : hp.at(-1)*2**(Math.min(30,id)-20)*
    10**Math.max(0,Math.min(40,id)-30)*15000**Math.max(0,id-40);
  if (s.nextHp!==expected || s.seals[id-1]?.[0]!==0) return false;
  for (let prior=11;prior<id;prior++) if (!(s.seals[prior-1]?.[0]>0)) return false;
  return true;
}
