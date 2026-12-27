# 实验交接

最后核对时间为上海时间 2026-12-27 15:50。实时状态请看两个目录的 live.md 和本机事件文件。

## 正在验证

- Irise 和 Shion 及两批联合换位保留现状。15:20 和 15:41 的两批都已核对存档。本机 `.local/formation-group.json`、`.local/formation-group-2.json` 的 applied 均为 3。统计结算编号 34101 之后的普通战斗。回退先核实当前站位，`group-trial.mjs undo` 一次只撤销一批。
- 已修正中位数和重复结算。观察主动操作中断时的排除记录，区分普通伤害和 FEVER。
- 第 7 封印 15:49:25 挑战未过，实战 491,207,585，最早 16:04:25 再次具备尝试资格。追踪最近 5 场及 `advance`。第 4 封印继续按库存和收益评估。用 `node --experimental-vm-modules carry.mjs` 复核带增益回放，分开普通和封印，不将单次结果用于固定乘数校准。

## 恢复动作

运行 `node --test` 和 `node pilot.mjs status`。截至 15:50 已核实 Mina 累计 51 瓶攻击、6 瓶倍率，Carne 新增 1 瓶速度，Melancia 新增 3 瓶暴击率。用本机最近的用药和持久化记录确认最新状态。第 4 封印提前补货、首通采样保护已验证。保留 Melancia 定向收集、Emer 星星和已有摆放。
