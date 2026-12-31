import { netSpotReturn, PATH_RULE } from '../src/forecast-risk.js';
import { DatabaseSync } from 'node:sqlite';
import { FORECAST_VERSION, closedStudyCandles, evaluateAdaptiveStudy } from '../src/adaptive-study.js';

export const MARKETS = [
  { venue: 'binance', symbol: 'BTCUSDT', base: 'BTC', quote: 'USDT' },
  { venue: 'coinbase', symbol: 'BTC-USD', base: 'BTC', quote: 'USD' },
];
const HOUR = 3600, HORIZON = 5;
const prob = x => Number.isFinite(x) && x >= 0 && x <= 1;
const price = x => Number.isFinite(x) && x > 0;
const key = row => [row.venue, row.symbol, row.interval, row.horizon, row.version].join('/');
const mean = a => a.length ? a.reduce((x,y) => x+y,0)/a.length : null;

export function validateRow(r) {
  if (!r || !MARKETS.some(m => r.venue === m.venue && r.symbol === m.symbol)
    || r.interval !== '1h' || r.horizon !== HORIZON || typeof r.version !== 'string'
    || !Number.isSafeInteger(r.asOf) || r.asOf <= 0 || r.asOf % HOUR
    || r.targetCloseAt !== r.asOf + HORIZON*HOUR || !price(r.originClose)
    || !Number.isSafeInteger(r.issuedAt) || r.issuedAt < r.asOf || r.issuedAt >= r.asOf + HOUR
    || !['wait','up','not-higher'].includes(r.direction)
    || ![r.probabilityUp,r.benchmarkProbabilityUp,r.shadowProbabilityUp,r.baselineProbabilityUp].every(prob)
    || (r.paper != null && (r.direction !== 'up' || !r.settledAt || !price(r.paper.entry)
      || r.paper.entryAt !== Math.ceil((r.issuedAt+120)/HOUR)*HOUR || !Number.isFinite(r.paper.netPct)))
    || (r.candidate != null && !prob(r.candidate.probabilityUp))
    || !(r.settledAt == null && r.targetClose == null || Number.isSafeInteger(r.settledAt)
      && r.settledAt >= r.targetCloseAt && price(r.targetClose))) throw Error('Invalid forecast record');
  return r;
}

// SQLite logical snapshots are ordered text so small hourly changes delta-compress in Git.
// No SQL from the data branch is executed. A malformed or duplicated record aborts the run.
export function openStore(text = '') {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE forecasts (
    market TEXT NOT NULL, origin INTEGER NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)),
    PRIMARY KEY (market,origin)) STRICT;`);
  const insert = db.prepare('INSERT INTO forecasts VALUES(?,?,?)');
  const lookup = db.prepare('SELECT body FROM forecasts WHERE market=? AND origin=?');
  const update = db.prepare('UPDATE forecasts SET body=? WHERE market=? AND origin=?');
  const list = db.prepare('SELECT body FROM forecasts ORDER BY origin,market');
  for (const line of text.trim().split('\n')) {
    if (!line && !text) break;
    const r = validateRow(JSON.parse(line));
    insert.run(key(r), r.asOf, line);
  }
  const rows = () => list.all().map(x => JSON.parse(x.body));
  return {
    rows, close: () => db.close(),
    dump: () => list.all().map(x => x.body+'\n').join(''),
    record(r) {
      validateRow(r);
      if (r.settledAt != null || r.targetClose != null) throw Error('Cannot issue scored predictions');
      const k = key(r);
      if (lookup.get(k,r.asOf)) return false;
      insert.run(k,r.asOf,JSON.stringify(r));
      return true;
    },
    settle(market,bars,now) {
      const closed = closedStudyCandles(bars,'1h',now,now);
      const prices = new Map(closed.map(b => [b.time+HOUR,b.close]));
      const opens = new Map(closed.map(b => [b.time,b.open]));
      let n = 0;
      for (const r of rows()) {
        if (r.venue !== market.venue || r.symbol !== market.symbol || r.settledAt != null
          || r.targetCloseAt > now || !prices.has(r.targetCloseAt)) continue;
        r.targetClose = prices.get(r.targetCloseAt);
        r.settledAt = now;
        // The as-of candle's next open can precede issuance. Use the first UTC
        // hour at least two minutes after issuance and never substitute a later fill.
        if (r.direction === 'up') {
          const entryAt = Math.ceil((r.issuedAt+120)/HOUR)*HOUR;
          const entry = opens.get(entryAt);
          const netPct = price(entry) ? netSpotReturn(entry,r.targetClose) : null;
          r.paper = entryAt < r.targetCloseAt && Number.isFinite(netPct)
            ? {entryAt,entry,netPct,feeBps:PATH_RULE.feeBps,slipBps:PATH_RULE.slipBps} : null;
        }
        validateRow(r);
        update.run(JSON.stringify(r),key(r),r.asOf);
        n++;
      }
      return n;
    },
  };
}

export function issue(market,bars,now,fit) {
  const end = Math.floor(now/HOUR)*HOUR;
  const sample = closedStudyCandles(bars,'1h',now,now).slice(-960);
  if (sample.length !== 960 || sample.at(-1).time+HOUR !== end
    || sample.some((b,i) => i && b.time !== sample[i-1].time+HOUR)) return null;
  const result = evaluateAdaptiveStudy({ bars:sample, instrument:market, interval:'1h',
    closedThrough:end, nowSeconds:now, horizon:HORIZON, singleHorizon:true });
  if (!result.observation || result.asOf !== end) return null;
  return validateRow({ ...result.observation, issuedAt:now, candidate:fit?.(sample) ?? null });
}

export function scoreSeries(records, market, now, candidateVersion) {
  const id = key({...market, interval:'1h', horizon:HORIZON, version:FORECAST_VERSION});
  const series = records.filter(r => key(r) === id && r.issuedAt <= now).sort((a,b) => a.asOf-b.asOf);
  // Select origins before inspecting settlement status, label, probability or direction.
  const selected = [];
  for (const r of series) if (!selected.length || r.asOf >= selected.at(-1).targetCloseAt) selected.push(r);
  const mature = r => r.settledAt != null && r.settledAt <= now;
  const sample = selected.filter(mature);
  const loss = (r,p) => (p-Number(r.targetClose > r.originClose))**2;
  const brier = (a,field) => mean(a.map(r => loss(r,r[field])));
  const matched = sample.filter(r => r.candidate && r.candidate.version === candidateVersion);
  const advantages = matched.map(r => loss(r,r.probabilityUp)-loss(r,r.candidate.probabilityUp));
  const avg = mean(advantages);
  const se = advantages.length > 1 ? Math.sqrt(mean(advantages.map(x => (x-avg)**2))/(advantages.length-1)) : null;
  const challenger = mean(matched.map(r => loss(r,r.candidate.probabilityUp)));
  const incumbent = brier(matched,'probabilityUp');
  const reference = brier(matched,'benchmarkProbabilityUp');
  const recent = mean(advantages.slice(-30));
  const state = matched.length < 120 ? 'collecting'
    : avg > 2*se && recent > 0 && challenger < Math.min(.25,reference,brier(matched,'shadowProbabilityUp'))
      ? 'review' : 'shadow';
  const latest = series.at(-1) ?? null;
  const overdue = series.filter(r => !mature(r) && r.targetCloseAt <= now).length;
  const calls = sample.filter(r => r.direction !== 'wait');
  // Separate first-eligible-up series. A 'wait' in the broader probability
  // series must not consume the next actionable call. Select before grading.
  const upSeries = [];
  for (const r of series) if (r.direction === 'up' && (!upSeries.length || r.asOf >= upSeries.at(-1).targetCloseAt))
    upSeries.push(r);
  const up = upSeries.filter(mature);
  const returns = up.filter(r=>r.paper?.feeBps===PATH_RULE.feeBps && r.paper?.slipBps===PATH_RULE.slipBps
    && Number.isFinite(r.paper.netPct)).map(r=>r.paper.netPct);
  const upside = {count:up.length,higher:up.filter(r=>r.targetClose>r.originClose).length,
    measured:returns.length,profitable:returns.filter(n=>n>0).length,meanNetPct:mean(returns),
    feeBps:PATH_RULE.feeBps,slipBps:PATH_RULE.slipBps};
  return { venue:market.venue, symbol:market.symbol, latest, total:series.length, overdue, upside,
    pending:series.filter(r => r.targetCloseAt > now).length, settled:series.filter(mature).length,
    missingHours:latest ? Math.floor((now-series[0].asOf)/HOUR)+1-series.length : 0,
    samples:sample.length, brier:brier(sample,'probabilityUp'), baseline:brier(sample,'benchmarkProbabilityUp'),
    shadow:brier(sample,'shadowProbabilityUp'), calls:calls.length,
    correct:calls.filter(r => (r.direction === 'up') === (r.targetClose > r.originClose)).length,
    comparison:{version:candidateVersion,count:matched.length,challenger,incumbent,reference,recent,state,
      drift:matched.length >= 60 && recent < 0 && mean(advantages.slice(-60,-30)) > 0} };
}
