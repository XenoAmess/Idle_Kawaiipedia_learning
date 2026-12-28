# Idle Kawaiipedia 自动游玩

在 Windows 上通过 Chrome DevTools Protocol（CDP）操作 Steam 的 Starlit Archive: Idle Collector（4433840）。使用游戏自身的按钮招募、开启 FEVER、换装、挑战和继续离线结算。策略由本地 Node.js 进程执行，不需要每步调用模型。

## 启动和停止

已在 Windows 11、Node.js 24、Windows PowerShell 5.1 和游戏 1.1.2 和 1.1.3 上实测。先登录 Steam。在仓库目录运行以下命令。

```powershell
.\play.ps1
node pilot.mjs status
node pilot.mjs stop
```

- 第一行启动游戏和后台程序。游戏已运行就只尝试连接。重复启动会被拦截。普通 Steam 启动的实例如果没有调试口，脚本不会擅自重启它。
- 自动进程按游戏配置目录互斥。Windows 命名管道只用于独占，进程结束时由系统释放，不接收控制指令。进程号和停止请求仍保留在启动它的仓库中，查看和停止请使用同一目录。维护更新可用 `.\play.ps1 -Reload`。旧程序最多等 3 分钟，在普通战斗还剩至少 9 秒，或已记录的普通结算还剩 2 至 5.5 秒时确认退出。接管、菜单流程、待核实操作、速度审核和用药跟踪期间不切换。确认并释放进程锁后才启动替代进程。超时则放弃切换，游戏保持原状。仅需等候安全退出而不重启时用 `node pilot.mjs drain`，它只在普通战斗开头交接。
- 启动脚本同时运行一个本地守护进程。只有一个工作进程能操作游戏。工作进程确认读到游戏后意外退出时，守护进程会在 3、6、12 秒后依次尝试恢复，10 分钟内最多 3 次。每次都要重新取得游戏锁，核实原游戏进程和浏览器会话。主动停止、维护交接、游戏关闭、程序检测出的错误或首次读取失败时不会重启。守护进程本身随本次运行结束，不随系统启动。直接执行 `node pilot.mjs run` 仍可单独运行工作进程。
- `node health.mjs` 仅读取本机日志和状态。`issues` 列出进程、暂停、断线、结算和账本异常。`session` 给出当前连续观测时长、结算数、最长间隔和两小时、一天检查结果，`elixirs` 只累计该段内核实的回执。`retainedEvents` 包括本机所保留的新旧日志，可能包含旧版本事件。
- 第二行只查看当前状态。第三行停止自动操作，保留游戏窗口。可以随时自己切到游戏接管。离开游戏后至少等待 12 秒才恢复。手动打开的编队、装备和挑战面板需由玩家自行收尾。
- 默认安装位置为 `Z:\SteamLibrary\steamapps\common\Idle Kawaiipedia`。其他路径先设置当前终端的 `$env:KAWAII_GAME_DIR`。无需安装 npm 包。用 `node --test` 运行回归测试。
- 正常关闭游戏或执行停止命令后，自动程序会退出。没有注册系统自启动项。连接建立后遇到 CDP 短暂不可用，常驻程序释放旧连接并在 3.5、7、14、28 秒后重试，后续每 30 秒重试一次。只重新连接同一游戏进程与浏览器会话。首次启动失败、接口不兼容等连续四次错误仍会退出。`connection-restored` 表示重连后已完成一轮主循环。

## 接入方式与边界

`launch.mjs` 只读定位本机 ASAR 启动代码，在启动阶段短暂使用主进程调试器。首个窗口以非激活方式显示，初始放到其他窗口之后。游戏可能记住窗口模式，之前的全屏状态可能需要手动恢复。初始放置完成后关闭主进程调试器。常驻程序不控制操作系统窗口，不发送桌面输入，也不使用 OCR、DLL、MCP、存档编辑或游戏文件补丁。

渲染器调试端口使用随机端口号，仅允许本机回环地址。启动时检查端口所属进程、游戏路径和目标网页。调试接口权限很高，不要转发端口或在不受信任的多用户环境中运行。常驻程序通过 CDP 读取模块作用域中的游戏状态，点击已知按钮，天使单挑调用游戏的原生开始函数并等待正常结算。游戏更新可能改变变量、页面结构和启动断点，遇到不兼容版本应重新核对。

## 阵型实验

- `node formation.mjs` 只做模拟。它寻找能补齐高输出角色所在元素行的换位方案，先初筛，再对前三个方案增加样本复测。
- 先运行 `node --experimental-vm-modules replay.mjs --verify`，再运行 `node --experimental-vm-modules support.mjs`。后者只读取已核对的本机战斗快照，保护两名主力和已匹配的元素行，搜索可增加定向支援的换位。按多种时长和样本量下最低的模拟增幅排序，不操作游戏。
- `node --experimental-vm-modules support.mjs --explore --joint` 允许牺牲次要元素行，离线组合三对互不重叠的换位。输出每一步的增幅和 160 次模拟的复核结果。`qualifies` 表示通过离线条件。实际换位仍需在当前阵容通过原生模拟。
- `node --experimental-vm-modules support.mjs --explore --extend A B C D` 对尚未执行的 A 与 B、C 与 D 两对预案，按新站位寻找下一对支援。可指定一至三对，使用真实角色名。只做离线计算，保护已记录的站位。
- `node --experimental-vm-modules replay.mjs --verify --rows` 核对快照，比较不换位时能补齐或更换元素行的合法选项。省略 `--verify` 可复算已有的带元素选项的已核验快照。不会切换游戏内的元素。核验后可用浏览器打开 `.local/formation-map.html` 查看支援方向和同行倍率。选择角色后可在图上试切元素，观察受影响的行。页面只读，显示快照采集时刻。
- 加上 `--explore` 也搜索能强化支援角色特性的邻格，并允许试算失去次要元素行的代价。仍保留两名主力的位置、主力所在行的加成及已有换位记录涉及的角色。
- `node trial.mjs Irise Shion` 是一次真实的双人换位实验。两个参数为角色当前显示名。脚本会先用 80 个样本比较原位置和拟交换位置。预测提升至少 15% 才会执行。已有实验备份时不会重复进行。
- `node trial.mjs undo` 在位置仍符合实验记录时换回这两人。不会整档回滚。原位置保存在本机 `.local/formation-trial.json`。这两项操作都只在普通结算、没有 FEVER 或待领邀请且玩家没有接管时使用游戏原生换位处理函数。常驻循环不主动改阵。
- `node group-trial.mjs A B C D E F` 会实际交换 A 与 B、C 与 D、E 与 F。使用已验证的两至四对角色名，不能与单次实验中的角色重叠。先停止常驻进程，避免两者竞争同一结算窗口。命令在同一普通结算内复核 30 秒和 10 秒模拟增幅分别至少为 15% 和 10%。每一步记录在本机 `.local/formation-group.json`，若中途接管会保留已完成的调整。用 `node group-trial.mjs undo` 逆序复位。遇到待核对记录或新位置不符时拒绝回退。完成后可用 `.\play.ps1` 恢复常驻程序。
- 上一批成功并核对过位置后，可用 `node group-trial.mjs --append G H I J` 添加互不重叠的新批次。第二批独立记录为 `.local/formation-group-2.json`。每次 `undo` 只处理最新一批。之前的批次保留，直到再次明确回退。
- 用 `node --experimental-vm-modules replay.mjs --verify --gear` 额外采集符合条件的同品质备选装备。再用 `node --experimental-vm-modules gear-scout.mjs` 离线筛查。输出中的 `gains` 是相对增量，0.02 表示 2%。这两条命令都不会穿戴装备。
- 按帧复查可用 `node --experimental-vm-modules gear-scout.mjs --frames Carne weapon eq-870`，用筛查报告中的角色名、槽位和目标实例替换示例。默认 48 组种子，加 `--holdout` 改用 160 至 207。每组双方预热 15 秒，比较同场前 10 秒和全程 30 秒。输出两半样本的相对增幅、胜出组数及配对差值标准误与基准均值的比值。此命令只读本机快照，不能触发换装。

## 永久消耗与复盘

常驻程序按库存、掉落速率、战斗贡献和模拟收益分配游戏内获得的四类灵药，满足复核条件时可整批使用。相同结算里的两笔用药分别复核。消耗不可撤销，只调用游戏背包的使用函数，不涉及支付。连接丢失时，`.local/doses.json` 中的 `pending` 暂停后续用药。恢复后用原请求标识读取游戏内保留的回执，逐项核验库存、已用数量和属性。同一页面仍持有提交前的一次性标识时，先撤销标识再解除未送达请求，迟到的调用也会被拦下。确认已生效的只记账一次，证据不足时继续冻结。可用 `node elixir-audit.mjs 60` 复查最近一小时的用药量、重复回执与两笔连用情况。

用 `node elixirs.mjs attack_up` 做只读灵药对照。也可指定 `crit_rate_up`、`crit_mult_up` 或 `speed_up`。脚本用整批库存的假设值比较角色，不会使用物品。若中途有升级、换装、接管或库存变化，丢弃本轮对照。

复盘已使用的灵药时，先运行 `node --experimental-vm-modules replay.mjs --verify`，再运行 `node --experimental-vm-modules dose-impact.mjs Cryzea speed_up 1 --frames`。替换名字、类型和瓶数即可。只在本地副本中扣除这部分增量，保持当前等级、装备和阵容，读出 10、30、60 秒各 160 样本的全队伤害和个人、队友每秒伤害差。可选的 `--frames` 增加两组各 48 对种子的每秒 60 步复查，其中个人与队友的差值是 30 秒总伤害之差。不能退药或更改存档。

用 `node collection.mjs` 查看定向收集、星星目标和空余板位。优先模拟已加入角色的前两种闲置物品，可以加角色名筛选，例如 `node collection.mjs Melancia`。没有可用物品时可以预估当前追踪目标掉落后的效果。输出的 `owned: false` 表示假设掉落。不会移动已有摆放或改动追踪目标。

常驻程序优先放置已入队角色的闲置徽章和贴纸。尚未入队时，用名单副本模拟加入。只有两个样本量都选出同一个有增益的板，且能完全错开已有物品时才提前挂载。提前挂载的加成要等本人入队才参与战斗。徽章板首次出现时，一次规划 30 个徽章位和 10 个贴纸位，并保存到本机。已上板物品保留原坐标，新物品从固定位置中挑选，只允许必要的边缘重叠，程序不重新排布。查看徽章板不会取消自动摆放。程序在本机 `.local/pins.json` 记下已观察到的手动取下数量，不会自动挂回这些副本。仅预览的物品不会被摆放。常驻程序启动或检测到摆放变化时更新本机 `.local/board-map.html`。分区图标记未入队角色，可隐藏预留位、悬停查看坐标，展开“查看已挂物品”可按格号核对角色和物品编号。已打开的页面需刷新。也可运行 `node board-map.mjs` 从本机 `status.json` 和 `pins.json` 重新生成。

## 离线回放

在安装游戏的本机，用 Node 24 加载 Steam 游戏包里的模拟器。只在内存中读取依赖，运行时调低回放进程优先级。Node 会提示 VM Modules 仍是实验功能。

```powershell
node --experimental-vm-modules replay.mjs --capture
node --experimental-vm-modules replay.mjs Melancia Mina Carne
node --experimental-vm-modules replay.mjs --verify
```

第一行只读取普通战斗数据并保存到本机 `.local/combat.json`。第二行完全离线，分别试算给指定角色 1 瓶速度灵药，输出 10、30 和 60 秒相对全队基准的增幅百分数。第三行只在无人接管、无弹窗的稳定普通战斗中运行，重新采集并对照渲染器模拟的总伤害和逐人 DPS。出现差异时停用该次回放结果。这些命令不参与实时用药。

`node --experimental-vm-modules carry.mjs --record 300` 在常驻程序运行时只读采集 300 秒普通结算快照，保存在本机 `.local/warm-*.json`。省略 `--record 300` 可离线复算。按实际下一场比较预热基准、带攻条及临时增益的预测和实战伤害。遇到换装、用药、接管或漏场会排除相应记录。每次计算都要先核对预热对照组，模拟中仍需估算下一次技能爆发的时间。此实验暂不影响实际决策。

`node --experimental-vm-modules carry.mjs --frames` 只处理带有效强化计时的配对，在副本中以每秒 60 步比较。每条输出含按秒、按帧和各自的 24 样本均值与中位数。字段 `frame` 是按帧均值，`frame50` 是按帧中位数。普通战斗和封印请分开统计。

用 `node --experimental-vm-modules replay.mjs --verify` 得到本机快照，再运行 `node --experimental-vm-modules formation-frames.mjs El Vacaria Edana Quadra`。每两个名字对应一次换位，不能重复。程序只在离线副本中交换，重算同行加成，预热 15 秒后测量 30 秒。结果含两种布局的 32 样本均值、中位数和各角色贡献的伤害总量，按变动绝对值排序。末尾加 `--holdout` 时改用独立的 48 组配对样本。两种模式都报告 10 秒和 30 秒的平均增幅、标准误、胜出次数和前后半段结果。对已实施的方案再输入同一组名字，表示模拟换回。

- [游戏原生机制](docs/mechanics/README.md)
- [游玩策略和交接](docs/strategy/README.md)
- [实测结果与失败经验](docs/strategy/experiments.md)

本地运行自动更新 `docs/mechanics/live.md` 和 `docs/strategy/live.md`，在动作、接管和界面变化时刷新，空闲约每 15 秒刷新。原始记录保留在 `.local/`。公开仓库只提交代码、规则、可复用的结论与经过筛选的实验数据。

本项目按 [GPLv3](LICENSE) 发布，游戏本体及资产不随项目分发。
