// lib/dayTradeView.js — day trading as its own performance view (29 Dec 2026, Stu: day trading is
// a cash-flow activity of its own, measured by itself, not against the rest of the account).
// From the journal's closed day trades (kind 'day', pnlUsd, New York close date) since the record
// start (lib/record.js): the headline figures, the P&L curve by day with its drawdown, and a month
// table. Dollars, USD: a return in % would need the capital day trading runs on.
// Pure, and safe in the browser. PRIVATE: Stu's trades; the signed-in Results page only.
const r2 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100);

function statsOf(ts) {
  const pnl = ts.map(t => t.pnlUsd), wins = pnl.filter(v => v > 0), losses = pnl.filter(v => v < 0);
  const gw = wins.reduce((a, v) => a + v, 0), gl = losses.reduce((a, v) => a + v, 0), n = ts.length;
  const rs = ts.map(t => t.r).filter(v => v != null && Number.isFinite(v));
  const days = new Map();
  for (const t of ts) days.set(t.closeDate, (days.get(t.closeDate) || 0) + t.pnlUsd);
  const dv = [...days.values()];
  return {
    n, net: r2(gw + gl), won: wins.length, lost: losses.length, winRate: n ? wins.length / n : null,
    avgWin: wins.length ? r2(gw / wins.length) : null, avgLoss: losses.length ? r2(gl / losses.length) : null,
    pf: gl < 0 ? Math.round((gw / -gl) * 100) / 100 : null, perTrade: n ? r2((gw + gl) / n) : null,
    days: days.size, greenDays: dv.filter(v => v > 0).length, perDay: days.size ? r2((gw + gl) / days.size) : null,
    bestDay: dv.length ? r2(Math.max(...dv)) : null, worstDay: dv.length ? r2(Math.min(...dv)) : null,
    avgR: rs.length ? Math.round((rs.reduce((a, v) => a + v, 0) / rs.length) * 100) / 100 : null,
    totalR: rs.length ? Math.round(rs.reduce((a, v) => a + v, 0) * 10) / 10 : null,
  };
}

export function dayTradeView(entries = [], { from = null, today = null } = {}) {
  const all = (entries || []).filter(e => e?.kind === 'day' && e.closeDate && (!from || e.closeDate >= from) && (!today || e.closeDate <= today));
  const ts = all.filter(e => e.pnlUsd != null && Number.isFinite(e.pnlUsd)).sort((a, b) => a.closeDate.localeCompare(b.closeDate));
  // The curve: one point per trading day with day trades, cumulative P&L and the drop from its peak.
  const byDay = new Map();
  for (const t of ts) byDay.set(t.closeDate, (byDay.get(t.closeDate) || 0) + t.pnlUsd);
  let cum = 0, peak = 0, peakDay = null, mdd = 0, ddFrom = null, ddTo = null;
  const curve = [...byDay.entries()].map(([date, pnl]) => {
    cum += pnl;
    if (cum > peak) { peak = cum; peakDay = date; }
    const dd = cum - peak;
    if (dd < mdd) { mdd = dd; ddFrom = peakDay; ddTo = date; }
    return { date, pnl: r2(pnl), cum: r2(cum), dd: r2(dd) };
  });
  // Streak of the latest days, green or red.
  let streak = 0;
  for (let i = curve.length - 1; i >= 0; i--) { const s = Math.sign(curve[i].pnl); if (!s || (streak && Math.sign(streak) !== s)) break; streak += s; }
  const monthKeys = [...new Set(ts.map(t => t.closeDate.slice(0, 7)))].sort();
  const months = monthKeys.map(m => ({ month: m, ...statsOf(ts.filter(t => t.closeDate.startsWith(m))) }));
  const thisMonth = today ? months.find(m => m.month === today.slice(0, 7)) || null : months.at(-1) || null;
  return {
    ok: true, from, to: today, total: statsOf(ts), month: thisMonth, curve, months,
    drawdown: { max: r2(mdd), from: ddFrom, to: ddTo, now: curve.length ? curve.at(-1).dd : null, peak: r2(peak) },
    streak, unconverted: all.length - ts.length,
  };
}
