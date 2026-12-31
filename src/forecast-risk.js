// Fixed before replay. Distances use only the ATR known at the forecast close.
export const PATH_RULE = Object.freeze({ stopAtr: 1, targetAtr: 1.5, feeBps: 10, slipBps: 5 });

export function netSpotReturn(entry, exit, feeBps = PATH_RULE.feeBps, slipBps = PATH_RULE.slipBps) {
  const f = feeBps / 10000, s = slipBps / 10000;
  return 100 * (exit * (1 - s) * (1 - f) / (entry * (1 + s) * (1 + f)) - 1);
}

// Only called on complete, contiguous, validated holdout candles. An invalid
// distance is missing evidence, never an artificial flat or profitable trade.
export function replaySpotPath(rows, origin, horizon, atr) {
  if (!Number.isInteger(origin) || origin < 0 || !Number.isInteger(horizon) ||
      horizon < 1 || origin + horizon >= rows.length || !Number.isFinite(atr) || atr <= 0) return null;
  const entry = rows[origin + 1].open;
  const stop = entry - PATH_RULE.stopAtr * atr;
  const target = entry + PATH_RULE.targetAtr * atr;
  if (!(0 < stop && stop < entry && entry < target && Number.isFinite(target))) return null;
  for (let offset = 1; offset <= horizon; offset++) {
    const { open, high, low, close } = rows[origin + offset];
    const finish = (event, exit, ambiguous = false) => ({
      entry, stop, target, event, exit, offset, ambiguous, netPct: netSpotReturn(entry, exit),
    });
    // A gap has known ordering. Do not assume a stop fill at a skipped price
    // or credit positive price improvement on a resting take-profit order.
    if (open <= stop) return finish('stop', open);
    if (open >= target) return finish('target', target);
    if (low <= stop) return finish('stop', stop, high >= target);
    if (high >= target) return finish('target', target);
    if (offset === horizon) return finish('expiry', close);
  }
}

export function summarizePaths(rows) {
  const paths = rows.map(row => row.path).filter(path => Number.isFinite(path?.netPct));
  const count = paths.length;
  const total = paths.reduce((sum, p) => sum + p.netPct, 0);
  const best = Math.max(...paths.map(p => p.netPct));
  return {
    count, missing: rows.length - count,
    targets: paths.filter(p => p.event === 'target').length,
    stops: paths.filter(p => p.event === 'stop').length,
    expired: paths.filter(p => p.event === 'expiry').length,
    ambiguous: paths.filter(p => p.ambiguous).length,
    netWins: paths.filter(p => p.netPct > 0).length,
    averageNetPct: count ? total / count : null,
    withoutBestPct: count > 1 ? (total - best) / (count - 1) : null,
  };
}

// Separate the two questions. Is the probability informative in this market?
// Did similar scores survive a fixed spot exit policy? Only veto existing
// signals. Never feed path labels back into fitting or probability calibration.
export function riskAudit(origins, regime, band, minimum) {
  const sameMarket = row => regime && row.structure === regime.structure && row.volatility === regime.volatility;
  const market = origins.filter(sameMarket);
  const scores = origins.filter(row => row.scoreBand === band);
  const modelBrier = market.length
    ? market.reduce((s, row) => s + (row.modelProbability - row.actualUp) ** 2, 0) / market.length
    : null;
  const scorePaths = summarizePaths(scores);
  const matchedPaths = summarizePaths(scores.filter(sameMarket));
  const marketIssue = market.length < minimum
    ? 'Too few tests in the current trend and volatility conditions.'
    : !(modelBrier < 0.25) ? 'The model did not beat even chance in similar market conditions.' : null;
  const spotIssue = scorePaths.count < minimum || scorePaths.missing
    ? 'Insufficient complete spot paths in this score band.'
    : !(scorePaths.withoutBestPct > 0)
      ? 'Simulated exits failed to clear costs after excluding the best result in this score band.'
      : matchedPaths.count >= minimum && !(matchedPaths.averageNetPct > 0)
        ? 'Comparable spot exits lost money or broke even in this market regime.' : null;
  return {
    rule: PATH_RULE, minimum, marketCount: market.length, modelBrier, marketIssue, spotIssue,
    allPaths: summarizePaths(origins), scorePaths, matchedPaths,
  };
}
