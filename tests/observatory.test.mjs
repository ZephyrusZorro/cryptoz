import assert from 'node:assert/strict';
import test from 'node:test';
import { openStore, MARKETS, scoreSeries, issue } from '../server/forecast-store.mjs';
import { candles, liquidationWindow, ticker, withChanges } from '../server/market-sources.mjs';
import { FORECAST_VERSION } from '../src/adaptive-study.js';

const market = MARKETS[0], h = 3600, end = h*500000;
const row = (offset=0) => ({venue:market.venue,symbol:market.symbol,interval:'1h',version:FORECAST_VERSION,
  asOf:end+offset*h,issuedAt:end+offset*h+50,originClose:10,targetCloseAt:end+(offset+5)*h,horizon:5,
  probabilityUp:.6,baselineProbabilityUp:.5,benchmarkProbabilityUp:.52,shadowProbabilityUp:.55,direction:'wait'});
const bar = (t,c=11) => ({time:t-h,open:c,close:c,high:c+1,low:c-1,volume:5});
test('retries cannot replace forecasts, regrade outcomes or create retroactive forecasts',()=>{
  const store = openStore();
  assert.equal(store.record(row()),true);
  assert.equal(store.record({...row(),probabilityUp:.2}),false);
  assert.throws(()=>store.record({...row(),issuedAt:end+h}));
  assert.throws(()=>store.record({...row(),targetClose:12,settledAt:end+6*h}));
  assert.equal(store.rows()[0].probabilityUp,.6);
  const target = end+5*h, last = bar(target);
  assert.equal(store.settle(market,[last],target-1),0);
  assert.equal(store.settle(MARKETS[1],[last],target),0);
  assert.equal(store.settle(market,[bar(target+h)],target+h),0);
  assert.equal(store.settle(market,[last,bar(target,12)],target),0);
  assert.equal(store.settle(market,[last],target),1);
  const data = store.dump();
  store.close();
  const restored = openStore(data);
  assert.equal(restored.settle(market,[bar(target,9)],target+h),0);
  assert.equal(restored.rows()[0].targetClose,11);
  assert.throws(()=>openStore(data+data));
  assert.throws(()=>openStore(data+'{}'));
  restored.close();
});

test('scoring selects disjoint windows before labels and excludes wait from calls',()=>{
  const store = openStore();
  for (let i=0;i<6;i++) store.record({...row(i),direction:i===5?'up':'wait'});
  store.settle(market,[bar(end+6*h),bar(end+10*h)],end+10*h);
  const report = scoreSeries(store.rows(),market,end+10*h);
  assert.equal(report.settled,2);
  assert.equal(report.samples,1);
  assert.equal(report.overdue,4);
  assert.equal(report.correct,1);
  assert.equal(report.calls,1);
  assert.ok(Math.abs(report.brier-.16)<1e-10);
  assert.equal(scoreSeries(store.rows(),MARKETS[1],end+10*h).total,0);
  store.close();
});

test('server issues from the latest 960 consecutive confirmed candles only',()=>{
  const bars = Array.from({length:960},(_,i)=>bar(end-(959-i)*h,100+Math.sin(i/7)+i*.001));
  assert.equal(issue(market,bars.slice(1),end),null);
  assert.equal(issue(market,bars,end+h),null);
  assert.equal(issue(market,[...bars,bar(end,45)],end),null);
  const r = issue(market,[...bars,bar(end+h,1000)],end+100);
  assert.equal(r.asOf,end);
  assert.equal(r.originClose,bars.at(-1).close);
  assert.equal(r.version,FORECAST_VERSION);
});

test('Coinbase pages exclude open candles and overlapping response boundaries',async()=>{
  let calls=0;
  const out = await candles(MARKETS[1],end,async url=>{
    calls++;
    const to = Date.parse(new URL(url).searchParams.get('end'))/1000;
    return Array.from({length:242},(_,i)=>[to-i*h,1,4,2,3,10]);
  });
  assert.equal(calls,4);
  assert.equal(out.length,960);
  assert.equal(new Set(out.map(x=>x.time)).size,960);
  assert.equal(out[0].time,end-h);
  await assert.rejects(()=>candles(market,end,async()=>[[1,1,1,1,1,1,1]]));
});

const time=end*1000;
const quote = {instrument_name:'BTC-PERPETUAL',timestamp:time,mark_price:100,index_price:99,open_interest:200,funding_8h:-.0002};
test('perpetuals use dated same-contract references and stale feeds cannot signal',()=>{
  const current=ticker('deribit',{result:quote},time);
  assert.equal(current.fundingPct,-.02);
  assert.equal(ticker('deribit',{result:quote},time+301000),null);
  assert.equal(ticker('deribit',{result:{...quote,instrument_name:'BTC-USD'}},time),null);
  const past={...current,time:time-86400000,oiUsd:100};
  assert.equal(withChanges([current],[{tickers:[past]}])[0].oiChange24hPct,100);
  for(const wrong of [{...past,venue:'kraken'},{...past,time:time-12*h*1000}])
    assert.equal(withChanges([current],[{tickers:[wrong]}])[0].oiChange24hPct,null);
});

test('liquidations deduplicate dual-sided fills and mark incomplete coverage',async()=>{
  const a={instrument_name:'BTC-PERPETUAL',trade_id:'1',timestamp:time-1,liquidation:'MT',amount:70};
  const get=async url=>{
    const q=new URL(url).searchParams;
    return {result:{has_more:Number(q.get('end_timestamp'))-Number(q.get('start_timestamp'))>1800000,
      trades:Number(q.get('end_timestamp'))===time-1?[a]:[]}};
  };
  const result=await liquidationWindow(time,get);
  assert.equal(result.count,1);
  assert.equal(result.usd,70);
  assert.equal(result.complete,true);
  assert.equal((await liquidationWindow(time,get,1)).complete,false);
  assert.equal(await liquidationWindow(time,async()=>({result:{trades:[],has_more:false}})),null);
  await assert.rejects(()=>liquidationWindow(time,async()=>({result:{trades:[a,{...a,amount:1}],has_more:false}})));
});

test('a higher target can still lose after a delayed entry and two-sided costs',()=>{
  const store=openStore();
  store.record(row());
  store.record({...row(1),direction:'up',issuedAt:end+2*h-25});
  store.record({...row(2),direction:'up'});
  const bars=[bar(end+3*h,9),bar(end+4*h,11),bar(end+6*h,11.01),bar(end+7*h,13)];
  store.settle(market,bars,end+7*h);
  const settled=store.rows()[1];
  assert.equal(settled.paper.entryAt,end+3*h);
  assert.equal(settled.paper.entry,11);
  assert.ok(settled.paper.netPct < 0);
  const a=scoreSeries(store.rows(),market,end+7*h).upside;
  assert.equal(a.count,1);
  assert.equal(a.higher,1);
  assert.equal(a.measured,1);
  assert.equal(a.profitable,0);
  assert.ok(a.meanNetPct < 0);
  const retry=openStore(store.dump());
  assert.deepEqual(retry.rows(),store.rows());
  retry.close();
  store.close();
});

test('missing entry candle leaves a scored direction without simulated profit',()=>{
  const store=openStore();
  store.record({...row(),direction:'up'});
  store.settle(market,[bar(end+5*h)],end+5*h);
  const a=scoreSeries(store.rows(),market,end+5*h).upside;
  assert.equal(a.count,1);
  assert.equal(a.measured,0);
  assert.equal(a.meanNetPct,null);
  store.close();
});
