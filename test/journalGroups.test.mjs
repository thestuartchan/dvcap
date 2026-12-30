// test/journalGroups.test.mjs — the closed-trade list by month and week (lib/journalGroups.js). Made-up trades only.
import { groupTrades } from '../lib/journalGroups.js';
let pass = 0, fail = 0;
const eq = (n, g, w) => { const ok = JSON.stringify(g) === JSON.stringify(w); console.log(`${ok ? '✅' : '❌'} ${n}` + (ok ? '' : `  got ${JSON.stringify(g)} want ${JSON.stringify(w)}`)); ok ? pass++ : fail++; };
const t = (id, closeDate, pnlUsd, extra = {}) => ({ id, closeDate, pnlUsd, symbol: 'ZZA', ...extra });
const ts = [t('a', '2026-11-30', 100), t('b', '2026-12-01', -50), t('c', '2026-12-02', 30, { lesson: 'chased the open' }), t('d', '2026-12-09', 20, { symbol: 'ZZB' }), t('e', '2026-12-10', null)];
const g = groupTrades(ts);
eq('months newest first, with totals', g.map(m => [m.month, m.n, m.net, m.won]), [['2026-12', 4, 0, 2], ['2026-11', 1, 100, 1]]);
eq('weeks start Monday; a week across a month end splits by month', g.map(m => m.weeks.map(w => [w.monday, w.n])), [[['2026-12-07', 2], ['2026-11-30', 2]], [['2026-11-30', 1]]]);
eq('a week runs from its first to its last trade', [g[0].weeks[1].from, g[0].weeks[1].to], ['2026-12-01', '2026-12-02']);
eq('trades newest first inside a week', g[0].weeks[0].trades.map(x => x.id), ['e', 'd']);
eq('a trade with no USD figure counts, but not in the net or win rate', [g[0].weeks[0].net, g[0].weeks[0].winRate], [20, 1]);
eq('search: symbol, lesson, case ignored', [groupTrades(ts, { q: 'zzb' }).flatMap(m => m.weeks.flatMap(w => w.trades.map(x => x.id))), groupTrades(ts, { q: 'CHASED' })[0].n], [['d'], 1]);
eq('nothing: an empty list', groupTrades([]), []);
console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
