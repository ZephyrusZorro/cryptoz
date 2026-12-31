/**
 * CRYPTOZ Live Order Flow & Book Wall Analytics
 * Canonicalizes executed exchange trades to Taker (Aggressor) side:
 *  - 'buy'  = active market buyer lifted resting ask liquidity
 *  - 'sell' = active market seller hit resting bid liquidity
 */

export function normalizeTrade(raw, venue) {
  if (!raw || typeof raw !== 'object') return null;
  if (venue === 'binance') {
    const price = Number(raw.p ?? raw.price);
    const qty = Number(raw.q ?? raw.qty);
    const time = Number(raw.T ?? raw.time);
    const id = raw.a !== undefined ? String(raw.a) : raw.id !== undefined ? String(raw.id) : null;
    const isBuyerMaker = typeof raw.m === 'boolean' ? raw.m : typeof raw.isBuyerMaker === 'boolean' ? raw.isBuyerMaker : null;
    if (!id || !(price > 0) || !(qty > 0) || !Number.isFinite(price * qty) || !Number.isFinite(time) || time <= 0 || isBuyerMaker === null) return null;
    return {
      id,
      price,
      qty,
      quoteQty: price * qty,
      time,
      // Binance `m === true` means buyer was maker -> aggressor was SELLER.
      side: isBuyerMaker ? 'sell' : 'buy',
    };
  }
  if (venue === 'coinbase') {
    const price = Number(raw.price);
    const qty = Number(raw.size ?? raw.qty);
    const time = typeof raw.time === 'number' ? raw.time : Date.parse(raw.time);
    const id = raw.trade_id !== undefined ? String(raw.trade_id) : raw.id !== undefined ? String(raw.id) : null;
    const makerSide = raw.side;
    if (!id || !(price > 0) || !(qty > 0) || !Number.isFinite(price * qty) || !Number.isFinite(time) || time <= 0 || !['buy', 'sell'].includes(makerSide)) return null;
    return {
      id,
      price,
      qty,
      quoteQty: price * qty,
      time,
      // Coinbase `side` is the MAKER side: maker 'sell' -> aggressor was market BUY; maker 'buy' -> market SELL.
      side: makerSide === 'sell' ? 'buy' : 'sell',
    };
  }
  return null;
}

// The recent print list is presentation-only. Flow always uses exchange event time.
const WINDOW_MS = 60_000;
const MAX_AGE_MS = 12_000;
const validPrint = t => t && Number.isFinite(t.price) && t.price > 0 &&
  Number.isFinite(t.qty) && t.qty > 0 && Number.isFinite(t.price * t.qty) &&
  (t.side === 'buy' || t.side === 'sell') && Number.isFinite(t.time);

export function analyzeTradeFlow(trades, { nowMs = Date.now(), preferredWindowSec = 60,
  coveredFrom = Infinity, incomplete = false } = {}) {
  const cutoff = nowMs - preferredWindowSec * 1000;
  const sample = [];
  for (const t of Array.isArray(trades) ? trades : []) {
    if (!validPrint(t) || t.time > nowMs) continue;
    coveredFrom = Math.min(coveredFrom, t.time);
    if (t.time > cutoff) sample.push(t);
  }
  sample.sort((a,b) => a.time - b.time);
  const complete = !incomplete && coveredFrom <= cutoff;
  if (!sample.length || nowMs - sample.at(-1).time > MAX_AGE_MS) {
    return {
      ready: false, complete: false,
      tradeCount: 0,
      buyCount: 0,
      sellCount: 0,
      buyQty: 0,
      sellQty: 0,
      buyNotional: 0,
      sellNotional: 0,
      totalNotional: 0,
      buySharePct: 50,
      sellSharePct: 50,
      netDeltaQuote: 0,
      deltaRatio: 0,
      tradesPerMin: null,
      windowLabel: 'Awaiting live trades',
      spanSec: 0,
      whaleThreshold: 0,
      whaleBuys: 0,
      whaleSells: 0,
      whaleNetQuote: 0,
      verdict: { label: 'Awaiting trades', tone: 'neutral', summary: 'Waiting for executed market prints from the connected exchange.' },
      recent: [],
    };
  }

  let buyNotional = 0, sellNotional = 0, buyQty = 0, sellQty = 0, buyCount = 0, sellCount = 0;
  const notionals = [];
  for (const t of sample) {
    const q = t.price * t.qty;
    notionals.push(q);
    if (t.side === 'buy') {
      buyNotional += q;
      buyQty += t.qty;
      buyCount++;
    } else {
      sellNotional += q;
      sellQty += t.qty;
      sellCount++;
    }
  }
  const totalNotional = buyNotional + sellNotional;
  const buySharePct = totalNotional > 0 ? Math.round((buyNotional / totalNotional) * 100) : 50;
  const sellSharePct = 100 - buySharePct;
  const netDeltaQuote = buyNotional - sellNotional;
  const deltaRatio = totalNotional > 0 ? netDeltaQuote / totalNotional : 0;

  notionals.sort((a, b) => a - b);
  const medianNotional = notionals[Math.floor(notionals.length / 2)] ?? 0;
  const whaleThreshold = Math.max(10_000, medianNotional * 6);
  let whaleBuys = 0, whaleSells = 0, whaleNetQuote = 0;
  for (const t of sample) {
    const q = t.price * t.qty;
    if (q >= whaleThreshold) {
      if (t.side === 'buy') { whaleBuys++; whaleNetQuote += q; }
      else { whaleSells++; whaleNetQuote -= q; }
    }
  }

  const spanMs = Math.max(1000, sample.at(-1).time - sample[0].time);
  const spanSec = spanMs / 1000;
  const tradesPerMin = complete ? sample.length * 60 / preferredWindowSec : null;
  const windowLabel = complete ? `Last ${preferredWindowSec}s` :
    `Partial · ${Math.floor(spanSec)}s observed`;

  let verdict;
  if (sample.length < 4) {
    verdict = { label: 'Thin trade tape', tone: 'neutral', summary: 'Very few executed trades observed so far; wait for more fills before reading directional pressure.' };
  } else if (deltaRatio >= 0.24) {
    verdict = { label: 'Aggressive buying', tone: 'up', summary: `Market buyers are lifting asks (${buySharePct}% of executed dollar flow), actively absorbing overhead supply right now.` };
  } else if (deltaRatio >= 0.09) {
    verdict = { label: 'Buyers in control', tone: 'up', summary: `Executed market buys (${buySharePct}%) outpace market sells (${sellSharePct}%) across recent fills.` };
  } else if (deltaRatio <= -0.24) {
    verdict = { label: 'Aggressive selling', tone: 'down', summary: `Market sellers are aggressively hitting bids (${sellSharePct}% of executed dollar flow) right now.` };
  } else if (deltaRatio <= -0.09) {
    verdict = { label: 'Sellers in control', tone: 'down', summary: `Executed market sells (${sellSharePct}%) outweigh market buys (${buySharePct}%) across recent fills.` };
  } else {
    verdict = { label: 'Balanced two-way flow', tone: 'neutral', summary: `Active market buying (${buySharePct}%) and selling (${sellSharePct}%) are closely matched with no dominant aggressor.` };
  }

  const recent = sample.slice(-24).reverse().map(t => {
    const q = t.price * t.qty;
    return { ...t, quoteQty: q, isWhale: q >= whaleThreshold };
  });

  return {
    ready: true, complete,
    tradeCount: sample.length,
    buyCount,
    sellCount,
    buyQty,
    sellQty,
    buyNotional,
    sellNotional,
    totalNotional,
    buySharePct,
    sellSharePct,
    netDeltaQuote,
    deltaRatio,
    tradesPerMin,
    windowLabel,
    spanSec,
    whaleThreshold,
    whaleBuys,
    whaleSells,
    whaleNetQuote,
    verdict,
    recent,
  };
}


export function createOrderFlowTracker({ maxTrades = 100_000 } = {}) {
  let key, meta, oldest, truncatedAt, first, latestLive;
  const byId = new Map();
  // Do not scan or sort the entire tape on every incoming WebSocket event.
  // Compact periodically and on snapshots. Keep a predecessor to detect gaps.
  function reset(nextKey = null) {
    key = nextKey;
    byId.clear();
    oldest = Infinity;
    truncatedAt = first = latestLive = -Infinity;
    meta = { provider: null, mode: 'idle', fetchedAt: null };
  }
  reset();
  function compact(cutoff) {
    let predecessor = null;
    for (const t of byId.values()) {
      if (t.time > cutoff) continue;
      if (!predecessor || predecessor.time < t.time ||
        (predecessor.time === t.time && Number(t.id) > Number(predecessor.id))) predecessor = t;
      byId.delete(t.id);
    }
    if (predecessor) byId.set(predecessor.id, predecessor);
    if (byId.size > maxTrades) {
      const ordered = [...byId.values()].sort((a,b) => a.time - b.time);
      for (const t of ordered.slice(0, ordered.length - Math.floor(maxTrades * 0.9))) {
        byId.delete(t.id);
        truncatedAt = Math.max(truncatedAt, t.time);
      }
    }
    first = cutoff;
  }
  function add(t) {
    if (!validPrint(t) || !t.id || t.time > Date.now() + 5000 || byId.has(t.id)) return false;
    oldest = Math.min(oldest, t.time);
    byId.set(t.id, t);
    if (byId.size > maxTrades || t.time - WINDOW_MS > first + 5000) compact(t.time - WINDOW_MS);
    return true;
  }
  return {
    get key() { return key; },
    get meta() { return meta; },
    reset,
    ingestBatch(list, { nextKey, provider, cache, fetchedAt } = {}) {
      if (nextKey && nextKey !== key) reset(nextKey);
      if (cache === 'stale' || !Array.isArray(list)) return;
      for (const t of list) add(t);
      if (meta.mode !== 'live') meta = { provider, mode: 'snapshot', fetchedAt: fetchedAt ?? new Date().toISOString() };
    },
    ingestLive(trade, { nextKey, provider, fetchedAt } = {}) {
      if (nextKey && nextKey !== key) reset(nextKey);
      if (!add(trade)) return false;
      latestLive = Math.max(latestLive, trade.time);
      meta = { provider: provider ?? meta.provider, mode: 'live', fetchedAt: fetchedAt ?? new Date().toISOString() };
      return true;
    },
    snapshot(nowMs = Date.now()) {
      const cutoff = nowMs - WINDOW_MS;
      compact(cutoff);
      const prints = [...byId.values()].filter(t => t.time <= nowMs);
      let gap = false;
      if (/^(binance|coinbase):/.test(key ?? '') && prints.length > 1) {
        let min = Infinity, max = -Infinity;
        for (const t of prints) {
          const n = Number(t.id);
          if (!Number.isSafeInteger(n)) { min = NaN; break; }
          min = Math.min(min,n);
          max = Math.max(max,n);
        }
        gap = Number.isFinite(min) && max - min + 1 !== prints.length;
      }
      const incomplete = gap || truncatedAt > cutoff;
      const flow = analyzeTradeFlow(prints, { nowMs, coveredFrom: oldest, incomplete });
      const mode = !flow.ready ? 'idle' : nowMs - latestLive <= MAX_AGE_MS ? 'live' : 'snapshot';
      if (gap || truncatedAt > cutoff) {
        flow.verdict = { label: 'Incomplete tape', tone: 'neutral', summary: 'Waiting for a continuous minute of trades.' };
        flow.windowLabel = 'Incomplete minute';
      }
      return { ...flow, gap, meta: { ...meta, mode } };
    },
  };
}

// Keep stale or crossed quotes out of both the depth panel and chart calculations.
export function freshBook(snapshot, now = Date.now()) {
  const age = now - Date.parse(snapshot?.fetchedAt);
  const ttl = snapshot?.cache === 'live' ? 5000 : 15000;
  if (snapshot?.cache === 'stale' || !Number.isFinite(age) || age < -2000 || age > ttl) return null;
  const {bids, asks} = snapshot.data ?? {};
  const ordered = (levels, sign) => Array.isArray(levels) && levels.length &&
    levels.every((row,i) => Number.isFinite(row?.[0]) && row[0] > 0 &&
      Number.isFinite(row[1]) && row[1] > 0 && Number.isFinite(row[0] * row[1]) && (!i || sign * (row[0] - levels[i-1][0]) > 0));
  if (!ordered(bids,-1) || !ordered(asks,1) || bids[0][0] >= asks[0][0]) return null;
  return snapshot.data;
}

// An unchanged depth snapshot is a heartbeat, not a second liquidity sample.
// Preserve the already-smoothed values. A conflicting duplicate cannot renew them.
export function bookObservation(previous, next) {
  if (!previous || !next || previous === next) return next;
  const delta = Date.parse(next.fetchedAt) - Date.parse(previous.fetchedAt);
  if (delta < 0 || (delta === 0 && next.cache !== 'live')) return previous;
  if (previous.cache !== 'live' || next.cache !== 'live' ||
      !Number.isSafeInteger(next.data?.sequence) || next.data.sequence !== previous.data?.sequence) return next;
  for (const side of ['bids', 'asks']) {
    const a = previous.data[side], b = next.data[side];
    if (a.length !== b.length || a.some(([p,q], i) => b[i][0] !== p || b[i][1] !== q)) return previous;
  }
  return { ...next, data: previous.data };
}

export function summarizeBookWalls(book, depth = 20) {
  const bids = Array.isArray(book?.bids) ? book.bids.slice(0, depth) : [];
  const asks = Array.isArray(book?.asks) ? book.asks.slice(0, depth) : [];
  if (!bids.length || !asks.length) return null;

  let bidNotional = 0, askNotional = 0;
  let bidWall = null, askWall = null;
  for (const [p, q] of bids) {
    const price = Number(p), qty = Number(q);
    if (!(price > 0) || !(qty > 0)) continue;
    const notional = price * qty;
    bidNotional += notional;
    if (!bidWall || notional > bidWall.notional) bidWall = { price, qty, notional };
  }
  for (const [p, q] of asks) {
    const price = Number(p), qty = Number(q);
    if (!(price > 0) || !(qty > 0)) continue;
    const notional = price * qty;
    askNotional += notional;
    if (!askWall || notional > askWall.notional) askWall = { price, qty, notional };
  }
  const total = bidNotional + askNotional;
  if (!(total > 0)) return null;
  const bestBid = Number(bids[0][0]);
  const bestAsk = Number(asks[0][0]);
  const mid = (bestBid + bestAsk) / 2;
  const spread = bestAsk - bestBid;
  const spreadBps = mid > 0 && spread >= 0 ? (spread / mid) * 10_000 : null;
  const bidSharePct = Math.round((bidNotional / total) * 100);
  return {
    bidNotional,
    askNotional,
    bidSharePct,
    askSharePct: 100 - bidSharePct,
    imbalance: (bidNotional - askNotional) / total,
    bestBid,
    bestAsk,
    spread,
    spreadBps,
    bidWall,
    askWall,
    levels: Math.min(bids.length, asks.length),
  };
}
