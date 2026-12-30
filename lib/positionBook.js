// lib/positionBook.js — the Position Book: the account without its day trades (30 Dec 2026, Stu:
// a Position Book and a Day Book, measured apart; the whole account stays as the reference).
// Each NAV day: the account's P&L (its time-weighted return × the day's base, the opening NAV plus
// half the day's money in or out, as lib/performance.js counts it) less that day's closed day
// trades (the journal's kind 'day', pnlUsd). The rest over the same base is the Position Book's day,
// chained. It is a contribution to the account's return: the day-trading cash stays in the base, so
// a quiet position book on a big account reads small. Day trades closed on a day with no NAV row
// count on the next NAV day. Same shape as the account's figures, so the same panel draws both.
// Pure. PRIVATE: account figures; the signed-in Results page only.
import { chain, maxDrawdown } from './performance.js';

const r4 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 1e4) / 1e4);
const r2 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100);
const stdev = (xs) => { const a = xs.filter(x => x != null); if (a.length < 2) return null; const m = a.reduce((s, x) => s + x, 0) / a.length; return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)); };

export function positionBook(p, dayEntries = [], { today = null } = {}) {
  if (!p?.ok || !Array.isArray(p.daily) || !p.daily.length) return null;
  const daily = p.daily;
  // Day-trade P&L onto NAV days.
  const dates = daily.map(d => d.date);
  const dayOn = new Map();
  let dayLeft = 0;
  for (const e of dayEntries || []) {
    if (e?.kind !== 'day' || e.pnlUsd == null || !Number.isFinite(e.pnlUsd) || !e.closeDate) continue;
    const at = dates.find(d => d >= e.closeDate);
    if (!at) { dayLeft += e.pnlUsd; continue; }
    dayOn.set(at, (dayOn.get(at) || 0) + e.pnlUsd);
  }
  const days = daily.map(d => {
    const acct = d.r != null && d.base > 0 ? d.r * d.base : null, dt = dayOn.get(d.date) || 0;
    const pos = acct == null ? null : acct - dt;
    return { date: d.date, r: pos == null ? null : pos / d.base, spy: d.spy, acct, day: dt, pos };
  });
  // Months, beside the account's rows (flows, end NAV, P&L by book with the day trades taken out of Tactical's trading sleeve).
  const acctMonth = new Map((p.months || []).map(m => [m.month, m]));
  const keys = [...new Set(days.map(d => d.date.slice(0, 7)))];
  const months = keys.map(m => {
    const ds = days.filter(d => d.date.startsWith(m)), a = acctMonth.get(m) || {};
    const book = chain(ds.map(d => d.r)), sp = ds.every(d => d.spy == null) ? null : chain(ds.map(d => d.spy));
    const dayPnl = ds.reduce((s, d) => s + d.day, 0);
    const sleeves = a.sleeves ? { ...a.sleeves, trading: r2((a.sleeves.trading || 0) - dayPnl) } : null;
    return { month: m, book: r4(book), spy: r4(sp), excess: sp == null ? null : r4(book - sp), flows: a.flows ?? null, endNav: a.endNav ?? null, days: ds.length,
      dayPnl: r2(dayPnl), ...(sleeves ? { sleeves, residual: a.residual, pnl: a.pnl == null ? null : r2(a.pnl - dayPnl), unmatched: a.unmatched, sleevesFinal: a.sleevesFinal } : {}) };
  });
  const yr = (today || dates.at(-1)).slice(0, 4);
  const inYear = days.filter(d => d.date.startsWith(yr));
  const rs = days.map(d => d.r), ss = days.map(d => d.spy);
  let g = 1, gs = 1, pk = 1;
  const curve = days.map(d => { if (d.r != null) g *= 1 + d.r; if (d.spy != null) gs *= 1 + d.spy; pk = Math.max(pk, g); return { date: d.date, book: r4(g - 1), spy: r4(gs - 1), dd: r4(g / pk - 1) }; });
  const sd = stdev(rs), rfd = p.risk?.rf != null ? p.risk.rf / 252 : 0, ex = rs.filter(x => x != null);
  return {
    ok: true, what: 'the account less its day trades, over the account\'s NAV',
    month: months.at(-1) || null, months,
    ytd: { book: r4(chain(inYear.map(d => d.r))), spy: r4(chain(inYear.map(d => d.spy))) },
    inception: { book: r4(chain(rs)), spy: r4(chain(ss)), from: p.inception?.from || dates[0], to: dates.at(-1), irr: null },
    risk: { ...p.risk, maxDrawdown: r4(maxDrawdown(rs)), vol: sd == null ? null : r4(sd * Math.sqrt(252)),
      sharpe: sd && ex.length ? Math.round(((ex.reduce((s, x) => s + x, 0) / ex.length - rfd) / sd) * Math.sqrt(252) * 100) / 100 : null },
    curve, dayTotal: r2(days.reduce((s, d) => s + d.day, 0)), dayAfterLastNav: r2(dayLeft),
    // IN DOLLARS (30 Dec 2026): cumulative P&L by NAV day, the account's and the Position Book's. A
    // time-weighted % counts a loss on a small account as heavily as a gain on a big one; these don't.
    usd: (() => { let a = 0, q = 0; return days.map(d => { a += d.acct ?? 0; q += d.pos ?? 0; return { date: d.date, acct: r2(a), pos: r2(q), dayAcct: d.acct == null ? null : r2(d.acct), dayPos: d.pos == null ? null : r2(d.pos) }; }); })(),
  };
}
