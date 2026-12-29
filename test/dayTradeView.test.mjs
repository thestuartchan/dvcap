// test/dayTradeView.test.mjs — day trading as its own view (lib/dayTradeView.js). Made-up figures only.
import { dayTradeView } from '../lib/dayTradeView.js';
let pass = 0, fail = 0;
const eq = (n, g, w) => { const ok = JSON.stringify(g) === JSON.stringify(w); console.log(`${ok ? '✅' : '❌'} ${n}` + (ok ? '' : `  got ${JSON.stringify(g)} want ${JSON.stringify(w)}`)); ok ? pass++ : fail++; };

const e = (closeDate, pnlUsd, r = null, kind = 'day') => ({ kind, closeDate, pnlUsd, r });
const ents = [
  e('2026-05-20', 999),                       // before the record: out
  e('2026-06-02', 100, 0.5), e('2026-06-02', -40, -0.2), e('2026-06-03', 200, 1),
  e('2026-06-04', -300, -1.5), e('2026-07-01', 50), e('2026-07-02', 120, 0.6),
  e('2026-07-02', 777, null, 'swing'),        // not a day trade: out
  e('2026-07-03', null),                      // no USD rate: counted apart
];
const v = dayTradeView(ents, { from: '2026-06-01', today: '2026-07-03' });
eq('total: day trades since the record only', [v.total.n, v.total.net, v.total.won, v.total.lost], [6, 130, 4, 2]);
eq('total: averages, profit factor, R', [v.total.avgWin, v.total.avgLoss, v.total.pf, v.total.avgR, v.total.totalR], [117.5, -170, 1.38, 0.08, 0.4]);
eq('days: green days, best and worst day', [v.total.days, v.total.greenDays, v.total.bestDay, v.total.worstDay], [5, 4, 200, -300]);
eq('curve: cumulative by day', v.curve.map(p => [p.date, p.cum]), [['2026-06-02', 60], ['2026-06-03', 260], ['2026-06-04', -40], ['2026-07-01', 10], ['2026-07-02', 130]]);
eq('drawdown: deepest drop from the peak and when', [v.drawdown.max, v.drawdown.from, v.drawdown.to, v.drawdown.now], [-300, '2026-06-03', '2026-06-04', -130]);
eq('months: each month on its own', v.months.map(m => [m.month, m.n, m.net]), [['2026-06', 4, -40], ['2026-07', 2, 170]]);
eq('this month, the streak, no-rate trades', [v.month.month, v.streak, v.unconverted], ['2026-07', 2, 1]);
eq('no day trades: empty, not broken', [dayTradeView([], { today: '2026-07-03' }).total.n, dayTradeView([]).curve.length], [0, 0]);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
