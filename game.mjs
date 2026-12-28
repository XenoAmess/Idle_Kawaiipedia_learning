import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { connect, ConnectionLost } from './cdp.mjs';

export const dir = path.resolve(process.env.KAWAII_GAME_DIR || String.raw`Z:\SteamLibrary\steamapps\common\Idle Kawaiipedia`);
export const exe = 'Starlit Archive Idle Collector.exe';
export const profile = path.join(process.env.APPDATA || '.', 'idle-encyclopedia-game');
export const local = path.join(import.meta.dirname, '.local');

export function ended(pid) {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(profile,'logs','last-session.json'),'utf8'));
    return s.pid === pid && s.ended === true && s.exitCode === 0;
  } catch { return false; }
}

export function windows(script, env = {}) {
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "$ErrorActionPreference='Stop';" + script], {
    windowsHide: true, encoding: 'utf8', timeout: 15000,
    env: { ...process.env, ...env, PILOT_EXE: path.join(dir, exe) }
  }).trim();
}

export function owner(port) {
  const pid = windows(
    '$listeners=@(Get-NetTCPConnection -State Listen -LocalPort $env:PILOT_PORT -ErrorAction SilentlyContinue);' +
    'if(!$listeners.Count){Write-Output "NO_LISTENER";return};' +
    'if($listeners.Count -ne 1 -or $listeners[0].LocalAddress -ne "127.0.0.1"){throw "Loopback required"};' +
    '$p=Get-Process -Id $listeners[0].OwningProcess;' +
    'if ($p.Path -ne $env:PILOT_EXE){throw "Wrong process"}; $p.Id',
    { PILOT_PORT: String(port) });
  if (pid==='NO_LISTENER') throw new ConnectionLost('CDP listener unavailable');
  if (!/^\d+$/.test(pid)) throw new Error('Missing process');
  return Number(pid);
}

export async function attach() {
  const [port, browser] = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split(/\r?\n/);
  if (!/^\d{1,5}$/.test(port)) throw new Error('No game port');
  const pid = owner(port);
  const json = async route => {
    let response;
    try {
      response=await fetch('http://127.0.0.1:'+port+'/json/'+route,
        {signal:AbortSignal.timeout(3000),redirect:'error'});
    } catch { throw new ConnectionLost('CDP discovery unavailable'); }
    return response.json();
  };
  const info = await json('version');
  if (info.webSocketDebuggerUrl !== 'ws://127.0.0.1:' + port + browser) throw new Error('Stale DevTools file');
  const url = pathToFileURL(path.join(dir, 'resources/app.asar/src/renderer/index.html')).href;
  const pages = (await json('list')).filter(p => p.type === 'page' && p.url === url);
  if (!pages.length) throw new ConnectionLost('Game renderer unavailable');
  if (pages.length !== 1 || !pages[0].webSocketDebuggerUrl.startsWith('ws://127.0.0.1:' + port + '/devtools/page/'))
    throw new Error('Unique game renderer required');
  const cdp = await connect(pages[0].webSocketDebuggerUrl);
  return { cdp, pid, port: Number(port), browser };
}
