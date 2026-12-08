import assert from 'node:assert/strict';
import test from 'node:test';
import { createGateway, parseNews, scoreNewsImpact } from '../server/gateway.js';
import { newsWindow } from '../src/news-window.js';
import { renderNewsCards } from '../src/news-view.js';
import { buildKpiIntelligence } from '../src/market-intel.js';
import { resolveCoinColors } from '../src/comparison.js';
import { buildStudyPov } from '../src/study-pov.js';
import { computeOrderBookImbalance } from '../src/live-reading-engine.js';
import { renderInsightsDesk } from '../src/insights-desk.js';
import { refreshPage } from '../src/page-refresh.js';
import { axisPriceFormat, currency } from '../src/currency.js';
import { drawingValid } from '../src/preferences.js';
import { analyzeTradeFlow, createOrderFlowTracker, normalizeTrade, summarizeBookWalls } from '../src/order-flow.js';
import { computeCandleMetrics, filterAssetNews, renderCoverageMatrix } from '../src/analyst-desk.js';
import { analystPanel } from '../src/decision-views.js';

const DAY = 86400;
const startDay = 1_760_000_000 - (1_760_000_000 % DAY);
const instrument = { venue: 'binance', symbol: 'BTCUSDT', base: 'BTC', quote: 'USDT' };

test('Stage 1: News digests score Week/Month/Year impact cleanly, extract Google News publisher, and reject invalid windows', async () => {
  const now = Date.parse('2026-11-28T12:00:00Z');
  const monthItem = {
    title: 'BlackRock Bitcoin ETF inflows hit monthly record as Fed signals rate cut',
    source: 'Reuters',
    publishedAt: '2026-11-05T10:00:00Z',
  };
  const scoredMonth = scoreNewsImpact(monthItem, now, { window: 'month' });
  assert.equal(scoredMonth.impact, 'high');
  assert.equal(scoredMonth.tier, 'institutional');
  assert.ok(scoredMonth.priority > 60);

  const gXml = `<rss><channel><item>
    <title>OCC Issues Final Rule for GENIUS Act Stablecoins - Reuters</title>
    <link>https://news.google.com/rss/articles/abc123</link>
    <pubDate>Wed, 21 Oct 2026 07:00:00 GMT</pubDate>
    <source url="https://www.reuters.com">Reuters</source>
  </item></channel></rss>`;
  const parsed = parseNews(gXml, 'News Index', { googleNews: true });
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].source, 'Reuters');
  assert.equal(parsed[0].title, 'OCC Issues Final Rule for GENIUS Act Stablecoins');

  const win = newsWindow([
    { ...monthItem, url: 'https://reuters.com/1', priority: 90, impact: 'high' },
    { title: 'Bitcoin breaks resistance', source: 'CoinDesk', url: 'https://coindesk.com/1', publishedAt: '2026-11-26T10:00:00Z', priority: 50, impact: 'medium' },
  ], { window: 'week', nowMs: now });
  assert.equal(win.total, 1, 'Week window must exclude 23-day-old story');
  const cardHtml = renderNewsCards([{ ...monthItem, url: 'https://reuters.com/1', impact: 'high', corroboratedBy: 3 }], { window: 'month' });
  assert.match(cardHtml, /3 outlets/);
  assert.match(cardHtml, /(?:Nov 5, 2026|5 Nov 2026)/);

  const gw = createGateway({ fetcher: async () => Response.json({}) });
  const bad = await gw(new Request('http://localhost/api/news?window=century'));
  assert.equal(bad.status, 400);
});

test('Stage 2: Home KPI intelligence drawers explain live Market Cap, Volume, BTC Dominance & 30d Fear & Greed accurately', () => {
  const global = { data: { marketCap: 2.07e12, volume: 67.27e9, change: -5.49, btcDominance: 57.8, ethDominance: 11.4, activeCoins: 15200 } };
  const history = Array.from({ length: 30 }, (_, i) => ({ value: 32 - Math.round(i * 0.75), label: i > 20 ? 'Extreme Fear' : 'Fear', updatedAt: new Date(Date.now() - (29 - i) * 86400000).toISOString() }));
  const sentiment = { data: { value: 10, label: 'Extreme Fear', yesterday: 12, weekAgo: 15, monthAgo: 32, extremeStreak: 9, history } };
  const markets = { data: Array.from({ length: 20 }, (_, i) => ({ symbol: i === 0 ? 'BTC' : 'ALT' + i, name: 'Coin ' + i, marketCap: 1e10 - i * 1e8, volume: 2e9 - i * 5e7, change: i < 4 ? 1.5 : -4.2 })) };

  const cap = buildKpiIntelligence('marketCap', { global, sentiment, markets });
  assert.match(cap.body, /Risk-off contraction/);
  assert.match(cap.body, /4 Up \/ 16 Down/);

  const vol = buildKpiIntelligence('volume', { global, sentiment, markets });
  assert.match(vol.body, /3\.25%/);

  const dom = buildKpiIntelligence('dominance', { global, sentiment, markets });
  assert.match(dom.body, /57\.80%/);
  assert.match(dom.body, /flight-to-safety/i);

  const fng = buildKpiIntelligence('sentiment', { global, sentiment, markets });
  assert.match(fng.body, /9d streak/);
  assert.match(fng.body, /kpi-spark-svg/);
  assert.match(fng.body, /contrarian accumulation zone/i);
});

test('Stage 3: Comparison resolves distinct per-coin colors and persists custom overrides without collisions', () => {
  const defaults = resolveCoinColors(['BTC', 'ETH', 'SOL', 'XRP'], {});
  assert.equal(new Set(defaults).size, 4);
  assert.equal(defaults[0], '#f59e0b');
  assert.equal(defaults[1], '#8b7cf6');

  const custom = resolveCoinColors(['BTC', 'ETH', 'SOL'], { BTC: '#11aabb', SOL: '#ff3366' });
  assert.equal(custom[0], '#11aabb');
  assert.equal(custom[1], '#8b7cf6');
  assert.equal(custom[2], '#ff3366');
});

test('Stage 5: Chart Reading detects oversold exhaustion, OBV accumulation & L2 bid support instead of blindly calling down at bottoms', () => {
  // Simulate steady selloff down to ~$58k with strong hidden OBV accumulation on down bars + oversold RSI + lower-wick bid absorption
  const bars = [];
  let px = 76000;
  for (let i = 0; i < 50; i++) {
    const bounce = i >= 41 && i % 2 === 0;
    const close = bounce ? px + 140 : px - 410;
    const open = px;
    bars.push({
      time: startDay + i * DAY,
      open,
      high: Math.max(open, close) + 320,
      low: Math.min(open, close) - 360,
      close,
      volume: bounce ? 4200 : 1200, // strong up-bar absorption volume -> positive 10-bar OBV!
    });
    px = close;
  }
  const closedEnd = bars.at(-1).time + DAY;
  const lastClose = bars.at(-1).close;
  // Forming candle sweeps lower then reclaims with strong lower wick!
  const liveBar = {
    time: closedEnd,
    open: lastClose,
    high: lastClose + 180,
    low: lastClose - 1600,
    close: lastClose - 120,
    volume: 1600,
  };
  const orderBook = {
    bids: Array.from({ length: 10 }, (_, i) => [lastClose - 120 - i * 10, 8.5]),
    asks: Array.from({ length: 10 }, (_, i) => [lastClose - 110 + i * 10, 3.2]),
  };
  const pov = buildStudyPov({
    bars,
    instrument,
    interval: '1d',
    nowSeconds: closedEnd + 8 * 3600,
    confirmedThrough: closedEnd,
    liveBar,
    liveQuote: { price: liveBar.close },
    orderBook,
    sentiment: { value: 10, label: 'Extreme Fear' },
    includeLive: true,
  });

  assert.equal(pov.ready, true);
  assert.equal(pov.outlook.inflection.kind, 'rebound-risk');
  assert.equal(pov.outlook.inflection.conflict, true);
  assert.ok(pov.outlook.inflection.reboundScore >= 40, `Expected strong reboundScore >= 40, got ${pov.outlook.inflection.reboundScore}`);
  assert.match(pov.outlook.bias, /Rebound|Reversal/i, 'Must warn of rebound/reversal risk instead of blind bearish call');
  assert.equal(pov.outlook.biasTone, 'neutral');
  assert.ok(pov.outlook.factors.some(f => f.label === 'Order book (L2)' && f.tone === 'up'), 'Must surface live bid-heavy L2 factor');
  assert.ok(pov.outlook.inflection.upLeanPct + pov.outlook.inflection.downLeanPct === 100);
});

test('Stage 6: KPI drawers compute exact down/flat breadth percentages, BTC divergence & provenance', () => {
  const global = {
    provider: 'CoinGecko',
    fetchedAt: '2026-12-02T20:00:00Z',
    data: { marketCap: 2.08e12, volume: 59.44e9, change: -3.99, btcDominance: 57.56, ethDominance: 10.8, activeCoins: 21100, updatedAt: '2026-12-02T20:00:00Z' },
  };
  const sentiment = {
    provider: 'Alternative.me',
    fetchedAt: '2026-12-02T00:00:00Z',
    data: { value: 12, label: 'Extreme Fear', yesterday: 14, weekAgo: 18, monthAgo: 28, extremeStreak: 7, history: [{ value: 28 }, { value: 14 }, { value: 12 }] },
  };
  // Exact user-screenshot scenario: 21 Up / 75 Down / 4 Flat across top 100
  const coins100 = [
    ...Array.from({ length: 21 }, (_, i) => ({ symbol: 'UP' + i, name: 'Up ' + i, marketCap: 1e10, volume: 5e8, change: 2.1 })),
    ...Array.from({ length: 75 }, (_, i) => ({ symbol: 'DN' + i, name: 'Dn ' + i, marketCap: 1e10, volume: 5e8, change: -4.1 })),
    ...Array.from({ length: 4 }, (_, i) => ({ symbol: 'FL' + i, name: 'Fl ' + i, marketCap: 1e10, volume: 5e8, change: 0 })),
  ];
  const cap = buildKpiIntelligence('marketCap', {
    global,
    sentiment,
    markets: { data: coins100 },
    btcQuote: { price: 59362.87, change: -1.48 },
  });
  assert.match(cap.body, /75% down, 21% up, 4 flat/);
  assert.doesNotMatch(cap.body, /79%/);
  assert.match(cap.body, /holding up .* better than total market cap/i);
  assert.match(cap.body, /kpi-modal-foot/);

  // Fear & Greed must use upPct (20%) on 20-coin universe, not raw up count (4)
  const coins20 = Array.from({ length: 20 }, (_, i) => ({ symbol: 'C' + i, name: 'C' + i, marketCap: 1e9, volume: 1e8, change: i < 4 ? 1.5 : -2.5 }));
  const fng = buildKpiIntelligence('sentiment', { global, sentiment, markets: { data: coins20 } });
  assert.match(fng.body, /20% advancing/);
  assert.doesNotMatch(fng.body, /\(4% advancing\)/);
});

test('Stage 6: Derivatives parses Deribit Perp + Kraken Futures, Macro falls back to U.S. Treasury XML & renders 2s/10s spread', async () => {
  const now = Date.parse('2026-12-02T21:40:00Z');
  const gw = createGateway({
    now: () => now,
    fetcher: async (url) => {
      if (url.includes('ticker?instrument_name=BTC-PERPETUAL')) {
        return Response.json({
          result: {
            instrument_name: 'BTC-PERPETUAL',
            timestamp: now - 5_000,
            mark_price: 59127.57,
            index_price: 59120.66,
            open_interest: 805_624_160,
            funding_8h: 0.00001173,
          },
        });
      }
      if (url.includes('futures.kraken.com')) {
        return Response.json({
          serverTime: new Date(now - 3_000).toISOString(),
          tickers: [
            { symbol: 'PF_XBTUSD', markPrice: 59119.23, indexPrice: 59117.35, openInterest: 2171.2275, relativeFundingRate: 0.0000077358 },
          ],
        });
      }
      if (url.includes('get_volatility_index_data')) {
        return Response.json({ result: { data: [[now - 7_200_000, 48, 50, 47, 49.2]] } });
      }
      if (url.includes('home.treasury.gov') && url.includes('yield.xml')) {
        return new Response(`<QR_BC_CM><G_NEW_DATE><NEW_DATE>12-01-2026</NEW_DATE><BC_2YEAR>4.84</BC_2YEAR><BC_10YEAR>5.06</BC_10YEAR></G_NEW_DATE><G_NEW_DATE><NEW_DATE>12-02-2026</NEW_DATE><BC_2YEAR>4.86</BC_2YEAR><BC_10YEAR>5.07</BC_10YEAR></G_NEW_DATE></QR_BC_CM>`);
      }
      return new Response('', { status: 451 });
    },
  });

  const derivRes = await (await gw(new Request('http://localhost/api/insights?section=derivatives'))).json();
  const dFeeds = derivRes.data.feeds;
  assert.equal(dFeeds.deribitPerp.status, 'observed');
  assert.equal(dFeeds.deribitPerp.values.openInterestUsdt, 805_624_160);
  assert.equal(dFeeds.deribitPerp.values.fundingIntervalHours, 8);
  assert.equal(dFeeds.krakenFut.status, 'observed');
  assert.equal(dFeeds.krakenFut.values.fundingIntervalHours, 1);
  assert.ok(dFeeds.krakenFut.values.openInterestUsdt > 128_000_000);

  const derivHtml = renderInsightsDesk({ activeTab: 'derivatives', result: derivRes });
  assert.match(derivHtml, /Cross-venue BTC positioning synthesis/);
  assert.match(derivHtml, /Deribit BTC-PERPETUAL/);
  assert.match(derivHtml, /Kraken Futures BTC-USD/);
  assert.match(derivHtml, /Annualized carry/);

  const macroRes = await (await gw(new Request('http://localhost/api/insights?section=macro'))).json();
  const mFeeds = macroRes.data.feeds;
  assert.equal(mFeeds.yield10.status, 'dated');
  assert.equal(mFeeds.yield10.provider, 'U.S. Treasury');
  assert.equal(mFeeds.yield10.values.ratePct, 5.07);
  assert.equal(mFeeds.yield2.provider, 'U.S. Treasury');
  assert.equal(mFeeds.yield2.values.ratePct, 4.86);

  const macroHtml = renderInsightsDesk({ activeTab: 'macro', result: macroRes });
  assert.match(macroHtml, /U\.S\. Treasury 2s\/10s yield curve spread/);
  assert.match(macroHtml, /\+21 bp/);
  assert.match(macroHtml, /Normal positive slope/);
});

test('Stage 6: Active news digest refresh and EMA-smoothed L2 order-book imbalance work cleanly', async () => {
  let refreshedDigest = false;
  await refreshPage({
    page: 'news',
    refreshNews: async () => { refreshedDigest = true; },
    loadData: () => assert.fail('Should use refreshNews callback when provided'),
  });
  assert.equal(refreshedDigest, true);

  const rawBook = {
    bids: [[60000, 10]],
    asks: [[60010, 1]],
  };
  const raw = computeOrderBookImbalance(rawBook);
  assert.equal(raw.smoothed, false);
  assert.ok(raw.bidSharePct > 85);

  const smoothed = computeOrderBookImbalance({ ...rawBook, smoothedImbalance: 0.16 });
  assert.equal(smoothed.smoothed, true);
  assert.equal(smoothed.bidSharePct, 58);
  assert.equal(smoothed.askSharePct, 42);
});

test('Stage 6: /api/global rejects corrupted zero-volume CoinGecko snapshots and fails over to Coinpaprika', async () => {
  const gw = createGateway({
    fetcher: async (url) => {
      if (url.includes('coingecko.com/api/v3/global')) {
        return Response.json({
          data: {
            total_market_cap: { usd: 1.98e12 },
            total_volume: { usd: 0 },
            market_cap_change_percentage_24h_usd: -7.52,
            market_cap_percentage: { btc: 57.05, eth: 11.1 },
            active_cryptocurrencies: 21104,
            updated_at: 1796280000,
          },
        });
      }
      if (url.includes('coinpaprika.com/v1/global')) {
        return Response.json({
          market_cap_usd: 2.038e12,
          volume_24h_usd: 235.85e9,
          market_cap_change_24h: -6.8,
          bitcoin_dominance_percentage: 55.29,
          cryptocurrencies_number: 18500,
          last_updated: 1796280000,
        });
      }
      return new Response('', { status: 404 });
    },
  });
  const res = await (await gw(new Request('http://localhost/api/global'))).json();
  assert.equal(res.provider, 'Coinpaprika');
  assert.equal(res.data.volume, 235.85e9);
  assert.ok(res.data.marketCap > 2e12);
});

test('Stage 7: Axis epsilon snapping eliminates $1.38e-16 ticks & expanded 8 manual drawing types validate cleanly', () => {
  currency.set('USD');
  currency.accept('USDT-USD', { rate: 0.9998, observedAt: new Date().toISOString() });
  const fmt = axisPriceFormat(6, 'USDT');
  assert.equal(fmt.formatter(1.38692e-16), '$0.00');
  assert.match(fmt.formatter(0.09014408), /^\$0\.0901/);

  const p1 = { time: 1_760_000_000, price: 47000 };
  const p2 = { time: 1_760_086_400, price: 51000 };
  for (const onePt of ['horizontal', 'vertical', 'label']) {
    assert.equal(drawingValid({ id: 'd-' + onePt, type: onePt, points: [p1] }), true);
    assert.equal(drawingValid({ id: 'bad-' + onePt, type: onePt, points: [p1, p2] }), false);
  }
  for (const twoPt of ['trend', 'ray', 'fib', 'rect', 'measure']) {
    assert.equal(drawingValid({ id: 'd-' + twoPt, type: twoPt, points: [p1, p2] }), true);
    assert.equal(drawingValid({ id: 'bad-' + twoPt, type: twoPt, points: [p1] }), false);
  }
});

test('Stage 7: /api/trades normalizes Binance & Coinbase taker sides and order-flow analytics classifies active buying vs selling', async () => {
  const now = Date.now();
  const binBuy = normalizeTrade({ a: 1, p: '50000', q: '0.5', T: now, m: false }, 'binance');
  const binSell = normalizeTrade({ a: 2, p: '49990', q: '0.4', T: now + 100, m: true }, 'binance');
  assert.equal(binBuy.side, 'buy');
  assert.equal(binSell.side, 'sell');

  // Coinbase side is maker side: maker 'sell' => market BUY; maker 'buy' => market SELL
  const cbBuy = normalizeTrade({ trade_id: 10, price: '50005', size: '0.3', time: new Date(now).toISOString(), side: 'sell' }, 'coinbase');
  const cbSell = normalizeTrade({ trade_id: 11, price: '49985', size: '0.3', time: new Date(now + 100).toISOString(), side: 'buy' }, 'coinbase');
  assert.equal(cbBuy.side, 'buy');
  assert.equal(cbSell.side, 'sell');

  const gw = createGateway({
    fetcher: async (url) => {
      if (url.includes('aggTrades')) {
        return Response.json([
          { a: 100, p: '48000', q: '1.2', T: now - 5000, m: false },
          { a: 101, p: '48010', q: '0.8', T: now - 2000, m: false },
          { a: 102, p: '48005', q: '0.2', T: now - 1000, m: true },
        ]);
      }
      return new Response('', { status: 404 });
    },
  });
  const res = await (await gw(new Request('http://localhost/api/trades?venue=binance&symbol=BTCUSDT'))).json();
  assert.equal(res.data.trades.length, 3);
  assert.equal(res.data.trades[0].side, 'buy');
  assert.equal(res.data.trades[2].side, 'sell');

  const tracker = createOrderFlowTracker();
  tracker.ingestBatch(Array.from({ length: 16 }, (_, i) => {
    const qty = i === 12 ? 4.5 : (i < 13 ? 0.12 : 0.06);
    const price = 48000 + i * 2;
    return {
      id: 't' + i,
      price,
      qty,
      quoteQty: price * qty,
      time: now - (16 - i) * 1000,
      side: i < 13 ? 'buy' : 'sell',
    };
  }), { nextKey: 'binance:BTCUSDT', provider: 'Binance' });
  const snap = tracker.snapshot(now);
  assert.equal(snap.ready, true);
  assert.equal(snap.verdict.tone, 'up');
  assert.ok(snap.buySharePct > 75);
  assert.ok(snap.netDeltaQuote > 0);
  assert.ok(snap.whaleBuys > 0);

  const walls = summarizeBookWalls({
    bids: [[47990, 5], [47980, 12]],
    asks: [[48000, 3], [48010, 4]],
  });
  assert.equal(walls.bidWall.price, 47980);
  assert.equal(walls.askWall.price, 48010);
  assert.ok(walls.bidSharePct > 65);
});

test('Stage 7: Chart Reading removes duplicate VWAP target wording, aligns RSI<=30 Oversold & integrates live executed tape', () => {
  const bars = [];
  let px = 72000;
  for (let i = 0; i < 50; i++) {
    const close = px - 460;
    bars.push({
      time: startDay + i * DAY,
      open: px,
      high: px + 260,
      low: close - 320,
      close,
      volume: 1800,
    });
    px = close;
  }
  const closedEnd = bars.at(-1).time + DAY;
  const lastClose = bars.at(-1).close;
  const liveBar = { time: closedEnd, open: lastClose, high: lastClose + 200, low: lastClose - 1200, close: lastClose + 60, volume: 1100 };
  const tradeFlow = analyzeTradeFlow(Array.from({ length: 16 }, (_, i) => ({
    id: 'x' + i, price: liveBar.close, qty: 0.4, time: (closedEnd + 3600) * 1000 - (16 - i) * 1000, side: i < 12 ? 'buy' : 'sell',
  })), { nowMs: (closedEnd + 3600) * 1000 });

  const pov = buildStudyPov({
    bars,
    instrument,
    interval: '1d',
    nowSeconds: closedEnd + 3600,
    confirmedThrough: closedEnd,
    liveBar,
    liveQuote: { price: liveBar.close },
    orderBook: { bids: [[liveBar.close - 10, 8]], asks: [[liveBar.close + 10, 3]] },
    tradeFlow,
    includeLive: true,
  });

  assert.equal(pov.ready, true);
  const rsiFactor = pov.outlook.factors.find(f => f.label === 'RSI momentum');
  assert.match(rsiFactor.state, /Oversold/i, 'RSI <= 30 must be labeled Oversold, never Heavy');
  const tapeFactor = pov.outlook.factors.find(f => f.label === 'Executed tape');
  assert.ok(tapeFactor && tapeFactor.tone === 'up', 'Live executed buying tape must surface as an explicit factor');
  assert.equal(pov.outlook.validity.hasTape, true);
  // Ensure summary never mentions 20-bar VWAP twice in a row
  const vwapMentions = (pov.outlook.summary.match(/20-bar VWAP/g) || []).length;
  assert.ok(vwapMentions <= 1, `Expected <= 1 mention of 20-bar VWAP in summary, got ${vwapMentions}: ${pov.outlook.summary}`);
});

test('Stage 7: Analyst Research computes 90-day candle analytics, scenario ladder, stance mix, news match & coverage matrix', () => {
  const dailyBars = Array.from({ length: 90 }, (_, i) => {
    const close = 52000 + Math.sin(i / 6) * 4500 - i * 40;
    return { time: startDay + i * DAY, open: close - 200, high: close + 600, low: close - 600, close, volume: 15000 };
  });
  const metrics = computeCandleMetrics(dailyBars);
  assert.equal(metrics.days, 90);
  assert.ok(Number.isFinite(metrics.annVol30dPct) && metrics.annVol30dPct > 0);
  assert.ok(Number.isFinite(metrics.sma50));

  const news = [
    { title: 'Bitcoin ETF inflows accelerate across institutional desks', source: 'CoinDesk', url: 'https://coindesk.com/btc-1', publishedAt: new Date().toISOString() },
    { title: 'Solana DEX volumes set quarterly high', source: 'The Block', url: 'https://theblock.co/sol-1', publishedAt: new Date().toISOString() },
  ];
  assert.equal(filterAssetNews(news, { symbol: 'BTC', name: 'Bitcoin' }).length, 1);

  const html = analystPanel('btc-bitcoin', { price: 48000, change: -2.1, change7d: -8.5, marketCap: 9.5e11, volume: 4.5e10 }, { candleMetrics: metrics, newsItems: news });
  assert.match(html, /analyst-price-svg/);
  assert.match(html, /scenario-ladder-box/);
  assert.match(html, /stance-bar-track/);
  assert.match(html, /Bullish thesis drivers/);
  assert.match(html, /Live market headlines for BTC/);

  const matrix = renderCoverageMatrix([{ id: 'btc-bitcoin', symbol: 'BTC', price: 48000, change: -2.1, change7d: -8.5, marketCap: 9.5e11, volume: 4.5e10 }], 'btc-bitcoin');
  assert.match(matrix, /Institutional coverage overview/);
  assert.match(matrix, /matrix-active/);
});
