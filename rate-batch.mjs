// Passed to the renderer as well. Require near-linear response in each
// comparison, so a rare critical roll alone cannot authorize twelve bottles.
export function confirmedRateBatch(plan) {
  // These are rounded damage estimates. Leave headroom for the largest
  // multiplier in the marginal comparison across 5000 bottles.
  const damage=n=>Number.isInteger(n) && Number.isFinite(n*8*5000);
  const {item,amount,stock,used,share,observedShare,expectedGain,rivalGain,curve}=plan;
  // Recompute eligibility from absolute contributions. A temporary buff,
  // a missing round or a different capped carry cannot qualify a successor.
  const capped=curve?.capped;
  const trials=curve?.trials;
  const comparison=curve?.comparison;
  if (trials!=null && (!capped || comparison!=null)) return false;
  if (comparison!=null && !capped) return false;
  let dominantRate=share>=.9 && share<=1 && observedShare>=.9 && observedShare<=1;
  if (capped!=null) {
    const eligible=row=>Array.isArray(row) && row.length===3 && row.every(Number.isFinite) &&
      row[0]>0 && row[1]>=(comparison!=null || trials ? .99 : .9)*row[0] && row[1]<row[0] &&
      row[2]>=(trials ? (curve.perUnit===true ? .000001 : .0005) : comparison!=null ? .1 : .9)*(row[0]-row[1]) && row[2]<=row[0]-row[1];
    if (item!=='crit_rate_up' || typeof capped.id!=='string' || !capped.id || capped.id===plan.id ||
        !Number.isFinite(capped.rate) || capped.rate<0 || (capped.rate<100 && capped.room!==0) ||
        !eligible(capped.native) || share!==capped.native[2]/capped.native[0] ||
        !Array.isArray(capped.rounds) || capped.rounds.length<3 || capped.rounds.length>6 ||
        !capped.rounds.every(row=>eligible(row) && row.every(damage))) return false;
    const sum=i=>capped.rounds.reduce((n,row)=>n+row[i],0);
    dominantRate=observedShare===sum(2)/sum(0);
  }
  if (trials!=null) {
    const intervals=curve.intervals;
    // Only matched raw counters can confirm a larger or odd batch.
    const fill=curve.toRoom!=null;
    if (fill && !(curve.perUnit===true && Number.isSafeInteger(amount) && stock>amount &&
        amount>=12 && amount<1536 && amount===curve.toRoom && trials?.[0]?.id===plan.id)) return false;
    const measured=curve.perUnit===true && amount>=12 && amount<=1536 &&
      (fill || amount===stock || [384,768,1536].includes(amount) || (stock<48 && [12,24].includes(amount)));
    if (!dominantRate || (!measured && ![48,96,192].includes(amount)) || !Number.isSafeInteger(stock) || stock<amount ||
        !Number.isSafeInteger(used) || used<0 || !Array.isArray(intervals) || intervals.length!==3 ||
        !intervals.every(v=>Number.isFinite(v) && v>0) ||
        expectedGain!==Math.round(capped.native[2]*(intervals.reduce((a,b)=>a+b,0)/3)) ||
        !Array.isArray(trials) || trials.length!==3 || !trials.every(p=>p?.amount===amount &&
          typeof p.id==='string' && p.id && p.id!==capped.id && damage(p.expectedGain) &&
          p.expectedGain>0 && damage(p.screen) && damage(p.gain)) ||
        new Set(trials.map(p=>p.id)).size!==3) return false;
    const score=p=>Math.min(p.screen,p.gain,p.expectedGain);
    const winner=trials.find(p=>p.id===plan.id);
    return !!winner && ['screen','gain','expectedGain'].every(k=>winner[k]===plan[k]) &&
      winner.gain>=expectedGain*.4 && winner.gain<=expectedGain*2.5 &&
      winner.screen>=winner.gain*.5 && winner.screen<=winner.gain*2 &&
      trials.every(p=>score(winner)>=score(p));
  }
  if (comparison!=null) {
    if (!dominantRate || amount!==48 || !Number.isSafeInteger(stock) || stock<48 ||
        !Number.isSafeInteger(used) || used<24 || !damage(expectedGain) || !damage(rivalGain) ||
        !(rivalGain>0 && expectedGain>=16*rivalGain) || !Array.isArray(comparison) ||
        comparison.length!==3 || !comparison.every(p=>typeof p?.id==='string' && p.id && p.id!==capped.id &&
          damage(p.screen) && damage(p.gain)) || new Set(comparison.map(p=>p.id)).size!==3 ||
        !Array.isArray(curve.small) || curve.small.length!==2 ||
        !Array.isArray(curve.intervals) || curve.intervals.length!==3 ||
        !curve.intervals.every(row=>Array.isArray(row) && row.length===3 && row.every((v,i)=>
          Number.isFinite(v) && v>0 && v<1 && (!i || Math.abs(v-2*row[i-1])<=row[i-1]*.05)))) return false;
    const chosen=comparison.find(p=>p.id===plan.id);
    return !!chosen && Math.abs(plan.screen-plan.gain)<=plan.gain*.25 &&
      ['screen','gain'].every((key,i)=>{
        const small=curve.small[i],full=chosen[key];
        return damage(small) && small>0 && full===plan[key] && full>0 &&
          Math.abs(full-16*small)<=full*.05 && full>=expectedGain*.5 && full<=expectedGain*2 &&
          comparison.every(p=>p===chosen || full>1.1*p[key]);
      });
  }
  const toCap=curve?.toCap;
  if (toCap!==undefined && (curve.tail!==true || !Number.isFinite(toCap) || toCap<0 ||
      !Number.isSafeInteger(stock) || !(stock>amount) || Math.abs((100-toCap)*50-amount)>1e-7)) return false;
  if (curve?.tail===true) {
    const step=Math.floor(amount/4);
    if (item!=='crit_rate_up' || !Number.isSafeInteger(amount) || amount<4 || amount>5000 ||
        (amount%12===0 && (amount<=48 || [48,60,72,84].some(k=>Number.isInteger(Math.log2(amount/k))))) ||
        (toCap===undefined && stock!==amount) || curve.step!==step || !Number.isSafeInteger(used) || used<72 ||
        !dominantRate ||
        !damage(rivalGain) || rivalGain<=0 || !damage(expectedGain) ||
        expectedGain<8*(amount/3)*rivalGain || curve.midpoints!=null || curve.quarters!=null ||
        !Array.isArray(curve.intervals) || curve.intervals.length!==3 ||
        !curve.intervals.every(row=>Array.isArray(row) && row.length===3 &&
          row.every((v,i)=>Number.isFinite(v) && v>0 && v<1 &&
            Math.abs(v*step/[step,2*step,amount][i]-row[0])<=row[0]*.025))) return false;
    // The last segment can be longer than both earlier segments together.
    // Check each actual increment per bottle, including any odd remainder.
    const expected=expectedGain/amount;
    for (const panel of [curve.screen,curve.gain]) {
      if (!Array.isArray(panel) || panel.length!==3 ||
          !panel.every(v=>damage(v) && v>0)) return false;
      const [a,b,c]=panel;
      if (![a/step,(b-a)/step,(c-b)/(amount-2*step)]
        .every(v=>v>=expected*.5 && v<=expected*2)) return false;
    }
    return plan.screen===curve.screen[2] && plan.gain===curve.gain[2] &&
      plan.smallGain===curve.gain[0] && plan.secondGain===curve.gain[1]-plan.smallGain &&
      Math.abs(plan.screen-plan.gain)<=plan.gain*.35;
  }
  const measuredDozen=amount===12 && curve?.step===3;
  if (item==='crit_rate_up' && (amount>=24 || measuredDozen)) {
    const scale=amount>=60 && Number.isInteger(Math.log2(amount/60)) ? 1.25 :
      amount>=84 && Number.isInteger(Math.log2(amount/84)) ? 1.75 :
      amount>=36 && amount%9===0 ? 1.5 : 1;
    const last=Math.log2(amount/(3*scale));
    if (!Number.isSafeInteger(amount) || !Number.isInteger(last) || amount>5000) return false;
    // Compare all three large doses in both native panels. A discrete roll
    // can produce a jump, but no segment may be flat or depend on one roll
    // for its entire expected benefit. Rival gains refer to three bottles.
    const learning=capped && used<72;
    const minimum=learning && measuredDozen ? 12 : learning && amount===24 ? 24 : 72;
    if (!Number.isSafeInteger(stock) || stock<amount || !Number.isSafeInteger(used) || used<minimum ||
        !dominantRate ||
        !damage(rivalGain) || rivalGain<=0 || !damage(expectedGain) ||
        expectedGain<8*(amount/3)*rivalGain || !Array.isArray(curve?.intervals) || curve.intervals.length!==3 ||
        !curve.intervals.every(row=>Array.isArray(row) && row.length===last+1 &&
          row.every((v,i)=>Number.isFinite(v) && v>0 && v<1 &&
            (!i || Math.abs(v-2*row[i-1])<=row[i-1]*0.05)))) return false;
    if (scale!==1.5 && curve.midpoints!=null) return false;
    if ((scale===1.5 || scale===1) && curve.quarters!=null) return false;
    if (scale!==1) {
      const offset=scale===1.5?1:2;
      const extra=offset===1?curve.midpoints:curve.quarters;
      if (curve.step!==amount/4 || !Array.isArray(extra) || extra.length!==3 ||
          !extra.every((row,j)=>Array.isArray(row) && row.length===last+1-offset &&
            row.every((v,i)=>Number.isFinite(v) && v>0 && v<1 &&
              Math.abs(v-scale*curve.intervals[j][i+offset])<=.05*curve.intervals[j][i+offset] &&
              (!i || Math.abs(v-2*row[i-1])<=row[i-1]*.05)))) return false;
    }
    for (const panel of [curve.screen,curve.gain]) {
      if (!Array.isArray(panel) || panel.length!==3 ||
          !panel.every(n=>damage(n) && n>0)) return false;
      const [a,b,c]=panel;
      if (c<0.5*expectedGain || c>2*expectedGain ||
          Math.min(a,b-a,(c-b)/2)<Math.max(expectedGain/16,(amount/3)*rivalGain)) return false;
    }
    if (plan.screen!==curve.screen[2] || plan.gain!==curve.gain[2]) return false;
    if (curve.step!=null && curve.step!==amount/4) return false;
    if (measuredDozen) {
      if (plan.smallGain!==curve.gain[0] || plan.secondGain!==curve.gain[1]-curve.gain[0]) return false;
      // Three measured rounds plus two current panels. Each segment must
      // pay at least half of the expected return per bottle.
      for (const [a,b,c] of [curve.screen,curve.gain])
        if (Math.min(a,b-a,(c-b)/2)<expectedGain/8) return false;
    }
    if (learning) {
      if (curve.step!==amount/4 || Math.abs(plan.screen-plan.gain)>plan.gain*.35) return false;
      const early=amount===24 && used<48;
      const target=expectedGain/4;
      return [curve.screen,curve.gain].every(([a,b,c])=>
        [a,b-a,(c-b)/2].every(v=>v>=target*(early ? .8 : .5) && v<=target*(early ? 1.2 : 2)));
    }
    if (Math.abs(plan.screen-plan.gain)<=plan.gain*0.35) return true;
    // A single critical hit in the first six can inflate the small panel.
    // The first eight are included in the forty. Remove that prefix to
    // test the other 32 on their own, keeping the original totals intact.
    if (amount!==24 || plan.screen<=plan.gain || Math.abs(plan.gain-expectedGain)>expectedGain*.35)
      return false;
    const [a,b,c]=curve.screen;
    const [x,y,z]=curve.gain.map((v,i)=>v+(v-curve.screen[i])/4);
    const later=[b-a,(c-b)/2,y-x,(z-y)/2];
    const quarter=expectedGain/4;
    return a>2*quarter && a<=expectedGain && Math.abs(z-expectedGain)<=expectedGain*.35 &&
      [x,...later].every(v=>v>=Math.max(quarter*.6,8*rivalGain) && v<=quarter*1.4) &&
      Math.min(...later)>=Math.max(...later)*.7;
  }
  // A high-stock six must beat the alternative per three bottles in both
  // halves, with matching gains on the small and larger simulation panels.
  if (item==='crit_rate_up' && amount===6) {
    if (!(stock>=72 && used>=24 && share>=0.3 && share<=1 && observedShare>=0.3 && observedShare<=1) ||
        !damage(rivalGain) || rivalGain<=0 ||
        !damage(expectedGain) || expectedGain<2*rivalGain) return false;
    for (const pair of [curve?.screen,curve?.gain]) {
      if (!Array.isArray(pair) || pair.length!==2 || !pair.every(n=>damage(n) && n>0) ||
          Math.abs(pair[1]-2*pair[0])>pair[0]*0.05) return false;
    }
    const [first,total]=curve.gain;
    return first===plan.smallGain && total-first===plan.secondGain &&
      Math.min(first,total-first)>=rivalGain &&
      curve.screen.every((n,i)=>Math.abs(n-curve.gain[i])<=curve.gain[i]*0.15);
  }
  const dominant=stock>=12 && used>=72 && share>=0.9 && observedShare>=0.9 && rivalGain>0;
  if (item!=='crit_rate_up' || amount!==12 || !Number.isSafeInteger(stock) ||
      !((stock>=36 && used>=24) || dominant) ||
      !(share>=0.5 && share<=1 && observedShare>=0.5 && observedShare<=1) ||
      !damage(rivalGain) || rivalGain<0 || !damage(expectedGain) ||
      !(expectedGain>0 && expectedGain>=8*rivalGain)) return false;
  const linear=group=>{
    if (!Array.isArray(group) || group.length!==3 || !group.every(v=>damage(v) && v>0)) return false;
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
          !group.every(v=>damage(v) && v>0)) return false;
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
