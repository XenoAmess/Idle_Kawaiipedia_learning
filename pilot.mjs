import {Asterism} from './asterism.mjs';
import {wellPlan} from './elixir-well.mjs';
import {fitWeapon,staleRaidFit} from './qualification-gear.mjs';
import {recordHealth} from './health.mjs';
import {writeState} from './state-file.mjs';
import {missingReceipt} from './elixir-audit.mjs';
import {eventWriter,recentEvents as readRecent} from './event-log.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { attach, local, profile, ended } from './game.mjs';
import { acceptMaintenance,maintenanceWindow,requestMaintenance,running,withPilotLock } from './worker-lock.mjs';
import { bind } from './renderer.mjs';
import { superviseConnection } from './connection.mjs';
import { watchPilot,managedPilot,supervising,waitForMonitor } from './supervisor.mjs';
import {expansionSize,lateSize,raidLedger,soloTrainingIds} from './raid-plan.mjs';
import { Policy, rankRecruits, directChallenge, qualifySupply, followsBlockedPhase, tenQualificationOpening, wellRematchOpening } from './policy.mjs';
import { previewRecruits } from './recruit-preview.mjs';
import { Journal, publicStatus, publishStatus, elixirReport } from './journal.mjs';
import { Evidence, battleReceipt } from './evidence.mjs';
import { RoundTracker, pollDelay } from './rounds.mjs';
import { Dosing, negligibleAllies, recoverRotation } from './dosing.mjs';
import { criticalRefill } from './elixir-flow.mjs';
import { protectStudy } from './dose-study.mjs';
import { valueRewards,lostPower } from './rewards.mjs';
import { TenScout } from './raid-scout.mjs';
import { trainingBattle } from './raid-training.mjs';
import { nextSoloForecast,qualificationInputs,staleQualification,qualificationMiss,retryFavoriteForecast,soloMisses,soloOdds,missedTraining,rateContender,soloOpeningDelay,soloSnapshotRetry,worthSolo } from './solo-chance.mjs';
import { HuntController } from './hunt.mjs';
import { StarFocus } from './star-focus.mjs';
import { PinController } from './collection.mjs';
import { boardMapWriter } from './board-map.mjs';
import {RowGearPrices} from './gear-evidence.mjs';
import { filterTrial, gearTrials, heldPair, measuredReversal, monitorTrial, readTrial, reviewRetention, rowCheckNeeded, saveTrial } from './gear-trial.mjs';
import { SpeedScout, currentHints, speedWindow } from './speed-scout.mjs';
import { SpeedReview,speedWindowPlan } from './speed-review.mjs';
import {BagWatch,observationSlot} from './bag-watch.mjs';
import { GearWatch } from './gear-watch.mjs';
import { Zenith } from './zenith.mjs';
import { FormationWatch, strongSwap, canPriceSwap } from './formation-watch.mjs';
import { sealSnapshot,saveSealSnapshot } from './carry.mjs';
import { SealProjection } from './seal-projection.mjs';

const mode = process.argv[2] || 'status';
fs.mkdirSync(local, { recursive: true });
const file = name => path.join(local, name);
const stop = file('stop');
const recentEvents=()=>readRecent(local,true);
const logEvent=eventWriter(local);

async function run(expected,onReady,progress) {
  const policy = new Policy();
  const updateMap=boardMapWriter(logEvent);
  const boardFile=file('pins.json');
  const pins = new PinController(fs.existsSync(boardFile) ? JSON.parse(fs.readFileSync(boardFile)) : {},saved=>{
    writeState(boardFile,saved);
  });
  const starFile=file('stars.json');
  const stars=new StarFocus(fs.existsSync(starFile) ? JSON.parse(fs.readFileSync(starFile)) : null,state=>{
    writeState(starFile,state);
  });
  let nextWell=0;
  const huntFile=file('hunts.json');
  const hunts=new HuntController(fs.existsSync(huntFile)?JSON.parse(fs.readFileSync(huntFile)):null,
    state=>writeState(huntFile,state,{flush:true}));
  const bagFile=file('bags.json');
  const bags=new BagWatch(fs.existsSync(bagFile)?JSON.parse(fs.readFileSync(bagFile)): {},
    state=>writeState(bagFile,state,{flush:true}));
  let trial = readTrial();
  const weaponFile=file('qualification-gear.json');
  let lastWeapon=fs.existsSync(weaponFile)?JSON.parse(fs.readFileSync(weaponFile,'utf8')):null;
  const saveWeapon=record=>{
    writeState(weaponFile,record,{flush:true});
    lastWeapon=record;
  };
  const speedFile=file('speed-batch.json');
  const journal = new Journal();
  const checkpoint = file('cooldowns.json');
  const ledger = file('doses.json');
  const savedDose = fs.existsSync(ledger) ? JSON.parse(fs.readFileSync(ledger,'utf8')) : {};
  const history = savedDose.last && (!savedDose.rotationVersion || savedDose.recent?.verified) ? recentEvents() : [];
  const missing=missingReceipt(savedDose,history);
  if (missing) logEvent(missing);
  const dosing = new Dosing(recoverRotation(savedDose,history), saved=>{
    writeState(ledger,saved,{flush:!!saved.pending});
  });
  if (dosing.saved !== savedDose) dosing.persist(dosing.saved);
  if (fs.existsSync(checkpoint)) {
    const saved = JSON.parse(fs.readFileSync(checkpoint, 'utf8'));
    if (saved.soloAt && typeof saved.soloAt === 'object') policy.soloAt = saved.soloAt;
    if (Array.isArray(saved.ratios)) policy.ratios = saved.ratios.slice(-12);
    for (const key of ['lastGear','lastSeal','lastAdvance','lastSolo','gearId'])
      if (Number.isFinite(saved[key])) policy[key] = saved[key];
    if (!Object.hasOwn(saved,'lastAdvance')) policy.lastAdvance=policy.lastSeal;
  }
  function persistPolicy() {
    const { lastGear, lastSeal, lastAdvance, gearId, lastSolo, soloAt, ratios } = policy;
    writeState(checkpoint,{ lastGear, lastSeal, lastAdvance, gearId, lastSolo, soloAt, ratios });
  }
  let lastLog = 0, lastState, statusBlocked=false;
  try {
    const connection={attach,bind,ended,expected,onReady,log:event=>{
      if (event.event==='disconnected') progress?.();
      logEvent(event);
    },stopped:()=>fs.existsSync(stop)};
    await superviseConnection(connection,async (api,initial,attachedPid,healthy)=>{
      const scout=new SpeedScout();
      const speedReview=new SpeedReview();
      const formations=new FormationWatch();
      const gearWatch=new GearWatch();
      const tenScout=new TenScout();
      const reviews=new AbortController();
      const reviewOdds=data=>soloOdds(data,reviews.signal);
      const zfile=file('zenith.json');
      const zenith=new Zenith(fs.existsSync(zfile)?JSON.parse(fs.readFileSync(zfile,'utf8')):null,
        state=>writeState(zfile,state,{flush:true}));
      const starPath=file('asterism.json');
      const lights=new Asterism(fs.existsSync(starPath)?JSON.parse(fs.readFileSync(starPath,'utf8')):{},
        state=>writeState(starPath,state,{flush:true}));
      const projection=new SealProjection();
      try {
        const evidence = new Evidence();
        let weaponOffer;
        let forecastAt = 0, favoriteRetry, minuteWake, heldSpeedUntil;
        let lastFormation;
        let lastEquipment;
        let lastProgress, lastEpoch, recheck, supplyWaitTick;
        const history=recentEvents();
        let checkDisplaced=true;
        tenScout.resume(initial,attachedPid,Date.now(),history);
        const lastHeld=new Map(),retentionRetries=new WeakMap(),rowPrices=new RowGearPrices();
        for (const t of gearTrials(trial)) {
          const hold=history.findLast(e=>e.event==='gear-reversal-check' && heldPair(t,e));
          if (hold) lastHeld.set(t.at,Date.parse(hold.time));
        }
        const launch=policy.recoverLaunch(initial,attachedPid,Date.now());
        if (launch) {
          persistPolicy();
          logEvent(launch);
          history.push(launch);
        }
        policy.reviewMiss(history,attachedPid);
        formations.resume(attachedPid,initial,Date.now(),logEvent,undefined,history);
        const reprice=hunts.resume(initial,history,Date.now());
        if (reprice) logEvent(reprice);
        const rounds = new RoundTracker(history,attachedPid,Date.now(),initial);
        let plateTick;
        evidence.resume(history,attachedPid,initial,Date.now());
        dosing.rounds = [];
        dosing.prepared=dosing.followup=dosing.speedProof=undefined;
        policy.candidates=[];
        policy.damage = [];
        policy.forecast = null;
        policy.review = null;
        const connectedAt=Date.now();
        logEvent({ event: 'attached', pid: attachedPid,connectedAt });
        while (!fs.existsSync(stop)) {
          const started=performance.now();
          const s = await api.read(criticalRefill(dosing.saved.flow,attachedPid,Date.now()));
          progress?.();
          pins.observe(s.collection);
          const huntChange=hunts.observe(s.collection,Date.now(),s.roster,s);
          if (huntChange) logEvent(huntChange);
          const starChange=stars.observe(s.collection);
          if (starChange) logEvent(starChange);
          const now = Date.now();
          if (tenScout.observe(s,now)) forecastAt=0;
          const drift=staleQualification(policy.raid,s,now);
          if (drift) {
            policy.raid=undefined;
            dosing.qualification=undefined;
            forecastAt=0;
            logEvent({event:'qualification-refresh',...drift});
          }
          const raised=policy.training?.plan.base===policy.forecast &&
            tenScout.refreshTraining(s,now,policy.training);
          if (raised) {
            forecastAt=0;
            policy.training=undefined;
            if (policy.raid?.route.kind==='train') policy.raid=undefined;
            const event=raised.some(x=>x.field==='favoriteSeconds')?'raid-favorite-refresh':
              raised.some(x=>x.field==='revision' || x.field==='starRevision')?'raid-collection-refresh':'raid-rank-refresh';
            logEvent({event,raised,stock:s.items.crit_rate_up});
          }
          dosing.rateWaitUntil=tenScout.rateWait(s,now);
          dosing.powerWaitUntil=tenScout.powerWait(s,now,
            policy.training?.plan.base===policy.forecast ? policy.training : undefined);
          updateMap(s.collection,pins.saved,now);
          if (recheck) {
            logEvent({event:'challenge-recheck',reason:recheck.reason,endTick:recheck.endTick,
              attempt:recheck.attempt,elapsed:now-recheck.at,available:s.canChallenge,remaining:s.resultLeft,
              sameResult:s.epoch===recheck.epoch && s.endTick===recheck.endTick &&
                s.phase==='result' && !s.paused && !s.focused});
          }
          const prediction=projection.poll(s,now);
          if (prediction) logEvent(prediction);
          for (const t of gearTrials(trial)) {
            const release=monitorTrial(t,s,now);
            if (release) {
              t.status=release;
              saveTrial(trial);
              logEvent({event:'gear-release',reason:release,id:t.change.unitId,slot:t.change.slot});
            }
          }
          if (checkDisplaced && !s.focused && !s.paused && s.view==='home') {
            gearWatch.reconsider(trial,s,attachedPid,history,now,logEvent);
            checkDisplaced=false;
          }
          const resumed=policy.resumeMenu(s,now);
          if (resumed) logEvent(resumed);
          const publicState = publicStatus(s,policy.job);
          if (dosing.saved.pending) {
            const recovered=await dosing.reconcile(api,s,now);
            if (recovered) {
              logEvent(recovered);
              policy.damage=[];
              policy.forecast=null;
              forecastAt=0;
              continue; // Re-read the game before any scheduling decision.
            }
          }
          speedReview.observe(s,now,logEvent,dosing.saved,policy.lastSeal);
          dosing.speedElapsed=speedReview.child && speedReview.elapsed
            ? Math.max(speedReview.elapsed,now-speedReview.started) : speedReview.elapsed;
          const batch=speedReview.current(s,now,dosing.saved.usedAt?.speed_up);
          const gearReview=gearWatch.protect(s,now,logEvent);
          dosing.speedProof=batch;
          dosing.auditingSpeed=speedReview.child ? speedReview.amount : undefined;
          const handoff=study=>{
            if (evidence.pending.length || !maintenanceWindow(s,policy.job,dosing,!!(speedReview.child || batch || gearReview),
                rounds.lastEnd,policy,now,study) || !acceptMaintenance(local,now,s.phase==='result',formations.finishingAudit(s,now))) return false;
            logEvent({event:'maintenance',endTick:s.endTick,phase:s.phase,battleLeft:s.battleLeft,resultLeft:s.resultLeft,
              ...(study?{afterStudy:true}:{}),raidGoals:tenScout.handoff(s,attachedPid,now)});
            return true;
          };
          if (handoff()) return;
          const state = publicState.paused ? 'paused' : s.mode;
          const marker = state + '/' + publicState.reason;
          if (marker !== lastState || now - lastLog > 60000) {
            logEvent({ event: state, connectedAt, reason:publicState.reason, view: s.view, roster: s.roster, levels: s.levels, gear: s.gear,
              lastDamage: s.lastDamage, charge: s.fever.charge, unlock: s.unlock, nextSeal: s.nextSeal });
            lastLog = now;
            lastState = marker;
          }
          const outcomes = evidence.update(s, now);
          if (s.fever.running) {
            policy.forecast = null;
            forecastAt = now + 5000;
          }
          for (const outcome of outcomes) {
            logEvent(outcome);
            projection.settle(outcome);
            if (outcome.action==='equip' && outcome.result==='observed')
              gearWatch.reconsider(trial,s,attachedPid,[{...outcome,time:new Date(now).toISOString()}],now,logEvent);
            if (outcome.action === 'start' && outcome.result === 'observed') {
              policy.observeChallenge(outcome);
              if (outcome.won===false) {
                policy.reviewMiss(recentEvents(),attachedPid);
                if (policy.miss) {
                  policy.forecast=null;
                  forecastAt=0;
                }
              }
              persistPolicy();
            }
            if (outcome.result === 'observed' && ['recruit','equip','solo','angel'].includes(outcome.action)) {
              forecastAt = now + 10000;
              policy.forecast = null;
            }
          }
          if (lastFormation && (s.formation !== lastFormation || s.equipped !== lastEquipment ||
              s.progress !== lastProgress || s.epoch !== lastEpoch)) {
            policy.damage = [];
            policy.forecast = null;
            policy.review = null;
            policy.candidates = [];
            forecastAt = now + 10000;
            logEvent({ event: s.formation !== lastFormation ? 'roster-or-formation-change' :
              s.equipped !== lastEquipment ? 'gear-change' : s.progress !== lastProgress ? 'progress-change' : 'control-change',
              roster: s.roster });
          }
          lastFormation = s.formation;
          lastEquipment = s.equipped;
          lastProgress = s.progress;
          lastEpoch = s.epoch;
          const sample = rounds.observe(publicState.paused ? {...s,paused:true} : s);
          const study = dosing.record(s,sample);
          if (study) {
            logEvent(study);
            journal.study(study,now);
          }
          if (sample) {
            const recent = dosing.saved.recent;
            if (recent && sample.event === 'round' && s.contributions)
              sample.recipient = { id:recent.id, damage:s.contributions[recent.id] || 0,
                rank:s.ranks[recent.id], batch:recent.now };
            logEvent(sample);
          }
          if (sample?.event === 'round') {
            rowPrices.observe(sample);
            policy.damage.push(sample.damage);
            if (policy.damage.length > 18) policy.damage.shift();
            if (study?.reason==='complete' && performance.now()-started<300 && handoff(study)) return;
          }
          if (!qualifySupply(s,dosing)) publicState.supply20=s.supply20=s.supply20Extra=false;
          const refillProof=speedReview.refill(s,now,dosing.saved);
          if (refillProof) {
            s.speedRefill=refillProof;
            publicState.supply20=s.supply20=true;
          }
          const supply=dosing.track(s,attachedPid,now);
          const advance=policy.advanceWindow(s,now);
          const ready=batch && dosing.resumeSpeed(s,now,batch);
          if (ready) logEvent(ready);
          const waitingPin=pins.placementDue(api,s,now);
          const priority=waitingPin && !batch && speedReview.boardPriority(s,now,dosing.saved);
          const placing=waitingPin && !priority && !dosing.speedDuringStudy(s,now);
          const holdBoard=speedReview.holdBoard(s,now,batch);
          const speedSlot=speedWindowPlan(s,dosing.saved,supply,now,speedReview.elapsed,batch,waitingPin);
          if (speedSlot.powerUntil && heldSpeedUntil!==speedSlot.powerUntil && speedReview.eligible(s,now)) {
            heldSpeedUntil=speedSlot.powerUntil;
            logEvent({event:'speed-audit-power-wait',stock:s.items.speed_up,remaining:heldSpeedUntil-now});
          }
          const queue=()=>elixirReport(s,dosing,speedReview,batch,Date.now(),advance,policy,
            {placing,wait:speedSlot.wait,powerUntil:speedSlot.powerUntil,gearReview});
          const published=publishStatus(file('status.json'), { time: new Date().toISOString(),
            ...publicState, connectedAt, forecast: policy.forecast, estimate: policy.estimate(),advance,supply,
            elixirStatus:queue().reasons });
          if (!published && !statusBlocked) logEvent({event:'status-deferred'});
          statusBlocked=!published;
          // A priced handoff changes only future drops. Complete it before
          // a long comparison takes the result, then read the game again.
          if (!advance && !policy.job && !placing && !gearReview && !zenith.child &&
              !dosing.saved.pending && hunts.needsHandoff(s) && performance.now()-started<300) {
            try {
              if (await hunts.poll(api,s,now,logEvent,()=>fs.existsSync(stop))) continue;
            } catch (error) {
              logEvent({event:'hunt-error',message:error.message.slice(0,120)});
              continue;
            }
          }
          // Price during a battle or a study. Spend only at an ordinary
          // settlement after all post-dose observations have closed.
          if (s.paused || s.focused) lights.close();
          if ((s.summit?.length || lights.job) && !advance && !policy.job && !placing &&
              !gearReview && !batch && !speedReview.child && !zenith.child && !dosing.saved.pending &&
              !s.angelReady && performance.now()-started<300 && !fs.existsSync(stop)) {
            try {
              if (await lights.poll(api,s,now,logEvent,()=>fs.existsSync(stop),!dosing.saved.study)) continue;
            } catch (error) {
              logEvent({event:'asterism-error',message:error.message.slice(0,100)});
              continue;
            }
          }
          if (now>=nextWell && !advance && !policy.job && !placing && !gearReview && !batch &&
              !speedReview.child && !dosing.saved.study && !dosing.saved.pending && !s.angelReady &&
              performance.now()-started<300 && !fs.existsSync(stop)) {
            const plan=wellPlan(s);
            if (plan) {
              nextWell=now+60000;
              try {
                const receipt=await api.collectWell(plan,()=>fs.existsSync(stop));
                if (receipt) logEvent({event:'well-collected',endTick:s.endTick,before:plan.before,...receipt});
                else logEvent({event:'well-deferred',endTick:s.endTick});
              } catch (error) {
                logEvent({event:'well-error',message:error.message.slice(0,100)});
              }
              continue; // Re-read stock and control even on a lost reply.
            }
          }
          // An expired trial can only nominate the precise item displaced
          // by our own bulk operation. Reserve nothing until a fresh native
          // control starts the usual independent gear review.
          if (gearWatch.nominee?.displaced && !gearReview && !gearWatch.child &&
              !advance && !policy.job && !placing && !batch && !speedReview.child &&
              !dosing.saved.pending && !dosing.saved.study && !zenith.child && !scout.child &&
              !formations.child && s.phase==='battle' && s.battleLeft>=7 && performance.now()-started<300) {
            try {
              if (await gearWatch.poll(api,s,now,trial,r=>{saveTrial(r);trial=r;},logEvent,()=>fs.existsSync(stop)))
                continue;
            } catch (error) { logEvent({event:'gear-scan-error',message:error.message.slice(0,120)}); }
          }
          // Two independent, high-margin support audits can justify using
          // one opening ahead of a routine refill. No unfinished study,
          // challenge, manual operation or other review is interrupted.
          const swap=formations.candidate;
          if (strongSwap(swap) && strongSwap(swap.confirmation) && !policy.job && !placing &&
              !advance && !s.angelReady && !dosing.saved.pending && !dosing.saved.study &&
              !batch && !gearReview && !speedReview.child && !zenith.child && hunts.yieldsToConfirmedSwap(s) &&
              !gearWatch.child && !scout.child && !fs.existsSync(stop) && performance.now()-started<300 &&
              await formations.apply(api,s,now,logEvent,()=>fs.existsSync(stop),trial)) continue;
          // Do not wait for the end of a speed review or an entire dose
          // rotation when a targeted bag is close to suspending drops.
          const targetBag=bags.urgentTarget(s,now,gearTrials(trial));
          if (targetBag && !policy.job && !placing && !advance && !holdBoard && !s.angelReady &&
              !dosing.saved.pending && !gearReview && !zenith.child &&
              (!dosing.saved.study || (observationSlot(s,dosing.saved.study) && !dosing.pick(s,now))) &&
              !fs.existsSync(stop) && performance.now()-started<300) {
            // Hunt pricing works on a copy and may outlast several drops.
            // Keep its roster unchanged and recheck the live target twice.
            const steady=!!(hunts.child || speedReview.child || batch || dosing.saved.study);
            try {
              if (await bags.poll(api,s,now,gearTrials(trial),logEvent,()=>fs.existsSync(stop),steady,targetBag)) {
                if (!steady) forecastAt=0;
                continue;
              }
            } catch (error) {
              logEvent({event:'bag-error',message:error.message.slice(0,120)});
              continue;
            }
          }
          const matchingFit=weaponOffer && policy.forecast===weaponOffer.before;
          const driftFit=matchingFit && staleRaidFit(weaponOffer,s,now);
          if (driftFit) {
            logEvent({event:'qualification-gear-refresh',name:weaponOffer.name,...driftFit,age:now-weaponOffer.at});
            weaponOffer=undefined;
            forecastAt=0;
          }
          const fitWait=weaponOffer && matchingFit && Object.entries({
            job:policy.job,placing,advance,pending:dosing.saved.pending,study:dosing.saved.study,
            speed:batch || speedReview.child,gear:gearReview || gearWatch.child,
            zenith:zenith.child,hunt:hunts.child,scout:scout.child,slow:performance.now()-started>=300
          }).find(([,busy])=>busy)?.[0];
          if (fitWait && weaponOffer.rematch && weaponOffer.waitTick!==s.endTick &&
              !s.paused && !s.focused && s.mode==='normal' && s.phase==='result' && s.resultLeft>=7 &&
              now-weaponOffer.at<=110000) {
            weaponOffer.waitTick=s.endTick;
            logEvent({event:'qualification-gear-wait',name:weaponOffer.name,reason:fitWait,age:now-weaponOffer.at});
          }
          if (weaponOffer && matchingFit && !fitWait) {
            const event=await fitWeapon(api,s,weaponOffer,now,trial,lastWeapon,saveWeapon,()=>fs.existsSync(stop));
            if (event) {
              logEvent(event);
              if (weaponOffer.rematch && event.verified) {
                // A fit changes the baseline. Discard even the rest of a
                // previously successful multi-weapon plan.
                tenScout.close();
                policy.training=policy.raid=undefined;
              }
              weaponOffer=undefined;
              policy.forecast=null;
              forecastAt=0;
              continue;
            }
          }
          const reserve = gearReview || (api.canDose && (holdBoard || dosing.reserve(s,now)));
          const pairedSupply=!batch && !speedReview.child && !placing && !gearReview && api.canStart &&
            policy.pairedSupply(s,now,dosing.saved);
          recheck=policy.challengePoll(s,now,dosing.saved,(reserve || pairedSupply) && !gearReview && api.canStart,sample,recheck);
          if (recheck) {
            journal.record(s,policy,null,false,now,outcomes,queue());
            await sleep(recheck.delay);
            continue;
          }
          const maySupply=reserve && !gearReview && api.canStart && !batch && !speedReview.child;
          const supplyDue=(pairedSupply || (maySupply && now-policy.lastSeal>=180000)) &&
            policy.supplyWindow(s,now,dosing.saved);
          const waitSupply=maySupply && !supplyDue && dosing.pick(s,now) &&
            policy.supplySoon(s,now,dosing.saved);
          const refill=supplyDue?'supply':!!(reserve && !gearReview && api.canStart && policy.refillWindow(s,now,dosing.saved));
          const holdBuild=gearReview || protectStudy(dosing.saved.study,s);
          const rowHold=formations.holdEquipment(s,trial,now);
          const holdGear=rowHold || hunts.holdGear(s,now) || !!(lastWeapon?.verified && lastWeapon.epoch===s.epoch &&
            now>=lastWeapon.at && now-lastWeapon.at<240000 && lastWeapon.at>policy.lastSolo &&
            s.worn?.[lastWeapon.id]?.[lastWeapon.change.slot]===lastWeapon.change.to);
          const spare=!advance && !batch && !speedReview.child && !gearReview && !placing &&
            !dosing.saved.study && !dosing.saved.pending;
          const finishSlot=spare && policy.raid && dosing.rounds.length>=3 && !holdBoard &&
            !tenScout.child && !policy.training && !s.platePlan && !dosing.powerWaitUntil &&
            !(dosing.rateWaitUntil>now) && !waitSupply && !refill &&
            {rounds:dosing.rounds,item:dosing.pick(s,now)};
          const prepWindow=spare && !dosing.pick(s,now) &&
            (policy.raid?.route.kind==='free' ? !holdBoard && !waitSupply &&
              !dosing.powerWaitUntil && !(dosing.rateWaitUntil>now) : dosing.rounds.length<=1 || (dosing.rounds.length===2 &&
              (followsBlockedPhase(policy.raid,s.soloClock) || tenQualificationOpening(policy.raid,s,now) ||
               wellRematchOpening(policy.raid,s,now))));
          let req = policy.decide(s, now, reserve,holdBuild,refill,holdGear,prepWindow,dosing.saved,finishSlot);
          if (req?.action==='challenge' && api.canStart) req=directChallenge(req,s);
          if (req?.action==='equip') {
            const adjusted=filterTrial(req,trial,s);
            if (adjusted!==req) {
              const kept=gearTrials(trial).filter(t=>t.status==='active' &&
                (!adjusted.omitOwner || [adjusted.omitOwner,adjusted.omitPartner].includes(t.change.unitId)));
              for (const t of kept) logEvent({event:'gear-retained',slot:t.change.slot,
                id:t.change.unitId,remaining:adjusted.action==='cancel'?0:
                  adjusted.omitOwner?s.bestUnits.filter(id=>id!==adjusted.omitOwner && id!==adjusted.omitPartner &&
                    !adjusted.omitInactive?.includes(id)).length:s.recommendations.length-1});
            }
            req=adjusted;
          }
          if (!req && (!reserve || refill) && !fs.existsSync(stop)) {
            const targets = policy.pricing(s, now, refill,dosing.saved);
            if (targets.length) {
              const values = await valueRewards(api,s,targets,lostPower(dosing.saved.flow,now));
              policy.review = {values,epoch:s.epoch,endTick:s.endTick,levels:s.levels,at:now,
                bundleChecked:targets.some(t=>t.bundle),pairedSupply};
              const studyInvite=policy.studyInvite(s,values[0],holdBuild,refill);
              logEvent({event:'seal-prices',values,forecast:policy.estimate(),...(refill?{refill:true}:{}),
                ...(refillProof && targets.some(t=>t.bundle)?{speedRefill:refillProof.amount}:{}),
                ...(s.surplusCarry && targets.some(t=>t.bundle)?{rateStock:s.items.crit_rate_up}:{}),
                ...(studyInvite?{studyInvite}:{}),
                ...(policy.deferForStock(s,values[0])?{stockDeferred:s.items.attack_up}:{}),
                ...(values.length && policy.deferForLR(s,values[0])?{lrDeferred:s.lrRemaining}:{})});
              journal.record(s,policy,null,false,now,outcomes,queue());
              continue; // Read back the focus guard and remaining result time before opening a menu.
            }
          }
          let success = false, nextDose, heldTraining=false;
          if (!req && reserve && !gearReview && !policy.job && !advance && !batch &&
              !dosing.saved.study && !dosing.saved.pending && !s.platePlan && !placing &&
              !refill && api.elixirControl && performance.now()-started<300 && !fs.existsSync(stop)) {
            const window=stars.opening(s,now,dosing.rounds,dosing.pick(s,now),
              waitSupply ? policy.lastSeal+180000-now : undefined,
              !!(holdBoard || speedReview.child || policy.training || tenScout.child || dosing.powerWaitUntil || dosing.rateWaitUntil>now),
              speedReview.repeatHint);
            if (window) {
              try {
                const choice=await stars.attempt(api,s,now,()=>fs.existsSync(stop),dosing.rounds);
                logEvent({...(choice??{event:'star-deferred',reason:'interrupted'}),window,
                  elapsed:Math.round(performance.now()-started)});
              } catch (error) { logEvent({event:'collection-error',message:error.message.slice(0,120)}); }
              journal.record(s,policy,null,false,now,outcomes,queue());
              continue; // Re-read control, pricing, clocks, and stock after a star comparison.
            }
          }
          if (req && !fs.existsSync(stop)) {
            if (req.action==='recruit' && !s.fever.running && s.offers.length>1 && s.offers.length<=3) {
              const begin=performance.now();
              const ids=s.offers.map(o=>o.id);
              let report=null;
              try { report=await previewRecruits(api,ids); }
              catch (error) { logEvent({event:'recruit-discarded',reason:error.message.slice(0,100)}); }
              const elapsed=Math.round(performance.now()-begin);
              const best = rankRecruits(s.offers,report);
              const {formation,equipped,progress,levels,endTick,offers}=s;
              req.guard={formation,equipped,progress,levels,endTick,offers};
              logEvent({event:'recruit-preview',elapsed,fallback:req.value,choice:best?.id ?? req.value,report});
              if (best) {
                req.value=best.id;
                req.prediction=best;
              }
              if (fs.existsSync(stop)) break;
            }
            let replayData,preflight;
            if (req.advance && projection.held(s,now)) {
              await sleep(500);
              continue;
            }
            if (req.action==='start' && req.view==='home') {
              req.launchForecast=policy.estimate();
              try { replayData=await sealSnapshot(api,s,req); }
              catch { logEvent({event:'seal-snapshot-error',step:'read'}); }
              if (req.advance && replayData) {
                preflight=await projection.preflight(replayData,s,req.launchForecast,now);
                if (preflight) {
                  logEvent(preflight);
                  if (preflight.defer) continue;
                }
              }
              if (fs.existsSync(stop)) break;
            }
            const prior=evidence.recentWeapons(s,req,now);
            const measured=measuredReversal(trial,req,s,now);
            if (measured) prior.unshift(measured);
            const checked=prior.length ? await api.checkGear?.(req,prior,()=>fs.existsSync(stop)) : undefined;
            if (checked) {
              success=checked.success;
              for (const t of gearTrials(trial)) if (heldPair(t,checked)) lastHeld.set(t.at,Date.now());
              if (checked.action) req={...req,action:checked.action,omitUnstable:checked.omitted};
              if (checked.checks?.length) logEvent({event:'gear-reversal-check',success,
                checks:checked.checks,held:checked.omitted.length});
            } else success = !fs.existsSync(stop) && await api.click(req);
            const forecast=policy.estimate();
            if (success) evidence.expect(s, req, now, forecast);
            policy.done(s, req, success, Date.now());
            if (success && req.recovery) {
              forecastAt=0;
              logEvent({event:'seal-recovery',endTick:s.endTick,success});
            }
            if (!success && req.action==='solo' && req.prediction?.route?.kind==='qualify') {
              const delay=soloSnapshotRetry(s);
              forecastAt=Math.min(forecastAt,now+delay);
              logEvent({event:'qualification-refresh',id:req.value,field:'launch-refused',delay});
            }
            if (success && req.action === 'solo') {
              dosing.qualification=undefined;
              policy.damage = [];
              forecastAt = now + 35000;
            }
            if (success && ['start','back','solo'].includes(req.action)) persistPolicy();
            logEvent({ event: req.action, target: req.value, success, changes: s.changes, prediction:req.prediction,
              ...(req.omitInactive?.length || req.omitUnstable?.length?{inactiveRows:req.omitInactive?.length??0,
                selectedRows:req.action==='cancel'?0:req.bestUnits.filter(id=>id!==req.omitOwner && id!==req.omitPartner &&
                  !req.omitInactive?.includes(id) && !req.omitUnstable?.includes(id)).length}:{}),
              ...(req.earlyRetry?{earlyRetry:true}:{}),
              sealEstimate:success && req.action==='start'?policy.sealEstimate():undefined,
              receipt:success?battleReceipt(attachedPid,s,req,forecast):undefined });
            if (!success && preflight) projection.close();
            if (success && replayData) {
              if (!preflight) {
                const omitted=projection.afterLaunch(replayData,s,req,now);
                if (omitted) logEvent(omitted);
              }
              try {
                saveSealSnapshot(replayData);
                logEvent({event:'seal-snapshot',stage:req.value,endTick:s.endTick});
              } catch { logEvent({event:'seal-snapshot-error',step:'write'}); }
            }
          } else if (!(reserve && dosing.pick(s,now)) && now >= forecastAt && !s.paused && !s.fever.running &&
                     s.mode === 'normal' && s.view === 'home' && !policy.job) {
            if (!gearReview && !advance && !placing && !batch && !policy.raid?.route &&
                api.previewPower && performance.now()-started<300 && dosing.beforeForecast(s,now)) {
              const screen=await dosing.prepare(api,s,now,()=>fs.existsSync(stop),false,policy);
              if (screen) {
                logEvent({...screen,beforeForecast:true});
                continue; // Forecast from the next live read, with its actual remaining time.
              }
            }
            const canReview=now-policy.lastSolo>=240000 && !s.invites.length;
            // The solo cooldown still applies to battles. A known late raid
            // route can reprice surplus immediately after a preparation.
            const repriceOnly=!canReview && !s.invites.length && s.raidBest<8 &&
              (!!tenScout.targets || ['ten','thirteen','sixteen','twenty'].some(k=>
                Object.keys(dosing.saved.raidSpend?.[k]?.crit_rate_up??{}).length>0));
            const opening=(canReview || repriceOnly) && soloOpeningDelay(s);
            if (opening) {
              forecastAt=now+opening;
              logEvent({event:'solo-forecast-deferred',phase:s.phase,delay:opening,endTick:s.endTick});
              continue;
            }
            const recent=canReview && Object.values(policy.soloAt).some(t=>now-t<3600000) ? recentEvents() : [];
            const misses=soloMisses(recent,policy.soloAt,now);
            const retry=favoriteRetry?.pending && favoriteRetry.tick===s.endTick;
            const avoidMinute=Number.isSafeInteger(s.endTick) && s.endTick!==minuteWake?.tick && !s.fever.ready;
            const trainingIds=soloTrainingIds(s.raidBest,tenScout.targets,dosing.saved.raidSpend);
            const sim = await api.forecast(misses,canReview || repriceOnly,avoidMinute,trainingIds);
            if (sim?.minuteWait) {
              forecastAt=Date.now()+sim.minuteWait;
              minuteWake={tick:s.endTick,at:forecastAt};
              logEvent({event:'solo-minute-wait',phase:s.phase,delay:sim.minuteWait,endTick:s.endTick});
              continue;
            }
            if (favoriteRetry) favoriteRetry.pending=false;
            if (sim?.drift) {
              policy.forecast=null;
              policy.candidates=[];
              policy.raid=policy.training=dosing.qualification=weaponOffer=undefined;
              const elapsed=Date.now()-now;
              const quick=retryFavoriteForecast(s,sim.drift,elapsed,favoriteRetry?.tick);
              if (quick) favoriteRetry={tick:s.endTick,pending:true};
              const delay=quick?0:soloSnapshotRetry(s);
              forecastAt=now+delay;
              logEvent({event:'solo-odds-discarded',reason:'snapshot',phase:s.phase,changed:sim.drift,
                elapsed,battleLeft:s.battleLeft,resultLeft:s.resultLeft,delay,endTick:s.endTick,
                ...(quick?{favoriteRetry:true}:{})});
              continue;
            }
            policy.forecast = sim?.damage ?? null;
            policy.candidates = sim?.candidates ?? [];
            const path=sim?.path,qualifying=path?.route.kind==='qualify';
            const raid=path && {...path,epoch:s.epoch,at:now};
            dosing.qualification=qualifying ?
              {...raid,formation:s.formation,progress:s.progress,equipped:s.equipped} : undefined;
            policy.raid=qualifying ? undefined : raid;
            policy.training=undefined;
            weaponOffer=undefined;
            if (sim) logEvent({event:'forecast',damage:sim.damage,samples:sim.samples,solo:sim.candidates.length,
              ...(retry && sim.snapshot ?
                {favoriteRecovered:true,endTick:s.endTick}:{}),
              ...(sim.path?{raid:sim.path.route.kind,unit:sim.path.name,need:sim.path.route.need,
                members:sim.path.route.members.length,raidGain:sim.path.route.gain}:{})});
            forecastAt = nextSoloForecast(sim,now,policy.lastSolo);
            const watch=repriceOnly ? [] : sim?.watch?.filter(u=>u.retryAt!==undefined ||
              now-(policy.soloAt[u.id] ?? -Infinity)>=3600000);
            // An ally's personal gain may be negligible. Publish the route
            // only after all missing members pass the independent full clear.
            const retryAt=qualifying && qualificationMiss(recent,path,policy.soloAt[path.id],now,s.epoch);
            const reviewAt=qualifying && (retryAt || Math.max(policy.lastSolo+240000,
              (policy.soloAt[path.id]??-Infinity)+3600000));
            const reviewPath=qualifying && canReview && now>=reviewAt ? path : undefined;
            if (qualifying && !reviewPath)
              forecastAt=Math.min(forecastAt,Math.max(now+10000,reviewAt));
            const repriceTen=repriceOnly && sim?.training &&
              (!sim.snapshot || lateSize(sim.snapshot.world.satellite?.raid?.best));
            if (sim?.reserveRate || repriceTen || (canReview && (watch?.length || reviewPath || sim?.training || sim?.free))) {
              const {snapshot}=sim;
              if (!snapshot) {
                const delay=soloSnapshotRetry(s);
                forecastAt=now+delay;
                logEvent({event:'solo-odds-discarded',reason:'snapshot',phase:s.phase,
                  battleLeft:s.battleLeft,resultLeft:s.resultLeft,delay});
              } else {
                const {damage,dps,samples}=sim;
                const target=policy.candidates;
                snapshot.reference={damage,dps};
                // Publish to this forecast only. A replacement or invalidation
                // detaches the array even if the worker finishes afterwards.
                const won=snapshot.world.satellite?.raid?.best;
                const fitting=sim.reserveRate && won===7;
                let partySize=fitting ? 20 : sim.training && lateSize(won);
                let targets=partySize ? tenScout.request(snapshot,samples,s,now,logEvent,
                  dosing.saved.raidSpend?.[raidLedger(partySize)]) : undefined;
                if (partySize && tenScout.child) forecastAt=Math.min(forecastAt,now+70000);
                if (fitting || !partySize || targets || watch?.length) reviewOdds({
                  snapshot,samples,watch:watch??[],path:reviewPath,training:sim.training,free:canReview && sim.free,
                  targets,spent:dosing.saved.raidSpend?.seven,reserveRate:sim.reserveRate})
                  .then(async ({evaluated,qualification,training,gear,tenQuote,reserve,admission})=>{
                  if (policy.candidates!==target || policy.forecast!==damage) return;
                  if (canReview && sim.free) {
                    logEvent({event:'free-admission',elapsed:Date.now()-now,accepted:!!admission,
                      name:admission?.name,tier:admission?.tier,members:admission?.route.members.length,
                      need:admission?.route.need,ten:admission?.ten.hits,prep:admission?.prep?.hits});
                    if (admission) {
                      policy.raid={...admission,epoch:s.epoch,at:now};
                      forecastAt=Math.min(forecastAt,now+120000);
                    } else if (expansionSize(won) && s.well && !s.stage20Pack && !s.supply20 &&
                        s.surplusCarry===snapshot.rateCapped && s.items.crit_rate_up>=24 &&
                        Object.values(snapshot.world.satellite.byUnit).some(q=>q.best===9 && q.equipped===9)) {
                      // Start only after the cheaper no-dose check missed.
                      // No equipment pool or reservation on this path.
                      partySize=expansionSize(won);
                      targets=tenScout.request(snapshot,samples,s,now,logEvent,
                        dosing.saved.raidSpend?.[raidLedger(partySize)]);
                      if (targets) {
                        ({training,tenQuote}=await reviewOdds({snapshot,samples,watch:[],targets,training:true}));
                        if (policy.candidates!==target || policy.forecast!==damage) return;
                      }
                    }
                  }
                  if (sim.reserveRate) {
                    const {epoch,formation,progress,equipped}=s;
                    dosing.rateReserve=reserve && {...reserve,epoch,formation,progress,equipped,at:now,
                      negligible:negligibleAllies(dps,reserve.lead,damage/30)};
                    logEvent({event:'raid-rate-reserve',elapsed:Date.now()-now,found:!!reserve,
                      name:reserve?.name,rate:reserve?.rate,rank:reserve?.rank,prep:reserve?.prep});
                  }
                  const ledger=dosing.saved.raidSpend?.[raidLedger(lateSize(won))];
                  if (!partySize && missedTraining(snapshot,reviewPath,qualification,ledger)) {
                    partySize=lateSize(won);
                    targets=tenScout.request(snapshot,samples,s,now,logEvent,ledger);
                    forecastAt=Math.min(forecastAt,now+60000);
                    if (targets && !targets.weapons) {
                      ({training,tenQuote}=await reviewOdds({snapshot,samples,watch:[],targets,training:true}));
                      if (policy.candidates!==target || policy.forecast!==damage) return;
                    }
                  }
                  if (gear) {
                    const {epoch,formation,equipped,progress}=s;
                    const checks=gear.rematch?.checks??gear.qualification.checks;
                    const ranks=Object.fromEntries(checks.map(c=>[c.id,s.ranks[c.id]]));
                    weaponOffer={...gear,epoch,formation,equipped,progress,ranks,at:now};
                    logEvent({event:'qualification-gear',...gear});
                    forecastAt=Math.min(forecastAt,now+110000);
                  }
                  if (partySize && targets?.weapons) {
                    logEvent({event:'raid-weapon-review',elapsed:Date.now()-now,accepted:!!gear,
                      name:gear?.name,expected:gear?.rematch?.expected,lower:gear?.rematch?.lower});
                    if (!gear) forecastAt=Math.min(forecastAt,now+60000);
                  } else if (partySize && targets) {
                    const replan=tenScout.reviewed(targets,tenQuote);
                    logEvent({event:'raid-search-review',elapsed:Date.now()-now,accepted:!!tenQuote?.passes,
                      packs:tenQuote?.packs,expected:tenQuote?.expected,offers:tenQuote?.offers,reason:tenQuote?.reason,
                      ...(replan?{replan}:{}),...(targets.tryTrim?{trim:tenQuote?.trim??false}:{})});
                  }
                  if ((!partySize && sim.training) || training) {
                    logEvent({event:'raid-training',elapsed:Date.now()-now,accepted:!!training,
                      ...(reviewPath?{reason:'qualification-odds'}:{}),...training});
                    policy.raid=trainingBattle(training,s.epoch,now);
                    if (training && (!policy.raid || [10,13,16,20].includes(training.need))) {
                      forecastAt=Math.min(forecastAt,now+110000);
                      const {epoch,formation,progress,equipped,collection}=s;
                      policy.training={epoch,formation,progress,equipped,at:now,plan:training,
                        revision:collection.revision,star:collection.starRevision};
                    }
                  }
                  if (reviewPath) {
                    logEvent({event:'qualification-odds',name:path.name,accepted:false,...qualification});
                    if (qualification?.accepted) policy.raid={...raid,qualification,
                      inputs:qualificationInputs(raid.route,snapshot),...(retryAt?{retryAt}:{})};
                    else if (!qualification) forecastAt=Math.min(forecastAt,now+60000);
                  }
                  for (const p of evaluated) {
                    const accepted=worthSolo(p);
                    logEvent({event:'solo-odds',name:p.name,best:p.best,gain:p.gain,
                      hits:p.chance.halves,samples:p.chance.samples,retryAt:p.retryAt,accepted,
                      predicted:p.predicted,median:p.chance.median,need:p.chance.need,share:p.chance.share});
                    if (accepted) target.push({...p,at:now,epoch:s.epoch,rank:s.ranks[p.id]});
                  }
                  target.sort((a,b)=>b.gain-a.gain);
                  // Keep the accepted qualification live while independently
                  // checking a rate-only use for otherwise reserved stock.
                  if (rateContender(snapshot,reviewPath,qualification,ledger)) {
                    const current=policy.raid;
                    const quote=await reviewOdds({snapshot,samples,rateReview:{path:reviewPath,qualification,ledger}});
                    if (policy.candidates!==target || policy.forecast!==damage || policy.raid!==current) return;
                    const plan=quote.training;
                    logEvent({event:'raid-rate-review',elapsed:Date.now()-now,accepted:!!plan,
                      cost:plan?.cost,expected:plan?.expected,name:plan?.picks[0]?.name,clears:quote.clears});
                    forecastAt=Math.min(forecastAt,now+60000);
                    if (plan) {
                      const {epoch,formation,progress,equipped,collection}=s;
                      policy.training={epoch,formation,progress,equipped,at:now,plan,
                        revision:collection.revision,star:collection.starRevision};
                    }
                  }
                }).catch(e=>{
                  if (reviews.signal.aborted) return;
                  if (policy.candidates===target && policy.forecast===damage) {
                    tenScout.reviewed(targets);
                    forecastAt=Math.min(forecastAt,now+60000);
                  }
                  logEvent({event:'solo-odds-discarded',reason:e.message.slice(0,100)});
                });
              }
            }
          } else if (waitSupply) {
            if (supplyWaitTick!==s.endTick) {
              supplyWaitTick=s.endTick;
              logEvent({event:'supply-wait',endTick:s.endTick,remaining:policy.lastSeal+180000-now,
                items:s.items});
            }
          } else if (!gearReview && !policy.job && now>=policy.next && (!advance?.collect ||
              dosing.allowDuringCollection(s,now,advance,policy.forecast,policy.damage) ||
              (advance.missing>=4 && !dosing.saved.study && pins.nextPiece(api,s,now)))) {
            const doseStarted=performance.now();
            const hints=currentHints(scout.report,s,now);
            if (batch) hints.unshift(batch);
            if (!batch && dosing.pick(s,now) && fs.existsSync(speedFile)) {
              try {
                const proof=JSON.parse(fs.readFileSync(speedFile,'utf8'));
                if (Array.isArray(proof?.blocks)) hints.push(proof);
              } catch { logEvent({event:'speed-batch-invalid'}); }
            }
            const before=dosing.rounds;
            const training=policy.training?.plan.base===policy.forecast ? policy.training : undefined;
            const event = await dosing.attempt(api,s,now,()=>fs.existsSync(stop),hints,training);
            if (event) logEvent({...event,elapsed:Math.round(performance.now()-doseStarted)});
            if (event?.event==='elixir-rate-recheck-skipped') {
              journal.record(s,policy,null,false,now,outcomes,queue());
              continue; // A pending equipment review may have finished during this tick.
            }
            heldTraining=event?.event==='elixir-deferred' && event.item==='crit_rate_up' &&
              event.reason==='training window';
            if (heldTraining || (event?.event==='elixir-deferred' && event.item==='speed_up')) {
              if (!heldTraining) scout.refreshIfStale(s,now);
              // A reserved rate stack or skipped speed slot can leave
              // another dose due. Never issue it from the old snapshot.
              nextDose=dosing.pick(s,now);
            }
            if (!event && !reserve && !dosing.saved.study) {
              const pin = await pins.attempt(api,s,now,()=>fs.existsSync(stop));
              if (pin) logEvent(pin);
              if (pin?.event==='pin')
                outcomes.push({...pin,action:'pin',result:pin.verified?'observed':'unconfirmed'});
              if (!pin && !s.platePlan) {
                try {
                  const choice=await stars.attempt(api,s,now,()=>fs.existsSync(stop),dosing.rounds);
                  if (choice) logEvent(choice);
                } catch (error) { logEvent({event:'collection-error',message:error.message.slice(0,120)}); }
              }
              if (!pin && api.canPlate && s.platePlan && plateTick!==s.endTick && !s.paused && !s.focused &&
                  s.view==='home' && s.mode==='normal' && s.phase==='result' && s.resultLeft>=3 &&
                  !s.invites.length && !s.fever.ready && !s.fever.running && !s.skillActive && !fs.existsSync(stop)) {
                plateTick=s.endTick;
                const result=await api.plate({plan:s.platePlan,epoch:s.epoch,endTick:s.endTick});
                if (result) logEvent({event:'plate',...s.platePlan,...result,endTick:s.endTick});
              }
            }
            if (event?.event === 'elixir') {
              policy.damage = [];
              policy.forecast = null;
              policy.candidates = [];
              forecastAt = 0;
              outcomes.push({...event,action:'elixir',result:event.verified?'observed':'unconfirmed'});
              const pairStarted=performance.now();
              const pair=await dosing.pairPower(api,s,event,before,()=>fs.existsSync(stop),training);
              if (pair) {
                logEvent({...pair,elapsed:Math.round(performance.now()-pairStarted)});
                if (pair.event==='elixir')
                  outcomes.push({...pair,action:'elixir',result:pair.verified?'observed':'unconfirmed'});
              }
            }
          }
          const idle=!req && !policy.job && !fs.existsSync(stop);
          scout.observeFormation(s,now,logEvent);
          let reviewed=false;
          if (idle && !reserve && !dosing.saved.pending && !dosing.saved.study && !advance &&
              !formations.child && !speedReview.child && performance.now()-started<300) {
            try { reviewed=!!await zenith.poll(api,s,now,logEvent,()=>fs.existsSync(stop)); }
            catch (error) { logEvent({event:'zenith-error',message:error.message.slice(0,120)}); }
          }
          if (idle && !reviewed && !gearReview && !dosing.saved.pending && !zenith.child &&
              !speedReview.child && performance.now()-started<300) {
            try { reviewed=!!await hunts.poll(api,s,now,logEvent,()=>fs.existsSync(stop),!!formations.child || rowHold,advance); }
            catch (error) { logEvent({event:'hunt-error',message:error.message.slice(0,120)}); }
          }
          const observing=observationSlot(s,dosing.saved.study);
          if (idle && !reviewed && !gearReview && !holdBoard && !advance && !placing && !dosing.saved.pending &&
              ((!reserve && !dosing.saved.study) || (observing && !dosing.pick(s,now))) &&
              !zenith.child && !speedReview.child && !batch && performance.now()-started<300) {
            try {
              reviewed=await bags.poll(api,s,now,gearTrials(trial),logEvent,()=>fs.existsSync(stop),observing);
              if (reviewed && !observing) forecastAt=0;
            } catch (error) { logEvent({event:'bag-error',message:error.message.slice(0,120)}); }
          }
          if (idle && !reviewed && !reserve && !dosing.saved.pending && !dosing.saved.study && !advance &&
              !speedReview.child && !zenith.child && !hunts.child && !gearWatch.child && !scout.child &&
              performance.now()-started<300)
            reviewed=!!await formations.apply(api,s,now,logEvent,()=>fs.existsSync(stop),trial);
          // The expensive shortlist never reserves a turn. A confirmed
          // candidate must be able to use its own reserved settlement.
          if (idle && !reviewed && (!reserve || gearReview) && !dosing.saved.pending && !advance &&
              !scout.child && !speedReview.child && (!formations.child || gearWatch.nominee || gearReview) &&
              !formations.beforeGearScan(s,now,gearWatch) &&
              !zenith.child && !batch && !holdGear && (!speedSlot.reserved || gearReview) && performance.now()-started<300) {
            try {
              reviewed=!!await gearWatch.poll(api,s,now,trial,r=>{saveTrial(r);trial=r;},
                logEvent,()=>fs.existsSync(stop),dosing.saved.study,
                !!(formations.child || formations.queue || formations.audited || formations.candidate));
            } catch (error) { logEvent({event:'gear-scan-error',message:error.message.slice(0,120)}); }
          }
          const rowSlot=idle && !reviewed && trial && !gearReview && !speedReview.child &&
            !dosing.saved.pending && !advance && canPriceSwap(s,formations.candidate,dosing.saved.study) &&
            rowCheckNeeded(trial,s,formations.candidate,now);
          const pendingRow=rowSlot && rowPrices.available(s.phase) && formations.priceReady(rowSlot,now) && rowSlot;
          const priceFirst=pendingRow && s.phase==='battle' && s.battleLeft>=8 &&
            strongSwap(swap) && strongSwap(swap.confirmation);
          if (idle && !reviewed && !priceFirst && performance.now()-started<300) {
            const screen=!gearReview && await dosing.prepare(api,s,now,()=>fs.existsSync(stop),!!batch,policy);
            if (screen) {
              logEvent(screen);
              reviewed=true;
            }
          }
          if (idle && !reviewed && performance.now()-started<500 && trial) {
            for (const t of gearTrials(trial).sort((a,b)=>a.until-b.until)) {
              if (performance.now()-started>=500) break;
              const result=await reviewRetention(t,api,s,now,()=>fs.existsSync(stop),Date.now,lastHeld.get(t.at),undefined,event=>{
                if (pendingRow===t && event.reason==='Equipment review timed out') {
                  logEvent({...event,pick:formations.candidate.time,id:t.change.unitId,slot:t.change.slot,
                    retryMs:formations.priceTimeout(t,Date.now())});
                } else logEvent(event);
              },pendingRow===t?formations.candidate:undefined,retentionRetries,rowPrices);
              if (!result) continue;
              Object.assign(t,result);
              saveTrial(trial);
              const quote=result.recheck??result.review??result.rowReview??result.rowControl;
              const event=result.rowControl?'gear-row-control':result.rowReview?'gear-row-check':result.recheck?'gear-reprice':'gear-review';
              logEvent({event,id:t.change.unitId,
                slot:t.change.slot,...quote,expires:result.recheck?quote.at+1800000:t.until});
              reviewed=true;
              break;
            }
          }
          const speedRate=supply?.items.speed_up.rate;
          const batchSlot=idle && !gearWatch.review && (!batch || speedReview.canExpand(s,batch,speedRate)) &&
            !speedSlot.wait && api.canDose && !dosing.saved.pending && !placing;
          const confirming=batchSlot && !batch && !speedReview.child && !priority && !advance &&
            !gearReview && !gearWatch.review && now+15000>=speedReview.next &&
            formations.deferRepeat(s,now,speedReview.repeatHint,logEvent);
          const batchDue=batchSlot && !confirming && speedReview.reserve(s,now);
          const prePause=batchSlot && !confirming && formations.child && !formations.finished && !advance &&
            !reviewed && !scout.child && !gearWatch.child && performance.now()-started<350 &&
            speedReview.preparePause(s,now);
          if (batchDue && scout.child) await scout.yieldForBatch(s,logEvent);
          const auditOpening=(batchDue || speedSlot.reserved) && idle && !reviewed && !priority &&
            !dosing.saved.pending && !placing && !advance && !gearReview && !gearWatch.child &&
            !scout.child && !speedReview.child && !zenith.child && !hunts.child &&
            performance.now()-started<350 && formations.auditOpening(s,now);
          const wantsSpeed=batchDue && !scout.child && !auditOpening;
          const yielding=wantsSpeed || speedReview.child || gearWatch.review || prePause;
          const canYield=!yielding && idle && api.canDose && !advance && !placing && !gearReview &&
            formations.child && !formations.finished && !formations.jointConfirmation(s,now);
          const retry=canYield && dosing.powerRetryWindow(s,now);
          const pair=canYield && !retry && dosing.powerPairWindow(s,now,formations.hold && nextDose);
          const available=formations.reserveSpeed(!!(yielding || retry || pair),
            retry || pair ? event=>logEvent({...event,endTick:s.endTick,
              ...(retry?{powerRetry:retry}:{powerPair:pair})}) : logEvent,!!prePause);
          if (wantsSpeed && available && !reviewed && performance.now()-started<350) {
            const launched=await speedReview.start(api,s,now,logEvent,speedRate,()=>fs.existsSync(stop),batch);
            if (launched && priority) {
              speedReview.boardStart=speedReview.started;
              logEvent({event:'speed-audit-priority',endTick:s.endTick,stock:s.items.speed_up});
            } else if (launched && waitingPin) logEvent({event:'speed-audit-overlap',endTick:s.endTick,
              observations:dosing.saved.study.after.length,stock:s.items.speed_up});
          }
          // A slow forecast or missed capture is not a free slot for a
          // longer job. Re-read the clocks before starting any other scan.
          reviewed=reviewed || wantsSpeed || !!gearWatch.review || performance.now()-started>=350;
          await formations.poll(api,s,now,logEvent,idle && !reviewed && !gearWatch.child &&
            !scout.child && !speedReview.child && (!speedSlot.reserved || auditOpening));
          if (idle && !reviewed && !speedSlot.reserved && !speedReview.child && !batch && speedWindow(s,dosing,now) && !formations.deferSpeed(s,now,trial) && !placing)
            await scout.start(api,s,now,logEvent);
          if (idle && !reviewed && s.phase==='battle' && !dosing.saved.study && !dosing.saved.pending &&
              !batch && !placing && !s.platePlan && !gearReview && !speedSlot.reserved && !speedReview.child &&
              !scout.child && !zenith.child && !hunts.child && !gearWatch.child && performance.now()-started<300) {
            try {
              const hold=await stars.attempt(api,s,now,()=>fs.existsSync(stop),dosing.rounds,{holdOnly:true});
              if (hold) logEvent(hold);
            } catch (error) { logEvent({event:'collection-error',message:error.message.slice(0,120)}); }
          }
          journal.record(s, policy, req, success, now, outcomes,queue());
          healthy();
          const untilMinute=minuteWake?.tick===s.endTick && minuteWake?.at===forecastAt && now<forecastAt ?
            forecastAt-Date.now() : undefined;
          const delay=pollDelay(publicState,performance.now()-started,!!policy.job,nextDose,heldTraining,untilMinute);
          if (wantsSpeed && !available) await formations.waitForSpeed(delay);
          else await sleep(delay);
        }
      } finally {
        reviews.abort();
        policy.job = null;
        speedReview.close();
        scout.close();
        tenScout.close();
        gearWatch.close();
        hunts.close();
        zenith.close();
        formations.close();
        lights.close();
        projection.close();
      }
    });
  } finally {
    logEvent({ event: 'stopped' });
    journal.stop();
  }
}

if (mode === 'stop') {
  if (running(local) || supervising(local)) fs.writeFileSync(stop, '');
  console.log('Stop requested. Game left open.');
} else if (mode === 'drain') {
  await requestMaintenance(local,process.argv[3]==='--reload');
  await waitForMonitor(local);
} else if (mode==='watch') {
  // Keep periodic disk audits off the game loop. A busy file must not
  // terminate supervision or count as a successful milestone.
  const audit=setInterval(()=>{
    try { recordHealth(); }
    catch (error) { console.error('Health audit deferred',error.code || error.name); }
  },60000);
  try { await watchPilot(local,profile,import.meta.filename,logEvent,{reload:process.argv[3]==='--reload'}); }
  finally { clearInterval(audit); }
} else if (mode==='managed') {
  try { await managedPilot(local,profile,run); }
  catch (err) {
    console.error(err);
    process.exitCode=70;
  }
} else if (mode === 'run') await withPilotLock(local,profile,run);
else if (mode === 'status') {
  const { cdp, pid, port } = await attach();
  try {
    const api = await bind(cdp);
    const state = publicStatus(await api.read());
    console.log(JSON.stringify({ running: running(local) || supervising(local), supervised:supervising(local), pid, port, ...state }, null, 2));
  } finally { cdp.close(); }
} else throw new Error('Use status, watch, run, drain or stop');
