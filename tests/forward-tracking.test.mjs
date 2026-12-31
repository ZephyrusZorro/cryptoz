import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TerminalChart } from '../src/chart.js';
import { FORECAST_VERSION, shadowEstimate, evaluateAdaptiveStudy } from '../src/adaptive-study.js';
import { createForecastLedger, FORECAST_STORAGE_KEY, summarizeForecasts, summarizeObservations } from '../src/forecast-ledger.js';
import { createCloseTracker, freshClose, matchesStudy } from '../src/forward-tracking.js';
import { forecastJournal, forecastPanel } from '../src/decision-views.js';
import { bookObservation, freshBook, normalizeTrade } from '../src/order-flow.js';

const inst = { venue:'binance', symbol:'BTCUSDT', base:'BTC', quote:'USDT' };
const step = 3600, start = 1700028000;
const bar = (time, close = 100) => ({time, open:100, high:110, low:90, close, volume:10});
const storage = () => {
  const map = new Map();
  return { getItem:key=>map.get(key), setItem:(key,value)=>map.set(key,value) };
};
const entry = (i=0, horizon=5) => ({
  ...inst, interval:'1h', horizon, version:FORECAST_VERSION, direction:'wait', originClose:100,
  sampleStart:start+(i-800)*step, asOf:start+i*step, targetCloseAt:start+(i+horizon)*step,
  probabilityUp:0.56, baselineProbabilityUp:0.54, benchmarkId:'even',
  benchmarkProbabilityUp:0.5, shadowProbabilityUp:0.51, issuedAt:start+i*step+2,
});
const settle = (ledger, row, price) => ledger.settle({
  instrument:inst, interval:'1h', bars:[bar(row.targetCloseAt-step,price)],
  closedThrough:row.targetCloseAt, nowSeconds:row.targetCloseAt+1,
});

test('a non-directional estimate is persisted, settled once and kept out of verified calls', async () => {
  const db=storage(), ledger=createForecastLedger(db);
  const row=entry();
  assert.equal((await ledger.record(row,row.issuedAt)).direction, 'wait');
  const reread=createForecastLedger(db);
  assert.equal((await settle(reread,row,109)).settled,1);
  assert.equal((await settle(reread,row,91)).settled,0);
  const rows=ledger.list(inst,'1h'), all=summarizeObservations(rows);
  assert.equal(all.settled,1);
  assert.equal(all.modelBrier,(0.56-1)**2);
  assert.equal(all.baselineBrier,0.25);
  assert.equal(all.shadowBrier,(0.51-1)**2);
  assert.equal(summarizeForecasts(rows).settled,0);
  const html=forecastJournal(rows);
  assert.match(html,/Research only/);
  assert.match(html,/1 estimate · 1 without a signal/);
  assert.doesNotMatch(html,/Flat or lower/);
  assert.match(html,/0.24010/);
});

test('a 48-candle forecast is still present and can settle after 48 more closes', async () => {
  const ledger=createForecastLedger(storage());
  for(let i=0;i<=48;i++){
    const row=entry(i,48);
    assert.ok(await ledger.record(row,row.issuedAt));
  }
  assert.equal((await settle(ledger,entry(0,48),100)).settled,1);
  const rows=ledger.list(inst,'1h');
  assert.equal(rows.length,49);
  const report=summarizeObservations(rows);
  assert.equal(report.settled,1);
  assert.equal(report.overlapping,47);
  assert.equal(report.unresolved,48);
  assert.equal(report.modelBrier,0.56**2);
});

test('overlapping, repeated and older estimates cannot cherry-pick live scores', () => {
  const early=entry();
  const repeat={...early,issuedAt:early.issuedAt+1,probabilityUp:0.86,direction:'up',outcome:{close:109}};
  const inside={...entry(1),direction:'up',probabilityUp:0.74,outcome:{close:109}};
  const next={...entry(5),outcome:{close:97}};
  const old={...entry(20),version:'adaptive-v6.2',outcome:{close:109}};
  const rows=[repeat,next,inside,old,early];
  const all=summarizeObservations(rows);
  assert.equal(all.total,3);
  assert.equal(all.waiting,2);
  assert.equal(all.overlapping,1);
  assert.deepEqual([...all.scored],[next]);
  assert.deepEqual([...all.signals],[inside]);
  assert.equal(summarizeForecasts(rows).correct,1);
});

test('bad observations, stale lock callbacks and oversized storage cannot overwrite the journal', async () => {
  const db=storage(), ledger=createForecastLedger(db);
  const r=entry();
  for(const bad of [{version:'adaptive-v6.2'},{shadowProbabilityUp:-1},{shadowProbabilityUp:null}]){
    assert.equal(await ledger.record({...r,...bad},r.issuedAt),null);
  }
  assert.equal(await ledger.record(r,r.issuedAt,{isCurrent:()=>false}),null);
  const huge=' '.repeat(1500001);
  db.setItem(FORECAST_STORAGE_KEY,huge);
  assert.equal(await ledger.record(r,r.issuedAt),null);
  assert.equal(db.getItem(FORECAST_STORAGE_KEY),huge);
});

test('comparison slope uses earlier resolved outcomes only, never changes sign or amplifies scores', () => {
  const earlier=Array.from({length:25},(_,i)=>({rawProbability:0.62,actualUp:1,targetCloseAt:i+1}));
  const result=shadowEstimate(0.72,earlier,12);
  assert.equal(result.count,12);
  assert.ok(result.probability>0.5 && result.probability<=0.72);
  assert.deepEqual(shadowEstimate(0.72,earlier.slice(0,12),12),result);
  assert.equal(shadowEstimate(0.72,earlier,11).probability,0.5);
  assert.equal(shadowEstimate(0.72,earlier.map(r=>({...r,actualUp:0})),25).probability,0.5);
});

test('a flat live study can be measured while stale, incomplete and truncated studies stay unrecorded', () => {
  const bars=Array.from({length:500},(_,i)=>bar(start+i*step));
  const now=start+500*step;
  const study=extra=>evaluateAdaptiveStudy({bars,interval:'1h',instrument:inst,nowSeconds:now,
    closedThrough:now,singleHorizon:true,...extra});
  const live=study({});
  assert.equal(live.forecast,null);
  assert.equal(live.observation.direction,'wait');
  assert.equal(live.observation.shadowProbabilityUp,live.shadow.probability);
  assert.equal(live.observation.benchmarkId,live.evidence.strongestBaseline.id);
  assert.equal(live.observation.benchmarkId,'historical');
  assert.equal(live.observation.benchmarkProbabilityUp,live.observation.baselineProbabilityUp);
  assert.ok(Number.isFinite(live.evidence.shadowBrier));
  assert.match(forecastPanel(live),/Model comparison/);
  for(const extra of [{stale:true},{incompleteHistory:true},{from:start-step},{nowSeconds:now+step}]){
    assert.equal(study(extra).observation,null);
  }
});

test('auto tracking skips hidden, duplicate, missed, busy and retired closes', () => {
  const track=createCloseTracker();
  const claim=(i,visible=true,busy=false)=>track.claim(start+i*step,{visible,busy});
  assert.equal(claim(0),false);
  track.start();
  assert.equal(claim(0),true);
  assert.equal(claim(0),false);
  assert.equal(claim(1,false),false);
  assert.equal(claim(2,true,true),false);
  assert.equal(claim(2),true);
  assert.equal(claim(1),false);
  track.stop();
  assert.equal(claim(3),false);
});

test('a new candle, price revision, stale feed or archive invalidates an in-flight result', () => {
  const snapshot=[bar(start-step)];
  const chart={instrument:inst,interval:'1h',studyBars:snapshot,completedCutoff:()=>start};
  const result={...entry(),closedCount:1};
  const valid=()=>matchesStudy(chart,result,snapshot,start+2);
  assert.ok(valid());
  assert.equal(freshClose(chart,start+step),null);
  chart.studyBars=[bar(start-2*step),...snapshot];
  assert.ok(valid());
  chart.studyBars=[bar(start-step,104)];
  assert.equal(valid(),false);
  chart.studyBars=[...snapshot,bar(start)];
  assert.equal(valid(),false);
  chart.studyBars=snapshot;
  chart.candleMeta={cache:'stale'};
  assert.equal(valid(),false);
  chart.confirmedStreamBars=new Set([start-step]);
  assert.ok(valid());
  chart.historyAnchor=start;
  assert.equal(valid(),false);
});

test('order book rejects reversed updates and trades must match the active subscription', () => {
  const original=globalThis.WebSocket, books=[], trades=[];
  globalThis.WebSocket=class{close(){}};
  const chart=new TerminalChart({host:{},workspace:{drawings:{}},save(){},onSummary(){},onQuote(){},
    onBook:r=>books.push(r),onTrade:r=>trades.push(r),onStatus(){},onDrawings(){}});
  try{
    chart.instrument=inst;
    chart.connect(chart.generation);
    const emit=(data,stream)=>chart.socket.onmessage({data:JSON.stringify({data,stream})});
    const book={lastUpdateId:5,bids:[[100,2]],asks:[[101,1]]};
    emit(book,'ethusdt@depth20');
    assert.equal(books.length,0);
    for(const lastUpdateId of [5,5,4,6])emit({...book,lastUpdateId},'btcusdt@depth20');
    assert.deepEqual(books.map(b=>b.data.sequence),[5,5,6]);
    const t={e:'aggTrade',s:'BTCUSDT',T:Date.now(),a:91,p:'100',q:'1',m:true};
    for(const change of [{s:'ETHUSDT'},{T:Date.now()-30000},{T:Date.now()+30000},{}]){
      emit({...t,...change},'btcusdt@aggTrade');
    }
    assert.equal(trades.length,1);
    assert.equal(normalizeTrade({...t,p:1e300,q:1e300},'binance'),null);
    assert.equal(freshBook({data:{...book,bids:[[100,1e308]]},fetchedAt:new Date().toISOString()}),null);
  }finally{chart.dispose();globalThis.WebSocket=original;}
});

test('a repeated depth sequence renews freshness without changing the sample count', () => {
  const data={sequence:5,bids:[[100,2]],asks:[[101,1]],smoothedSamples:7,smoothedImbalance:0.15};
  const previous={cache:'live',data,fetchedAt:new Date(10000).toISOString()};
  const next={cache:'live',data:{sequence:5,bids:[[100,2]],asks:[[101,1]]},fetchedAt:new Date(11000).toISOString()};
  const heartbeat=bookObservation(previous,next);
  assert.equal(heartbeat.data,previous.data);
  assert.equal(heartbeat.fetchedAt,next.fetchedAt);
  assert.equal(heartbeat.data.smoothedSamples,7);
  assert.equal(freshBook(heartbeat,15700),previous.data);
  assert.equal(bookObservation(previous,{...next,data:{...next.data,bids:[[100,4]]}}),previous);
  assert.equal(bookObservation(heartbeat,previous),heartbeat);
  const changed={...next,data:{...next.data,sequence:6}};
  assert.equal(bookObservation(previous,changed),changed);
});
