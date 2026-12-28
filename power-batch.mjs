// This predicate also runs inside the guarded renderer action. Each
// segment must have comparable per-bottle returns. The last segment
// includes the remainder only when the exact stock was simulated.
export function confirmedPowerBatch(p) {
  const {item,amount,stock,used,share,observedShare,curve,rivalGain}=p;
  const large=curve?.step!=null;
  const step=large ? curve.step : 3;
  if (large) {
    if (!Number.isSafeInteger(amount) || amount<4 || step!==Math.floor(amount/4) ||
        !(stock>=amount && share>=0.9 && observedShare>=0.9) ||
        (amount%12!==0 && stock!==amount)) return false;
  }
  if (!['attack_up','crit_mult_up'].includes(item) || (!large && amount!==12) ||
      !Number.isSafeInteger(stock) || (!large && stock<48) || !Number.isSafeInteger(used) || used<48 ||
      !(share>=0.8 && share<=1 && observedShare>=0.8 && observedShare<=1) ||
      !Number.isInteger(rivalGain) || rivalGain<=0) return false;
  for (const group of [curve?.screen,curve?.gain]) {
    if (!Array.isArray(group) || group.length!==3 ||
        !group.every(n=>Number.isInteger(n) && n>0 && Number.isFinite(n*4))) return false;
    const [a,b,c]=group;
    const parts=[a/step,(b-a)/step,(c-b)/(amount-2*step)];
    if (Math.min(...parts)<Math.max(...parts)*0.9) return false;
  }
  const [first,half,full]=curve.gain;
  return first===p.smallGain && half-first===p.secondGain &&
    full===p.gain && curve.screen[2]===p.screen &&
    Math.min(first/step,(half-first)/step,(full-half)/(amount-2*step))>=4*rivalGain/3;
}
