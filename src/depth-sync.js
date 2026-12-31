import { asNumber } from './numbers.js';

const seq = id => Number.isSafeInteger(id) && id > 0;

function parseSide(levels,side,diff) {
  if (!Array.isArray(levels) || levels.length > 5000 || (!diff && levels.length < 20)) throw Error('Depth shape');
  const map = new Map();
  let prev;
  for (const row of levels) {
    if (!Array.isArray(row) || row.length < 2) throw Error('Missing level');
    const p = asNumber(row[0]), q = asNumber(row[1]);
    if (!(p>0) || q === null || q<0 || !Number.isFinite(p*q) || map.has(p)
      || (!diff && (!q || (prev !== undefined && (p-prev)*side <= 0)))) throw Error('Invalid level');
    map.set(p,q);
    prev = p;
  }
  return map;
}

// Buffer deltas until the REST snapshot overlaps the stream. Never extrapolate
// quantities beyond either of the original snapshot's price boundaries.
export function createDepthSync(symbol) {
  let state, queue = [], floor = 0;
  function reset() { state = null; queue = []; }
  function apply({U,u,b,a}) {
    if (u <= state.id) return null;
    if (U > state.id+1) throw Error('Sequence gap');
    for (const [change,book,side,edge] of [[b,state.bids,-1,state.low],[a,state.asks,1,state.high]]) {
      for (const [p,q] of change) {
        if (side*(p-edge)>0) continue;
        if (q === 0) book.delete(p);
        else book.set(p,q);
      }
      if (book.size>1500 || book.size<20) throw Error('Depth exhausted');
    }
    state.id = u;
    const bids = [...state.bids].sort((x,y)=>y[0]-x[0]).slice(0,20);
    const asks = [...state.asks].sort((x,y)=>x[0]-y[0]).slice(0,20);
    if (bids[0][0] >= asks[0][0]) throw Error('Crossed depth');
    return {bids,asks,sequence:u,reconstructed:true};
  }
  return {
    get waiting(){return !state;},
    seed(snapshot,now=Date.now()) {
      try {
        const id = snapshot?.lastUpdateId;
        if (!seq(id) || id < floor || state) return null;
        const bids = parseSide(snapshot.bids,-1,false), asks = parseSide(snapshot.asks,1,false);
        if (snapshot.bids.length>1000 || snapshot.asks.length>1000 || bids.keys().next().value>=asks.keys().next().value)
          throw Error('Snapshot bounds');
        state = {id,bids,asks,low:[...bids.keys()].at(-1),high:[...asks.keys()].at(-1)};
        let last;
        for (const event of queue) {
          const next = apply(event);
          if (next) { last = next; state.lastEvent = event.E; }
        }
        queue = [];
        if (last && now-state.lastEvent>5000) throw Error('Delayed replay');
        return last ?? null;
      } catch { reset(); return null; }
    },
    push(event,now=Date.now()) {
      if (event?.s !== symbol || event.e !== 'depthUpdate') return null;
      const {U,u,E} = event;
      if (state && seq(u) && u<=state.id) return null;
      try {
        if (!seq(U) || !seq(u) || U>u || !seq(E) || now-E>5000 || E-now>2000) throw Error('Invalid depth event');
        const delta = {U,u,E,b:parseSide(event.b,-1,true),a:parseSide(event.a,1,true)};
        if (state) return apply(delta);
        if (queue.length>=80) queue=[];
        queue.push(delta);
      } catch {
        if (state) floor = state.id;
        reset();
        return {invalid:true};
      }
      return null;
    }
  };
}

// Quote-weighted average fill against displayed levels only. Slippage is measured
// from the best quote on the same side. No extrapolation, fees or market impact.
export function sweepBps(levels,quote=10000) {
  if (!Array.isArray(levels) || !Number.isFinite(quote) || quote<=0) return null;
  let left = quote, base = 0;
  for (const [p,q] of levels.slice(0,20)) {
    if (!Number.isFinite(p*q) || !(p>0 && q>0)) return null;
    const cost = Math.min(left,p*q);
    base += cost/p;
    left -= cost;
    if (left <= 0) return Math.abs((quote/base/levels[0][0]-1)*10000);
  }
  return null;
}
