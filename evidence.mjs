// A successful .click() is not evidence that a delayed game action took effect.
export class Evidence {
  pending = [];

  expect(s, { action, value, prediction }, now, forecast) {
    if (['equip','recruit','fever','start','collect','solo'].includes(action))
      this.pending.push({ action, value, now, s, forecast, prediction });
  }

  update(s, now) {
    const events = [];
    this.pending = this.pending.filter(({action, value, s:prev, now:sent, forecast, prediction}) => {
      const event = { event: 'outcome', action, target: value };
      if (s.epoch !== prev.epoch || s.focused) {
        events.push({ ...event, result: 'interrupted' });
        return false;
      }
      let change;
      if (action === 'recruit' && s.roster > prev.roster && (!s.ranks || s.ranks[value] > 0)) {
        change = { roster:s.roster,level:s.ranks?.[value],position:s.positions?.[value] };
        if (prediction) change.matched = prediction.position===change.position && prediction.level===change.level;
      }
      if (action === 'equip' && s.equipped && prev.equipped !== s.equipped)
        change = { equipmentChanged: true };
      if (action === 'fever' && s.fever.running) change = { charge: s.fever.charge };
      if (action === 'collect' && s.view !== 'welcome') change = { view: s.view };
      if (action === 'start' && s.challengeResult?.stage === value) {
        change = { ...s.challengeResult, forecast };
        if (change.rewards?.length) {
          const totals = {};
          for (const {item,count} of change.rewards) totals[item] = (totals[item] || 0) + count;
          change.inventoryConfirmed = Object.entries(totals).every(([key,n])=>s.items[key]-prev.items[key]===n);
        }
      }
      if (action === 'solo' && s.mode === 'solo' && s.solo?.id === value)
        change = { ...s.solo, forecast:prediction.predicted, targetTier:prediction.tier,
          improved:s.solo.equipped > s.solo.before };
      if (change) {
        events.push({ ...event, result: 'observed', ...change });
        return false;
      }
      if (now - sent < (['start','solo'].includes(action) ? 90000 : 15000)) return true;
      events.push({ ...event, result: 'unconfirmed' });
      return false;
    });
    return events;
  }
}
