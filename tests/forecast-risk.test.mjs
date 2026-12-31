import { test } from 'node:test';
import assert from 'node:assert/strict';
import { netSpotReturn, replaySpotPath, riskAudit, summarizePaths } from '../src/forecast-risk.js';
import { createForecastLedger, summarizeForecasts } from '../src/forecast-ledger.js';
import { FORECAST_VERSION } from '../src/adaptive-study.js';

const candle = (open, high, low, close) => ({ open, high, low, close });
const origin = candle(90, 130, 70, 90);
const quiet = candle(100, 101, 99, 100.5);
const dual = candle(100, 104, 97, 103);

test('a higher close can be a stopped position, with an explicit same-bar ambiguity', () => {
  const p = replaySpotPath([origin, dual, quiet], 0, 2, 2);
  assert.deepEqual(p, {
    entry: 100, stop: 98, target: 103, event: 'stop', exit: 98,
    offset: 1, ambiguous: true, netPct: netSpotReturn(100, 98),
  });
  assert.ok(p.netPct < -2);
});

test('gaps settle before intrabar extremes and never improve the target price', () => {
  const down = replaySpotPath([origin, quiet, candle(94, 109, 92, 106)], 0, 2, 2);
  const up = replaySpotPath([origin, quiet, candle(105, 109, 92, 96)], 0, 2, 2);
  assert.equal(down.exit, 94);
  assert.equal(up.exit, 103);
  assert.ok(!down.ambiguous && !up.ambiguous);
});

test('first touches are final, timeouts use the horizon close and costs apply twice', () => {
  const rows = [origin, quiet, candle(100, 103, 99, 101), dual];
  const early = replaySpotPath(rows, 0, 1, 2);
  assert.equal(early.event, 'expiry');
  assert.equal(early.netPct, 100 * (100.5 * 0.9995 * 0.999 / (100 * 1.0005 * 1.001) - 1));
  const hit = replaySpotPath(rows, 0, 3, 2);
  assert.equal(hit.event, 'target');
  assert.equal(hit.offset, 2);
  assert.equal(hit.exit, 103);
  assert.equal(hit.ambiguous, false);
});

test('unsettled horizons and invalid risk distances never count as wins', () => {
  for (const atr of [NaN, 0, -1, 101, Infinity]) {
    assert.equal(replaySpotPath([origin, quiet], 0, 1, atr), null);
  }
  assert.equal(replaySpotPath([origin, dual], 0, 2, 2), null);
  assert.equal(summarizePaths([{path:null}]).averageNetPct, null);
});

const market = { structure: 'Trending up', volatility: 'Normal' };
const sample = (n, netPct = 1) => Array.from({length:n}, () => ({
  ...market, scoreBand: 2, modelProbability: 0.75, actualUp: 1,
  path: {event: 'expiry', netPct},
}));
const audit = rows => riskAudit(rows, market, 2, 12);

test('market skill is conditional on trend and volatility, with a minimum sample', () => {
  const rows = sample(12);
  assert.equal(audit(rows).marketIssue, null);
  rows[0].volatility = 'Quiet';
  assert.ok(audit(rows).marketIssue);
  rows[0].volatility = 'Normal';
  for (const row of rows) row.actualUp = 0;
  const result = audit(rows.concat(sample(100).map(r => ({...r, structure:'Trending down'}))));
  assert.equal(result.marketCount, 12);
  assert.equal(result.modelBrier, 0.5625);
  assert.ok(result.marketIssue);
});

test('one windfall, a missing path or losses in a well sampled subgroup veto upside', () => {
  assert.equal(audit(sample(12)).spotIssue, null);
  const rows = sample(12, -1);
  rows[0].path.netPct = 30;
  assert.ok(audit(rows).scorePaths.averageNetPct > 0);
  assert.ok(audit(rows).spotIssue);
  assert.ok(audit([...sample(12), {...sample(1)[0], path:null}]).spotIssue);
  const mixed = sample(12,-1).concat(sample(30,2).map(r=>({...r,volatility:'Quiet'})));
  assert.ok(audit(mixed).scorePaths.withoutBestPct > 0);
  assert.ok(audit(mixed).spotIssue);
  assert.equal(audit(sample(12).map(r=>({...r,scoreBand:1}))).scorePaths.count, 0);
});

test('v6.1 forecasts survive the update without leaking into current performance', async () => {
  let store = null;
  const ledger = createForecastLedger({ getItem:()=>store, setItem:(_,v)=>{store=v;} });
  const asOf = 1700028000;
  const instrument = {venue:'binance',symbol:'BTCUSDT',base:'BTC',quote:'USDT'};
  for (const version of ['adaptive-v6.1', FORECAST_VERSION]) {
    await ledger.record({...instrument, interval:'1h', version, horizon:5, asOf,
      sampleStart:asOf-900*3600, targetCloseAt:asOf+5*3600, originClose:100,
      probabilityUp:0.71, baselineProbabilityUp:0.5, direction:'up'}, asOf+1);
  }
  const rows = ledger.list(instrument, '1h');
  assert.equal(rows.length, 2);
  assert.equal(summarizeForecasts(rows).pending, 1);
  assert.equal(summarizeForecasts(rows, 'adaptive-v6.1').pending, 1);
});
