import {lightOnce,affordable,lightWindow} from './asterism.mjs';
import {takeWell,wellPlan} from './elixir-well.mjs';
import {raidFitReady} from './qualification-gear.mjs';
import {zenithRoll} from './zenith-odds.mjs';
import {bagPlan,bagStep,bagWindow} from './bag-plan.mjs';
import { worthPack } from './rewards.mjs';
import { combatCounts } from './combat-counts.mjs';
import { slotImpact,stickerFloor } from './board-layout.mjs';
import { confirmedPowerBatch } from './power-batch.mjs';
import { confirmedRateBatch } from './rate-batch.mjs';
import { matchesSpeedProof,speedAuditFailure,speedBatchReady } from './speed-batch.mjs';
import {tenTrainingDose} from './ten-dose.mjs';
import { verifiedTraining,confirmTrainingDose } from './training-dose.mjs';
import { freeAdmissionReady,raidPath,trainingReady,soloPhaseReady,soloRoster } from './raid-plan.mjs';
import { worthSolo } from './solo-chance.mjs';
import { battleSeal,firstClear } from './seals.mjs';

// Sent to the game renderer via Runtime.callFunctionOn. State is read only.
// Keep a single focus observer per page, including across controller restarts.
export function observe(state, invitations, joinLevel, modalOpen, challenge, unlocked,
  estimateDps, getBaseStats, getRowBonuses, performSwap,
  soloReach, satelliteProgress, satelliteAngel, startSoloBattle, useElixir, calculateStats,
  placePin, boardChanged, saveBoard, pinBonuses, placeNewRecruit, isRecruitReady, isInvitable,
  bulk, closeBulk, wearPlan, startChallenge, hangPlate, roomChanged, saveRoom, plateGrowth,
  formationEstimator, impact=slotImpact, rateCheck=confirmedRateBatch,chanceCheck=worthSolo,
  speedCheck=matchesSpeedProof,frameFailure=speedAuditFailure,speedReady=speedBatchReady,
  allowedSeal=battleSeal,advanceSeal=firstClear,powerCheck=confirmedPowerBatch,readCounts=combatCounts,history=null,packCheck=worthPack,slotFloor=stickerFloor,nativeHuntLimit,nativeHuntIds,planRaid=raidPath,claimRecruit,refreshRecruit,canTrain=trainingReady,verifyTraining=verifiedTraining,confirmTraining=confirmTrainingDose,phaseReady=soloPhaseReady,tenRequest=tenTrainingDose,nativeBagSpace,
  rates,chance,targetMultiplier,readRoll=zenithRoll,soloPool=soloRoster,raidFit=raidFitReady,asterismView,canAdmit=freeAdmissionReady) {
  const key = Symbol.for('kawaiipedia.background.guard.v1');
  if (!window[key]) {
    const lock = window[key] = { focused: null, epoch: 0, idleAt: performance.now() + 2500 };
    const yieldControl = () => {
      lock.epoch++;
      lock.idleAt = performance.now() + 12000;
    };
    window.addEventListener('focus', yieldControl);
    window.addEventListener('blur', yieldControl);
    window.gameApi.onWindowState(({ focused, mini }) => {
      if (lock.focused !== null && (focused !== lock.focused || mini !== lock.mini)) yieldControl();
      Object.assign(lock, { focused, mini });
    });
  }
  const lock = window[key];
  // The ticket belongs to this renderer, not the controlling connection.
  // Its lifetime ends before any attempted native inventory mutation.
  const newTicket=()=>globalThis.crypto?.randomUUID?.();
  lock.doseTicket??=newTicket();
  const element = selector => document.querySelector(selector);
  const shown = el => !!el?.checkVisibility() && !el.closest('[inert],[aria-hidden="true"]');
  const available = el => shown(el) && !el.disabled && el.ariaDisabled !== 'true';
  const bestPanel = () => element('#equipment-inventory .bgs[role="dialog"]');
  function bestSelection() {
    const panel=bestPanel();
    if (!shown(panel)) return;
    // Recommendation rows are appended in batches. The native tally already
    // counts rows not yet in the DOM, and excludes signature-item decisions.
    const rows=panel.querySelectorAll('button.bgs-row');
    const tally=panel.querySelector('.bgs-list .bgs-list-head span b')?.textContent?.trim()
      .match(/^(\d+)\s*\/\s*(\d+)$/);
    if (tally && Number(tally[2])>rows.length) return null;
    if (!tally || Number(tally[2])!==rows.length) return [];
    for (const pick of panel.querySelectorAll('.bgs-pick')) {
      if (pick.querySelector('.is-keep')?.getAttribute('aria-checked')!=='true' ||
          pick.querySelector('.is-swap')?.getAttribute('aria-checked')!=='false') return [];
    }
    const ids=[];
    for (const row of rows) {
      const checked=row.getAttribute('aria-checked'), id=row.dataset.unit;
      if (!['true','false'].includes(checked) || !Object.hasOwn(state.units,id) ||
          !Number.isInteger(state.units[id]?.constellation) || state.units[id].constellation<0) return [];
      if (checked==='true') ids.push(id);
    }
    return ids.length===Number(tally[1]) ? ids : [];
  }
  function omitBestOwners(owners,ids,epoch) {
    const panel=bestPanel();
    const rest=ids.filter(id=>!owners.has(id));
    if (!rest.length || rest.length===ids.length) return false;
    for (const row of panel.querySelectorAll('button.bgs-row')) {
      if (!owners.has(row.dataset.unit) || row.getAttribute('aria-checked')!=='true') continue;
      if (epoch!==lock.epoch || blocked() || panel!==bestPanel() || screen()!=='bulk' ||
          !available(row)) return false;
      row.click();
      if (row.getAttribute('aria-checked')!=='false') return false;
    }
    const selected=bestSelection();
    return epoch===lock.epoch && !blocked() && panel===bestPanel() && screen()==='bulk' &&
      state.battleMode==='normal' && selected?.length===rest.length &&
      rest.every((id,i)=>id===selected[i] && state.units[id].constellation>0);
  }
  // The invitation class is added on the next animation frame. Its
  // hidden flag, like the equipment root's aria-hidden flag, is synchronous.
  function markMenu(type,epoch) {
    lock.menu?.clear();
    const selector=type==='gear'?'#equipment-inventory':'.invite-screen';
    const root=element(selector);
    const visible=()=>type==='gear'?root.getAttribute('aria-hidden')==='false':root.hidden===false;
    if (!root || typeof MutationObserver!=='function' || !visible() || epoch!==lock.epoch || blocked()) return;
    const clear=()=>{
      observer.disconnect();
      if (lock.menu?.observer===observer) delete lock.menu;
    };
    const observer=new MutationObserver(clear);
    observer.observe(root,{attributes:true,attributeFilter:[type==='gear'?'aria-hidden':'hidden']});
    lock.menu={type,root,selector,epoch,at:Date.now(),visible,observer,clear};
  }
  function menuOwner(view) {
    const tag=lock.menu;
    if (!tag) return;
    const {type,epoch,at}=tag;
    if (tag.observer.takeRecords().length || epoch!==lock.epoch || document.hasFocus() ||
        !tag.visible() || element(tag.selector)!==tag.root || Date.now()<at || Date.now()-at>=90000) {
      tag.clear();
      return;
    }
    if (!blocked() && (view===type || (type==='gear' && view==='bulk'))) return {type,epoch,at};
  }
  function markSelector() {
    const dialog=element('#challenge-dialog[open]');
    if (!dialog?.open || !state.challengeSelecting || typeof MutationObserver!=='function') return;
    lock.selector?.clear();
    const clear=()=>{
      observer.disconnect();
      if (lock.selector?.observer===observer) delete lock.selector;
    };
    const observer=new MutationObserver(clear);
    observer.observe(dialog,{attributes:true,attributeFilter:['open']});
    lock.selector={dialog,observer,clear,clock:state.damageClockSeconds,left:state.resultTimer};
  }
  function ownsSelector() {
    const tag=lock.selector;
    if (!tag) return false;
    if (tag.dialog!==element('#challenge-dialog[open]') || !tag.dialog.open || !state.challengeSelecting ||
        tag.observer.takeRecords().length || state.damageClockSeconds!==tag.clock || state.resultTimer!==tag.left) {
      tag.clear();
      return false;
    }
    return true;
  }
  const blocked = () => document.hasFocus() || lock.focused !== false || lock.mini ||
    performance.now() < lock.idleAt || !window.battleStageReady || !state.starterSelectionDone ||
    state.isResultPaused || state.endingOpen || !!state.endingState.pendingVictory;

  function screen() {
    if (shown(element('#se-settings-overlay.is-open'))) return 'other';
    const dialogs = [...document.querySelectorAll('dialog[open], [role="dialog"], [aria-modal="true"]')]
      .filter(shown);
    if (shown(element('#equipment-inventory.is-open'))) {
      if (dialogs.some(d => !d.closest('#equipment-inventory'))) return 'other';
      const panel=bestPanel();
      if (shown(panel)) return dialogs.includes(panel) &&
        dialogs.every(d=>d===panel || d.classList.contains('eq-screen')) ? 'bulk' : 'other';
      if (shown(element('#eq-bulk-title')) && shown(element('#equipment-inventory .eq-total'))) return 'bulk';
      return dialogs.length === 1 && dialogs[0].classList.contains('eq-screen') ? 'gear' : 'other';
    }
    if (dialogs.length > 1) return 'other';
    if (shown(element('#offline-star-chart.is-open'))) return 'welcome';
    if (shown(element('.invite-screen.is-open'))) return 'invite';
    if (shown(element('#challenge-dialog[open]'))) return 'seals';
    if (dialogs.length || modalOpen() || state.challengeSelecting) return 'other';
    return 'home';
  }
  // Round before taking the ceiling as in the native permanent item room.
  const rateLimit=u=>Math.max(0,Math.ceil(Number(((100-(Number(u.baseCritRate)||0))*50).toFixed(6))));
  // Measure the permanent loadout without temporary buffs. Reaching
  // 100% alone is insufficient: overflow can still raise the multiplier.
  // Find the first whole dose that matches both stats at the native cap.
  const inherited=(list,expected)=>Array.isArray(list) && list.length===expected.length &&
    expected.every(([item,count],i)=>list[i]?.itemId===item && list[i].count===count);
  function rateRoom(u,capOnly=false,stock=state.itemInventory?.crit_rate_up,solo=false) {
    if (!getBaseStats || !calculateStats || !u.permanentItemUses) return;
    const used=u.permanentItemUses.crit_rate_up || 0;
    const maximum=rateLimit(u)-used;
    if (maximum<=0) return 0;
    // Solo qualification has no party row or shared relic/achievement
    // bonuses. Equipment, stars and pins still affect the useful limit.
    const row=solo?{}:u.rowElementBonus?.multipliers || {};
    const at=n=>calculateStats(getBaseStats({...u,permanentItemUses:{...u.permanentItemUses,
      crit_rate_up:used+n}}),u.equipmentCombat || {},{},row,[],
      solo?{}:u.relicBonuses,u.starMultiplier,solo?{}:u.achievementBonuses,u.pinBonuses,u.lightBonuses);
    const current=capOnly && at(0);
    if (capOnly && current.critRate!==100) return;
    const top=at(maximum);
    if (top.critRate!==100 || !Number.isFinite(top.critMult)) return;
    if (capOnly) return current.critMult===top.critMult ? 0 : undefined;
    const done=n=>{
      const stats=at(n);
      return stats.critRate===top.critRate && stats.critMult===top.critMult;
    };
    let low=0,high=Math.min(maximum,stock);
    if (!high || !done(high-1)) return maximum;
    while (low<high) {
      const mid=Math.floor((low+high)/2);
      if (done(mid)) high=mid;
      else low=mid+1;
    }
    return low;
  }
  function critMarginal(u,amount=1) {
    if (!calculateStats || !getBaseStats || !u.permanentItemUses) return;
    const base = getBaseStats(u);
    if (base.critRate >= 100) return 0;
    const uses = {...u.permanentItemUses,crit_rate_up:(u.permanentItemUses.crit_rate_up || 0)+amount};
    const changed = getBaseStats({...u,permanentItemUses:uses});
    // The favorite damage multiplier cancels in the critical expectation ratio.
    const expectation = stats => {
      const {critRate,critMult} = calculateStats(stats,u.equipmentCombat || {},{},
        u.rowElementBonus?.multipliers || {},u.activeBuffs || [],u.relicBonuses,
        u.starMultiplier,u.achievementBonuses,u.pinBonuses,u.lightBonuses);
      return 1 + critRate * (critMult-1) / 100;
    };
    const delta = expectation(changed)/expectation(base) - 1;
    if (Number.isFinite(delta)) return Math.max(0,delta);
  }
  function rateCurve(u,damage,total,refill,split) {
    const stock=state.itemInventory?.crit_rate_up??0;
    // Split trials can use a wider pool at settlement without increasing
    // the number of in-battle samples or expanding the carry curves.
    const floor=split ? .000001 : .005;
    if (!(total>0 && damage>=total*floor && Number.isSafeInteger(stock) && stock>=0) || !getBaseStats) return;
    // Sample the next doubling tier on the dominant unit before more drops
    // arrive. Only hypothetical stat copies use this horizon. The live panel
    // and final receipt still require the actual, unchanged inventory.
    const dominant=damage>=total*.9;
    if (!dominant && stock<4) return;
    // An entire small stack may arrive at settlement. Reuse each of the
    // first 48 integer prices across all exact amounts and their segments.
    const horizon=dominant ? stock>=48 ? stock*2 : 48 : stock;
    const limit=Math.min(horizon,Math.floor((100-getBaseStats(u).critRate)*50+1e-7),5000);
    // Keep exact, non-standard stacks separate from the doubling series.
    const measured=new Map();
    const price=n=>{
      if (!measured.has(n)) measured.set(n,critMarginal(u,n));
      return measured.get(n);
    };
    const tails=[];
    // At larger stocks retain one minute of high-rate arrivals as exact
    // trials too. Standard tiers always need their own full evidence.
    const last=Math.min(limit,stock>=48?stock+48:47);
    // Even when stock is higher, measure the final usable dose on all
    // windows. An amount below the inventory needs independent cap proof.
    const add=n=>{
      if (n%12===0 && (n<=48 || [48,60,72,84].some(k=>Number.isInteger(Math.log2(n/k))))) return;
      const step=Math.floor(n/4);
      tails.push({amount:n,values:[step,2*step,n].map(price)});
    };
    if (dominant) {
      for (let n=Math.max(4,Math.min(stock,limit));n<=last;n++) add(n);
      if (refill && refill.epoch===lock.epoch && Number.isSafeInteger(refill.amount) &&
          refill.amount>48 && stock+refill.amount<=limit) add(stock+refill.amount);
    }
    if (limit<12) return tails.length?{tails}:undefined;
    const sizes=[3,6,12];
    if (damage>=total*0.8) for (let n=24;n<=limit;n*=2) sizes.push(n);
    else if (split) for (let n=24;n<=Math.min(limit,1536);n*=2) sizes.push(n);
    const primary=sizes.map(price);
    // Quote the exact inventory separately from the doubling tiers.
    const stack=split && state.battlePhase==='result' && stock<=1536 && stock<=limit && stock>=12 &&
      !sizes.includes(stock) ? {amount:stock,gain:price(stock)} : undefined;
    if (damage<total*.8 || limit<36) return stack ? {primary,tails,stack} : tails.length?{primary,tails}:primary;
    const series=start=>{
      const values=[];
      for (let n=start;n<=limit;n*=2) values.push(price(n));
      return values;
    };
    const result={primary,midpoints:series(9),...(tails.length?{tails}:{}),...(stack?{stack}:{})};
    // For a 48 -> 96 gap, measure 60 and 84 with their halves and quarters.
    if (damage>=total*.9 && limit>=60) result.lower=series(15);
    if (damage>=total*.9 && limit>=84) result.upper=series(21);
    return result;
  }
  // Quote the exact useful remainder on the leading near-cap units,
  // including same-size prices on their rivals. No live units are changed.
  function rateEdges(rooms,damageOf) {
    const stock=state.itemInventory?.crit_rate_up;
    if (!rooms || !(stock>=48)) return;
    const ids=Object.keys(rooms).filter(id=>rooms[id].room>=12);
    if (ids.length<3) return;
    const sizes=new Set();
    for (const id of ids.sort((a,b)=>damageOf(b)-damageOf(a))) {
      const amount=rooms[id].room;
      if (!Number.isSafeInteger(amount) || amount>=stock || amount>=1536 ||
          [48,96,192,384,768].includes(amount)) continue;
      sizes.add(amount);
      if (sizes.size===4) break;
    }
    const quotes={};
    for (const n of sizes) {
      const eligible=ids.filter(id=>rooms[id].room>=n);
      if (eligible.length>=3)
        quotes[n]=Object.fromEntries(eligible.map(id=>[id,critMarginal(state.units[id],n)]));
    }
    return quotes;
  }
  function progress(owned,prior={}) {
    // Automatic level-ups are tracked per recipient, separately from changes to the whole build.
    const earned=state.achievements?.earned || {};
    // Inventory and freshness also advance pinboard.revision. Only mounted
    // pieces feed combat. Keep the raw revision in collection() for writes.
    const board=state.pinboard;
    const mounted=Array.isArray(board?.placed) ?
      JSON.stringify(board.placed.map(p=>[p.id,p.board,p.unitId,p.kind || 'pin'])) : board?.revision;
    const lights=state.asterism?.units;
    return [...(lights && Object.keys(lights).length?[JSON.stringify(lights)]:[]),Object.keys(state.zenith?.units||{}).join(','),prior.relic??state.relics?.revision,prior.star??state.stars?.revision,mounted,
      prior.sacrament??state.sacraments?.revision,Object.keys(earned).filter(id=>earned[id] && id!==prior.milestone).sort().join(','),...owned.map(u=>
      [u.id,state.satellite?.byUnit?.[u.id]?.equipped || 0,
        ...Object.values(u.permanentItemUses || {})].join('/'))].join('|');
  }
  function platePlan() {
    const room=state.room;
    const wall=room?.wall;
    if (!Array.isArray(wall) || wall.length!==7 || !Number.isInteger(room.revision)) return null;
    const fresh=Object.keys(room.fresh?.plates || {}).filter(id=>room.fresh.plates[id] && room.plates?.[id] &&
      state.units[id]?.constellation>0 && !wall.includes(id));
    if (!fresh.length) return null;
    // Leave the featured spot for the player's own favorite. Opening the
    // room clears freshness, so a manually removed plate stays off the wall.
    const centre=wall[0]===null && fresh.includes(state.favoriteUnitId);
    const slot=centre ? 0 : wall.findIndex((id,i)=>i>0 && id===null);
    if (slot<0) return null;
    const id=centre ? state.favoriteUnitId : fresh[0];
    return {id,name:state.units[id].name,slot,revision:room.revision};
  }
  function collection() {
    const p = state.pinboard;
    if (!p?.boards || !p.placed) return null;
    const targets = nativeHuntIds?.(state) ?? [state.equipment.targetUnitId,...(state.equipment.extraTargetUnitIds || [])].filter(Boolean);
    const t = state.collectionSearch?.target;
    const search = t ? {
      id:t.unitId, name:state.units[t.unitId]?.name, kind:t.kind,
      wins:state.collectionSearch.progress?.[t.kind+':'+t.unitId] || 0
    } : null;
    const free = [];
    const mounted = {};
    const boards = p.boards.map(board=>({board,pin:30,sticker:10}));
    for (const kind of ['pin','sticker']) {
      const left = {...(kind==='pin'?p.pins:p.stickers)};
      for (const entry of p.placed) {
        if ((entry.kind || 'pin') !== kind) continue;
        left[entry.unitId]--;
        const key=kind+'/'+entry.unitId;
        mounted[key]=(mounted[key] || 0)+1;
        const b = boards.find(x=>x.board===entry.board);
        if (b) b[kind]--;
      }
      for (const [id,count] of Object.entries(left))
        if (count > 0) free.push({id,name:state.units[id]?.name,kind,count,recruited:state.units[id]?.constellation>0,
          fresh:!!(kind==='pin'?p.fresh:p.freshStickers)?.[id]});
    }
    for (const b of boards) b.placed=p.placed.filter(n=>n.board===b.board)
      .map(({id,x,y,r,kind,unitId})=>({id,x,y,r,kind:kind || 'pin',name:state.units[unitId]?.name,
        recruited:state.units[unitId]?.constellation>0}));
    const copies=Object.fromEntries(targets.map(id=>[id,{
      ...Object.fromEntries(['star','relic','sacrament'].map(k=>[k,state[k+'s']?.byUnit?.[id]?.count || 0])),
      pin:p.pins?.[id] || 0,sticker:p.stickers?.[id] || 0,
      ...Object.fromEntries(['cd','plate','lamp'].map(k=>[k,Number(!!state.room?.[k+'s']?.[id])]))
    }]));
    // Use the same live functions as the equipment inventory counter.
    const huntLimit=nativeHuntLimit?.(state);
    const q6Jewels=targets.filter(id=>{
      const o=state.equipment.byUnit?.[id];
      const high=i=>i.slot==='jewel' && i.quality>=6;
      return o?.items?.some(high) || o?.inbox?.some(high);
    });
    const tracked=[...new Set([state.stars?.selectedUnitId,...targets].filter(Boolean))];
    const bags=nativeBagSpace ? Object.fromEntries(tracked.filter(id=>state.equipment.byUnit[id])
      .map(id=>[id,{free:nativeBagSpace(state.equipment,id),suspended:state.equipment.byUnit[id].suspended}])) : undefined;
    return {search,huntIds:targets,huntLimit,q6Jewels,copies,bags,free,boards,mounted,revision:p.revision,nextId:p.nextId,hunt:targets.map(id=>state.units[id]?.name),
      star:state.units[state.stars?.selectedUnitId]?.name || null,
      starId:state.stars?.selectedUnitId || null,starRevision:state.stars?.revision,
      starCount:state.stars?.byUnit?.[state.stars?.selectedUnitId]?.count,
      skillOpen:!!state.challengeProgress.stages[45]?.cleared};
  }
  function favoriteClocks() {
    const rates=new Map();
    if (state.favoriteUnitId) rates.set(state.favoriteUnitId,1);
    for (const {id,rate} of plateGrowth(state))
      if (Number.isFinite(rate) && rate>0) rates.set(id,(rates.get(id)??0)+rate);
    const clocks=[];
    for (const [id,rate] of rates) {
      const unit=state.units[id],remainder=unit?.favoriteSecondsRemainder;
      if (unit?.constellation>0 && Number.isSafeInteger(unit.favoriteSeconds) &&
          Number.isFinite(remainder) && remainder>=0 && remainder<60)
        clocks.push({id,rate,remainder,seconds:unit.favoriteSeconds});
    }
    return clocks;
  }
  function combatSnapshot(includeGear=false,projectOpening=false) {
    if (blocked() || screen()!=='home' || state.battleMode !== 'normal' || state.fever.battles || state.battleFever ||
        state.skillRun || !getBaseStats || !getRowBonuses) return null;
    const data=copyCombat(state,includeGear);
    // Detached gear preparation only. An actual battle must still
    // reproduce the entire input, including every favorite minute.
    const left=state.resultTimer;
    if (projectOpening && includeGear && plateGrowth && state.battlePhase==='result' &&
        Number.isFinite(left) && left>0 && left<=10) {
      const openingTimes={};
      for (const {id,rate,remainder,seconds} of favoriteClocks()) {
        const minutes=Math.floor((remainder+left*rate)/60);
        if (minutes>0) openingTimes[id]=seconds+minutes*60;
      }
      data.openingTimes=openingTimes;
    }
    return data;
  }
  // Ask the live row calculator about each color both with and without
  // light. Only synthetic cells are passed in. No unit changes position.
  function rowRules() {
    const colors=['fire','water','wind','dark'];
    const cells=Array.from({length:40},(_,position)=>{
      const row=Math.floor(position/5);
      return {position,element:row%2 && position%5===4?'light':colors[Math.floor(row/2)]};
    });
    const board=new Map(cells.map(u=>[u.position,u]));
    board.elements=new Map(cells.map(u=>[u,u.element]));
    const bonuses=getRowBonuses(cells,board);
    if (bonuses?.size!==8) return;
    const rules={};
    for (let i=0;i<8;i++) {
      const color=colors[Math.floor(i/2)],bonus=bonuses.get(i);
      if (bonus?.element!==color || !bonus.multipliers) return;
      rules[color+(i%2?'+':'')]={multipliers:{...bonus.multipliers}};
    }
    return rules;
  }
  function copyCombat(source,includeGear=false) {
    const owned = Object.values(source.units).filter(u=>u.constellation>0);
    const rows = [...getRowBonuses(owned,new Map(owned.map(u=>[u.position,u])))]
      .map(([index,bonus])=>[index,{multipliers:bonus.multipliers}]);
    const units = {}, stats = {}, byUnit = {};
    const pool=includeGear ? {} : undefined;
    for (const u of owned) {
      const keys = ['id','name','position','element','elementOptions','trait','rare','constellation','baseAttack','baseSpeed',
        'baseCritRate','baseCritMult','permanentItemUses','feverDamage','nearbyElements','signatureKin','favoriteSeconds'];
      units[u.id] = Object.fromEntries(keys.map(k=>[k,u[k]]));
      stats[u.id] = getBaseStats(u);
      const owner = source.equipment.byUnit[u.id];
      if (owner) byUnit[u.id] = {equipped:owner.equipped,
        items:owner.items.filter(i=>i.instanceId===owner.equipped[i.slot])};
      if (owner && pool) {
        const alternatives=[...owner.items,...(owner.inbox??[]).filter(i=>i.quality===6)];
        pool[u.id]=alternatives.filter(i=>eligibleGear({
          unitId:u.id,slot:i.slot,from:owner.equipped[i.slot],to:i.instanceId
        }));
      }
    }
    const {relics,sacraments,stars,pinboard,satellite,achievements,itemInventory,asterism} = source;
    return { rows,rowRules:rowRules(),stats,pool,world:{units,equipment:{byUnit},relics,sacraments,stars,pinboard,satellite,
      ...(asterism?.units?{asterism:{units:asterism.units}}:{}),
      achievements:{earned:achievements.earned},room:{lamps:source.room.lamps},itemInventory} };
  }
  // Snapshot a single settlement for separate native power trials.
  // Only the base-stat callback differs between variants.
  function powerInputs({epoch,endTick,favoriteTimes,plans,stock,target=stock}) {
    const speed=plans?.length===1 && plans[0]?.item==='speed_up' &&
      plans[0].amount===stock && stock>=20;
    const rate=Array.isArray(plans) && plans.length===3 && target===stock &&
      ([48,96,192,384,768,1536].includes(plans[0]?.amount) ||
        (stock>=12 && stock<=1536 && plans[0]?.amount===stock) ||
        (Number.isSafeInteger(plans[0]?.amount) && plans[0].amount>=12 && plans[0].amount<1536 &&
          plans[0].toRoom===plans[0].amount && stock>plans[0].amount)) && stock>=plans[0].amount &&
      plans.every(p=>p?.item==='crit_rate_up' && p.amount===plans[0].amount) &&
      new Set(plans.map(p=>p.id)).size===3;
    const remainder=Array.isArray(plans) && plans.length===3 && target===stock && [2,3].includes(stock) &&
      ['attack_up','crit_mult_up'].includes(plans[0]?.item) &&
      plans.every(p=>p?.id && p.item===plans[0].item && p.amount===stock) &&
      new Set(plans.map(p=>p.id)).size===3;
    if (!Array.isArray(plans) || (!rate && !speed && !remainder && ![4,5].includes(plans.length)) ||
        !favoriteTimes || !Number.isSafeInteger(stock) || (!remainder && stock<4) || (speed && stock>192)) return;
    // A shrinking well queue can price a partial batch. Only the
    // quarter steps use target. The inventory must still equal stock.
    if (target!==stock && !(!speed && Number.isSafeInteger(target) &&
        target>=Math.max(48,stock/2) && target<stock && target%12===0)) return;
    const quarters=!remainder && !speed && !rate && (stock<24 || stock>192 || target<stock);
    if (quarters) {
      const step=Math.floor(target/4);
      const doses=[3,3,3,...[step,2*step].filter(n=>n!==3)];
      if (plans.length!==doses.length || new Set(plans.slice(0,3).map(p=>p.id)).size!==3 ||
          plans.some((p,i)=>p.amount!==doses[i] || (i>=3 && p.id!==plans[0].id))) return;
    }
    const s=snapshot();
    if (s.paused || s.focused || s.epoch!==epoch || s.endTick!==endTick ||
        s.phase!=='result' || s.resultLeft<3 || s.fever.ready || s.invites.length) return;
    const snapshotData=combatSnapshot();
    if (!snapshotData) return;
    const variants=[];
    for (const {id,item,amount} of plans) {
      if (!Object.hasOwn(snapshotData.stats,id) || (!speed && !rate && !['attack_up','crit_mult_up'].includes(item)) ||
          item!==plans[0].item || stock!==state.itemInventory[item] ||
          (!rate && !quarters && stock>=24 && amount!==3 && amount!==Math.floor(stock/2) && amount!==stock)) return;
      const u=state.units[id],used=u.permanentItemUses?.[item]??0;
      if (!Number.isSafeInteger(used) || used<0 || !Number.isSafeInteger(used+amount)) return;
      if (rate && (!(used+amount<=rateLimit(u)) ||
          (id===plans[0].id && plans[0].toRoom!=null && rateRoom(u)!==amount))) return;
      const base=getBaseStats({...u,permanentItemUses:{...u.permanentItemUses,[item]:used+amount}});
      variants.push({id,item,amount,base});
    }
    for (const u of Object.values(snapshotData.world.units)) {
      const seconds=favoriteTimes[u.id]??0;
      if (!Number.isFinite(seconds) || seconds<0 || !(seconds<=(u.favoriteSeconds??0))) return;
      u.favoriteSeconds=seconds;
    }
    return {snapshot:snapshotData,variants,remaining:s.resultLeft};
  }
  function carrySnapshot() {
    if (blocked() || screen()!=='home' || state.battlePhase!=='result') return null;
    const snapshot=combatSnapshot();
    if (!snapshot) return null;
    const dynamic={};
    const keys=['atkGauge','traitReadyAtMs','abilityUntilMs','abilitySinceMs','equipmentRally',
      'equipmentEchoes','equipmentRecentAttacks','signatureState','signatureCasts','abilityWoken',
      'traitPotencyBonus','satelliteDamage','waveDue','waveMarks'];
    const combatBuff=({sourceFileUrl,...buff})=>buff;
    for (const id of Object.keys(snapshot.world.units)) {
      const u=state.units[id];
      dynamic[id]=Object.fromEntries(keys.map(k=>[k,u[k]]));
      dynamic[id].activeBuffs=(u.activeBuffs || []).map(combatBuff);
      // Signature echoes and tails already scheduled at settlement land
      // on later combat ticks. Keep the native queue separate from active buffs.
      if (u.comingBuffs?.length)
        dynamic[id].comingBuffs=u.comingBuffs.map(({at,buff})=>({at,buff:combatBuff(buff)}));
    }
    return {snapshot,dynamic,clock:state.traitClockMs,time:Date.now(),
      epoch:lock.epoch,
      endTick:Math.round(Math.round(state.damageClockSeconds*60)/6),
      last:Math.round(state.lastBattleDamage?.total || 0)};
  }
  function sameClock({clock,epoch}) {
    return !blocked() && screen()==='home' && state.battlePhase==='result' && state.battleMode==='normal' &&
      !state.battleFever && !state.fever.battles && state.traitClockMs===clock && epoch===lock.epoch;
  }
  // Angels earn their own recruitment mana on a cleared rematch.
  // Never use this handler for letter candidates or a locked tier.
  function readyAngel() {
    const best=state.satellite?.raid?.best;
    if (!claimRecruit || !isRecruitReady || !satelliteAngel ||
        !Number.isSafeInteger(best) || best<1 || best>10) return;
    for (let tier=1;tier<=best;tier++) {
      const angel=satelliteAngel(10+tier);
      if (angel?.rematch!==true || angel.order!==10+tier || !angel.unitId) return;
      const u=state.units[angel.unitId];
      if (u?.id===angel.unitId && u.constellation===0 && isRecruitReady(u) &&
          Number.isSafeInteger(u.position) && u.position>=0)
        return {id:u.id,name:u.name,position:u.position,tier,best};
    }
  }
  function snapshot(refill) {
    const view = screen();
    const rows = invitations();
    const unlock=rows.find(r=>r.unlock);
    const share=unlock?.unlock.share;
    const gauge=state.unlockGauge;
    const next = unlocked(state.challengeProgress);
    const nextStage=challenge(next);
    const supply=next>20 && startChallenge && challenge(20);
    const cleared=state.challengeProgress?.stages?.[20];
    const stage20Pack=!!(supply && supply.id===20 && supply.hp===2e15 &&
      cleared?.cleared && cleared.clearCount>=1 && cleared.bestDamage>=supply.hp &&
      inherited(supply.rewards,[['attack_up',50],['crit_rate_up',50],['crit_mult_up',50],['speed_up',13]]) &&
      inherited(supply.firstClearRewards,[['attack_up',100],['crit_mult_up',100],['speed_up',100]]));
    // A full inventory prevents another launch, but the equal recurring
    // rewards still determine how fast the training stocks replenish.
    const supplyTable=stage20Pack &&
      ['attack_up','crit_rate_up','crit_mult_up','speed_up'].every(k=>{
        const n=state.itemInventory?.[k];
        return Number.isSafeInteger(n) && n>=0 && (k==='speed_up' || k==='crit_rate_up' || n<=6);
      });
    const well=state.elixirWell?.stock;
    const firstOnly=well && !nextStage?.rewards &&
      inherited(nextStage?.firstClearRewards,[['attack_up',150],['crit_rate_up',50],['crit_mult_up',150],['speed_up',113]]);
    const nextGenerated=next>20 && nextStage?.id===next && nextStage.generated===true &&
      (!!firstOnly || (inherited(nextStage.rewards,[['attack_up',50],['crit_rate_up',50],['crit_mult_up',50],['speed_up',13]]) &&
        inherited(nextStage.firstClearRewards,[['attack_up',100],['crit_mult_up',100],['speed_up',100]])));
    const owned = Object.values(state.units).filter(u => u.constellation > 0);
    // A battle drop is automatically worn only when that slot was empty.
    const drops=state.lastBattleDrops;
    let levelReward,beforeMilestone;
    const filled=new Set();
    const prior={};
    if (state.battleMode==='normal' && state.battlePhase==='result' &&
        drops?.totalDamage>0 && drops.totalDamage===state.lastBattleDamage?.total) {
      // The normal result freezes damage before awarding mana and
      // checking level achievements. Require the same enemy and level.
      const id=state.currentEnemy?.id;
      const {constellationBefore:before,constellationAfter:after}=drops;
      if (drops.defeated && Number.isSafeInteger(before) && before>0 && Number.isSafeInteger(after) &&
          after>before && state.units[id]?.constellation===after) {
        levelReward={id,before,after};
        const targets=[50,100,250,500].filter(n=>before<n && after>=n);
        if (targets.length===1 && owned.every(u=>u.id===id || u.constellation<targets[0])) {
          const milestone='ACH_UNIT_LEVEL_'+String(targets[0]).padStart(3,'0');
          if (state.achievements?.earned?.[milestone]?.source==='game') {
            levelReward.milestone=milestone;
            beforeMilestone=progress(owned,{milestone});
          }
        }
      }
      for (const result of drops.results || []) {
        const {hit,type,equipmentItem:item}=result;
        if (hit && ['relic','sacrament','star'].includes(type)) {
          const reward=result[type],book=state[type+'s'];
          if (reward?.kind===type && reward.unitId===state.currentEnemy?.id && reward.amount===1 &&
              reward.count>0 && reward.count===book?.byUnit?.[reward.unitId]?.count &&
              Number.isInteger(book.revision) && book.revision>0) prior[type]=book.revision-1;
        }
        if (!hit || !item?.instanceId || !['weapon','jewel'].includes(type) || item.slot!==type ||
            item.ownerUnitId!==state.currentEnemy?.id) continue;
        if (state.equipment.byUnit[item.ownerUnitId]?.equipped?.[type]===item.instanceId)
          filled.add(item.instanceId);
      }
    }
    const equipmentKey=omit=>owned.map(u=>{
      const gear=state.equipment.byUnit[u.id]?.equipped;
      const slot=id=>omit?.has(id)?'':id || '';
      return slot(gear?.jewel)+'/'+slot(gear?.weapon);
    }).join('|');
    const offers = [];
    if (view === 'invite') {
      for (const b of document.querySelectorAll('.invite-screen .recruit-select[id^="invite-pick-"]')) {
        const id = b.id.slice('invite-pick-'.length);
        const u = state.units[id];
        if (!u || !available(b) || !state.invitations.rares[u.rare]?.offer.includes(id)) continue;
        offers.push({ id, name: u.name, level: joinLevel(u), attack: u.baseAttack,
          speed: u.baseSpeed, crit: u.baseCritRate, mult: u.baseCritMult, trait: u.trait?.type });
      }
    }
    const focused = document.hasFocus() || lock.focused;
    const reason = focused ? 'player' : lock.mini ? 'mini' : state.isResultPaused ? 'result-paused' :
      performance.now() < lock.idleAt ? 'grace' : blocked() ? 'not-ready' :
      shown(element('#se-settings-overlay.is-open')) ? 'settings' : view === 'other' ? 'dialog' : null;
    // A full permanent loadout must exhaust both critical chance and overflow.
    // Keep actual contributions intact. Exclude that carry only when deciding
    // whose curves to measure, never for damage or the other three items.
    const battle=state.battlePhase==='battle';
    const total=battle?state.totalDamage:state.lastBattleDamage?.total;
    const damageOf=id=>battle?state.battleDamageByUnit?.[id]?.damage:state.lastBattleDamage?.byUnit?.[id];
    const rateCapped=!reason && state.battleMode==='normal' && total>0 && getBaseStats
      ? owned.find(u=>damageOf(u.id)>=total*.9 &&
        (getBaseStats(u).critRate>=100 || rateRoom(u,true)===0))?.id : undefined;
    // Only speed audit scheduling uses this hint. Spending and refill
    // proofs still compare the full build and run their own checks.
    const smallCarrySpeed=rateCapped && damageOf(rateCapped)>=total*.999999 &&
      state.itemInventory?.speed_up>=2 && (state.itemInventory.speed_up<=39 ||
        (well && [8,9,10].includes(state.satellite?.raid?.best)))
      ? getBaseStats(state.units[rateCapped]).speed : undefined;
    const surplus=supplyTable && state.itemInventory.crit_rate_up>6;
    // A remainder of 1–6 rate bottles can push a small power stack
    // over the six-bottle limit too. Only the same capped carry with
    // three matching settlements may disregard that remainder.
    const power=supplyTable && state.itemInventory.attack_up+state.itemInventory.crit_mult_up;
    const mixed=supplyTable && power<=6 && power+state.itemInventory.crit_rate_up>6;
    const surplusCarry=(surplus || mixed || (well && state.itemInventory?.crit_rate_up>6)) && rateCapped && damageOf(rateCapped)>=total*.99 &&
      damageOf(rateCapped)<=total ? rateCapped : undefined;
    const supply20=supplyTable && (!surplus || !!surplusCarry) && state.itemInventory.speed_up<=26;
    const supply20Extra=supplyTable && (!surplus || !!surplusCarry) && state.itemInventory.speed_up>26;
    const splitRate=rateCapped && damageOf(rateCapped)>=total*.99 && state.itemInventory?.crit_rate_up>=12;
    const rateTotal=rateCapped?total-damageOf(rateCapped):total;
    const rateRooms=splitRate && !battle && !blocked() && !state.battleFever ? {} : undefined;
    return {
      view, epoch: lock.epoch, paused: !!blocked(), focused, reason,rateCapped,smallCarrySpeed,doseTicket:lock.doseTicket,
      mode: state.battleMode, phase: state.battlePhase, play: Math.floor(state.totalPlayTimeSeconds),
      // The 1/60 s key grid represents each 50 ms game tick exactly (three grid units).
      endTick: Math.round((Math.round(state.damageClockSeconds * 60) + Math.round(state.battleTimer * 60))/6),
      soloClock: state.battlePhase==='result'?state.traitClockMs:undefined,
      battleLeft: state.battleTimer, skillActive: !!state.skillRun,
      resultLeft: state.resultTimer, raidBest:state.satellite?.raid?.best, satelliteCount: Object.keys(state.satellite?.byUnit || {}).length,
      solo: state.soloRun?.result && state.soloRun.raid ? {
        id:state.soloRun.unitId,raid:true,damage:Math.round(state.soloRun.result.totalDamage),
        before:state.soloRun.result.previousBest,best:state.satellite.raid?.best,
        equipped:state.satellite.byUnit[state.soloRun.unitId]?.equipped,
        joined:state.soloRun.result.joined?.length,members:state.soloRun.result.members
      } : state.soloRun?.result ? {
        id:state.soloRun.unitId, damage:Math.round(state.soloRun.result.totalDamage),
        before:state.soloRun.result.previousBest, best:state.soloRun.result.best,
        ...(state.soloRun.result.qualified===true?{qualified:true}:{}),
        equipped:state.satellite.byUnit[state.soloRun.unitId]?.equipped
      } : null,
      enemyRare: state.currentEnemy?.rare, reelBoost: state.battleReelBoost,
      lastDamage: Math.round(state.lastBattleDamage?.total || 0), best: Math.round(state.bestBattleDamage),
      combatCounts: !reason && view==='home' ? readCounts(state,history) : undefined,
      contributions: state.battlePhase === 'result' && state.battleMode === 'normal'
        ? Object.fromEntries(Object.entries(state.lastBattleDamage?.byUnit || {}).map(([id,n])=>[id,Math.round(n)])) : null,
      // Sample only current contributors on existing polls. Damage is cumulative
      // within a battle, unrelated to the character's lifetime damageDealt.
      rateWindow: state.battlePhase==='battle' && state.battleMode==='normal' && !blocked() &&
        view==='home' && !state.skillRun && !state.battleFever && calculateStats && state.totalDamage>0 ?
        Object.fromEntries(owned.flatMap(u=>{
          const damage=state.battleDamageByUnit?.[u.id]?.damage;
          return rateTotal>0 && u.id!==rateCapped && damage>=rateTotal*0.005 ?
            [[u.id,[Math.round(damage),critMarginal(u),rateCurve(u,damage,rateTotal,refill,splitRate)]]] : [];
        })) : null,
      rateRooms,
      rateCurves: state.battlePhase==='result' && state.battleMode==='normal' && !blocked() &&
        !state.battleFever && calculateStats ? Object.fromEntries(owned.flatMap(u=>{
          if (u.id===rateCapped) return [];
          const curve=rateCurve(u,damageOf(u.id),rateTotal,refill,splitRate);
          if (curve && rateRooms) rateRooms[u.id]={room:rateRoom(u),rate:getBaseStats(u).critRate};
          return curve ? [[u.id,curve]] : [];
        })) : null,
      rateEdges: rateEdges(rateRooms,damageOf),
      critReturns: state.battlePhase === 'result' && state.battleMode === 'normal' && !blocked() &&
        !state.battleFever && calculateStats ? Object.fromEntries(owned.map(u=>[u.id,critMarginal(u)])) : null,
      angelReady:readyAngel(),
      roster: owned.length, levels: owned.reduce((n,u) => n + u.constellation, 0),
      progress: progress(owned),levelReward,beforeMilestone,
      beforeCollection:Object.keys(prior).length ? progress(owned,prior) : undefined,
      collectionDrops:Object.keys(prior).length ? Object.keys(prior) : undefined,
      ranks: Object.fromEntries(owned.map(u=>[u.id,u.constellation])),
      positions: Object.fromEntries(owned.map(u=>[u.id,u.position])),
      favoriteTimes: Object.fromEntries(owned.filter(u=>u.favoriteSeconds>0).map(u=>[u.id,u.favoriteSeconds])),
      formation: owned.map(u => u.position + ':' + u.element).join('|'),
      worn: Object.fromEntries(owned.map(u=>[u.id,state.equipment.byUnit[u.id]?.equipped || {}])),
      recommendations: view==='bulk' && bulk?.open && bulk.mode==='best' ? bulk.plan : null,
      equipped: equipmentKey(),
      beforeAutoEquip: filled.size ? equipmentKey(filled) : undefined,
      summit:asterismView && state.asterism?.version===1 ?
        owned.filter(u=>u.constellation===999).map(u=>{
          const {lights,lit,mana,size,cost,complete}=asterismView(state,u);
          return {id:u.id,name:u.name,rare:u.rare,level:u.constellation,lights,lit,mana,size,cost,complete};
        }):undefined,
      items: state.itemInventory, well, gear: state.equipment.nextId,
      collection: collection(),platePlan:platePlan(),
      fever: { ready: available(element('.fever-gauge.is-ready')), charge: Math.floor(state.fever.charge),
        running: !!(state.fever.battles || state.battleFever), round: state.battleFever || 0 },
      invites: rows.filter(r => r.usable).map(r => r.rare),
      waiting: rows.filter(r => r.next > 0).map(r => [r.rare, Math.ceil(r.next)]),
      unlock: share ?? null,
      lrRemaining: unlock?.rare===5 && gauge?.rare===5 && gauge.damage>0 && share>0 && share<=1
        ? Math.ceil(gauge.damage*(1-share)/share) : null,
      offers, stage: element('.invite-screen.is-open')?.dataset.stage,
      selected: Number(element('#challenge-dialog .cg-node.is-selected')?.dataset.stage) || null,
      ownSelector: ownsSelector(),ownMenu:menuOwner(view),
      canChallenge: available(element('#challenge-button')),
      zenith: next>30 && state.zenith ? {stock:{...state.zenith.stock},
        raised:Object.keys(state.zenith.units||{}).length,announced:state.zenith.told,
        foes:state.zenith.foes||0,tier:state.battleZenithTier,
        roll:!reason && !focused && view==='home'?readRoll(state,rates,chance,targetMultiplier):undefined,
        elapsed:Math.floor(state.totalPlayTimeSeconds-state.zenith.since)} : undefined,
      nextSeal: next, nextHp: nextStage?.hp, nextGenerated, stage20Pack, supply20, supply20Extra, surplusCarry,
      battleStage: state.battleMode==='challenge' ? state.challengeRun?.stage?.id : undefined,
      lastLaunch:lock.lastLaunch?.epoch===lock.epoch ? lock.lastLaunch : undefined,
      challengeResult: state.challengeRun?.result ? {
        stage: state.challengeRun.result.stageId, won: state.challengeRun.result.defeated,
        damage: Math.round(state.challengeRun.result.totalDamage),
        rewards: state.challengeRun.result.rewards.map(({itemId,count,bonus})=>({item:itemId,count,bonus:!!bonus}))
      } : null,
      repeat: Array.from({length:10},(_,i)=>challenge(i+1)).filter(stage=>stage?.rewards?.length===1)
        .map(({id,hp,rewards})=>({id,hp,item:rewards[0].itemId,count:rewards[0].count})),
      seals: Object.values(state.challengeProgress.stages).map(s => [s.clearCount, Math.floor(s.bestDamage)]),
      bestUnits:view==='bulk'?bestSelection():undefined,
      bulkReady: shown(bestPanel()) ? available(element('#equipment-inventory .bgs [data-focus="best-go"]')) :
        available(element('#equipment-inventory [data-focus="bulk-go"]')),
      changes: element('#equipment-inventory .eq-total')?.innerText?.slice(0,90)
    };
  }

  // Synchronous guard for buttons and native handlers. No input events on the OS.
  function click(request,unstable=[]) {
    const { action, value, view, epoch } = request;
    if (view==='seals' && (!ownsSelector() || state.battlePhase!=='result' || state.skillRun)) return false;
    if (request.resumeMenu!==undefined) {
      const owner=menuOwner(view);
      if (!owner || owner.at!==request.resumeMenu || owner.epoch!==epoch || state.skillRun ||
          !(owner.type==='gear'?['back','cancel']:['letter','recruit','leave']).includes(action)) return false;
      if (action==='letter' && element('.invite-screen')?.dataset.stage!=='sealed') return false;
      if (action==='leave' && element('.invite-screen')?.dataset.stage!=='none') return false;
    }
    if (request.recovery) {
      if (view!=='seals' || action!=='close' || blocked() || epoch!==lock.epoch) return false;
      const current=snapshot();
      if (current.endTick!==request.recovery.endTick || current.selected!==request.recovery.selected ||
          current.resultLeft!==request.recovery.resultLeft) return false;
    }
    if (action==='start' && view==='home') {
      if (!startChallenge || !allowedSeal(value) || !request.guard ||
          epoch!==lock.epoch || blocked() || screen()!=='home' || state.challengeSelecting || modalOpen()) return false;
      const s=snapshot();
      const offer=request.prediction;
      const refill=request.guard.speedRefill;
      const unit=refill && state.units[refill.id];
      const extra=value===20 && s.supply20Extra && unit?.constellation>0 && getBaseStats &&
        Number.isSafeInteger(refill.captured) && Date.now()>=refill.captured && Date.now()-refill.captured<900000 &&
        refill.gain>0 && refill.gain<.01 && refill.amount===s.items.speed_up &&
        Number.isSafeInteger(refill.used) && refill.used>=0 && refill.used===unit.permanentItemUses?.speed_up &&
        Number.isFinite(refill.speed) && refill.speed===getBaseStats(unit).speed && refill.amount<=Math.ceil(refill.speed/50);
      const bundle=value===20 && (s.supply20 || extra) && offer?.bundle===true && offer.id===20 &&
        s.surplusCarry===request.guard.surplusCarry &&
        packCheck(offer) &&
        s.fever.charge<1660 && s.resultLeft>=3;
      if (s.mode!=='normal' || s.phase!=='result' || !s.canChallenge || s.invites.length ||
          s.resultLeft<(request.advance?4:2) || s.skillActive || s.fever.ready || s.fever.running ||
          s.fever.charge>1750 || !(value<=s.nextSeal) ||
          (request.advance ? value!==s.nextSeal || !advanceSeal(s,allowedSeal) :
            (value>10 && !bundle) || !(s.seals[value-1]?.[0]>0)) ||
          ['levels','formation','progress','equipped','endTick'].some(k=>s[k]!==request.guard[k]) ||
          epoch!==lock.epoch || blocked()) return false;
      // Same onStart as the seal selector, with no intermediate dialog to leave open.
      const items={...s.items};
      if (startChallenge(value)!==true || state.battleMode!=='challenge' ||
          state.challengeRun?.stage?.id!==value) return false;
      lock.lastLaunch={at:Date.now(),stage:value,advance:!!request.advance,earlyRetry:!!request.earlyRetry,
        epoch,play:s.play,items,forecast:request.launchForecast};
      return true;
    }
    if (action==='angel') {
      if (!request.guard || epoch!==lock.epoch || blocked() || view!=='home' || screen()!=='home' ||
          modalOpen() || state.battleMode!=='normal' || state.battlePhase!=='result' ||
          state.resultTimer<4 || state.skillRun || state.fever.battles || state.battleFever ||
          state.fever.charge>=1750 || invitations().some(r=>r.usable)) return false;
      const s=snapshot(),a=s.angelReady,g=request.guard;
      if (!a || a.id!==value || a.position!==g.position || a.best!==g.best || a.tier!==g.tier ||
          ['formation','roster','levels','progress','endTick'].some(k=>s[k]!==g[k]) ||
          s.fever.ready || s.paused || s.focused || blocked() || epoch!==lock.epoch) return false;
      if (claimRecruit(value)!==true) return false;
      refreshRecruit?.();
      return true;
    }
    if (action === 'solo') {
      if (!startSoloBattle || !soloReach || !satelliteProgress || view !== 'home' ||
          screen() !== 'home' || state.battleMode !== 'normal' || state.battlePhase !== 'result' ||
          state.resultTimer < 1 || state.battleFever || state.fever.battles || state.skillRun ||
          state.fever.charge > 1750 || invitations().some(r => r.usable)) return false;
      const u = state.units[value];
      if (!u?.constellation || !Object.hasOwn(state.units,value)) return false;
      const route=request.prediction?.route;
      if (route) {
        const now=snapshot(),p=request.prediction;
        if (!satelliteAngel || !request.guard || route.leader!==request.guard.leader ||
            p.id!==value || now.resultLeft<4 || now.waiting?.some(([,sec])=>sec<=40) ||
            ['formation','equipped','progress','levels','endTick'].some(k=>request.guard[k]!==now[k])) return false;
        const price=id=>soloReach(state,state.units[id],getBaseStats(state.units[id]));
        if (route.kind==='train' || route.kind==='free') {
          const check=route.kind==='free'?canAdmit:canTrain;
          if (route.kind==='free' && (!now.well || now.rateCapped!==route.leader ||
              now.resultLeft<5 || state.fever.charge>=1650)) return false;
          if (!check(p,state,satelliteAngel,price) || epoch!==lock.epoch || blocked() ||
              screen()!=='home') return false;
          return startSoloBattle(value,false)===true;
        }
        const contenders=route.contenders??[];
        if (!Array.isArray(contenders) || contenders.length>30 ||
            !contenders.every(id=>state.units[id]?.constellation>0)) return false;
        const options=contenders.map(id=>{
          const damage=price(id);
          return {id,tier:satelliteProgress(damage).defeated,predicted:Math.round(damage),
            best:state.satellite.byUnit[id]?.best||0};
        });
        // A fresh nine-roll number can still clear the cap while losing the
        // decisive final hit. All reviewed contenders must retain their price.
        if (p.qualification && (p.qualification.accepted!==true ||
            p.qualification.checks?.length!==options.length || options.some((q,i)=>
              q.id!==p.qualification.checks[i]?.id || q.predicted!==p.qualification.checks[i].native))) return false;
        const fresh=planRaid(state,satelliteAngel,{id:route.leader,share:route.share},options,price);
        if (!fresh || fresh.id!==value || fresh.best!==p.best || fresh.tier!==p.tier ||
            fresh.route.kind!==route.kind || fresh.route.hp!==route.hp || fresh.route.won!==route.won ||
            fresh.route.need!==route.need || JSON.stringify(fresh.route.members)!==JSON.stringify(route.members) ||
            lock.epoch!==epoch || blocked() || screen()!=='home') return false;
        if (!phaseReady(p,state.traitClockMs)) return false;
        return startSoloBattle(value,route.kind==='rematch')===true;
      }
      const current = state.satellite.byUnit[value];
      if ((current?.best || 0) !== (current?.equipped || 0)) return false;
      const reach=soloReach(state,u,getBaseStats(u));
      const predicted=satelliteProgress(reach).defeated;
      const p=request.prediction;
      if (p?.chance) {
        const now=snapshot();
        if (!chanceCheck(p) || !request.guard || !satelliteAngel || p.id!==value ||
            p.best!==current?.best || Math.round(reach)!==p.predicted || p.epoch!==epoch ||
            p.rank!==now.ranks?.[value] || !Number.isInteger(p.rank) ||
            p.chance.step!==(satelliteAngel(p.tier)?.damage-satelliteAngel(p.best)?.damage)/
              (1+satelliteAngel(p.best)?.damage) ||
            p.chance.need!==satelliteAngel(p.tier)?.total || now.resultLeft<4 ||
            now.waiting?.some(([,sec])=>sec<=40) ||
            ['formation','equipped','progress','endTick'].some(k=>request.guard[k]!==now[k])) return false;
      } else if (predicted <= (current?.best || 0)) return false;
      if (epoch !== lock.epoch || blocked()) return false;
      // Native start handler performs the game's eligibility checks and runs a real timed solo.
      return startSoloBattle(value,false) === true;
    }
    const selectors = {
      welcome: { collect: element('#offline-star-chart .osc-continue')
        ? '#offline-star-chart .osc-continue' : '#offline-star-chart .osc-cta' },
      home: { fever: '.fever-gauge.is-ready', gear: '#collection-equip-button',
        invite: '.ir-slot[data-rare="' + Number(value) + '"]', challenge: '#challenge-button' },
      invite: { letter: '.invite-screen .iv-letter', leave: '.invite-screen .screen-back',
        recruit: '.invite-screen #invite-pick-' + CSS.escape(String(value)) },
      gear: { recommend: '#equipment-inventory .eq-recommend-all', back: '#equipment-inventory .screen-back' },
      bulk: { equip: '#equipment-inventory [data-focus="bulk-go"]',
        cancel: '#equipment-inventory [data-focus="bulk-cancel"]' },
      seals: { select: '#challenge-dialog .cg-node[data-stage="' + Number(value) + '"]',
        start: '#challenge-dialog .cg-go', close: '#challenge-dialog .screen-back' }
    };
    const best=view==='bulk' && shown(bestPanel());
    const selector = best ? {equip:'#equipment-inventory .bgs [data-focus="best-go"]',
      cancel:'#equipment-inventory .bgs [data-focus="best-back"]'}[action] : selectors[view]?.[action];
    if (!selector || view !== screen() || state.battleMode !== 'normal') return false;
    if (['gear','invite'].includes(action) &&
        (state.battlePhase !== 'result' || state.resultTimer < 4 || state.skillRun)) return false;
    if (action === 'invite' && !invitations().some(r => r.usable && r.rare === value)) return false;
    if (action === 'recruit') {
      const live=snapshot();
      if (element('.invite-screen')?.dataset.stage !== 'cards' || !live.offers.some(o=>o.id===value)) return false;
      if (request.guard && (live.fever.running || live.skillActive ||
          ['formation','equipped','progress','levels','endTick'].some(k=>live[k]!==request.guard[k]) ||
          live.offers.length!==request.guard.offers.length ||
          live.offers.some(o=>!request.guard.offers.some(p=>p.id===o.id && p.level===o.level)))) return false;
    }
    if (action === 'recruit' && request.prediction &&
        (request.prediction.id !== value || joinLevel(state.units[value])!==request.prediction.level)) return false;
    if (action==='start' || action==='select') {
      if (!allowedSeal(value)) return false;
      const live=snapshot();
      if (action==='start' && value!==live.selected) return false;
      if (value>10 && (!request.advance || value!==live.nextSeal || !advanceSeal(live,allowedSeal))) return false;
    }
    if (action==='equip') {
      if (best) {
        const ids=bestSelection();
        if (!ids?.length || request.omit || !Array.isArray(request.bestUnits) ||
            ids.length!==request.bestUnits.length || ids.some((id,i)=>id!==request.bestUnits[i])) return false;
        const inactive=ids.filter(id=>state.units[id].constellation===0);
        const omitted=request.omitInactive??[];
        if (!Array.isArray(omitted) || inactive.length!==omitted.length ||
            inactive.some((id,i)=>id!==omitted[i])) return false;
        if (!Array.isArray(unstable) || unstable.some(id=>!ids.includes(id) ||
            ids.indexOf(id)!==ids.lastIndexOf(id))) return false;
        const owners=new Set([...inactive,...unstable]);
        if (request.omitOwner!==undefined) {
          if (!ids.includes(request.omitOwner)) return false;
          owners.add(request.omitOwner);
        }
        if (request.omitPartner!==undefined) {
          if (request.omitOwner===undefined || request.omitOwner===request.omitPartner ||
              !ids.includes(request.omitPartner)) return false;
          owners.add(request.omitPartner);
        }
        if (owners.size && !omitBestOwners(owners,ids,epoch)) return false;
      } else if (request.bestUnits || request.omitInactive || request.omitOwner!==undefined || request.omitPartner!==undefined ||
          !shown(element('#equipment-inventory .eq-total'))) return false;
    }
    const button = element(selector);
    if (!available(button) || epoch !== lock.epoch || blocked()) return false;
    if (action==='equip' && request.omit) {
      if (!bulk?.open || bulk.mode!=='best' || !Array.isArray(bulk.plan) || !closeBulk || !wearPlan) return false;
      const plan=bulk.plan.filter(p=>!['unitId','slot','from','to'].every(k=>p[k]===request.omit[k]));
      if (!plan.length || plan.length!==bulk.plan.length-1 ||
          plan.some(p=>p.unitId===request.omit.unitId && p.slot===request.omit.slot)) return false;
      closeBulk();
      if (epoch!==lock.epoch || blocked() || screen()!=='gear') return false;
      return wearPlan(plan).length>0;
    }
    button.click();
    if (action==='challenge') markSelector();
    if (action==='gear' || action==='invite') markMenu(action,epoch);
    if (request.recovery) return !state.challengeSelecting && !element('#challenge-dialog[open]') &&
      state.battleMode==='normal' && screen()==='home';
    return true;
  }
  function eligibleGear({unitId,slot,from,to}) {
    const e=state.equipment.byUnit[unitId];
    if (!e || e.pending || !['jewel','weapon'].includes(slot) || e.equipped[slot]!==from || from===to ||
        !(state.units[unitId]?.constellation>0)) return false;
    const safe=t=>t?.ownerUnitId===unitId && t.slot===slot && !t.locked && !t.legacy &&
      !t.reforge?.pending && !t.autoSalvage && Number.isInteger(t.quality) && t.quality>=1 && t.quality<=6;
    const a=e.items.find(t=>t.instanceId===from),b=e.items.find(t=>t.instanceId===to);
    if (!safe(a)) return false;
    const waiting=e.inbox?.filter(t=>t.instanceId===to)??[];
    if (waiting.length) return !b && waiting.length===1 && a.quality===6 &&
      waiting[0].quality===6 && safe(waiting[0]);
    return safe(b) && a.quality===b.quality;
  }
  function wear({change,guard}) {
    if (!wearPlan || !eligibleGear(change) || blocked() || screen()!=='home') return false;
    const owner=state.equipment.byUnit[change.unitId];
    if (owner.items.find(t=>t.instanceId===change.from)?.quality===6 && guard?.reviewedSix!==true) return false;
    const s=snapshot();
    if (s.mode!=='normal' || s.phase!=='result' || s.resultLeft<1.5 || s.skillActive || s.invites.length ||
        s.fever.running || s.fever.ready || s.fever.charge>=1750 ||
        ['levels','formation','equipped','progress','gear','endTick','epoch'].some(k=>s[k]!==guard[k]) ||
        guard.epoch!==lock.epoch || blocked()) return false;
    if (guard.raid!==undefined) {
      if (guard.qualify!==undefined || !raidFit(change,guard.raid,s,
          {state,angel:satelliteAngel,price:soloReach,stats:getBaseStats}) ||
          guard.epoch!==lock.epoch || blocked() || screen()!=='home') return false;
    }
    if (guard.qualify!==undefined) {
      const id=change.unitId,unit=state.units[id],entry=state.satellite?.byUnit?.[id];
      const next=owner.items.find(t=>t.instanceId===change.to);
      if (!soloReach || !satelliteAngel || !getBaseStats || change.slot!=='weapon' || next?.quality!==6 ||
          state.satellite?.raid?.best!==2 || entry?.best!==9 || entry.equipped!==9 ||
          !(guard.qualify>=satelliteAngel(10)?.total)) return false;
      const trial={...owner,equipped:{...owner.equipped,weapon:change.to}};
      const equipment={...state.equipment,byUnit:{...state.equipment.byUnit,[id]:trial}};
      if (Math.round(soloReach({...state,equipment},unit,getBaseStats(unit)))!==guard.qualify ||
          guard.epoch!==lock.epoch || blocked() || screen()!=='home') return false;
    }
    const changed=wearPlan([change]);
    return changed.length===1 && changed[0]===change.unitId &&
      state.equipment.byUnit[change.unitId].equipped[change.slot]===change.to;
  }
  // Let input and rendering run between slices, without accumulating the
  // nested timer delay on every simulation in a batch.
  function yieldSimulation() {
    const tasks=globalThis.scheduler;
    if (typeof tasks?.postTask==='function') return tasks.postTask(()=>{}, {priority:'background'});
    if (typeof tasks?.yield==='function') return tasks.yield();
    return new Promise(resolve=>setTimeout(resolve,0));
  }
  async function simulation(swaps = [], samples = 8, elixir = null, pin = null, seconds = 30, gear = null, layout = null, panels = false, favoriteTimes, resultTick, raised, detailed = false) {
    const epoch = lock.epoch;
    const expired=()=>resultTick!=null && (state.battlePhase!=='result' || !(state.resultTimer>=1.2) ||
      Math.round((Math.round(state.damageClockSeconds*60)+Math.round(state.battleTimer*60))/6)!==resultTick);
    const cancel = () => blocked() || epoch !== lock.epoch || state.battleMode !== 'normal' ||
      !!state.battleFever || !!state.fever.battles || expired();
    if (!estimateDps || !getBaseStats || !getRowBonuses || cancel() || screen() !== 'home') return null;
    const units = Object.values(state.units).filter(u => u.constellation > 0);
    const positions = new Map(units.map(u => [u.id,u.position]));
    const extended=samples===160 && !swaps.length && !elixir && !pin && !layout &&
      (seconds===10 || seconds===30);
    if (!Number.isInteger(samples) || samples < 1 || (samples>80 && !extended) || ![10,30,60].includes(seconds)) return null;
    for (const [a,b] of swaps) {
      if (!positions.has(a) || !positions.has(b) || a === b) return null;
      const pos = positions.get(a);
      positions.set(a, positions.get(b));
      positions.set(b, pos);
    }
    // Only the forecast's base-stat callback receives the hypothetical unit.
    let base = getBaseStats;
    if (elixir) {
      const {id, item, amount} = elixir;
      const u = state.units[id];
      if (!positions.has(id) || !['attack_up','crit_rate_up','crit_mult_up','speed_up'].includes(item) ||
          !Number.isSafeInteger(amount) || amount < 1) return null;
      if (elixir.rewardStage) {
        const reward = challenge(elixir.rewardStage)?.rewards?.[0];
        if (!state.challengeProgress.stages[elixir.rewardStage]?.clearCount ||
            reward?.itemId !== item || reward?.count !== amount) return null;
      } else if (!(state.itemInventory[item] >= amount)) return null;
      const used=u.permanentItemUses[item] ?? 0;
      if (!Number.isSafeInteger(used) || used<0 || !Number.isSafeInteger(used+amount)) return null;
      const uses = { ...u.permanentItemUses, [item]:used+amount };
      if (elixir.pack) {
        const table=challenge(20);
        if (elixir.rewardStage!==20 || !['power','full'].includes(elixir.pack) ||
            table?.hp!==2e15 || table.id!==20 || !state.challengeProgress.stages[20]?.cleared ||
            !inherited(table.rewards,[['attack_up',50],['crit_rate_up',50],['crit_mult_up',50],['speed_up',13]])) return null;
        uses.crit_mult_up=(uses.crit_mult_up??0)+50;
        if (elixir.pack==='full') {
          uses.speed_up=(uses.speed_up??0)+13;
          uses.crit_rate_up=(uses.crit_rate_up??0)+Math.min(50,rateRoom(u,false,50)??0);
        }
        if (!Object.values(uses).every(n=>Number.isSafeInteger(n) && n>=0)) return null;
      }
      if (item === 'crit_rate_up' && uses[item] > rateLimit(u)) return null;
      base = unit => unit.id === id ? getBaseStats({ ...unit, permanentItemUses:uses }) : getBaseStats(unit);
    }
    let world = state;
    if (layout) {
      if (gear || pin || elixir || swaps.length) return null;
      const members={...state.units};
      for (const {id,position,element} of layout) {
        const unit=state.units[id];
        if (!positions.has(id) || !unit.elementOptions.includes(element)) return null;
        members[id]={...unit,element,position};
        positions.set(id,position);
      }
      if (new Set(positions.values()).size!==positions.size) return null;
      world={...state,units:members};
    }
    if (gear) {
      if (pin || elixir || swaps.length || !eligibleGear(gear)) return null;
      const {unitId,slot,to}=gear;
      const owner=state.equipment.byUnit[unitId];
      const trial={...owner,equipped:{...owner.equipped,[slot]:to}};
      const waiting=owner.inbox?.find(i=>i.instanceId===to);
      if (waiting) {
        trial.items=[...owner.items,waiting];
        trial.inbox=owner.inbox.filter(i=>i!==waiting);
      }
      world={...state,equipment:{...state.equipment,byUnit:{...state.equipment.byUnit,[unitId]:trial}}};
    }
    if (pin) {
      const {id,kind,board} = pin;
      const c = collection();
      if (!c || elixir || swaps.length || !positions.has(id) || !['pin','sticker'].includes(kind) ||
          !c.boards.some(b=>b.board===board && b[kind]>0) ||
          ![...c.free,c.search].some(p=>p?.id===id && p.kind===kind)) return null;
      // A separate board and placement list keep the game's cached bonuses untouched.
      const placed = [...state.pinboard.placed, {board,unitId:id,kind}];
      world = {...state,pinboard:{...state.pinboard,placed}};
    }
    if (raised) {
      if (swaps.length || elixir || gear || pin || layout || !positions.has(raised.id)) return null;
      world={...state,units:{...state.units,[raised.id]:raised}};
    }
    // Favorite time can jump by a minute halfway through a settlement.
    // Keep a comparison on the opening values, never change live units.
    if (favoriteTimes!=null) {
      if (typeof favoriteTimes!=='object' ||
          Array.isArray(favoriteTimes) || Object.keys(favoriteTimes).some(id=>!positions.has(id))) return null;
      const members={...world.units};
      for (const u of units) {
        const seconds=Object.hasOwn(favoriteTimes,u.id)?favoriteTimes[u.id]:0;
        if (!Number.isFinite(seconds) || seconds<0 || !(seconds<=(u.favoriteSeconds??0))) return null;
        members[u.id]={...members[u.id],favoriteSeconds:seconds};
      }
      world={...world,units:members};
    }
    const describe=result=>units.map(u => ({
      id:u.id, name:u.name, pos:u.position, element:u.element, target:u.trait?.target || '',
      dps: Math.round(result.get(u.id) || 0), rawAttack:u.baseAttack, base:getBaseStats(u),
      rateRoom: !elixir && !swaps.length && state.itemInventory?.crit_rate_up>0 ? rateRoom(u) : undefined,
      critMarginal: !elixir && !swaps.length ? critMarginal(u) : undefined,
      uses:{...u.permanentItemUses}
    }));
    if (panels) {
      const control=panels==='control';
      if (!formationEstimator || (control ? !!elixir : !elixir) || samples!==40 || seconds!==30 ||
          swaps.length || pin || gear || layout) return null;
      // Both native panels begin with seed zero. Preserve this estimator's
      // warm state and take the first reading without disturbing its totals.
      const dealt=new Map();
      const run=formationEstimator(world,seconds,{getBaseStats:base,getRowBonuses})(positions,40,dealt);
      let since=performance.now(),prefix,damage,first;
      // Snapshot each cumulative counter before the next seed mutates it.
      // Keep the Map order for exact reconstruction of both rounded totals.
      const counters=detailed ? {} : undefined;
      const byUnit=n=>new Map([...dealt].map(([id,total])=>[String(id),total/n/seconds]));
      for (let i=0;i<40;i++) {
        for (const _ of run.steps(i)) {
          if (performance.now()-since<4) continue;
          await yieldSimulation();
          if (cancel()) return null;
          since=performance.now();
        }
        if (i===7 || i===39) {
          if (detailed) counters[i+1]=[...dealt].map(([id,v])=>[String(id),v]);
          const dps=[...dealt.values()].reduce((sum,v)=>sum+v/(i+1)/seconds,0);
          const total=Math.round(dps*seconds);
          if (!Number.isInteger(total) || total<=0) return null;
          if (i===7) {
            prefix=total;
            if (control) first=byUnit(8);
          } else damage=total;
        }
      }
      if (cancel() || screen()!=='home') return null;
      const result={epoch,screen:prefix,damage};
      if (detailed) result.counters=counters;
      if (control) {
        result.units=describe(byUnit(40));
        result.prefixDps=result.units.map(u=>Math.round(first.get(u.id)||0));
      }
      return result;
    }
    // The game's own offline simulator builds temporary units and uses seeded combat samples.
    const result = await estimateDps(world, seconds, { positions, samples }, { getBaseStats:base, getRowBonuses },
      { sliceMs: 4, cancelled: cancel, yieldControl: yieldSimulation });
    if (!result || cancel() || screen()!=='home') return null;
    const damage = Math.round([...result.values()].reduce((sum,dps) => sum + dps, 0) * seconds);
    if (!Number.isFinite(damage) || damage <= 0) return null;
    return { damage, epoch, units: describe(result) };
  }
  function swap({ pair, epoch, guard }) {
    if (!performSwap || !Array.isArray(pair) || pair.length !== 2 || pair[0].id === pair[1].id) return false;
    const [a,b] = pair.map(p => state.units[p.id]);
    if (![a,b].every((u,i) => u?.constellation > 0 && u.position === pair[i].pos)) return false;
    if (screen() !== 'home' || state.battleMode !== 'normal' || state.battlePhase !== 'result' ||
        state.battleFever || state.fever.battles || blocked() || epoch !== lock.epoch) return false;
    if (guard) {
      const s=snapshot();
      if (s.skillActive || s.invites.length || s.fever.ready || s.resultLeft<1 ||
          ['levels','formation','progress','equipped','endTick'].some(k=>s[k]!==guard[k]) ||
          epoch!==lock.epoch || blocked()) return false;
    }
    // Same handler used for a normal roster drop, including the in-game undo preview.
    performSwap(a.id,b.id);
    return a.position === pair[1].pos && b.position === pair[0].pos;
  }
  // The renderer can finish a synchronous inventory mutation even when
  // CDP loses its reply. Preserve one outcome across controller rebinds.
  function doseReceipt({token,cancel}) {
    if (blocked() || !token) return null;
    const receipt=lock.doseReceipt;
    if (receipt?.token!==token) {
      // An unchanged ticket proves that the request never reached applyDose.
      // Revoke it synchronously so a late delivery cannot apply afterwards.
      if (!cancel?.ticket || cancel.ticket!==lock.doseTicket) return null;
      const {ticket,id,item,amount,endTick,epoch}=cancel;
      lock.doseTicket=newTicket();
      lock.doseReceipt={token,id,item,amount,endTick,epoch,ticket,cancelled:true,result:null};
      return lock.doseReceipt;
    }
    if (receipt.result===null) return receipt;
    const {id,item,result}=receipt;
    const u=state.units[id];
    if (!result.verified || u?.permanentItemUses?.[item]!==result.after.used ||
        !(state.itemInventory[item]>=result.after.stock)) return null;
    return receipt;
  }
  function dose(plan) {
    const {token,id,item,amount,endTick,epoch}=plan;
    if (token && token===lock.doseReceipt?.token) return null;
    if (plan.ticket && plan.ticket!==lock.doseTicket) return null;
    // Even a throwing native handler consumes its ticket. An exception
    // cannot be mistaken for a request that was never delivered.
    if (token) lock.doseTicket=newTicket();
    const result=applyDose(plan);
    if (token) {
      const {progress,...receipt}=result || {};
      lock.doseReceipt={token,id,item,amount,endTick,epoch,result:result ? receipt : null};
    }
    return result;
  }
  function applyDose(plan) {
    const { id, item, amount, stock, used, epoch, endTick, formation, equipped, levels } = plan;
    const fields = { attack_up:'attack', crit_rate_up:'critRate', crit_mult_up:'critMult', speed_up:'speed' };
    const rateBatch=item==='crit_rate_up' && stock>=12 && plan.observedShare>=0.2 &&
      plan.expectedGain>0 && plan.expectedGain>=3*plan.rivalGain;
    const expanded=plan.curve?.step==null && (item==='attack_up' || (item==='crit_mult_up' && stock>=12) || rateBatch) && amount===6 && used>=9 &&
      plan.smallGain>0 && plan.secondGain>=Math.max(plan.smallGain*0.85,plan.rivalGain*1.5);
    if (!useElixir || !getBaseStats || !Object.hasOwn(fields,item) ||
        !Number.isSafeInteger(amount) || amount < 1 ||
        (!plan.training && amount > (item === 'speed_up' ? 1 : 3) && !expanded && !rateCheck(plan) && !powerCheck(plan) && !speedReady(plan)) ||
        !Number.isSafeInteger(stock) || stock < amount || state.itemInventory[item] !== stock ||
        !Object.hasOwn(state.units,id) || !Number.isSafeInteger(used) || used<0 ||
        !Number.isSafeInteger(used+amount)) return null;
    const u = state.units[id];
    if (!(u.constellation > 0) || u.permanentItemUses?.[item] !== used) return null;
    if (item==='crit_rate_up') {
      const solo=plan.training===true && [7,10,13,16,20,25,30].includes(plan.party);
      const room=rateRoom(u,false,stock,solo);
      if (used+amount>rateLimit(u) || amount>(room??(solo?0:Infinity)) ||
          (plan.curve?.toRoom!=null && (amount!==plan.curve.toRoom || room!==amount))) return null;
    }
    const s = snapshot();
    if (s.paused || s.view !== 'home' || s.mode !== 'normal' || s.phase !== 'result' ||
        s.skillActive || s.fever.running || s.fever.ready || s.invites.length || s.resultLeft < 1 ||
        s.endTick !== endTick || s.formation !== formation || s.equipped !== equipped || s.levels !== levels ||
        s.progress !== plan.progress) return null;
    if (plan.training && [10,13,16,20,25,30].includes(plan.party)) {
      const request=tenRequest(plan.proof,s,item,Date.now(),plan.tenSpent,undefined,
        {state,angel:satelliteAngel,price:soloReach,stats:getBaseStats});
      if (!request || request.party!==plan.party || request.id!==id || request.amount!==amount || request.used!==used) return null;
    } else if (plan.training && !confirmTraining(plan,s,state,Date.now(),verifyTraining,satelliteAngel,soloReach,getBaseStats)) return null;
    if (plan.curve?.toCap!==undefined && (item!=='crit_rate_up' ||
        getBaseStats(u).critRate!==plan.curve.toCap ||
        !Number.isFinite(u.baseCritRate) || used+amount!==rateLimit(u))) return null;
    const capped=plan.curve?.capped;
    if (capped && (item!=='crit_rate_up' || !s.rateCapped || s.rateCapped!==capped.id ||
        getBaseStats(state.units[capped.id]).critRate!==capped.rate ||
        (capped.rate<100 && rateRoom(state.units[capped.id])!==0))) return null;
    if (item==='speed_up' && amount>1 && (!speedCheck(plan.speedProof,s,Date.now(),frameFailure) ||
        getBaseStats(u).speed!==plan.speedProof.speed || s.waiting?.some(([,sec])=>sec<=30))) return null;
    const field = fields[item];
    const current = () => ({ stock:state.itemInventory[item], used:state.units[id].permanentItemUses[item],
      stat:getBaseStats(state.units[id])[field] });
    const before = current();
    if (epoch !== lock.epoch || blocked()) return null;
    // The inventory UI's own handler consumes inventory, refreshes stats and requests a save.
    const accepted = useElixir(id,item,amount);
    const after = current();
    const verified = accepted === true && after.used === used + amount &&
      after.stock === stock - amount && after.stat > before.stat;
    return { verified, field, before, after,
      progress:progress(Object.values(state.units).filter(u=>u.constellation>0)) };
  }
  let projectedPin;
  function pin(plan) {
    const { id,kind,board,epoch,endTick,progress,formation,equipped,levels,nextId,revision } = plan;
    const proof=projectedPin;
    projectedPin=undefined;
    const future=plan.projected===true;
    if (future && (!proof || plan.overlap!==0 || plan.allowOverlap ||
        ['id','kind','board','epoch','endTick','progress','formation','equipped','levels','nextId','revision']
          .some(k=>proof[k]!==plan[k]) || !isInvitable(state.units[id]) ||
        joinLevel(state.units[id])!==proof.level)) return null;
    if (!placePin || !boardChanged || !saveBoard || !pinBonuses || !plan.owned ||
        !['pin','sticker'].includes(kind) || !['attack','critRate','critMult','speed','ability','all'].includes(board) ||
        blocked() || lock.epoch!==epoch || screen()!=='home') return null;
    const s=snapshot();
    if (s.mode!=='normal' || s.phase!=='result' || s.resultLeft<1 || s.endTick!==endTick || s.skillActive ||
        s.fever.running || s.fever.ready || s.invites.length || s.levels!==levels || s.progress!==progress ||
        s.equipped!==equipped || s.formation!==formation || s.collection?.revision!==revision ||
        s.collection?.nextId!==nextId || !s.collection.free.some(p=>p.id===id && p.kind===kind &&
          p.recruited===!future && p.count>0) ||
        !s.collection.boards.some(b=>b.board===board && b[kind]>0)) return null;
    const floor=slotFloor(s.collection.boards,board,kind);
    if (floor && (future || ![plan.gain,plan.checkGain,plan.baseline,plan.checkBase]
        .every(n=>Number.isFinite(n) && n>0) || plan.gain<floor*plan.baseline ||
        plan.checkGain<floor*plan.checkBase)) return null;
    const p=state.pinboard;
    const neighbors=p.placed.filter(x=>x.board===board);
    // Re-evaluate the exact board immediately before the native call.
    const {spot}=plan;
    const overlap=impact(spot,neighbors);
    if (overlap===null || spot.kind!==kind || overlap!==plan.overlap ||
        (overlap>0 && plan.allowOverlap!==true)) return null;
    const previous=JSON.stringify(p.placed);
    const count=p.placed.length;
    const before=pinBonuses(p,id);
    // Check the native table on a private board before accepting any overlap.
    // Protect all existing owners, including those on the other boards.
    const others=new Map();
    const intact=board=>[...others].every(([owner,prior])=>
      JSON.stringify(pinBonuses(board,owner))===prior);
    const improves=after=>Object.keys(before).every(k=>after[k]>=before[k]) &&
      Object.keys(after).some(k=>after[k]>before[k]);
    if (overlap>0) {
      for (const item of p.placed) if (item.unitId!==id && !others.has(item.unitId))
        others.set(item.unitId,JSON.stringify(pinBonuses(p,item.unitId)));
      const piece={board,unitId:id,id:nextId,x:spot.x,y:spot.y,r:0,kind};
      const trial={...p,revision:revision+1,nextId:nextId+1,placed:[...p.placed,piece]};
      if (!improves(pinBonuses(trial,id)) || !intact(trial)) return null;
    }
    if (blocked() || lock.epoch!==epoch) return null;
    const placed=placePin(p,board,id,spot.x,spot.y,0,kind);
    if (!placed) return null;
    boardChanged();
    saveBoard();
    const after=pinBonuses(p,id);
    const verified=placed.id===nextId && placed.unitId===id && placed.board===board &&
      (placed.kind || 'pin')===kind && p.placed.length===count+1 && placed.x===spot.x && placed.y===spot.y &&
      previous===JSON.stringify(p.placed.slice(0,count)) && improves(after) && intact(p);
    return {verified,placement:placed.id,slot:spot.slot,overlap,before,after,
      ...(overlap>0?{otherOwnersChecked:others.size}:{})};
  }
  function plate({plan,epoch,endTick}) {
    if (!plan || !hangPlate || !roomChanged || !saveRoom || !plateGrowth ||
        blocked() || epoch!==lock.epoch || modalOpen()) return null;
    const s=snapshot();
    if (s.view!=='home' || s.paused || s.focused || s.mode!=='normal' || s.phase!=='result' ||
        !(s.resultLeft>=3) || s.invites.length || s.fever.running || s.fever.ready || s.skillActive ||
        endTick!==s.endTick || !s.platePlan ||
        ['id','slot','revision'].some(k=>plan[k]!==s.platePlan[k])) return null;
    const {id,slot,revision}=s.platePlan;
    const room=state.room;
    const trial={...room,wall:[...room.wall]};
    const expected=[...room.wall];
    expected[slot]=id;
    const rate=slot===0 ? 2 : 1;
    const matches=r=>r.revision===revision+1 && r.wall.length===expected.length &&
      expected.every((value,i)=>value===r.wall[i]) &&
      plateGrowth({...state,room:r}).some(p=>p.id===id && p.rate===rate);
    if (!hangPlate(trial,slot,id) || !matches(trial) || blocked() || epoch!==lock.epoch ||
        room.revision!==revision || room.wall[slot]!==null || room.wall.includes(id)) return null;
    if (!hangPlate(room,slot,id)) return null;
    roomChanged();
    saveRoom();
    return {verified:matches(room),rate,seconds:state.units[id].favoriteSeconds,play:s.play};
  }
  function joining(id) {
    // The game swaps two positions on recruitment. Use a private waiting list.
    const copies=Object.values(state.units).map(u=>({...u}));
    const unit=copies.find(u=>u.id===id);
    unit.constellation=joinLevel(unit);
    placeNewRecruit(copies,unit,isRecruitReady);
    return {id,name:unit.name,level:unit.constellation,position:unit.position,
      world:{...state,units:{...state.units,[id]:unit}}};
  }
  async function projectPin({id,kind}) {
    projectedPin=undefined;
    if (!estimateDps || !getBaseStats || !getRowBonuses || !placeNewRecruit || !isRecruitReady ||
        !isInvitable || !['pin','sticker'].includes(kind) || !Object.hasOwn(state.units,id) ||
        !isInvitable(state.units[id])) return null;
    const safe=s=>!s.paused && !s.focused && !s.skillActive && !s.invites.length &&
      !s.fever.running && !s.fever.ready && s.mode==='normal' && s.phase==='result' &&
      s.view==='home' && s.collection?.free.some(p=>p.id===id && p.kind===kind && !p.recruited && p.count>0);
    const start=snapshot();
    if (!safe(start) || !(start.resultLeft>=6)) return null;
    const candidate=joining(id);
    const {level,position,world}=candidate;
    const p=world.pinboard;
    const boards=start.collection.boards.filter(b=>b[kind]>0);
    if (!boards.length || !(level>0)) return null;
    const cases=[candidate,...boards.map(({board})=>({id:board,world:{...world,
      pinboard:{...p,revision:p.revision+1,placed:[...p.placed,{unitId:id,kind,board}]}}}))];
    const report=await sampleLineups(start,cases,true,[8,40]);
    const end=snapshot();
    if (!report || !safe(end) || !(end.resultLeft>=1.5) || joinLevel(state.units[id])!==level ||
        ['epoch','endTick','levels','equipped','formation','progress'].some(k=>start[k]!==end[k]) ||
        JSON.stringify(start.collection)!==JSON.stringify(end.collection)) return null;
    const {baseline,predictions}=report;
    const [best,...others]=predictions.sort((a,b)=>b.estimates[1]-a.estimates[1]);
    if (!baseline.every((base,i)=>best.estimates[i]>base &&
        others.every(r=>r.estimates[i]<best.estimates[i]))) return null;
    const {epoch,endTick,progress,formation,equipped,levels}=end;
    const {nextId,revision}=end.collection;
    projectedPin={id,kind,board:best.id,epoch,endTick,progress,formation,equipped,levels,nextId,revision,level};
    return {board:best.id,level,position,checkGain:best.estimates[0]-baseline[0],gain:best.estimates[1]-baseline[1]};
  }
  async function recruits(ids,reuse=true,offline=false) {
    if (!estimateDps || !getBaseStats || !getRowBonuses || !placeNewRecruit || !isRecruitReady || !isInvitable ||
        !Array.isArray(ids) || ids.length < 1 || ids.length>3 || new Set(ids).size!==ids.length) return null;
    const start=snapshot();
    const allowed=s=>!s.paused && !s.focused && !s.skillActive && s.mode==='normal' && !s.fever.running &&
      s.view===start.view && (s.view==='home' || (s.view==='invite' && s.stage==='cards' &&
      ids.length===s.offers.length && ids.every(id=>s.offers.some(o=>o.id===id))));
    if (!allowed(start) || ids.some(id=>!Object.hasOwn(state.units,id) || !isInvitable(state.units[id]))) return null;
    const candidates=ids.map(joining);
    const cases=[{world:state},...candidates];
    const result=await sampleLineups(start,cases,reuse,offline?[8]:[8,24,64]);
    const end=snapshot();
    if (!allowed(end) || ['epoch','levels','equipped','formation','progress'].some(k=>end[k]!==start[k]) ||
        candidates.some(p=>joinLevel(state.units[p.id])!==p.level)) return null;
    if (!offline || !result) return result;
    return {reference:result,snapshots:cases.map(entry=>copyCombat(entry.world))};
  }
  async function sampleLineups(start,cases,reuse,counts) {
    const deadline=performance.now()+5500;
    const cancel=()=>performance.now()>=deadline || blocked() || start.epoch!==lock.epoch || state.battleMode!=='normal' ||
      !!state.battleFever || !!state.fever.battles;
    const samples=[];
    const predictions=[];
    let reversal=false;
    const yieldControl=globalThis.scheduler?.yield ? ()=>globalThis.scheduler.yield() :
      ()=>new Promise(resolve=>setTimeout(resolve,0));
    // The native estimator starts each comparison from seed zero. Keep the
    // same private units and cumulative per-character damage for each prefix.
    const helpers={getBaseStats,getRowBonuses};
    async function measure(entry,n) {
      if (!entry.steps) return estimateDps(entry.world,30,{positions:entry.positions,samples:n},
        helpers,{sliceMs:4,cancelled:cancel,yieldControl});
      let since=performance.now();
      for (;entry.count<n;entry.count++) {
        for (const _ of entry.steps(entry.count)) {
          if (performance.now()-since<4) continue;
          await yieldControl();
          if (cancel() || screen()!==start.view) return null;
          since=performance.now();
        }
        // Track disjoint groups from cumulative damage without replaying
        // any seed. Only a disputed invitation needs these in the report.
        if ((entry.count+1)%8===0) {
          const size=entry.count+1;
          const mean=[...entry.dealt.values()].reduce((a,b)=>a+b/size/30,0)*30;
          const sum=mean*(size/8);
          entry.groups.push(Math.round(sum-entry.previous));
          entry.previous=sum;
        }
      }
      return new Map([...entry.dealt].map(([id,value])=>[id,value/n/30]));
    }
    for (const entry of cases) {
      // Freeze all consulted units synchronously across the alternatives.
      // The no-reuse fallback otherwise sees a newer room clock per case.
      const copy={...entry.world.units};
      for (const [id,u] of Object.entries(copy)) if (u.constellation>0) copy[id]={...u};
      entry.world={...entry.world,units:copy};
      const {id,name,level,position,world}=entry;
      const positions=new Map(Object.values(world.units).filter(u=>u.constellation>0).map(u=>[u.id,u.position]));
      if (new Set(positions.values()).size!==positions.size) return null;
      entry.positions=positions;
      if (reuse && formationEstimator) {
        entry.count=0;
        entry.groups=[];
        entry.previous=0;
        entry.dealt=new Map();
        entry.steps=formationEstimator(world,30,helpers)(positions,counts.at(-1),entry.dealt).steps;
      }
      predictions.push({id,name,level,position,estimates:[]});
    }
    for (const n of counts) {
      if (n===64) {
        const ranked=predictions.slice(1).sort((a,b)=>b.estimates[1]-a.estimates[1]);
        if (ranked.length<2) break;
        reversal=ranked.slice(1).some(p=>p.estimates[0]>ranked[0].estimates[0]);
        if (reversal ? !cases.every(e=>e.steps) :
            ranked[0].estimates[1]-ranked[1].estimates[1]>=predictions[0].estimates[1]*0.001) break;
      }
      samples.push(n);
      for (const [i,entry] of cases.entries()) {
        if (cancel() || screen()!==start.view) return null;
        const result=await measure(entry,n);
        if (!result || cancel()) return null;
        const total=Math.round([...result.values()].reduce((a,b)=>a+b,0)*30);
        if (!(total>0 && Number.isFinite(total))) return null;
        predictions[i].estimates.push(total);
      }
    }
    const {estimates:baseline}=predictions.shift();
    const report={samples,baseline,predictions};
    if (reversal && samples.at(-1)===64) {
      report.groups=cases[0].groups;
      for (const [i,p] of predictions.entries()) p.groups=cases[i+1].groups;
    }
    return report;
  }
  async function forecast(misses={},assess=true,avoidMinute=false,trainingIds) {
    // A minute arriving in the middle of a forecast invalidates it.
    // Return to the pilot instead of sleeping or forecasting future stats.
    if (avoidMinute && assess && plateGrowth && !blocked() && screen()==='home' &&
        state.battleMode==='normal' && !state.fever.battles && !state.battleFever && !state.skillRun) {
      const left=state.battlePhase==='battle'?state.battleTimer:state.battlePhase==='result'?state.resultTimer:0;
      const crossings=favoriteClocks().map(c=>(60-c.remainder)/c.rate).sort((a,b)=>a-b);
      let delay=0;
      for (const at of crossings) {
        if (at>delay+1.2 || at>1.7) break;
        delay=at+.1;
      }
      if (delay>0 && left<=10 && left-delay>=3.25) return {minuteWait:Math.ceil(delay*1000)};
    }
    const samples=24;
    // Capture before starting the async estimator. The game may change
    // favorite time or settle a battle while checking the solo candidates.
    const initial=soloReach && startSoloBattle ? JSON.stringify(combatSnapshot()) : null;
    const sim = await simulation([],samples);
    if (!sim) return null;
    const candidates = [],watch=[];
    let wornNine=false;
    if (soloReach && satelliteProgress && satelliteAngel && startSoloBattle) {
      const top=soloPool(sim.units.sort((a,b)=>b.dps-a.dps),state.satellite,trainingIds);
      for (const {id,name,dps} of top) {
        if (lock.epoch !== sim.epoch || blocked() || screen() !== 'home') return null;
        const u = state.units[id];
        const entry = state.satellite.byUnit[id];
        const best = entry?.best || 0;
        if ((entry?.equipped || 0) !== best || best >= 10) continue;
        if (best===9) wornNine=true;
        const predicted = Math.round(soloReach(state,u,getBaseStats(u)));
        const tier = satelliteProgress(predicted).defeated;
        // A nine-roll median above the threshold can still lose most
        // fights. Price major single-step attempts on both sides of it.
        const review=best>0 && dps*30>=sim.damage*0.1 &&
          tier<=best+1 && predicted>=0.75*satelliteAngel(best+1)?.total;
        if (review) {
          const miss=misses[id];
          watch.push({id,best,predicted,
            ...(miss?.best===best && tier===best+1 ? {retryAt:miss.at} : {})});
        } else if (tier > best) {
          const oldBonus = best ? satelliteAngel(best).damage : 0;
          const improvement = (satelliteAngel(tier).damage - oldBonus) / (1 + oldBonus);
          const gain = dps * improvement / (sim.damage / 30);
          candidates.push({id,name,best,tier,gain,predicted});
        }
        await new Promise(resolve => setTimeout(resolve, 0));
      }
    }
    const lead=sim.units[0];
    const path=lead && soloReach && startSoloBattle && satelliteAngel && satelliteProgress &&
      planRaid(state,satelliteAngel,{...lead,share:lead.dps*30/sim.damage},candidates,
        id=>soloReach(state,state.units[id],getBaseStats(state.units[id])));
    const won=state.satellite?.raid?.best;
    // A worn ninth tier is no longer a promotion candidate, but can
    // still need a new price for the final qualification.
    let scoutTen=false;
    if (!path && [4,5,6,7].includes(won) && lead && satelliteAngel && state.satellite.byUnit?.[lead.id]?.equipped===10+won) {
      const next=satelliteAngel(11+won),need=won===4?10:won===5?13:won===6?16:20;
      const excluded=new Set(Array.from({length:10},(_,i)=>satelliteAngel(i+1)?.unitId));
      const ids=Object.keys(state.satellite.byUnit).filter(id=>!excluded.has(id) &&
        state.units[id]?.constellation>0 && state.satellite.byUnit[id].best===10);
      scoutTen=next?.rematch===true && next.members===need && next.order===11+won &&
        excluded.size===10 && !excluded.has(undefined) && ids.includes(lead.id) && ids.length>=need-(won===7?4:3) && ids.length<need;
    }
    const trainingDue=scoutTen || (!path && (won===2 || won===3) &&
      (wornNine || candidates.some(c=>c.tier===9)));
    const training=assess && trainingDue;
    const reserveRate=assess && !path && won===7 && lead && state.itemInventory?.crit_rate_up>=48 &&
      state.satellite.byUnit?.[lead.id]?.equipped===17 && rateRoom(state.units[lead.id],true)===0;
    const freeDue=!path && !!lead && (won===8 || won===9) && !!startSoloBattle && !!soloReach &&
      !!satelliteAngel && !!satelliteProgress && lead.dps*30>=sim.damage*.999999 &&
      state.satellite.byUnit?.[lead.id]?.equipped===10+won && rateRoom(state.units[lead.id],true)===0;
    const free=assess && freeDue;
    const needsEvidence=assess && (watch.length || path?.route.kind==='qualify' || training || reserveRate || free);
    const snapshot=needsEvidence ? combatSnapshot() : null;
    const stable=snapshot && initial===JSON.stringify(snapshot);
    // Only report field categories. Do not export an inconsistent pair
    // of snapshots or a partial comparison for the next decision.
    let drift=needsEvidence && !snapshot ? ['unavailable'] : undefined;
    if (snapshot && !stable) {
      const prior=JSON.parse(initial);
      if (!prior) drift=['unavailable'];
      else {
        const changed=(a,b)=>JSON.stringify(a)!==JSON.stringify(b);
        drift=['rows','stats'].filter(k=>changed(prior[k],snapshot[k]));
        const before=prior.world,after=snapshot.world;
        if (changed(before.units,after.units)) {
          const ids=new Set([...Object.keys(before.units),...Object.keys(after.units)]);
          for (const key of ['constellation','favoriteSeconds','permanentItemUses'])
            if ([...ids].some(id=>changed(before.units[id]?.[key],after.units[id]?.[key]))) drift.push(key);
          if (!drift.some(k=>['constellation','favoriteSeconds','permanentItemUses'].includes(k))) drift.push('units');
        }
        for (const key of ['equipment','stars','pinboard','satellite','relics','sacraments','room','achievements','itemInventory'])
          if (changed(before[key],after[key])) drift.push(key);
        if (!drift.length) drift.push('other');
      }
    }
    // A native qualification may still fail the independent frame trials.
    if (stable && (reserveRate || free)) snapshot.rateCapped=lead.id;
    if (stable && (training || path?.route.kind==='qualify') && [3,4,5,6,7].includes(won) && lead &&
        rateRoom(state.units[lead.id],true)===0)
      snapshot.rateCapped=lead.id;
    // Attach only in-bag Q6 gear after the ordinary combat control
    // matches. Unworn inventory does not enter the damage estimator.
    if (stable && ((training && (won===6 || won===7)) || reserveRate) && snapshot.rateCapped) {
      snapshot.pool={};
      for (const id of Object.keys(snapshot.world.units)) {
        const owner=state.equipment?.byUnit?.[id];
        if (!owner || owner.pending || state.satellite.byUnit[id]?.best===10) continue;
        const pool=owner.items.filter(t=>t.quality===6 && (t.slot==='weapon' || (won===7 && t.slot==='jewel')) &&
          eligibleGear({unitId:id,slot:t.slot,from:owner.equipped[t.slot],to:t.instanceId}));
        if (pool.length) snapshot.pool[id]=pool;
      }
    }
    if (stable && path?.route.kind==='qualify' && path.best===9) {
      const id=path.id,owner=state.equipment?.byUnit?.[id];
      if (owner?.items) snapshot.pool={[id]:owner.items.filter(t=>t.slot==='weapon' &&
        eligibleGear({unitId:id,slot:t.slot,from:owner.equipped.weapon,to:t.instanceId}))};
    }
    return { damage:sim.damage, samples, candidates:candidates.sort((a,b) => b.gain-a.gain),
      ...(path?{path}:{}),...(watch.length?{watch}:{}),...(training?{training}:{}),
      ...(!assess && (trainingDue || freeDue)?{trainingPending:true}:{}),...(free?{free}:{}),
      ...(reserveRate?{reserveRate:true}:{}),...(drift?{drift}:{}),
      ...(stable ? {snapshot,dps:Object.fromEntries(sim.units.map(u=>[u.id,u.dps]))} : {}) };
  }
  return { snapshot, click, simulation, swap, forecast, dose, doseReceipt, combatSnapshot, powerInputs, carrySnapshot, sameClock, pin, projectPin, plate, recruits, wear };
}

// On-demand read for the encounter audit. Never roll the game's random stream.
export function encounterProfile(state,spawn,targets,meetings,isSpecial,starUnit,roomCd,weights,probabilities,compareStars=false,
    referenceDamage,hp,quality,starQuality,finalRate,collection,globalAttack,targetMultiplier,observed=[],nativeLimit,available,zenithTier,canHunt=(_w,u)=>u.constellation>0,gearSpace) {
  const s=this.snapshot();
  if (s.focused || s.paused || s.view!=='home' || s.mode!=='normal') return null;
  const hunted=targets(),star=starUnit(state),cd=roomCd(state);
  const search=s.collection?.search;
  const units=Object.values(state.units);
  function distribution(unlocked,chosen=star) {
    const pool=meetings(units.filter(u=>hunted.includes(u.id) || unlocked.includes(u.rare) && !isSpecial(u.id)));
    const odds=probabilities(pool,weights(spawn,unlocked),hunted,chosen,cd);
    if (odds.length!==pool.length || !odds.every(v=>Number.isFinite(v) && v>=0 && v<=1) ||
        Math.abs(odds.reduce((a,b)=>a+b,0)-1)>1e-9) throw new Error('Invalid encounter probabilities');
    const rarity={};
    const selected=[];
    for (const [i,u] of pool.entries()) {
      rarity[u.rare]=(rarity[u.rare] || 0)+odds[i];
      if (hunted.includes(u.id) || star===u.id || chosen===u.id || cd?.id===u.id || search?.id===u.id)
        selected.push({name:u.name,rare:u.rare,chance:odds[i],hunt:hunted.includes(u.id),
          star:chosen===u.id,cd:cd?.id===u.id,search:search?.id===u.id});
    }
    return {pool:pool.length,rarity,selected};
  }
  const unlocked=state.unlockedRares;
  if (['slots','hunt','economy'].includes(compareStars)) {
    const capacity=nativeLimit?.(state) ?? s.collection?.huntLimit;
    if (!Number.isSafeInteger(capacity) || capacity<1) return null;
    const raw=[state.equipment?.targetUnitId,...(state.equipment?.extraTargetUnitIds || [])].filter(Boolean);
    if (JSON.stringify(hunted)!==JSON.stringify(raw) || new Set(raw).size!==raw.length ||
        hunted.length>capacity || (compareStars==='slots' && hunted.length===capacity) ||
        (search && !hunted.includes(search.id))) return null;
    // The native hunt selector admits recruited special units. Only
    // selected ones enter a particular encounter pool. Align all tables
    // to one roster, leaving absent units at exactly zero.
    const eligible=u=>u.constellation>0 && unlocked.includes(u.rare) && canHunt(state,u);
    const pool=meetings(units.filter(u=>hunted.includes(u.id) || eligible(u) ||
      (unlocked.includes(u.rare) && !isSpecial(u.id))));
    const hidden=new Set(pool.filter(u=>isSpecial(u.id)).map(u=>u.id));
    const first=pool.findIndex(u=>u.id===hunted[0]);
    const goal=search ? pool.findIndex(u=>u.id===search.id) : -1;
    if ((hunted.length && first<0) || (search && goal<0)) return null;
    const table=ids=>{
      const included=u=>!hidden.has(u.id) || ids.includes(u.id);
      const active=pool.filter(included);
      const odds=probabilities(active,weights(spawn,unlocked),ids,star,cd);
      if (odds.length!==active.length || !odds.every(p=>Number.isFinite(p) && p>=0 && p<=1) ||
          Math.abs(odds.reduce((a,b)=>a+b,0)-1)>1e-9) throw new Error('Invalid encounter probabilities');
      let i=0;
      return pool.map(u=>included(u)?odds[i++]:0);
    };
    const baseline=table([...hunted]);
    if (compareStars==='economy') {
      const firstGear=u=>{
        const owner=state.equipment.byUnit?.[u.id];
        return hidden.has(u.id) && owner?.found===0 && owner.items?.length===0 &&
          owner.inbox?.length===0 && !owner.pending && !owner.equipped?.jewel && !owner.equipped?.weapon;
      };
      const seekJewel=u=>{
        const o=state.equipment.byUnit?.[u.id];
        if (!o?.equipped?.jewel || o.pending || o.inbox?.length || !(gearSpace?.(state.equipment,u.id)>=2)) return false;
        const current=o.items.find(i=>i.instanceId===o.equipped.jewel);
        return !!current && !current.locked && !current.legacy && current.quality>=1 &&
          current.quality<6 && !o.items.some(i=>i.slot==='jewel' && i.quality>=6);
      };
      const listed=pool.map(u=>({id:u.id,name:u.name,rare:u.rare,hp:hp[u.rare],seekJewel:seekJewel(u),
        eligible:eligible(u),targetOnly:hidden.has(u.id),firstGear:firstGear(u),
        raised:!!state.zenith?.units?.[u.id],tier:zenithTier(state,u),
        missing:available(state,u).map(kind=>({kind,wins:state.collectionSearch.progress[kind+':'+u.id] || 0}))}));
      return {capacity,hunted,star,cd,listed,baseline,search,weights:weights(spawn,unlocked),
        quality:quality(state),targetMultiplier,boards:s.collection.boards.map(({board,pin,sticker})=>({board,pin,sticker}))};
    }
    const tiers=pool.map(u=>zenithTier?.(state,u) || null);
    const chance=(odds,tier)=>odds.reduce((sum,p,i)=>sum+(tiers[i]===tier?p:0),0);
    const active=hunted.map(id=>{
      const i=pool.findIndex(u=>u.id===id),unit=state.units[id];
      const missing=available?.(state,unit) || [];
      return {id,name:unit.name,chance:baseline[i],missing:missing.map(kind=>({kind,
        wins:state.collectionSearch?.progress?.[kind+':'+id] || 0}))};
    });
    if (active.some(u=>!(u.chance>0))) return null;
    const options=[];
    for (const [i,u] of pool.entries()) {
      if (hunted.length===capacity || hunted.includes(u.id) || !eligible(u)) continue;
      const odds=table([...hunted,u.id]);
      options.push({id:u.id,name:u.name,rare:u.rare,first:odds[first] ?? 0,before:baseline[i],after:odds[i],
        stars:state.stars?.byUnit?.[u.id]?.count || 0,tier:tiers[i],
        tierBefore:tiers[i]?chance(baseline,tiers[i]):0,tierAfter:tiers[i]?chance(odds,tiers[i]):0,
        searchChance:search?odds[goal]:null});
    }
    return {capacity,hunted,active,star,cd:cd?.id,search,first:baseline[first] ?? 0,
      searchChance:search?baseline[goal]:null,options};
  }
  if (compareStars) {
    const pool=meetings(units.filter(u=>hunted.includes(u.id) || unlocked.includes(u.rare) && !isSpecial(u.id)));
    const listed=pool.map(u=>({id:u.id,name:u.name,count:state.stars?.byUnit?.[u.id]?.count || 0}));
    const choices=[...new Set([star,...listed.filter(u=>u.count>0 && u.count<200 &&
      state.units[u.id].constellation>0 && unlocked.includes(state.units[u.id].rare)).map(u=>u.id)])];
    const cases=choices.map(id=>{
      const odds=probabilities(pool,weights(spawn,unlocked),hunted,id,cd);
      if (odds.length!==pool.length || !odds.every(p=>Number.isFinite(p) && p>=0 && p<=1) ||
          Math.abs(odds.reduce((a,b)=>a+b,0)-1)>1e-9) throw new Error('Invalid encounter probabilities');
      return {id,odds};
    });
    let damageLevels;
    if (referenceDamage!==undefined) {
      const q=quality(state),attack=collection(state).attack;
      if (!(Number.isFinite(referenceDamage) && referenceDamage>0 && Number.isFinite(q) &&
          Number.isFinite(attack) && attack>=0 && Number.isFinite(targetMultiplier) && targetMultiplier>=1))
        throw new Error('Missing star yield inputs');
      // Scale the 30 s reference to a normal 10 s fight. No reel,
      // FEVER, extra enemy multiplier, or guaranteed drops in this model.
      damageLevels=[0.65,1,1.35].map(k=>Math.round(referenceDamage*k/3));
      if (!damageLevels.every(Number.isInteger) || !Array.isArray(observed) ||
          observed.length>6 || (observed.length && observed.length<3) ||
          !observed.every(v=>Number.isInteger(v) && v>0)) throw new Error('Invalid normal damage window');
      for (const u of listed) {
        const health=hp[state.units[u.id].rare];
        if (!(Number.isFinite(health) && health>0)) throw new Error('Missing enemy health');
        const acquisition=hunted.includes(u.id)?targetMultiplier:1;
        u.global=(globalAttack(u.count+1)-globalAttack(u.count))/(1+attack);
        const rate=(damage,matches)=>damage<health?0:
          finalRate({overkill:damage/health,acquisition,qualityBonus:starQuality(q,matches),matches});
        u.drops=damageLevels.map(damage=>[rate(damage,false),rate(damage,true)]);
        if (observed.length) u.observed=[false,true].map(matches=>
          observed.reduce((sum,d)=>sum+rate(d,matches),0)/observed.length);
      }
    }
    return {active:star,revision:state.stars.revision,listed,cases,hunted,search,cd:cd?.id || null,
      ...(damageLevels?{damageLevels}:{}),...(observed.length?{observed}:{})};
  }
  const current=distribution(unlocked);
  const withLR=unlocked.includes(4) && !unlocked.includes(5) ? distribution([...unlocked,5]) : undefined;
  // Resolve eligibility against a private selection. Retain the previous
  // target in both lists so the cost of changing focus stays visible.
  let withSearchStar;
  if (search?.id && search.id!==star && hunted.includes(search.id) &&
      state.stars?.byUnit?.[search.id]?.count>0 && unlocked.includes(state.units[search.id]?.rare)) {
    const candidate=starUnit({...state,stars:{...state.stars,selectedUnitId:search.id}});
    if (candidate===search.id) withSearchStar=distribution(unlocked,candidate);
  }
  return {search,current,withLR,withSearchStar};
}

// Commit one choice through the vault's own selector and persistence
// callback. No vault opening, sounds, or changes to equipment or collection.
export async function changeStar(state,select,onSelect,targets,active,req) {
  const s=this.snapshot();
  const {from,to,guard,revision,hunt,search}=req;
  const sameTargets=()=>JSON.stringify(targets())===JSON.stringify(hunt);
  if (!from || from===to || s.focused || s.paused || s.view!=='home' || s.mode!=='normal' ||
      s.phase!=='result' || !(s.resultLeft>=4) || s.skillActive || s.fever.running ||
      s.fever.ready || s.fever.charge>=1750 || s.invites.length ||
      s.waiting?.some(([,n])=>n<=40) || !sameTargets() ||
      ['epoch','endTick','levels','equipped','progress','formation'].some(k=>s[k]!==guard[k]) ||
      state.stars.selectedUnitId!==from || active(state)!==from || state.stars.revision!==revision ||
      !(state.units[to]?.constellation>0) || !(state.stars.byUnit[to]?.count>0) ||
      !state.unlockedRares.includes(state.units[to].rare) ||
      JSON.stringify(search)!==JSON.stringify(s.collection?.search)) return null;
  const stable=()=>JSON.stringify([state.favoriteUnitId,state.collectionSearch,state.stars.byUnit]);
  const before=stable();
  if (!select(state.stars,to)) return null;
  await onSelect();
  return {verified:active(state)===to && state.stars.selectedUnitId===to &&
    state.stars.revision===revision+1 && sameTargets() && before===stable()};
}

// The native selector evicts the oldest entry on overflow. Check the raw
// order and the effective targets inside the same turn as the callback.
export async function manageHunt(state,setHunt,onChange,save,req,limit,available,targets,canHunt,stopHunt,set,remove) {
  const s=this.snapshot(),{action,id,kind,ids,search,epoch,endTick,star,capacity}=req;
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const raw=()=>[state.equipment.targetUnitId,...(state.equipment.extraTargetUnitIds || [])].filter(Boolean);
  const unit=state.units[id],target=state.collectionSearch?.target;
  // Near FEVER only replace an earned guarantee inside an unchanged full
  // roster. The same native eligibility, rehearsal and save checks follow.
  const {earned}=req;
  if (earned && (action!=='optimize' || !Array.isArray(ids) || ids.length!==capacity ||
      !same(req.next,ids) || search!==null || target!==null || !req.goal ||
      req.goal.id===earned.id || !ids.includes(earned.id) || !(s.resultLeft>=5) ||
      !(s.collection?.copies?.[earned.id]?.[earned.kind]>0) ||
      s.collection?.copies?.[req.goal.id]?.[req.goal.kind]!==0)) return null;
  if (s.fever.running || req.feverRound!=null) {
    const current=state.battleCollectionSearch;
    if (!earned || !s.fever.running || !Number.isSafeInteger(req.feverRound) ||
        req.feverRound<1 || req.feverRound>9 || req.feverRound!==s.fever.round ||
        state.battleFever!==req.feverRound || s.fever.charge!==0 || !(s.resultLeft>=6) ||
        !current || current.unitId!==earned.id || current.kind!==earned.kind) return null;
  }
  if (!id || !Array.isArray(ids) || new Set(ids).size!==ids.length || s.epoch!==epoch ||
      s.endTick!==endTick || s.focused || s.paused || s.skillActive || s.fever.ready ||
      !(s.fever.charge<(earned?1790:1750)) || s.view!=='home' || s.mode!=='normal' || s.phase!=='result' ||
      !(s.resultLeft>=3) || s.invites.length || s.waiting?.some(([,n])=>n<=40) ||
      !same(ids,raw()) || !same(ids,targets(state)) || capacity!==limit(state) ||
      !same(search,s.collection?.search) || (target && !ids.includes(target.unitId)) ||
      star!==state.stars.selectedUnitId || !(unit?.constellation>0) || !canHunt(state,unit)) return null;
  if (action==='optimize') {
    const {next,goal,choices,boardRevision,starRevision,q6Pursuit=[]}=req;
    const eligible=Object.values(state.units).filter(u=>u.constellation>0 && canHunt(state,u) &&
      state.unlockedRares.includes(u.rare)).length;
    if (s.collection.revision!==boardRevision || s.collection.starRevision!==starRevision ||
        !Array.isArray(next) || next.length!==Math.min(capacity,eligible) || next[0]!==id ||
        new Set(next).size!==next.length || !same(next,[...ids.filter(k=>next.includes(k)),
          ...next.filter(k=>!ids.includes(k))]) ||
        next.some(k=>!(state.units[k]?.constellation>0) || !canHunt(state,state.units[k]) ||
          !state.unlockedRares.includes(state.units[k].rare)) ||
        !Array.isArray(q6Pursuit) || q6Pursuit.some(k=>{
          const o=state.equipment.byUnit?.[k];
          return !next.includes(k) || !o || o.pending || o.inbox?.length ||
            o.items.some(i=>i.slot==='jewel' && i.quality>=6);
        }) ||
        (goal && (!next.includes(goal.id) || !available(state,state.units[goal.id]).includes(goal.kind))) ||
        (target && !goal && next.includes(target.unitId))) return null;
    // A natural first copy may arrive for a queued (inactive) owner
    // during pricing. Do not save a rotation containing a spent choice.
    if (choices && (!Array.isArray(choices) || new Set(choices.map(x=>x.id)).size!==choices.length ||
        choices.some(x=>!next.includes(x.id) || !available(state,state.units[x.id]).includes(x.kind)) ||
        !choices.some(x=>x.id===goal?.id && x.kind===goal?.kind))) return null;
    const changed=goal && (goal.id!==target?.unitId || goal.kind!==target?.kind);
    if (same(ids,next) && !changed) return null;
    const stable=()=>JSON.stringify([state.favoriteUnitId,state.stars.selectedUnitId,state.collectionSearch.progress]);
    const before=stable();
    const apply=(add,drop)=>{
      for (const k of ids) if (!next.includes(k) && !drop(k)) return false;
      for (const k of next) if (!ids.includes(k) && !add(k,'')) return false;
      return !changed || add(goal.id,goal.kind);
    };
    const matches=world=>{
      const value=world.collectionSearch.target;
      return same(targets(world),next) && value?.unitId===goal?.id && value?.kind===goal?.kind &&
        same(world.collectionSearch.progress,state.collectionSearch.progress);
    };
    // Prove the exact native transition on isolated containers first.
    // No await between the final focus check and the last UI callback.
    const copy={...state,equipment:{...state.equipment,extraTargetUnitIds:[...ids.slice(1)]},
      collectionSearch:structuredClone(state.collectionSearch)};
    if (!apply((k,v)=>set(copy,k,v),k=>remove(copy,k)) || !matches(copy)) return null;
    if (!apply(setHunt,stopHunt) || !matches(state)) return {verified:false};
    onChange();
    const saved=await save();
    return {verified:saved!==false && same(raw(),next) && matches(state) && stable()===before};
  }
  const append=action==='append';
  if (append) {
    if (kind!=='' || ids.includes(id) || ids.length>=capacity || !state.unlockedRares.includes(unit.rare)) return null;
  } else if (action!=='search' || target!==null || !ids.includes(id) ||
      !available(state,unit).includes(kind)) return null;
  const expected=append?[...ids,id]:ids;
  const stable=()=>JSON.stringify([state.favoriteUnitId,state.stars.selectedUnitId,state.collectionSearch.progress]);
  const before=stable(),expectedTarget=append?structuredClone(target):{unitId:id,kind};
  if (!setHunt(id,kind)) return null;
  onChange();
  await save();
  const t=state.collectionSearch.target;
  return {verified:same(expected,raw()) && same(expected,targets(state)) && stable()===before &&
    t?.unitId===expectedTarget?.unitId && t?.kind===expectedTarget?.kind,id,kind,name:unit.name};
}

// Use only the inventory's own selector and save callbacks. Never add a
// hunted unit, replace an active search or write encounter counters.
export async function selectSearch(state,setHunt,onChange,save,{id,kind,epoch,endTick}) {
  const s=this.snapshot();
  if (!id || s.epoch!==epoch || s.endTick!==endTick || s.focused || s.paused || s.skillActive ||
      s.view!=='home' || s.mode!=='normal' || s.phase!=='result' || !(s.resultLeft>=3) ||
      s.invites.length || s.fever.running || s.fever.ready ||
      state.collectionSearch?.target!==null || state.equipment.targetUnitId!==id ||
      state.equipment.extraTargetUnitIds?.length || state.favoriteUnitId!==id ||
      !(state.units[id]?.constellation>0) || !(state.pinboard.pins[id]>0)) return null;
  if (kind==='sticker') {
    if (state.pinboard.stickers[id] || !s.collection?.boards.some(b=>b.sticker>0)) return null;
  } else {
    if (!['sacrament','relic'].includes(kind) || state.stars.selectedUnitId!==id ||
        !state.stars.byUnit?.[id]?.count || !state.pinboard.stickers[id] ||
        !state.room?.cds?.[id] || !state.room?.plates?.[id] || !state.room?.lamps?.[id] ||
        !state.sacraments?.byUnit || !state.relics?.byUnit || state[kind+'s'].byUnit[id]?.count ||
        (kind==='relic' && !state.sacraments.byUnit[id]?.count) ||
        s.fever.charge>=1750 || s.waiting?.some(([,n])=>n<=40)) return null;
  }
  const star=state.stars.selectedUnitId;
  const progress=JSON.stringify(state.collectionSearch.progress);
  if (!setHunt(id,kind)) return null;
  onChange();
  await save();
  const t=state.collectionSearch.target;
  const verified=t?.unitId===id && t.kind===kind && state.equipment.targetUnitId===id &&
    !state.equipment.extraTargetUnitIds?.length && state.favoriteUnitId===id &&
    state.stars.selectedUnitId===star && JSON.stringify(state.collectionSearch.progress)===progress;
  return {verified,id,kind,name:state.units[id].name};
}

// Commit one complete, previously measured formation through the game's
// formation screen handler. No intermediate layout, synthetic input or save edit.
export function commitRows(state,apply,positionsFromCells,bonuses,request) {
  const {before,after,guard,undo}=request;
  const safe=()=>{
    const s=this.snapshot();
    return !s.paused && !s.focused && !s.skillActive && s.view==='home' && s.mode==='normal' &&
      s.phase==='result' && s.resultLeft>=1.5 && !s.invites.length && !s.fever.running && !s.fever.ready &&
      ['epoch','formation','progress','equipped','levels','endTick','roster'].every(k=>s[k]===guard[k]);
  };
  if (!safe() || !before.length || before.length!==after.length) return null;
  const all=Object.values(state.units);
  const old=new Map(all.map(u=>[u.id,{position:u.position,element:u.element}]));
  const desired=new Map(after.map(u=>[u.id,u]));
  if (desired.size!==after.length || new Set(before.map(u=>u.id)).size!==before.length) return null;
  const matches=({id,position,element})=>state.units[id]?.position===position && state.units[id].element===element;
  if (!before.every(u=>matches(u) && desired.has(u.id) && state.units[u.id].constellation>0)) return null;
  const slots=new Set(before.map(u=>u.position));
  const cells=[],elements={};
  for (const u of all) {
    const next=desired.get(u.id);
    const pos=next ? next.position : u.position;
    if (!Number.isSafeInteger(pos) || pos<0 || pos>=all.length || cells[pos]) return null;
    if (next && (!slots.has(pos) || !u.elementOptions.includes(next.element))) return null;
    if (u.constellation>0) cells[pos]=u.id;
    if (next && u.element!==next.element) elements[u.id]=next.element;
  }
  const places=positionsFromCells(cells,all);
  if (all.some(u=>places.get(u.id)!==(desired.get(u.id)?.position ?? u.position))) return null;
  const owned=all.filter(u=>u.constellation>0);
  const rows=group=>bonuses(group,new Map(group.map(u=>[u.position,u])));
  const previous=rows(owned);
  const proposed=owned.map(u=>({...u,...desired.get(u.id)}));
  const planned=rows(proposed);
  // A measured pair exchange can strengthen an existing row. Any
  // switches must be legal and leave all native bonuses in place.
  const owners=new Map(before.map(u=>[u.position,u.id]));
  const support=request.support && planned.size===previous.size &&
    (before.length===2 || ([2,3,4].includes(request.pairs) && before.length===2*request.pairs)) &&
    before.every(u=>{
      const to=desired.get(u.id).position;
      return to!==u.position && desired.get(owners.get(to))?.position===u.position;
    });
  const differs=([i,b])=>JSON.stringify(b.multipliers)!==JSON.stringify(planned.get(i)?.multipliers);
  if (!undo && request.conversion) {
    const {row,from,to}=request.conversion;
    const onRow=u=>Math.floor(u.position/5)===row;
    const color=(group,expected)=>{
      const line=group.filter(onRow);
      return line.length===5 && line.some(u=>u.element===expected) &&
        line.every(u=>u.element===expected || u.element==='light');
    };
    const moves=before.filter(u=>desired.get(u.id).position!==u.position);
    const changed=[...previous].filter(differs);
    if (!request.support || request.pairs || !Number.isSafeInteger(row) ||
        planned.size!==previous.size || !planned.has(row) || changed.length!==1 || changed[0][0]!==row ||
        from===to || !color(owned,from) || !color(proposed,to) || before.length<3 ||
        moves.length!==2 || moves.filter(onRow).length!==1 ||
        !moves.every((u,i)=>desired.get(u.id).position===moves[1-i].position &&
          (!onRow(u) || desired.get(u.id).element===u.element)) ||
        !before.every(u=>moves.includes(u) || (onRow(u) && u.element===from && desired.get(u.id).element===to)))
      return null;
  } else if (!undo && ((!support && planned.size<=previous.size) || [...previous].some(differs))) return null;
  if (!safe() || !apply({cells,elements})) return null;
  const current=rows(owned);
  const verified=all.every(u=>matches({id:u.id,...(desired.get(u.id)??old.get(u.id))})) &&
    current.size===planned.size && [...planned].every(([i,b])=>
      JSON.stringify(b.multipliers)===JSON.stringify(current.get(i)?.multipliers));
  return {verified,from:previous.size,to:current.size};
}

// Native upgrade and normal post-upgrade callbacks. No detail screen,
// ceremony, simulated input, inventory assignment or save-file edits.
export async function zenithAction(state,tier,can,write,reach,refund,sync,dirty,owned,refresh,note,save,q) {
  const s=this.snapshot();
  if (!s.zenith || s.paused || s.focused || s.skillActive || s.view!=='home' ||
      s.mode!=='normal' || s.invites.length || s.fever.ready || s.fever.running || s.epoch!==q.epoch) return null;
  if (q.action==='list') return owned().filter(u=>can(state,u)).map(u=>({id:u.id,tier:tier(u)}));
  const u=state.units[q.id],z=state.zenith;
  if (!u || !can(state,u) || tier(u)!==q.tier || z.stock[q.tier]!==q.stock || !(q.stock>=1) ||
      !Number.isSafeInteger(q.stock) || s.phase!=='result' || !(s.resultLeft>=1.5) ||
      !['progress','levels','formation','equipped','endTick','roster'].every(k=>s[k]===q[k])) return null;
  const copy={...u};
  if (!write(copy)) return null;
  if (q.action==='preview') {
    if (![8,40].includes(q.samples)) return null;
    const sim=await this.simulation([],q.samples,null,null,30,null,null,false,q.favoriteTimes,q.endTick,copy);
    return sim && {damage:sim.damage,epoch:sim.epoch};
  }
  if (q.action!=='apply' || !Array.isArray(q.panels) || q.panels.length!==2 ||
      !q.panels.every((p,i)=>p.samples===[8,40][i] && Number.isFinite(p.base) &&
        Number.isFinite(p.damage) && p.base>0 && p.damage>p.base*(1+1e-10))) return null;
  const result=reach(state,u.id);
  if (!result) return null;
  const returned=refund(state);
  sync();
  dirty();
  refresh(owned(),state.traitClockMs);
  note();
  save();
  const verified=result.unitId===q.id && result.tier===q.tier && z.stock[q.tier]===q.stock-1 &&
    Object.hasOwn(z.units,q.id) && u.trait?.value===copy.trait?.value &&
    ['baseAttack','baseSpeed','baseCritRate','baseCritMult'].every(k=>u[k]===copy[k]);
  return {verified,returned,opened:result.opened,remaining:z.stock[q.tier],name:u.name};
}

// Called in the renderer in the same synchronous turn as click(). Never
// use localized labels to infer the proposed slot or the two instance IDs.
export function checkedRecommendation(request,recent,screen,state,placeOf,outlook,received,meanSupport) {
  const s=this.snapshot();
  if (request.action!=='equip' || s.paused || s.focused || s.epoch!==request.epoch ||
      s.view!=='bulk' || s.mode!=='normal' || !Array.isArray(request.bestUnits) ||
      JSON.stringify(s.bestUnits)!==JSON.stringify(request.bestUnits)) return {success:false};
  const checks=[],windows=[];
  const now=Date.now(),previous=this.weaponWindows;
  const ids=request.bestUnits;
  for (const change of recent) {
    const {unitId:id,slot,from,to}=change;
    const unit=state.units[id],owner=state.equipment.byUnit[id];
    const measured=Array.isArray(change.retention) && change.retention.length===2 &&
      change.retention.every(g=>Number.isFinite(g) && g>=.01) && Date.now()<change.expires;
    if (change.retention!==undefined && !measured) continue;
    if ((slot!=='weapon' && !(measured && slot==='jewel')) || !from || !to || from===to ||
        checks.some(c=>c.id===id) || !ids.includes(id) ||
        ids.indexOf(id)!==ids.lastIndexOf(id) || id===request.omitOwner || id===request.omitPartner ||
        request.omitInactive?.includes(id) || !(unit?.constellation>0) || owner?.equipped?.[slot]!==from ||
        !Array.isArray(owner.items)) continue;
    const pair=[from,to].map(key=>owner.items.filter(x=>x.instanceId===key));
    if (pair.some(xs=>xs.length!==1)) continue;
    const items=pair.flat();
    if (items.some(x=>x.ownerUnitId!==id || x.slot!==slot || x.legacy || x.locked)) continue;
    // Only a verified A-B-A cycle can nominate two ordinary Q6 weapons.
    // Never apply the rule to a first reversal, a mixed pair or an ability.
    const six=slot==='weapon' && !measured && change.repeated===true && !owner.pending &&
      items.every(x=>x.quality===6 && x.signature==null && x.firstSpecial===false &&
        x.specialEffect==null && x.secondSpecialEffect==null && Array.isArray(x.extraSpecialEffects) &&
        !x.extraSpecialEffects.length && !x.reforge && !x.autoSalvage && x.legacyBonuses==null);
    if (!six && !items.every(x=>x.quality>=1 && x.quality<=5)) continue;
    const row=screen?.rows?.find(x=>x.unitId===id && x.slot===slot && x.from===from && x.to===to);
    if (!row || row.losesOwn || (!measured && row.ability!==false) || !screen.chosen?.has(row) ||
        !screen.root?.contains(row.node) || row.node?.dataset?.unit!==id ||
        row.node.getAttribute('aria-checked')!=='true') continue;
    if (measured) {
      checks.push({id,name:unit.name,slot,retention:change.retention,hold:true});
      continue;
    }
    const context=placeOf(unit),panel=context?.support;
    // Newer builds pass a single native mean to the advisor. Recover
    // the original moments only if the full mean exactly reproduces it.
    if (!Array.isArray(panel)) continue;
    const averaged=panel.length===1;
    if (averaged && (typeof received?.of!=='function' || typeof meanSupport!=='function')) continue;
    const samples=averaged ? received.of(id) : panel;
    if (!Array.isArray(samples) || samples.length!==28) continue;
    if (averaged && (!samples.every(Array.isArray) ||
        JSON.stringify(meanSupport(samples))!==JSON.stringify(panel))) continue;
    const score=(moments,supportRate=context.supportRate)=>{
      const support=averaged ? meanSupport(moments) : moments;
      const [r]=outlook(state.equipment,[unit],()=>({...context,support,supportRate}),[change]);
      return r?.unitId===id && r.slot===slot && r.from===from && r.to===to &&
        r.ability===false && !r.losesOwn ? r.gain : null;
    };
    const gains=[score(samples),score(samples.slice(0,14)),score(samples.slice(14))];
    if (!gains.every(Number.isFinite)) continue;
    if (six && (!(row.gain>0) || !Number.isFinite(row.gain) || Math.abs(row.gain-gains[0])>1e-9)) continue;
    const check={id,name:unit.name,gains,hold:gains[1]*gains[2]<0,
      ...(averaged?{moments:28}:{}),...(six?{quality:6}:{})};
    // After an observed A-B-A cycle the two halves can still hide
    // disagreement. Do not penalize one small dissenting block.
    if (change.repeated && !check.hold) {
      const blocks=[0,7,14,21].map(i=>score(samples.slice(i,i+7)));
      if (blocks.every(Number.isFinite)) {
        check.blocks=blocks;
        check.hold=gains[0]<=0 || blocks.filter(g=>g<=0).length>=2 ||
          Math.min(...blocks)<=-gains[0];
      }
    }
    // The native support history is a rolling array of 28 moments.
    // Keep the moment identities in this binding only. Empty moments
    // may share a sentinel. Require different non-empty observations
    // and enough accumulated battle time to cover a whole window.
    const rate=context.supportRate,clock=state.traitClockMs;
    if (!check.hold && gains[0]>0 && s.formation && Number.isFinite(clock) &&
        Number.isFinite(rate) && rate>=0 && samples.every(Array.isArray) && samples.some(v=>v.length)) {
      const last=previous?.get(id),jewel=owner.equipped.jewel;
      if (change.repeated && check.blocks && last?.from===to && last.to===from && last.jewel===jewel &&
          last.epoch===s.epoch && last.formation===s.formation && now>last.at && now-last.at<=1800000 &&
          clock-last.clock>=28*4300 && !samples.some(v=>v.length && last.samples.includes(v))) {
        // Current unit, slots and stats on both panels. The older
        // support can veto a repeat, never grant a new recommendation.
        const prior=score(last.samples,last.rate);
        if (Number.isFinite(prior)) {
          check.prior=prior;
          if (prior<0) {
            const pooled=score([...last.samples,...samples],(rate+last.rate)/2);
            if (Number.isFinite(pooled)) {
              check.pooled=pooled;
              if (pooled<=0) check.hold=true;
            }
          }
        }
      }
      if (!check.hold) windows.push([id,{from,to,jewel,at:now,clock,rate,samples:samples.slice(),
        epoch:s.epoch,formation:s.formation}]);
    }
    checks.push(check);
  }
  const omitted=checks.filter(c=>c.hold).map(c=>c.id);
  const keep=ids.some(id=>id!==request.omitOwner && id!==request.omitPartner && !request.omitInactive?.includes(id) && !omitted.includes(id));
  const action=keep?'equip':'cancel';
  const success=this.click({...request,action},omitted);
  if (success && action==='equip' && windows.length) {
    const memory=this.weaponWindows??=new Map();
    for (const [id,record] of windows) memory.set(id,record);
  }
  return {action,checks,omitted,success};
}

export async function bind(cdp) {
  let quote;
  const props = object => cdp.send('Runtime.getProperties', { objectId: object.objectId, ownProperties: true });
  const f = await cdp.send('Runtime.evaluate', { expression: 'window.__astralAudioDiagnostics' });
  if (f.result.type !== 'function') throw new Error('Renderer not ready');
  async function moduleVars(fn) {
    const scopes = (await props(fn)).internalProperties?.find(p => p.name === '[[Scopes]]');
    if (!scopes) return [];
    const module = (await props(scopes.value)).result.find(p => p.value.description === 'Module');
    return module ? (await props(module.value)).result : [];
  }
  const vars = await moduleVars(f.result);
  const huntSetter=vars.find(p=>p.name==='setEquipmentHunt')?.value;
  const huntScope=huntSetter?.objectId ? await moduleVars(huntSetter) : [];
  function huntInputs(names) {
    return names.map(name=>{
      const objectId=[...vars,...huntScope].find(p=>p.name===name && p.value?.type==='function')?.value.objectId;
      if (!objectId) throw new Error('Missing collection rule '+name);
      return {objectId};
    });
  }
  async function itemHandler() {
    const ui = vars.find(p => p.name === 'challengeUI')?.value;
    if (!ui?.objectId) return;
    const open = (await props(ui)).result.find(p => p.name === 'openItems')?.value;
    if (open?.type !== 'function') return;
    const scopes = (await props(open)).internalProperties?.find(p => p.name === '[[Scopes]]');
    if (!scopes) return;
    const scope = (await props(scopes.value)).result.find(p => p.value.description === 'Closure (createChallengeUI)');
    if (!scope) return;
    const handler = (await props(scope.value)).result.find(p => p.name === 'onUse')?.value;
    if (handler?.type === 'function') return handler.objectId;
  }
  const useId = await itemHandler();
  async function collectionHandlers(name,factory,action) {
    const ui=vars.find(p=>p.name===name)?.value;
    if (!ui?.objectId) return [];
    const open=(await props(ui)).result.find(p=>p.name==='open')?.value;
    if (open?.type!=='function') return [];
    const scopes=(await props(open)).internalProperties?.find(p=>p.name==='[[Scopes]]');
    if (!scopes) return [];
    const list=(await props(scopes.value)).result;
    const read=async name=>{
      const entry=list.find(p=>p.value.description===name);
      return entry ? (await props(entry.value)).result : [];
    };
    const module=await read('Module');
    const callbacks=await read('Closure ('+factory+')');
    const fn=(scope,key)=>scope.find(p=>p.name===key && p.value.type==='function')?.value.objectId;
    return [fn(module,action),fn(callbacks,'onChange'),fn(callbacks,'save'),
      action==='placePin' ? fn(module,'pinUnitBonuses') : fn(vars,'roomPlateGrowth')];
  }
  const boardIds=await collectionHandlers('pinboardUI','createPinboardUI','placePin');
  const roomIds=await collectionHandlers('roomUI','createRoomUI','hangPlate');
  const allSolo = vars.find(p=>p.name==='challengeAllSolo')?.value;
  if (allSolo?.objectId) vars.push(...(await moduleVars(allSolo)).filter(p=>p.name==='soloReach'));
  const args = ['gameState','invitationRows','getJoinLevel','isAnyModalOpen','getChallengeStage',
    'getUnlockedChallengeStage'].map(name => {
    const objectId = vars.find(p => p.name === name)?.value?.objectId;
    if (!objectId) throw new Error('Unsupported game version, missing ' + name);
    return { objectId };
  });
  for (const name of ['estimateDpsByUnit','getBaseStatsWithConstellation','computeRowElementBonuses','performSwap',
    'soloReach','satelliteProgress','satelliteAngel','startSoloBattle']) {
    const objectId = vars.find(p => p.name === name)?.value?.objectId;
    args.push(objectId ? { objectId } : { value: null });
  }
  args.push(useId ? { objectId:useId } : { value:null });
  const calculateId = vars.find(p=>p.name==='calculateEquipmentStats')?.value?.objectId;
  args.push(calculateId ? {objectId:calculateId} : {value:null});
  for (const objectId of boardIds) args.push(objectId ? {objectId} : {value:null});
  if (!boardIds.length) for (let i=0;i<4;i++) args.push({value:null});
  for (const name of ['placeNewRecruit','isRecruitReady','isInvitable']) {
    const objectId=vars.find(p=>p.name===name)?.value?.objectId;
    args.push(objectId ? {objectId} : {value:null});
  }
  const gearUI=vars.find(p=>p.name==='equipmentUI')?.value;
  const refresh=gearUI?.objectId && (await props(gearUI)).result.find(p=>p.name==='refresh')?.value;
  const scopes=refresh?.objectId && (await props(refresh)).internalProperties?.find(p=>p.name==='[[Scopes]]');
  const block=scopes && (await props(scopes.value)).result.find(p=>p.value.description==='Block (createEquipmentUI)');
  const gearVars=block ? (await props(block.value)).result : [];
  const gearIds=['bulk','closeBulk','wearPlan'].map(k=>gearVars.find(p=>p.name===k)?.value?.objectId);
  for (const objectId of gearIds) args.push(objectId ? {objectId} : {value:null});
  const startId=vars.find(p=>p.name==='startChallengeBattle' && p.value?.type==='function')?.value.objectId;
  args.push(startId?{objectId:startId}:{value:null});
  for (let i=0;i<4;i++) args.push(roomIds[i]?{objectId:roomIds[i]}:{value:null});
  const estimate=vars.find(p=>p.name==='estimateDpsByUnit')?.value;
  const factory=estimate?.objectId && (await moduleVars(estimate))
    .find(p=>p.name==='formationEstimator' && p.value?.type==='function')?.value;
  args.push(factory?.objectId ? {objectId:factory.objectId} : {value:null});
  const history=vars.find(p=>p.name==='damageLogState')?.value?.objectId;
  args.push(history?{objectId:history}:{value:null});
  for (const name of ['huntSlotLimit','huntSlotIds','claimRecruit','updateRecruitReadyChip','equipmentFreeSpace',
      'zenithRates','zenithDropChance','getEquipmentTargetDropMultiplier','asterismView']) {
    const objectId=[...huntScope,...vars].find(p=>p.name===name && p.value?.type==='function')?.value.objectId;
    args.push(objectId?{objectId}:{value:null});
  }
  const result = await cdp.send('Runtime.callFunctionOn', {
    objectId: f.result.objectId, arguments: args,
    functionDeclaration: `function(...args){const view=args.pop(),target=args.pop(),chance=args.pop(),rates=args.pop(),space=args.pop(),refresh=args.pop(),claim=args.pop(),ids=args.pop(),limit=args.pop(),history=args.pop();return (${observe.toString()})(...args,${slotImpact.toString()},${confirmedRateBatch.toString()},${worthSolo.toString()},${matchesSpeedProof.toString()},${speedAuditFailure.toString()},${speedBatchReady.toString()},${battleSeal.toString()},${firstClear.toString()},${confirmedPowerBatch.toString()},${combatCounts.toString()},history,${worthPack.toString()},${stickerFloor.toString()},limit,ids,${raidPath.toString()},claim,refresh,${trainingReady.toString()},${verifiedTraining.toString()},${confirmTrainingDose.toString()},${soloPhaseReady.toString()},${tenTrainingDose.toString()},space,rates,chance,target,${zenithRoll.toString()},${soloRoster.toString()},${raidFitReady.toString()},view,${freeAdmissionReady.toString()});}`
  });
  if (result.exceptionDetails || !result.result.objectId) throw new Error('Cannot bind renderer');
  // The screen object is replaced on each open. Read its current binding
  // only for possible reversals, then release the temporary UI references.
  const best=gearVars.find(p=>p.name==='bestGear')?.value;
  const show=best?.objectId && (await props(best)).result.find(p=>p.name==='show')?.value;
  const place=gearVars.find(p=>p.name==='placeOf')?.value;
  const outlook=refresh?.objectId && (await moduleVars(refresh)).find(p=>p.name==='gearOutlook')?.value;
  const received=vars.find(p=>p.name==='receivedSupport')?.value;
  let supportArgs;
  const checkGear=show?.objectId && place?.objectId && outlook?.objectId ? async(request,recent,stopped)=>{
    const objectGroup='pilot-recommendation-'+result.result.objectId;
    try {
      if (!supportArgs && received?.objectId) {
        const mean=(await props(received)).result.find(p=>p.name==='meanOf')?.value;
        const fold=mean?.objectId && (await moduleVars(mean)).find(p=>p.name==='meanSupport')?.value;
        supportArgs=fold?.objectId ? [{objectId:received.objectId},{objectId:fold.objectId}] : [];
      }
      const handle=await cdp.send('Runtime.callFunctionOn',{objectId:show.objectId,
        functionDeclaration:'function(){ return this; }',objectGroup,userGesture:false});
      const scopes=(await props(handle.result)).internalProperties?.find(p=>p.name==='[[Scopes]]');
      const block=scopes && (await props(scopes.value)).result.find(p=>p.value.description==='Block (createBestGearScreen)');
      const screen=block && (await props(block.value)).result.find(p=>p.name==='S')?.value;
      if (!screen?.objectId || stopped?.()) return;
      const reply=await cdp.send('Runtime.callFunctionOn',{objectId:result.result.objectId,
        functionDeclaration:checkedRecommendation.toString(),arguments:[{value:request},{value:recent},
          {objectId:screen.objectId},args[0],{objectId:place.objectId},{objectId:outlook.objectId},...(supportArgs??[])],
        returnByValue:true,userGesture:false});
      if (reply.exceptionDetails || !reply.result.value) throw Error('Check guarded gear submission');
      return reply.result.value;
    } finally { await cdp.send('Runtime.releaseObjectGroup',{objectGroup}).catch(()=>{}); }
  } : undefined;
  async function call(fn, value) {
    const reply = await cdp.send('Runtime.callFunctionOn', {
      objectId: result.result.objectId, functionDeclaration: fn.toString(),
      arguments: value ? [{ value }] : [], returnByValue: true, userGesture: false, awaitPromise: true
    });
    if (reply.exceptionDetails) throw new Error(reply.exceptionDetails.exception?.description || 'Snapshot error');
    return reply.result.value;
  }
  // Resolve the same callbacks used by the well button, without opening
  // a dialog or retaining a renderer reference across connections.
  let starInputs;
  async function light(request,stopped) {
    const names=['gameState','asterismView','lightStar','applyActiveBuffs',
      'markCollectionStatsDirty','refreshCollectionReach','noteMurmur','saveGame'];
    if (!starInputs) {
      const view=vars.find(q=>q.name==='asterismView')?.value;
      if (!view?.objectId) throw Error('Missing Asterism view');
      const scope=[...vars,...await moduleVars(view)];
      starInputs=names.map(name=>{
        const ref=scope.find(q=>q.name===name)?.value;
        if (!ref?.objectId || (name!=='gameState' && ref.type!=='function')) throw Error('Missing Asterism callback '+name);
        return {objectId:ref.objectId};
      });
    }
    if (stopped()) return null;
    const reply=await cdp.send('Runtime.callFunctionOn',{
      objectId:result.result.objectId,
      functionDeclaration:`function(${names},req){return (${lightOnce}).call(this,gameState,{${names.slice(1)}},req,${affordable},${lightWindow})}`,
      arguments:[...starInputs,{value:request}],returnByValue:true,userGesture:false,awaitPromise:true});
    if (reply.exceptionDetails) throw Error('Asterism receipt unavailable');
    return reply.result.value;
  }
  let wellHandlers;
  async function wellBindings() {
    const field=async(obj,key)=>(await props(obj)).result.find(p=>p.name===key)?.value;
    async function captured(fn,factory,key) {
      const ref=(await props(fn)).internalProperties?.find(p=>p.name==='[[Scopes]]');
      if (!ref) return;
      for (const {value} of (await props(ref.value)).result) {
        if (!['Closure ('+factory+')','Block ('+factory+')'].includes(value.description)) continue;
        const v=await field(value,key);
        if (v?.objectId) return v;
      }
    }
    const ui=vars.find(p=>p.name==='challengeUI')?.value;
    const items=ui && await field(ui,'openItems');
    const select=items && await captured(items,'createChallengeUI','select');
    const open=select && await field(select,'open');
    const well=open && await captured(open,'createChallengeSelect','well');
    const entry=well && await field(well,'open');
    const inputs=[];
    for (const key of ['getView','onTake','onTaken']) {
      const fn=entry && await captured(entry,'createElixirWell',key);
      if (fn?.type!=='function') throw Error('Well callback unavailable');
      inputs.push({objectId:fn.objectId});
    }
    return inputs;
  }
  async function collectWell(plan,stopped) {
    wellHandlers??=await wellBindings();
    if (stopped()) return null;
    const reply=await cdp.send('Runtime.callFunctionOn',{objectId:result.result.objectId,
      functionDeclaration:`function(view,take,save,plan){return (${takeWell.toString()}).call(this,view,take,save,${wellPlan.toString()},plan)}`,
      arguments:[...wellHandlers,{value:plan}],returnByValue:true,userGesture:false,awaitPromise:true});
    if (reply.exceptionDetails) throw Error('Well receipt unavailable');
    return reply.result.value;
  }
  let bagInputs;
  async function bagBindings() {
    const scope=scopes && (await props(scopes.value)).result.find(p=>
      p.value.description==='Closure (createEquipmentUI)');
    if (!scope || !refresh?.objectId) throw Error('Equipment UI unavailable');
    const ui=(await props(scope.value)).result;
    const inventory=await moduleVars(refresh);
    const salvage=inventory.find(p=>p.name==='salvageEquipment')?.value;
    if (!salvage?.objectId) throw Error('Equipment handler unavailable');
    const native=await moduleVars(salvage);
    const inputs=[];
    for (const [list,names] of [[vars,['gameState','getManaRequirement','collectionManaAmount','MAX_LEVEL']],
        [ui,['addMana','onChange','save']],[native,['getEquipmentItems','equipmentFreeSpace',
          'bulkSalvageCandidates','equipmentDominates','salvageEquipment']]]) {
      for (const name of names) {
        const v=list.find(p=>p.name===name)?.value;
        if (!v?.objectId && !(name==='MAX_LEVEL' && Number.isSafeInteger(v?.value)))
          throw Error('Missing bag callback '+name);
        inputs.push([name,v.objectId?{objectId:v.objectId}:{value:v.value}]);
      }
    }
    const args=inputs.map(([name])=>name);
    return {arguments:inputs.map(([,v])=>v),functionDeclaration:
      `function(${args},req){return (${bagStep}).call(this,gameState,{${args.slice(1)}},req,${bagPlan},${bagWindow})}`};
  }
  return {
    checkGear,light,
    bagStep: async request=>{
      bagInputs??=await bagBindings();
      const r=await cdp.send('Runtime.callFunctionOn',{objectId:result.result.objectId,
        functionDeclaration:bagInputs.functionDeclaration,arguments:[...bagInputs.arguments,{value:request}],
        returnByValue:true,userGesture:false,awaitPromise:true});
      if (r.exceptionDetails) throw Error('Bag check failed '+r.exceptionDetails.exception?.description?.split('\n')[0]);
      return r.result.value;
    },
    fullBags: async(trackedOnly=false)=>{
      const inputs=['gameState','equipmentFreeSpace'].map(name=>{
        const objectId=vars.find(p=>p.name===name)?.value?.objectId;
        if (!objectId) throw Error('Missing equipment inventory');
        return {objectId};
      });
      const probe=function(state,space,tracked) {
        const s=this.snapshot();
        if (s.paused || s.focused || s.mode!=='normal' || s.view!=='home' || s.fever.running) return null;
        const bags=[];
        for (const {id,name,constellation} of Object.values(state.units)) {
          const owner=state.equipment.byUnit[id];
          if (constellation>0 && owner && (tracked ? Object.hasOwn(s.collection.bags??{},id) :
              space(state.equipment,id)<=4)) bags.push({id,name,owner});
        }
        return bags;
      };
      const r=await cdp.send('Runtime.callFunctionOn',{objectId:result.result.objectId,
        functionDeclaration:probe.toString(),arguments:[...inputs,{value:trackedOnly===true}],returnByValue:true,userGesture:false});
      if (r.exceptionDetails) throw Error('Cannot read equipment inventory');
      return r.result.value;
    },
    collectWell,
    read: refill => call(function (input) { return this.snapshot(input); },refill),
    selectStar: async request=>{
      const vault=vars.find(p=>p.name==='starVault')?.value;
      const open=vault?.objectId && (await props(vault)).result.find(p=>p.name==='open')?.value;
      const refs=open?.objectId && (await props(open)).internalProperties?.find(p=>p.name==='[[Scopes]]');
      const list=refs ? (await props(refs.value)).result : [];
      const sources=[...vars];
      for (const p of list) if (['Module','Closure (createStarVault)'].includes(p.value.description))
        sources.push(...(await props(p.value)).result);
      const inputs=['gameState','selectStar','onSelect','getEquipmentTargetUnitIds','activeStarUnitId'].map(name=>{
        const objectId=sources.find(p=>p.name===name &&
          (name==='gameState' || p.value?.type==='function'))?.value?.objectId;
        if (!objectId) throw new Error('Missing star handler '+name);
        return {objectId};
      });
      const reply=await cdp.send('Runtime.callFunctionOn',{objectId:result.result.objectId,
        functionDeclaration:changeStar.toString(),arguments:[...inputs,{value:request}],
        returnByValue:true,userGesture:false,awaitPromise:true});
      if (reply.exceptionDetails) throw new Error('Inspect the star choice before retrying');
      return reply.result.value;
    },
    selectSearch: async request=>{
      const scope=scopes && (await props(scopes.value)).result.find(p=>
        p.value.description==='Closure (createEquipmentUI)');
      const ui=scope ? (await props(scope.value)).result : [];
      const callback=name=>{
        const source=name==='gameState'?vars:ui;
        const objectId=source.find(p=>p.name===name &&
          (name==='gameState' || p.value?.type==='function'))?.value?.objectId;
        if (!objectId) throw new Error('Missing collection selector callback '+name);
        return {objectId};
      };
      const inputs=['gameState','setHunt','onChange','save'].map(callback);
      const transition=request.action==='optimize'?[callback('stopHunt'),
        ...huntInputs(['setEquipmentHunt','stopEquipmentHunt'])]:[];
      const reply=await cdp.send('Runtime.callFunctionOn',{objectId:result.result.objectId,
        functionDeclaration:(request.action?manageHunt:selectSearch).toString(),
        arguments:[...inputs,{value:request},...(request.action?huntInputs(
          ['huntSlotLimit','availableCollectionSearches','equipmentHuntTargets','canHunt']):[]),...transition],
        returnByValue:true,userGesture:false,awaitPromise:true});
      if (reply.exceptionDetails) throw new Error('Check the collection target before retrying');
      return reply.result.value;
    },
    previewRows: (layout,samples,seconds,favoriteTimes,resultTick)=>call(function (input) {
      return this.simulation([],input.samples,null,null,input.seconds,null,input.layout,false,input.favoriteTimes,input.resultTick);
    },{layout,samples,seconds,favoriteTimes,resultTick}),
    applyRows: async request=>{
      const inputs=['gameState','applyFormation','positionsFromCells','computeRowElementBonuses'].map(name=>{
        const objectId=vars.find(p=>p.name===name)?.value?.objectId;
        if (!objectId) throw new Error('Missing formation callback '+name);
        return {objectId};
      });
      const reply=await cdp.send('Runtime.callFunctionOn',{objectId:result.result.objectId,
        functionDeclaration:commitRows.toString(),arguments:[...inputs,{value:request}],returnByValue:true,userGesture:false});
      if (reply.exceptionDetails) throw new Error('Inspect formation before retrying');
      return reply.result.value;
    },
    zenith: async request=>{
      const inputs=['gameState','zenithTier','canReachZenith','writeZenith','reachZenith',
        'returnExcessCritElixirs','syncAllUnitBaseStats','markCollectionStatsDirty','getOwnedUnits',
        'refreshUnitStats','noteZenithTiers','saveGame'].map(name=>{
          const objectId=vars.find(p=>p.name===name)?.value?.objectId;
          if (!objectId) throw new Error('Zenith unavailable');
          return {objectId};
        });
      const reply=await cdp.send('Runtime.callFunctionOn',{objectId:result.result.objectId,
        functionDeclaration:zenithAction.toString(),arguments:[...inputs,{value:request}],
        returnByValue:true,userGesture:false,awaitPromise:true});
      if (reply.exceptionDetails) throw new Error('Zenith action interrupted');
      return reply.result.value;
    },
    encounters: async (compareStars=false,referenceDamage,observed=[]) => {
      const picker=vars.find(p=>p.name==='pickStarEncounter')?.value;
      const stars=picker?.objectId ? await moduleVars(picker) : [];
      const entries=['gameState','SPAWN_WEIGHTS','getEquipmentTargetUnitIds','firstMeetings','isSpecialUnit',
        'activeStarUnitId','roomCdEncounter','huntEncounterWeights','starEncounterProbabilities'];
      const resolve=name=>{
        const objectId=[...vars,...stars].find(p=>p.name===name)?.value?.objectId;
        if (!objectId) throw new Error('Encounter model unavailable, missing '+name);
        return {objectId};
      };
      const inputs=[...entries.map(resolve),{value:compareStars}];
      if (compareStars==='hunt' || compareStars==='slots') {
        inputs.push(...Array.from({length:9},()=>({value:null})),
          ...huntInputs(['huntSlotLimit','availableCollectionSearches','zenithEnemyTier','canHunt']));
      } else if (compareStars==='economy') {
        const multiplier=vars.find(p=>p.name==='EQUIPMENT_TARGET_DROP_MULTIPLIER')?.value?.value;
        inputs.push({value:null},resolve('ENEMY_HP'),resolve('totalQualityBonus'),
          ...Array.from({length:4},()=>({value:null})),{value:multiplier},{value:[]},
          ...huntInputs(['huntSlotLimit','availableCollectionSearches','zenithEnemyTier','canHunt']),
          resolve('equipmentFreeSpace'));
      } else if (compareStars && referenceDamage!==undefined) {
        const multiplier=vars.find(p=>p.name==='EQUIPMENT_TARGET_DROP_MULTIPLIER')?.value?.value;
        inputs.push({value:referenceDamage},...['ENEMY_HP','totalQualityBonus','starQualityBonus',
          'starFinalDropRate','collectionBonuses','starGlobalAttack'].map(resolve),{value:multiplier},{value:observed});
      }
      const reply=await cdp.send('Runtime.callFunctionOn',{objectId:result.result.objectId,
        functionDeclaration:encounterProfile.toString(),arguments:inputs,returnByValue:true,userGesture:false});
      if (reply.exceptionDetails) throw new Error('Cannot read encounter model');
      const profile=reply.result.value;
      if (profile && compareStars==='economy') {
        const read=name=>vars.find(p=>p.name===name)?.value?.value;
        profile.enemyBoost=['SILVER','GOLD'].map(kind=>({
          chance:read('DROP_BOOST_'+kind+'_CHANCE'),multiplier:read('DROP_BOOST_'+kind+'_MULTIPLIER')
        }));
      }
      return profile;
    },
    capture: (includeGear=false,projectOpening=false) => call(function (input) {
      return this.combatSnapshot(input.gear,input.projectOpening);
    },{gear:includeGear,projectOpening}),
    carry: async () => {
      const data=await call(function () { return this.carrySnapshot(); });
      if (!data) return null;
      // A module number is a copy at the time of inspection. Never use the value cached at bind().
      const ready=(await moduleVars(f.result)).find(p=>p.name==='abilitySurgeReadyAtMs')?.value?.value;
      const {clock,epoch}=data;
      if (!await call(function (v) { return this.sameClock(v); },{clock,epoch})) return null;
      if (Number.isFinite(ready) && ready<=clock+14000) data.surgeReadyAt=ready;
      return data;
    },
    recruits: (ids,reuse=true)=>call(function (value) {return this.recruits(value.ids,value.reuse);},{ids,reuse}),
    recruitInputs: ids=>call(function(ids){return this.recruits(ids,true,true);},ids),
    canDose: !!useId,
    canPin: boardIds.length===4 && boardIds.every(Boolean),
    canPlate: roomIds.length===4 && roomIds.every(Boolean),
    canWear: gearIds.every(Boolean),
    canStart: !!startId,
    wear: (change,guard)=>call(function (value) {return this.wear(value);},{change,guard}),
    pin: plan=>call(function (input) {return this.pin(input);},plan),
    projectPin: (id,kind)=>call(function (input) {return this.projectPin(input);},{id,kind}),
    plate: request=>call(function (input) {return this.plate(input);},request),
    doseReceipt: (token,cancel) => call(function (input) { return this.doseReceipt(input); }, {token,cancel}),
    dose: plan => call(function (input) { return this.dose(input); }, plan),
    forecast: (misses={},assess=true,avoidMinute=false,trainingIds) => call(function (v) {
      return this.forecast(v.misses,v.assess,v.avoidMinute,v.trainingIds);
    },{misses,assess,avoidMinute,trainingIds}),
    previewPower: factory?.objectId ? async (first,plans,stock,trace,target)=>{
      const {previewPower,powerSession}=await import('./power-preview.mjs');
      quote??=powerSession();
      return previewPower(q=>call(function (input) { return this.powerInputs(input); },q),first,plans,stock,quote,trace,target);
    } : undefined,
    previewRate: factory?.objectId ? async (first,plans,stock)=>{
      const {previewRate}=await import('./power-preview.mjs');
      return previewRate(q=>call(function (input) { return this.powerInputs(input); },q),first,plans,stock);
    } : undefined,
    previewRemainder: factory?.objectId ? async (first,plans,stock)=>{
      const {previewRemainder}=await import('./power-preview.mjs');
      return previewRemainder(q=>call(function (input) { return this.powerInputs(input); },q),first,plans,stock);
    } : undefined,
    previewSpeed: factory?.objectId ? async (first,plan)=>{
      const {previewSpeed}=await import('./power-preview.mjs');
      return previewSpeed(q=>call(function (input) { return this.powerInputs(input); },q),first,plan);
    } : undefined,
    elixirControl: factory?.objectId ? (favoriteTimes,resultTick,detailed)=>call(function (input) {
      return this.simulation([],40,null,null,30,null,null,'control',input.favoriteTimes,input.resultTick,null,input.detailed);
    },{favoriteTimes,resultTick,detailed}) : undefined,
    elixirPanels: factory?.objectId ? (plan,favoriteTimes,resultTick,detailed)=>call(function (input) {
      return this.simulation([],40,input.plan,null,30,null,null,true,input.favoriteTimes,input.resultTick,null,input.detailed);
    },{plan,favoriteTimes,resultTick,detailed}) : undefined,
    simulate: (swaps, samples, elixir, pin, seconds, gear, favoriteTimes, resultTick) => call(function (input) {
      return this.simulation(input.swaps, input.samples, input.elixir, input.pin, input.seconds, input.gear,
        null,false,input.favoriteTimes,input.resultTick);
    }, { swaps, samples, elixir, pin, seconds, gear, favoriteTimes, resultTick }),
    swap: (pair, epoch, guard) => call(function (input) { return this.swap(input); }, {pair, epoch, guard}),
    click: request => call(function (request) { return this.click(request); }, request)
  };
}
