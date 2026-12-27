// A light unit can complement any single non-light element in a full row.
export function rowElement(row) {
  if (row.length!==5) return;
  const colors=new Set(row.map(u=>u.element));
  colors.delete('light');
  if (colors.size===1) return colors.values().next().value;
}

export function elementRows(units, positions) {
  const grouped=new Map();
  for (const u of units) {
    const i=Math.floor(positions.get(u.id)/5);
    if (!grouped.has(i)) grouped.set(i,[]);
    grouped.get(i).push(u);
  }
  const rows=new Map();
  for (const [i,group] of grouped) {
    const element=rowElement(group);
    if (element) rows.set(i,element);
  }
  return rows;
}

// Learn the exact multipliers from the native rows in this snapshot and reject any unsupported change.
export function replayRows(units, positions, captured) {
  const original=elementRows(units,new Map(units.map(u=>[u.id,u.position])));
  const bonuses=new Map(captured);
  if (bonuses.size!==original.size) throw new Error('Original row count mismatch');
  const byColor=new Map();
  for (const [i,element] of original) {
    const bonus=bonuses.get(i);
    if (!bonus?.multipliers || (byColor.has(element) &&
        JSON.stringify(bonus)!==JSON.stringify(byColor.get(element)))) throw new Error('Original row mismatch');
    byColor.set(element,bonus);
  }
  const next=elementRows(units,positions);
  return new Map([...next].map(([i,element])=>{
    if (!byColor.has(element)) throw new Error('Missing native bonus for '+element);
    return [i,byColor.get(element)];
  }));
}
