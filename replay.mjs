import {battleHz,checkBattleClock} from './battle-clock.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { pathToFileURL } from 'node:url';
import { archive } from './archive.mjs';
import { attach, local } from './game.mjs';
import { bind } from './renderer.mjs';
import { replayRows, rowChoices } from './elements.mjs';
import { writeFormationMap } from './formation-map.mjs';

const snapshotFile=path.join(local,'combat.json');

// The bulk estimator starts its clock at zero. Live signature effects
// see the running combat clock, even in a new solo. Shift only the two
// time origins in the private VM. Default zero preserves native controls.
export function soloFrameSource(source) {
  const changes=[
    [/\bstep:step=SOLO_ALL\.step\}\)/g,'step:step=SOLO_ALL.step,startMs=0})'],
    [/\bsurgeAt=nextAbilitySurgeAt\(0,random\)/g,'surgeAt=nextAbilitySurgeAt(startMs,random)'],
    [/\bnowMs=tick\*step\*1e3\b/g,'nowMs=startMs+tick*step*1e3']
  ];
  for (const [pattern,value] of changes) {
    if ([...source.matchAll(pattern)].length!==1) throw new Error('Unsupported solo clock');
    source=source.replace(pattern,value);
  }
  return source;
}

// Only in the private frame replay VM. Unknown game versions fall back
// to the accessor implementation. Do not scale currentSpeed itself:
// other abilities read that value without a time step.
export function frameSource(source) {
  // Match both known native clocks. Keep the night multiplier on
  // its original unit, after the frame step as in the live loop.
  const step=/(\b(\w+)\.atkGauge\s*\+=\s*)(\2\.currentSpeed\s*\/\s*(?:1e3|1000))(\s*\*\s*\(\s*\2\.nightTempo\s*\|\|\s*1\s*\))?;/g;
  const sites=[...source.matchAll(step)];
  const owner=[...source.slice(0,sites[0]?.index).matchAll(/\bfunction\s*([\w$]*)\s*\(/g)].at(-1);
  if (sites.length!==1 || owner?.[1]!=='simulateCombatSecond' ||
      source.match(/\.atkGauge\s*\+=/g)?.length!==1)
    throw new Error('Unsupported offline gauge step');
  return source.replace(step,(_,init,id,speed,tempo)=>
    init+'('+speed+')'+(tempo?'*(1/'+battleHz+')'+tempo:'/'+battleHz)+';');
}

// The live game links the entire asset roster, including unrecruited
// angels. Without this step the native module has no rematch tiers.
export function configureSatelliteRoster(system,table,units) {
  const ids=Object.keys(units??{});
  if (!ids.length || !Array.isArray(table?.angels) ||
      table.angels.some(a=>a.rematch && !ids.includes(a.unitId)))
    throw new Error('Incomplete angel roster for rematches');
  system.configureSatellites(table);
  system.linkSatelliteUnits(ids);
}

// Read the loaded rules, not a hardcoded list of weapons. Unknown kinds
// and every rule with its own tempo must refresh on every frame.
export function steadyWeapons(rules) {
  return new Set(Object.keys(rules??{}).filter(k=>{
    const rule=rules[k];
    return rule && typeof rule==='object' && !('tempo' in rule);
  }));
}

export async function loadEstimator({combat=false,solo=false,recruit=false,frames=false,collection=false}={}) {
  if (frames && (!combat || solo || recruit)) throw new Error('Frame engine is combat only');
  if (!vm.SourceTextModule) throw new Error('Use node --experimental-vm-modules replay.mjs');
  const a=archive();
  const modules=new Map();
  const context=vm.createContext(vm.constants.DONT_CONTEXTIFY,{codeGeneration:{strings:false,wasm:false}});
  Object.assign(context,{performance,setTimeout});
  const load=id=>{
    if (!/^src\/renderer\/[\w/-]+\.js$/.test(id)) throw new Error('Unsupported game dependency '+id);
    if (!modules.has(id)) {
      let extra='';
      if (id==='src/renderer/systems/offline.js') {
        if (combat || solo) extra='\nexport {simulateCombatSecond,comparisonDice,seededRandom,nextAbilitySurgeAt,refreshEquipmentStats,'+
          'collectionBonuses,achievementBonuses,starStatMultiplier,pinUnitBonuses,satelliteDamageMultiplier,'+
          'getEquipmentModifiers,resetEquipmentSpecials};'+
          "\nexport {getEquipmentAbilityProfile,abilityReachTokens,equipmentTargetPositions} from './equipment-combat.js';";
        if ((combat || solo) && a.get(id).includes('asterismBonuses('))
          extra+='\nexport {asterismBonuses};';
        if (collection) extra+="\nexport {FEVER} from './fever.js';";
        if (recruit) extra+='\nexport {formationEstimator};';
        if (solo) extra+="\nexport {soloReach,soloFight} from './satellite-all.js';"+
          "\nexport {satelliteDefinition,satelliteProgress,satelliteAngel,commitSatelliteResult,commitRaidResult,raidMemberIds,raidStageLimit,isAngelUnit} from './satellite.js';";
      }
      const source=a.get(id);
      const body=frames && id==='src/renderer/systems/offline.js'?frameSource(source):
        solo && id==='src/renderer/systems/satellite-all.js'?soloFrameSource(source):source;
      modules.set(id,new vm.SourceTextModule(body+extra,{context,identifier:id}));
    }
    return modules.get(id);
  };
  try {
    if (combat || solo) checkBattleClock(a.get('src/renderer/systems/runtime.js'));
    const root=load('src/renderer/systems/offline.js');
    await root.link((specifier,ref)=>{
      if (!specifier.startsWith('./') && !specifier.startsWith('../')) throw new Error('Relative imports only');
      return load(path.posix.join(path.posix.dirname(ref.identifier),specifier));
    });
    await root.evaluate({timeout:5000});
    const data=name=>JSON.parse(a.get('data/'+name+'.json'));
    const system=name=>modules.get('src/renderer/systems/'+name+'.js').namespace;
    system('achievements').configureAchievements(data('achievements'),data('achievement-launch-units'));
    configureSatelliteRoster(system('satellite'),data('satellite-angels'),data('unit-names').units);
    if (collection) return {estimate:root.namespace.estimateDpsByUnit,reel:system('lucky-reel').REEL,fever:root.namespace.FEVER,
      search:system('collection-search'),equipment:system('equipment'),gear:system('equipment-definitions'),q7:system('q7').Q7,
      ...Object.fromEntries(['stars','relics','sacraments','zenith','pinboard','satellite'].map(k=>[k,system(k)])),
      zenithTable:data('zenith').units};
    if (combat && !frames) {
      // Only scale the offline clock step. Equipment can also add an
      // instant rush to the same gauge, even during another unit's turn.
      const id='src/renderer/systems/offline.js';
      let body;
      try { body=frameSource(a.get(id)); } catch { return root.namespace; }
      const scaled=new vm.SourceTextModule(body+'\nexport {simulateCombatSecond};',
        {context,identifier:id});
      await scaled.link((specifier,ref)=>{
        const existing=modules.get(path.posix.join(path.posix.dirname(ref.identifier),specifier));
        if (!existing) throw new Error('Unknown frame dependency');
        return existing;
      });
      await scaled.evaluate({timeout:5000});
      const rules=modules.get('src/renderer/systems/signature-rules.js')?.namespace.WEAPON_RULES;
      return {...root.namespace,simulateFrame:scaled.namespace.simulateCombatSecond,
        steadyWeapons:steadyWeapons(rules)};
    }
    if (frames) {
      const {estimateDpsByUnit,...engine}=root.namespace;
      return {...engine,frameHz:battleHz};
    }
    return combat || solo || recruit ? root.namespace : root.namespace.estimateDpsByUnit;
  } finally { a.close(); }
}

export function changeGear(snapshot,{unitId,from,to,slot}) {
  const {world,pool}=snapshot;
  const {equipment}=world;
  const current=equipment.byUnit[unitId];
  const replacement=pool[unitId].find(i=>i.instanceId===to);
  const owner={...current,equipped:{...current.equipped,[slot]:to},
    items:current.items.map(i=>i.instanceId===from?replacement:i)};
  return {...snapshot,world:{...world,equipment:{...equipment,byUnit:{...equipment.byUnit,[unitId]:owner}}}};
}

// Detached workers need to service their event loop between native
// slices, but do not need a Windows timer on every yield. Preserve
// explicit pause/cancellation hooks and the original simulation clock.
export function workerEstimator(estimate) {
  const resume=()=>new Promise(resolve=>setImmediate(resolve));
  return (world,seconds,input,helpers,budget)=>estimate(world,seconds,input,helpers,
    {...budget,yieldControl:budget?.yieldControl??resume});
}

export async function replay(estimate, snapshot, {seconds=30,samples=40,speedId,swaps=[],elements={}}={}) {
  const {world,stats,rows}=snapshot;
  if (Object.values(world.units).some(u=>!Number.isFinite(u.favoriteSeconds)))
    throw new Error('Missing favorite time. Capture a fresh combat snapshot.');
  if (speedId && (!Object.hasOwn(stats,speedId) || !(world.itemInventory.speed_up>=1)))
    throw new Error('Speed preview requires a known character and a bottle');
  const units=Object.values(world.units);
  const positions=new Map(units.map(u=>[u.id,u.position]));
  for (const [a,b] of swaps) {
    if (!positions.has(a) || !positions.has(b) || a===b) throw new Error('Invalid replay swap');
    const first=positions.get(a);
    positions.set(a,positions.get(b));
    positions.set(b,first);
  }
  let proposed=world;
  if (Object.keys(elements).length) {
    proposed={...world,units:{...world.units}};
    for (const [id,element] of Object.entries(elements)) {
      const u=world.units[id];
      if (!Array.isArray(u?.elementOptions) || !u.elementOptions.includes(element))
        throw new Error('Unavailable element');
      proposed.units[id]={...u,element};
    }
  }
  const bonuses=swaps.length || proposed!==world ?
    replayRows(units,positions,rows,Object.values(proposed.units),snapshot.rowRules) : new Map(rows);
  const output=await estimate(proposed,seconds,{positions,samples},{
    getBaseStats:u=>u.id===speedId?{...stats[u.id],speed:stats[u.id].speed+1}:stats[u.id],
    getRowBonuses:()=>bonuses
  },{sliceMs:25});
  const damage=Math.round([...output.values()].reduce((sum,n)=>sum+n,0)*seconds);
  if (!Number.isFinite(damage) || damage<=0) throw new Error('Invalid replay result');
  return {damage,dps:Object.fromEntries([...output].map(([id,n])=>[id,Math.round(n)]))};
}

export async function compareRows(estimate,snapshot) {
  if (!snapshot.reference || !sameForecast(snapshot.reference,await replay(estimate,snapshot)))
    throw new Error('A matching native reference is required');
  const {units}=snapshot.world;
  const plans=rowChoices(Object.values(units));
  const results=plans.map(plan=>({...plan,names:Object.keys(plan.elements).map(id=>units[id].name),gains:{}}));
  for (const [seconds,samples] of [[30,40],[30,80],[30,160],[10,160],[60,160]]) {
    if (!results.length) break;
    const base=await replay(estimate,snapshot,{seconds,samples});
    for (const plan of results) {
      const test=await replay(estimate,snapshot,{seconds,samples,elements:plan.elements});
      plan.gains[seconds+'s@'+samples]=+((test.damage/base.damage-1)*100).toFixed(5);
    }
  }
  return results;
}

export function sameForecast(expected,actual) {
  if (expected.damage !== actual.damage) return false;
  const ids=new Set([...Object.keys(expected.dps),...Object.keys(actual.dps)]);
  return [...ids].every(id=>(expected.dps[id] ?? 0)===(actual.dps[id] ?? 0));
}

async function capture(verify,gear=false,stars=false) {
  const {cdp}=await attach();
  try {
    const api=await bind(cdp);
    const time=new Date().toISOString();
    const initial=verify?await api.read():null;
    const snapshot=await api.capture(gear);
    if (!snapshot) throw new Error('Capture during normal combat without FEVER');
    if (verify) {
      const sim=await api.simulate([],40);
      const encounter=stars && sim ? await api.encounters(true,sim.damage) : null;
      const after=await api.capture(gear);
      const end=await api.read();
      if (!sim || initial.paused || end.paused || initial.focused || end.focused ||
          sim.epoch!==initial.epoch || end.epoch!==initial.epoch || end.formation!==initial.formation ||
          JSON.stringify(snapshot)!==JSON.stringify(after))
        throw new Error('Wait for a stable, unattended normal round to verify');
      if (stars) {
        if (!encounter?.active || encounter.active!==end.collection?.starId ||
            encounter.revision!==end.collection.starRevision || initial.endTick!==end.endTick ||
            JSON.stringify(encounter.search)!==JSON.stringify(end.collection.search) ||
            JSON.stringify(initial.collection.hunt)!==JSON.stringify(end.collection.hunt))
          throw new Error('Star selection or encounter inputs changed');
        snapshot.encounter=encounter;
      }
      if (initial.rateCapped && initial.rateCapped===end.rateCapped) snapshot.rateCapped=initial.rateCapped;
      snapshot.epoch=initial.epoch;
      snapshot.formation=initial.formation;
      snapshot.reference={damage:sim.damage,dps:Object.fromEntries(sim.units.map(u=>[u.id,u.dps]))};
    }
    snapshot.time=time;
    fs.mkdirSync(local,{recursive:true});
    fs.writeFileSync(snapshotFile,JSON.stringify(snapshot));
    return snapshot;
  } finally { cdp.close(); }
}

async function main(args) {
  os.setPriority(0,os.constants.priority.PRIORITY_BELOW_NORMAL);
  const stars=args.includes('--stars');
  const verify=args.includes('--verify') || stars;
  const snapshot=verify || args.includes('--capture') ? await capture(verify,args.includes('--gear'),stars) :
    JSON.parse(fs.readFileSync(snapshotFile,'utf8'));
  const estimate=await loadEstimator();
  const names=args.filter(x=>!x.startsWith('--'));
  const units=Object.values(snapshot.world.units);
  console.log({time:snapshot.time,roster:units.length});
  if (snapshot.reference) {
    const reference=await replay(estimate,snapshot);
    if (!sameForecast(snapshot.reference,reference)) throw new Error('Replay mismatch, do not use this forecast');
    console.log('Matched native forecast and per-unit DPS.');
    if (verify) writeFormationMap(snapshot);
  }
  if (args.includes('--rows')) {
    console.log(JSON.stringify(await compareRows(estimate,snapshot),null,2));
    return;
  }
  for (const seconds of names.length?[10,30,60]:[30]) {
    const control=await replay(estimate,snapshot,{seconds});
    const result={seconds,baseline:control.damage};
    for (const name of names) {
      const unit=units.find(u=>u.name===name);
      if (!unit) throw new Error('Unknown unit '+name);
      const next=await replay(estimate,snapshot,{seconds,speedId:unit.id});
      result[name]=+((next.damage/control.damage-1)*100).toFixed(4);
    }
    console.log(result);
  }
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)
  await main(process.argv.slice(2));
