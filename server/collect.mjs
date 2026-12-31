import { closedStudyCandles } from '../src/adaptive-study.js';
import { fitRegime, CANDIDATE } from './regime-model.mjs';
// Run with Node 24. The output directory must be a checked out forecast-data tree.
import { readFileSync, writeFileSync, existsSync, appendFileSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { openStore, issue, MARKETS, scoreSeries } from './forecast-store.mjs';
import { candles, derivatives, withChanges } from './market-sources.mjs';

const dir = process.argv[2];
if (!dir) throw Error('Specify an output directory');
for (const file of ['predictions.ndjson','derivatives.ndjson','latest.json','vercel.json']) {
  const path = join(dir,file);
  if (existsSync(path) && !lstatSync(path).isFile()) throw Error('Expected a regular file');
}
const load = file => existsSync(join(dir,file)) ? readFileSync(join(dir,file),'utf8') : '';
const save = (file,text) => writeFileSync(join(dir,file),text);
const text = load('predictions.ndjson');
const store = openStore(text);
const history = load('derivatives.ndjson').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
const last = load('latest.json');
const end = Math.floor(Date.now()/3600000)*3600;
if (last) {
  const check = JSON.parse(last);
  if (check.schema !== 1 || check.records !== store.rows().length || check.derivativeRecords !== history.length
    || check.asOf > end) throw Error('Inconsistent research history');
} else if (existsSync(join(dir,'.git/FETCH_HEAD')) || text || history.length) throw Error('Missing data manifest');

const [spot, perp] = await Promise.all([
  Promise.allSettled(MARKETS.map(m => candles(m,end))),derivatives(end)
]);
let covered = 0;
const coverage = new Map();
for (const [i,market] of MARKETS.entries()) {
  if (spot[i].status === 'rejected') {
    console.warn('::warning::'+market.symbol+' unavailable. '+spot[i].reason.message);
    continue;
  }
  const bars = spot[i].value;
  const present = new Set(closedStudyCandles(bars,'1h',end,end).map(b=>b.time));
  const gaps = Array.from({length:960},(_,i)=>end-(i+1)*3600).filter(t=>!present.has(t));
  coverage.set(market.symbol,{expected:960,valid:960-gaps.length,latestGap:gaps[0] ?? null});
  const repaired = bars.filter(x=>x.source==='4x15m').map(x=>x.time);
  if (repaired.length) console.log('Complete 15m rollups',repaired);
  const settled = store.settle(market,bars,Math.floor(Date.now()/1000));
  const forecast = issue(market,bars,Math.floor(Date.now()/1000),fitRegime);
  if (!forecast) {
    console.warn('::warning::'+market.symbol+' has insufficient continuous closed candles. Received '+bars.length+
      ', missing '+gaps.length+', latest missing hours '+gaps.slice(0,4).map(t=>new Date(t*1000).toISOString()).join(', '));
    continue;
  }
  const issuedAt = Math.floor(Date.now()/1000);
  if (issuedAt >= end+3600) throw Error('Hour changed during collection. Retry on a fresh window.');
  const added = store.record({...forecast,issuedAt,repaired});
  covered++;
  console.info(market.symbol,added ? 'recorded' : 'already recorded',forecast.asOf,'settled',settled);
}
if (!covered && !perp.tickers.length && !perp.liquidations) throw Error('No validated sources');
const previous = history.at(-1);
if (previous?.asOf === end) {
  for (const t of previous.tickers) if (!perp.tickers.some(x => x.venue === t.venue)) perp.tickers.push(t);
  if (previous.liquidations?.complete || !perp.liquidations) perp.liquidations = previous.liquidations;
  history.pop();
}
const derivativesReport = {...perp,tickers:withChanges(perp.tickers,history)};
history.push(perp);
const rows = store.rows();
const now = Math.floor(Date.now()/1000);
if (now >= end+3600) throw Error('Collection crossed the hourly cutoff');
const markets = MARKETS.map(m => ({...scoreSeries(rows,m,now,CANDIDATE),coverage:coverage.get(m.symbol) ?? null}));
for (const m of markets) if (m.overdue || m.comparison.drift)
  console.warn('::warning::'+m.symbol+' review required. '+m.overdue+' overdue. Drift '+m.comparison.drift);
const summary = {schema:1,generatedAt:now,asOf:end,records:rows.length,derivativeRecords:history.length,
  markets,derivatives:derivativesReport};
save('predictions.ndjson',store.dump());
save('derivatives.ndjson',history.map(row => JSON.stringify(row)+'\n').join(''));
save('latest.json',JSON.stringify(summary,null,2)+'\n');
save('vercel.json','{"git":{"deploymentEnabled":false}}\n');
store.close();
const report = ['## BTC hourly research', new Date(end*1000).toISOString(),
  ...markets.map(m => m.symbol+' · '+m.total+' issued · '+m.samples+' independent outcomes · '+m.overdue+' overdue · '+m.missingHours+' missing hours · '+m.comparison.state+(m.comparison.drift?' · drift flagged':'')),
  'Perpetuals · '+(perp.tickers.map(t=>t.venue).join(', ') || 'unavailable'),
  'Deribit liquidation coverage · '+(perp.liquidations?.observed ?? 0)+' published trades · '+(perp.liquidations ? (perp.liquidations.complete ? 'complete' : 'partial') : 'unavailable')
].join('\n\n');
console.log(report);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY,report+'\n');
if (!covered) console.warn('::warning::No fresh spot forecasts. Research only.');
