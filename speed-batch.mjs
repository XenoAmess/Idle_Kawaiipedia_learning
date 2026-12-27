// A single low-frequency attack can reverse a small average. For large
// doses require evidence on a separate 160-pair block at both horizons.
export function speedAuditFailure(holdout) {
  for (const key of ['firstTen','full']) {
    const h=holdout?.[key];
    if (h?.samples!==160 || !Number.isFinite(h.gain) || !Number.isFinite(h.standardError) ||
        h.standardError<0 || !Number.isSafeInteger(h.wins) || h.wins<0 || h.wins>160 ||
        !Array.isArray(h.halves) || h.halves.length!==2 || !h.halves.every(Number.isFinite)) return key+'-incomplete';
    if (!h.halves.every(n=>n>0)) return key+'-split';
    if (h.wins<=80) return key+'-wins';
    if (!(h.gain>2*h.standardError)) return key+'-uncertain';
  }
}

// A batch is only a nomination. Require the exact reviewed lineup and
// control epoch, two independent frame blocks and a new native comparison.
export function matchesSpeedProof(p,s,now,failed=speedAuditFailure) {
  if (!p || !Number.isSafeInteger(p.amount) || p.amount<2 ||
      !Number.isSafeInteger(s.items?.speed_up) || s.items.speed_up<p.amount || !Number.isSafeInteger(p.used) || p.used<0 ||
      !(Number.isFinite(p.speed) && p.speed>0) || !Number.isSafeInteger(p.epoch) || p.epoch!==s.epoch || !s.formation || p.formation!==s.formation ||
      !Number.isSafeInteger(p.boardRevision) || p.boardRevision!==s.collection?.revision ||
      !Number.isSafeInteger(p.starRevision) || p.starRevision!==s.collection?.starRevision ||
      !Number.isInteger(p.position) || s.positions?.[p.id]!==p.position ||
      !p.worn || !s.worn?.[p.id] || !['weapon','jewel'].every(k=>p.worn[k]===s.worn?.[p.id]?.[k]) ||
      !Number.isSafeInteger(p.captured) || !(now>=p.captured && now-p.captured<900000) ||
      !Array.isArray(p.blocks) || p.blocks.length!==2) return false;
  const [a,b]=p.blocks;
  return [a,b].every(t=>Number.isSafeInteger(t?.seedStart) && t.seedStart>=256 &&
    Number.isSafeInteger(t.seedStart+160) && !failed(t)) &&
    Math.abs(a.seedStart-b.seedStart)>=160 && [10,30,60].every(h=>Number.isFinite(p.native?.[h]) && p.native[h]>=0.01);
}

export function speedBatchReady(plan,report) {
  const p=plan.speedProof;
  let reason;
  if (!p || plan.item!=='speed_up' || p.id!==plan.id || p.amount!==plan.amount || p.used!==plan.used)
    reason='speed evidence mismatch';
  else if (!(plan.share>=0.25 && plan.share<=1 && plan.observedShare>=0.25 && plan.observedShare<=1))
    reason='speed contribution below threshold';
  else if (!(plan.screen>0 && plan.gain>0 && plan.gainPercent>=1))
    reason='speed live gain below 1%';
  else if (!(plan.horizons?.[10]>=0.005 && plan.horizons?.[60]>=0.005))
    reason='speed horizon below 0.5%';
  if (reason && report) Object.assign(report,{reason,amount:plan.amount,gainPercent:plan.gainPercent,
    horizons:plan.horizons,share:plan.share,observedShare:plan.observedShare});
  return !reason;
}
