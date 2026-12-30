// test/dayTradeView.test.mjs — day trading as its own view (lib/dayTradeView.js) and the sleeve
// (lib/daySleeve.js). Made-up figures only.
import { dayTradeView, equitySeries, medWindow, medianSmooth, navTrends } from '../lib/dayTradeView.js';
import { validateSleeves, sleeveOn } from '../lib/daySleeve.js';
let pass = 0, fail = 0;
const eq = (n, g, w) => { const ok = JSON.stringify(g) === JSON.stringify(w); console.log(`${ok ? '✅' : '❌'} ${n}` + (ok ? '' : `  got ${JSON.stringify(g)} want ${JSON.stringify(w)}`)); ok ? pass++ : fail++; };

// The sleeve.
eq('sleeve: a list is required', validateSleeves({}).error, 'sleeves is a list of {from, capital, riskPct}');
eq('sleeve: a from date', validateSleeves({ sleeves: [{ capital: 1000, riskPct: 0.01 }] }).error, 'every row needs a from date, YYYY-MM-DD');
eq('sleeve: risk between 0 and 25%', validateSleeves({ sleeves: [{ from: '2026-06-01', capital: 1000, riskPct: 0.5 }] }).error, 'risk on 2026-06-01 must be between 0 and 25%');
eq('sleeve: no two rows on one day', validateSleeves({ sleeves: [{ from: '2026-06-01', capital: 1, riskPct: 0.01 }, { from: '2026-06-01', capital: 2, riskPct: 0.01 }] }).error, 'two rows start on 2026-06-01');
const SL = validateSleeves({ sleeves: [{ from: '2026-07-01', capital: 4000, riskPct: 0.01 }, { from: '2026-06-01', capital: 1000, riskPct: 0.05 }] }).sleeves;
eq('sleeve: sorted by date', SL.map(s => s.from), ['2026-06-01', '2026-07-01']);
eq('sleeve: the row in force and its 1R; none before the first', [sleeveOn(SL, '2026-06-15').oneR, sleeveOn(SL, '2026-07-01').oneR, sleeveOn(SL, '2026-05-31')], [50, 40, null]);

// The view.
const e = (closeDate, pnlUsd, kind = 'day') => ({ kind, closeDate, pnlUsd });
const ents = [
  e('2026-05-20', 999),                       // before the record: out
  e('2026-06-02', 100), e('2026-06-02', -40), e('2026-06-03', 200),
  e('2026-06-04', -300), e('2026-07-01', 50), e('2026-07-02', 120),
  e('2026-07-02', 777, 'swing'),              // not a day trade: out
  e('2026-07-03', null),                      // no USD rate: counted apart
];
const v = dayTradeView(ents, { from: '2026-06-01', today: '2026-07-03', sleeves: SL });
eq('total: day trades since the record only', [v.total.n, v.total.net, v.total.won, v.total.lost], [6, 130, 4, 2]);
eq('total: averages and profit factor', [v.total.avgWin, v.total.avgLoss, v.total.pf], [117.5, -170, 1.38]);
eq('days: green days, best and worst day', [v.total.days, v.total.greenDays, v.total.bestDay, v.total.worstDay], [5, 4, 200, -300]);
eq('curve: cumulative USD by day', v.curve.map(p => p.cum), [60, 260, -40, 10, 130]);
eq('drawdown in USD: deepest drop from the peak and when', [v.drawdown.max, v.drawdown.from, v.drawdown.to, v.drawdown.now], [-300, '2026-06-03', '2026-06-04', -130]);
// R: June 1R = 50, July 1R = 40 → +2, −0.8, +4, −6, +1.25, +3 = +3.45 → 3.5 (one decimal), avg 0.575.
eq('R: each trade on the 1R of its day', [v.total.rNet, v.total.rAvg], [3.5, 0.58]);
eq('R: months', v.months.map(m => [m.month, m.rNet, m.oneR]), [['2026-06', -0.8, 50], ['2026-07', 4.3, 40]]);
// %: June days on 1000: +6%, +20%, −30%; July days on 4000: +1.25%, +3%.
eq('%: daily on the sleeve of the day, chained', [v.months[0].pct, v.months[1].pct], [r4(1.06 * 1.2 * 0.7 - 1), r4(1.0125 * 1.03 - 1)]);
eq('%: drawdown on the chained curve', v.drawdown.maxPct, -0.3);
eq('a sleeve change is a new base, not a return', v.curve.find(p => p.date === '2026-07-01').sleeve, 4000);
eq('this month, the streak, no-rate trades', [v.month.month, v.streak, v.unconverted], ['2026-07', 2, 1]);
const noS = dayTradeView(ents, { from: '2026-06-01', today: '2026-07-03' });
eq('no sleeve entered: USD only, R and % empty', [noS.total.net, noS.total.rNet, noS.total.pct, noS.total.noSleeve, noS.hasSleeves], [130, null, null, 6, false]);
eq('no day trades: empty, not broken', [dayTradeView([], { today: '2026-07-03' }).total.n, dayTradeView([]).curve.length], [0, 0]);

// The equity curve, as the Trade Journal page draws it.
{
  const c = (closeDate, pnlUsd, copy = false, symbol = 'ZZA') => ({ kind: 'day', closeDate, pnlUsd, copy, symbol });
  const es = [c('2026-06-02', 100), c('2026-06-02', 50, true), c('2026-06-03', -40), c('2026-06-04', 200), c('2026-07-01', 60, false, 'ZZB'), c('2026-07-02', -20)];
  const q = equitySeries(es, { from: '2026-06-01', today: '2026-07-03', sleeves: SL, ruleSets: [{ date: '2026-06-03', name: 'Rule A' }, { date: '2026-06-03', name: 'Rule B' }, { date: '2026-07-02', name: 'Rule C' }] });
  eq('curve: own leaves copy out, all keeps it', [q.pts.map(p => p.own), q.pts.map(p => p.all)], [[100, 60, 260, 320, 300], [150, 110, 310, 370, 350]]);
  eq('curve: every own trade at the median own trade (60), by trade count', [q.medTrade, q.pts.map(p => p.mtr)], [60, [60, 120, 180, 240, 300]]);
  eq('curve: the day bar is the own result', q.pts.map(p => p.day), [100, -40, 200, 60, -20]);
  eq('curve: rule sets on one day are one marker; month edges', [q.rules.map(r => [r.n, r.name, r.at]), q.months], [[[1, 'Rule A + Rule B', '2026-06-03'], [2, 'Rule C', '2026-07-02']], ['2026-07-01']]);
  eq('curve: no smoothing under 7 days; 7+ days a window of at least 3', [q.medWindow, medWindow(7), medWindow(40)], [0, 3, 9]);
  eq('smoothing: a one-day spike is ignored', medianSmooth([0, 1, 2, 50, 4, 5, 6], 3).map(v => Math.round(v * 100) / 100), [0, 1, 2.33, 3.67, 4.67, 5.33, 6]);
  const qr = equitySeries(es, { from: '2026-06-01', today: '2026-07-03', sleeves: SL, unit: 'r' });
  eq('curve in R: on each day\'s 1R', qr.pts.map(p => Math.round(p.own * 100) / 100), [2, 1.2, 5.2, 6.7, 6.2]);
  const qp = equitySeries(es, { from: '2026-06-01', today: '2026-07-03', sleeves: SL, unit: 'pct' });
  eq('curve in %: chained on each day\'s sleeve; no median trade', [Math.round(qp.pts[0].own * 1e4) / 1e4, qp.medTrade], [0.1, null]);
}

// The same trend lines on a return curve.
{
  const curve = [{ date: '2026-06-01', book: 0.01, spy: 0 }, { date: '2026-06-02', book: 0.0302, spy: 0.01 }, { date: '2026-07-01', book: 0.0199, spy: 0.02 }];
  const n = navTrends(curve, { ruleSets: [{ date: '2026-06-02', name: 'Rule A' }] });
  eq('returns: each day read back from the curve', n.pts.map(p => Math.round(p.day * 1e4) / 1e4), [0.01, 0.02, -0.01]);
  eq('returns: every day at the median day (1%), chained', n.pts.map(p => Math.round(p.mtr * 1e4) / 1e4), [0.01, 0.0201, 0.0303]);
  const nu = navTrends([{ date: '2026-06-01', book: 10 }, { date: '2026-06-02', book: 30 }, { date: '2026-06-03', book: 20 }], { additive: true });
  eq('dollars: days are differences, the median day adds up', [nu.pts.map(p => p.day), nu.pts.map(p => p.mtr)], [[10, 20, -10], [10, 20, 30]]);
  eq('returns: rule markers and month edges', [n.rules.map(r => r.at), n.months], [['2026-06-02'], ['2026-07-01']]);
}

function r4(x) { return Math.round(x * 1e4) / 1e4; }
console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
