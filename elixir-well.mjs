// The native well settles fractional production itself. Bound the polling
// cadence by ready inventory, never by changing its clock or its stock.
export function wellPlan(s) {
  if (!s?.well || s.focused!==false || s.paused!==false || !Array.isArray(s.seals) || s.view!=='home' || s.mode!=='normal' ||
      s.phase!=='result' || !(s.resultLeft>=6) || s.skillActive || s.fever?.ready ||
      s.fever?.running || !(s.fever?.charge<1750) || s.invites?.length ||
      s.waiting?.some(([,n])=>n<=40) || !Number.isSafeInteger(s.epoch) ||
      !Number.isSafeInteger(s.endTick)) return;
  const ids=['attack_up','crit_rate_up','crit_mult_up','speed_up'];
  if (!s.seals.every(row=>Array.isArray(row) && Number.isSafeInteger(row[0]) && row[0]>=0)) return;
  const n=s.seals.filter(([count])=>count>0).length;
  if (!Number.isSafeInteger(n) || n<16 || n>45 ||
      !ids.every(k=>Number.isSafeInteger(s.items?.[k]) && s.items[k]>=0 &&
        Number.isFinite(s.well[k]) && s.well[k]>=0)) return;
  const main=300+25*(n-15);
  const daily=[main*3,main*3,main*3,Math.round(main*.26)*3];
  const ready=ids.map(k=>Math.floor(s.well[k]));
  // Wait for a batch. Avoid constantly invalidating large doses in flight.
  if (!ready.some((v,i)=>v>=daily[i]) &&
      !(ready[0]>=48 && ready[2]>=48 && Math.max(s.items.attack_up,s.items.crit_mult_up)<24)) return;
  return {epoch:s.epoch,endTick:s.endTick,n,daily,ready,before:ids.map(k=>s.items[k])};
}

// Runs synchronously through the take callback in the renderer. A save
// failure is an uncertain receipt. Never issue an additional take here.
export async function takeWell(getView,take,save,planFor,request) {
  const plan=planFor(this.snapshot());
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  if (!plan || !same(plan,request)) return null;
  const ids=['attack_up','crit_rate_up','crit_mult_up','speed_up'];
  const view=getView();
  if (!view?.open || view.seals!==plan.n || view.kinds?.length!==4 ||
      !ids.every((id,i)=>{
        const row=view.kinds[i];
        return plan.ready[i]<=plan.daily[i]*2 && row?.id===id && row.daily===plan.daily[i] && row.most===row.daily*2 &&
          row.count===plan.ready[i] && row.count===Math.floor(row.exact) &&
          Number.isSafeInteger(row.count+plan.before[i]);
      })) return null;
  const taken=take();
  if (!taken) return null;
  const saved=await save();
  const end=this.snapshot();
  const verified=saved!==false && ids.every((k,i)=>taken[k]===plan.ready[i] &&
    end.items[k]===plan.before[i]+taken[k] && end.well?.[k]>=0 && end.well[k]<1);
  return {verified,taken,after:ids.map(k=>end.items[k]),seals:plan.n};
}
