import {sameForecast} from './replay.mjs';
import {withReplayWorkers} from './replay-worker.mjs';

const paths=['a','c','s','h'];
const horizons=[10,30,60];

// These three functions also run inside the renderer. All writes go
// through lightStar. An existing direction is never changed.
export function affordable(row) {
  if (row?.level!==999 || !row.id || !row.name || !Number.isInteger(row.rare) ||
      row.rare<1 || row.rare>5 || row.size!==row.rare+5 || row.complete!==false ||
      typeof row.lights!=='string' || !/^[acsh]*$/.test(row.lights) ||
      row.lit!==row.lights.length || row.lit>=row.size ||
      !Number.isFinite(row.mana) || row.mana<row.cost) return false;
  const total=[20,25,30,45,60][row.rare-1]*1e6;
  const step=(total-100000*row.size)/(row.size*(row.size-1)/2);
  const prices=Array.from({length:row.size-1},(_,i)=>Math.round((100000+step*i)/10000)*10000);
  prices.push(total-prices.reduce((a,b)=>a+b,0));
  return prices[row.lit]===row.cost;
}

export function lightWindow(s,battle=false) {
  return s.paused===false && s.focused===false && s.view==='home' && s.mode==='normal' &&
    !s.skillActive && !s.fever?.running && !s.fever?.ready && s.fever?.charge<1650 &&
    s.invites?.length===0 && Array.isArray(s.waiting) && s.waiting.every(([,sec])=>sec>35) &&
    Number.isSafeInteger(s.epoch) && Number.isSafeInteger(s.endTick) &&
    (battle ? s.phase==='battle' && s.battleLeft>=6 : s.phase==='result' && s.resultLeft>=5);
}

export async function lightOnce(state,api,request,valid,open) {
  const {row,letter,guard,tick,at}=request;
  const s=this.snapshot(),now=Date.now(),equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  if (!open(s) || state.asterism?.version!==1 || !valid(row) || s.endTick!==tick ||
      !Number.isSafeInteger(at) || now<at || now-at>75000 ||
      !['epoch','formation','progress','equipped','levels','favoriteTimes'].every(k=>
        guard[k]!=null && equal(s[k],guard[k])) ||
      !equal(s.summit?.find(q=>q.id===row.id),row) || !['a','c','s','h'].includes(letter)) return null;
  const unit=state.units[row.id],before=unit && api.asterismView(state,unit);
  if (!before || unit.constellation!==999 || unit.id!==row.id || unit.name!==row.name ||
      unit.rare!==row.rare || !['lights','lit','size','cost','mana','complete'].every(k=>before[k]===row[k])) return null;
  const path={a:'attack',c:'critMult',s:'speed',h:'support'}[letter];
  const receipt=api.lightStar(state,unit,path);
  if (!receipt) return null;
  api.applyActiveBuffs(unit,state.traitClockMs);
  api.markCollectionStatsDirty();
  api.refreshCollectionReach();
  const complete=row.lit+1===row.size;
  if (complete) api.noteMurmur('blessing',unit.id);
  const matches=()=>{
    const view=api.asterismView(state,unit);
    return view?.lights===row.lights+letter && view.lit===row.lit+1 && view.complete===complete &&
      view.mana===row.mana-row.cost && unit.mana===view.mana &&
      (!complete || state.asterism.rise.includes(row.id));
  };
  const exact=receipt.index===row.lit && receipt.path===path && receipt.complete===complete && matches();
  const saved=await api.saveGame();
  return {path,complete,saved,verified:saved===true && exact && matches(),balance:unit.mana};
}

// Compare the same seeds in all four directions on a detached copy.
// Require a unanimous, positive winner across actual battle horizons.
export async function priceLight(send,row,reference) {
  const control=await send({seconds:30,samples:24,gearPanel:true});
  if (!sameForecast(reference,control)) throw Error('Asterism control mismatch');
  const trials=await Promise.all(horizons.map(async seconds=>{
    const values=await Promise.all(['',...paths].map(async letter=>{
      const light=letter?{id:row.id,lights:row.lights+letter}:undefined;
      const {damage}=await send({seconds,samples:40,gearPanel:true,light});
      if (!Number.isInteger(damage) || damage<=0) throw Error('Invalid Asterism damage');
      return damage;
    }));
    const gains=Object.fromEntries(paths.map((k,i)=>[k,values[i+1]/values[0]-1]));
    const [top,second]=paths.toSorted((a,b)=>gains[b]-gains[a]);
    return {seconds,base:values[0],gains,winner:gains[top]>1e-9 && gains[top]-gains[second]>1e-9?top:null};
  }));
  const letter=trials[0].winner;
  return {trials,letter:letter && trials.every(t=>t.winner===letter)?letter:null};
}

function stamp(s) {
  const {epoch,formation,progress,equipped,levels,favoriteTimes}=s;
  return {epoch,formation,progress,equipped,levels,favoriteTimes};
}

const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);

export async function quoteLight(snapshot,row,reference,signal) {
  return withReplayWorkers(snapshot,async send=>{
    let timer,stop;
    const timeout=new Promise((_,reject)=>{
      stop=()=>reject(Error('Asterism analysis cancelled'));
      timer=setTimeout(stop,55000);
      signal.addEventListener('abort',stop,{once:true});
    });
    try {
      signal.throwIfAborted();
      return await Promise.race([priceLight(send,row,reference),timeout]);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort',stop);
    }
  });
}

// Ally levels and room time can advance at every settlement. Never
// turn a previous winner into a purchase without a new, same-result
// native control and four fresh comparisons on the current roster.
export async function confirmLight(api,s,row,letter,stopped) {
  const snapshot=await api.capture();
  const unit=snapshot?.world?.units?.[row.id];
  if (unit?.constellation!==999 || unit.rare!==row.rare || !snapshot.world.asterism?.units ||
      (snapshot.world.asterism.units[row.id]?.lights??'')!==row.lights || stopped()) return;
  const ref=await api.simulate([],8);
  if (ref?.epoch!==s.epoch || !ref.units?.length || !(ref.damage>0) || stopped()) return;
  const baseline={damage:ref.damage,dps:Object.fromEntries(ref.units.map(u=>[u.id,u.dps]))};
  return withReplayWorkers(snapshot,async send=>{
    let timer;
    try {
      return await Promise.race([
        confirmPanels(send,row,letter,baseline),
        new Promise(resolve=>{timer=setTimeout(resolve,3200);})
      ]);
    } finally { clearTimeout(timer); }
  },{count:5,limit:5});
}

export async function confirmPanels(send,row,letter,baseline) {
  const [control,...values]=await Promise.all(['',...paths].map(k=>send({
    seconds:30,samples:8,gearPanel:true,
    light:k?{id:row.id,lights:row.lights+k}:undefined
  })));
  if (!sameForecast(baseline,control)) return;
  const gains=values.map(v=>v.damage/control.damage-1);
  if (!gains.every(Number.isFinite)) return;
  const i=paths.indexOf(letter);
  if (i>=0 && gains[i]>1e-9 && gains.every((g,j)=>i===j || gains[i]-g>1e-9))
    return gains[i];
}

function sameBuild(a,b) {
  return ['epoch','formation','progress','equipped'].every(k=>a[k]!=null && a[k]===b[k]);
}

export class Asterism {
  next=0;
  retry=new Map();
  constructor(saved,save,analyze=quoteLight,confirm=confirmLight) {
    this.confirm=confirm;
    this.saved=saved;
    this.save=save;
    this.analyze=analyze;
  }
  close() {
    this.job?.cancel.abort();
    this.job=undefined;
  }
  persist(state) {
    this.save(state);
    this.saved=state;
  }
  observe(s,log) {
    if (!Array.isArray(s.summit) || this.saved.pending) return;
    for (const row of s.summit) {
      const prior=this.saved.units?.[row.id];
      if (prior?.manual || (!row.lights && !prior) || prior?.lights===row.lights) continue;
      this.persist({units:{...this.saved.units,[row.id]:{manual:true}}});
      log({event:'asterism-preserved',name:row.name});
    }
  }
  async poll(api,s,now,log,stopped,maySpend) {
    this.observe(s,log);
    const job=this.job;
    if (s.paused || s.focused || this.saved.pending || stopped()) {
      this.close();
      return;
    }
    if (job) {
      const {guard,row,at,quote}=job;
      const actual=s.summit?.find(u=>u.id===row.id);
      if (now<at || now-at>75000 || !sameBuild(s,guard) || !same(actual,row) ||
          this.saved.units?.[row.id]?.manual || job.error || (quote && !quote.letter)) {
        this.close();
        const reason=job.error || (quote && !quote.letter?'no consistent improvement':'changed');
        this.retry.set(row.id,now+(job.error?60000:reason==='changed'?3000:900000));
        log({event:'asterism-deferred',name:row.name,reason,elapsed:now-at,trials:quote?.trials});
        return;
      }
      if (!quote || !maySpend || !lightWindow(s)) return;
      const {letter,trials}=quote;
      if (s.resultLeft<8 || job.checked===s.endTick) return;
      job.checked=s.endTick;
      const gain=await this.confirm(api,s,row,letter,stopped);
      const latest=await api.read();
      if (!(gain>1e-9) || latest.endTick!==s.endTick || !lightWindow(latest) ||
          !same(stamp(s),stamp(latest)) || !same(latest.summit?.find(q=>q.id===row.id),row) || stopped()) {
        log({event:'asterism-deferred',name:row.name,reason:'settlement confirmation',gain});
        return true;
      }
      const intent={row,letter,guard:stamp(latest),at,tick:s.endTick};
      const previous=this.saved;
      this.close();
      this.persist({...previous,pending:{id:row.id,prior:row.lights,letter,at,cost:row.cost}});
      const receipt=stopped()?null:await api.light(intent,stopped);
      if (receipt===null) {
        this.persist(previous);
        this.next=now+10000;
        log({event:'asterism-deferred',name:row.name,reason:'live guard'});
        return true;
      }
      const check=await api.read(),end=check.summit?.find(u=>u.id===row.id);
      const lights=row.lights+letter;
      const verified=receipt?.verified===true && receipt.saved===true &&
        receipt.balance===row.mana-row.cost && end?.lights===lights && end.mana===receipt.balance;
      if (verified) this.persist({units:{...previous.units,[row.id]:{lights,at:now}}});
      log({event:'asterism-lit',name:row.name,index:row.lit+1,cost:row.cost,letter,
        balance:receipt?.balance,confirmedGain:gain,elapsed:Date.now()-at,saved:receipt?.saved,verified,trials});
      this.next=now+30000;
      return true;
    }
    if (now<this.next || !lightWindow(s,true)) return;
    const row=s.summit?.find(q=>affordable(q) && !this.saved.units?.[q.id]?.manual &&
      (this.saved.units?.[q.id]?.lights??'')===q.lights && !(this.retry.get(q.id)>now));
    if (!row) return;
    this.next=now+10000;
    const guard=stamp(s);
    const snapshot=await api.capture();
    const unit=snapshot?.world?.units?.[row.id];
    if (!unit || unit.constellation!==999 || unit.rare!==row.rare || !snapshot.world.asterism?.units ||
        (snapshot.world.asterism.units[row.id]?.lights??'')!==row.lights || stopped()) return;
    const base=await api.simulate([],24);
    const end=await api.read();
    if (!base || base.epoch!==s.epoch || !Array.isArray(base.units) || !base.units.length ||
        !(base.damage>0) || !same(stamp(end),guard) || !same(end.summit?.find(q=>q.id===row.id),row) ||
        s.endTick!==end.endTick || end.paused || end.focused || end.view!=='home' || stopped()) return true;
    const ref={damage:base.damage,dps:Object.fromEntries(base.units.map(u=>[u.id,u.dps]))};
    const work=this.job={row,at:now,guard,cancel:new AbortController()};
    log({event:'asterism-start',name:row.name,index:row.lit+1,cost:row.cost});
    this.analyze(snapshot,row,ref,work.cancel.signal)
      .then(q=>{work.quote=q;},e=>{work.error=String(e.message).slice(0,100);});
    return true;
  }
}
