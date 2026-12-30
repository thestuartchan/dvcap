// lib/journalGroups.js — the closed-trade list grouped by month and week (30 Dec 2026, as the Trade
// Journal page lists it), so a long period folds instead of running down the page. Weeks start on
// Monday and belong to the month their trades closed in (a week across a month end splits in two).
// Pure, and safe in the browser.
const mondayOf = (d) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7)); return x.toISOString().slice(0, 10); };
const sumOf = (ts) => { const p = ts.filter(t => t.pnlUsd != null); const won = p.filter(t => t.pnlUsd > 0).length;
  return { n: ts.length, net: p.length ? Math.round(p.reduce((a, t) => a + t.pnlUsd, 0) * 100) / 100 : null, won, winRate: p.length ? won / p.length : null }; };

// entries: journal entries. q: a search over symbol, contract, structure, who was copied, lesson and tags.
export function groupTrades(entries = [], { q = '' } = {}) {
  const needle = String(q || '').trim().toLowerCase();
  const hit = (e) => !needle || [e.symbol, e.underlying, e.contract, e.structure, e.from, e.lesson, ...(e.noteTags || [])].some(v => String(v || '').toLowerCase().includes(needle));
  const ts = (entries || []).filter(e => (e.closeDate || e.closedAt) && hit(e))
    .map(e => ({ e, d: String(e.closeDate || e.closedAt).slice(0, 10) }))
    .sort((a, b) => b.d.localeCompare(a.d) || String(b.e.closedAt || '').localeCompare(String(a.e.closedAt || '')));
  const months = [];
  for (const { e, d } of ts) {
    const m = d.slice(0, 7), w = `${m}|${mondayOf(d)}`;
    let M = months.at(-1); if (!M || M.month !== m) { M = { month: m, weeks: [], trades: [] }; months.push(M); }
    let W = M.weeks.at(-1); if (!W || W.key !== w) { W = { key: w, monday: mondayOf(d), from: d, to: d, trades: [] }; M.weeks.push(W); }
    W.trades.push(e); W.from = d; M.trades.push(e);
  }
  return months.map(M => ({ month: M.month, ...sumOf(M.trades), weeks: M.weeks.map(W => ({ key: W.key, monday: W.monday, from: W.from, to: W.to, ...sumOf(W.trades), trades: W.trades })) }));
}
