// node tests/replay-regime.mjs <chronological hourly Binance spot csvs...>
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {parseOHLCVImport} from '../src/backtest-engine.js';
import {fitRegime,CANDIDATE} from '../server/regime-model.mjs';

const rows=parseOHLCVImport(process.argv.slice(2).map(f=>readFileSync(f,'utf8').trim()).join('\n'));
assert.ok(rows.length>=965 && rows.every((b,i)=>!i || b.time===rows[i-1].time+3600));
const trials=[];
for(let i=959;i+5<rows.length;i+=5) {
  const m=fitRegime(rows.slice(i-959,i+1));
  const origin=rows[i].time+3600;
  assert.ok(m.trainedThrough<origin && m.fourHourClose<=origin && m.dayClose<=origin);
  const up=Number(rows[i+5].close>rows[i].close);
  trials.push({regime:m.regime,loss:(m.probabilityUp-up)**2,correct:(m.probabilityUp>.5)===Boolean(up)});
}
const summary=a=>({n:a.length,brier:a.reduce((s,r)=>s+r.loss,0)/a.length});
console.log(JSON.stringify({version:CANDIDATE,bars:rows.length,...summary(trials),even:.25,
  byRegime:Object.fromEntries([...new Set(trials.map(x=>x.regime))].map(k=>[k,summary(trials.filter(x=>x.regime===k))]))}));
