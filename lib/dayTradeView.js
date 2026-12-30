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
