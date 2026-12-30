// lib/daySleeve.js — the day-trading sleeve: the notional capital day trading runs on, dated
// (29 Dec 2026, Stu). Each row says from which day the sleeve was how big and what share of it 1R
// risked; 1R = capital × risk. The Day trading view (lib/dayTradeView.js) measures each trade
// against the row in force on its close date: R = P&L ÷ that 1R, and % = each day's P&L ÷ that
// capital, chained, the way a fund reports a strategy with a notional allocation.
// Notional only: IBKR holds no separate money for it. The amounts are Stu's and live in Redis
// (DAY_SLEEVE_KEY), entered on the Results page; never in this public repo.
export const DAY_SLEEVE_KEY = 'dvcap:daysleeve:v1';
export const MAX_SLEEVES = 36;

export function validateSleeves(args = {}) {
  const extra = Object.keys(args || {}).filter(k => k !== 'sleeves');
  if (extra.length) return { error: `unknown argument: ${extra[0]}` };
  if (!Array.isArray(args.sleeves)) return { error: 'sleeves is a list of {from, capital, riskPct}' };
  if (args.sleeves.length > MAX_SLEEVES) return { error: `at most ${MAX_SLEEVES} rows` };
  const out = [];
  for (const s of args.sleeves) {
    const from = typeof s?.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s.from) ? s.from : null;
    const capital = Number(s?.capital), riskPct = Number(s?.riskPct);
    if (!from) return { error: 'every row needs a from date, YYYY-MM-DD' };
    if (!(capital > 0) || capital > 1e9) return { error: `capital on ${from} must be a positive amount in USD` };
    if (!(riskPct > 0) || riskPct > 0.25) return { error: `risk on ${from} must be between 0 and 25%` };
    if (out.some(x => x.from === from)) return { error: `two rows start on ${from}` };
    out.push({ from, capital: Math.round(capital), riskPct: Math.round(riskPct * 1e5) / 1e5 });
  }
  return { sleeves: out.sort((a, b) => a.from.localeCompare(b.from)) };
}

// The row in force on a date (the last one starting on or before it), with its 1R; null before the first.
export function sleeveOn(sleeves = [], date) {
  let hit = null;
  for (const s of sleeves || []) if (s?.from && s.from <= date && (!hit || s.from > hit.from)) hit = s;
  return hit ? { ...hit, oneR: Math.round(hit.capital * hit.riskPct * 100) / 100 } : null;
}
