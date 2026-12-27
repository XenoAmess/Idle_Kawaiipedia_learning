// Ordinary fights only. Match cumulative damage to the modifier seen at
// the end of each interval. Reject incomplete coverage per character.
const validCurve=c=>Array.isArray(c) && c.length>=3 && c.length<=11 &&
  c.every((v,i)=>Number.isFinite(v) && v>=0 && (!i || v>=c[i-1]));

export class CriticalWindow {
  observe(s, sample) {
    const previous=this.current;
    if (s.paused || s.focused || s.mode!=='normal' || s.skillActive || s.fever?.running ||
        s.view!=='home' || !Number.isFinite(s.endTick)) {
      this.current=undefined;
      return;
    }
    const same=previous && ['endTick','epoch','formation','equipped','progress','rateCapped'].every(k=>previous[k]===s[k]);
    if (s.phase==='battle') {
      const {endTick,epoch,formation,equipped,progress,battleLeft,rateWindow}=s;
      if (!same) this.current={endTick,epoch,formation,equipped,progress,rateCapped:s.rateCapped,points:[]};
      const {points}=this.current;
      if (rateWindow && battleLeft>0 && battleLeft<=10 && battleLeft<(points.at(-1)?.left??11))
        points.push({left:battleLeft,values:rateWindow});
      return;
    }
    this.current=undefined;
    if (!same || s.phase!=='result' || sample?.event!=='round' || sample.endTick!==s.endTick ||
        !s.critReturns || !s.contributions) return;
    const result={};
    for (const [id,last] of Object.entries(s.critReturns)) {
      const total=s.contributions[id];
      if (!(total>0) || !Number.isFinite(last) || last<0) continue;
      let left=10, prior=0, gain=0, windows=0, valid=true;
      const series=s.rateCurves?.[id];
      const end=series?.primary??series;
      let curve=validCurve(end)?end.map(()=>0):undefined;
      const extra={};
      for (const key of ['midpoints','lower','upper'])
        if (validCurve(series?.[key])) extra[key]=series[key].map(()=>0);
      // Keep separate totals for each exact amount, even if a drop changes
      // its index between battle observations and the final settlement.
      const tails=Array.isArray(series?.tails) ? series.tails.filter(t=>Number.isSafeInteger(t?.amount) &&
        validCurve(t.values) && t.values.length===3).map(t=>({...t,totals:[0,0,0]})) : [];
      const add=(totals,values,increment)=>totals && validCurve(values)
        ? totals.slice(0,values.length).map((sum,i)=>sum+increment*values[i]) : undefined;
      for (const point of previous.points) {
        const entry=point.values[id];
        if (!entry) continue;
        const [damage,delta]=entry;
        if (!(damage>=prior && damage<=total && Number.isFinite(delta) && delta>=0 && left-point.left<=3)) {
          valid=false;
          break;
        }
        if (damage>prior) {
          windows++;
          curve=add(curve,entry[2]?.primary??entry[2],damage-prior);
          for (const key in extra) extra[key]=add(extra[key],entry[2]?.[key],damage-prior);
          for (const t of tails) {
            const points=entry[2]?.tails;
            const values=Array.isArray(points)?points.find(p=>p?.amount===t.amount)?.values:undefined;
            t.totals=values?.length===3?add(t.totals,values,damage-prior):undefined;
          }
        }
        gain+=(damage-prior)*delta;
        left=point.left;
        prior=damage;
      }
      if (valid && windows>=3 && left<=3 && prior>=total*0.6) {
        result[id]={weighted:(gain+(total-prior)*last)/total,last,windows,coverage:prior/total};
        if (curve) result[id].curve=curve.map((sum,i)=>(sum+(total-prior)*end[i])/total);
        for (const t of tails) if (t.totals)
          (result[id].tails??=[]).push({amount:t.amount,
            values:t.totals.map((sum,i)=>(sum+(total-prior)*t.values[i])/total)});
        if (curve) for (const [key,values] of Object.entries(extra))
          if (values) result[id][key]=values.map((sum,i)=>(sum+(total-prior)*series[key][i])/total);
      }
    }
    if (Object.keys(result).length) return result;
  }
}
