export const CANDIDATE = 'mtf-regime-v1';

// Last complete UTC 4h and daily candles. At 03:00 UTC there is no 04:00 close yet.
function features(logs,times,i) {
  const hour = times[i]/3600+1;
  const last4 = i-hour%4, day = i-hour%24;
  const ret = (j,h) => logs[j]-logs[j-h];
  let fast=0,slow=0;
  for (let j=i;j>i-96;j--) {
    const square=ret(j,1)**2;
    if (j>i-24) fast+=square;
    slow+=square;
  }
  const sigma=Math.sqrt(slow/96)||1e-9;
  const impulse=ret(i,1)/sigma;
  const swing=ret(last4,4)/(2*sigma);
  const trend=ret(day,24)/(Math.sqrt(24)*sigma);
  const regime=4*fast>1.6*slow?'volatile'
    : Math.abs(trend)>.7 && trend*swing>0 ? (trend>0?'rising':'falling') : 'range';
  return {regime, vector:[impulse,swing,trend].map(x=>Math.max(-3,Math.min(3,x))),
    fourHourClose:(times[last4]+3600),dayClose:times[day]+3600};
}

// Non-overlapping training labels with a one-hour embargo. Refit on every issuance.
// The global estimate shrinks to 50%, each regime shrinks toward that shared estimate.
export function fitRegime(bars) {
  if (bars.length<600 || bars.some((b,i)=>!Number.isSafeInteger(b.time) || b.time%3600 ||
    !Number.isFinite(b.close) || b.close<=0 || (i && b.time-bars[i-1].time!==3600))) return null;
  const sample=bars.slice(-960), logs=sample.map(b=>Math.log(b.close)), times=sample.map(b=>b.time);
  const i=sample.length-1;
  const query=features(logs,times,i);
  let ups=0,count=0,peers=0,weight=0,weightedUps=0;
  for (let j=i-6;j>=96;j-=5) {
    const x=features(logs,times,j);
    const y=Number(sample[j+5].close>sample[j].close);
    count++;
    ups+=y;
    if (x.regime!==query.regime) continue;
    const distance=x.vector.reduce((s,v,k)=>s+(v-query.vector[k])**2,0);
    const w=Math.exp(-distance/6)*Math.pow(.5,(i-j)/480);
    peers++;
    weight+=w;
    weightedUps+=w*y;
  }
  const prior=(ups+160)/(count+320);
  return {version:CANDIDATE,regime:query.regime,labels:count,peers,
    trainedThrough:times[i-1]+3600,fourHourClose:query.fourHourClose,dayClose:query.dayClose,
    probabilityUp:(weightedUps+80*prior)/(weight+80)};
}
