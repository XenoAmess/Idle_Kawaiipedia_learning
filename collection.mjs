import { pathToFileURL } from 'node:url';
import { attach } from './game.mjs';
import { bind } from './renderer.mjs';

export function pinChoices(c, name) {
  if (!c) return [];
  const choices = c.free.filter(p=>p.recruited!==false && (!name || p.name===name));
  if (!choices.length && c.search && (!name || c.search.name===name)) choices.push(c.search);
  return choices.slice(0,2).flatMap(item=>['pin','sticker'].includes(item.kind) ?
    c.boards.filter(board=>board[item.kind]>0).map(({board})=>({
      id:item.id, name:item.name, kind:item.kind, board, owned:item!==c.search, fresh:item.fresh
    })) : []);
}

export async function comparePins(api, name) {
  const start = await api.read();
  const plans = pinChoices(start.collection,name);
  if (!plans.length) return {collection:start.collection,plans};
  if (start.paused || start.focused || start.mode!=='normal' || start.view!=='home' ||
      start.skillActive || start.fever.running) return null;
  const preview = async pin=>{
    const result = await api.simulate([],40,null,pin);
    if (!result || result.epoch !== start.epoch) throw new Error('Pin comparison interrupted');
    return result.damage;
  };
  const baseline = await preview();
  for (const p of plans) {
    p.damage = await preview(p);
    p.gainPercent = +((p.damage/baseline-1)*100).toFixed(3);
  }
  const end = await api.read();
  if (end.paused || end.focused || end.fever.running || end.skillActive || end.view!=='home' ||
      end.mode!=='normal' || ['levels','epoch','progress','equipped','formation','endTick'].some(k=>end[k]!==start[k]) ||
      JSON.stringify(end.collection)!==JSON.stringify(start.collection)) return null;
  return {collection:start.collection,baseline,plans:plans.sort((a,b)=>b.damage-a.damage)};
}

export class PinController {
  next = 0;
  hold = new Map();
  async attempt(api,s,now,stopped) {
    if (!api.canPin || now < this.next || s.paused || s.focused || s.view!=='home' || s.skillActive ||
        s.mode!=='normal' || s.phase!=='result' || s.resultLeft<6 || s.invites.length ||
        s.fever.running || s.fever.ready || stopped()) return;
    const key=p=>p.kind+'/'+p.id;
    const first=s.collection?.free.find(p=>p.recruited && p.fresh && !(now<this.hold.get(key(p))));
    if (!first) return;
    this.next=now+20000;
    let best;
    try {
      const report=await comparePins(api,first.name);
      if (!report) return;
      best=report.plans.find(p=>p.id===first.id && p.kind===first.kind && p.owned && p.fresh);
      if (!best || best.gainPercent<0.01) {
        this.hold.set(key(first),now+300000);
        return {event:'pin-deferred',reason:'low projected gain',name:first.name};
      }
      const control=await api.simulate([],8);
      const test=await api.simulate([],8,null,best);
      if (!control || !test || control.epoch!==s.epoch || test.epoch!==s.epoch || stopped()) return;
      if (test.damage<=control.damage) {
        this.hold.set(key(first),now+300000);
        return {event:'pin-deferred',reason:'inconsistent samples',name:first.name};
      }
    } catch (e) {
      return {event:'pin-deferred',reason:e.message.slice(0,120),name:first.name};
    }
    const {epoch,endTick,formation,equipped,progress,levels}=s;
    const {nextId,revision}=s.collection;
    const outcome=await api.pin({...best,epoch,endTick,formation,equipped,progress,levels,nextId,revision});
    if (!outcome) return {event:'pin-deferred',name:first.name,reason:'interrupted or no clear space'};
    this.next=outcome.verified ? now+60000 : Infinity;
    const {name,id,board,kind,gainPercent}=best;
    return {event:'pin',name,id,board,kind,gainPercent,...outcome};
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const {cdp} = await attach();
  try {
    const result=await comparePins(await bind(cdp),process.argv[2]);
    console.log(result ? JSON.stringify(result,null,2) : 'Deferred until a stable normal round.');
  } finally { cdp.close(); }
}
