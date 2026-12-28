// Each board gets one immutable set of centres. Existing pieces are anchors.
// Only virtual, still-empty slots can move while preparing the initial plan.
const W=2.84,H=1.64;
const side=k=>k==='sticker'?0.54:0.42;
const clip=(n,max)=>Math.max(0,Math.min(max,n));

// The native limits are independent of the geometric overlap policy.
export function remainingSlots(boards,kind) {
  if (!Array.isArray(boards) || boards.some(b=>!Number.isInteger(b[kind]))) return null;
  return boards.reduce((sum,b)=>sum+Math.max(0,b[kind]),0);
}

// Fraction of total team damage required in both native forecasts.
export function stickerFloor(boards,board,kind) {
  if (kind!=='sticker') return 0;
  const left=boards.find(b=>b.board===board)?.sticker;
  const total=boards.reduce((n,b)=>n+b.sticker,0);
  if (!Number.isSafeInteger(total) || !(left>0)) return Infinity;
  return total<=4 || left===1 ? .02 : total<=8 || left===2 ? .005 : 0;
}

export function layoutBoard(placed) {
  if (!placed.length) {
    const slots=[];
    // Five columns of six pins and two columns of five stickers. Overlap
    // only in the vertical direction when neighbouring rows are both filled.
    for (let c=0;c<7;c++) {
      const rows=c<5?6:5;
      for (let r=0;r<rows;r++) slots.push({slot:slots.length+1,kind:c<5?'pin':'sticker',
        x:(c<5?0.03+0.422*c:2.206+0.544*(c-5))/W,y:r/(rows-1)});
    }
    return slots;
  }
  let best;
  for (const spacing of [0.81,0.72]) {
    for (const reverse of [false,true]) {
      const plan=arrange(placed,reverse,spacing);
      if (!best || plan.cost<best.cost) best=plan;
    }
    if (best.cost<=0.28) break;
  }
  return best.slots;
}

// Map old placements to their nearest cells, then allocate the remaining
// quota from opposite sides. Compare both orientations for occupied boards.
function arrange(placed,reverse,spacing) {
  const points=[];
  for (let c=0;c<8;c++) for (let r=0;r<5;r++) {
    const x=W*c/7,y=H*r/4;
    points.push({x,y,origX:x,origY:y,slot:points.length+1});
  }
  for (const p of placed.slice().sort((a,b)=>a.id-b.id)) {
    const x=p.x*W,y=p.y*H;
    const d=a=>(a.x-x)**2+(a.y-y)**2;
    const cell=points.filter(a=>!a.fixed).sort((a,b)=>d(a)-d(b))[0];
    const rad=(p.r||0)*Math.PI/180,kind=p.kind||'pin';
    Object.assign(cell,{fixed:p,x,y,kind,extent:side(kind)*(Math.abs(Math.sin(rad))+Math.abs(Math.cos(rad)))});
  }
  const pins=30-placed.filter(p=>p.kind!=='sticker').length;
  const free=points.filter(p=>!p.fixed);
  if (reverse) free.reverse();
  free.forEach((p,i)=>{p.kind=i<pins?'pin':'sticker';p.extent=side(p.kind);});
  const edges=[];
  for (const [i,a] of points.entries()) for (const b of points.slice(i+1)) {
    if (!a.fixed || !b.fixed) edges.push({a,b,size:(a.extent+b.extent)/2});
  }
  let best={cost:Infinity};
  for (let attempt=0;attempt<20;attempt++) {
    spaceCells(free,edges,spacing);
    let cost=0,blocked=0,move;
    for (const {a,b,size} of edges) {
      const dx=Math.abs(a.x-b.x),dy=Math.abs(a.y-b.y);
      const area=Math.max(0,size-dx)*Math.max(0,size-dy)/Math.min(side(a.kind),side(b.kind))**2;
      const clearance=Math.max(dx,dy)-Math.max(a.extent,b.extent)/2;
      if (clearance<0.04 || area>0.36) blocked++;
      const penalty=Math.max(0,0.06-clearance)*5;
      if (area+penalty>cost) {
        cost=area+penalty;
        move=a.fixed?b:b.fixed?a:attempt%2?a:b;
      }
    }
    cost+=blocked;
    if (cost<best.cost) best={cost,slots:points.map(({x,y,slot,kind,fixed})=>({
      x:fixed?fixed.x:x/W,y:fixed?fixed.y:y/H,slot,kind,...(fixed?{anchor:fixed.id}:{})
    }))};
    if (best.cost<=0.25 || !move) break;
    // Retry the tightest empty cell in the largest remaining gap.
    let dist=-1;
    for (let row=0;row<=32;row++) for (let col=0;col<=56;col++) {
      const x=col/56*W,y=row/32*H;
      let min=Infinity;
      for (const p of points) {
        min=Math.min(min,Math.max(Math.abs(p.x-x),Math.abs(p.y-y))/(p.extent+move.extent));
        if (min<dist) break;
      }
      if (min>dist) {dist=min;move.origX=x;move.origY=y;}
    }
    move.x=move.origX;move.y=move.origY;
  }
  return best;
}

function spaceCells(free,edges,spacing) {
  for (let step=0;step<160;step++) {
    const gain=0.68/(1+step/40);
    for (const p of free) {
      p.fx=0.0005*(p.origX-p.x);
      p.fy=0.0005*(p.origY-p.y);
    }
    for (const {a,b,size} of edges) {
      const dx=a.x-b.x,dy=a.y-b.y;
      if (Math.max(Math.abs(dx),Math.abs(dy))>=size*spacing) continue;
      const dir=Math.abs(dx)>Math.abs(dy)?'fx':'fy';
      const delta=dir==='fx'?dx:dy;
      const d=(size*spacing-Math.abs(delta))*(delta>=0?1:-1)/(a.fixed || b.fixed ? 1:2);
      if (!a.fixed) a[dir]+=d;
      if (!b.fixed) b[dir]-=d;
    }
    for (const p of free) {
      p.x=clip(p.x+p.fx*gain,W);
      p.y=clip(p.y+p.fy*gain,H);
    }
  }
}

// Shared with the renderer. Recheck every centre on the live board, including
// any pieces the player moved after the plan was saved.
export function slotImpact(spot,placed) {
  if (!spot || !Number.isInteger(spot.slot) || spot.slot<1 || spot.slot>40 ||
      ![spot.x,spot.y].every(n=>Number.isFinite(n) && n>=0 && n<=1)) return null;
  const size=k=>k==='sticker'?0.54:0.42;
  const a=size(spot.kind);
  let overlap=0;
  for (const p of placed) {
    const b=size(p.kind),angle=(p.r||0)*Math.PI/180;
    const extent=b*(Math.abs(Math.cos(angle))+Math.abs(Math.sin(angle)));
    const dx=Math.abs(spot.x-p.x)*2.84,dy=Math.abs(spot.y-p.y)*1.64;
    if (!(Math.max(dx,dy)>=Math.max(a,extent)/2+0.04)) return null;
    const gap=(a+extent)/2;
    const fraction=Math.max(0,gap-dx)*Math.max(0,gap-dy)/Math.min(a,b)**2;
    if (!(fraction<=0.36)) return null;
    overlap=Math.max(overlap,fraction);
  }
  return overlap<1e-8?0:overlap;
}

// Maximum additional sticker count for each possible pin count. Only the
// conflict graph of unoccupied, unobstructed fixed positions is considered.
export function clearCapacity(slots,placed) {
  const pins=30-placed.filter(p=>p.kind!=='sticker').length;
  const stickers=10-placed.filter(p=>p.kind==='sticker').length;
  const spots=slots.filter(p=>(p.kind==='pin'?pins:stickers)>0 && slotImpact(p,placed)===0)
    .sort((a,b)=>a.x-b.x || a.y-b.y);
  const bit=i=>1n<<BigInt(i);
  const conflicts=spots.map(p=>spots.reduce((mask,q,i)=>slotImpact(p,[q])===0?mask:mask|bit(i),0n));
  const cache=new Map([[0n,[0]]]);
  function solve(mask) {
    if (cache.has(mask)) return cache.get(mask);
    const i=spots.findIndex((_,j)=>mask&bit(j));
    const result=solve(mask&~bit(i)).slice();
    const withSpot=solve(mask&~conflicts[i]);
    const pin=Number(spots[i].kind==='pin');
    for (let j=0;j<withSpot.length && j+pin<=pins;j++)
      result[j+pin]=Math.max(result[j+pin]??0,Math.min(stickers,withSpot[j]+1-pin));
    cache.set(mask,result);
    return result;
  }
  const counts=solve(bit(spots.length)-1n);
  return counts.flatMap((sticker,pin)=>counts[pin+1]===sticker ? [] : [{pin,sticker}]).reverse();
}

// Count feasible (pin, sticker) totals under the staircase of maximal mixes.
function mixCount(mixes) {
  return mixes.reduce((sum,{pin,sticker},i)=>
    sum+(pin-(mixes[i+1]?.pin??-1))*(sticker+1),0);
}

export function nextSlot(slots,placed,kind) {
  let best;
  const clear=[];
  for (const spot of slots) {
    if (spot.kind!==kind) continue;
    const overlap=slotImpact(spot,placed);
    if (overlap===0) clear.push(spot);
    if (overlap!==null && (!best || overlap<best.overlap)) best={...spot,overlap};
  }
  if (clear.length<2) return best;
  const possible=clearCapacity(slots,placed).filter(m=>m[kind]>0).map(m=>({...m,[kind]:m[kind]-1}));
  const limit=mixCount(possible);
  let count=0;
  for (const spot of clear) {
    const remaining=mixCount(clearCapacity(slots,[...placed,spot]));
    if (remaining>count) {
      best={...spot,overlap:0};
      count=remaining;
      if (count===limit) break;
    }
  }
  return best;
}
