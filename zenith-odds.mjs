import {pathToFileURL} from 'node:url';
import {local} from './game.mjs';
import {readEvents} from './event-log.mjs';

// Pass only the native price functions to the read-only renderer. A
// settlement price describes the organic roll, not its random outcome.
export function zenithRoll(state,rates,chance,target) {
  if (state.battleMode!=='normal' || state.battlePhase!=='result' || state.skillRun ||
      typeof rates!=='function' || typeof chance!=='function' || typeof target!=='function' ||
      !Object.keys(state.zenith?.units??{}).length) return;
  const tier=state.battleZenithTier;
  const hp=state.currentEnemy?.maxHp,damage=state.totalDamage;
  if (!Number.isFinite(damage) || !(hp>0) || !Number.isFinite(hp) ||
      damage!==state.lastBattleDamage?.total) return;
  const settled=state.lastBattleDrops;
  if (settled?.totalDamage!==damage || settled.defeated!==(damage>=hp)) return;
  if (tier===null || damage<hp) return {tier:null,chance:0};
  if (!['c','uc','r','sr','lr','angel'].includes(tier)) return;
  try {
    const inputs=rates(),multiplier=target();
    if (!Number.isFinite(multiplier) || multiplier<1 || inputs?.overkill!==damage/hp ||
        ![inputs.acquisition,inputs.boost].every(n=>Number.isFinite(n) && n>=1) ||
        !Number.isFinite(inputs.qualityBonus)) return;
    const p=chance(inputs);
    if (Number.isFinite(p) && p>0 && p<=1) return {tier,chance:p,targeted:multiplier>1};
  } catch {} // Diagnostic data must not interrupt play on a changed game build.
}

export function zenithOdds(events) {
  const groups=new Map();
  let observed=0,rolls=0,expected=0,miss=0;
  for (const e of events) {
    const row=e.zenithRoll;
    if (!['round','excluded-round','fever-round'].includes(e.event) || !row) continue;
    if (row.tier===null && row.chance===0) { observed++;continue; }
    const {tier,chance:p,targeted}=row;
    if (!['c','uc','r','sr','lr','angel'].includes(tier) || typeof targeted!=='boolean' ||
        !Number.isFinite(p) || p<=0 || p>1) continue;
    const mode=e.feverRound>0?'fever':targeted?'targeted':'other';
    const key=tier+'/'+mode;
    const group=groups.get(key)??{tier,mode,rolls:0,expected:0};
    group.rolls++;
    group.expected+=p;
    groups.set(key,group);
    observed++;
    rolls++;
    expected+=p;
    miss+=Math.log1p(-p);
  }
  return {observed,rolls,expected,zeroProbability:rolls?Math.exp(miss):null,
    perThousand:observed?1000*expected/observed:null,groups:[...groups.values()]};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const hours=Number(process.argv[2]??24);
  if (!Number.isFinite(hours) || hours<=0) throw Error('Expected a positive hour count');
  const since=Date.now()-hours*3600000;
  console.log(JSON.stringify(zenithOdds(readEvents(local).filter(e=>Date.parse(e.time)>=since)),null,2));
}
