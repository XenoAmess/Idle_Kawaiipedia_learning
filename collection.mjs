import { pathToFileURL } from 'node:url';
import { attach } from './game.mjs';
import { bind } from './renderer.mjs';

export function pinChoices(c, name) {
  if (!c) return [];
  const choices = c.free.filter(p=>p.recruited!==false && (!name || p.name===name));
  if (!choices.length && c.search && (!name || c.search.name===name)) choices.push(c.search);
  return choices.slice(0,2).flatMap(item=>['pin','sticker'].includes(item.kind) ?
    c.boards.filter(board=>board[item.kind]>0).map(({board})=>({
      id:item.id, name:item.name, kind:item.kind, board, owned:item!==c.search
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const {cdp} = await attach();
  try {
    const result=await comparePins(await bind(cdp),process.argv[2]);
    console.log(result ? JSON.stringify(result,null,2) : 'Deferred until a stable normal round.');
  } finally { cdp.close(); }
}
