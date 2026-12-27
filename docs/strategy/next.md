# 实验交接

最后核对时间为上海时间 2026-12-27 20:28。先看两份 live.md 和本机事件，核对 `node pilot.mjs status`、`.local/worker.pid` 和 `node --test`。20:27:53 切换至进程 233084，现已 200 人，LR 进度超过 98%。切换当场排除，下一场已采样。维护用 `.\play.ps1 -Reload`，普通 stop 留作明确停止，不重复启动。

## 下一步

- 第 8 封印在 19:12:41 首通，实际 5366960269，暴击率灵药到账 10 瓶。已核实成就、次数和第 9 关解锁。第 9 封印目标 250 亿。第 7 封印可稳定取得 10 瓶攻击。之后按关卡分别运行 `node seal-audit.mjs`，核对开战时记录的三种权重对照与结算，追踪 challenge-recheck 之后有无补货成功。
- 192 人固定阵容的 200 人成就对照为 +12.11%，48 对第 8 关达标 12 → 25。到 200 人后重新采集 `node --experimental-vm-modules replay.mjs --verify --gear`，运行 `node --experimental-vm-modules achievement-impact.mjs ACH_UNIT_UNIQUE_200 8` 核对实际奖励。`node seal-economy.mjs` 核对攻击补给的时间成本。临近 LR 时检查 lrDeferred 和解锁后的补给恢复。到 200 人复跑 `node --experimental-vm-modules solo-audit.mjs`，核实 Melancia 达标数是否超过现有门槛。`node fever-audit.mjs` 看过量一亿倍成就距离，第 7 封印 20:05:12 胜利，实测 6030679543，已核实 10 瓶攻击补给。
- 截至 20:27 Mina 累计使用 384 瓶攻击、45 瓶倍率、24 瓶暴击率、1 瓶速度。Carne、Astris、Cryzea、Cosme 各新增 1 瓶速度，Melancia 新增 3 瓶暴击率。跟踪 elixir-study 完整率和 rateReview，待下次实际掉落核对 collectionDrops 是否只结束原用药观察。191 人多剂量速度筛查 46 例均未通过，实战仍以单瓶独立按帧确认为准。
- 188 人的 192 个换装候选及支援换位筛查未过门槛。190 人快照的 Bisra、Serica 扩展组独立复查未通过。194 人的 Carne 武器按帧 192 对短场和长场均为正，但原生短场未达门槛，每秒一步的短场复核仍有反向半组，保留原武器。Melancia 和 Asa 立牌已分别挂在 0、2。194 人招募预估 5511 毫秒无结果，改进后的两次预演都在 2100 毫秒内返回。19:35:45 实战 4632 毫秒完成三档预估，Fantara 19 级已入队。持续核对 recruit-preview.elapsed 和超时率。

## 长期保留

- 每块板一次性规划 30 枚徽章位和 10 张贴纸位，固定在 `.local/pins.json` 的 layouts 中。已有物品不重排，仅当无可用且收益通过的无重叠位置时才允许局部重叠。手动取下的副本保留。18:53:09 Sumire 自动挂到暴击率板格 4，覆盖为零，17 件旧物未动，共 18 件。19:46 和 19:47 已分别验证 Kira 攻击板 15 格、Ao 暴击率板 14 格。19:51:21 Splana 已预挂攻击板 16 格，未入队，入队后核对加成和原位置。20:09:56 Towa 暴击率板第 24 格、20:10:16 Storia 攻击板第 25 格，均未重叠，原 21 件未动。共 23 件，19 枚徽章和 4 张贴纸，无闲置。解锁 LR 后用 `node collection.mjs --encounters` 复核遇敌概率。运行 `node board-map.mjs --check`。新掉落核对 pin.slot、pin.overlap 和本机自动更新的 `.local/board-map.html`。保留 Melancia 定向收集、Emer 星星和现有目标。
- 20:27:48 第一次整队联合选色与换位完成，19 行增至 37 行，回读 285 个位置和元素一致。先看 .local/row-trial.json，并保留第 5 行支援。回退时先撤最近的整队试验，再考虑早期记录。保留 Irise 和 Shion 及四批联合换位。第四批 17:25:27 已生效，四批均核对存档，本机 formation-group 系列文件的 applied 分别为 3、3、4、4。已验证反向复算，实战将 62403 至 62603 与之后的用药场次分开。回退先核实当前站位，`group-trial.mjs undo` 一次只撤销一批。
- 玩家接管时清空旧计划，离开前台满 12 秒只允许退出仍有连续打开证据的程序选关页，已有恢复实测。保留所有 `unowned` 页面。直接启动挑战时不要打开选关页。
