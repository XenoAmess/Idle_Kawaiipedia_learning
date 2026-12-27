// This predicate also runs inside the guarded renderer action. Each
// three-bottle increment must stay close to both previous increments.
export function confirmedPowerBatch(p) {
  const {item,amount,stock,used,share,observedShare,curve,rivalGain}=p;
  if (!['attack_up','crit_mult_up'].includes(item) || amount!==12 ||
      !Number.isSafeInteger(stock) || stock<48 || !Number.isSafeInteger(used) || used<48 ||
      !(share>=0.8 && share<=1 && observedShare>=0.8 && observedShare<=1) ||
      !Number.isSafeInteger(rivalGain) || rivalGain<=0) return false;
  for (const group of [curve?.screen,curve?.gain]) {
    if (!Array.isArray(group) || group.length!==3 ||
        !group.every(n=>Number.isSafeInteger(n) && n>0)) return false;
    const [a,b,c]=group;
    const parts=[a,b-a,(c-b)/2];
    if (Math.min(...parts)<Math.max(...parts)*0.9) return false;
  }
  const [three,six,twelve]=curve.gain;
  return three===p.smallGain && six-three===p.secondGain &&
    twelve===p.gain && curve.screen[2]===p.screen &&
    Math.min(three,six-three,(twelve-six)/2)>=4*rivalGain;
}
