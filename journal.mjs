import fs from 'node:fs';
import path from 'node:path';
import { median } from './rounds.mjs';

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
  const {equipped,beforeAutoEquip,beforeCollection,beforeMilestone,worn,recommendations,formation,contributions,combatCounts,repeat,critReturns,rateWindow,rateCurves,ranks,positions,progress,favoriteTimes,...state}=s;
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
    this.actions.push('- ' + new Date(now).toISOString() + ' ' + report.name + ' 灵药跟踪，' +
      show(report.before) + ' → ' + show(report.after) + '，' + stop[report.reason] + '。');
    this.actions = this.actions.slice(-20);
    this.key = '';
  }

  stop() {
    if (!this.start) return;
    for (const name of ['mechanics','strategy'])
      fs.appendFileSync(docs(name), '\n自动进程已停止，以上为最后一次采样。\n');
  }

  record(s, policy, req, ok, now, outcomes) {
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
      '- 装备目标 ' + (c.hunt.join('、') || '无') + '，星星目标 ' + (c.star || '无') + '。',
      '- 定向收集 ' + (target ? target.name + ' ' + target.kind + ' ' + target.wins + '/600' : '无') + '。',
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
        Math.ceil(advance.remaining/1000) + ' 秒。' + (advance.collect ? '暂缓换装、用药和其他挑战。' : '暂缓重刷。')] : []),
      '- 30 秒原生模拟 ' + (policy.forecast ? n(policy.forecast) : '待采样') +
        '，综合预测 ' + (policy.estimate() ? n(policy.estimate()) : '待采样') + '。',
      '', '## 最近操作', '', '点击只表示按钮触发。用角色数、胜场和库存核对实际收益。手动操作也会改变数据。', '',
      ...this.actions, ''
    ];
    fs.writeFileSync(docs('mechanics'), summary.join('\n'));
    fs.writeFileSync(docs('strategy'), history.join('\n'));
  }
}
