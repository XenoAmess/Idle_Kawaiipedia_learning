import {tenTrainingDose} from './ten-dose.mjs';

// Shared with the renderer. Only a currently attainable team
// promotion with no outstanding prerequisite can justify diverting stock.
export function verifiedTraining(proof,s,now,item,report) {
  const p=proof?.plan,seven=p?.need===7 && p.won===3;
  if (!p || !s) return false;
  const windowOpen=s.fever?.charge<1650 && !s.waiting?.some(([,sec])=>sec<=35);
  if (s.paused || s.focused || s.mode!=='normal' || s.view!=='home' ||
      s.phase!=='result' || !(s.resultLeft>=4) || s.skillActive || s.fever?.running ||
      s.fever?.ready || (!seven && !windowOpen) || s.invites?.length ||
      !Number.isSafeInteger(proof.at) ||
      now<proof.at || now-proof.at>120000 || proof.epoch!==s.epoch ||
      ['formation','progress','equipped'].some(k=>!s[k] || s[k]!==proof[k]) ||
      proof.revision!==s.collection?.revision || proof.star!==s.collection?.starRevision ||
      (!seven && (p.won!==2 || p.need!==5)) || !Array.isArray(p.members) || !p.members.includes(p.lead) ||
      !Array.isArray(p.picks) || p.picks.length<1 || p.picks.length>2 ||
      p.picks.length+p.members.length!==p.need ||
      new Set([...p.members,...p.picks.map(q=>q?.id)]).size!==p.need ||
      !(p.base>0 && p.alternative>=p.base && Number.isFinite(p.upgraded) &&
        p.gain>=.01 && Math.abs(p.gain-(p.upgraded/p.alternative-1))<1e-12)) return false;
  let speed=0,mult=0,rate=0,probability=1;
  for (const q of p.picks) {
    const check=q?.check;
    const correction=q?.cycle===5 && q.best===9 && q.speedUsed===1 && q.speed===16 &&
      Array.isArray(check?.hits) && check.hits.every(n=>n===1024);
    if (!q?.id || q.prep || !Number.isInteger(q.best) || q.best<0 || q.best>=10 ||
        !(q.rank>0 && s.ranks?.[q.id]===q.rank) || (!correction && ![0,1].includes(q.speed)) ||
        !Number.isSafeInteger(q.mult) || q.mult<0 || (q.speed && q.mult) ||
        !Number.isSafeInteger(q.speedUsed) || q.speedUsed<0 ||
        !Number.isSafeInteger(q.multUsed) || q.multUsed<0 ||
        (q.speed && !correction && q.speedUsed!==0) || (q.mult && q.multUsed+q.mult>(seven?200:150)) ||
        check?.n!==2048 || !Array.isArray(check.hits) || check.hits.length!==2 ||
        !check.hits.every(n=>Number.isInteger(n)&&n>=922&&n<=1024)) return false;
    speed+=q.speed;
    mult+=q.mult;
    const lower=Math.min(...check.hits)/1024;
    if (seven) {
      if (q.best!==9 || q.speed!==0 || lower<963/1024 ||
          !Number.isSafeInteger(q.rateUsed) || q.rateUsed<0 ||
          !Number.isSafeInteger(q.rate) || q.rate<0 || (q.rate && ![400,2400].includes(q.rateUsed+q.rate))) return false;
      rate+=q.rate;
      probability-=1-lower;
    } else probability*=lower;
  }
  if (seven) {
    // Stage 20 supplies 50 of each. Even when rate demand is larger,
    // spending the multiplier stack on the carry can add a whole clear.
    // Compare the two stock deficits before allowing that diversion.
    if (item==='crit_mult_up') {
      if (!mult || (rate>0 && s.stage20Pack!==true)) return false;
      if (rate>mult) {
        const r=s.items?.crit_rate_up,m=s.items?.crit_mult_up;
        if (![r,m].every(n=>Number.isSafeInteger(n) && n>=0)) return false;
        const needed=Math.ceil(Math.max(0,rate-r,mult-m)/50);
        if (needed>=Math.ceil(mult/50)) return false;
      }
    } else if (item!==undefined && (item!=='crit_rate_up' || !rate)) return false;
    const expected=(p.base+probability*(p.upgraded-p.base))/p.alternative-1;
    const valid=s.rateCapped===p.lead && p.speed===0 && rate===p.rate && rate<=1500 &&
      mult===p.mult && mult<=300 && expected>=.01 && Math.abs(p.expected-expected)<1e-12;
    if (valid && !windowOpen && report && item==='crit_rate_up' && Number.isFinite(s.fever?.charge))
      report.wait=true;
    return valid && windowOpen;
  }
  // Discount the unlock by the weaker half of each independent solo.
  return speed===p.speed && mult===p.mult && (speed<=1 || (speed===16 && mult===0)) && mult<=150 &&
    p.base+probability*(p.upgraded-p.base)>=p.alternative*1.01;
}

export function trainingPlan(proof,s,item,now,spent={},report) {
  if ([10,13].includes(proof?.plan?.need))
    return tenTrainingDose(proof,s,item,now,spent[proof.plan.need===13?'thirteen':'ten'],report);
  const timing={};
  if (!verifiedTraining(proof,s,now,item,timing)) {
    if (report && timing.wait && sevenBudget(proof.plan,spent.seven)) report.reserveRate=true;
    return;
  }
  if (proof.plan.need===7) return sevenDose(proof.plan,s,item,spent.seven);
  if (!['speed_up','crit_mult_up'].includes(item)) return;
  const speed=item==='speed_up',correction=proof.plan.speed===16;
  if (correction && spent.speed_up?.amount!==1) return;
  const speedLimit=correction?17:1,max=speed?speedLimit:150;
  for (const key of ['speed_up','crit_mult_up']) {
    const prior=spent[key],field=key==='speed_up'?'speed':'mult';
    if (!prior) continue;
    if (!(Number.isSafeInteger(prior.amount) && prior.amount>0) ||
        proof.plan.picks.some(q=>q[field] && q.id!==prior.id) ||
        prior.amount+proof.plan[field]>(field==='speed'?speedLimit:150)) return;
  }
  const q=proof.plan.picks.find(q=>speed?q.speed:q.mult);
  if (!q || !Number.isSafeInteger(s.items?.[item])) return;
  const used=speed?q.speedUsed:q.multUsed;
  // Never spend a partial correction. It would leave uncovered phases.
  const amount=speed?q.speed:Math.min(q.mult,50,s.items[item]);
  if (amount>s.items[item]) return;
  if (amount<1 || amount+used>max) return;
  return {id:q.id,name:q.name,item,amount,used,training:true,conditionalGain:proof.plan.gain};
}

// The previous five-member investment is already included in the
// observed build. Keep one independent, durable budget for tier fourteen.
export function sevenBudget(plan,spent={}) {
  for (const [key,field,limit] of [['crit_rate_up','rate',1500],['crit_mult_up','mult',300]]) {
    let total=plan[field];
    for (const [id,used] of Object.entries(spent[key]??{})) {
      const q=plan.picks.find(p=>p.id===id);
      if (!Number.isSafeInteger(used) || used<=0 || (!plan.members.includes(id) &&
          !(q && q[field+'Used']>=used))) return false;
      total+=used;
    }
    if (!Number.isSafeInteger(total) || total<0 || total>limit) return false;
  }
  return true;
}

function sevenDose(plan,s,item,spent) {
  const rate=item==='crit_rate_up';
  if (!Number.isSafeInteger(s.items?.[item]) || !sevenBudget(plan,spent)) return;
  const field=rate?'rate':'mult';
  const q=plan.picks.find(p=>p[field]>0);
  if (!q) return;
  const amount=Math.min(s.items[item],q[field],rate?96:50);
  if (amount<1) return;
  return {id:q.id,name:q.name,item,amount,used:q[field+'Used'],training:true,party:7,conditionalGain:plan.expected};
}

export function noteTraining(saved,pending) {
  if (!pending.training) return;
  const {item,id,amount}=pending;
  const spent=saved.raidSpend??={};
  if ([7,10,13].includes(pending.party)) {
    const ledger=pending.party===7?'seven':pending.party===10?'ten':'thirteen';
    const byUnit=((spent[ledger]??={})[item]??={});
    byUnit[id]=(byUnit[id]??0)+amount;
    return;
  }
  spent[item]={id,amount:(spent[item]?.amount??0)+amount};
}

// Called synchronously inside the ordinary renderer dose transaction.
// Project the complete remaining plan using the game's own stat getter,
// and compare its reaches again before allowing even a single bottle.
export function confirmTrainingDose(plan,s,state,now,verify,angel,price,stats) {
  const proof=plan?.proof,sat=state.satellite;
  if (!plan?.training || !verify(proof,s,now,plan.item) || !angel || !price || !stats ||
      sat?.raid?.best!==proof.plan.won || !sat.byUnit || !['speed_up','crit_mult_up','crit_rate_up'].includes(plan.item)) return false;
  const p=proof.plan,next=angel(11+p.won),seven=p.need===7;
  if (seven && plan.party!==7) return false;
  if (!seven && (plan.item==='crit_rate_up' || plan.party!==undefined)) return false;
  if (!next?.rematch || next.members!==p.need || !(next.total>0) || next.total!==p.hp) return false;
  const excluded=new Set(Array.from({length:10},(_,i)=>angel(i+1)?.unitId));
  if (excluded.has(undefined) || excluded.size!==10) return false;
  const members=Object.keys(sat.byUnit).filter(id=>!excluded.has(id) &&
    sat.byUnit[id].best===10 && state.units[id]?.constellation>0).sort();
  if (JSON.stringify(members)!==JSON.stringify(p.members) || sat.byUnit[p.lead]?.equipped!==10+p.won ||
      !(price(state,state.units[p.lead],stats(state.units[p.lead]))>=4*p.hp)) return false;
  for (const q of p.picks) {
    const u=state.units[q.id],uses=u?.permanentItemUses,entry=sat.byUnit[q.id];
    if (excluded.has(q.id) || !uses || u.id!==q.id || u.constellation!==q.rank ||
        uses.speed_up!==q.speedUsed || uses.crit_mult_up!==q.multUsed ||
        (seven && uses.crit_rate_up!==q.rateUsed) ||
        (entry?.best??0)!==q.best || (entry?.equipped??0)!==q.best) return false;
    const copy={...u,permanentItemUses:{...uses,speed_up:q.speedUsed+q.speed,
      crit_mult_up:q.multUsed+q.mult,...(seven?{crit_rate_up:q.rateUsed+q.rate}:{})}};
    const projected=stats(copy),before=stats(u);
    if (q.speed===16) {
      const sig=u.equipmentCombat?.weaponSignature;
      if (before.speed!==51 || projected.speed!==67 || sig?.kind!=='glass' || sig.seconds!==5 ||
          !(entry?.attempts>0 && entry.bestDamage>0 && entry.bestDamage<angel(10)?.total)) return false;
    }
    if (seven && !(Math.abs(projected.critRate-before.critRate-q.rate/50)<1e-8)) return false;
    if (projected.speed!==before.speed+q.speed ||
        !(Math.abs(projected.critMult-before.critMult-q.mult/100)<1e-8) ||
        !(q.check.native>=angel(10)?.total) ||
        Math.round(price(state,copy,projected))!==q.check.native) return false;
  }
  const q=p.picks.find(x=>x.id===plan.id);
  if (!q || !(plan.amount>=1)) return false;
  if (plan.item==='crit_rate_up') return q.rate>0 && plan.used===q.rateUsed &&
    plan.amount===Math.min(96,plan.stock,q.rate);
  return plan.item==='speed_up' ? q.speed>0 && plan.amount===q.speed && plan.used===q.speedUsed :
    q.mult>0 && plan.used===q.multUsed && plan.amount===Math.min(50,plan.stock,q.mult);
}
