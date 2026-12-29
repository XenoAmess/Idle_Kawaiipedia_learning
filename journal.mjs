import fs from 'node:fs';
import path from 'node:path';
import { remainingSlots } from './board-layout.mjs';
import { median,nearRecruit } from './rounds.mjs';
import { kinds,supplyRates } from './elixir-flow.mjs';

const docs = name => path.join(import.meta.dirname, 'docs', name, 'live.md');
const tier = ['—', 'C', 'UC', 'R', 'SR', 'LR'];
const n = x => Number(x).toLocaleString('en-US');
const pct = x => x === null ? '已解锁全部档位' : (100*x).toFixed(5) + '%';
const holds = {player:'玩家接管',mini:'迷你模式',grace:'等待焦点切换后的保护期结束',
  'result-paused':'结算已手动暂停','not-ready':'游戏未就绪',settings:'设置面板仍打开',
  dialog:'存在其他面板',unowned:'保留玩家打开的面板'};

// The single pilot publishes a complete sample even if a reader still
// holds an open descriptor to the previous tick.
export function publishStatus(file,status) {
  fs.writeFileSync(file+'.tmp',JSON.stringify(status));
  try {
    fs.renameSync(file+'.tmp',file);
    return true;
  } catch (e) {
    // Windows can refuse replacement while another process reads the
    // destination. Keep the last complete status and retry on the next tick.
    if (process.platform==='win32' && ['EPERM','EBUSY','EACCES'].includes(e.code) &&
        fs.existsSync(file)) return false;
    throw e;
  }
}

export function publicStatus(s,job) {
  const {doseTicket,lastLaunch,equipped,beforeAutoEquip,beforeCollection,beforeMilestone,worn,recommendations,formation,contributions,combatCounts,repeat,critReturns,rateWindow,rateCurves,rateCapped,ranks,positions,progress,favoriteTimes,...state}=s;
  const menus = {gear:'gear',bulk:'gear',invite:'invite',seals:'challenge'};
  const owner = menus[s.view];
  if (!state.reason && job !== undefined && owner &&
      (s.view==='seals' ? !s.ownSelector : job?.epoch !== s.epoch || job?.type !== owner))
    state.reason = 'unowned';
  return {...state,paused:!!(s.paused || state.reason),pauseReason:holds[state.reason] || null};
}
const label = { invite:'打开邀请', letter:'拆信', recruit:'选择角色', gear:'打开装备',
  recommend:'计算推荐', equip:'确认更换', cancel:'取消空方案', back:'返回', leave:'离开邀请',
  fever:'启动 FEVER', challenge:'打开挑战', select:'选关', start:'开始挑战', close:'关闭选关',
  collect:'继续冒险', solo:'天使单挑', elixir:'分配灵药',pin:'摆放收藏品' };

const potionNames={attack_up:'攻击',crit_rate_up:'暴击率',crit_mult_up:'暴伤',speed_up:'速度'};

export function elixirReport(s,dosing,review,proposal,now,advance,policy,gate={}) {
  const {flow,pending,study}=dosing.saved;
  const held=!!(s.focused || pending);
  const supply=held ? undefined : supplyRates(flow,now);
  const items=supply ? flow.stock : s.items;
  const rows=kinds.map(k=>({item:k,stock:items[k],...supply?.items[k]}));
  const reasons=[];
  if (pending) reasons.push('上次扣账尚未核实，暂停全部用药');
  else if (s.focused || s.paused) reasons.push('接管或保护期间暂停操作');
  else if (s.mode!=='normal' || s.fever.running || s.fever.ready || s.skillActive)
    reasons.push('等待普通战斗恢复');
  else if (s.invites.length) reasons.push('先处理邀请');
  else if (gate.gearReview) reasons.push('装备逐帧复核中，最多保留当前配置 180 秒');
  else if (study) reasons.push('用药后已观察 '+study.after.length+' / 3 场');
  else if (dosing.rounds.length<3) reasons.push('已收集 '+dosing.rounds.length+' / 3 场普通结算');
  if (!held && !s.paused && s.mode==='normal' && !s.fever.running && !s.fever.ready &&
      s.view==='home' && !s.skillActive && !s.invites.length && kinds.some(k=>items[k]>0)) {
    const seconds=until=>Math.ceil((until-now)/1000);
    for (const item of kinds) if (items[item]>0 && dosing.powerWaitUntil?.[item]>now)
      reasons.push(potionNames[item]+'等待十人训练重新估价，最多 '+seconds(dosing.powerWaitUntil[item])+' 秒');
    for (const item of kinds) if (items[item]>0 && dosing.hold[item]>now)
      reasons.push(potionNames[item]+(item==='speed_up' && dosing.missingSpeedUntil===dosing.hold[item]
        ? '药现场比价间隔剩余 ' : '药暂缓复核，剩余 ')+seconds(dosing.hold[item])+' 秒');
    const interval=dosing.interval(s,now);
    const burst=interval<120000 ? dosing.burstLimit(s,now) : 2;
    if (burst>2) reasons.push('持续高掉落，最多连续加速 '+burst+' 次，已加速 '+(dosing.saved.quickDoses||0)+' 次');
    const remaining=seconds(dosing.saved.last+interval);
    if (remaining>0 && !dosing.pick(s,now))
      reasons.push((interval===120000?'常规':'加速')+'用药间隔剩余 '+remaining+' 秒');
    if (dosing.next>now) reasons.push('下一次比价还需等待 '+seconds(dosing.next)+' 秒');
    if (advance?.collect && advance.missing && dosing.pick(s,now) &&
        !dosing.allowDuringCollection(s,now,advance,policy.forecast,policy.damage))
      reasons.push('保留第 '+s.nextSeal+' 封印首通样本，还差 '+advance.missing+' 场');
    if (!reasons.length && s.phase==='battle') reasons.push('等待普通战斗结算');
    if (!reasons.length && s.phase==='result' && s.resultLeft<6) reasons.push('本次结算复核时间不足');
  }
  if (review.child) reasons.push('速度药 '+review.amount+' 瓶逐帧验证中，已用 '+Math.max(0,Math.floor((now-review.started)/1000))+' 秒');
  else if (proposal && !(dosing.saved.usedAt?.speed_up>=proposal.captured))
    reasons.push('速度药 '+proposal.amount+' 瓶已通过离线验证，等待结算复核');
  else if (items.speed_up>=2 && !held && !s.paused && s.mode==='normal' && s.view==='home' &&
      !s.skillActive && !s.fever.running && !s.fever.ready && !s.invites.length) {
    // These affect the separate offline review. They do not block the
    // other three items or change the cooldown for a rejected live quote.
    if (nearRecruit(s,120)) reasons.push('速度审核等候临近的招募，避免阵容变更后作废');
    else if (s.fever.charge>=1680) reasons.push('速度审核等待本轮 FEVER 结束');
    else if (gate.powerUntil>now) reasons.push('小批速度药等同包主力药比价，最多再等 '+Math.ceil((gate.powerUntil-now)/1000)+' 秒');
    else if (gate.wait) reasons.push('四类药持续入库，等待合并下一批速度药');
    else if (gate.placing) reasons.push('速度审核等候下一次徽章或贴纸比价');
    else if (review.next>now) reasons.push('速度审核重试间隔剩余 '+Math.ceil((review.next-now)/1000)+' 秒');
    else if (s.phase!=='battle' || s.battleLeft<6) reasons.push('速度审核等待普通战斗开局');
    else reasons.push('暂无可用的批量速度药提名');
  }
  return {rows,minutes:supply?.minutes,reasons};
}

export function inventoryTable(report) {
  if (!report) return [];
  const {rows,minutes,reasons}=report;
  const sum=key=>rows.reduce((n,r)=>n+r[key],0);
  const signed=n=>n>0?'+'+n:String(n);
  const total=sum('stock');
  const result=['','## 灵药调度',''];
  if (minutes!=null) {
    result.push('最近 '+minutes.toFixed(1)+' 分钟，入库速率取近 5 和 15 分钟较快的一段。','',
      '| 类型 | 库存 | 入库 | 确认使用 | 净变化 | 入库每分钟 |','|---|---:|---:|---:|---:|---:|');
    for (const r of rows) result.push('| '+[potionNames[r.item],r.stock,r.incoming,r.spent,signed(r.net),r.rate.toFixed(2)].join(' | ')+' |');
    result.push('| 合计 | '+[total,sum('incoming'),sum('spent'),signed(sum('net')),'—'].join(' | ')+' |','');
  } else result.push('当前库存 '+total+' 瓶，暂无连续的收支记录。','');
  for (const reason of reasons) result.push('- '+reason+'。');
  return result;
}

export class Journal {
  start;
  actions = [];
  last = 0;
  key = '';

  study(report,now) {
    const show = r=>r.count ? r.count + ' 场占比 ' + pct(r.share) +
      (r.counts?'，攻击 '+r.counts.attacks+' 次，暴击 '+r.counts.crits+' 次，额外攻击 '+r.counts.echoCount+' 次':'') :
      '无同条件场次';
    const stop = {interrupted:'玩家接管或暂停',expired:'观测过期',formation:'阵容变化',gear:'换装',
      progress:'永久属性或收集变化',level:'角色升级',complete:'收齐样本',
      'short-baseline':'用药前同等级场次不足 3 场，无法完整对照'};
    this.actions.push('- ' + new Date(now).toISOString() + ' ' + report.name +
      (report.pair ? ' 两种灵药合并跟踪，' + report.item + ' ×' + report.amount + ' 和 ' +
        report.pair.item + ' ×' + report.pair.amount + '，' : ' 灵药跟踪，') +
      show(report.before) + ' → ' + show(report.after) + '，' + stop[report.reason] + '。');
    this.actions = this.actions.slice(-20);
    this.key = '';
  }

  stop() {
    if (!this.start) return;
    for (const name of ['mechanics','strategy'])
      fs.appendFileSync(docs(name), '\n自动进程已停止，以上为最后一次采样。\n');
  }

  record(s, policy, req, ok, now, outcomes, elixirs) {
    this.start ??= s;
    const time = new Date(now).toISOString();
    for (const entry of outcomes) {
      const result = {observed:'状态变化已确认',interrupted:'用户接管，停止归因',unconfirmed:'未能确认'}[entry.result];
      this.actions.push('- ' + time + ' ' + label[entry.action] + ' · ' + result +
        (entry.action === 'pin' ? '，' + entry.name + ' ' + entry.kind + ' → ' + entry.board +
          ' 第 ' + entry.slot + ' 格' + (entry.projection ?
            '，未入队，按 ' + entry.projection.level + ' 级入队推演，30 秒全队伤害增加 ' + n(entry.projection.gain) :
            '，全队模拟增幅 ' + entry.gainPercent + '%') : '') +
        (entry.action === 'elixir' ? '，' + entry.name + ' ' + entry.item + ' ×' + entry.amount +
          '，库存 ' + entry.before.stock + ' → ' + entry.after.stock + '，模拟全队增幅 ' + entry.gainPercent + '%' +
          (entry.expectedPercent == null ? '' : '，暴击期望估计 ' + entry.expectedPercent + '%') :
          entry.damage ? '，实战伤害 ' + n(entry.damage) : '') +
        (entry.action === 'equip' && entry.slots?.length ?
          '，核实 ' + entry.slots.length + ' 个装备槽，15 分钟内换回 ' +
          entry.slots.filter(slot=>slot.reversedAfterMs>0).length + ' 个' : '') +
        (entry.action === 'solo' && entry.equipped != null ? '，装备阶数 ' + entry.before + ' → ' + entry.equipped : '') +
        (entry.won != null ? (entry.won ? '，获胜' : '，未突破') : ''));
    }
    if (req) {
      const id = req.value ?? '';
      this.actions.push('- ' + time + ' ' + label[req.action] + ' ' + id + (ok ? ' · 已点击' : ' · 已跳过'));
      this.actions = this.actions.slice(-20);
    }
    const status = publicStatus(s,policy.job);
    const key = [s.view, s.mode, status.reason, status.paused, s.roster, s.nextSeal, s.invites.join(),Object.values(s.items).join()].join('/');
    if (!req && !outcomes.length && key === this.key && now - this.last < 15000) return;
    this.last = now;
    this.key = key;
    const common = '本地自动记录，' + time + '。关闭后保留最后一次观测。\n\n';
    const rows = s.seals.map(([count,best],i) => count || best ? '| ' + (i+1) + ' | ' + count +
      ' | ' + n(best) + ' |' : '').filter(Boolean);
    const c = s.collection;
    const target = c?.search;
    const collection = c ? [
      '- 装备目标 ' + c.hunt.length + '/' + c.huntLimit + ' ' + (c.hunt.join('、') || '无') + '，星星目标 ' + (c.star || '无') + '。',
      '- 定向收集 ' + (target ? target.name + ' ' + target.kind + ' ' + target.wins + '/600' : '无') + '。',
      '- 剩余板位 徽章 ' + (remainingSlots(c.boards,'pin') ?? '未知') +
        '，贴纸 ' + (remainingSlots(c.boards,'sticker') ?? '未知') + '。',
      '- 待摆放 ' + (c.free.map(p=>p.name+' '+p.kind+' ×'+p.count+(p.recruited?'':'（未入队）')).join('、') || '无') +
        '，技能书' + (c.skillOpen ? '已开放' : '未开放') + '。'
    ] : [];
    const summary = [
      '# 实时机制观察', '', common + '- 当前为 ' + s.mode + ' / ' + s.phase + '，界面为 ' + s.view + '。',
      '- 稀有度累计进度 ' + pct(s.unlock) + '。第 ' + s.nextSeal + ' 封印目标为 ' + n(s.nextHp) + '。',
      '- FEVER 充能 ' + s.fever.charge + ' 秒，' + (s.fever.running ? '正在进行' : s.fever.ready ? '可开启' : '充能中') + '。',
      '- 可用邀请档位 ' + (s.invites.map(i=>tier[i]).join('、') || '无') + '。',
      '- 灵药库存 ' + Object.entries(s.items).map(([k,v]) => k + ' ×' + v).join('，') + '。',
      ...collection,
      '- 邀请倒计时 ' + (s.waiting.map(([i,sec]) => tier[i] + ' ' + sec + ' 秒').join('，') || '无') + '。',
      '', '| 封印 | 胜场 | 最高伤害 |', '|---|---:|---:|', ...rows, ''
    ];
    const mid = median(policy.damage);
    const advance=policy.advanceWindow(s,now);
    const history = [
      '# 本次运行交接', '', common + (status.paused ? '暂停操作，' + (status.pauseReason || '等待游戏就绪') + '。' :
        '当前流程为 ' + (policy.job?.type ?? s.mode) + '。'),
      '', '- 角色数 ' + this.start.roster + ' → ' + s.roster + '，等级合计 ' + this.start.levels + ' → ' + s.levels + '。',
      '- 稀有度进度 ' + pct(this.start.unlock) + ' → ' + pct(s.unlock) + '。',
      '- 近期普通结算样本 ' + policy.damage.length + ' 场，中位伤害 ' + (mid ? n(mid) : '待采样') + '。',
      ...(advance ? ['- 第 ' + s.nextSeal + ' 封印还差 ' + advance.missing + ' 场，冷却剩余 ' +
        Math.ceil(advance.remaining/1000) + ' 秒。' + (advance.collect ? '暂缓换装及其他挑战，用药按库存和预测判断。' : '暂缓重刷。')] : []),
      '- 30 秒原生模拟 ' + (policy.forecast ? n(policy.forecast) : '待采样') +
        '，综合预测 ' + (policy.estimate() ? n(policy.estimate()) : '待采样') + '。',
      ...inventoryTable(elixirs),
      '', '## 最近操作', '', '点击只表示按钮触发。用角色数、胜场和库存核对实际收益。手动操作也会改变数据。', '',
      ...this.actions, ''
    ];
    fs.writeFileSync(docs('mechanics'), summary.join('\n'));
    fs.writeFileSync(docs('strategy'), history.join('\n'));
  }
}
