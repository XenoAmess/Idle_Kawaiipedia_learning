import { pathToFileURL } from 'node:url';
import { attach } from './game.mjs';
import { bind } from './renderer.mjs';
import { layoutBoard,nextSlot,remainingSlots,stickerFloor } from './board-layout.mjs';

export function pinChoices(c, name, layouts) {
  if (!c) return [];
  const choices = c.free.filter(p=>p.recruited!==false && (!name || p.name===name) &&
    remainingSlots(c.boards,p.kind)!==0);
  if (!choices.length && c.search && (!name || c.search.name===name)) choices.push(c.search);
  const plans=[];
  for (const item of choices.slice(0,2)) {
    const {kind,id,name,fresh}=item;
    if (!['pin','sticker'].includes(kind)) continue;
    for (const b of c.boards) {
      if (!(b[kind]>0)) continue;
      const spot=layouts && nextSlot(layouts[b.board] || [],b.placed || [],kind);
      if (layouts && !spot) continue;
      plans.push({id,name,kind,fresh,board:b.board,owned:item!==c.search,spot,overlap:spot?.overlap || 0});
    }
  }
  return plans;
}

export async function comparePins(api, name, piece, layouts) {
  const start = await api.read();
  if (piece && !start.collection) return null;
  const source=piece ? {...start.collection,search:null,
    free:start.collection.free.filter(p=>p.id===piece.id && p.kind===piece.kind)} : start.collection;
  const plans = pinChoices(source,name,layouts);
  if (!plans.length) return {collection:start.collection,plans};
  if (start.paused || start.focused || start.mode!=='normal' || start.view!=='home' ||
      start.skillActive || start.fever.running) return null;
  const {favoriteTimes}=start;
  const preview = async pin=>{
    const result = await api.simulate([],40,null,pin,30,null,favoriteTimes);
    if (!result || result.epoch !== start.epoch) throw new Error('Pin comparison interrupted');
    return result.damage;
  };
  const baseline = await preview();
  for (const p of plans) {
    p.damage = await preview(p);
    p.gainPercent = +((p.damage/baseline-1)*100).toFixed(7);
  }
  const end = await api.read();
  if (end.paused || end.focused || end.fever.running || end.skillActive || end.view!=='home' ||
      end.mode!=='normal' || ['levels','epoch','progress','equipped','formation','endTick'].some(k=>end[k]!==start[k]) ||
      JSON.stringify(end.collection)!==JSON.stringify(start.collection)) return null;
  return {collection:start.collection,baseline,favoriteTimes,plans:plans.sort((a,b)=>b.damage-a.damage)};
}

const key=p=>p.kind+'/'+p.id;

export class PinController {
  next = 0;
  hold = new Map();
  constructor(saved={},persist=()=>{}) {
    this.saved=saved;
    this.persist=persist;
  }
  // Opening the board clears all new-item flags. Only a decrease in the
  // number actually mounted is evidence that the player put a piece aside.
  observe(c) {
    if (!c?.mounted) return;
    const layouts={...this.saved.layouts};
    let initialized=false;
    for (const b of c.boards || []) if (!layouts[b.board] && Array.isArray(b.placed)) {
      layouts[b.board]=layoutBoard(b.placed);
      initialized=true;
    }
    if (!initialized && JSON.stringify(c.mounted)===JSON.stringify(this.saved.mounted)) return;
    const {mounted}=c;
    const reserved={};
    for (const p of c.free) {
      const k=key(p);
      const removed=this.saved.mounted ? (this.saved.mounted[k] || 0)-(mounted[k] || 0) : 0;
      const count=Math.min(p.count,(this.saved.reserved?.[k] || 0)+removed);
      if (count>0) reserved[k]=count;
    }
    this.saved={mounted,reserved,layouts};
    this.persist(this.saved);
  }
  secondOpening(s,now) {
    const a=this.first;
    if (!a || s.phase!=='result' || !(s.resultLeft>=6.5) || now<a.at || now-a.at>4000 ||
        s.paused || s.focused || s.invites?.length || s.fever?.running || s.fever?.ready ||
        ['epoch','endTick','levels','equipped','formation'].some(k=>a[k]!==s[k])) return false;
    if (a.declined) return s.items?.speed_up>=20 && a.progress===s.progress &&
      a.collection===JSON.stringify(s.collection);
    if (s.collection?.nextId!==a.id+1 || s.collection.revision!==a.revision+1) return false;
    return !!s.collection.boards.find(b=>b.board===a.board)?.placed.some(p=>
      p.id===a.id && p.kind===a.kind && p.x===a.x && p.y===a.y);
  }
  nextPiece(api,s,now) {
    const same=s.endTick!=null && s.endTick===this.lastTick;
    if (!api.canPin || (same ? !this.secondOpening(s,now) : now<this.next)) return;
    // Same-kind drops can queue for several settlements after FEVER. Only
    // change the preview order, never infer a board choice from one fight.
    const damage=p=>s.contributions?.[p.id] || 0;
    const available=s.collection?.free.filter(p=>p.count>(this.saved.reserved?.[key(p)] || 0) &&
      !(now<this.hold.get(key(p))) && remainingSlots(s.collection.boards,p.kind)!==0).sort((a,b)=>
        Number(b.kind==='sticker')-Number(a.kind==='sticker') || damage(b)-damage(a));
    return available?.find(p=>p.recruited) || (api.projectPin &&
      available?.find(p=>p.recruited===false && !(now<this.hold.get('future/'+key(p)))));
  }
  // A board revision invalidates the whole speed scan. Look ahead only
  // to the next settlement, including per-piece holds and player removals.
  placementDue(api,s,now) {
    return s.phase==='battle' && s.battleLeft>0 && s.battleLeft<=10 &&
      !!this.nextPiece(api,s,now+1000*s.battleLeft);
  }
  async attempt(api,s,now,stopped) {
    if (s.paused || s.focused || s.view!=='home' || s.skillActive ||
        s.mode!=='normal' || s.phase!=='result' || s.resultLeft<6 || s.invites.length ||
        s.fever.running || s.fever.ready || stopped()) return;
    const first=this.nextPiece(api,s,now);
    if (!first) return;
    const second=s.endTick!=null && this.lastTick===s.endTick;
    const afterDecline=second && this.first?.declined;
    this.first=undefined;
    this.lastTick=s.endTick;
    this.next=now+15000;
    const futureKey='future/'+key(first);
    let best;
    try {
      if (!first.recruited) {
        const {id,kind,name}=first;
        const projection=await api.projectPin(id,kind);
        const b=s.collection.boards.find(b=>b.board===projection?.board && b[kind]>0);
        const spot=b && nextSlot(this.saved.layouts?.[b.board] || [],b.placed,kind);
        if (stopped()) return;
        if (b && stickerFloor(s.collection.boards,b.board,kind)>0) {
          this.hold.set(futureKey,now+1800000);
          return {event:'pin-deferred',reason:'reserved until recruited',name};
        }
        if (!spot || spot.overlap!==0 || !(projection.gain>0 && projection.checkGain>0)) {
          this.hold.set(futureKey,now+300000);
          return {event:'pin-deferred',reason:'no consistent clear pre-recruitment placement',name};
        }
        best={id,kind,name,projected:true,projection,board:b.board,owned:true,spot,overlap:0};
      } else {
        const report=await comparePins(api,first.name,first,this.saved.layouts || {});
        if (!report || stopped() || JSON.stringify(report.collection)!==JSON.stringify(s.collection)) return;
        const floor=p=>stickerFloor(report.collection.boards,p.board,p.kind);
        const scarce=report.plans.length && report.plans.every(p=>floor(p)>0);
        // Every unobstructed board with a positive forecast gets first refusal,
        // even if the highest damage estimate comes from a crowded board.
        const options=report.plans.filter(p=>p.owned && p.damage>report.baseline &&
          p.damage-report.baseline>=floor(p)*report.baseline)
          .sort((a,b)=>Number(a.overlap>0)-Number(b.overlap>0));
        const decline=reason=>{
          this.hold.set(key(first),now+(scarce?1800000:300000));
          // A large speed lot is waiting on a stable board. One fresh
          // poll may test another item after a purely read-only rejection.
          if (!second && s.items?.speed_up>=20 && Number.isSafeInteger(s.endTick) &&
              report.plans.length && [report.baseline,...report.plans.map(p=>p.damage)]
                .every(n=>Number.isFinite(n) && n>0) &&
              JSON.stringify(report.collection)===JSON.stringify(s.collection)) {
            const {epoch,endTick,levels,equipped,formation,progress}=s;
            this.first={at:now,declined:true,epoch,endTick,levels,equipped,formation,progress,
              collection:JSON.stringify(s.collection)};
          }
          return {event:'pin-deferred',reason,name:first.name,...(afterDecline?{afterDecline}:{})};
        };
        if (!options.length) return decline(scarce?'reserved sticker slots':'no positive open board');
        const control=await api.simulate([],8,null,null,30,null,report.favoriteTimes);
        if (!control || control.epoch!==s.epoch || stopped()) return;
        for (const plan of options) {
          const test=await api.simulate([],8,null,plan,30,null,report.favoriteTimes);
          if (!test || test.epoch!==s.epoch || stopped()) return;
          if (test.damage>control.damage && test.damage-control.damage>=floor(plan)*control.damage) {
            best={...plan,baseline:report.baseline,checkBase:control.damage,allowOverlap:plan.overlap>0,gain:plan.damage-report.baseline,checkGain:test.damage-control.damage};
            break;
          }
        }
        if (!best) return decline('inconsistent samples');
      }
    } catch (e) {
      return {event:'pin-deferred',reason:e.message.slice(0,120),name:first.name};
    }
    const {epoch,endTick,formation,equipped,progress,levels}=s;
    const {nextId,revision}=s.collection;
    if (stopped()) return;
    const outcome=await api.pin({...best,epoch,endTick,formation,equipped,progress,levels,nextId,revision});
    if (!outcome) {
      this.hold.set(first.recruited?key(first):futureKey,now+60000);
      return {event:'pin-deferred',name:first.name,reason:'interrupted or no clear space'};
    }
    if (!outcome.verified) this.next=Infinity;
    else {
      // Count an automatic addition without cancelling a reservation for a
      // different copy of the same piece, even across a controller restart.
      const k=key(first),mounted={...s.collection.mounted};
      mounted[k]=(mounted[k] || 0)+1;
      this.saved={...this.saved,mounted,reserved:this.saved.reserved || {}};
      this.persist(this.saved);
      // Only an exact, verified append opens one more comparison on a
      // fresh poll. No cached prices, coordinates or identity are reused.
      if (!second && Number.isSafeInteger(nextId) && outcome.placement===nextId &&
          Number.isSafeInteger(revision) && Number.isSafeInteger(endTick))
        this.first={at:now,id:nextId,revision,epoch,endTick,levels,equipped,formation,
          board:best.board,kind:best.kind,x:best.spot.x,y:best.spot.y};
    }
    const {name,id,board,kind,gainPercent,gain,checkGain,projection}=best;
    return {event:'pin',name,id,board,kind,gainPercent,gain,checkGain,projection,...outcome,
      ...(afterDecline?{afterDecline}:second?{second:true}:{})};
  }
}

// Mean number of normal fights to reach pity if the selection stays fixed,
// every encounter is won, and no earlier random drop ends the search.
export function searchHorizon(report) {
  if (!report?.search) return report;
  const remaining=600-report.search.wins;
  if (!Number.isInteger(remaining) || remaining<0 || remaining>600) throw new Error('Invalid search progress');
  const add=distribution=>{
    if (!distribution) return;
    const chance=distribution.selected.find(u=>u.search)?.chance;
    return {...distribution,expectedFightsToPity:chance>0 ? remaining/chance : null};
  };
  return {...report,remaining,current:add(report.current),withLR:add(report.withLR),
    withSearchStar:add(report.withSearchStar)};
}

// Equipment targeting changes both encounters and acquisition. The
// second slot's encounter gain alone does not price its gear drops.
export function slotHorizon(profile) {
  if (!profile) return;
  const {search,searchChance,options}=profile;
  const remaining=search ? 600-search.wins : null;
  if (search && (!Number.isSafeInteger(remaining) || remaining<0 || remaining>600))
    throw new Error('Invalid search progress');
  const horizon=p=>search && p>0 ? remaining/p : null;
  const current=horizon(searchChance);
  return {...profile,remaining,expectedFightsToPity:current,options:options.map(p=>{
    const next=horizon(p.searchChance);
    return {...p,firstChange:p.first-profile.first,additionalChance:p.after-p.before,
      expectedFightsToPity:next,extraFights:current!==null && next!==null ? next-current : null};
  })};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const {cdp} = await attach();
  try {
    const api=await bind(cdp);
    const result=process.argv[2]==='--encounters' ? searchHorizon(await api.encounters()) :
      process.argv[2]==='--slots' ? slotHorizon(await api.encounters('slots')) :
      await comparePins(api,process.argv[2]);
    console.log(result ? JSON.stringify(result,null,2) : process.argv[2]==='--slots' ?
      'Requires an unattended normal round, one equipment target and an unlocked vacant slot.' :
      'Deferred until a stable normal round.');
  } finally { cdp.close(); }
}
