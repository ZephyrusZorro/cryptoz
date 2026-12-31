const DERIBIT = 'https://www.deribit.com/api/v2/public/';
const PERP = 'BTC-PERPETUAL';
const HOUR = 3600000;
const positive = x => Number.isFinite(x) && x > 0;
const sleep = ms => new Promise(done => setTimeout(done,ms));

export async function requestJson(url) {
  let failure;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url,{redirect:'error',signal:AbortSignal.timeout(9000),
        headers:{'User-Agent':'CRYPTOZ-Research/1.0','Accept':'application/json'}});
      if (!res.ok) {
        failure = Error('Provider HTTP '+res.status);
        if (res.status < 500 && res.status !== 429) break;
      } else {
        const data = await res.json();
        if (!data || data.error) throw Error('Provider returned an error');
        return data;
      }
    } catch (e) { failure = e; }
    if (!attempt) await sleep(1200);
  }
  throw failure;
}

export async function candles(market,end,get=requestJson) {
  if (market.venue === 'binance') {
    const data = await get('https://data-api.binance.vision/api/v3/klines?symbol=BTCUSDT&interval=1h&limit=960&endTime='+(end*1000-1));
    return data.map(([t,o,h,l,c,v,until]) => {
      if (until !== t+HOUR-1) throw Error('Invalid candle boundary');
      return {time:t/1000,open:Number(o),high:Number(h),low:Number(l),close:Number(c),volume:Number(v)};
    });
  }
  if (market.venue !== 'coinbase') throw Error('Unsupported market');
  const rows = [];
  for (let i=0;i<4;i++) {
    const to = end*1000-i*240*HOUR, from = to-240*HOUR;
    const q = new URLSearchParams({granularity:'3600',start:new Date(from).toISOString(),end:new Date(to).toISOString()});
    const data = await get('https://api.exchange.coinbase.com/products/BTC-USD/candles?'+q);
    for (const [time,low,high,open,close,volume] of data) {
      if (time*1000 >= from && time*1000 < to) rows.push({time,low,high,open,close,volume});
    }
  }
  // Repair only from a complete, validated hour on this exact spot market.
  const seen = new Set(rows.map(b => b.time));
  const missing = Array.from({length:960},(_,i)=>end-(i+1)*3600).filter(t=>!seen.has(t));
  if (missing.length <= 4) for (const time of missing) {
    try {
      const q = new URLSearchParams({granularity:'900',start:new Date(time*1000).toISOString(),
        end:new Date(time*1000+HOUR).toISOString()});
      const data = await get('https://api.exchange.coinbase.com/products/BTC-USD/candles?'+q);
      const parts = data.filter(x=>x[0]>=time && x[0]<time+3600).sort((a,b)=>a[0]-b[0]);
      if (parts.length!==4 || parts.some(([t,l,h,o,c,v],i)=>t!==time+i*900 || ![l,h,o,c].every(positive)
        || !Number.isFinite(v) || v<0 || l>Math.min(o,c) || h<Math.max(o,c))) continue;
      rows.push({time,open:parts[0][3],close:parts[3][4],high:Math.max(...parts.map(x=>x[2])),
        low:Math.min(...parts.map(x=>x[1])),volume:parts.reduce((s,x)=>s+x[5],0),source:'4x15m'});
    } catch { /* Leave this gap open. Other confirmed targets may still settle. */ }
  }
  return rows;
}

export function ticker(venue,data,now) {
  const deribit = venue === 'deribit';
  const t = deribit ? data?.result : data?.tickers?.find(x => x.symbol === 'PF_XBTUSD');
  if (!t || (deribit ? t.instrument_name !== PERP : venue !== 'kraken' || t.suspended)) return null;
  const time = deribit ? t.timestamp : Date.parse(data.serverTime);
  const mark = deribit ? t.mark_price : t.markPrice;
  const index = deribit ? t.index_price : t.indexPrice;
  const oi = deribit ? t.open_interest : positive(t.openInterest) ? t.openInterest*mark : null;
  const rate = deribit ? t.funding_8h : t.relativeFundingRate;
  if (!Number.isSafeInteger(time) || time > now+5000 || now-time > 300000 || !positive(mark)
    || !positive(index) || !positive(oi) || !Number.isFinite(rate) || Math.abs(rate) > 1) return null;
  return {venue,contract:deribit ? PERP : 'PF_XBTUSD', time, mark, oiUsd:oi,
    fundingHours:deribit ? 8 : 1, fundingPct:rate*100, basisPct:(mark/index-1)*100};
}

// Repeat the boundary millisecond on each ascending page and deduplicate by trade ID.
// Count each trade once even when both maker and taker were liquidated.
export async function liquidationWindow(end,get=requestJson,limit=63) {
  const start = end-HOUR;
  const trades = new Map();
  let reads = 0, complete = true;
  async function visit(lo,hi) {
    if (++reads > limit) { complete = false; return; }
    if (reads > 1 && get === requestJson) await sleep(240);
    const q = new URLSearchParams({instrument_name:PERP,start_timestamp:lo,end_timestamp:hi,count:1000,sorting:'asc'});
    const {result} = await get(DERIBIT+'get_last_trades_by_instrument_and_time?'+q);
    if (!Array.isArray(result?.trades) || typeof result.has_more !== 'boolean') throw Error('Invalid liquidation coverage');
    for (const trade of result.trades) {
      const {instrument_name,trade_id,timestamp,amount,liquidation} = trade;
      if (instrument_name !== PERP || typeof trade_id !== 'string' || !trade_id ||
        !Number.isSafeInteger(timestamp) || timestamp < lo || timestamp > hi || !positive(amount)
        || (liquidation != null && !['M','T','MT'].includes(liquidation))) throw Error('Invalid perpetual trade');
      const prior = trades.get(trade_id);
      if (prior && (prior.timestamp !== timestamp || prior.amount !== amount || prior.liquidation !== liquidation))
        throw Error('Conflicting trade data');
      trades.set(trade_id,trade);
    }
    if (!result.has_more) return;
    if (lo === hi) { complete = false; return; }
    const last = result.trades.at(-1)?.timestamp;
    if (!last || last<=lo || result.trades.some((t,i)=>i && t.timestamp<result.trades[i-1].timestamp)) {
      complete = false;
      return;
    }
    await visit(last,hi);
  }
  await visit(start,end-1);
  if (!trades.size) return null;
  const forced = [...trades.values()].filter(t => t.liquidation);
  return {venue:'deribit',contract:PERP,start,end,complete,observed:trades.size,
    count:forced.length,usd:forced.reduce((s,t) => s+t.amount,0)};
}

export function withChanges(snapshots,history) {
  return snapshots.map(row => {
    const before = history.flatMap(x => x.tickers).filter(x => x.venue === row.venue && x.contract === row.contract
      && x.fundingHours === row.fundingHours && Math.abs(row.time-x.time-24*HOUR) <= HOUR/2 && positive(x.oiUsd))
      .sort((a,b) => Math.abs(row.time-a.time-24*HOUR)-Math.abs(row.time-b.time-24*HOUR))[0];
    return {...row,previousAt:before?.time ?? null,oiChange24hPct:before ? (row.oiUsd/before.oiUsd-1)*100 : null,
      fundingChangePp:before ? row.fundingPct-before.fundingPct : null};
  });
}

export async function derivatives(end,get=requestJson) {
  const sources = [
    ['deribit',DERIBIT+'ticker?instrument_name='+PERP],
    ['kraken','https://futures.kraken.com/derivatives/api/v3/tickers'],
  ];
  const responses = await Promise.allSettled([
    ...sources.map(async ([venue,url]) => ticker(venue,await get(url),Date.now())),
    liquidationWindow(end*1000,get)
  ]);
  responses.forEach((x,i) => {
    if (!x.value) console.warn('::warning::No validated '+(sources[i]?.[0] ?? 'liquidation')+' sample. '+(x.reason?.message ?? ''));
  });
  return {asOf:end,tickers:responses.slice(0,2).map(r => r.value).filter(Boolean),liquidations:responses[2].value ?? null};
}
