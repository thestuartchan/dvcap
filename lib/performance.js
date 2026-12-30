// lib/performance.js — is the book beating just owning SPY? (brief of 2 Dec 2026)
//
// WHAT. The account's daily NAV in base currency (IBKR Flex `EquitySummaryByReportDateInBase`, one row
// per day) and its external cash flows (Flex `CashTransactions` of type Deposits/Withdrawals, and
// cash `Transfers`), kept in Redis by date. From them: a time-weighted return, chain-linked daily,
// for each month, the year to date and since the first stored day; a money-weighted return (IRR) as
// the second figure; SPY's total return beside it (Yahoo adjusted closes, dividends reinvested); the
// excess per month; drawdown, annualised volatility and Sharpe (risk-free: DTB3).
//
// A DEPOSIT IS NOT PERFORMANCE. Day t's return is Modified Dietz with the flow at mid-day, because
// the statement gives the flow's date and not its hour:
//     r_t = (NAV_t − NAV_{t−1} − CF_t) ÷ (NAV_{t−1} + CF_t / 2)
// Dividends, interest, fees and withholding tax are NOT flows: they are inside NAV and so inside the
// return.
//
// PRIVATE. NAV, returns and P&L are Stu's account data: read only through gated routes (the signed-in
// console, the Book connector). Never Discord, never a log line with a figure, never the repo.
//
// PURE: XML and series in, numbers out. The store and the routes are lib/performanceStore.js.
import { elements } from './flex.js';

const num = (v) => { if (v == null || v === '') return null; const n = typeof v === 'string' ? parseFloat(v.replace(/,/g, '')) : +v; return Number.isFinite(n) ? n : null; };
const isoDay = (v) => { const m = /^(\d{4})-?(\d{2})-?(\d{2})/.exec(String(v || '').trim()); return m ? `${m[1]}-${m[2]}-${m[3]}` : null; };
const r4 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 1e4) / 1e4);
const r2 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100);

// ── READING THE STATEMENT ────────────────────────────────────────────────────
export const NAV_FIELDS = Object.freeze(['cash', 'stock', 'options', 'commodities', 'bonds', 'funds', 'dividendAccruals', 'interestAccruals']);
export const hasNavSection = (xml) => /<EquitySummaryByReportDateInBase\b/.test(String(xml || ''));
export const hasCashSection = (xml) => /<CashTransactions\b/.test(String(xml || ''));
export const hasTransfersSection = (xml) => /<Transfers\b/.test(String(xml || ''));

export function parseNavRows(xml) {
  const out = new Map();
  for (const e of elements(xml, 'EquitySummaryByReportDateInBase')) {
    const date = isoDay(e.reportDate), total = num(e.total);
    if (!date || total == null) continue;
    const row = { date, total };
    for (const f of NAV_FIELDS) { const v = num(e[f]); if (v != null) row[f] = v; }
    out.set(date, row);
  }
  return [...out.values()].sort((a, b) => a.date.localeCompare(b.date));
}

// External flows, in base currency, signed (+ in, − out). DETAIL rows only where the statement
// carries both a SUMMARY and its DETAIL. Each keeps a stable id so a re-read never counts it twice.
export const isExternalType = (t) => /deposit|withdraw/i.test(String(t || ''));
export function parseCashFlows(xml) {
  const out = [];
  for (const e of elements(xml, 'CashTransaction')) {
    if (!isExternalType(e.type)) continue;
    if (String(e.levelOfDetail || '').toUpperCase() === 'SUMMARY') continue;
    const amount = num(e.amount), fx = num(e.fxRateToBase) ?? 1;
    const date = isoDay(e.reportDate || e.settleDate || e.dateTime || e.date);
    if (amount == null || !date) continue;
    out.push({ id: `c:${e.transactionID || `${date}:${amount}:${e.currency || ''}`}`, date, amount: r2(amount * fx), kind: 'deposit/withdrawal' });
  }
  for (const e of elements(xml, 'Transfer')) {
    if (String(e.levelOfDetail || '').toUpperCase() === 'SUMMARY') continue;
    const date = isoDay(e.reportDate || e.date || e.dateTime);
    const fx = num(e.fxRateToBase) ?? 1;
    // A cash transfer carries `cashTransfer`; a position transfer its value in base. Direction: IBKR
    // signs the quantity/amount from the account's side (IN positive).
    const cash = num(e.cashTransfer), pos = num(e.positionAmountInBase);
    const amt = cash != null && cash !== 0 ? cash * fx : pos;
    if (!date || amt == null || amt === 0) continue;
    const dir = String(e.direction || '').toUpperCase() === 'OUT' && amt > 0 ? -1 : 1;
    const amount = r2(dir * amt);
    // The same money in both sections (an internal transfer IBKR also lists as a deposit or
    // withdrawal): counted once, as the cash row.
    if (out.some(f => f.kind === 'deposit/withdrawal' && f.date === date && Math.abs(f.amount - amount) <= 1)) continue;
    out.push({ id: `t:${e.transactionID || `${date}:${amt}`}`, date, amount, kind: 'transfer' });
  }
  return out;
}

// Cash dividends received, by instrument (the UAE income panel's "received this year", 2 Dec 2026).
// Inside NAV, so inside the return; kept apart only so income can be shown by name. Base and local.
export function parseDividends(xml) {
  const out = [];
  for (const e of elements(xml, 'CashTransaction')) {
    if (!/dividend/i.test(String(e.type || '')) || /withholding/i.test(String(e.type || ''))) continue;
    if (String(e.levelOfDetail || '').toUpperCase() === 'SUMMARY') continue;
    const amount = num(e.amount), fx = num(e.fxRateToBase) ?? 1;
    const date = isoDay(e.reportDate || e.settleDate || e.dateTime || e.date);
    const symbol = String(e.symbol || '').trim().toUpperCase();
    if (amount == null || !date || !symbol) continue;
    out.push({ id: `d:${e.transactionID || `${date}:${symbol}:${amount}`}`, date, symbol, currency: e.currency ? String(e.currency).toUpperCase() : null, amountLocal: r2(amount), amount: r2(amount * fx) });
  }
  return out;
}

// IBKR's own Change in NAV for a statement's period (2 Dec 2026): its time-weighted return (`twr`,
// in percent) and the period's external money — deposits/withdrawals and transfers between accounts.
// Read from each calendar month's statement, it is the check on (and the fallback for) the daily
// chain when the saved query carries no Cash Transactions section.
export const CIN_FLOW_FIELDS = Object.freeze(['depositsWithdrawals', 'internalCashTransfers', 'assetTransfers', 'linkingAdjustments']);
export function parseChangeInNav(xml) {
  const e = elements(xml, 'ChangeInNAV')[0];
  if (!e) return null;
  const twr = num(e.twr);
  const flows = CIN_FLOW_FIELDS.reduce((a, k) => a + (num(e[k]) || 0), 0);
  return { start: num(e.startingValue), end: num(e.endingValue), twr: twr == null ? null : twr / 100, flows: r2(flows),
           fields: CIN_FLOW_FIELDS.filter(k => e[k] != null) };
}

// ── THE RETURNS ──────────────────────────────────────────────────────────────
// nav: [{date, total}] ascending. flows: [{date, amount}]. → [{date, nav, flow, r}] from the second day.
export function dailyReturns(nav = [], flows = []) {
  const byDay = new Map();
  for (const f of flows || []) if (f?.date && f.amount != null) byDay.set(f.date, (byDay.get(f.date) || 0) + f.amount);
  const N = (nav || []).filter(d => d?.date && d.total != null).slice().sort((a, b) => a.date.localeCompare(b.date));
  const out = [];
  for (let i = 1; i < N.length; i++) {
    const prev = N[i - 1].total, cur = N[i].total;
    // Flows dated between the two NAV days (a weekend deposit) count on the later day.
    let cf = 0;
    for (const [d, a] of byDay) if (d > N[i - 1].date && d <= N[i].date) cf += a;
    const base = prev + cf / 2;
    const r = base > 0 ? (cur - prev - cf) / base : null;
    out.push({ date: N[i].date, nav: cur, flow: r2(cf), r, base: r2(base) });
  }
  return out;
}

export const chain = (rs) => rs.reduce((g, r) => (r == null ? g : g * (1 + r)), 1) - 1;
const monthOf = (d) => d.slice(0, 7);

// Benchmark daily returns from an adjusted-close map {date: close}, on the book's own dates (the last
// close on or before each), so a holiday on one side does not shift the other.
export function benchReturns(adj = {}, dates = []) {
  const days = Object.keys(adj || {}).filter(d => num(adj[d]) != null).sort();
  if (!days.length) return new Map();
  const closeOn = (d) => { let lo = 0, hi = days.length - 1, best = null; while (lo <= hi) { const m = (lo + hi) >> 1; if (days[m] <= d) { best = days[m]; lo = m + 1; } else hi = m - 1; } return best ? num(adj[best]) : null; };
  const out = new Map();
  for (let i = 1; i < dates.length; i++) {
    const a = closeOn(dates[i - 1]), b = closeOn(dates[i]);
    out.set(dates[i], a && b ? b / a - 1 : null);
  }
  return out;
}

// Money-weighted return since the first day: the annual rate that takes the opening NAV and every
// flow to the closing NAV (dated, XIRR). Bisection, so it never diverges. Null when it cannot solve.
export function xirr(cashflows = []) {
  const cf = cashflows.filter(c => c && c.date && Number.isFinite(c.amount) && c.amount !== 0);
  if (cf.length < 2 || !cf.some(c => c.amount > 0) || !cf.some(c => c.amount < 0)) return null;
  const t0 = Date.parse(`${cf[0].date}T00:00:00Z`);
  const npv = (rate) => cf.reduce((s, c) => s + c.amount / Math.pow(1 + rate, (Date.parse(`${c.date}T00:00:00Z`) - t0) / (365 * 864e5)), 0);
  let lo = -0.9999, hi = 100, flo = npv(lo), fhi = npv(hi);
  if (!Number.isFinite(flo) || !Number.isFinite(fhi) || flo * fhi > 0) return null;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2, fm = npv(mid);
    if (Math.abs(fm) < 1e-7) return mid;
    if (fm * flo < 0) { hi = mid; } else { lo = mid; flo = fm; }
  }
  return (lo + hi) / 2;
}

export function maxDrawdown(rs = []) {
  let g = 1, peak = 1, dd = 0;
  for (const r of rs) { if (r == null) continue; g *= 1 + r; if (g > peak) peak = g; dd = Math.min(dd, g / peak - 1); }
  return dd;
}
const stdev = (xs) => { const a = xs.filter(x => x != null); if (a.length < 2) return null; const m = a.reduce((s, x) => s + x, 0) / a.length; return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)); };

// A day the book moved by more than this with no flow recorded, while SPY did not, is probably an
// unrecorded deposit or withdrawal — said on the data-quality line, never silently "corrected".
export const SUSPECT_DAY = 0.2;

// The whole panel. `today` (YYYY-MM-DD) picks the current month and year. `rf`: annual risk-free (0.04).
export function performance({ nav = [], flows = [], spyAdj = {}, rf = null, today = null, sections = {}, holidays = [] } = {}) {
  const days = dailyReturns(nav, flows);
  const N = (nav || []).filter(d => d?.date && d.total != null).slice().sort((a, b) => a.date.localeCompare(b.date));
  if (days.length < 1) return { ok: false, why: N.length ? 'one day of NAV so far — returns start from the second' : 'no NAV history yet', quality: quality({ N, days, flows, sections, holidays }) };
  const dates = N.map(d => d.date);
  const spy = benchReturns(spyAdj, dates);
  // Monthly table.
  const months = new Map();
  for (const d of days) {
    const m = monthOf(d.date);
    const e = months.get(m) || { month: m, book: [], spy: [], flows: 0, end: null };
    e.book.push(d.r); e.spy.push(spy.get(d.date) ?? null); e.flows += d.flow || 0; e.end = d.nav;
    months.set(m, e);
  }
  const table = [...months.values()].map(e => {
    const book = chain(e.book), sp = e.spy.every(x => x == null) ? null : chain(e.spy);
    return { month: e.month, book: r4(book), spy: r4(sp), excess: sp == null ? null : r4(book - sp), flows: r2(e.flows), endNav: r2(e.end), days: e.book.length };
  });
  const yr = (today || dates.at(-1)).slice(0, 4);
  const inYear = days.filter(d => d.date.startsWith(yr));
  const ytd = { book: r4(chain(inYear.map(d => d.r))), spy: r4(chain(inYear.map(d => spy.get(d.date) ?? null))) };
  const all = { book: r4(chain(days.map(d => d.r))), spy: r4(chain(days.map(d => spy.get(d.date) ?? null))), from: dates[0], to: dates.at(-1) };
  // IRR: the opening NAV as money in, each flow as money in or out, the closing NAV out.
  const irr = xirr([{ date: dates[0], amount: -N[0].total }, ...(flows || []).filter(f => f.date > dates[0] && f.date <= dates.at(-1)).map(f => ({ date: f.date, amount: -f.amount })), { date: dates.at(-1), amount: N.at(-1).total }]);
  // Risk.
  const br = days.map(d => d.r), sr = days.map(d => spy.get(d.date) ?? null);
  const vol = stdev(br), svol = stdev(sr);
  const rfd = rf != null ? rf / 252 : 0;
  const ex = br.filter(x => x != null).map(x => x - rfd);
  const sharpe = vol ? (ex.reduce((s, x) => s + x, 0) / ex.length) / vol * Math.sqrt(252) : null;
  const sex = sr.filter(x => x != null).map(x => x - rfd);
  const spySharpe = svol && sex.length ? (sex.reduce((s, x) => s + x, 0) / sex.length) / svol * Math.sqrt(252) : null;
  // Cumulative lines and the drawdown strip, one point per day.
  let gb = 1, gs = 1, pb = 1;
  const curve = days.map(d => { if (d.r != null) gb *= 1 + d.r; const s = spy.get(d.date); if (s != null) gs *= 1 + s; pb = Math.max(pb, gb);
    return { date: d.date, book: r4(gb - 1), spy: r4(gs - 1), dd: r4(gb / pb - 1) }; });
  return {
    ok: true, base: 'USD as IBKR reports the account base', benchmark: 'SPY total return (dividends reinvested)',
    month: table.at(-1) || null, months: table, ytd, inception: { ...all, irr: r4(irr) },
    risk: { maxDrawdown: r4(maxDrawdown(br)), spyMaxDrawdown: r4(maxDrawdown(sr)), vol: r4(vol == null ? null : vol * Math.sqrt(252)), spyVol: r4(svol == null ? null : svol * Math.sqrt(252)),
            sharpe: r2(sharpe), spySharpe: r2(spySharpe), rf: rf == null ? null : r4(rf) },
    curve, quality: quality({ N, days, flows, sections, holidays, spy }),
    // The daily series, so the month-by-month IBKR check (lib/performanceStore.js attachSleeves) can
    // re-chain it. Account data like the rest: gated routes only.
    daily: days.map(d => ({ date: d.date, r: d.r, flow: d.flow, spy: spy.get(d.date) ?? null, base: d.base })),
  };
}

// The data-quality line: what the figures stand on.
export function quality({ N = [], days = [], flows = [], sections = {}, holidays = [], spy = new Map() } = {}) {
  const H = new Set(holidays || []);
  const have = new Set(N.map(d => d.date));
  const missing = [];
  if (N.length >= 2) {
    for (let t = Date.parse(`${N[0].date}T00:00:00Z`); t <= Date.parse(`${N.at(-1).date}T00:00:00Z`); t += 864e5) {
      const d = new Date(t).toISOString().slice(0, 10), wd = new Date(t).getUTCDay();
      if (wd === 0 || wd === 6 || H.has(d) || have.has(d)) continue;
      missing.push(d);
    }
  }
  const suspect = days.filter(d => d.r != null && !d.flow && Math.abs(d.r) > SUSPECT_DAY && !(Math.abs(spy.get?.(d.date) ?? 0) > SUSPECT_DAY / 4)).map(d => d.date);
  return {
    first: N[0]?.date || null, last: N.at(-1)?.date || null, days: N.length, missingDays: missing.length, missingSample: missing.slice(-5),
    flows: (flows || []).length, suspectDays: suspect,
    cashSection: sections.cash ?? null, navSection: sections.nav ?? null, changeInNavSection: sections.changeInNav ?? null, transfersSection: sections.transfers ?? null,
    note: sections.cash === false ? 'the Flex query has no Cash Transactions section: deposits and withdrawals cannot be told apart from performance — tick Cash Transactions in the saved query'
      : sections.transfers === false ? 'the Flex query has no Transfers section: money moved between accounts reads as gain or loss until IBKR\'s month figure covers it — tick Transfers in the saved query' : null,
  };
}

// The one-line summary the Book connector carries for the Position Desk.
export function perfSummary(p) {
  if (!p?.ok) return { ok: false, why: p?.why || 'no performance yet' };
  const m = p.month;
  // Unexplained jumps the IBKR month check has not covered: the year figure cannot be trusted.
  const unchecked = (p.quality.suspectDays || []).filter(d => !(p.months || []).some(x => x.month === d.slice(0, 7) && x.bookSource === 'IBKR'));
  const reliable = unchecked.length === 0;
  return { ok: true, reliable, ...(reliable ? {} : { warning: `${unchecked.length} day${unchecked.length === 1 ? '' : 's'} moved >20% with no recorded deposit or withdrawal, in months IBKR's own month figures do not cover yet: year-to-date is not reliable until they are read` }),
           month: m?.month ?? null, month_book: m?.book ?? null, month_spy: m?.spy ?? null, month_vs_spy: m?.excess ?? null,
           ytd: reliable ? p.ytd.book : null, ytd_spy: p.ytd.spy, ytd_vs_spy: !reliable || p.ytd.spy == null ? null : r4(p.ytd.book - p.ytd.spy),
           since: p.inception.from, as_of: p.inception.to, method: 'time-weighted, daily, Modified Dietz; SPY total return',
           quality: { missingDays: p.quality.missingDays, suspectDays: p.quality.suspectDays.length, cashSection: p.quality.cashSection, transfersSection: p.quality.transfersSection ?? null },
           // The months whose three returns disagree (lib/performanceStore.js monthAudit), and the months
           // IBKR's own figure has not covered: percentages and dates only.
           ...(Array.isArray(p.audit) ? { audit: p.audit.filter(a => a.flags.length), ibkrNotRead: p.audit.filter(a => a.ibkrRead && a.ibkrRead !== 'read').map(a => `${a.month}: ${a.ibkrRead}`) } : {}) };
}
