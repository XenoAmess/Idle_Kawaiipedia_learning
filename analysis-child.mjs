// A forked forecast has no side effects and no usable result after the
// pilot dies. Terminate its worker threads with it, even on a paused queue.
export function analysisChild(analyze) {
  const orphaned=()=>process.exit(1);
  process.once('disconnect',orphaned);
  process.once('message',async input=>{
    let reply;
    try { reply=await analyze(input); }
    catch (error) { reply={error:String(error?.message || error)}; }
    if (!process.connected) return orphaned();
    process.send(reply,error=>{
      if (error) return orphaned();
      process.off('disconnect',orphaned);
      if (process.connected) process.disconnect();
    });
  });
}
