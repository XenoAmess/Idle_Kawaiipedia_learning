export function reaches(target,source,destination) {
  const y=Math.floor(destination/5)-Math.floor(source/5), x=destination%5-source%5;
  if (!x && !y) return false;
  const directions=(target || '').split(' ');
  if (!y && directions.includes('row')) return true;
  if (Math.abs(x)>1 || Math.abs(y)>1) return false;
  const direction=[['up','','down'][y+1],['left','','right'][x+1]].filter(Boolean).join('_');
  return directions.includes(direction);
}

// A light unit can complement any single non-light element in a full row.
export function rowElement(row) {
  if (row.length!==5) return;
  const colors=new Set(row.map(u=>u.element));
  colors.delete('light');
  if (colors.size===1) return colors.values().next().value;
}

export function elementRows(units, positions, distinguishLight=false) {
  const grouped=new Map();
  for (const u of units) {
    const i=Math.floor(positions.get(u.id)/5);
    if (!grouped.has(i)) grouped.set(i,[]);
    grouped.get(i).push(u);
  }
  const rows=new Map();
  for (const [i,group] of grouped) {
    const element=rowElement(group);
    if (element) rows.set(i,distinguishLight && group.some(u=>u.element==='light') ? element+'+' : element);
  }
  return rows;
}

// Learn the exact multipliers from the native rows in this snapshot and reject any unsupported change.
export function replayRows(units, positions, captured, proposed=units, rules) {
  const original=elementRows(units,new Map(units.map(u=>[u.id,u.position])),!!rules);
  const bonuses=new Map(captured);
  if (bonuses.size!==original.size) throw new Error('Original row count mismatch');
  // Old captures can only supply colors observed on the board. New
  // captures also cover previously missing colors and light variants.
  const byColor=new Map(Object.entries(rules??{}));
  for (const [i,element] of original) {
    const bonus=bonuses.get(i);
    if (!bonus?.multipliers || (rules && !byColor.has(element)) || (byColor.has(element) &&
        JSON.stringify(bonus)!==JSON.stringify(byColor.get(element)))) throw new Error('Original row mismatch');
    byColor.set(element,bonus);
  }
  const next=elementRows(proposed,positions,!!rules);
  return new Map([...next].map(([i,element])=>{
    if (!byColor.has(element)) throw new Error('Missing native bonus for '+element);
    return [i,byColor.get(element)];
  }));
}

export function rowChoices(units) {
  const groups=new Map();
  for (const u of units) {
    const i=Math.floor(u.position/5);
    if (!Array.isArray(u.elementOptions) || !u.elementOptions.includes(u.element))
      throw new Error('Capture available unit elements first');
    if (!groups.has(i)) groups.set(i,[]);
    groups.get(i).push(u);
  }
  const candidates=[];
  for (const [row,group] of groups) {
    if (group.length!==5) continue;
    const before=rowElement(group);
    for (const color of ['fire','water','wind','dark']) {
      if (color===before) continue;
      const next=group.map(u=>[color,'light'].includes(u.element)?u.element:
        [color,'light'].find(c=>u.elementOptions.includes(c)));
      if (next.includes(undefined)) continue;
      if (!next.includes(color)) {
        const index=group.findIndex(u=>u.elementOptions.includes(color));
        if (index<0) continue;
        next[index]=color;
      }
      const elements=Object.fromEntries(group.flatMap((u,i)=>u.element===next[i]?[]:[[u.id,next[i]]]));
      candidates.push({row,before,color,elements});
    }
  }
  return candidates;
}
