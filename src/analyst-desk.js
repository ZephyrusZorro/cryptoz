import { ago, esc, icon, num, pct, tone } from './ui.js';
import { displayPrice, moneyMarkup } from './currency.js';
import { ANALYST_ASSETS, getAnalystResearch } from './analyst-research.js';

export function computeCandleMetrics(bars) {
  const valid = (Array.isArray(bars) ? bars : []).filter(b => b && Number.isFinite(b.close) && b.close > 0 && Number.isFinite(b.high) && Number.isFinite(b.low));
  if (valid.length < 7) return null;
  const recent90 = valid.slice(-90);
  const last = recent90.at(-1);
  const first90 = recent90[0];
  const high90 = Math.max(...recent90.map(b => b.high));
  const low90 = Math.min(...recent90.map(b => b.low));
  const rangeSpan = high90 - low90;
  const rangePosPct = rangeSpan > 0 ? Math.round(((last.close - low90) / rangeSpan) * 100) : 50;
  const drawdownFromHighPct = high90 > 0 ? ((last.close / high90) - 1) * 100 : 0;
  const return90dPct = first90.close > 0 ? ((last.close / first90.close) - 1) * 100 : null;
  const idx30 = Math.max(0, recent90.length - 31);
  const return30dPct = recent90[idx30]?.close > 0 ? ((last.close / recent90[idx30].close) - 1) * 100 : null;

  const sma50Slice = valid.slice(-50);
  const sma50 = sma50Slice.length >= 20 ? sma50Slice.reduce((s, b) => s + b.close, 0) / sma50Slice.length : null;
  const vsSma50Pct = sma50 > 0 ? ((last.close / sma50) - 1) * 100 : null;

  // 30-day annualized realized volatility from daily log returns
  const volSlice = recent90.slice(-31);
  const logRets = [];
  for (let i = 1; i < volSlice.length; i++) {
    if (volSlice[i - 1].close > 0 && volSlice[i].close > 0) {
      logRets.push(Math.log(volSlice[i].close / volSlice[i - 1].close));
    }
  }
  let annVol30dPct = null;
  if (logRets.length >= 7) {
    const mean = logRets.reduce((s, r) => s + r, 0) / logRets.length;
    const variance = logRets.reduce((s, r) => s + (r - mean) ** 2, 0) / (logRets.length - 1);
    annVol30dPct = Math.sqrt(variance) * Math.sqrt(365) * 100;
  }

  const regime = vsSma50Pct === null
    ? { label: 'Insufficient history', tone: 'neutral' }
    : vsSma50Pct >= 3 ? { label: 'Above 50D trend', tone: 'positive' }
    : vsSma50Pct <= -3 ? { label: 'Below 50D trend', tone: 'negative' }
    : { label: 'Near 50D pivot', tone: 'neutral' };

  return {
    bars: recent90,
    days: recent90.length,
    latestClose: last.close,
    high90,
    low90,
    rangePosPct,
    drawdownFromHighPct,
    return30dPct,
    return90dPct,
    sma50,
    vsSma50Pct,
    annVol30dPct,
    regime,
    startTime: first90.time,
    endTime: last.time,
  };
}

export function renderAnalystChartCard(metrics, { symbol = '', quote = 'USDT', loading = false, error = '' } = {}) {
  if (loading) {
    return `<section class="panel analyst-visual-card era-surface">
      <div class="analyst-vis-head"><div><h3>90-day market structure &amp; trend</h3><small>Loading live exchange daily candles…</small></div></div>
      <div class="analyst-chart-skeleton"><span class="loader"></span> Fetching ${esc(symbol || 'asset')} daily market history…</div>
    </section>`;
  }
  if (!metrics) {
    return `<section class="panel analyst-visual-card era-surface">
      <div class="analyst-vis-head"><div><h3>90-day market structure &amp; trend</h3><small>${esc(error || 'No connected Binance/Coinbase spot pair for historical candle analytics.')}</small></div></div>
    </section>`;
  }

  const { bars, high90, low90, sma50, latestClose, drawdownFromHighPct, return30dPct, return90dPct, annVol30dPct, rangePosPct, regime, startTime, endTime } = metrics;
  const w = 480, h = 138, padL = 8, padR = 76, padT = 14, padB = 22;
  const plotW = w - padL - padR, plotH = h - padT - padB;
  const allVals = [...bars.map(b => b.close), ...(Number.isFinite(sma50) ? [sma50] : [])];
  const minV = Math.min(...allVals, low90), maxV = Math.max(...allVals, high90);
  const span = Math.max(maxV - minV, latestClose * 0.01, 1e-9);
  const xOf = i => padL + (i / Math.max(1, bars.length - 1)) * plotW;
  const yOf = v => padT + (1 - (v - minV) / span) * plotH;

  const line = bars.map((b, i) => `${i === 0 ? 'M' : 'L'}${xOf(i).toFixed(1)},${yOf(b.close).toFixed(1)}`).join(' ');
  const area = `${line} L${xOf(bars.length - 1).toFixed(1)},${(h - padB).toFixed(1)} L${padL},${(h - padB).toFixed(1)} Z`;
  const lastX = xOf(bars.length - 1), lastY = yOf(latestClose);
  const smaY = Number.isFinite(sma50) ? yOf(sma50) : null;
  const strokeCol = return90dPct >= 0 ? 'var(--positive)' : 'var(--negative)';
  const fmt = v => displayPrice(v, quote);
  const fmtDate = t => new Date(t * 1000).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });

  return `<section class="panel analyst-visual-card era-surface">
    <div class="analyst-vis-head">
      <div><h3>${metrics.days}-day realized price &amp; volatility</h3><small>Observed spot candles · ${esc(fmtDate(startTime))} – ${esc(fmtDate(endTime))} UTC</small></div>
      <span class="analyst-pill ${regime.tone === 'positive' ? 'analyst-pill-positive' : regime.tone === 'negative' ? 'analyst-pill-warn' : 'analyst-pill-neutral'}">${esc(regime.label)}</span>
    </div>
    <svg viewBox="0 0 ${w} ${h}" class="analyst-price-svg" role="img" aria-label="${esc(symbol)} ${metrics.days}-day price trajectory">
      <line x1="${padL}" y1="${yOf(high90).toFixed(1)}" x2="${(padL + plotW).toFixed(1)}" y2="${yOf(high90).toFixed(1)}" stroke="currentColor" stroke-opacity="0.14" stroke-dasharray="3 3"/>
      <line x1="${padL}" y1="${yOf(low90).toFixed(1)}" x2="${(padL + plotW).toFixed(1)}" y2="${yOf(low90).toFixed(1)}" stroke="currentColor" stroke-opacity="0.14" stroke-dasharray="3 3"/>
      ${smaY !== null ? `<line x1="${padL}" y1="${smaY.toFixed(1)}" x2="${(padL + plotW).toFixed(1)}" y2="${smaY.toFixed(1)}" stroke="var(--gold)" stroke-opacity="0.65" stroke-width="1.2" stroke-dasharray="5 3"/>` : ''}
      <path d="${area}" fill="${strokeCol}" fill-opacity="0.12"/>
      <path d="${line}" fill="none" stroke="${strokeCol}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
      <circle cx="${lastX.toFixed(1)}" cy="${lastY.toFixed(1)}" r="3.6" fill="${strokeCol}"/>
      <text x="${(padL + plotW + 6).toFixed(1)}" y="${(yOf(high90) + 3).toFixed(1)}" fill="currentColor" fill-opacity="0.6" font-size="9">Hi ${esc(fmt(high90))}</text>
      ${smaY !== null ? `<text x="${(padL + plotW + 6).toFixed(1)}" y="${Math.max(padT + 12, Math.min(h - padB - 10, smaY + 3)).toFixed(1)}" fill="var(--gold)" font-size="9">50D ${esc(fmt(sma50))}</text>` : ''}
      <text x="${(padL + plotW + 6).toFixed(1)}" y="${(yOf(low90) + 3).toFixed(1)}" fill="currentColor" fill-opacity="0.6" font-size="9">Lo ${esc(fmt(low90))}</text>
      <text x="${padL}" y="${h - 5}" fill="currentColor" fill-opacity="0.55" font-size="9">${esc(fmtDate(startTime))}</text>
      <text x="${(padL + plotW).toFixed(1)}" y="${h - 5}" fill="currentColor" fill-opacity="0.7" font-size="9" text-anchor="end">Now · ${esc(fmt(latestClose))}</text>
    </svg>
    <dl class="analyst-quant-strip">
      <div><dt>30d return</dt><dd class="${tone(return30dPct)}">${pct(return30dPct)}</dd></div>
      <div><dt>${metrics.days}d drawdown</dt><dd class="${tone(drawdownFromHighPct)}">${pct(drawdownFromHighPct)}</dd></div>
      <div><dt>30d ann. vol</dt><dd>${Number.isFinite(annVol30dPct) ? num(annVol30dPct, 1) + '%' : '—'}</dd></div>
      <div><dt>${metrics.days}d range pos</dt><dd>${rangePosPct}%</dd></div>
    </dl>
  </section>`;
}

export function renderScenarioLadder(spot, views) {
  const datedTargets = (Array.isArray(views) ? views : []).filter(v => Number.isFinite(v.targetUsd) && v.targetUsd > 0);
  if (!datedTargets.length || !(spot > 0)) return '';

  const values = [spot, ...datedTargets.map(v => v.targetUsd)];
  const minVal = Math.min(...values) * 0.9;
  const maxVal = Math.max(...values) * 1.08;
  const span = Math.max(maxVal - minVal, spot * 0.1, 1);
  const posPct = v => Math.max(2, Math.min(98, ((v - minVal) / span) * 100));
  const spotPos = posPct(spot);

  const rows = datedTargets.map(v => {
    const gap = ((v.targetUsd / spot) - 1) * 100;
    const targetPos = posPct(v.targetUsd);
    const barLeft = Math.min(spotPos, targetPos);
    const barW = Math.max(1.5, Math.abs(targetPos - spotPos));
    return `<div class="scenario-ladder-row">
      <div class="scenario-ladder-meta"><strong>${esc(v.publisher)}</strong><span>${esc(v.period || v.type)}</span></div>
      <div class="scenario-ladder-track" aria-label="${esc(v.publisher)} scenario ${esc(displayPrice(v.targetUsd, 'USD'))}">
        <span class="ladder-spot-line" style="left:${spotPos.toFixed(1)}%" title="Live spot"></span>
        <span class="ladder-bridge ${gap >= 0 ? 'up' : 'down'}" style="left:${barLeft.toFixed(1)}%;width:${barW.toFixed(1)}%"></span>
        <span class="ladder-dot ${gap >= 0 ? 'up' : 'down'}" style="left:${targetPos.toFixed(1)}%"></span>
      </div>
      <div class="scenario-ladder-val"><strong>${moneyMarkup(v.targetUsd, 'USD')}</strong><small class="${tone(gap)}">${pct(gap)}</small></div>
    </div>`;
  }).join('');

  return `<div class="scenario-ladder-box">
    <div class="scenario-ladder-head"><strong>Published valuation scenarios vs. live spot (${moneyMarkup(spot, 'USD')})</strong><small>Plotted individually — never averaged across mismatched assumptions</small></div>
    ${rows}
  </div>`;
}

export function renderStanceAndSynthesis(analysis, spot = null) {
  const views = analysis.views ?? [];
  if (!views.length) return '';

  const total = views.length;
  let constructive = 0, neutral = 0, cautious = 0;
  for (const v of views) {
    if (/Cautious/i.test(v.stance)) cautious++;
    else if (/Neutral/i.test(v.stance)) neutral++;
    else constructive++;
  }
  const cPct = Math.round((constructive / total) * 100);
  const nPct = Math.round((neutral / total) * 100);
  const wPct = Math.max(0, 100 - cPct - nPct);

  const activeDated = views.filter(v => v.periodEnd && !v.periodEnded).length;
  const endedDated = views.filter(v => v.periodEnded).length;
  const frameworks = total - activeDated - endedDated;

  const uniqueDrivers = [];
  const uniqueRisks = [];
  const seenD = new Set(), seenR = new Set();
  for (const v of views) {
    for (const d of v.drivers ?? []) {
      const k = d.toLowerCase();
      if (!seenD.has(k) && uniqueDrivers.length < 5) { seenD.add(k); uniqueDrivers.push({ text: d, pub: v.publisher }); }
    }
    for (const r of v.keyRisks ?? []) {
      const k = r.toLowerCase();
      if (!seenR.has(k) && uniqueRisks.length < 5) { seenR.add(k); uniqueRisks.push({ text: r, pub: v.publisher }); }
    }
  }

  return `<section class="panel analyst-visual-card era-surface">
    <div class="analyst-vis-head">
      <div><h3>Institutional stance &amp; horizon mix</h3><small>${total} verified ${total === 1 ? 'publication' : 'publications'} across ${analysis.summary.publishers.length} ${analysis.summary.publishers.length === 1 ? 'firm' : 'firms'}</small></div>
      <div class="analyst-horizon-tags">
        ${activeDated ? `<span class="analyst-pill analyst-pill-positive">${activeDated} active outlook${activeDated > 1 ? 's' : ''}</span>` : ''}
        ${frameworks ? `<span class="analyst-pill">${frameworks} framework${frameworks > 1 ? 's' : ''}</span>` : ''}
        ${endedDated ? `<span class="analyst-pill analyst-pill-neutral">${endedDated} horizon ended</span>` : ''}
      </div>
    </div>
    <div class="stance-bar-wrap" aria-label="Institutional stance breakdown">
      <div class="stance-bar-labels">
        <span class="positive">Constructive ${constructive} (${cPct}%)</span>
        <span>Neutral ${neutral} (${nPct}%)</span>
        <span class="negative">Cautious ${cautious} (${wPct}%)</span>
      </div>
      <div class="stance-bar-track">
        ${cPct ? `<span class="stance-up" style="width:${cPct}%"></span>` : ''}
        ${nPct ? `<span class="stance-mid" style="width:${nPct}%"></span>` : ''}
        ${wPct ? `<span class="stance-down" style="width:${wPct}%"></span>` : ''}
      </div>
    </div>
    ${renderScenarioLadder(spot, views)}
    <div class="analyst-debate-grid">
      <div>
        <h4>Bullish thesis drivers</h4>
        <ul>${uniqueDrivers.map(x => `<li>${esc(x.text)} <small>(${esc(x.pub)})</small></li>`).join('') || '<li>No stated drivers listed.</li>'}</ul>
      </div>
      <div>
        <h4>Stated risks &amp; invalidations</h4>
        <ul>${uniqueRisks.map(x => `<li>${esc(x.text)} <small>(${esc(x.pub)})</small></li>`).join('') || '<li>No stated risks listed.</li>'}</ul>
      </div>
    </div>
  </section>`;
}

export function filterAssetNews(newsItems, asset) {
  if (!Array.isArray(newsItems) || !newsItems.length || !asset) return [];
  const sym = (asset.symbol || '').trim();
  const baseName = (asset.name || '').split('/')[0].trim();
  const tokens = [sym, baseName].filter(t => t.length >= 2);
  if (sym === 'ETH') tokens.push('Ether');
  if (sym === 'FET') tokens.push('Fetch.ai', 'ASI');
  if (!tokens.length) return [];
  const escaped = tokens.map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const re = new RegExp(`\\b(${escaped.join('|')})\\b`, 'i');
  return newsItems.filter(item => re.test(item?.title ?? '')).slice(0, 4);
}

export function renderAssetNewsStrip(newsItems, asset) {
  const matched = filterAssetNews(newsItems, asset);
  if (!matched.length) return '';
  return `<section class="panel analyst-news-strip era-surface">
    <div class="analyst-vis-head">
      <div><h3>Live market headlines for ${esc(asset.symbol || asset.name)}</h3><small>Real-time publisher feeds matched to this asset</small></div>
      <a href="#news" class="text-link">All news ${icon('arrow-right')}</a>
    </div>
    <ul class="analyst-news-list">${matched.map(item => `<li>
      <a href="${esc(item.url)}" target="_blank" rel="noopener noreferrer">${esc(item.title)} ${icon('arrow-up-right')}</a>
      <span>${esc(item.source)}${item.publishedAt ? ` · ${esc(ago(item.publishedAt))}` : ''}${item.impactReason ? ` · <em>${esc(item.impactReason)}</em>` : ''}</span>
    </li>`).join('')}</ul>
  </section>`;
}

export function renderCoverageMatrix(markets = [], activeId = '') {
  const byId = new Map((Array.isArray(markets) ? markets : []).map(m => [m.id, m]));
  const rows = ANALYST_ASSETS.map(asset => {
    const q = byId.get(asset.id) ?? null;
    const research = getAnalystResearch(asset);
    const total = research.views.length;
    let up = 0, mid = 0, dn = 0;
    for (const v of research.views) {
      if (/Cautious/i.test(v.stance)) dn++;
      else if (/Neutral/i.test(v.stance)) mid++;
      else up++;
    }
    const turnover = q?.marketCap > 0 && Number.isFinite(q?.volume) && q.volume > 0 ? (q.volume / q.marketCap) * 100 : null;
    const targets = research.views.filter(v => Number.isFinite(v.targetUsd) && v.targetUsd > 0);
    return { asset, q, total, up, mid, dn, turnover, hasTargets: targets.length > 0 };
  });

  return `<section class="panel analyst-matrix-panel era-surface" aria-label="Institutional research coverage matrix">
    <div class="analyst-vis-head">
      <div><h3>Institutional coverage overview (${rows.length} assets)</h3><small>Compare live spot pricing, 7D trend, turnover &amp; research coverage — click any row to inspect</small></div>
    </div>
    <div class="table-scroll"><table class="market-table analyst-matrix-table">
      <thead><tr><th>Asset</th><th>Live price</th><th>24h</th><th>7D</th><th>Market cap</th><th>Turnover</th><th>Stance mix</th><th>Notes</th></tr></thead>
      <tbody>${rows.map(({ asset, q, total, up, mid, dn, turnover, hasTargets }) => `<tr class="${asset.id === activeId ? 'matrix-active' : ''}" data-action="analyst-pick" data-id="${esc(asset.id)}" role="button" tabindex="0">
        <td><strong>${esc(asset.symbol)}</strong> <small class="muted">${esc(asset.name.split('/')[0].trim())}</small></td>
        <td class="mono">${q?.price ? moneyMarkup(q.price, 'USD') : '—'}</td>
        <td class="mono ${tone(q?.change)}">${pct(q?.change)}</td>
        <td class="mono ${tone(q?.change7d)}">${pct(q?.change7d)}</td>
        <td class="mono">${q?.marketCap ? moneyMarkup(q.marketCap, 'USD', 'compact') : '—'}</td>
        <td class="mono">${turnover !== null ? num(turnover, 2) + '%' : '—'}</td>
        <td><div class="mini-stance-bar" title="${up} Constructive · ${mid} Neutral · ${dn} Cautious">${up ? `<span class="stance-up" style="flex:${up}"></span>` : ''}${mid ? `<span class="stance-mid" style="flex:${mid}"></span>` : ''}${dn ? `<span class="stance-down" style="flex:${dn}"></span>` : ''}</div></td>
        <td class="mono">${total}${hasTargets ? ' <small class="target-dot" title="Includes dated valuation scenario">★</small>' : ''}</td>
      </tr>`).join('')}</tbody>
    </table></div>
  </section>`;
}
