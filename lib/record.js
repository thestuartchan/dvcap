// lib/record.js — where the Results record starts (29 Dec 2026, Stu's call).
// The account was a dormant holding account before June 2026; active trading starts then. Results
// (performance vs SPY, drawdown, volatility, Sharpe, IRR, the monthly table and the journal's
// periods) count from RECORD_START. The NAV history before it stays stored (PERF_START in
// lib/performanceStore.js), so moving this date back undoes it.
export const RECORD_START = '2026-06-01';
export const RECORD_LABEL = 'Jun 2026';

// The NAV rows and flows the record stands on: every day from RECORD_START, plus the last NAV day
// before it as the opening base (returns start from the second day), and flows after that base.
export function fromRecord(nav = [], flows = [], start = RECORD_START) {
  const N = (nav || []).filter(d => d?.date).slice().sort((a, b) => a.date.localeCompare(b.date));
  const base = N.filter(d => d.date < start).at(-1) || null;
  const shown = N.filter(d => d.date >= start);
  const from = base?.date || shown[0]?.date || start;
  return { nav: base ? [base, ...shown] : shown, flows: (flows || []).filter(f => f?.date && f.date > from), base: base?.date || null };
}

// DAY TRADING VS EVERYTHING ELSE (29 Dec 2026, Stu: two cash-flow activities, measured apart).
// Day trades are the journal's closed day trades (kind 'day', pnlUsd, by New York close month); they
// open and close the same day, so what they made is all in that month. Everything else is the month's
// P&L (IBKR's per-instrument figure, lib/performanceStore.js attachSleeves) less the day trades.
// Dollars only: a return per activity would need the capital each one runs on.
const r0 = (v) => (v == null ? null : Math.round(v));
export function activitySplit(months = [], dayEntries = []) {
  const byM = new Map();
  for (const e of dayEntries || []) {
    if (e?.kind !== 'day') continue;
    const m = String(e.closeDate || e.closedAt || '').slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(m)) continue;
    const x = byM.get(m) || { day: 0, n: 0, won: 0, unconverted: 0 };
    if (e.pnlUsd == null) x.unconverted++; else { x.day += e.pnlUsd; x.n++; if (e.pnlUsd > 0) x.won++; }
    byM.set(m, x);
  }
  const rows = (months || []).map(r => {
    const x = byM.get(r.month) || { day: 0, n: 0, won: 0, unconverted: 0 };
    return { month: r.month, day: r0(x.day), dayTrades: x.n, dayWon: x.won, unconverted: x.unconverted, rest: r.pnl == null ? null : r0(r.pnl - x.day), pnl: r.pnl == null ? null : r0(r.pnl) };
  });
  const sum = (k) => rows.reduce((a, r) => a + (r[k] ?? 0), 0);
  const priced = rows.filter(r => r.pnl != null);
  return { months: rows, total: { day: r0(sum('day')), dayTrades: sum('dayTrades'), dayWon: sum('dayWon'), unconverted: sum('unconverted'),
    rest: priced.length ? r0(priced.reduce((a, r) => a + r.rest, 0)) : null, pnl: priced.length ? r0(priced.reduce((a, r) => a + r.pnl, 0)) : null,
    restMonths: priced.length, of: rows.length } };
}
