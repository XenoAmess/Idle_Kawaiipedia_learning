import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { connect, until } from './cdp.mjs';
import { attach, dir, exe, local, owner, windows } from './game.mjs';

// Read only two small scripts, in place. Never unpack or change the Steam installation.
function startupLocations() {
  const fd = fs.openSync(path.join(dir,'resources','app.asar'), 'r');
  function read(offset, size) {
    if (!Number.isSafeInteger(offset) || !(size > 0 && size < 100_000_000)) throw new Error('Unexpected ASAR');
    const buf = Buffer.alloc(size);
    if (fs.readSync(fd, buf, 0, size, offset) !== size) throw new Error('Truncated ASAR');
    return buf;
  }
  try {
    const head = read(0,16);
    const start = 8 + head.readUInt32LE(4);
    const root = JSON.parse(read(16, head.readUInt32LE(12)));
    function location(name, marker) {
      const meta = name.split('/').reduce((p,k) => p.files[k], root);
      const text = read(start + Number(meta.offset), meta.size).toString('utf8');
      const i = text.indexOf(marker);
      if (i < 0 || i !== text.lastIndexOf(marker)) throw new Error('Unrecognized startup code in ' + name);
      const lines = text.slice(0,i).split('\n');
      return { urlRegex: 'app[.]asar/' + name.replaceAll('.','[.]') + '$',
        lineNumber: lines.length - 1, columnNumber: lines.at(-1).length };
    }
    return [location('src/main/game-window.cjs','new BaseWindow('),
      location('main.js','if(initial.maximized)win.maximize();else win.show();if(initial.fullscreen)')];
  } finally { fs.closeSync(fd); }
}

async function start() {
  const markers = startupLocations();
  windows('if (Get-Process -Name "Starlit Archive Idle Collector" -ErrorAction SilentlyContinue) { throw "Already running. Refusing a second launch." };' +
    'if (!(Get-Process -Name steam -ErrorAction SilentlyContinue)) { throw "Start Steam first" }');
  const log = path.join(local, 'startup.log');
  const fd = fs.openSync(log, 'w');
  const game = spawn(path.join(dir,exe),
    ['--remote-debugging-address=127.0.0.1','--remote-debugging-port=0','--inspect-brk=127.0.0.1:0'],
    { cwd: dir, windowsHide: true, detached: true, stdio:['ignore','ignore',fd],
      env: { ...process.env, SteamAppId:'4433840', SteamGameId:'4433840' } });
  fs.closeSync(fd);
  game.unref();
  let main, released = false;
  try {
    const url = await until(() => fs.readFileSync(log, 'utf8').match(/Debugger listening on (ws:\/\/127\.0\.0\.1:\d+\/[^\s]+)/)?.[1]);
    if (owner(new URL(url).port) !== game.pid) throw new Error('Wrong inspector');
    main = await connect(url);
    await main.send('Debugger.enable');
    const advance = async (method = 'Debugger.resume') => {
      const [pause] = await Promise.all([main.wait('Debugger.paused', 25000), main.send(method)]);
      return pause;
    };
    const entry = await advance('Runtime.runIfWaitingForDebugger');
    const filename = await main.evaluate('__filename', entry.callFrames[0]);
    if (path.resolve(filename) !== path.join(dir,'resources','app.asar','main.js'))
      throw new Error('Unexpected Electron entry point');
    const breaks = [];
    for (const m of markers) breaks.push(await main.send('Debugger.setBreakpointByUrl', m));
    if (!breaks[1].locations.length) throw new Error('Missing startup breakpoint');
    async function at(index, expression) {
      const pause = await advance();
      if (!pause.hitBreakpoints.includes(breaks[index].breakpointId)) throw new Error('Unexpected pause');
      return main.evaluate(expression, pause.callFrames[0]);
    }
    // Suppress the two startup-only activation paths. Leave all later user window controls intact.
    await at(0, 'options.show=false');
    const handle = await at(1, `(() => {
      if (win.isVisible()) throw new Error('Expected hidden window');
      initial.fullscreen = false;
      const first = initial.maximized ? 'maximize' : 'show';
      Object.defineProperty(win, first, { configurable:true, value() {
        delete this[first];
        this.setOpacity(0);
        this.setIgnoreMouseEvents(true);
        this.showInactive();
        const finish = () => {
          if (this.isDestroyed()) return;
          this.setIgnoreMouseEvents(false);
          this.setOpacity(1);
          delete this.finishPilotLaunch;
        };
        const fallback = setTimeout(finish, 10000);
        this.finishPilotLaunch = () => { clearTimeout(fallback); finish(); };
      } });
      return win.getNativeWindowHandle().readUInt32LE();
    })()`);
    if (!handle) throw new Error('No game window');
    for (const b of breaks) await main.send('Debugger.removeBreakpoint', {breakpointId:b.breakpointId});
    await main.send('Debugger.resume');
    released = true;
    try {
      console.log(windows('& (Join-Path $env:PILOT_DIR "show-once.ps1") -GamePid $env:PILOT_PID -Handle $env:PILOT_HWND',
        { PILOT_DIR:import.meta.dirname, PILOT_PID:String(game.pid), PILOT_HWND:String(handle) }));
    } finally {
      await main.evaluate(`(() => {
        setTimeout(()=>process.mainModule.require('node:inspector').close(),250);
        for (const w of process.mainModule.require('electron').BaseWindow.getAllWindows()) w.finishPilotLaunch?.();
        return true;
      })()`);
      main.close();
    }
    await sleep(500);
    await until(() => fs.readFileSync(log,'utf8').includes('DevTools listening'));
    const { cdp, pid, port } = await attach();
    try {
      if (pid !== game.pid) throw new Error('Unexpected renderer');
      await until(() => cdp.evaluate('window.battleStageReady === true'),60000);
      console.log({ pid, port, ...await cdp.evaluate(
        '(async()=>({steam:await gameApi.steamIsReady(),focused:document.hasFocus(),ready:window.battleStageReady}))()') });
    } finally { cdp.close(); }
  } catch (error) {
    // Only our own still-paused startup process, before the save is loaded.
    if (!released && main && game.exitCode === null) game.kill();
    main?.close();
    throw error;
  }
}

fs.mkdirSync(local, { recursive:true });
const lock = path.join(local, 'launch.lock');
fs.writeFileSync(lock, String(process.pid), {flag:'wx'});
try { await start(); } finally { fs.rmSync(lock,{force:true}); }
