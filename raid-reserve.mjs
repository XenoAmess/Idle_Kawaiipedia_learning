import {permanentStats} from './growth.mjs';
import {qualificationScores} from './raid-training.mjs';

// A single attainable qualification can justify deferring a negligible
// secondary dose. This evidence never grants a dose or a battle.
export function reserveForTwenty(engine,snapshot) {
  const {world:w,rateCapped:lead,reference}=snapshot,sat=w.satellite;
  if (!lead || sat?.raid?.best!==7 || sat.byUnit?.[lead]?.equipped!==17 ||
      !(reference?.damage>0 && reference.dps?.[lead]*30>=reference.damage*.999999)) return;
  const {angels,base}=engine.satelliteDefinition(),stage=angels[17];
  const goal=angels[9]?.total,nine=angels[8]?.total;
  const members=engine.raidMemberIds(sat);
  if (base!==10 || stage?.members!==20 || stage.order!==18 || !stage.rematch ||
      !(goal>nine && nine>0 && stage.total>goal && stage.damage>angels[16]?.damage) ||
      members.length<16 || members.length>=20 || !members.includes(lead) ||
      new Set(members).size!==members.length ||
      !(engine.soloReach(w,w.units[lead],snapshot.stats[lead])>=4*stage.total)) return;
  const reliable=(world,copy,stats,hp,minimum)=>{
    for (const seed of [24000,26000]) {
      const panel=qualificationScores(engine,world,copy,stats,hp,seed,2048,minimum);
      if (!panel || !panel.hits.every(n=>n>=minimum)) return false;
    }
    return true;
  };
  let best;
  for (const u of Object.values(w.units)) {
    const {id,permanentItemUses:uses}=u,entry=sat.byUnit[id],tier=entry?.best??0;
    if (!(u.constellation>0) || members.includes(id) || engine.isAngelUnit(id) || tier>=10 ||
        tier!==(entry?.equipped??0) || !Number.isSafeInteger(uses?.crit_rate_up) ||
        uses.crit_rate_up<0 || !snapshot.stats[id]) continue;
    const current=permanentStats(u);
    if (Object.entries(current).some(([k,v])=>!Number.isFinite(v) || v!==snapshot.stats[id][k])) continue;
    const limit=Math.min(2500,Math.floor((100-current.critRate)*50+1e-6));
    if (limit<1) continue;
    const reach=rate=>{
      const copy={...u,permanentItemUses:{...uses,crit_rate_up:uses.crit_rate_up+rate}};
      const stats=permanentStats(copy),first=Math.round(engine.soloReach(w,copy,stats));
      if (first>=goal) return {copy,stats,target:w};
      if (tier>=9 || !(first>=nine)) return;
      const target={...w,satellite:structuredClone(sat)};
      if (engine.commitSatelliteResult(target,id,first,1)?.equipped===9 &&
          Math.round(engine.soloReach(target,copy,stats))>=goal) return {copy,stats,target};
    };
    // Test a bounded grid, never infer a dose from a monotone curve.
    if (!reach(limit) || reach(0)) continue;
    for (let n=48;n<limit+48;n+=48) {
      const rate=Math.min(n,limit);
      if (best && rate>=best.rate) break;
      const trial=reach(rate);
      if (!trial) continue;
      const {copy,stats,target}=trial;
      if (!reliable(target,copy,stats,goal,963)) continue;
      if (target!==w && !reliable(w,copy,stats,nine,1024)) continue;
      best={lead,id,name:u.name,rate,rank:u.constellation,prep:target!==w};
      break;
    }
  }
  return best;
}
