// Shared with the live renderer. Qualification and a rematch are distinct
// battles. Never count the projected rematch bonus as a solo reward.
export function raidPath(state,angel,lead,options,reach) {
  const sat=state.satellite,base=10,won=sat?.raid?.best;
  if (!sat?.byUnit || !Number.isSafeInteger(won) || won<0 || won>=base || !lead?.id ||
      !(lead.share>=.99 && lead.share<=1.000001)) return;
  const ids=new Set();
  for (let n=1;n<=base;n++) {
    const a=angel(n);
    if (a?.rematch!==false || a.order!==n || !a.unitId || ids.has(a.unitId)) return;
    ids.add(a.unitId);
  }
  const cap=angel(base),old=angel(base+won),next=angel(base+won+1);
  if (!next?.rematch || next.order!==base+won+1 || !Number.isSafeInteger(next.members) ||
      next.members<2 || !(next.total>0 && cap.total>0) ||
      !Number.isFinite(next.total) || !(old?.damage>0 && next.damage>old.damage)) return;
  const gain=lead.share*(next.damage-old.damage)/(1+old.damage);
  if (!(gain>=.002 && Number.isFinite(gain))) return;
  const active=id=>!ids.has(id) && state.units?.[id]?.constellation>0;
  const members=Object.keys(sat.byUnit).filter(id=>active(id) && sat.byUnit[id]?.best===base).sort();
  if (!members.includes(lead.id) || sat.byUnit[lead.id].equipped!==base+won) return;
  const missing=Math.max(0,next.members-members.length);
  const playable=options.filter(x=>x?.tier===base && x.best<base && active(x.id) &&
    x.best===(sat.byUnit[x.id]?.best||0) && x.best===(sat.byUnit[x.id]?.equipped||0) &&
    x.predicted>=cap.total && Number.isFinite(x.predicted)).sort((a,b)=>b.predicted-a.predicted);
  if (missing>new Set(playable.map(x=>x.id)).size) return;
  // The leader alone must exceed the entire cumulative raid threshold
  // by a wide margin in its native solo. This is not a raid simulation.
  const solo=reach(lead.id);
  if (!(Number.isFinite(solo) && solo>=next.total*4)) return;
  const route={leader:lead.id,share:lead.share,solo,won,need:next.members,members,
    hp:next.total,gain,kind:missing?'qualify':'rematch'};
  if (missing) return {...playable[0],route:{...route,contenders:playable.slice(0,missing).map(x=>x.id)}};
  return {id:lead.id,name:lead.name,best:won,tier:won+1,route};
}
