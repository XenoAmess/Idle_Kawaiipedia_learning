<p align="center">
  <a href="https://store.steampowered.com/app/4433840/Starlit_Archive_Idle_Collector/">
    <img src="https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/4433840/04ec81eb748667abc3576fc40b00be8ec724e757/header_2x.jpg" width="100%" alt="Starlit Archive: Idle Collector 官方宣传图，点击前往 Steam 商店">
  </a>
</p>

<h1 align="center">Starlit Archive: Idle Collector · 自动游玩助手</h1>

<p align="center">
  <strong>让 AI 帮你启动一次，本地脚本负责日常游玩。想自己玩时，切回游戏即可接管。</strong>
</p>

<p align="center">
  <a href="#用-ai-启动"><strong>用 AI 启动</strong></a> ·
  <a href="https://store.steampowered.com/app/4433840/Starlit_Archive_Idle_Collector/">Steam 商店 ↗</a> ·
  <a href="#快速开始">手动启动</a> ·
  <a href="#编队预览">编队预览</a> ·
  <a href="#实验手记">实验手记</a> ·
  <a href="docs/guide.md">使用手册</a>
</p>

[Starlit Archive: Idle Collector][steam] 是 Prismaiden 开发的放置收集游戏（Steam App ID `4433840`）。伙伴会自动战斗和升级。这款**非官方 Windows 助手**还能替你挑选新伙伴、比较装备、调整阵容和挑战封印。

## 用 AI 启动

**第一次用？推荐让 AI 智能体帮你启动。** 即使游戏装在另一个盘，它也能从 Steam 库找到游戏，检查 Node.js，识别已有进程，最后确认助手是否在运行。启动后就可以关掉对话，日常游玩和故障恢复无需模型或 API 密钥。

登录 Steam 并安装[游戏][steam]。新存档请先完成初始选人，再正常退出游戏。然后**复制下面的提示词**，发给能在这台 Windows 电脑上运行 PowerShell 的智能体，例如 Codex。

> [!WARNING]
> 自动游玩会改变游戏进度，可能分解有更强替代品的装备、使用灵药和 Zenith 材料。**分解和消耗不可撤销。** 只想模拟时请看[编队预览](#编队预览)。

```text
请在本机为 Steam 游戏 4433840 启动自动游玩。
使用 GitHub 仓库，已有就复用，否则克隆。
XenoAmess/Idle_Kawaiipedia_learning
先读 AGENTS.md 和 docs/agent-start.md。
按指引检查并启动，已有实例就复用。
允许默认策略调阵、换装、分解装备和消耗材料。
我接管时请让出控制，不抢焦点，不上传本机数据。
核实运行状态，告诉我如何停止，然后结束任务。
```

下次在同一仓库里，直接说「请按[启动与验收指引](docs/agent-start.md)启动自动游玩，核实后告诉我状态」就行。也可以随时[手动启动或停止](#快速开始)。

## 助手能做什么

除了领取离线收益、开启 FEVER，助手还会用游戏自带的模拟器比较方案。

| 招募伙伴 | 挑战封印 | 收集徽章 |
| :---: | :---: | :---: |
| [![邀请函里的三位候选人][invite]][invite-full] | [![封印挑战的目标与奖励][seal]][seal-full] | [![游戏中的攻击徽章板][board]][board-full] |
| 逐个试算候选人入队后的全队伤害。 | 结合模拟和近期战绩选择挑战时机。 | 每板规划 30 枚徽章和 10 张贴纸。 |

<p align="center"><sub>以上为 Steam 官方游戏截图，点击可看大图。下方的编队预览来自本项目。</sub></p>

## 快速开始

实测环境为 **Windows 11 · Node.js 24 · Windows PowerShell 5.1**。已在游戏 **1.3.1**（Steam 构建 `27827157`）核对启动和模拟。游戏更新后可能需要重新适配。

1. 登录 [Steam][steam] 并安装游戏。新存档先完成初始选人。安装 [Node.js 24](https://nodejs.org/zh-cn/download)，无需安装 npm 依赖。
2. 下载或克隆本仓库，在包含 `play.ps1` 的目录打开 PowerShell。
3. 找到包含 `Starlit Archive Idle Collector.exe` 的文件夹。若不是默认的 `Z:\SteamLibrary\steamapps\common\Idle Kawaiipedia`，把下面的示例路径改成实际目录，在当前终端执行。

```powershell
$env:KAWAII_GAME_DIR = 'D:\SteamLibrary\steamapps\common\Idle Kawaiipedia'
```

游戏关闭时，运行下面的命令即可启动游戏和后台助手。**这会启用自动换装、调阵、装备分解和材料消耗。分解与消耗不可撤销。**

```powershell
.\play.ps1
```

| 想做什么 | 在启动助手的同一目录操作 |
| --- | --- |
| 查看游戏和助手状态 | `node pilot.mjs status` |
| 自己玩一会儿 | 切回游戏。离开游戏窗口至少 12 秒后，助手才会恢复。 |
| 查看连续运行时长和异常 | `node health.mjs` |
| 停止助手，保持游戏打开 | `node pilot.mjs stop` |

**已经从 Steam 打开了游戏？** 脚本只会尝试连接已有实例。如果普通启动的游戏无法连接，等方便时正常退出游戏，再运行 `.\play.ps1`。详见[启动、重连与维护](docs/guide.md#启动和停止)。

## 编队预览

**换一个元素，能让整行获得加成吗？** 在下面的虚构阵容里，把第二行的「明焰」从水切到火，生效行就从 8 行变成 9 行。点选角色还能看到谁在支援她、她能支援谁。页面上的试改不会写回游戏。

![助手的编队预览示例。明焰改为火元素后，第二行获得攻击 ×1.5，右侧列出支援关系。](docs/images/formation.png)

**只想看自己的阵容？** 先按上文设置路径。游戏关闭时单独运行 `node launch.mjs`，它会启动游戏并提供本机连接，不会启动自动游玩。已通过助手启动游戏时可跳过这步。若想停止后台操作，先执行 `node pilot.mjs stop`。

等游戏进入非 FEVER 的普通战斗，关闭弹窗并切出游戏，再运行以下命令。

```powershell
node --experimental-vm-modules replay.mjs --verify
```

全队总伤害和逐人秒伤匹配后，用浏览器打开 `.local/formation-map.html`。想进一步比较换位或装备，可查阅[阵型实验](docs/guide.md#阵型实验)和[离线回放](docs/guide.md#离线回放)。

## 实验手记

| 问题 | 记录 |
| --- | --- |
| [换位和切换元素有多大用？][rows] | **模拟** · 同一支 203 人队伍调整后，生效行从 19 行增至 38 行。30 秒平均伤害在 160 次原生模拟中提高 3.36%，独立逐帧复算提高 3.75%。 |
| [为什么筛了 3,654 套方案却没换人？][rejected] | **未采用** · 只有 4 套通过初筛。在 48 组配对模拟中，每套都有 45～46 组的前 10 秒伤害更高，平均值却都下降了。最终保留原阵。 |
| [第 9 封印首通拿到了什么？][clear] | **实战** · 单场打出约 279.66 亿伤害，通关计数变为 1，确认收到 10 瓶暴击倍率灵药。单场结果无法说明换位带来了多少提升。 |

## 继续探索

- [使用手册](docs/guide.md) · 查看守护进程、[灵药消耗](docs/guide.md#永久消耗与复盘)、[徽章板地图](docs/guide.md#定向收集与徽章板)和实际换位的撤销方法。
- [游戏机制](docs/mechanics/README.md) · 查 FEVER、稀有度、装备、元素行和收藏的计算规则。
- [游玩策略](docs/strategy/README.md) · 了解助手何时行动、何时等待，以及如何处理玩家接管。
- [完整实验记录](docs/strategy/experiments.md) · 对照预测、实战结算和被淘汰的方案。开发时可用 `node --test` 运行回归测试。

---

助手通过本机 Chrome DevTools Protocol（CDP）读取状态并调用游戏原生操作，不使用 OCR 或系统键鼠，不直接编辑存档或游戏文件。请勿转发调试端口，或公开个人存档、连接信息和原始日志。详见[接入方式与边界](docs/guide.md#接入方式与边界)。

项目代码采用 [GPLv3](LICENSE)。本项目与 Prismaiden 无官方关联。宣传图与游戏截图均引用自 [Steam 商店][steam]，版权归各自权利人所有。仓库不分发游戏本体或游戏素材。

[steam]: https://store.steampowered.com/app/4433840/Starlit_Archive_Idle_Collector/
[invite]: https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/4433840/dcdcd1963912069c06097a8bba437a029383438c/ss_dcdcd1963912069c06097a8bba437a029383438c.600x338.jpg
[invite-full]: https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/4433840/dcdcd1963912069c06097a8bba437a029383438c/ss_dcdcd1963912069c06097a8bba437a029383438c.1920x1080.jpg
[seal]: https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/4433840/7c202da4834de0a8316c30f36dcb042370bd2af5/ss_7c202da4834de0a8316c30f36dcb042370bd2af5.600x338.jpg
[seal-full]: https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/4433840/7c202da4834de0a8316c30f36dcb042370bd2af5/ss_7c202da4834de0a8316c30f36dcb042370bd2af5.1920x1080.jpg
[board]: https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/4433840/0bbcac17e88f23dd27460e42b056c42cbd043ae7/ss_0bbcac17e88f23dd27460e42b056c42cbd043ae7.600x338.jpg
[board-full]: https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/4433840/0bbcac17e88f23dd27460e42b056c42cbd043ae7/ss_0bbcac17e88f23dd27460e42b056c42cbd043ae7.1920x1080.jpg
[rows]: docs/strategy/experiments.md?plain=1#L274
[rejected]: docs/strategy/experiments.md?plain=1#L269
[clear]: docs/strategy/experiments.md?plain=1#L360
