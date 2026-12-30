import {lateParty} from './raid-plan.mjs';
import {sevenBudget} from './training-dose.mjs';
import {battleHz,soloStartMs} from './battle-clock.mjs';
import {replay,sameForecast} from './replay.mjs';

// Price the observed five- and seven-member gates. All changes
// here are confined to a detached copy of the combat snapshot.
export function trainingGate(snapshot,engine) {
  const {world,reference}=snapshot;
  const sat=world.satellite,won=sat?.raid?.best;
  const need=won===2?5:won===3?7:0;
  if (!need || !reference?.dps || !(reference.damage>0)) return;
  const {angels,base}=engine.satelliteDefinition();
  const members=[...engine.raidMemberIds(sat)].sort(),next=angels[base+won];
  if (base!==10 || next?.rematch!==true || next.members!==need || next.order!==base+won+1 ||
      !(next.total>0) || members.length<need-2 || members.length>=need ||
      members.some(id=>!(world.units[id]?.constellation>0))) return;
  const top=Object.keys(reference.dps).sort((a,b)=>reference.dps[b]-reference.dps[a]).slice(0,24);
  const lead=top[0],share=30*reference.dps[lead]/reference.damage;
  if (!members.includes(lead) || sat.byUnit[lead].equipped!==base+won ||
      !(share>=.99 && share<=1.000001)) return;
  const solo=engine.soloReach(world,world.units[lead],snapshot.stats[lead]);
  if (!(Number.isFinite(solo) && solo>=4*next.total)) return;
  if (won===3 && (share<.999999 || snapshot.rateCapped!==lead)) return;
  return {lead,share,solo,members,top,won,need,hp:next.total};
}

// A caller with a hard per-half floor can reject an impossible panel
// early. Never expose partial counts as evidence or trim a passing block.
export function qualificationScores(engine,world,u,stats,goal,start,n,minHits=0) {
  if (minHits!==0 && (!Number.isInteger(minHits) || minHits<0 || n%2!==0 || minHits>n/2))
    throw Error('Invalid qualification floor');
  const {duration}=engine.satelliteDefinition(),hits=[0,0];
  const native=Math.round(engine.soloReach(world,u,stats));
  if (!(native>=goal && Number.isFinite(native))) return;
  for(let i=0;i<n;i++) {
    const d=engine.soloFight(world,u,stats,engine.seededRandom('preparation:'+(start+i)),
      {seconds:duration,goal,step:1/battleHz,startMs:soloStartMs(start+i)});
    const half=i<n/2?0:1;
    if (Number.isFinite(d) && d>=goal) hits[half]++;
    else if (minHits && hits[half]+(half+1)*n/2-i-1<minHits) return;
  }
  return {native,hits,n};
}

export function reliableStep(check) {
  return check?.n===2048 && Number.isFinite(check.native) && check.native>0 &&
    Array.isArray(check.hits) && check.hits.length===2 &&
    check.hits.every(n=>Number.isInteger(n) && n>=922 && n<=1024);
}

function project(stats,speed,mult,rate=0) {
  return {...stats,speed:stats.speed+speed,critMult:stats.critMult+mult/100,
    ...(rate?{critRate:stats.critRate+rate/50}:{})};
}

// After five qualifications the next pair may need more than one pack.
// Price the whole route on copies before scheduling even a free attempt.
function sevenStep(engine,snapshot,id,short=false) {
  const {world,stats}=snapshot,u=world.units[id],entry=world.satellite.byUnit[id];
  const uses=u?.permanentItemUses,best=entry?.best??0,s=stats[id];
  if (!uses || !(u.constellation>0) || engine.isAngelUnit(id) || best>=10 ||
      (entry?.equipped??0)!==best || !s || !Number.isFinite(s.critRate)) return;
  const {crit_mult_up:multUsed,crit_rate_up:rateUsed,speed_up:speedUsed}=uses;
  if (![multUsed,rateUsed,speedUsed].every(n=>Number.isSafeInteger(n)&&n>=0)) return;
  const {angels}=engine.satelliteDefinition(),nine=angels[8].total,goal=angels[9].total;
  const reach=engine.soloReach(world,u,s);
  if (!(reach>=nine)) return;
  const target={...world,satellite:structuredClone(world.satellite)};
  const prepare=best<9 && reach<goal;
  if (prepare && engine.commitSatelliteResult(target,id,reach,1)?.equipped!==9) return;
  // Target a fixed cumulative use count. A new quote after a partial
  // dose must shrink, even if the initial batch was small.
  const room=(short?400:2400)-rateUsed;
  const refill=room>0 && room<=1500 && s.critRate+room/50<=100;
  const rates=short ? [refill?room:0] : refill ? [0,room] : [0];
  for (const total of new Set([multUsed,100,125,150,175,200])) {
    if (total<multUsed) continue;
    for (const rate of rates) {
      const mult=total-multUsed,base=project(s,0,mult,rate);
      const screen=qualificationScores(engine,target,u,base,goal,20000,64);
      if (!screen || Math.min(...screen.hits)<28) continue;
      const check=qualificationScores(engine,target,u,base,goal,24000,2048);
      if (!reliableStep(check) || Math.min(...check.hits)<963) continue;
      const prep=prepare?qualificationScores(engine,world,u,s,nine,24000,2048):undefined;
      if (prepare && (!reliableStep(prep) || prep.hits.some(n=>n!==1024))) return;
      return {id,name:u.name,best,rank:u.constellation,speed:0,speedUsed,mult,multUsed,rate,rateUsed,
        ...(prep?{prep}:{}),check};
    }
  }
}

function findStep(engine,snapshot,id) {
  const {world,stats}=snapshot,u=world.units[id],current=world.satellite.byUnit[id];
  const uses=u?.permanentItemUses,best=current?.best??0;
  if (!uses || !(u.constellation>0) || engine.isAngelUnit(id) || best>=10 ||
      (current?.equipped??0)!==best || !stats[id]) return;
  const {angels}=engine.satelliteDefinition(),goal=angels[9].total;
  const native=engine.soloReach(world,u,stats[id]);
  if (!Number.isFinite(native) || native<angels[8].total) return;
  const first=engine.satelliteProgress(native).defeated;
  const options=[{speed:0,mult:0}];
  if (uses.speed_up===0) options.push({speed:1,mult:0});
  // A slow first strike needs at least one full signature period left.
  // Only revisit an already worn ninth tier after a real missed clear.
  if (best===9 && current.attempts>0 && current.bestDamage>0 && current.bestDamage<goal &&
      uses.speed_up===1 && stats[id].speed===51 && native>=goal) {
    const sig=engine.getEquipmentModifiers?.(world.equipment,id)?.weaponSignature;
    const {duration}=engine.satelliteDefinition();
    if (sig?.kind==='glass' && sig.seconds===5 && duration===20) {
      const speed=Math.ceil(1000/(duration-sig.seconds))-stats[id].speed;
      options.push({speed,mult:0,cycle:sig.seconds});
    }
  }
  if (Number.isSafeInteger(uses.crit_mult_up) && uses.crit_mult_up>=0)
    for (let total=25;total<=150;total+=25)
      if (total>uses.crit_mult_up) options.push({speed:0,mult:total-uses.crit_mult_up});
  const confirm=(s,base,hp)=>qualificationScores(engine,s,u,base,hp,24000,2048);
  let after;
  if (first===9 && best<9) {
    const copy={...world,satellite:structuredClone(world.satellite)};
    const result=engine.commitSatelliteResult(copy,id,native,1);
    if (result?.equipped===9) after=copy;
  }
  for (const {speed,mult,cycle} of options) {
    const base=project(stats[id],speed,mult);
    const direct=engine.soloReach(world,u,base)>=goal;
    const target=direct?world:after;
    if (!target) continue;
    const screen=qualificationScores(engine,target,u,base,goal,20000,64);
    if (!screen || Math.min(...screen.hits)<26) continue;
    const check=confirm(target,base,goal);
    if (!reliableStep(check) || (cycle && check.hits.some(n=>n!==1024))) continue;
    // Only price the prerequisite after confirming that it leads to a
    // viable clear. Most tier-nine allies never clear within the budget.
    const prep=direct ? undefined : confirm(world,stats[id],angels[8].total);
    if (!direct && !reliableStep(prep)) continue;
    return {id,name:u.name,best,speed,mult,rank:u.constellation,...(cycle?{cycle}:{}),
      speedUsed:uses.speed_up,multUsed:uses.crit_mult_up,...(direct?{}:{prep}),check};
  }
}

export function chooseMembers(gate,options,spent) {
  // A single bounded speed correction and at most three packs of
  // multiplier. Prefer no diversion; then minimize ordinary income lost.
  const ranked=options.filter(x=>x && reliableStep(x.check) && (!x.prep || reliableStep(x.prep)))
    .sort((a,b)=>(a.mult+3*a.speed)-(b.mult+3*b.speed) ||
      Math.min(...b.check.hits)-Math.min(...a.check.hits));
  const missing=gate.need-gate.members.length;
  if (missing<1 || missing>2) return;
  let best;
  const groups=missing===1 ? ranked.map(p=>[p]) :
    ranked.flatMap((p,i)=>ranked.slice(i+1).map(q=>[p,q]));
  for (const picks of groups) {
    const correction=picks.find(p=>p.cycle===5 && p.best===9 && p.speedUsed===1 &&
      p.speed===16 && p.check.hits.every(n=>n===1024));
    if (new Set(picks.map(p=>p.id)).size!==missing ||
        picks.some(p=>gate.members.includes(p.id) || (p!==correction && ![0,1].includes(p.speed)) ||
          !Number.isSafeInteger(p.mult) || p.mult<0)) continue;
    const speed=picks.reduce((sum,p)=>sum+p.speed,0),mult=picks.reduce((sum,p)=>sum+p.mult,0);
    if (gate.need===7) {
      const rate=picks.reduce((sum,p)=>sum+p.rate,0);
      if (speed || !sevenBudget({picks,members:gate.members,rate,mult},spent)) continue;
      // Stage 20 supplies both items in batches of 50. Quotes for the
      // same number of packs should leave the carry more multiplier.
      const packs=Math.ceil(Math.max(rate,mult)/50);
      if (!best || packs<best.packs || (packs===best.packs && mult<best.mult))
        best={picks,speed,mult,packs};
      continue;
    } else if (correction ? speed!==16 || mult!==0 || picks.some(p=>p.prep) : speed>1 || mult>150) continue;
    if (!best || mult+3*speed<best.mult+3*best.speed) best={picks,speed,mult};
  }
  if (best?.picks.some(x=>x.prep||x.speed||x.mult||x.rate)) return best;
}

export async function compareTraining(engine,snapshot,samples=24,spent) {
  const gate=trainingGate(snapshot,engine);
  if (!gate) return;
  const measure=s=>replay(engine.estimateDpsByUnit,s,{seconds:30,samples});
  if (!sameForecast(snapshot.reference,await measure(snapshot)))
    throw new Error('Training control mismatch');
  const step=gate.need===7?sevenStep:findStep;
  const options=gate.top.map(id=>step(engine,snapshot,id));
  if (gate.need===7) {
    // Rebalance only already viable, equipped tier-nine allies. The
    // eight-pack alternative trades extra multiplier on one for fewer
    // rate bottles on the other. Never simulate a second copy as a member.
    for (const q of options.slice()) {
      if (q?.best===9 && (q.rate || q.rateUsed<400))
        options.push(sevenStep(engine,snapshot,q.id,true));
    }
  }
  const selection=chooseMembers(gate,options,spent);
  if (!selection) return;
  const {picks,speed,mult}=selection,{lead,hp,won,need,members}=gate;
  const built=structuredClone(snapshot),carry=structuredClone(snapshot);
  for (const p of picks) {
    const id=p.id;
    if (p.prep) engine.commitSatelliteResult(built.world,id,p.prep.native,1);
    built.stats[id]=project(built.stats[id],p.speed,p.mult,p.rate);
    const result=engine.commitSatelliteResult(built.world,id,p.check.native,2);
    if (!result?.qualified || result.equipped!==10+won) return;
  }
  const ids=engine.raidMemberIds(built.world.satellite);
  if (ids.length!==need) return;
  const promotion=engine.commitRaidResult(built.world,ids,hp,3,engine.raidStageLimit(ids.length));
  if (promotion?.best!==won+1 || built.world.satellite.byUnit[lead]?.equipped!==11+won) return;
  carry.stats[lead]=project(carry.stats[lead],speed,mult);
  const base=snapshot.reference.damage,alternative=(await measure(carry)).damage;
  const upgraded=(await measure(built)).damage;
  const gain=upgraded/alternative-1;
  if (!(Number.isFinite(gain) && gain>=.01 && upgraded>base && alternative>=base)) return;
  const plan={lead,hp,won,need,members,picks,speed,mult,base,alternative,upgraded,gain};
  if (need!==7) return plan;
  const rate=picks.reduce((n,p)=>n+p.rate,0);
  const probability=1-picks.reduce((n,p)=>n+1-Math.min(...p.check.hits)/1024,0);
  const expected=(base+probability*(upgraded-base))/alternative-1;
  if (!(expected>=.01)) return;
  return {...plan,rate,expected};
}

export function trainingBattle(plan,epoch,at) {
  if (lateParty(plan)) {
    const {preparation,lead:leader,hp,won,need,members,expected}=plan;
    const pick=preparation && plan.picks.find(p=>p.id===preparation.id);
    const prep=preparation?.prep,gain=plan.upgraded/plan.alternative-1;
    if (!pick || pick.best>=9 || pick.steps?.[0]?.tier!==9 ||
        !(expected>=.01 && expected<=gain && Number.isFinite(gain)) ||
        prep?.n!==(need===20?12288:4096) || prep.hits?.length!==(need===20?12:4) || !prep.hits.every(n=>n===1024)) return;
    const {id,name,best,rank}=pick;
    return {id,name,best,rank,prep,tier:9,predicted:prep.native,epoch,at,
      route:{kind:'train',leader,hp,won,need,members,gain,expected}};
  }
  const pick=plan?.picks.find(p=>p.prep);
  if (!pick || !reliableStep(pick.prep) || !reliableStep(pick.check) || !(plan.gain>=.01)) return;
  const {id,name,best,prep}=pick,{lead:leader,hp,won,need,members,gain}=plan;
  return {id,name,best,prep,tier:9,predicted:prep.native,epoch,at,
    route:{kind:'train',leader,hp,won,need,members,gain,...(need===7?{expected:plan.expected}:{})}};
}
