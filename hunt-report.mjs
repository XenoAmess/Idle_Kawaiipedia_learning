import {pathToFileURL} from 'node:url';
import {local} from './game.mjs';
import {recentEvents} from './event-log.mjs';

const kinds={star:'星星',sticker:'贴纸',pin:'徽章',sacrament:'圣物',relic:'遗物',cd:'CD',plate:'盘',lamp:'灯'};
const pct=v=>Number.isFinite(v)?(100*v).toFixed(2)+'%':'—';
const time=iso=>new Date(iso).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false});

// Read only the journal. No renderer connection or ongoing model work.
export function huntReport(events,collection,saved) {
  const index=events.findLastIndex(e=>e.event==='hunt-review');
  const latest=events.findLast(e=>e.event.startsWith('hunt-'));
  const lines=[];
  if (collection?.huntIds && Number.isSafeInteger(collection.huntLimit)) {
    const {hunt,huntIds,huntLimit}=collection;
    lines.push('当前收集目标 '+huntIds.length+'/'+huntLimit+' '+hunt.join('、'));
    if (huntIds.length<huntLimit) lines.push('尚有空位，等待安全评估及保存。');
    const active=collection.search;
    lines.push('游戏当前保底 '+(active?active.name+' '+(kinds[active.kind] || active.kind)+
      ' '+active.wins+'/600':'无'));
    if (saved?.queue && !saved.pending && JSON.stringify(saved.ids)===JSON.stringify(huntIds)) {
      const assignments=huntIds.map((id,i)=>{
        const q=saved.queue.find(x=>x.id===id);
        return hunt[i]+' '+(q?kinds[q.kind] || q.kind:'无可选首件');
      });
      lines.push('非装备轮换安排 '+assignments.join('、'));
      if (saved.queue.length>1) lines.push('本轮剩余普通结算 '+saved.remaining);
    }
  }
  if (latest) lines.push('最近记录 '+time(latest.time)+' '+latest.event+' '+(latest.reason || latest.message || ''));
  const r=events[index];
  if (!r) return [...lines,'还没有完整的组合评估。'].join('\n');
  const {current,best}=r;
  const label=x=>x.targets.map(t=>t.name+' '+pct(t.chance)).join('、') || '无';
  const goal=x=>x.search ? (x.targets.find(t=>t.id===x.search.id)?.name || x.search.id)+
    ' '+(kinds[x.search.kind] || x.search.kind) : '无';
  const row=(name,x)=>[name,label(x),goal(x),(x.score*10000).toFixed(4),
    current.score>0?pct(x.score/current.score-1):'—'].join(' | ');
  lines.push(time(r.time)+'  共 '+r.combinations+' 种组合，按 '+r.patterns+' 种遇敌概率分组。',
    '估值为每场普通战斗预期全队伤害对数增量乘以 10000，仅供同次比较。',
    '方案 | 目标与遇敌率 | 优先保底 | 估值 | 相对原组合',row('原组合',current));
  for (const [n,v] of Object.entries(r.bySize)) lines.push(row(n+' 位',v));
  const capacity=r.capacity;
  if (!capacity) lines.push('以下为旧策略记录，不再按短名单执行。');
  if (capacity) lines.push('原生上限 '+capacity+' 位，本次要求 '+r.required+' 位，较短组合仅供对照。');
  if (Number.isSafeInteger(r.requiredSearches)) lines.push('非装备可排 '+r.requiredSearches+
    ' 人，原组合 '+current.queue.length+' 人，方案 '+best.queue.length+' 人。');
  lines.push(row(capacity?'满位方案':'历史方案',best),'低、中、高伤害下的估值变化 '+r.margins.map(pct).join(' / '));
  const action=events.slice(index+1).find(e=>['hunt-selected','hunt-deferred','hunt-observed','hunt-error'].includes(e.event));
  if (!r.plan) lines.push('保持原组合。补位和补齐非装备优先，其余换人需三档同解，通常各提升超过 3%。');
  else if (action?.event==='hunt-selected') lines.push(action.verified?
    '已核验保存 '+action.targets.join('、'):'保存未核验，已暂停自动调整。');
  else lines.push(action?'未确认切换 '+(action.reason || action.message || action.event):'有新建议，尚无保存回执。');
  return lines.join('\n');
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const {readFileSync}=await import('node:fs');
  const {join}=await import('node:path');
  let collection,saved;
  try {
    const s=JSON.parse(readFileSync(join(local,'status.json'),'utf8'));
    if (Date.now()-Date.parse(s.time)<30000) collection=s.collection;
    saved=JSON.parse(readFileSync(join(local,'hunts.json'),'utf8'));
  } catch {}
  console.log(huntReport(recentEvents(local),collection,saved));
}
