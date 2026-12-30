// lib/dayTradeView.js — day trading as its own performance view (29 Dec 2026, Stu: day trading is
// a cash-flow activity of its own, measured by itself, not against the rest of the account).
// From the journal's closed day trades (kind 'day', pnlUsd, New York close date) since the record
// start (lib/record.js): the headline figures, the P&L curve by day with its drawdown, and a month
// table, in three units:
//   USD  the dollars
//   R    each trade's P&L ÷ the 1R of the sleeve in force that day (lib/daySleeve.js), so a month at
//        a small sleeve compares fairly with one at a big one
//   %    each day's P&L ÷ the sleeve's capital that day, chained (time-weighted, like a fund's
//        notional allocation); a sleeve change is a new base, never a return
// Days before the first sleeve row count in USD only (noSleeve says how many trades).
// Pure, and safe in the browser. PRIVATE: Stu's trades; the signed-in Results page only.
import { sleeveOn } from './daySleeve.js';

const r2 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100);
const r4 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 1e4) / 1e4);
const chain = (rs) => rs.reduce((g, r) => g * (1 + r), 1) - 1;

function statsOf(ts, sleeves) {
  const pnl = ts.map(t => t.pnlUsd), wins = pnl.filter(v => v > 0), losses = pnl.filter(v => v < 0);
  const gw = wins.reduce((a, v) => a + v, 0), gl = losses.reduce((a, v) => a + v, 0), n = ts.length;
  const days = new Map();
  for (const t of ts) days.set(t.closeDate, (days.get(t.closeDate) || 0) + t.pnlUsd);
  const dv = [...days.values()];
  // R and % against the sleeve of each day.
  const withR = ts.map(t => ({ t, s: sleeveOn(sleeves, t.closeDate) })).filter(x => x.s?.oneR > 0);
  const rs = withR.map(x => x.t.pnlUsd / x.s.oneR);
  const dayPct = [...days.entries()].map(([d, v]) => { const s = sleeveOn(sleeves, d); return s?.capital > 0 ? v / s.capital : null; }).filter(v => v != null);
  return {
    n, net: r2(gw + gl), won: wins.length, lost: losses.length, winRate: n ? wins.length / n : null,
    avgWin: wins.length ? r2(gw / wins.length) : null, avgLoss: losses.length ? r2(gl / losses.length) : null,
    pf: gl < 0 ? Math.round((gw / -gl) * 100) / 100 : null, perTrade: n ? r2((gw + gl) / n) : null,
    days: days.size, greenDays: dv.filter(v => v > 0).length, perDay: days.size ? r2((gw + gl) / days.size) : null,
    bestDay: dv.length ? r2(Math.max(...dv)) : null, worstDay: dv.length ? r2(Math.min(...dv)) : null,
    rNet: rs.length ? Math.round(rs.reduce((a, v) => a + v, 0) * 10) / 10 : null,
    rAvg: rs.length ? Math.round((rs.reduce((a, v) => a + v, 0) / rs.length) * 100) / 100 : null,
    rPerDay: rs.length && days.size ? Math.round((rs.reduce((a, v) => a + v, 0) / days.size) * 100) / 100 : null,
    pct: dayPct.length ? r4(chain(dayPct)) : null, noSleeve: n - withR.length,
  };
}

export function dayTradeView(entries = [], { from = null, today = null, sleeves = [] } = {}) {
  const all = (entries || []).filter(e => e?.kind === 'day' && e.closeDate && (!from || e.closeDate >= from) && (!today || e.closeDate <= today));
  const ts = all.filter(e => e.pnlUsd != null && Number.isFinite(e.pnlUsd)).sort((a, b) => a.closeDate.localeCompare(b.closeDate));
  // The curve: one point per day with day trades, cumulative in each unit, and the drop from its peak.
  const byDay = new Map();
  for (const t of ts) byDay.set(t.closeDate, (byDay.get(t.closeDate) || 0) + t.pnlUsd);
  let cum = 0, peak = 0, peakDay = null, mdd = 0, ddFrom = null, ddTo = null;
  let cumR = 0, peakR = 0, mddR = 0, g = 1, peakG = 1, mddPct = 0;
  const curve = [...byDay.entries()].map(([date, pnl]) => {
    const s = sleeveOn(sleeves, date);
    cum += pnl;
    if (cum > peak) { peak = cum; peakDay = date; }
    if (cum - peak < mdd) { mdd = cum - peak; ddFrom = peakDay; ddTo = date; }
    if (s?.oneR > 0) { cumR += pnl / s.oneR; peakR = Math.max(peakR, cumR); mddR = Math.min(mddR, cumR - peakR); }
    if (s?.capital > 0) { g *= 1 + pnl / s.capital; peakG = Math.max(peakG, g); mddPct = Math.min(mddPct, g / peakG - 1); }
    return { date, pnl: r2(pnl), cum: r2(cum), dd: r2(cum - peak), cumR: Math.round(cumR * 100) / 100, ddR: Math.round((cumR - peakR) * 100) / 100,
      cumPct: r4(g - 1), ddPct: r4(g / peakG - 1), sleeve: s ? s.capital : null };
  });
  let streak = 0;
  for (let i = curve.length - 1; i >= 0; i--) { const sg = Math.sign(curve[i].pnl); if (!sg || (streak && Math.sign(streak) !== sg)) break; streak += sg; }
  const monthKeys = [...new Set(ts.map(t => t.closeDate.slice(0, 7)))].sort();
  const months = monthKeys.map(m => {
    const inM = ts.filter(t => t.closeDate.startsWith(m)), s = sleeveOn(sleeves, inM.at(-1).closeDate);
    return { month: m, ...statsOf(inM, sleeves), sleeve: s ? s.capital : null, oneR: s ? s.oneR : null, riskPct: s ? s.riskPct : null };
  });
  const thisMonth = today ? months.find(m => m.month === today.slice(0, 7)) || null : months.at(-1) || null;
  const now = today ? sleeveOn(sleeves, today) : null;
  return {
    ok: true, from, to: today, total: statsOf(ts, sleeves), month: thisMonth, curve, months, sleeveNow: now,
    drawdown: { max: r2(mdd), from: ddFrom, to: ddTo, now: curve.length ? curve.at(-1).dd : null, peak: r2(peak),
      maxR: sleeves?.length ? Math.round(mddR * 100) / 100 : null, maxPct: sleeves?.length ? r4(mddPct) : null },
    streak, unconverted: all.length - ts.length, hasSleeves: !!sleeves?.length,
  };
}

// ── THE EQUITY CURVE (30 Dec 2026, as the Trade Journal page draws it) ──
// One point per day with a day trade (own or copy), in the chosen unit (usd · r · pct):
//   own    cumulative, copy trades left out
//   all    cumulative, copy trades in
//   med    own, smoothed with a rolling median of trading days, then lightly averaged: the trend
//          without one-day spikes and drops (the last few days are provisional)
//   mtr    own, every trade at the median own trade: flat or falling while own climbs means the
//          result rests on a few outsized winners (usd and r; a % has no per-trade median)
//   day    that day's own result, for the bars
// Rule sets (the journal's ruleSets) mark the chart from the day each was adopted.
export function medWindow(n) { if (n < 7) return 0; let w = Math.round(n / 5); w = Math.max(3, Math.min(21, w)); return w % 2 ? w : w + 1; }
export function medianSmooth(s, w) {
  const n = s.length, h = (w - 1) / 2;
  const med = s.map((_, i) => { const k = Math.min(h, i, n - 1 - i), a = s.slice(i - k, i + k + 1).sort((x, y) => x - y), L = a.length;
    return L % 2 ? a[(L - 1) / 2] : (a[L / 2 - 1] + a[L / 2]) / 2; });
  return med.map((v, i) => (i === 0 || i === n - 1 ? v : (med[i - 1] + v + med[i + 1]) / 3));
}
const median = (xs) => { const a = [...xs].sort((x, y) => x - y), n = a.length; return n ? (n % 2 ? a[(n - 1) / 2] : (a[n / 2 - 1] + a[n / 2]) / 2) : null; };

export function equitySeries(entries = [], { from = null, today = null, sleeves = [], unit = 'usd', ruleSets = [] } = {}) {
  const ts = (entries || []).filter(e => e?.kind === 'day' && e.closeDate && e.pnlUsd != null && Number.isFinite(e.pnlUsd)
    && (!from || e.closeDate >= from) && (!today || e.closeDate <= today)).sort((a, b) => a.closeDate.localeCompare(b.closeDate));
  const oneR = (d) => sleeveOn(sleeves, d)?.oneR || null, cap = (d) => sleeveOn(sleeves, d)?.capital || null;
  const val = (t) => (unit === 'r' ? (oneR(t.closeDate) ? t.pnlUsd / oneR(t.closeDate) : null) : t.pnlUsd);
  const days = [...new Set(ts.map(t => t.closeDate))];
  const byDay = new Map(days.map(d => [d, { own: 0, all: 0, ownN: 0, trades: [] }]));
  for (const t of ts) {
    const b = byDay.get(t.closeDate), v = unit === 'pct' ? t.pnlUsd : val(t);
    b.trades.push(t);
    if (v == null) continue;
    b.all += v; if (!t.copy) { b.own += v; b.ownN++; }
  }
  const ownVals = unit === 'pct' ? [] : ts.filter(t => !t.copy).map(val).filter(v => v != null);
  const medTrade = ownVals.length >= 3 ? median(ownVals) : null;
  let co = 0, ca = 0, cn = 0, go = 1, ga = 1;
  const pts = days.map(d => {
    const b = byDay.get(d);
    if (unit === 'pct') { const c = cap(d); if (c) { go *= 1 + b.own / c; ga *= 1 + b.all / c; } co = go - 1; ca = ga - 1; }
    else { co += b.own; ca += b.all; }
    cn += b.ownN;
    const day = unit === 'pct' ? (cap(d) ? b.own / cap(d) : null) : b.own;
    return { date: d, own: co, all: ca, mtr: medTrade == null ? null : cn * medTrade, day,
      trades: b.trades.length, copy: b.trades.some(t => t.copy), names: [...new Set(b.trades.map(t => t.underlying || t.symbol).filter(Boolean))].slice(0, 6) };
  });
  const w = medWindow(pts.length), sm = w ? medianSmooth(pts.map(p => p.own), w) : null;
  pts.forEach((p, i) => { p.med = sm ? sm[i] : null; });
  // Rule sets adopted the same day are one marker, numbered in date order.
  const g = new Map();
  for (const r of [...(ruleSets || [])].filter(r => r?.date).sort((a, b) => a.date.localeCompare(b.date))) g.set(r.date, [...(g.get(r.date) || []), r.name]);
  const rules = [...g.entries()].map(([date, names], i) => ({ date, name: names.join(' + '), n: i + 1, at: days.find(d => d >= date) || null })).filter(r => r.at);
  const months = days.filter((d, i) => i > 0 && d.slice(0, 7) !== days[i - 1].slice(0, 7));
  return { unit, pts, medTrade, medWindow: w, rules, months, hasCopy: ts.some(t => t.copy) };
}

// ── THE SAME TREND LINES ON A RETURN CURVE (30 Dec 2026): the Position Book and the whole account ──
// curve: [{date, book, spy}] cumulative returns (lib/performance.js, lib/positionBook.js). Each day's
// return is read back from the curve. med: the curve smoothed with the rolling median, as above.
// mtr: every day at the median day, chained: a curve that climbs while this lags means a few big
// days made the result. day: each day's return, for the bars. Rule sets and month edges as above.
// additive: a dollar curve (cumulative P&L): each day is the difference, and the median day adds up
// instead of compounding.
export function navTrends(curve = [], { ruleSets = [], additive = false } = {}) {
  const pts0 = (curve || []).filter(p => p?.date && p.book != null);
  const pts = pts0.map((p, i) => ({ date: p.date, book: p.book, spy: p.spy ?? null,
    day: p.day != null ? p.day : additive ? (i === 0 ? p.book : p.book - pts0[i - 1].book) : (i === 0 ? p.book : (1 + p.book) / (1 + pts0[i - 1].book) - 1) }));
  const days = pts.map(p => p.day).filter(v => Number.isFinite(v));
  const medDay = days.length >= 3 ? median(days) : null;
  const w = medWindow(pts.length), sm = w ? medianSmooth(pts.map(p => p.book), w) : null;
  pts.forEach((p, i) => { p.med = sm ? sm[i] : null; p.mtr = medDay == null ? null : additive ? medDay * (i + 1) : Math.pow(1 + medDay, i + 1) - 1; });
  const dates = pts.map(p => p.date);
  const g = new Map();
  for (const r of [...(ruleSets || [])].filter(r => r?.date).sort((a, b) => a.date.localeCompare(b.date))) g.set(r.date, [...(g.get(r.date) || []), r.name]);
  const rules = [...g.entries()].map(([date, names], i) => ({ date, name: names.join(' + '), n: i + 1, at: dates.find(d => d >= date) || null })).filter(r => r.at);
  const months = dates.filter((d, i) => i > 0 && d.slice(0, 7) !== dates[i - 1].slice(0, 7));
  return { pts, medDay, medWindow: w, rules, months };
}
