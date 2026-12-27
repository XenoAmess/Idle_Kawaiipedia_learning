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
  let hashes;
  try { hashes=fingerprints(bundle); }
  finally { bundle.close(); }
  const after=stat();
  if (['size','mtimeMs','ino','dev'].some(key=>after[key]!==before[key]))
    throw new Error('Game package changed during inspection');
  return {size:after.size,mtime:after.mtimeMs,hashes};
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
    console.log({count,size:info.size});
  } else {
    const prior=JSON.parse(fs.readFileSync(dest,'utf8'));
    console.log(JSON.stringify({count,...changes(prior.hashes,info.hashes)},null,2));
  }
}
