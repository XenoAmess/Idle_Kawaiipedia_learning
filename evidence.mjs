// A successful .click() is not evidence that a delayed game action took effect.
export class Evidence {
  pending = [];

  expect(s, { action, value }, now, forecast) {
    if (['equip','recruit','fever','start','collect'].includes(action))
      this.pending.push({ action, value, now, s, forecast });
  }

  update(s, now) {
    const events = [];
    this.pending = this.pending.filter(({action, value, s:prev, now:sent, forecast}) => {
      const event = { event: 'outcome', action, target: value };
      if (s.epoch !== prev.epoch || s.focused) {
        events.push({ ...event, result: 'interrupted' });
        return false;
      }
      let change;
      if (action === 'recruit' && s.roster > prev.roster)
        change = { roster: s.roster };
      if (action === 'equip' && s.equipped && prev.equipped !== s.equipped)
        change = { equipmentChanged: true };
      if (action === 'fever' && s.fever.running) change = { charge: s.fever.charge };
      if (action === 'collect' && s.view !== 'welcome') change = { view: s.view };
      if (action === 'start' && s.challengeResult?.stage === value) {
        change = { ...s.challengeResult, forecast };
      }
      if (change) {
        events.push({ ...event, result: 'observed', ...change });
        return false;
      }
      if (now - sent < (action === 'start' ? 90000 : 15000)) return true;
      events.push({ ...event, result: 'unconfirmed' });
      return false;
    });
    return events;
  }
}
