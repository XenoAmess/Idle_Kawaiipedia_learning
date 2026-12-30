import {fork} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import os from 'node:os';
import {analysisChild} from './analysis-child.mjs';
import {nearRecruit} from './rounds.mjs';
import {canPairGear,carriesTeam,doubleCarry,gearTrials,tryGear} from './gear-trial.mjs';
import {gearPanelIssues,reviewGear} from './gear-evidence.mjs';
import {isDeepStrictEqual} from 'node:util';
import {gearFocus,compareGear,gearOptions,gearFloor} from './gear-scout.mjs';
import {equippedReach} from './support.mjs';
import {loadEstimator,sameForecast} from './replay.mjs';
import {withReplayWorkers} from './replay-worker.mjs';

const free=s=>!s.focused && !s.paused && !s.skillActive && s.view==='home' &&
  s.mode==='normal' && !s.invites.length && !s.fever.running && !s.fever.ready && !nearRecruit(s,50);
// The 5% short-window rule still applies without independent evidence.
// A uniform 1% candidate can be nominated for both 160-seed blocks.
export function nominateGear(results) {
  return results.find(p=>p.qualifies)?.change ?? results.find(p=>
    ['10s80','30s80','10s160','30s160','60s160'].every(k=>
      gearFloor(p.gains?.[k])))?.change;
}
export function carrySixPool({pool,reference},anchor) {
  const winner=Object.entries(reference.dps).sort((a,b)=>b[1]-a[1])[0];
  if (!winner || !carriesTeam(reference,winner[0])) return {};
  const [id]=winner;
  if (anchor && anchor.unitId!==id) return {};
  return {[id]:(pool[id]??[]).filter(i=>i.quality===6 && i.slot!==anchor?.slot &&
    !anchor?.exclude?.includes(i.instanceId))};
}
// Reject noise before reserving a confirmation. Only an identity goes
// forward, never a price. Borderline cases use the regular full search.
export async function largeCarryPick(snapshot,workers=withReplayWorkers,rolling=false) {
  const minimum=rolling ? .05 : .2;
  const options=gearOptions(snapshot);
  if (!options.length) return;
  return workers(snapshot,async send=>{
    const base=snapshot.reference;
    if (!sameForecast(base,await send({seconds:30,samples:40}))) throw Error('Gear baseline drift');
    const prices=await Promise.all(options.map(async change=>{
      const run=await send({gear:change,seconds:30,samples:40});
      return {change,gain:run.damage/base.damage-1};
    }));
    const choice=prices.sort((a,b)=>b.gain-a.gain)[0];
    if (!Number.isFinite(choice.gain) || choice.gain<minimum) return;
    const [before,after]=await Promise.all([null,choice.change].map(gear=>send({gear,seconds:10,samples:40})));
    if (!(before.damage>0 && Number.isFinite(after.damage) && after.damage>=before.damage*(1+minimum))) return;
    return {checked:options.length,pick:choice.change,short:true};
  });
}
const launch=()=>fork(import.meta.filename,[],{windowsHide:true,
  execArgv:['--experimental-vm-modules'],stdio:['ignore','ignore','ignore','ipc']});

// An expired trial is never authority to wear an item. A recent,
// observed bulk replacement can nominate its former Q6 for a new
// full review, even across localization changes and worker reloads.
export function displacedGear(trial,s,pid,history,now) {
  if (!Number.isSafeInteger(pid) || pid<1 || !Number.isSafeInteger(s.epoch) ||
      !s.formation || s.focused || s.paused || !Array.isArray(history)) return;
  for (const t of gearTrials(trial)) {
    const c=t.change,r=t.review;
    if (t.status!=='expired' || t.undo || t.recovered || c?.quality!==6 || !c.to ||
        !['weapon','jewel'].includes(c.slot) || r?.renew!==true || r.samples!==80 ||
        !t.evidence?.eligible || !Number.isSafeInteger(t.until) ||
        ![10,30].every((seconds,i)=>{
          const q=r.estimates?.[i];
          return q?.seconds===seconds && q.pass && q.prior>0 && Number.isFinite(q.current) &&
            q.current>=1.05*q.prior;
        })) continue;
    const owner=c.unitId,slot=c.slot;
    const receipt=history.findLast(e=>e.event==='outcome' && e.action==='equip' &&
      Array.isArray(e.slots) && e.slots.some(x=>x.id===owner && x.slot===slot));
    if (!receipt || receipt.result!=='observed' || receipt.equipmentChanged!==true ||
        receipt.pid!==pid || receipt.epoch!==s.epoch) continue;
    const at=Date.parse(receipt.time);
    const match=receipt.slots.filter(x=>x.id===owner && x.slot===slot);
    if (!(at>=t.until && now>=at && now-at<3600000 && at-t.until<86400000) ||
        match.length!==1 || match[0].from!==c.to || !match[0].to || match[0].to===c.to ||
        s.worn?.[owner]?.[slot]!==match[0].to || history.some(e=>e.event==='gear-confirm-start' &&
          e.displaced===at && e.slot===slot && e.unitId===owner)) continue;
    const pick={unitId:owner,slot,quality:6,from:match[0].to,to:c.to};
    if (canPairGear(trial,s,now,pick)) return {pick,at:now,epoch:s.epoch,
      formation:s.formation,checked:1,displaced:at};
  }
}

export class GearWatch {
  reconsider(trial,s,pid,history,now,log) {
    if (this.nominee || this.child || this.review || this.ready) return;
    const offer=displacedGear(trial,s,pid,history,now);
    if (!offer) return;
    this.nominee=offer;
    log({event:'gear-reconsider',unitId:offer.pick.unitId,slot:offer.pick.slot,age:now-offer.displaced});
  }
  next=0;
  constructor(spawn=launch,workers) { this.spawn=spawn; this.workers=workers; }
  close() {
    this.child?.kill();
    this.child=this.ready=this.nominee=this.review=undefined;
  }
  // Only the independent confirmation, never the long shortlist sweep,
  // may reserve the build. Release immediately on a stale capture.
  protect(s,now,log) {
    const q=this.review;
    if (!q) return false;
    const expired=now<q.at || now-q.at>=180000;
    // A relic or sacrament can land in the very settlement selected for
    // wearing. An exact pre-drop build identifies an automatic change.
    const drop=typeof q.progress==='string' && q.progress!==s.progress &&
      q.progress===s.beforeCollection && s.collectionDrops?.length>0 &&
      s.collectionDrops.every(k=>['relic','sacrament','star'].includes(k));
    // Duplicate drops and freshness advance revision without touching the
    // mounted pieces. The final evidence still compares the full placement.
    const revision=s.collection?.revision;
    const stockOnly=Number.isSafeInteger(q.board) && q.board>=0 && Number.isSafeInteger(revision) &&
      revision>q.board && typeof q.progress==='string' && q.progress.length>0 && q.progress===s.progress;
    if (!expired && !drop && !s.focused && !s.paused && !s.fever.running && !s.fever.ready &&
        q.epoch===s.epoch && q.formation===s.formation && q.equipped===s.equipped &&
        (q.board===revision || stockOnly) && q.stars===s.collection?.starRevision) {
      if (stockOnly) {
        log({event:'gear-review-kept',name:q.offer?.pick?.name,from:q.board,to:revision,elapsed:now-q.at});
        q.board=revision;
      }
      return true;
    }
    this.close();
    const offer=q.offer;
    const retry=!expired && offer?.pick?.quality===6 && free(s) &&
      q.epoch===s.epoch && q.formation===s.formation && q.equipped===s.equipped &&
      [q.stars,q.board,s.collection?.revision,s.collection?.starRevision].every(Number.isSafeInteger) &&
      (drop || q.stars!==s.collection.starRevision || q.board!==s.collection.revision) &&
      now>=offer.at && now-offer.at<900000 && (offer.retries??0)<2 &&
      s.worn?.[offer.pick.unitId]?.[offer.pick.slot]===offer.pick.from;
    if (retry) this.nominee={at:offer.at,epoch:q.epoch,formation:q.formation,pick:offer.pick,
      checked:offer.checked,nominated:now,retries:(offer.retries??0)+1};
    log({event:'gear-discarded',reason:expired?'confirmation timeout':'build or control changed',
      ...(retry?{reprice:offer.pick.name,retry:this.nominee.retries,
        boardChanged:q.board!==s.collection.revision,starsChanged:q.stars!==s.collection.starRevision,
        ...(drop?{drops:s.collectionDrops}:{})}:{})});
    return false;
  }
  // Only start an independent read-only confirmation here. A finished
  // proposal must still wait for the remaining post-dose observations.
  duringStudy(s,study,now) {
    const offer=this.nominee;
    if (!offer || this.ready || this.review || this.child || !free(s) ||
        s.phase!=='battle' || !(s.battleLeft>=7) || nearRecruit(s,180) ||
        !(now>=offer.at && now-offer.at<900000) || offer.epoch!==s.epoch ||
        offer.formation!==s.formation || ![1,2].includes(study?.after?.length) ||
        !Number.isSafeInteger(study.lastTick) || s.endTick!==study.lastTick+100 ||
        ['epoch','formation','equipped','progress'].some(k=>s[k]!==study[k]) ||
        !['attack_up','crit_mult_up'].every(k=>Number.isSafeInteger(s.items?.[k]) &&
          s.items[k]>=0 && s.items[k]<4)) return false;
    const {unitId,slot,from}=offer.pick;
    return !!from && s.worn?.[unitId]?.[slot]===from &&
      ['10s80','30s80','10s160','30s160','60s160'].every(k=>
        Number.isFinite(offer.gains?.[k]) && offer.gains[k]>=.03);
  }
  async poll(api,s,now,trial,persist,log,stopped,study,waitingRow=false) {
    if (study && !this.duringStudy(s,study,now)) return;
    if (!api.canWear || !free(s) || stopped()) return;
    const active=gearTrials(trial).filter(t=>t.status==='active');
    const carry=doubleCarry(active);
    if (carry && waitingRow && !this.review) return;
    if (this.nominee && (now<this.nominee.at || now-this.nominee.at>=900000 || s.epoch!==this.nominee.epoch ||
        s.formation!==this.nominee.formation ||
        s.worn?.[this.nominee.pick.unitId]?.[this.nominee.pick.slot]!==this.nominee.pick.from)) {
      this.nominee=undefined;
      log({event:'gear-discarded',reason:'stale shortlist'});
      return;
    }
    if (!canPairGear(trial,s,now,this.ready?.change??this.nominee?.pick)) {
      if (this.review) {
        this.close();
        log({event:'gear-discarded',reason:'protected owner or retention due'});
      }
      return;
    }
    const anchor=carry ?? (active.length===3 ? active[0].change : undefined);
    const [protectedId,secondId]=active.filter(t=>t.change.unitId!==anchor?.unitId).map(t=>t.change.unitId);
    if (this.ready && (this.ready.epoch!==s.epoch || now-Date.parse(this.ready.time)>=900000))
      this.ready=this.review=undefined;
    if (this.ready) {
      if (s.phase!=='result' || s.resultLeft<9 || s.fever.charge>=1650) return;
      const report=this.ready;
      this.ready=this.review=undefined;
      const applied=await tryGear(api,s,report.change,false,persist,stopped,false,report,this.workers,trial);
      if (active.length===2 && !carry) this.next=applied.at+180000;
      log({event:'gear-applied',name:report.change.name,slot:report.change.slot,
        status:applied.status,samples:applied.samples,estimates:applied.estimates});
      return true;
    }
    if (this.child) return;
    const offer=this.nominee;
    if ((!offer && now<this.next) || s.phase!=='battle' || s.battleLeft<7 ||
        s.nextSeal<31 || s.fever.charge>=1550 || (offer && nearRecruit(s,180))) return;
    const input=JSON.stringify([s.epoch,s.formation,s.equipped,s.gear,s.zenith?.raised,protectedId,secondId,anchor]);
    if (!offer && input===this.last) return;
    if (!offer) this.next=now+120000;
    const snapshot=await api.capture(true);
    if (!snapshot?.pool) return;
    // Only the item identity crosses the two stages. New inventory, level
    // and elixir totals are priced again, including every frame pair.
    if (offer?.displaced) {
      const name=snapshot.world.units[offer.pick.unitId]?.name;
      offer.pick={...offer.pick,name};
    }
    if (offer && !gearOptions(snapshot).some(c=>isDeepStrictEqual(c,offer.pick))) {
      this.nominee=undefined;
      log({event:'gear-discarded',reason:'candidate no longer available'});
      return;
    }
    const sim=await api.simulate([],40);
    const end=await api.read();
    if (!sim || sim.epoch!==s.epoch || !free(end) || stopped() ||
        ['progress','gear','formation','levels','equipped','endTick','epoch'].some(k=>s[k]!==end[k]) ||
        JSON.stringify(snapshot)!==JSON.stringify(await api.capture(true))) return true;
    snapshot.reference={damage:sim.damage,dps:Object.fromEntries(sim.units.map(u=>[u.id,u.dps]))};
    snapshot.epoch=s.epoch;
    snapshot.time=new Date(now).toISOString();
    const child=this.child=this.spawn();
    if (offer) {
      this.nominee=undefined;
      this.review={at:now,epoch:s.epoch,formation:s.formation,equipped:s.equipped,progress:s.progress,offer,
        board:s.collection?.revision,stars:s.collection?.starRevision};
      log({event:'gear-confirm-start',name:offer.pick.name,slot:offer.pick.slot,
        ...(offer.displaced?{unitId:offer.pick.unitId,displaced:offer.displaced}:{}),
        wait:Math.max(0,now-(offer.nominated??offer.at)),...(offer.retries?{retry:offer.retries}:{}),...(study?{observations:study.after.length}:{})});
    }
    child.once('message',msg=>{
      if (child!==this.child) return;
      if (msg.error) {
        this.review=undefined;
        return log({event:'gear-scan-error',message:msg.error.slice(0,120)});
      }
      if (!offer) {
        this.last=input;
        this.next=now+(carry?900000:3600000);
        const saved=msg.skipped?{skippedPanels:msg.skipped}:{};
        if (msg.pick) {
          this.nominee={at:now,nominated:Date.now(),epoch:s.epoch,formation:s.formation,
            pick:msg.pick,checked:msg.checked,best:msg.best,gains:msg.gains};
          log({event:'gear-shortlist',...saved,name:msg.pick.name,slot:msg.pick.slot,checked:msg.checked,elapsed:Date.now()-now,...(msg.short?{short:true}:{})});
        } else log({event:'gear-scan',...saved,checked:msg.checked,best:msg.best,eligible:false,elapsed:Date.now()-now});
        return;
      }
      if (msg.report?.eligible && msg.report.time===snapshot.time && msg.report.epoch===s.epoch &&
          isDeepStrictEqual(msg.report.change,offer.pick)) this.ready=msg.report;
      else this.review=undefined;
      log({event:'gear-scan',checked:offer.checked,best:offer.best,eligible:!!this.ready,elapsed:Date.now()-now,
        name:offer.pick.name,slot:offer.pick.slot,native:msg.report?.native,
        frames:msg.report?.blocks?.map(b=>[b.short.gain,b.full.gain]),
        ...(!msg.report?.eligible?{issues:gearPanelIssues(msg.report)}:{}),
        ...(!this.ready?{reason:msg.report?.eligible?'mismatched report':'insufficient evidence'}:{})});
    });
    child.once('error',()=>log({event:'gear-scan-error'}));
    child.once('exit',()=>{
      if (child!==this.child) return;
      this.child=undefined;
      if (!this.ready) this.review=undefined;
    });
    child.send({snapshot,pick:offer?.pick,protectedId,secondId,anchor});
    return true;
  }
}

if (process.send && import.meta.url===pathToFileURL(process.argv[1]).href) {
  os.setPriority(0,os.constants.priority.PRIORITY_BELOW_NORMAL);
  analysisChild(async ({snapshot:data,pick,protectedId,secondId,anchor})=>{
    const engine=await loadEstimator({combat:true});
    const snapshot=gearFocus(data,equippedReach(data,engine));
    // Keep the worn support in the graph and every combat control.
    // Exclude only replacement items belonging to that owner.
    if (protectedId) delete snapshot.pool[protectedId];
    const rolling=!!anchor?.exclude;
    if (secondId || rolling) {
      if (secondId) delete snapshot.pool[secondId];
      // Spend the extra trial only on the current carry's Q6 replacements.
      // All support units and their worn items remain in the control.
      snapshot.pool=carrySixPool(snapshot,anchor);
    }
    if (pick) return {report:await reviewGear(snapshot,pick.name,pick.slot,pick.to,Date.now())};
    if (secondId || rolling) {
      const large=await largeCarryPick(snapshot,withReplayWorkers,rolling);
      if (large) return large;
      if (rolling) return {checked:gearOptions(snapshot).length};
    }
    const {screened,results,skipped}=await compareGear(snapshot,undefined,{nominateOnly:true});
    const selected=nominateGear(results);
    return {checked:screened,skipped,best:results[0]?.gains,pick:selected,gains:results.find(r=>r.change===selected)?.gains};
  });
}
