import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {local} from './game.mjs';
import {rowElement,reaches,replayRows} from './elements.mjs';

// Export a small, read-only projection. Do not embed the combat snapshot,
// equipment inventory or connection details in the local HTML file.
const defaults={fire:['attack',1.5],water:['critRate',2],wind:['speed',1.2],dark:['critMult',2]};
const stats={attack:'攻击',speed:'速度',critRate:'暴击率',critMult:'暴击倍率',damage:'伤害'};
function effectLabels(rules) {
  const labels={};
  for (const [color,[stat,base]] of Object.entries(defaults)) for (const light of ['', '+']) {
    const key=color+light;
    const values=rules ? rules[key]?.multipliers : {[stat]:base};
    if (!(values?.[stat]>=base) || Object.entries(values).some(([name,n])=>
      !Object.hasOwn(stats,name) || !Number.isFinite(n) || n<1 || (name==='damage' && !light && n!==1)))
      throw new Error('Unexpected native row multiplier');
    labels[key]=Object.entries(values).filter(([,n])=>n>1)
      .map(([name,n])=>stats[name]+' ×'+Number(n.toPrecision(8))).join(' · ');
  }
  return labels;
}

export function formationData({time,world,rows,reference,rowRules}) {
  const slots=new Map(),size=Object.keys(world.units).length;
  for (const u of Object.values(world.units)) {
    const {position:p,name,element,elementOptions:options,trait}=u;
    if (!Number.isInteger(p) || p<0 || p>=size ||
        slots.has(p) || !options?.includes(element)) throw new Error('Check formation slots');
    slots.set(p,{p,name,element,options,label:trait?.label || '',target:trait?.target || '',
      dps:reference?.dps[u.id] || 0});
  }
  const units=Array.from({length:slots.size},(_,i)=>slots.get(i));
  const effects=effectLabels(rowRules);
  if (rowRules) {
    const original=Object.values(world.units);
    replayRows(original,new Map(original.map(u=>[u.id,u.position])),rows,original,rowRules);
  }
  const bonuses=new Map(rows);
  let active=0;
  for (let i=0;i<units.length;i+=5) {
    const e=rowElement(units.slice(i,i+5));
    const mult=bonuses.get(i/5)?.multipliers;
    if (!e && !mult) continue;
    const type=defaults[e];
    if (!type || !mult || (!rowRules && mult[type[0]]!==type[1])) throw new Error('Unexpected native row multiplier');
    active++;
  }
  if (active!==rows.length) throw new Error('Invalid native row count');
  return {time,units,active,effects};
}

function render({time,units,active,effects},colorOf,inRange) {
  const names={fire:'火',water:'水',wind:'风',light:'光',dark:'暗'};
  const get=id=>document.getElementById(id);
  const create=(tag,body,cls='')=>{
    const e=document.createElement(tag);
    e.textContent=body;
    e.className=cls;
    return e;
  };
  const button=(label,click,cls)=>{
    const b=create('button',label,cls);
    b.onclick=click;
    return b;
  };
  const top=units.toSorted((a,b)=>b.dps-a.dps).slice(0,2);
  const lines=Array.from({length:Math.ceil(units.length/5)},(_,i)=>units.slice(i*5,i*5+5));
  const original=lines.map(colorOf);
  const total=units.reduce((v,u)=>v+u.dps,0);
  const pct=n=>total?(100*n/total).toFixed(2)+'%':'';
  const start=units.map(u=>u.element);
  let selected=top[0].p;
  const info=get('info');
  get('stamp').textContent=new Date(time).toLocaleString('zh-CN',{hour12:false})+' 本机快照';
  get('headline').textContent=active+' / '+Math.floor(units.length/5)+' 个满员行生效';
  get('meta').textContent=units.length+' 人 · '+units.filter(u=>u.options.length>1).length+' 人可换元素';
  const links=(text,group)=>{
    const box=create('div','','links');
    box.append(create('small',text));
    for (const u of group) box.append(button(u.name,()=>jump(u.p)));
    if (!group.length) box.append(create('span','无'));
    info.append(box);
  };
  function jump(p) {
    selected=p;
    draw();
    get('p'+p).scrollIntoView({block:'nearest',inline:'nearest'});
  }
  for (const u of top) get('jump').append(button(u.name,()=>jump(u.p)));
  const choices=units.toSorted((a,b)=>a.name.localeCompare(b.name));
  for (const u of choices) get('list').append(new Option(u.name,u.name));
  get('find').onchange=e=>{
    const name=e.target.value.trim().toLowerCase();
    const match=choices.find(u=>u.name.toLowerCase()===name);
    if (match) jump(match.p);
  };
  get('reset').onclick=()=>{
    units.forEach(u=>u.element=start[u.p]);
    draw();
  };
  function draw() {
    const main=units[selected];
    const current=lines.map(colorOf);
    const changed=units.filter(u=>u.element!==start[u.p]).length;
    get('trial').textContent=changed?'预览中 · 改色 '+changed+' 人 · '+current.filter(Boolean).length+' 行生效':'当前元素';
    get('reset').disabled=!changed;
    info.replaceChildren(create('small','第 '+(1+Math.floor(selected/5))+' 行 · 第 '+(1+selected%5)+' 列'),
      create('h2',main.name),create('p',main.label,'trait'));
    if (total) info.append(create('p','原阵伤害占比 '+pct(main.dps)));
    const switcher=create('div','','colors');
    for (const color of main.options) {
      const b=button(names[color]+(color===start[selected]?' · 原':''),()=>{
        main.element=color;
        draw();
      },color);
      b.setAttribute('aria-pressed',main.element===color);
      switcher.append(b);
    }
    info.append(switcher);
    const sources=units.filter(u=>inRange(u.target,u.p,selected));
    const targets=units.filter(u=>inRange(main.target,selected,u.p));
    links('特性范围覆盖此人',sources);
    links('此人的特性范围覆盖',targets);
    const root=get('rows');
    root.replaceChildren();
    lines.forEach((line,i)=>{
      const e=current[i];
      const el=create('div','','line');
      const summary=create('div','','summary '+(e||'mixed'));
      summary.append(create('b',(i+1)+' · '+(e?names[e]:line.length<5?'未满':'混合')),
        create('small',e?effects[e+(line.some(u=>u.element==='light')?'+':'')]:'无同行加成'));
      if (e!==original[i]) summary.append(create('small','原为 '+(names[original[i]]||'混合')));
      el.append(summary);
      for (const u of line) {
        const b=button('',()=>{selected=u.p;draw();get('p'+u.p).focus({preventScroll:true});},'unit '+u.element);
        b.id='p'+u.p;
        b.title=u.label;
        b.setAttribute('aria-pressed',selected===u.p);
        const hint=sources.includes(u)?(targets.includes(u)?'互助':'支援'):targets.includes(u)?'受益':'';
        b.append(create('b',u.name),create('small',names[u.element]+(u.element!==start[u.p]?'*':'')+
          (u.options.length>1?' ↔':'')+(hint?' · '+hint:'')));
        if (hint) b.classList.add('linked');
        el.append(b);
      }
      root.append(el);
    });
  }
  draw();
}

export function formationMap(snapshot) {
  const payload=JSON.stringify(formationData(snapshot)).replaceAll('<','\\u003c');
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>元素同行与支援 · 编队记录</title>
<style>
*{box-sizing:border-box}
body{margin:0 auto;max-width:1200px;padding:28px 22px 50px;background:#f6f6f2;color:#183535;font:15px/1.55 system-ui,'Microsoft YaHei',sans-serif}
h1,h2,p{margin:4px 0 10px} h1{font-size:clamp(24px,3.2vw,38px);letter-spacing:-.03em} h2{font-size:26px}
header,nav,.colors,.links,#jump{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
header{justify-content:space-between;align-items:end;border-bottom:1px solid #b8c7c5;padding:0 0 16px}
small,#stamp,#meta{font-size:13px;color:#466361}
nav{padding:18px 0}input,button{color:inherit;font:inherit;background:white;border:1px solid #ccd7d5;border-radius:8px;padding:6px 12px}
button{cursor:pointer}button:disabled{opacity:.6;cursor:default}
button:hover:not(:disabled),button:focus-visible{outline:2px solid #11685b;outline-offset:1px}
input{width:165px}#trial{margin-left:auto;color:#175d51;font-weight:600}
main{display:grid;grid-template-columns:minmax(0,1fr) 265px;align-items:start;gap:20px}
aside{position:sticky;top:10px;padding:18px;border-radius:14px;background:white;border:1px solid #d9e2dc;max-height:calc(100vh - 24px);overflow:auto}
aside p{color:#425b5a;font-size:14px}.trait{font-weight:650;overflow-wrap:anywhere}
.links{margin:12px 0;gap:5px}.links small{width:100%}.links button{font-size:13px;padding:3px 7px}
.note{border-top:1px solid #d6dfdc;padding-top:12px;margin-top:16px}
#rows{display:grid;gap:7px}
.line{display:grid;grid-template-columns:110px repeat(5,minmax(0,1fr));gap:6px}
.fire{--tint:#ffe4d6;--ink:#943f20}.water{--tint:#deedfd;--ink:#24598a}
.wind{--tint:#d9f2e4;--ink:#166451}.dark{--tint:#eae1fa;--ink:#654497}
.light{--tint:#fff2c2;--ink:#815816}.mixed{--tint:#edece7;--ink:#655b52}
.summary,.unit,.colors button{background:var(--tint);color:var(--ink);border:1px solid transparent}
.summary,.unit{padding:7px 4px;min-height:61px;border-radius:9px;text-align:center}
.summary{text-align:left;padding-left:9px;background:white;border-left:4px solid var(--ink)}
.unit small,.summary small{display:block;color:inherit;font-size:12px}
.unit b{font-size:clamp(12px,1.25vw,15px);overflow-wrap:anywhere}
.linked{border-color:var(--ink)}button[aria-pressed=true]{background:#113f3c;color:white}
@media(max-width:920px){main{display:flex;flex-direction:column-reverse;align-items:stretch}aside{position:static;max-height:none}#rows{overflow-x:auto}.line{min-width:625px}body{padding:14px}#trial{margin-left:0}}
</style>
<header><div><small>编队记录　/　元素与支援</small><h1 id="headline"></h1><div id="meta"></div></div><span id="stamp"></span></header>
<nav><input aria-label="定位角色" placeholder="输入角色名" id="find" list="list"><datalist id="list"></datalist>
<span id="jump"></span><span id="trial" aria-live="polite"></span><button id="reset">恢复原色</button></nav>
<main><div id="rows"></div><aside><section id="info"></section>
<p class="note">选择角色后，支援指向该角色，受益表示该角色能影响对方，互助表示双方都在范围内。实际触发取决于战斗过程。</p>
<p>满五人后，除光以外只有一种元素才能激活同行。全光无效。</p>
<p>↔ 表示可切换。点击元素可预览同行变化，* 标出改色。伤害占比取原阵 30 秒模拟。预览不会操作游戏。</p>
</aside></main>
<script>(${render.toString()})(${payload},${rowElement.toString()},${reaches.toString()})</script></html>`;
}

export function writeFormationMap(snapshot) {
  const html=formationMap(snapshot);
  const file=path.join(local,'formation-map.html');
  fs.writeFileSync(file+'.tmp',html);
  fs.renameSync(file+'.tmp',file);
  return file;
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)
  console.log(writeFormationMap(JSON.parse(fs.readFileSync(path.join(local,'combat.json'),'utf8'))));
