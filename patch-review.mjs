import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {archive} from './archive.mjs';
import {dir,local} from './game.mjs';

// Compare only code and definitions. No save, logs, artwork or recordings.
export function fingerprints(bundle) {
  const hashes={};
  for (const name of bundle.names()) {
    if (name!=='main.js' && !/^(?:src|data)\/.+\.(?:js|cjs|json|html)$/.test(name)) continue;
    hashes[name]=createHash('sha256').update(bundle.get(name)).digest('hex');
  }
  if (!hashes['main.js'] || !hashes['src/renderer/systems/offline.js'] || !hashes['data/challenges.json'])
    throw new Error('Incomplete game definitions');
  return hashes;
}

export function changes(before,after) {
  for (const map of [before,after]) {
    if (!map || !Object.keys(map).length || Object.values(map).some(v=>
      typeof v!=='string' || !/^[a-f0-9]{64}$/.test(v))) throw new Error('Invalid fingerprint list');
  }
  const result={added:[],removed:[],modified:[]};
  for (const name of [...new Set([...Object.keys(before),...Object.keys(after)])].sort()) {
    if (!Object.hasOwn(before,name)) result.added.push(name);
    else if (!Object.hasOwn(after,name)) result.removed.push(name);
    else if (before[name]!==after[name]) result.modified.push(name);
  }
  return result;
}

export function inspectPackage(open=archive,stat=()=>fs.statSync(path.join(dir,'resources','app.asar'))) {
  const before=stat(),bundle=open();
  let hashes,version;
  try {
    hashes=fingerprints(bundle);
    // The Electron package version can stay at 1.0.0 across Steam updates.
    const name='src/main/game-version.cjs';
    if (hashes[name]) version=bundle.get(name).match(/\bGAME_VERSION["']?\s*:\s*["'](\d+\.\d+\.\d+)["']/)?.[1];
  }
  finally { bundle.close(); }
  const after=stat();
  if (['size','mtimeMs','ino','dev'].some(key=>after[key]!==before[key]))
    throw new Error('Game package changed during inspection');
  return {size:after.size,mtime:after.mtimeMs,hashes,version};
}

export function compareBaseline(name,after,read=file=>fs.readFileSync(path.join(local,file),'utf8')) {
  if (!/^[a-zA-Z0-9_-]{1,60}$/.test(name)) throw Error('Invalid baseline label');
  let current;
  try { current=read('package-'+name+'.json'); }
  catch (e) { if (e.code!=='ENOENT') throw e; }
  if (current!==undefined) return changes(JSON.parse(current).hashes,after);

  // The 1.3.0 baseline is a flat map of scripts and JSON. HTML had
  // no baseline, so its presence alone is not evidence of a new page.
  const before=JSON.parse(read('version-'+name+'.json'));
  if (!before?.['main.js'] || !before['src/renderer/systems/offline.js'] || !before['data/challenges.json'])
    throw Error('Incomplete legacy baseline');
  const diff=changes(before,after);
  if (!Object.keys(before).some(k=>k.endsWith('.html'))) {
    diff.untracked=diff.added.filter(k=>k.endsWith('.html'));
    diff.added=diff.added.filter(k=>!k.endsWith('.html'));
  }
  return diff;
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  os.setPriority(0,os.constants.priority.PRIORITY_BELOW_NORMAL);
  const [mode,name,...extra]=process.argv.slice(2);
  if (!['save','compare'].includes(mode) || !name || !/^[a-zA-Z0-9_-]{1,60}$/.test(name) || extra.length)
    throw new Error('Use patch-review.mjs save|compare LABEL');
  const dest=path.join(local,'package-'+name+'.json');
  const info=inspectPackage();
  const count=Object.keys(info.hashes).length;
  if (mode==='save') {
    fs.mkdirSync(local,{recursive:true});
    fs.writeFileSync(dest,JSON.stringify(info),{flag:'wx'});
    console.log({count,size:info.size,version:info.version});
  } else {
    console.log(JSON.stringify({count,version:info.version,...compareBaseline(name,info.hashes)},null,2));
  }
}
