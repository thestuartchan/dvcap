// lib/uaeIncome.js — the UAE dividend basket: what each name pays, when, and what the book earns from it
// (brief of 2 Dec 2026).
//
// SOURCES, checked 2 Dec 2026:
//   Yahoo (keyless chart, events=div): dividend HISTORY for the DFM listings (EMAAR.AE, DEWA.AE,
//     SALIK.AE, EMPOWER.AE), in AED. Yahoo carries no ADX listing at all (lib/listings.js).
//   TradingView's public scanner (lib/tradingview.js): every name, DFM and ADX — the latest and any
//     declared (upcoming) dividend with ex- and pay dates, the fiscal-year dividend per share, and
//     the current yield. Its dividend AMOUNTS are in USD while the price is in AED: converted at the
//     peg (lib/fxrates.js, 3.6725). Its symbols differ for e& (ADX:ETISALAT).
//   An ADX name therefore has no history: its trailing figure is TradingView's fiscal-year dividend,
//     and the panel says "history: enter from the annual report" rather than showing a growth rate
//     built on nothing.
// No paid data service (Stu's decision). Fundamentals stay in the Evaluation Book.
//
// ESTIMATED vs CONFIRMED. The next ex-date is TradingView's declared (upcoming) one when there is
// one, or a DFM disclosure's; otherwise last year's pattern rolled forward, labelled "estimated".
//
// PRIVATE: held lots, yield on cost and income are account data — gated routes only, Stu's private
// channel only.

export const AED_PER_USD = 3.6725;
// The names covered (2 Dec 2026). Which are held or have working buys is NOT written here (a public
// repo): it comes from the book at run time — held lots and buy levels (bookFor).
export const UAE_BASKET = Object.freeze([
  { id: 'DEWA',      name: 'DEWA',             exchange: 'DFM', yahoo: 'DEWA.AE',    tv: 'DFM:DEWA' },
  { id: 'EMPOWER',   name: 'Empower',          exchange: 'DFM', yahoo: 'EMPOWER.AE', tv: 'DFM:EMPOWER' },
  { id: 'SALIK',     name: 'Salik',            exchange: 'DFM', yahoo: 'SALIK.AE',   tv: 'DFM:SALIK' },
  { id: 'EMAAR',     name: 'Emaar Properties', exchange: 'DFM', yahoo: 'EMAAR.AE',   tv: 'DFM:EMAAR' },
  { id: 'RAKBANK',   name: 'RAKBANK',          exchange: 'ADX', yahoo: null,         tv: 'ADX:RAKBANK' },
  { id: 'ADNOCDIST', name: 'ADNOC Distribution', exchange: 'ADX', yahoo: null,       tv: 'ADX:ADNOCDIST' },
  { id: 'EAND',      name: 'e&',               exchange: 'ADX', yahoo: null,         tv: 'ADX:ETISALAT' },
  // Added to watch, 20 Dec 2026 (Stu): higher-yield names from a DFM/ADX yield screen.
  { id: 'DIC',       name: 'Dubai Investments', exchange: 'DFM', yahoo: 'DIC.AE',    tv: 'DFM:DIC' },
  { id: 'TECOM',     name: 'TECOM Group',      exchange: 'DFM', yahoo: 'TECOM.AE',   tv: 'DFM:TECOM' },
  // Ooredoo's main listing is Qatar; its ADX line is thin. Yahoo carries no ADX listing.
  { id: 'ORDS',      name: 'Ooredoo',          exchange: 'ADX', yahoo: null,         tv: 'ADX:ORDS' },
]);

const num = (v) => (v == null || v === '' || !Number.isFinite(+v)) ? null : +v;
const r4 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 1e4) / 1e4);
const r2 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100);
const addMonths = (d, n) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCMonth(x.getUTCMonth() + n); return x.toISOString().slice(0, 10); };
const addDays = (d, n) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const unixDay = (s) => (num(s) ? new Date(num(s) * 1000).toISOString().slice(0, 10) : null);

// TradingView scanner fields → AED.
export const TV_DIV_FIELDS = 'close,currency,dividends_yield_current,dividend_ex_date_recent,dividend_ex_date_upcoming,dividend_amount_recent,dividend_amount_upcoming,dividend_payment_date_recent,dividend_payment_date_upcoming,dps_common_stock_prim_issue_fy';
export function tvDividend(j) {
  if (!j || typeof j.close !== 'number') return null;
  const aed = (usd) => (num(usd) == null ? null : r4(num(usd) * AED_PER_USD));
  const up = unixDay(j.dividend_ex_date_upcoming);
  return {
    price: j.close, currency: j.currency || null,
    yieldPct: num(j.dividends_yield_current),
    dpsFy: aed(j.dps_common_stock_prim_issue_fy),
    recent: unixDay(j.dividend_ex_date_recent) ? { exDate: unixDay(j.dividend_ex_date_recent), amount: aed(j.dividend_amount_recent), payDate: unixDay(j.dividend_payment_date_recent) } : null,
    upcoming: up ? { exDate: up, amount: aed(j.dividend_amount_upcoming), payDate: unixDay(j.dividend_payment_date_upcoming) } : null,
  };
}

// From a dividend history (AED, by ex-date): trailing 12 months, payments a year, growth, next ex-date.
export function divStats(divs = [], { today }) {
  const D = (divs || []).filter(d => d?.date && num(d.amount) > 0).slice().sort((a, b) => a.date.localeCompare(b.date));
  if (!D.length) return { ttm: null, perYear: null, growth3y: null, growth5y: null, next: null, last: null, history: [] };
  const yearAgo = addMonths(today, -12);
  // AN EXTRA PAYMENT IS NOT YIELD (20 Dec 2026). A payment in the last 12 months outside the months
  // the company has paid in before (±1 month), when the window holds more payments than a usual
  // year, is a special or a new interim: left out of the trailing figure, the payment rhythm and the
  // next ex-date estimate, and shown beside them. (Emaar's one-time AED 0.50 special of Nov 2026
  // read as a 10% yield.)
  const extra = extraPayments(D, { today, yearAgo });
  const isExtra = (d) => extra.some(x => x.date === d.date && x.amount === d.amount);
  const ttmAll = D.filter(d => d.date > yearAgo && d.date <= today).reduce((a, d) => a + d.amount, 0);
  const ttm = ttmAll - extra.reduce((a, d) => a + d.amount, 0);
  const twoAgo = addMonths(today, -24);
  const n2 = D.filter(d => d.date > twoAgo && d.date <= today && !isExtra(d)).length;
  const perYear = n2 >= 7 ? 4 : n2 >= 3 ? 2 : n2 >= 1 ? 1 : null;
  // Growth on complete calendar years' totals.
  const yr = +today.slice(0, 4);
  const byYear = (y) => D.filter(d => d.date.startsWith(String(y))).reduce((a, d) => a + d.amount, 0);
  const cagr = (k) => { const a = byYear(yr - 1 - k), b = byYear(yr - 1); return a > 0 && b > 0 ? r4(Math.pow(b / a, 1 / k) - 1) : null; };
  // Next ex-date: the last one rolled forward by the payment interval until it is in the future.
  const last = D.filter(d => !isExtra(d)).at(-1) || D.at(-1);
  let next = null;
  if (perYear) { next = addMonths(last.date, 12 / perYear); while (next <= today) next = addMonths(next, 12 / perYear); }
  return { ttm: r4(ttm), ttmAll: r4(ttmAll), extra: extra.map(d => ({ date: d.date, amount: r4(d.amount) })), perYear, growth3y: cagr(3), growth5y: cagr(5), next: next ? { exDate: next, estimated: true, amount: r4(last.amount) } : null, last, history: D.slice(-12) };
}

// The extra payments in the last 12 months (see divStats). Needs at least two earlier years of
// payments to know the usual months; without them nothing is called extra. Pure.
export function extraPayments(D, { today, yearAgo = addMonths(today, -12) } = {}) {
  const win = D.filter(d => d.date > yearAgo && d.date <= today);
  const before = D.filter(d => d.date <= yearAgo && d.date > addMonths(today, -60));
  const years = new Set(before.map(d => d.date.slice(0, 4)));
  if (win.length < 2 || years.size < 2) return [];
  const perYr = Math.max(1, Math.round(before.length / years.size));
  if (win.length <= perYr) return [];
  const months = new Set(before.map(d => +d.date.slice(5, 7)));
  const near = (m) => [m - 1, m, m + 1].some(x => months.has(((x + 11) % 12) + 1));
  return win.filter(d => !near(+d.date.slice(5, 7)));
}

// UAE trading days between two dates (weekdays, less DFM/ADX closures).
export function uaeSessionsBetween(from, to, closed = []) {
  const H = new Set(closed || []);
  let n = 0;
  for (let d = addDays(from, 1); d <= to; d = addDays(d, 1)) { const w = new Date(`${d}T12:00:00Z`).getUTCDay(); if (w >= 1 && w <= 5 && !H.has(d)) n++; }
  return n;
}
export const EX_DATE_WINDOW_SESSIONS = 10;

// The console's rows and the Desk's rules for one name: held lots and working buy levels.
const symMatch = (s, item) => { const u = String(s || '').toUpperCase(); const core = u.split(/[:.]/).filter(Boolean); return core.includes(item.id) || core.includes(item.tv.split(':')[1]) || u === item.yahoo; };
export function bookFor(item, { rows = [], desk = null } = {}) {
  const mine = (rows || []).filter(r => symMatch(r.symbol, item));
  const held = mine.filter(r => r?.derived?.status === 'open' && num(r.derived.qty) > 0)
    .map(r => ({ id: r.id, qty: num(r.derived.qty), avgCost: num(r.derived.avgCost) }));
  const levels = [];
  for (const r of mine) for (const l of r.levels || []) if (l?.kind === 'buy' && num(l.at)) levels.push({ at: num(l.at), from: 'console' });
  for (const p of desk?.positions || []) {
    const hit = symMatch(p.name, item) || symMatch(p.deskId, item) || (p.rules || []).some(r => symMatch(r.symbol, item));
    if (!hit) continue;
    for (const r of p.rules || []) if (r.kind === 'add' && num(r.level)) levels.push({ at: num(r.level), from: 'desk', id: r.id });
  }
  return { held, levels: levels.sort((a, b) => b.at - a.at) };
}

// One row of the panel.
export function incomeRow(item, { yahoo = null, tv = null, rows = [], desk = null, confirmed = null, today, closed = [], lastNews = null } = {}) {
  const price = yahoo?.price ?? tv?.price ?? null;
  const hist = item.yahoo && yahoo?.divs?.length ? divStats(yahoo.divs, { today }) : null;
  // No history (ADX, or Yahoo empty): TradingView's fiscal-year dividend stands in for the trailing figure.
  const ttm = hist?.ttm ?? tv?.dpsFy ?? null;
  const next = confirmed?.exDate ? { ...confirmed, estimated: false }
    : tv?.upcoming?.exDate && tv.upcoming.exDate >= today ? { ...tv.upcoming, estimated: false, source: 'TradingView (declared)' }
    : hist?.next ? { ...hist.next, source: 'last year\'s pattern' }
    : tv?.recent?.exDate ? { exDate: addMonths(tv.recent.exDate, 12), amount: tv.recent.amount, estimated: true, source: 'a year after the last' }
    : null;
  const b = bookFor(item, { rows, desk });
  const qty = b.held.reduce((a, h) => a + (h.qty || 0), 0);
  const cost = qty ? b.held.reduce((a, h) => a + (h.qty || 0) * (h.avgCost || 0), 0) / qty : null;
  const sessionsToEx = next?.exDate && next.exDate >= today ? uaeSessionsBetween(today, next.exDate, closed) : null;
  const working = b.levels[0]?.at ?? null;
  return {
    id: item.id, name: item.name, exchange: item.exchange, stage: qty ? 'held' : b.levels.length ? 'working' : 'watch', price: r4(price), currency: 'AED',
    ttm, yieldPct: price && ttm ? r2(ttm / price * 100) : null, tvYieldPct: r2(tv?.yieldPct),
    perYear: hist?.perYear ?? null, growth3y: hist?.growth3y ?? null, growth5y: hist?.growth5y ?? null,
    extra: hist?.extra?.length ? hist.extra : null,
    extraNote: hist?.extra?.length ? `left out: ${hist.extra.map(x => `${x.amount} on ${x.date}`).join(', ')} — outside the usual payment months (a special or a new interim); with it the yield reads ${price ? r2(hist.ttmAll / price * 100) : '—'}%` : null,
    history: hist ? hist.history : (tv?.recent ? [{ date: tv.recent.exDate, amount: tv.recent.amount }] : []),
    historySource: hist ? 'Yahoo' : tv ? 'TradingView (latest only)' : null,
    manual: !hist ? (item.exchange === 'ADX' ? 'history: enter from the annual report (Yahoo has no ADX listings)' : 'history: enter from the annual report (Yahoo has none)') : null,
    next, sessionsToEx,
    held: qty ? { qty, avgCost: r4(cost), yieldOnCost: cost && ttm ? r2(ttm / cost * 100) : null, incomePerYear: ttm ? r2(ttm * qty) : null, value: price ? r2(price * qty) : null } : null,
    working, workingLevels: b.levels,
    // A working buy filled before the ex-date captures the payout.
    exFlag: working && next?.exDate && sessionsToEx != null && sessionsToEx <= EX_DATE_WINDOW_SESSIONS ? `ex-date ${next.exDate}${next.estimated ? ' (estimated)' : ''} in ${sessionsToEx} session${sessionsToEx === 1 ? '' : 's'}: a fill before it captures the payout` : null,
    lastNews,
  };
}

// A dividend in dirhams: its own amount when paid in AED, else the base (USD) amount at the hard peg.
// A dividend paid in another currency was summed as if it were dirhams (currency audit, 27 Dec 2026).
export const aedOf = (d) => { const c = String(d?.currency || '').toUpperCase(); return !c || c === 'AED' ? (d?.amountLocal ?? null) : (d?.amount != null ? d.amount * 3.6725 : null); };

// The basket: weighted yield of what is held, income by name, and the year's dividends received.
export function basket(rows = [], { received = [], today } = {}) {
  const held = rows.filter(r => r.held);
  const value = held.reduce((a, r) => a + (r.held.value || 0), 0);
  const income = held.reduce((a, r) => a + (r.held.incomePerYear || 0), 0);
  const yr = today.slice(0, 4);
  const ytd = (received || []).filter(d => d.date?.startsWith(yr));
  return {
    heldValue: r2(value), incomePerYear: r2(income), heldYieldPct: value ? r2(income / value * 100) : null,
    // The whole list at today's prices, equal-weighted: what the basket would yield fully built.
    basketYieldPct: (() => { const ys = rows.map(r => r.yieldPct).filter(y => y != null); return ys.length ? r2(ys.reduce((a, b) => a + b, 0) / ys.length) : null; })(),
    receivedYtdAed: r2(ytd.reduce((a, d) => a + (aedOf(d) ?? 0), 0)), receivedYtdBase: r2(ytd.reduce((a, d) => a + (d.amount ?? 0), 0)), receivedCount: ytd.length,
  };
}

