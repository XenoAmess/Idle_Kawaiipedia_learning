// Passed to the renderer as well. Require near-linear response in each
// comparison, so a rare critical roll alone cannot authorize twelve bottles.
export function confirmedRateBatch(plan) {
  const {item,amount,stock,used,share,observedShare,expectedGain,rivalGain,curve}=plan;
  // A high-stock six must beat the alternative per three bottles in both
  // halves, with matching gains on the small and larger simulation panels.
  if (item==='crit_rate_up' && amount===6) {
    if (!(stock>=72 && used>=24 && share>=0.3 && share<=1 && observedShare>=0.3 && observedShare<=1) ||
        !Number.isSafeInteger(rivalGain) || rivalGain<=0 ||
        !Number.isSafeInteger(expectedGain) || expectedGain<2*rivalGain) return false;
    for (const pair of [curve?.screen,curve?.gain]) {
      if (!Array.isArray(pair) || pair.length!==2 || !pair.every(n=>Number.isSafeInteger(n) && n>0) ||
          Math.abs(pair[1]-2*pair[0])>pair[0]*0.05) return false;
    }
    const [first,total]=curve.gain;
    return first===plan.smallGain && total-first===plan.secondGain &&
      Math.min(first,total-first)>=rivalGain &&
      curve.screen.every((n,i)=>Math.abs(n-curve.gain[i])<=curve.gain[i]*0.15);
  }
  if (item!=='crit_rate_up' || amount!==12 || !(stock>=36 && used>=24) ||
      !(share>=0.5 && share<=1 && observedShare>=0.5 && observedShare<=1) ||
      !Number.isSafeInteger(rivalGain) || rivalGain<0 || !Number.isSafeInteger(expectedGain) ||
      !(expectedGain>0 && expectedGain>=8*rivalGain)) return false;
  const linear=group=>{
    if (!Array.isArray(group) || group.length!==3 || !group.every(v=>Number.isSafeInteger(v) && v>0)) return false;
    const [three,six,twelve]=group;
    return Math.abs(six-2*three)<=three*0.05 && Math.abs(twelve-2*six)<=six*0.05;
  };
  if (curve?.intervals) {
    // The first three can cross a discrete roll in both simulation
    // panels. Require agreement on the marginal benefit beyond it.
    if (stock<72 || share<0.8 || observedShare<0.8 || !(expectedGain>=12*rivalGain) ||
        !Array.isArray(curve.intervals) || curve.intervals.length!==3 ||
        !curve.intervals.every(row=>Array.isArray(row) && row.length===3 &&
          row.every(v=>Number.isFinite(v) && v>0 && v<1) &&
          Math.abs(row[1]-2*row[0])<=row[0]*0.05 &&
          Math.abs(row[2]-2*row[1])<=row[1]*0.05)) return false;
    const tails=[];
    for (const group of [curve.screen,curve.gain]) {
      if (!Array.isArray(group) || group.length!==3 ||
          !group.every(v=>Number.isSafeInteger(v) && v>0)) return false;
      const [first,six,full]=group,second=six-first,last=full-six;
      if (!(first>=1.25*second && second>0 && second>=2*rivalGain &&
          last>=4*rivalGain && Math.abs(last-2*second)<=second*0.05)) return false;
      tails.push([second,last]);
    }
    return plan.smallGain===curve.gain[0] && plan.secondGain===tails[1][0] &&
      tails[0].every((n,i)=>Math.abs(n-tails[1][i])<=tails[1][i]*0.15);
  }
  if (!linear(curve?.screen) || !linear(curve?.gain)) return false;
  const [three,six,twelve]=curve.gain;
  return three>=2*rivalGain && six-three>=2*rivalGain && twelve-six>=4*rivalGain;
}
