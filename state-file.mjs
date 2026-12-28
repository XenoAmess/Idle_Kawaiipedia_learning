import fs from 'node:fs';

const pauses=[10,20,40,80,160];
const blocked=new Int32Array(new SharedArrayBuffer(4));
const sleep=ms=>Atomics.wait(blocked,0,0,ms);

// Local state has a single writer. A Windows reader without FILE_SHARE_DELETE
// can briefly deny replacement. Never delete or overwrite the live ledger.
export function writeState(file,value,{flush=false,io=fs,platform=process.platform,wait=sleep}={}) {
  const temp=file+'.tmp';
  const text=JSON.stringify(value);
  let attempt=0;
  function retry(task) {
    for (;;) {
      try { return task(); }
      catch (e) {
        if (platform!=='win32' || !['EPERM','EBUSY','EACCES'].includes(e.code) ||
            attempt>=pauses.length) throw e;
        wait(pauses[attempt++]);
      }
    }
  }
  retry(()=>io.writeFileSync(temp,text,{flush}));
  retry(()=>io.renameSync(temp,file));
  return attempt;
}
