param([switch]$Reload)
$ErrorActionPreference = 'Stop'
Push-Location -LiteralPath $PSScriptRoot
try {
    $node = (Get-Command node.exe).Source
    if ($Reload) {
        & $node pilot.mjs drain --reload
        if ($LASTEXITCODE -ne 0) { throw 'Reload cancelled' }
        if (!(Get-Process -Name 'Starlit Archive Idle Collector' -ErrorAction SilentlyContinue)) {
            throw 'Game closed during reload'
        }
    } elseif (!(Get-Process -Name 'Starlit Archive Idle Collector' -ErrorAction SilentlyContinue)) {
        & $node launch.mjs
        if ($LASTEXITCODE -ne 0) { throw 'Game did not reach a playable state' }
    }
    if (!$Reload) {
        $state = & $node pilot.mjs status | ConvertFrom-Json
        if ($LASTEXITCODE -ne 0 -or !$state) { throw 'Could not attach to the existing game' }
        if ($state.running) {
            Write-Output 'Pilot already running'
            return
        }
    } elseif ((Test-Path -LiteralPath '.local/stop') -or (Test-Path -LiteralPath '.local/worker.pid')) {
        throw 'Stop or another worker detected during handoff'
    }
    # On a confirmed handoff the worker itself verifies the game and CDP endpoint.
    $err = Join-Path $PSScriptRoot '.local/worker.err'
    $worker = Start-Process -FilePath $node -ArgumentList @('pilot.mjs','run') -WorkingDirectory $PSScriptRoot -WindowStyle Hidden -RedirectStandardError $err -PassThru
    for ($i = 0; $i -lt 150; $i++) {
        Start-Sleep -Milliseconds 250
        if ($worker.HasExited) { throw "Pilot exited. Check $err" }
        $file = Join-Path $PSScriptRoot '.local/status.json'
        if ((Test-Path -LiteralPath $file) -and (Get-Item -LiteralPath $file).LastWriteTime -gt $worker.StartTime) {
            Write-Output "Pilot running (PID $($worker.Id))"
            return
        }
    }
    throw 'No fresh pilot status yet. Check .local/events.jsonl before retrying.'
} finally {
    Pop-Location
}
