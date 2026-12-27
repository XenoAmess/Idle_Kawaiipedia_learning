import fs from 'node:fs';
import path from 'node:path';
import { dir } from './game.mjs';

// Read requested entries directly from the local Steam package without extracting game files.
export function archive() {
  const fd=fs.openSync(path.join(dir,'resources','app.asar'),'r');
  function read(offset,size) {
    if (!Number.isSafeInteger(offset) || offset<0 || !Number.isSafeInteger(size) || size<1 || size>=100_000_000)
      throw new Error('Unexpected ASAR');
    const buf=Buffer.alloc(size);
    if (fs.readSync(fd,buf,0,size,offset)!==size) throw new Error('Truncated ASAR');
    return buf;
  }
  function close() { fs.closeSync(fd); }
  try {
    const head=read(0,16);
    const start=8+head.readUInt32LE(4);
    const root=JSON.parse(read(16,head.readUInt32LE(12)));
    function names() {
      const result=[];
      function visit(node,prefix) {
        if (!node.files) {
          if (!node.unpacked && node.offset!=null) result.push(prefix);
          return;
        }
        for (const [key,child] of Object.entries(node.files))
          visit(child,prefix ? prefix+'/'+key : key);
      }
      visit(root,'');
      return result;
    }
    return {close, names, get(name) {
      const meta=name.split('/').reduce((node,k)=>node?.files?.[k],root);
      if (!meta || meta.unpacked || meta.offset==null) throw new Error('No packed entry for '+name);
      return read(start+Number(meta.offset),meta.size).toString('utf8');
    }};
  } catch (err) { close(); throw err; }
}
