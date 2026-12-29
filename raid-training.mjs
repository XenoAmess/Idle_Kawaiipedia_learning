import {battleHz,soloStartMs} from './battle-clock.mjs';
import {replay,sameForecast} from './replay.mjs';

// Only price the observed jump from three members to five. All changes
// here are confined to a detached copy of the combat snapshot.
export function trainingGate(snapshot,engine) {
  const {world,reference}=snapshot;
  const sat=world.satellite,won=sat?.raid?.best;
  if (won!==2 || !reference?.dps || !(reference.damage>0)) return;
  const {angels,base}=engine.satelliteDefinition();
  const members=[...engine.raidMemberIds(sat)].sort(),next=angels[base+won];
  if (base!==10 || next?.rematch!==true || next.members!==5 || next.order!==13 ||
      !(next.total>0) || members.length<3 || members.length>=5 ||
      members.some(id=>!(world.units[id]?.constellation>0))) return;
  const top=Object.keys(reference.dps).sort((a,b)=>reference.dps[b]-reference.dps[a]).slice(0,24);
  const lead=top[0],share=30*reference.dps[lead]/reference.damage;
  if (!members.includes(lead) || sat.byUnit[lead].equipped!==12 ||
      !(share>=.99 && share<=1.000001)) return;
  const solo=engine.soloReach(world,world.units[lead],snapshot.stats[lead]);
  if (!(Number.isFinite(solo) && solo>=4*next.total)) return;
  return {lead,share,solo,members,top,won,need:5,hp:next.total};
}

function scores(engine,world,u,stats,goal,start,n) {
  const {duration}=engine.satelliteDefinition(),hits=[0,0];
  const native=Math.round(engine.soloReach(world,u,stats));
  if (!(native>=goal && Number.isFinite(native))) return;
  for(let i=0;i<n;i++) {
    const d=engine.soloFight(world,u,stats,engine.seededRandom('preparation:'+(start+i)),
      {seconds:duration,goal,step:1/battleHz,startMs:soloStartMs(start+i)});
    if (Number.isFinite(d) && d>=goal) hits[i<n/2?0:1]++;
  }
  return {native,hits,n};
}

export function reliableStep(check) {
  return check?.n===2048 && Number.isFinite(check.native) && check.native>0 &&
    Array.isArray(check.hits) && check.hits.length===2 &&
    check.hits.every(n=>Number.isInteger(n) && n>=922 && n<=1024);
}

function project(stats,speed,mult) {
  return {...stats,speed:stats.speed+speed,critMult:stats.critMult+mult/100};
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
  const confirm=(s,base,hp)=>scores(engine,s,u,base,hp,24000,2048);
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
    const screen=scores(engine,target,u,base,goal,20000,64);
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

export function chooseMembers(gate,options) {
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
    if (correction ? speed!==16 || mult!==0 || picks.some(p=>p.prep) : speed>1 || mult>150) continue;
    if (!best || mult+3*speed<best.mult+3*best.speed) best={picks,speed,mult};
  }
  if (best?.picks.some(x=>x.prep||x.speed||x.mult)) return best;
}

export async function compareTraining(engine,snapshot,samples=24) {
  const gate=trainingGate(snapshot,engine);
  if (!gate) return;
  const measure=s=>replay(engine.estimateDpsByUnit,s,{seconds:30,samples});
  if (!sameForecast(snapshot.reference,await measure(snapshot)))
    throw new Error('Training control mismatch');
  const selection=chooseMembers(gate,gate.top.map(id=>findStep(engine,snapshot,id)));
  if (!selection) return;
  const {picks,speed,mult}=selection,{lead,hp,won,need,members}=gate;
  const built=structuredClone(snapshot),carry=structuredClone(snapshot);
  for (const p of picks) {
    const id=p.id;
    if (p.prep) engine.commitSatelliteResult(built.world,id,p.prep.native,1);
    built.stats[id]=project(built.stats[id],p.speed,p.mult);
    const result=engine.commitSatelliteResult(built.world,id,p.check.native,2);
    if (!result?.qualified || result.equipped!==12) return;
  }
  const ids=engine.raidMemberIds(built.world.satellite);
  if (ids.length!==need) return;
  const promotion=engine.commitRaidResult(built.world,ids,hp,3,engine.raidStageLimit(ids.length));
  if (promotion?.best!==won+1 || built.world.satellite.byUnit[lead]?.equipped!==13) return;
  carry.stats[lead]=project(carry.stats[lead],speed,mult);
  const base=snapshot.reference.damage,alternative=(await measure(carry)).damage;
  const upgraded=(await measure(built)).damage;
  const gain=upgraded/alternative-1;
  if (!(Number.isFinite(gain) && gain>=.01 && upgraded>base && alternative>=base)) return;
  return {lead,hp,won,need,members,picks,speed,mult,base,alternative,upgraded,gain};
}

export function trainingBattle(plan,epoch,at) {
  const pick=plan?.picks.find(p=>p.prep);
  if (!pick || !reliableStep(pick.prep) || !reliableStep(pick.check) || !(plan.gain>=.01)) return;
  const {id,name,best,prep}=pick,{lead:leader,hp,won,need,members,gain}=plan;
  return {id,name,best,prep,tier:9,predicted:prep.native,epoch,at,
    route:{kind:'train',leader,hp,won,need,members,gain}};
}
