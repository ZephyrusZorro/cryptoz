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
    if (!id || !(price > 0) || !(qty > 0) || !Number.isFinite(time) || time <= 0 || isBuyerMaker === null) return null;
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
    if (!id || !(price > 0) || !(qty > 0) || !Number.isFinite(time) || time <= 0 || !['buy', 'sell'].includes(makerSide)) return null;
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

function formatSpanLabel(spanSec) {
  if (!Number.isFinite(spanSec) || spanSec <= 2) return 'Live prints';
  if (spanSec < 90) return `Last ${Math.max(1, Math.round(spanSec))}s`;
  if (spanSec < 3600) return `Last ${Math.round(spanSec / 60)}m`;
  return `Last ${(spanSec / 3600).toFixed(1)}h`;
}

export function analyzeTradeFlow(trades, { nowMs = Date.now(), preferredWindowSec = 60, minPreferredCount = 14 } = {}) {
  const valid = (Array.isArray(trades) ? trades : [])
    .filter(t => t && Number.isFinite(t.price) && t.price > 0 && Number.isFinite(t.qty) && t.qty > 0 && (t.side === 'buy' || t.side === 'sell') && Number.isFinite(t.time))
    .sort((a, b) => a.time - b.time);

  if (!valid.length) {
    return {
      ready: false,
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

  const latestTime = Math.max(valid.at(-1).time, nowMs - 30_000);
  const cutoff = latestTime - preferredWindowSec * 1000;
  const inWindow = valid.filter(t => t.time >= cutoff);
  const sample = inWindow.length >= minPreferredCount ? inWindow : valid.slice(-80);

  let buyNotional = 0, sellNotional = 0, buyQty = 0, sellQty = 0, buyCount = 0, sellCount = 0;
  const notionals = [];
  for (const t of sample) {
    const q = Number.isFinite(t.quoteQty) ? t.quoteQty : t.price * t.qty;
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
    const q = Number.isFinite(t.quoteQty) ? t.quoteQty : t.price * t.qty;
    if (q >= whaleThreshold) {
      if (t.side === 'buy') { whaleBuys++; whaleNetQuote += q; }
      else { whaleSells++; whaleNetQuote -= q; }
    }
  }

  const spanMs = Math.max(1000, sample.at(-1).time - sample[0].time);
  const spanSec = spanMs / 1000;
  const tradesPerMin = sample.length >= 2 ? (sample.length / spanSec) * 60 : null;
  const windowLabel = inWindow.length >= minPreferredCount
    ? `Last ${preferredWindowSec}s`
    : formatSpanLabel(spanSec);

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

  const recent = valid.slice(-24).reverse().map(t => {
    const q = Number.isFinite(t.quoteQty) ? t.quoteQty : t.price * t.qty;
    return { ...t, quoteQty: q, isWhale: q >= whaleThreshold };
  });

  return {
    ready: true,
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

export function createOrderFlowTracker({ maxTrades = 220 } = {}) {
  let key = null;
  let trades = [];
  let seen = new Set();
  let meta = { provider: null, mode: 'idle', fetchedAt: null };

  function reset(nextKey = null) {
    key = nextKey;
    trades = [];
    seen = new Set();
    meta = { provider: null, mode: 'idle', fetchedAt: null };
  }

  function pushUnique(list) {
    let added = 0;
    for (const t of list) {
      if (!t?.id || seen.has(t.id)) continue;
      seen.add(t.id);
      trades.push(t);
      added++;
    }
    if (added > 0) {
      trades.sort((a, b) => a.time - b.time);
      if (trades.length > maxTrades) {
        const drop = trades.length - maxTrades;
        const removed = trades.splice(0, drop);
        for (const r of removed) seen.delete(r.id);
      }
    }
    return added;
  }

  return {
    get key() { return key; },
    get meta() { return meta; },
    reset,
    ingestBatch(list, { nextKey, provider, cache, fetchedAt } = {}) {
      if (nextKey && nextKey !== key) reset(nextKey);
      pushUnique(Array.isArray(list) ? list : []);
      meta = {
        provider: provider ?? meta.provider,
        mode: meta.mode === 'live' ? 'live' : (cache === 'stale' ? 'stale' : 'snapshot'),
        fetchedAt: fetchedAt ?? new Date().toISOString(),
      };
    },
    ingestLive(trade, { nextKey, provider, fetchedAt } = {}) {
      if (!trade) return false;
      if (nextKey && nextKey !== key) reset(nextKey);
      const added = pushUnique([trade]);
      meta = {
        provider: provider ?? meta.provider,
        mode: 'live',
        fetchedAt: fetchedAt ?? new Date().toISOString(),
      };
      return added > 0;
    },
    snapshot(nowMs = Date.now()) {
      return {
        ...analyzeTradeFlow(trades, { nowMs }),
        meta: { ...meta },
      };
    },
  };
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
