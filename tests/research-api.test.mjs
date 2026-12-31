import test from 'node:test';
import assert from 'node:assert/strict';
import { createGateway } from '../server/gateway.js';

const asOf=500000*3600;
const report={schema:1,generatedAt:asOf+35,asOf,derivatives:{asOf},markets:[{},{}]};
const request=(suffix='',method='GET')=>new Request('https://localhost/api/observatory'+suffix,{method});

test('public study endpoint is read-only, fixed-source and independently cached',async()=>{
  let n=0;
  const gateway=createGateway({now:()=>1000*(asOf+40),fetcher:async url=>{
    n++;
    assert.equal(url,'https://raw.githubusercontent.com/ZephyrusZorro/cryptoz/forecast-data/latest.json');
    return Response.json(report);
  }});
  assert.equal((await gateway(request('?symbol=ETH'))).status,400);
  assert.equal((await gateway(request('','POST'))).status,405);
  assert.equal(n,0);
  assert.deepEqual((await (await gateway(request())).json()).data,report);
  assert.equal((await (await gateway(request())).json()).cache,'fresh');
  assert.equal(n,1);
});

test('research endpoint rejects a future-dated snapshot',async()=>{
  const gateway=createGateway({now:()=>asOf*1000,fetcher:async()=>Response.json(report)});
  assert.equal((await gateway(request())).status,502);
});
