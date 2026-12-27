import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { local } from './game.mjs';
import { clearCapacity,nextSlot } from './board-layout.mjs';

const labels={attack:'攻击',critRate:'暴击率',critMult:'暴击倍率',speed:'速度',ability:'能力',all:'全属性'};
const kinds={pin:'徽章',sticker:'贴纸'};
const target=path.join(local,'board-map.html');
const escape=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');

export function inspectBoard({board,placed},slots) {
  if (slots?.length!==40 || new Set(slots.map(p=>p.slot)).size!==40 ||
      slots.filter(p=>p.kind==='pin').length!==30 || slots.filter(p=>p.kind==='sticker').length!==10)
    throw new Error('Missing or invalid board plan');
  const cells=slots.map(slot=>({...slot,at:placed.find(p=>p.kind===slot.kind &&
    Math.abs(p.x-slot.x)<1e-8 && Math.abs(p.y-slot.y)<1e-8)}));
  const other=placed.filter(p=>!cells.some(c=>c.at===p));
  const available=[...placed];
  const room={};
  for (const kind of Object.keys(kinds)) {
    const capacity=(kind==='pin'?30:10)-placed.filter(p=>p.kind===kind).length;
    let n=0;
    while (n<capacity) {
      const spot=nextSlot(slots,available,kind);
      if (!spot) break;
      available.push(spot);
      n++;
    }
    room[kind]=n;
  }
  return {board,cells,other,room,clear:clearCapacity(slots,placed),used:placed.length,missing:40-available.length};
}

function cell(p) {
  const {kind,at,slot}=p;
  const x=(180+2840*p.x).toFixed(2),y=(180+1640*p.y).toFixed(2);
  const key=slot?String(slot).padStart(2,'0'):'手动';
  const description=at?escape(at.name || '已挂')+' #'+Number(at.id)+(at.recruited===false?'（未入队）':''):'预留';
  const shape=kind==='pin'?'<circle r="210"/>':'<rect x="-270" y="-270" width="540" height="540" rx="66"/>';
  const position=`class="${kind} ${at?'taken':'free'}" transform="translate(${x} ${y})"`;
  return {face:`<g ${position} tabindex="0">
    <title>${key} · ${kinds[kind]} · ${description} · ${p.x.toFixed(4)}, ${p.y.toFixed(4)}</title>
    <g class="face" transform="rotate(${Number(at?.r||0)})">${shape}</g></g>`,
    label:`<g ${position}><text y="36" text-anchor="middle" font-size="${at?112:100}">${key}</text></g>`,
    entry:at?`<li><b>${key}</b> ${kinds[kind]} · ${description}</li>`:''};
}

function section({board,cells,other,room,clear,used,missing}) {
  const title=escape(labels[board]||board);
  const mixes=clear.map(({pin,sticker})=>[pin && pin+' 枚徽章',sticker && sticker+' 张贴纸']
    .filter(Boolean).join('和 ')).filter(Boolean);
  const objects=[...cells,...other.map(p=>({...p,at:p}))].sort((a,b)=>Number(!!a.at)-Number(!!b.at)).map(cell);
  return `<section><h2>${title}板 <small>已挂 ${used} / 40</small></h2>
    <svg role="img" aria-label="${title}板固定格位" viewBox="-100 -100 3400 2200">
      <rect x="0" y="0" width="3200" height="2000" rx="90" fill="#f5f7f9"/>
      ${objects.map(o=>o.face).join('\n')}
      ${objects.map(o=>o.label).join('\n')}
    </svg><p><strong>${mixes.length?'无重叠还能放 '+mixes.join('，或 '):'没有无重叠空位'}</strong></p>
    <p>含局部重叠共可再放 ${room.pin} 枚徽章和 ${room.sticker} 张贴纸</p>
    ${used?`<details><summary>查看已挂物品</summary><ul>${objects.map(o=>o.entry).join('')}</ul></details>`:''}
    ${other.length?'<p>有 '+other.length+' 件位于规划格外，保留原位。</p>':''}
    ${missing?'<p>有 '+missing+' 个位置需要复查，当前不移动任何物品。</p>':''}</section>`;
}

export function renderPlan(status,saved) {
  const reports=status.collection.boards.map(b=>inspectBoard(b,saved.layouts[b.board]));
  const used=reports.reduce((n,b)=>n+b.used,0);
  const time=new Date(status.time).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false});
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1"><title>徽章板固定格位</title>
  <style>
  *{box-sizing:border-box}body{margin:0 auto;max-width:1450px;padding:4vw;color:#172e3a;background:#f1f4f7;font:16px/1.6 'Microsoft YaHei',sans-serif}
  h1,h2,p{margin:0 0 12px}h1{font-size:clamp(26px,3vw,39px)}h2{font-size:21px}
  small{font-size:14px;font-weight:400;color:#516776;float:right;padding-top:6px}
  main{margin:24px 0;display:grid;gap:18px;grid-template-columns:repeat(auto-fit,minmax(min(100%,365px),1fr))}
  section{padding:18px;background:white;border:1px solid #dce4e8;border-radius:18px}
  section p,footer{font-size:14px;color:#465e6d;margin:8px 0 0}svg{width:100%;display:block}
  .pin{color:#046456;fill:#c8ebe4}.sticker{color:#8c4405;fill:#ffdeb4}
  .face{stroke:currentColor;stroke-width:9;fill-opacity:.65}text{fill:currentColor;font-weight:700;pointer-events:none}
  .free text{stroke:#fff;stroke-width:18;paint-order:stroke}
  details{font-size:14px;margin-top:10px}summary{cursor:pointer;color:#046456}
  ul{list-style:none;padding:0;margin:6px 0}li{padding:3px 0;border-top:1px solid #eef2f4}
  li b{display:inline-block;min-width:2.2em;font-variant-numeric:tabular-nums}
  .free .face{stroke-dasharray:20 14}.taken .face{fill:currentColor;fill-opacity:.97}.taken text{fill:white}
  g[tabindex]:is(:hover,:focus) .face{stroke:#122939;stroke-width:20}
  #only:checked~main .free{display:none}input{accent-color:#046456}label{cursor:pointer}
  </style><h1>徽章板固定格位</h1><p>已挂 ${used} 件，共规划 ${40*reports.length} 个位置。圆形为徽章，方形为贴纸，虚线表示预留。</p>
  <input type="checkbox" id="only"><label for="only">只看已挂物品</label>
  <main>${reports.map(section).join('\n')}</main>
  <footer>上海时间 ${escape(time)} 的本机快照。将鼠标放在格号上可查看坐标。每块板独立编号。无重叠容量按当前固定格位及图面外框计算，已有物品保持原位。</footer></html>`;
}

function saveMap(html) {
  const tmp=target+'.'+process.pid+'.tmp';
  fs.writeFileSync(tmp,html);
  fs.renameSync(tmp,target);
}

// Offline only. Equal occupied slot sets have the same possible suffixes.
export function auditOrders(slots,placed) {
  const mixes=clearCapacity(slots,placed);
  const cache=new Map();
  function visit(added,pin,sticker) {
    const key=added.map(p=>p.slot).sort((a,b)=>a-b).join(',');
    if (cache.has(key)) return cache.get(key);
    let orders=0;
    for (const kind of ['pin','sticker']) {
      const p=pin+Number(kind==='pin'),s=sticker+Number(kind==='sticker');
      if (!mixes.some(m=>m.pin>=p && m.sticker>=s)) continue;
      const next=nextSlot(slots,[...placed,...added],kind);
      if (next?.overlap!==0) throw new Error('Early overlap after slots '+key+' before '+kind);
      orders+=1+visit([...added,next],p,s);
    }
    cache.set(key,orders);
    return orders;
  }
  return {mixes,orders:visit([],0,0),states:cache.size};
}

// A report failure must never disrupt game observation or placement guards.
export function boardMapWriter(log,save=saveMap) {
  let last,retry=0;
  return (collection,saved,now)=>{
    if (!collection?.boards?.length || now<retry) return;
    const key=JSON.stringify(collection.boards);
    if (last===key) return;
    try {
      save(renderPlan({time:now,collection},saved));
      last=key;
    } catch {
      retry=now+60000;
      log({event:'board-map-error'});
    }
  };
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const read=name=>JSON.parse(fs.readFileSync(path.join(local,name),'utf8'));
  const status=read('status.json'),saved=read('pins.json');
  if (process.argv.includes('--check')) {
    for (const b of status.collection.boards) {
      const slots=saved.layouts[b.board];
      const report=inspectBoard(b,slots);
      console.log(b.board,{used:report.used,missing:report.missing,...auditOrders(slots,b.placed)});
    }
  } else {
    saveMap(renderPlan(status,saved));
    console.log(target);
  }
}
