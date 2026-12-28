import { median } from './rounds.mjs';

// The next poll may still be on the result that consumed the item. Avoid
// opening bulk gear in that same settlement before any fight can be measured.
export function protectStudy(study,s) {
  if (!study || study.before.count!==3) return false;
  const initial=study.after.length===0 && s.endTick===study.endTick && s.play-study.play<10 &&
    s.formation===study.formation && s.equipped===study.equipped && s.progress===study.progress &&
    s.ranks?.[study.id]===study.rank;
  return (initial || [1,2].includes(study.after.length)) &&
    s.play>=study.play && s.play-study.play<80 && s.endTick===study.lastTick &&
    s.phase==='result' && s.mode==='normal' && !s.fever.running &&
    !s.paused && !s.focused && s.epoch===study.epoch;
}

function summary(rows) {
  const own = rows.reduce((n,r)=>n+r.own,0);
  const team = rows.reduce((n,r)=>n+r.team,0);
  const adjusted = rows.map(r=>r.own/(1 + Math.floor(r.favoriteSeconds/60)/3000));
  // Missing buckets are unknown, never zero attacks. Keep only totals
  // for the studied recipient and only with complete coverage.
  const counts=rows.length && rows.every(r=>r.counts) ? Object.fromEntries(
    ['attacks','crits','echoCount'].map(k=>[k,rows.reduce((sum,r)=>sum+r.counts[k],0)])) : undefined;
  return { count:rows.length, share:team ? own/team : null,...(counts?{counts}:{}),
    favoriteSeconds:rows.map(r=>r.favoriteSeconds),
    personalMedianWithoutFavorite:adjusted.every(Number.isFinite) ? median(adjusted) : null,
    personalMedian:median(rows.map(r=>r.own)), teamMedian:median(rows.map(r=>r.team)) };
}

export function beginStudy(s, plan, progress, rounds) {
  const { id, name, item, amount } = plan;
  const rank = s.ranks?.[id];
  if (!rank || !progress) return;
  const before = rounds.filter(r=>r.ranks?.[id] === rank).slice(-3).map(r=>({
    own:r.byUnit[id] || 0,team:r.damage,favoriteSeconds:r.favoriteTimes?.[id] ?? 0,counts:r.combatCounts?.[id]
  }));
  return { id,name,item,amount,rank,epoch:s.epoch,endTick:s.endTick,lastTick:s.endTick,play:s.play,
    formation:s.formation,equipped:s.equipped,progress,before:summary(before),after:[] };
}

export function observeStudy(study, s, sample) {
  const {id,name,item,amount,rank,endTick,before} = study;
  const autoEquip=sample?.event==='excluded-round' && sample.reason==='build' && sample.autoEquip &&
    sample.endTick===s.endTick && s.beforeAutoEquip===study.equipped;
  const collectionDrop=sample?.event==='excluded-round' && sample.reason==='build' &&
    sample.collectionDrops?.length && sample.endTick===s.endTick && s.beforeCollection===study.progress;
  const level=sample?.levelReward;
  const milestone=sample?.event==='excluded-round' && sample.reason==='build' && level?.milestone &&
    sample.endTick===s.endTick && s.beforeMilestone===study.progress;
  const levelUp=level?.id===id && sample.opening?.ranks?.[id]===rank && level.before===rank &&
    level.after>rank && s.ranks?.[id]===level.after && sample.endTick===s.endTick;
  let reason;
  if (s.epoch !== study.epoch || s.paused || s.focused) reason='interrupted';
  else if (s.play < study.play || s.play-study.play > 600) reason='expired';
  else if (s.formation !== study.formation) reason='formation';
  else if (s.equipped !== study.equipped && !autoEquip) reason='gear';
  else if (s.progress !== study.progress && !collectionDrop && !milestone) reason='progress';
  else if ((!levelUp && s.ranks?.[id] !== rank) || (sample?.opening?.ranks && sample.opening.ranks[id] !== rank)) reason='level';
  else if ((sample?.event === 'round' || autoEquip || collectionDrop || milestone) && s.endTick > study.lastTick && s.contributions) {
    study.lastTick = s.endTick;
    const times=sample.opening?.favoriteTimes ?? s.favoriteTimes;
    study.after.push({ own:s.contributions[id] || 0, team:sample.damage, favoriteSeconds:times?.[id] ?? 0,
      ...(s.combatCounts?.[id]?{counts:s.combatCounts[id]}:{}) });
    if (study.after.length >= 3) reason=before.count>=3 ? 'complete' : 'short-baseline';
  }
  if (autoEquip) reason ??= 'gear';
  if (collectionDrop || milestone) reason ??= 'progress';
  if (levelUp) reason ??= 'level';
  if (reason) return {event:'elixir-study',reason,id,name,item,amount,rank,endTick,before,...(study.pair?{pair:study.pair}:{}),after:summary(study.after)};
}
