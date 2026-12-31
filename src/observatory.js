const money = n => Number.isFinite(n) ? new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',
  notation:'compact',maximumFractionDigits:2}).format(n) : 'unavailable';
const probability = n => Number.isFinite(n) && n>=0 && n<=1 ? (100*n).toFixed(1)+'%' : 'unavailable';
const pct = n => Number.isFinite(n) ? n.toFixed(4)+'%' : 'unavailable';
const score = n => Number.isFinite(n) ? n.toFixed(5) : 'pending';
const utc = ms => new Date(ms).toISOString().slice(0,16).replace('T',' ')+' UTC';

export function researchLines(report,now=Date.now()) {
  if (report?.schema!==1 || !Number.isSafeInteger(report.generatedAt) || report.generatedAt*1000>now+30000
    || !Number.isSafeInteger(report.asOf) || report.asOf%3600 || !Array.isArray(report.markets))
    throw Error('Invalid snapshot');
  const stale = now-report.asOf*1000>=7200000;
  const lines=[(stale?'Delayed · ':'')+'Hourly BTC reference · collected '+utc(report.generatedAt*1000),
    'This server study uses 1h spot candles and a five-hour horizon. It runs independently of your selected chart and browser journal.'];
  for (const m of report.markets) {
    const label = m.venue==='coinbase'?'Coinbase BTC/USD':'Binance BTC/USDT';
    const r=m.latest;
    if (!r || r.asOf!==report.asOf || stale) {
      const gap=m.coverage;
      lines.push(label+' · No current estimate'+(!stale && gap?.latestGap ?
        ' · '+gap.valid+' of '+gap.expected+' hourly candles validated. Latest gap starts '+utc(gap.latestGap*1000)+'.' : ''));
    }
    else {
      const model=r.candidate;
      const detail=model?' · '+model.regime+' regime · experimental '+probability(model.probabilityUp):'';
      lines.push(label+' · close at '+utc(r.asOf*1000)+' · issued '+utc(r.issuedAt*1000));
      lines.push(probability(r.probabilityUp)+' estimated chance of closing above '+r.originClose+' '+(m.venue==='coinbase'?'USD':'USDT')+
        ' at '+utc(r.targetCloseAt*1000)+detail+'. Research only.');
    }
    if (!m.total) continue;
    lines.push(m.symbol+' · '+m.total+' issued · '+m.settled+' settled · '+m.pending+' pending · '+m.overdue+' overdue · '+m.missingHours+' missed hours');
    if (m.samples) lines.push(m.samples+' non-overlapping outcomes · Brier '+score(m.brier)+' · benchmark '+score(m.baseline)+
      ' · shrinkage '+score(m.shadow)+' · '+m.correct+' of '+m.calls+' directional calls correct');
    if (m.upside?.count) {
      const a=m.upside;
      lines.push('Independent upward calls · '+a.higher+' of '+a.count+' closed higher. '+
        (a.measured ? a.profitable+' of '+a.measured+' simulated entries gained after costs · mean '+pct(a.meanNetPct)+'.' :
          'No verified entry prices yet.'));
      if (a.measured) lines.push('Paper entry at the first hourly open at least two minutes after issue. Exit at the target close. Each side includes '+
        a.feeBps+' bp fees and '+a.slipBps+' bp slippage.');
    }
    const c=m.comparison;
    if (c) lines.push('Matched outcomes '+c.count+' · current '+score(c.incumbent)+' · multi-timeframe '+score(c.challenger)+
      ' · '+(c.state==='review'?'ready for review':c.state==='collecting'?'collecting evidence':'experimental')+(c.drift?' · recent performance weakened':''));
  }
  lines.push('Lower Brier scores are better. An even-chance forecast scores 0.25. Experimental estimates cannot trigger a trade signal.');
  const d=report.derivatives;
  if (stale || d?.asOf!==report.asOf) return [...lines,'Current perpetual data unavailable.'];
  for (const t of d.tickers) {
    if (now-t.time>7200000 || t.time>now+30000) continue;
    lines.push((t.venue==='deribit'?'Deribit ':'Kraken ')+t.contract+' · '+utc(t.time)+' · '+t.fundingHours+'h funding '+pct(t.fundingPct)+
      ' · basis '+pct(t.basisPct)+' · open interest '+money(t.oiUsd)+
      (Number.isFinite(t.oiChange24hPct)?' · 24h change '+pct(t.oiChange24hPct):' · 24h reference pending'));
  }
  if (!d.tickers.length) lines.push('Funding and open interest unavailable.');
  const x=d.liquidations;
  lines.push(x && x.end===report.asOf*1000 && x.start===x.end-3600000 ?
    'Deribit BTC-PERPETUAL · hour ending '+utc(x.end)+' · '+(x.complete?'':'partial coverage · at least ')+
      x.count+' liquidation trades ('+money(x.usd)+') observed across '+x.observed+' published trades.'
    : 'Deribit liquidation coverage unavailable.');
  return lines;
}

export function bindObservatory(host) {
  if (!host) return;
  const box=host.querySelector('[data-research]');
  let timer,active;
  function render(lines) {
    box.replaceChildren(...lines.map(text=>{
      const p=document.createElement('p');
      p.className='data-note';
      p.textContent=text;
      return p;
    }));
  }
  function stop() { clearTimeout(timer); active?.abort(); active=null; }
  async function refresh() {
    stop();
    if (!host.open || !host.isConnected) return;
    const task=active=new AbortController();
    const timeout=setTimeout(()=>task.abort(),9000);
    try {
      const response=await fetch('/api/observatory',{signal:task.signal,cache:'no-store'});
      if (!response.ok) throw Error('Unavailable');
      const snapshot=await response.json();
      if (active===task) render(researchLines(snapshot.data));
    } catch {
      if (active===task) render(['Server study unavailable. Your local forecast still works.']);
    } finally {
      clearTimeout(timeout);
      if (active===task && host.open && host.isConnected) timer=setTimeout(refresh,300000);
    }
  }
  host.addEventListener('toggle',refresh);
  return ()=>{stop();host.removeEventListener('toggle',refresh);};
}
