# 实验交接

最后核对时间为上海时间 2026-12-27 16:31。实时状态请看两个目录的 live.md 和本机事件文件。

## 正在验证

- Irise 和 Shion 及两批联合换位保留现状。15:20 和 15:41 的两批都已核对存档。本机 `.local/formation-group.json`、`.local/formation-group-2.json` 的 applied 均为 3。统计结算编号 34101 之后的普通战斗。回退先核实当前站位，`group-trial.mjs undo` 一次只撤销一批。
- 已修正中位数和跨重启重复结算。16:32 已部署封印与单挑结果追踪、延后换装保护观察和原生封印启动。16:23:43 选关时用户接管，若为 `unowned` 保持原页面，继续离线工作。观察 `elixir-study` 完整率。试验装备已到期，核实下次推荐后的实际装备。
- 旧阵容第三批方案未达标。157 人的新筛选产生两组候选。安全回到普通主界面后先运行 `node --experimental-vm-modules replay.mjs --verify`，再运行 `node --experimental-vm-modules support.mjs --explore --joint`。优先复核 Purua 和 Iridi、Tsutari 和 Shirayuki、El 和 Gane，首两批位置继续保护。Carne 同品质速度武器保护到 16:32:44。继续单列强化计时完整的验证集。
- 第 7 封印 16:08:15 首通，攻击灵药 +10，库存核实 21。第 8 封印需 50 亿，暂不具备资格。评估第 7 封印重刷相比第 4 封印的实际收益，观察本次灵药去向。用 `node --experimental-vm-modules carry.mjs --timers` 复核带增益回放，分开普通和封印，不将单次结果用于固定乘数校准。

## 恢复动作

运行 `node --test` 和 `node pilot.mjs status`。截至 16:24 已核实 Mina 累计 78 瓶攻击、9 瓶倍率、3 瓶暴击率，Carne 和 Astris 各新增 1 瓶速度，Melancia 新增 3 瓶暴击率。用本机最近的用药和持久化记录确认最新状态。第 4 封印提前补货、首通采样保护已验证。保留 Melancia 定向收集、Emer 星星和已有摆放。
