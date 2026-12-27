// This predicate also runs inside the guarded renderer action. Each
// quarter of the dose must stay close to the earlier marginal gains.
export function confirmedPowerBatch(p) {
  const {item,amount,stock,used,share,observedShare,curve,rivalGain}=p;
  const large=Number.isSafeInteger(amount) && amount>=12 && amount%12===0 && curve?.step!=null;
  if (large) {
    if (!(stock>=amount && share>=0.9 && observedShare>=0.9) || curve?.step!==amount/4) return false;
  }
  if (!['attack_up','crit_mult_up'].includes(item) || (!large && amount!==12) ||
      !Number.isSafeInteger(stock) || (!large && stock<48) || !Number.isSafeInteger(used) || used<48 ||
      !(share>=0.8 && share<=1 && observedShare>=0.8 && observedShare<=1) ||
      !Number.isSafeInteger(rivalGain) || rivalGain<=0) return false;
  for (const group of [curve?.screen,curve?.gain]) {
    if (!Array.isArray(group) || group.length!==3 ||
        !group.every(n=>Number.isSafeInteger(n) && n>0)) return false;
    const [a,b,c]=group;
    const parts=[a,b-a,(c-b)/2];
    if (Math.min(...parts)<Math.max(...parts)*0.9) return false;
  }
  const [first,half,full]=curve.gain;
  return first===p.smallGain && half-first===p.secondGain &&
    full===p.gain && curve.screen[2]===p.screen &&
    Math.min(first,half-first,(full-half)/2)>=4*rivalGain*(amount/12);
}
