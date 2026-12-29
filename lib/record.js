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

