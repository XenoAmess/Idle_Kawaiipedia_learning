import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {pathToFileURL} from 'node:url';
import {local} from './game.mjs';
import {elementRows} from './elements.mjs';
import {loadEstimator,replay,sameForecast} from './replay.mjs';

// A counterfactual on an offline copy. Keep trait directions, selected
// elements, prism neighbors, positions and equipment exactly as captured.
export function rowControls(source,ids) {
  const units=Object.values(source.world.units);
  const rows=elementRows(units,new Map(units.map(u=>[u.id,u.position])));
  if (rows.size!==source.rows.length || source.rows.some(([i])=>!rows.has(i)))
    throw new Error('Recheck captured row bonuses');
  const controls=[];
  const add=(key,omit)=>{
    const variant={...source,rows:source.rows.filter(([i])=>!omit.includes(i))};
    delete variant.reference;
    controls.push({key,omit,snapshot:variant});
  };
  for (const i of ids) {
    if (!Number.isSafeInteger(i) || !rows.has(i)) throw new Error('Select an active row');
    add(rows.get(i)+'-'+(i+1),[i]);
  }
  if (ids.length>1 && ids.length<rows.size) add('selected',ids);
  if (rows.size>1 || !ids.length) add('all',[...rows.keys()]);
  return controls;
}

export async function compareBonuses(data,ids,estimate) {
  const reference=await replay(estimate,data);
  if (!data.reference || !sameForecast(data.reference,reference)) throw new Error('Native reference mismatch');
  const controls=rowControls(data,ids);
  const scenarios=controls.map(({key,omit})=>({key,rowsRemoved:omit.length,comparisons:[]}));
  for (const seconds of [10,30,60]) {
    const options={seconds,samples:160};
    const normal=await replay(estimate,data,options);
    for (const [i,{snapshot}] of controls.entries()) {
      const without=await replay(estimate,snapshot,options);
      scenarios[i].comparisons.push({seconds,normal:normal.damage,without:without.damage,
        lossIfRemoved:1-without.damage/normal.damage,gainFromBonus:normal.damage/without.damage-1});
    }
  }
  return {time:data.time,samples:160,scenarios};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  os.setPriority(0,os.constants.priority.PRIORITY_BELOW_NORMAL);
  const data=JSON.parse(fs.readFileSync(path.join(local,'combat.json'),'utf8'));
  const ids=process.argv.slice(2).map(x=>Number(x)-1);
  console.log(JSON.stringify(await compareBonuses(data,[...new Set(ids)],await loadEstimator()),null,2));
}
