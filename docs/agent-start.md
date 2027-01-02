# AI 智能体启动与验收

[用户提示词](../README.md#用-ai-启动) · [仓库规则](../AGENTS.md) · [运行手册](guide.md)

只处理用户这次要求的启动。**已有助手就核对运行状态，没有才启动。** 成功后把日常操作和恢复交给本机守护进程。不要改策略、提交本地状态、安排巡检或等长时样本。

## 1. 在玩家的 Windows 电脑上检查

- 需要能运行本机 PowerShell 的会话。复用已有仓库，首次使用可运行 `git clone https://github.com/XenoAmess/Idle_Kawaiipedia_learning.git`。进入包含 `play.ps1` 的根目录。按 [AGENTS.md](../AGENTS.md) 阅读交接文档。全新克隆没有 `.local/` 和两份 `live.md` 属正常情况。
- 先确认用户要启用自动游玩。默认策略可调阵、换装、分解装备及消耗灵药和 Zenith 材料。只要求预览时走[只读流程](../README.md#编队预览)。已明确要求按默认策略启动的用户无需再次确认。
- 推荐 [Node.js 24](https://nodejs.org/zh-cn/download) 和 Windows PowerShell 5.1。无需 `npm install` 或模型密钥。Steam 登录和游戏初始选人由玩家完成。

```powershell
node --version
$game = Get-Process -Name 'Starlit Archive Idle Collector' -ErrorAction SilentlyContinue
$pilots = Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
    Where-Object { $_.CommandLine -match '\bpilot\.mjs"?\s+"?(watch|managed|run)\b' }
[pscustomobject]@{
    Steam = [bool](Get-Process -Name steam -ErrorAction SilentlyContinue)
    Game = [bool]$game
    Pilot = [bool]$pilots
}
if (Test-Path -LiteralPath '.local/status.json') {
    node health.mjs | ConvertFrom-Json | Select-Object worker, monitor, statusAge, issues
}
```

| 结果 | 下一步 |
| --- | --- |
| 发现 `Pilot`、`worker` 或 `monitor` | 只用第 2 步的路径检查和第 3 步核对，不启动。正常守护包含 `watch` 和 `managed`，游戏也有多个子进程。若当前目录没有对应状态，先定位原仓库，不另起一份。 |
| 只有游戏在运行 | 在第 2 步用已有进程定位目录。先检查能否连接，玩家操作时让出控制。 |
| 游戏和助手都未运行 | 确认 Steam 已登录，按第 2 步定位并启动。 |

## 2. 定位游戏并按需启动

在同一 PowerShell 会话中设置路径并执行后续命令。智能体每次运行命令若使用新终端，需在该次调用内重设 `$env:KAWAII_GAME_DIR`。优先看运行中的游戏，其次看当前环境变量，最后从 Steam 库的 `appmanifest_4433840.acf` 解析目录。游戏文件夹可能仍叫 `Idle Kawaiipedia`。

```powershell
$game = Get-Process -Name 'Starlit Archive Idle Collector' -ErrorAction SilentlyContinue
$dirs = @($game | Where-Object Path | Select-Object -ExpandProperty Path -Unique |
    ForEach-Object { Split-Path -Parent $_ })
if (!$game -and $env:KAWAII_GAME_DIR) { $dirs = @($env:KAWAII_GAME_DIR) }
if (!$game -and !$dirs.Count) {
    $steam = (Get-ItemProperty -LiteralPath 'HKCU:\Software\Valve\Steam').SteamPath
    $folders = Join-Path $steam 'steamapps\libraryfolders.vdf'
    $roots = foreach ($line in Get-Content -LiteralPath $folders -Encoding UTF8) {
        if ($line -match '^\s*"path"\s+"([^"]+)"') { $Matches[1].Replace('\\', '\') }
    }
    $dirs = @(foreach ($root in $roots) {
        $apps = Join-Path $root 'steamapps'
        $acf = Join-Path $apps 'appmanifest_4433840.acf'
        if (!(Test-Path -LiteralPath $acf)) { continue }
        $manifest = Get-Content -LiteralPath $acf -Raw -Encoding UTF8
        if ($manifest -match '"installdir"\s+"([^"]+)"') {
            Join-Path $apps ('common\' + $Matches[1])
        }
    })
}
if ($dirs.Count -ne 1) { throw 'Check the Steam installation directory' }
$exe = Join-Path $dirs[0] 'Starlit Archive Idle Collector.exe'
if (!(Test-Path -LiteralPath $exe -PathType Leaf)) { throw 'Game executable not found' }
$env:KAWAII_GAME_DIR = $dirs[0]
```

- 找不到唯一安装目录时，按[手动设置路径](../README.md#快速开始)核对可执行文件所在目录。不要猜测或改系统环境变量。
- **游戏已打开**时，先用第 3 步的第一条命令。连接失败就保留窗口，提示玩家方便时正常退出游戏再启动。若唯一原因是 `grace`，可在 12 秒后再检查一次。助手已在运行、玩家接管、手动暂停或有待处理界面时不发起新操作。
- **确认没有助手**，且游戏已关闭或现有游戏可连接并处于无人操作的空闲状态时，执行一次 `.\play.ps1 | Out-Null`。脚本负责单实例启动与连接。失败或超时先核查状态，不强关进程、不删锁、不用 `-Reload` 反复尝试。

## 3. 核对并结束

仅在游戏已打开且路径正确时查询实时状态。已有 `.local/status.json` 才能查询本机健康记录。用下列筛选保留必要字段，别把完整的状态、调试地址或日志贴到对话中。

```powershell
node pilot.mjs status | ConvertFrom-Json |
    Select-Object running, supervised, focused, paused, reason, view, mode, phase
if (Test-Path -LiteralPath '.local/status.json') {
    node health.mjs | ConvertFrom-Json | Select-Object worker, monitor, statusAge, issues
}
```

- **已运行**　实时状态中 `running`、`supervised` 都为真，且未接管或暂停。健康记录中 `worker` 和 `monitor` 均为真、`statusAge` 在 0～30 秒内、`issues` 为空。只有游戏窗口或脚本退出码不足以确认成功。
- **已连接，正在让出控制**　`focused`、`paused` 或 `reason` 表示接管、暂停或等待时，说明原因。切回游戏会让助手暂停，切出至少 12 秒后才可能恢复。保留手动打开的页面。
- **未确认**　缺少进程、状态过期、连接失败或有其他异常时，报告已核实的部分、具体阻塞和下一步。只在本机排查 `.local/worker.err` 等文件。不要把暂停或报错说成正在自动游玩。

最后告诉用户本次是复用了助手还是新启动、如何接管，以及如何在同一仓库运行 `node pilot.mjs stop` 停止助手并保留游戏。无需等待更多结算。
