import { INTERVALS } from './preferences.js';

export function freshClose(chart, now = Date.now() / 1000) {
  const step = INTERVALS[chart.interval];
  const latest = chart.studyBars.at(-1);
  if (!latest || !step || chart.historyAnchor || chart.disposed || !Number.isFinite(now)) return null;
  if (chart.candleMeta?.cache === 'stale' && !chart.confirmedStreamBars?.has(latest.time)) return null;
  const end = latest.time + step;
  return chart.completedCutoff(now) === end && end <= now && now < end + step ? end : null;
}

// Chart history is replaced when a close is revised or older bars are loaded.
// Only revisions inside the fitted window invalidate a completed study.
export function matchesStudy(chart, result, snapshot, now = Date.now() / 1000) {
  if (!result?.asOf || result.venue !== chart.instrument.venue || result.symbol !== chart.instrument.symbol ||
      result.interval !== chart.interval || freshClose(chart, now) !== result.asOf) return false;
  const current = chart.studyBars;
  if (snapshot === current) return true;
  const n = result.closedCount;
  if (!n || n > snapshot.length || n > current.length) return false;
  for (let i = 1; i <= n; i++) {
    const a = snapshot.at(-i), b = current.at(-i);
    if (a !== b && (a.time !== b.time || a.open !== b.open || a.close !== b.close ||
        a.low !== b.low || a.high !== b.high || a.volume !== b.volume)) return false;
  }
  return true;
}

// The visible chart owns this session. Do not backfill missed predictions or
// reuse a close across instruments. An explicit manual rerun remains possible.
export function createCloseTracker() {
  let active = false, last = null;
  return {
    get active() { return active; },
    start() { active = true; last = null; },
    stop() { active = false; last = null; },
    claim(close, { visible, busy }) {
      if (!active || !visible || busy || !Number.isSafeInteger(close) || close <= 0 || close <= last) return false;
      last = close;
      return true;
    },
  };
}
