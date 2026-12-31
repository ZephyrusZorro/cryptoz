// Run from the project root with consecutive Binance BTCUSDT 1h spot CSVs
// in chronological order. Run each disconnected period separately.
// node tests/replay-forecast-risk.mjs <monthly.csv> [...]
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { parseOHLCVImport } from '../src/backtest-engine.js';
import { evaluateAdaptiveStudy, FORECAST_VERSION } from '../src/adaptive-study.js';
import { summarizePaths } from '../src/forecast-risk.js';

const input = process.argv.slice(2);
const bars = parseOHLCVImport(input.map(f => readFileSync(f, 'utf8').trim()).join('\n'));
assert.ok(bars.length >= 1200, 'At least 1,200 hourly candles are required');
assert.ok(bars.every((b, i) => !i || b.time === bars[i - 1].time + 3600), 'Expected continuous hourly bars');
const instrument = { venue: 'binance', symbol: 'BTCUSDT', base: 'BTC', quote: 'USDT' };
const cases = [];
for (let end = 1200; end <= bars.length; end += 600) {
  const window = bars.slice(end - 1200, end);
  const now = window.at(-1).time + 3600;
  const study = evaluateAdaptiveStudy({
    bars: window, instrument, interval: '1h', horizon: 5,
    closedThrough: now, nowSeconds: now, singleHorizon: true,
  });
  assert.equal(study.evidence?.count, 120, study.reason);
  for (const row of study.evidence.origins) {
    assert.ok(row.trainedThrough < row.asOf && row.targetCloseAt <= now);
    assert.ok(!cases.length || cases.at(-1).targetCloseAt <= row.asOf);
    cases.push(row);
  }
}
const higher = cases.filter(row => row.actualUp);
const bullish = cases.filter(row => row.modelProbability >= 0.6);
const date = time => new Date(time * 1000).toISOString();
console.log(JSON.stringify({
  version: FORECAST_VERSION, bars: bars.length, first: date(cases[0].asOf), last: date(cases.at(-1).targetCloseAt),
  modelBrier: cases.reduce((s, r) => s + (r.modelProbability - r.actualUp) ** 2, 0) / cases.length,
  shadowBrier: cases.reduce((s,r) => s + (r.shadowProbability - r.actualUp) ** 2, 0) / cases.length,
  evenBrier: 0.25, higher: higher.length,
  higherButStopped: higher.filter(r => r.path?.event === 'stop').length,
  higherButAmbiguous: higher.filter(r => r.path?.ambiguous).length,
  allTests: summarizePaths(cases), scoresAtLeast60Pct: summarizePaths(bullish),
}, null, 2));
