// test/positionBook.test.mjs — the Position Book (lib/positionBook.js). Made-up figures only.
import { positionBook } from '../lib/positionBook.js';
let pass = 0, fail = 0;
const eq = (n, g, w) => { const ok = JSON.stringify(g) === JSON.stringify(w); console.log(`${ok ? '✅' : '❌'} ${n}` + (ok ? '' : `  got ${JSON.stringify(g)} want ${JSON.stringify(w)}`)); ok ? pass++ : fail++; };
const r4 = (x) => Math.round(x * 1e4) / 1e4;
// Account: base 1000 each day; day 1 +5%, day 2 −2%, day 3 (next month) +1%.
const p = { ok: true, risk: { rf: null }, inception: { from: '2026-06-01' },
  daily: [{ date: '2026-06-29', r: 0.05, base: 1000, spy: 0.01 }, { date: '2026-06-30', r: -0.02, base: 1000, spy: 0 }, { date: '2026-07-01', r: 0.01, base: 1000, spy: 0.002 }],
  months: [{ month: '2026-06', flows: 0, endNav: 1029, sleeves: { trading: 40, long: 10 }, pnl: 50, residual: 0 }, { month: '2026-07', flows: 0, endNav: 1039 }] };
const ents = [{ kind: 'day', closeDate: '2026-06-29', pnlUsd: 30 }, { kind: 'day', closeDate: '2026-06-28', pnlUsd: 10 }, { kind: 'swing', closeDate: '2026-06-29', pnlUsd: 999 },
  { kind: 'day', closeDate: '2026-06-30', pnlUsd: -25 }, { kind: 'day', closeDate: '2026-07-04', pnlUsd: 7 }];
const b = positionBook(p, ents, { today: '2026-07-01' });
// Day 1: 50 − (30 + 10 from the weekend before) = 10 → 1%; day 2: −20 − (−25) = 5 → 0.5%; day 3: 10 → 1%.
eq('days: account P&L less the day trades, over the same base', b.curve.map(c => c.book), [0.01, r4(1.01 * 1.005 - 1), r4(1.01 * 1.005 * 1.01 - 1)]);
eq('months: position return and the day trades taken out', b.months.map(m => [m.month, m.book, m.dayPnl]), [['2026-06', r4(1.01 * 1.005 - 1), 15], ['2026-07', 0.01, 0]]);
eq('months: Tactical\'s trading sleeve and P&L lose the day trades', [b.months[0].sleeves, b.months[0].pnl], [{ trading: 25, long: 10 }, 35]);
eq('a day trade after the last NAV day waits', b.dayAfterLastNav, 7);
eq('swings stay in the position book', b.dayTotal, 15);
eq('in dollars: cumulative account and Position Book P&L', b.usd.map(u => [u.acct, u.pos]), [[50, 10], [30, 15], [40, 25]]);
eq('no account history: nothing', positionBook({ ok: false }), null);
console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
