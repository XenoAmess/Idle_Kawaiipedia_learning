import { battleSeal } from './seals.mjs';

const timed = action => action==='start' || action==='solo';

// Store just enough information to observe a timed battle across a reconnect.
export function battleReceipt(pid,s,request,forecast) {
  if (!timed(request.action)) return;
  return {pid,epoch:s.epoch,play:s.play,
    ...(request.action==='start'?{items:s.items,forecast}:{})};
}

// A successful .click() is not evidence that a delayed game action took effect.
export class Evidence {
  pending = [];

  resume(events,pid,s,now) {
    if (this.pending.length || !Number.isInteger(pid) || pid<1 || s.focused) return;
    for (let i=events.length-1;i>=0;i--) {
      const e=events[i];
      if (['control-change','game-closed','round','fever-round','excluded-round'].includes(e.event) ||
          (e.event==='attached' && e.pid!==pid) || (e.event==='outcome' && timed(e.action))) return;
      if (!timed(e.event) || e.success!==true) continue;
      const r=e.receipt;
      const sent=Date.parse(e.time);
      const solo=e.event==='solo';
      if (!r || r.pid!==pid || !Number.isInteger(r.epoch) || r.epoch!==s.epoch ||
          !(now>=sent && now-sent<90000 && s.play>=r.play && s.play-r.play<=90) ||
          s.mode!==(solo?'solo':'challenge') || !['battle','result'].includes(s.phase) ||
          (solo ? !e.prediction || e.prediction.id!==e.target :
            !r.items || !battleSeal(e.target) || (e.target>10 && e.target!==s.battleStage))) return;
      this.expect(r,{action:e.event,value:e.target,prediction:e.prediction},sent,r.forecast);
      this.pending[0].resumed=true;
      return;
    }
  }

  expect(s, { action, value, prediction }, now, forecast) {
    if (['equip','recruit','fever','start','collect','solo'].includes(action))
      this.pending.push({ action, value, now, s, forecast, prediction });
  }

  update(s, now) {
    const events = [];
    this.pending = this.pending.filter(({action, value, s:prev, now:sent, forecast, prediction,resumed}) => {
      const event = { event: 'outcome', action, target: value };
      if (resumed) event.resumed=true;
      if (s.epoch !== prev.epoch || s.focused) {
        events.push({ ...event, result: 'interrupted' });
        return false;
      }
      if (resumed && (s.mode!==(action==='solo'?'solo':'challenge') || now-sent>=90000)) {
        events.push({...event,result:'unconfirmed'});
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
