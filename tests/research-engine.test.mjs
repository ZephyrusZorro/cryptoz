import test from 'node:test';
import assert from 'node:assert/strict';
import { createDepthSync, sweepBps } from '../src/depth-sync.js';
import { fitRegime, CANDIDATE } from '../server/regime-model.mjs';
import { scoreSeries, MARKETS } from '../server/forecast-store.mjs';
import { FORECAST_VERSION } from '../src/adaptive-study.js';
import { researchLines } from '../src/observatory.js';
import { candles, liquidationWindow } from '../server/market-sources.mjs';

const h=3600,end=h*500000,now=end*1000;
const levels=sign=>Array.from({length:30},(_,i)=>[String(100+sign*(i+1)),'2']);
const snapshot=()=>({lastUpdateId:100,bids:levels(-1),asks:levels(1)});
const delta=(U,u,b=[],a=[])=>({e:'depthUpdate',U,u,E:now,s:'BTCUSDT',a,b});

test('depth replay uses absolute sizes, removes zeroes and ignores old or foreign messages',()=>{
  const sync=createDepthSync('BTCUSDT');
  sync.push(delta(92,100),now);
  sync.push(delta(99,103,[['99','0'],['98','4']],[['101','1']]),now);
  const r=sync.seed(snapshot(),now);
  assert.deepEqual(r.bids[0],[98,4]);
  assert.deepEqual(r.asks[0],[101,1]);
  assert.equal(r.bids.length,20);
  assert.equal(sync.push({...delta(104,200),s:'ETHUSDT'},now),null);
  assert.equal(sync.push(delta(101,103),now),null);
  assert.equal(sync.push(delta(104,105),now).sequence,105);
});

test('depth loses sync on gaps, crossed quotes, exhausted sides, invalid quantities and late packets',()=>{
  for(const update of [delta(102,103),delta(101,101,[[101,1]]),delta(101,102,[[99,-1]]),
    delta(101,101,levels(-1).slice(0,11).map(([p])=>[p,0])),{...delta(101,101),E:now-5001}]) {
    const sync=createDepthSync('BTCUSDT');
    sync.seed(snapshot(),now);
    assert.equal(sync.push(update,now).invalid,true);
    assert.equal(sync.waiting,true);
    assert.equal(sync.push(delta(104,105),now),null);
    assert.equal(sync.seed(snapshot(),now),null);
    assert.equal(sync.waiting,true);
  }
});

test('queued old frames cannot refresh a book and an incomplete sweep cannot invent fills',()=>{
  const sync=createDepthSync('BTCUSDT');
  sync.push(delta(101,103),now);
  assert.equal(sync.seed(snapshot(),now+6000),null);
  assert.equal(sync.waiting,true);
  assert.equal(sweepBps([[100,10]]),null);
  assert.equal(sweepBps([[100,100]]),0);
  assert.ok(Math.abs(sweepBps([[100,1],[102,1]],202)-100)<1e-6);
});

test('challenger uses completed UTC frames and embargoes the latest label',()=>{
  const bars=Array.from({length:960},(_,i)=>({time:end+(i-960)*h,close:100+i%7}));
  const model=fitRegime(bars);
  assert.equal(model.fourHourClose,end-end%(4*h));
  assert.equal(model.dayClose,end-end%(24*h));
  assert.equal(model.trainedThrough,end-h);
  assert.equal(model.labels,172);
  assert.ok(model.probabilityUp>0 && model.probabilityUp<1);
  assert.equal(fitRegime(bars.filter((_,i)=>i!==300)),null);
  assert.equal(fitRegime(bars.slice(-599)),null);
});

test('challenger comparison uses matched versions only and flags recent reversal',()=>{
  const rows=Array.from({length:125},(_,i)=>({...MARKETS[0],asOf:end+5*i*h,targetCloseAt:end+5*(i+1)*h,
    issuedAt:end+5*i*h+30,settledAt:end+5*(i+1)*h,originClose:10,targetClose:i<95?12:9,
    version:FORECAST_VERSION,interval:'1h',horizon:5,probabilityUp:.5,shadowProbabilityUp:.5,benchmarkProbabilityUp:.5,
    candidate:{version:i<5?'previous':CANDIDATE,probabilityUp:.7},direction:'wait'}));
  const c=scoreSeries(rows,MARKETS[0],end+1000*h,CANDIDATE).comparison;
  assert.equal(c.count,120);
  assert.equal(c.drift,true);
  assert.equal(c.state,'shadow');
  assert.equal(scoreSeries(rows,MARKETS[0],end+500*h,CANDIDATE).comparison.state,'collecting');
});

test('delayed snapshots hide current probabilities and expired derivative context',()=>{
  const report={schema:1,generatedAt:end+10,asOf:end,markets:[{venue:'binance',latest:{asOf:end,issuedAt:end+10,originClose:1,
    probabilityUp:.5,targetCloseAt:end+5*h}}],derivatives:{asOf:end,tickers:[],liquidations:null}};
  assert.match(researchLines(report,now+30000).join(' '),/50[.]0%/);
  const stale=researchLines(report,now+7200000).join(' ');
  assert.match(stale,/Delayed/);
  assert.doesNotMatch(stale,/50[.]0%/);
  assert.throws(()=>researchLines({...report,generatedAt:end+100},now));
});

test('missing Coinbase hour needs all four same-market quarter hours',async()=>{
  const gap=end-h;
  const fetchPages=async(url,n)=>{
    const q=new URL(url).searchParams;
    const to=Date.parse(q.get('end'))/1000;
    return q.get('granularity')==='900'
      ? Array.from({length:n},(_,i)=>[gap+i*900,1,10,2,i+3,10]).reverse()
      : Array.from({length:240},(_,i)=>[to-(i+1)*h,1,4,2,3,10]).filter(x=>x[0]!==gap);
  };
  assert.equal((await candles(MARKETS[1],end,url=>fetchPages(url,3))).length,959);
  const rows=await candles(MARKETS[1],end,url=>fetchPages(url,4));
  assert.deepEqual(rows.at(-1),{time:gap,low:1,high:10,open:2,close:6,volume:40,source:'4x15m'});
});

test('liquidation pagination repeats the boundary timestamp and counts each distinct trade',async()=>{
  const trade={instrument_name:'BTC-PERPETUAL',timestamp:now-1000,trade_id:'1',amount:5,liquidation:'M'};
  const report=await liquidationWindow(now,async url=>{
    const next=Number(new URL(url).searchParams.get('start_timestamp'))===trade.timestamp;
    return {result:{trades:next?[trade,{...trade,trade_id:'2'}]:[trade],has_more:!next}};
  });
  assert.equal(report.complete,true);
  assert.equal(report.usd,10);
  assert.equal(report.count,2);
});

import { TerminalChart } from '../src/chart.js';
test('real chart pipeline discards invalidated depth and returns to the partial stream',async t=>{
  const saved=globalThis.WebSocket;
  globalThis.WebSocket=class {close(){}};
  const books=[];
  const chart=new TerminalChart({host:{},workspace:{drawings:{}},onBook:x=>books.push(x),onStatus(){}});
  t.after(()=>{chart.dispose();globalThis.WebSocket=saved;});
  t.mock.method(globalThis,'fetch',async()=>Response.json(snapshot()));
  chart.connect(chart.generation);
  const emit=(data,stream='btcusdt@depth@100ms')=>chart.socket.onmessage({data:JSON.stringify({stream,data:{...data,E:Date.now()}})});
  emit(delta(100,103));
  await new Promise(r=>setImmediate(r));
  assert.equal(books.at(-1).data.reconstructed,true);
  emit(delta(108,109));
  assert.equal(books.at(-1),null);
  emit({lastUpdateId:110,bids:[[100,2]],asks:[[101,1]]},'btcusdt@depth20');
  assert.equal(books.at(-1).data.sequence,110);
});

test('the server panel explains the precise gap without borrowing another exchange price',()=>{
  const report={schema:1,generatedAt:end+10,asOf:end,markets:[{venue:'coinbase',latest:null,
    coverage:{expected:960,valid:959,latestGap:end-h}}],derivatives:{asOf:end,tickers:[],liquidations:null}};
  const text=researchLines(report,now+30000).join(' ');
  assert.match(text,/Coinbase BTC.USD .*959 of 960.*Latest gap/);
  assert.doesNotMatch(text,/estimated chance/);
});
