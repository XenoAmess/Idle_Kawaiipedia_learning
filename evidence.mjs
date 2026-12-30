import { battleSeal } from './seals.mjs';

const timed = action => action==='start' || action==='solo';
const gearWindow=15*60000;
const repeatWindow=30*60000;
const pairHistory=60*60000;

// Count a change only when selected rows and actual occupied slots agree,
// including the case where both recommendations belong to one character.
export function observedGear(prev,s,selected) {
  if (!selected?.length || !prev.worn || !s.worn) return;
  const missing=[...selected],slots=[];
  for (const [id,old] of Object.entries(prev.worn)) {
    const current=s.worn[id];
    if (!current) return;
    for (const slot of ['weapon','jewel']) {
      const from=old[slot]??null,to=current[slot]??null;
      if (from===to) continue;
      const i=missing.indexOf(id);
      if (i===-1 || !to) return;
      missing.splice(i,1);
      slots.push({id,slot,from,to});
    }
  }
  if (!missing.length) return slots;
}

// Store just enough information to observe a timed battle across a reconnect.
export function battleReceipt(pid,s,request,forecast) {
  if (!timed(request.action)) return;
  return {pid,epoch:s.epoch,play:s.play,
    ...(request.action==='start'?{items:s.items,forecast}:{})};
}

// A successful .click() is not evidence that a delayed game action took effect.
export class Evidence {
  pending = [];
  recentGear = new Map();

  noteGear(slots,epoch,at) {
    return slots.map(item=>{
      const {id,slot,from,to}=item;
      const key=id+'/'+slot;
      const prior=this.recentGear.get(key);
      const reversed=!!(prior && epoch===prior.epoch && prior.from===to && prior.to===from &&
        at>prior.at && at-prior.at<=pairHistory);
      this.recentGear.set(key,{epoch,from,to,at,reversed});
      if (reversed && at-prior.at<=gearWindow)
        return {...item,reversedAfterMs:at-prior.at};
      return {id,slot,from,to};
    });
  }

  resume(events,pid,s,now) {
    if (this.pending.length || !Number.isInteger(pid) || pid<1 || s.focused) return;
    this.pid=pid;
    for (const e of events) {
      if (e.event!=='outcome' || e.action!=='equip' || e.result!=='observed' ||
          e.pid!==pid || e.epoch!==s.epoch || !Array.isArray(e.slots)) continue;
      const at=Date.parse(e.time);
      if (now>=at && now-at<=pairHistory+repeatWindow) this.noteGear(e.slots,s.epoch,at);
    }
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
            !r.items || !battleSeal(e.target) || ((e.recovered || e.target>10) && e.target!==s.battleStage))) return;
      this.expect(r,{action:e.event,value:e.target,prediction:e.prediction},sent,r.forecast);
      this.pending[0].resumed=true;
      return;
    }
  }

  // Only a verified, still worn weapon from the same control period can
  // be a reversal. Never veto a new item, or split a paired recommendation.
  recentWeapons(s,request,now) {
    const ids=request?.bestUnits;
    if (request?.action!=='equip' || !Array.isArray(ids)) return [];
    const candidates=[];
    for (const id of ids) {
      if (id===request.omitOwner || id===request.omitPartner || request.omitInactive?.includes(id) || ids.indexOf(id)!==ids.lastIndexOf(id)) continue;
      const last=this.recentGear.get(id+'/weapon');
      if (last?.epoch===s.epoch && last?.from && last.to===s.worn?.[id]?.weapon &&
          now>last.at && now-last.at<=(last.reversed?repeatWindow:gearWindow))
        candidates.push({unitId:id,slot:'weapon',from:last.to,to:last.from,
          ...(last.reversed?{repeated:true}:{})});
    }
    return candidates;
  }

  expect(s, { action, value, prediction, bestUnits, omitInactive, omitOwner, omitPartner, omitUnstable }, now, forecast) {
    const selected=action==='equip' && Array.isArray(bestUnits) ?
      bestUnits.filter(id=>id!==omitOwner && id!==omitPartner && !omitInactive?.includes(id) && !omitUnstable?.includes(id)) : undefined;
    if (['equip','recruit','fever','start','collect','solo','angel'].includes(action))
      this.pending.push({ action, value, now, s, forecast, prediction,selected });
  }

  update(s, now) {
    const events = [];
    this.pending = this.pending.filter(({action, value, s:prev, now:sent, forecast, prediction,resumed,selected}) => {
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
      if (action==='angel' && prev.angelReady?.id===value && s.roster===prev.roster+1 &&
          s.ranks?.[value]>0 && s.angelReady?.id!==value)
        change={name:prev.angelReady.name,tier:prev.angelReady.tier,roster:s.roster,level:s.ranks[value],
          position:s.positions?.[value],verified:s.positions?.[value]===prev.angelReady.position};
      if (action === 'recruit' && s.roster > prev.roster && (!s.ranks || s.ranks[value] > 0)) {
        change = { roster:s.roster,level:s.ranks?.[value],position:s.positions?.[value] };
        if (prediction) change.matched = prediction.position===change.position && prediction.level===change.level;
      }
      if (action === 'equip' && s.equipped && prev.equipped !== s.equipped) {
        if (!selected) change={equipmentChanged:true};
        else {
          const slots=observedGear(prev,s,selected);
          if (slots) change={equipmentChanged:true,pid:this.pid,epoch:s.epoch,
            slots:this.noteGear(slots,s.epoch,now)};
        }
      }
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
      if (action === 'solo' && s.mode === 'solo' && s.solo?.id === value &&
          !!s.solo.raid===(prediction.route?.kind==='rematch')) {
        if (s.solo.raid) {
          const {route}=prediction;
          change={...s.solo,targetTier:prediction.tier,improved:s.solo.best>s.solo.before,
            verified:s.solo.before===route.won && s.solo.members===route.members.length &&
              s.solo.best>=prediction.tier && s.solo.equipped===10+s.solo.best};
        } else change = { ...s.solo, forecast:prediction.predicted, targetTier:prediction.tier,
          improved:s.solo.equipped > s.solo.before,
          ...(prediction.route?.kind==='train' || (prediction.route?.kind==='free' && prediction.tier===9 && s.solo.best<10)
            ? {prepared:s.solo.best>=prediction.tier && s.solo.equipped===s.solo.best}:
            prediction.route?{qualified:s.solo.qualified===true && s.solo.best===10 && s.solo.equipped===10+prediction.route.won}:{}) };
      }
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
