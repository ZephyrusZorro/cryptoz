import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createOrderFlowTracker,freshBook} from '../src/order-flow.js';
import {parseOHLCVImport,runOpenBacktest,runParameterSweep,defaultBacktestConfig} from '../src/backtest-engine.js';
import {netSpotReturn,calibratedScore,FORECAST_VERSION} from '../src/adaptive-study.js';
import {summarizeForecasts} from '../src/forecast-ledger.js';

const now=1700000000000;
const key={nextKey:'binance:BTCUSDT'};
const trade=i=>({id:String(i),time:now-60000+i*100,side:i<=380?'sell':'buy',price:100,qty:1});
const tape=Array.from({length:601},(_,i)=>trade(i));
test('the last 220 trades cannot reverse a complete rolling minute',()=>{
 const flow=createOrderFlowTracker();
 flow.ingestBatch(tape.slice(0,150),key);
 for(const t of tape.slice(100)) flow.ingestLive(t,key);
 const r=flow.snapshot(now);
 assert.equal(r.complete,true);
 assert.equal(r.tradeCount,600);
 assert.equal(r.buySharePct,37);
 assert.equal(r.tradesPerMin,600);
 assert.equal(r.verdict.tone,'down');
 assert.equal(r.recent.length,24);
 assert.equal(flow.snapshot(now+13000).ready,false);
 assert.equal(flow.snapshot(now+180000).meta.mode,'idle');
});
test('sequence gaps suppress confidence and can be backfilled',()=>{
 const flow=createOrderFlowTracker();
 flow.ingestBatch(tape.filter(t=>t.id!=='442'),key);
 assert.equal(flow.snapshot(now).complete,false);
 assert.equal(flow.snapshot(now).gap,true);
 flow.ingestBatch([trade(442)],key);
 assert.equal(flow.snapshot(now).complete,true);
 flow.ingestLive(trade(601),{nextKey:'binance:ETHUSDT'});
 assert.equal(flow.snapshot(now+100).tradeCount,1);
 assert.equal(flow.snapshot(now+100).complete,false);
});
test('stale batches, future prints and emergency bounds do not yield a complete window',()=>{
 const flow=createOrderFlowTracker({maxTrades:100});
 flow.ingestBatch(tape,{...key,cache:'stale'});
 assert.equal(flow.snapshot(now).ready,false);
 flow.ingestLive(trade(601),key);
 assert.equal(flow.snapshot(now).ready,false);
 flow.ingestBatch(tape,key);
 assert.equal(flow.snapshot(now).complete,false);
});
test('stale, unsorted or crossed books expire',()=>{
 const good={cache:'live',fetchedAt:new Date(now).toISOString(),data:{bids:[[100,2],[99,1]],asks:[[101,3]]}};
 assert.equal(freshBook(good,now),good.data);
 assert.equal(freshBook(good,now+6000),null);
 assert.equal(freshBook({...good,cache:'stale'},now),null);
 assert.equal(freshBook({...good,data:{...good.data,asks:[[99,1]]}},now),null);
 assert.equal(freshBook({...good,data:{...good.data,bids:[[99,2],[100,1]]}},now),null);
});
const bars=Array.from({length:300},(_,i)=>({time:1700002800+i*3600,open:100,high:110,low:90,close:100+8*Math.sin(i/8),volume:50}));
test('second, millisecond, microsecond and nanosecond CSV timestamps round trip',()=>{
 for(const zeros of [0,3,6,9]){
  const csv=bars.map(b=>b.time+'0'.repeat(zeros)+','+[b.open,b.high,b.low,b.close,b.volume].join(',')).join('\n');
  assert.deepEqual(parseOHLCVImport(csv),bars);
 }
 const json=bars.map(b=>({...b,time:b.time*1e6}));
 assert.deepEqual(parseOHLCVImport(JSON.stringify(json)),bars);
 assert.throws(()=>parseOHLCVImport(JSON.stringify([...bars,bars[0]])),/duplicate/);
 assert.equal(runOpenBacktest(bars.filter((_,i)=>i!==130)).ready,false);
});
test('later prices cannot select the first sweep winner',()=>{
 const cfg={...defaultBacktestConfig(),splitPct:70,stopLossMode:'pct'};
 const options={path:'stopLossValue',min:1,max:3,step:1,rankBy:'totalReturnPct'};
 const a=runParameterSweep(bars,cfg,options);
 const b=runParameterSweep(bars.map((bar,i)=>i<210?bar:{...bar,close:109}),cfg,options);
 assert.equal(a.ready,true);
 assert.equal(a.folds.length,3);
 assert.equal(a.folds[0].begin,210);
 assert.equal(a.folds[2].end,300);
 assert.equal(a.folds[0].value,b.folds[0].value);
 assert.deepEqual(a.rows.map(r=>r.totalReturnPct),b.rows.map(r=>r.totalReturnPct));
 assert.equal(runParameterSweep(bars,cfg,{...options,rankBy:'oosReturnPct'}).ready,false);
});
test('a small price rise can lose money, and weak calibration evidence leaves probabilities intact',()=>{
 assert.ok(netSpotReturn(100,100.2)<0);
 assert.ok(netSpotReturn(100,100.4)>0);
 assert.equal(calibratedScore({count:60,ups:32,scoreTotal:30},.53),.53);
 assert.ok(calibratedScore({count:60,ups:50,scoreTotal:30},.53)>.53);
});
test('settled scores compare against the benchmark selected at issue',()=>{
 const row={asOf:1,targetCloseAt:2,issuedAt:1,version:FORECAST_VERSION,originClose:100,outcome:{close:101},direction:'up',probabilityUp:.65,baselineProbabilityUp:.4,benchmarkProbabilityUp:.5};
 assert.equal(summarizeForecasts([row]).baselineBrier,.25);
});
