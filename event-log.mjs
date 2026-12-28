import fs from 'node:fs';
import path from 'node:path';

export function parseEvents(raw) {
  return raw.split(/\r?\n/).slice(0,-1).filter(Boolean).map(line=>{
    try {
      const e=JSON.parse(line);
      if (e?.event && Number.isFinite(Date.parse(e.time))) return e;
    } catch {}
    return {event:'log-gap'};
  });
}

function previous(file) {
  const meta=fs.statSync(file,{throwIfNoEntry:false});
  return meta && [meta.ino,meta.size,meta.mtimeMs].join('/');
}

function input(file) {
  try { return fs.readFileSync(file,'utf8'); }
  catch (err) { if (err.code==='ENOENT') return ''; throw err; }
}

// The current file can be renamed between the two reads. Retry on
// rotation and ignore the unfinished last line of an active writer.
export function readEvents(directory,exclusive=false) {
  const file=path.join(directory,'events.jsonl'),old=file+'.old';
  for (let attempt=0;attempt<3;attempt++) {
    const stamp=previous(old);
    const earlier=input(old),latest=input(file);
    if (stamp!==previous(old)) continue;
    const events=parseEvents(earlier);
    if (earlier && !earlier.endsWith('\n')) events.push({event:'log-gap'});
    const all=events.concat(parseEvents(latest));
    if (exclusive && latest && !latest.endsWith('\n')) all.push({event:'log-gap'});
    return all;
  }
  return [{event:'log-gap'}];
}

// A missing outcome or control change must not let a prior receipt
// qualify for a later battle. Resume only from the intact suffix.
export function recentEvents(directory,exclusive=false) {
  const events=readEvents(directory,exclusive);
  return events.slice(events.findLastIndex(e=>e.event==='log-gap')+1);
}

function incomplete(file,size) {
  if (!size) return false;
  const fd=fs.openSync(file,'r');
  try {
    const end=Buffer.alloc(1);
    return fs.readSync(fd,end,0,1,size-1)!==1 || end[0]!==10;
  } finally { fs.closeSync(fd); }
}

// Late game has produced about 6 MB/day. Allow two such days per file
// while retaining just one previous file for bounded recovery reads.
export function eventWriter(directory,{limit=12e6,rotate=fs.renameSync}={}) {
  const file=path.join(directory,'events.jsonl');
  let expected;
  return event=>{
    let size=fs.statSync(file,{throwIfNoEntry:false})?.size??0;
    if (size>limit) {
      try {
        rotate(file,file+'.old');
        size=0;
      } catch (err) {
        // An open reader may briefly prevent renaming on Windows.
        // Preserve the event and retry rotation on the next append.
        if (!['EPERM','EBUSY','EACCES'].includes(err.code)) throw err;
      }
    }
    const time=new Date().toISOString();
    const gap=size!==expected && incomplete(file,size)?'\n'+JSON.stringify({time,event:'log-gap'})+'\n':'';
    const line=gap+JSON.stringify({time,...event})+'\n';
    fs.appendFileSync(file,line);
    expected=size+Buffer.byteLength(line);
  };
}
