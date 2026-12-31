import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('hourly job restores persisted snapshots, survives a same-hour retry, and settles once',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'cryptoz-collect-'));
  const oldArg=process.argv[2],oldSummary=process.env.GITHUB_STEP_SUMMARY;
  delete process.env.GITHUB_STEP_SUMMARY;
  process.argv[2]=dir;
  t.after(()=>{
    if(oldArg===undefined)process.argv.splice(2,1);else process.argv[2]=oldArg;
    if(oldSummary!==undefined)process.env.GITHUB_STEP_SUMMARY=oldSummary;
    rmSync(dir,{recursive:true,force:true});
  });
  const hour=3600000;
  let time=500000*hour+20000;
  t.mock.method(Date,'now',()=>time);
  t.mock.method(globalThis,'fetch',async url=>{
    const u=new URL(url),q=u.searchParams;
    if(u.hostname==='data-api.binance.vision'){
      const to=Number(q.get('endTime'))+1;
      return Response.json(Array.from({length:960},(_,i)=>{
        const start=to-(960-i)*hour;
        return [start,100,103,97,100+Math.sin(start/hour),2,start+hour-1];
      }));
    }
    if(u.hostname==='api.exchange.coinbase.com'){
      const to=Date.parse(q.get('end'));
      return Response.json(Array.from({length:240},(_,i)=>{
        const start=to-(i+1)*hour;
        return [start/1000,17,23,20,20+Math.sin(start/hour),5];
      }));
    }
    if(u.hostname==='futures.kraken.com')return Response.json({serverTime:new Date(time).toISOString(),
      tickers:[{symbol:'PF_XBTUSD',markPrice:10,indexPrice:10,relativeFundingRate:0,openInterest:5}]});
    if(u.pathname.endsWith('/ticker'))return Response.json({result:{instrument_name:'BTC-PERPETUAL',timestamp:time,
      funding_8h:0,mark_price:10,index_price:10,open_interest:100}});
    return Response.json({result:{has_more:false,trades:[{instrument_name:'BTC-PERPETUAL',trade_id:'1',
      timestamp:Number(q.get('end_timestamp')),amount:10}]}});
  });
  const read=()=>JSON.parse(readFileSync(join(dir,'latest.json'),'utf8'));
  await import('../server/collect.mjs?run=1');
  const a=read();
  assert.equal(a.records,2);
  assert.equal(a.derivatives.tickers.length,2);
  assert.equal(a.markets[0].comparison.count,0);
  time+=60000;
  await import('../server/collect.mjs?run=2');
  const b=read();
  assert.equal(b.derivativeRecords,1);
  assert.equal(b.records,2);
  assert.deepEqual(a.markets,b.markets);
  time+=5*hour;
  await import('../server/collect.mjs?run=3');
  const c=read();
  assert.equal(c.records,4);
  assert.equal(c.derivativeRecords,2);
  for (const m of c.markets) {
    assert.equal(m.settled,1);
    assert.equal(m.samples,1);
    assert.equal(m.pending,1);
    assert.equal(m.missingHours,4);
    assert.equal(m.comparison.count,1);
  }
});
