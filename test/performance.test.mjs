// test/performance.test.mjs — the book's time-weighted return vs SPY (lib/performance.js,
// lib/performanceStore.js). Synthetic NAVs and made-up figures only.
import { parseNavRows, parseCashFlows, dailyReturns, chain, benchReturns, xirr, maxDrawdown, performance, perfSummary, quality } from '../lib/performance.js';
import { mergeStatement, nextBackfill, monthAudit } from '../lib/performanceStore.js';
import { fromRecord, activitySplit } from '../lib/record.js';

let pass = 0, fail = 0;
const eq = (n, g, w) => { const a = JSON.stringify(g), b = JSON.stringify(w);
  if (a === b) { pass++; console.log(`✅ ${n}`); } else { fail++; console.log(`❌ ${n}  got ${a} want ${b}`); } };
const near = (n, g, w, tol = 1e-9) => eq(`${n} (${g} ≈ ${w})`, g != null && Math.abs(g - w) <= tol, true);

// ── THE BRIEF'S TWO TESTS ──
{
  const nav = [{ date: '2026-03-02', total: 100000 }, { date: '2026-03-03', total: 101000 }, { date: '2026-03-16', total: 151500 }, { date: '2026-03-17', total: 153015 }];
  const flows = [{ date: '2026-03-16', amount: 50000 }];
  const d = dailyReturns(nav, flows);
  // Hand: +1%; then (151,500 − 101,000 − 50,000) ÷ (101,000 + 25,000) = 500 ÷ 126,000; then +1%.
  const hand = 1.01 * (1 + 500 / 126000) * 1.01 - 1;
  near('a mid-month deposit: TWR equals the hand calculation', chain(d.map(x => x.r)), hand);
  eq('the deposit day carries the flow', d[1].flow, 50000);
  const pure = dailyReturns([{ date: '2026-03-13', total: 100000 }, { date: '2026-03-16', total: 150000 }], [{ date: '2026-03-16', amount: 50000 }]);
  eq('a deposit alone is not performance: 0%', pure[0].r, 0);
  const wd = dailyReturns([{ date: '2026-03-13', total: 100000 }, { date: '2026-03-16', total: 60000 }], [{ date: '2026-03-14', amount: -40000 }]);
  eq('a weekend withdrawal counts on the next NAV day: 0%', wd[0].r, 0);
}

// ── READING THE STATEMENT ──
{
  const xml = `<FlexQueryResponse><EquitySummaryInBase>
    <EquitySummaryByReportDateInBase reportDate="20261127" total="1000.5" cash="200" stock="800.5" />
    <EquitySummaryByReportDateInBase reportDate="20261130" total="1010" cash="210" stock="800" options="0" />
    </EquitySummaryInBase><CashTransactions>
    <CashTransaction type="Deposits/Withdrawals" amount="500" currency="USD" fxRateToBase="1" reportDate="20261130" transactionID="77" levelOfDetail="DETAIL" />
    <CashTransaction type="Deposits/Withdrawals" amount="500" currency="USD" fxRateToBase="1" reportDate="20261130" levelOfDetail="SUMMARY" />
    <CashTransaction type="Dividends" amount="3" currency="USD" fxRateToBase="1" reportDate="20261130" transactionID="78" />
    <CashTransaction type="Deposits/Withdrawals" amount="-1000" currency="HKD" fxRateToBase="0.128" reportDate="20261201" transactionID="79" />
    </CashTransactions></FlexQueryResponse>`;
  const rows = parseNavRows(xml);
  eq('NAV rows by date, with their parts', rows, [{ date: '2026-11-27', total: 1000.5, cash: 200, stock: 800.5 }, { date: '2026-11-30', total: 1010, cash: 210, stock: 800, options: 0 }]);
  eq('flows: deposits/withdrawals only, DETAIL over SUMMARY, converted to base; dividends stay in the return',
    parseCashFlows(xml).map(f => [f.id, f.date, f.amount]), [['c:77', '2026-11-30', 500], ['c:79', '2026-12-01', -128]]);
  const a = mergeStatement({ nav: {}, flows: {} }, xml, { at: 'x', period: { from: '2026-11-01', to: '2026-12-01' } });
  const b = mergeStatement(a.doc, xml, { at: 'y', period: { from: '2026-11-01', to: '2026-12-01' } });
  eq('re-reading a statement never counts a flow twice', [Object.keys(b.doc.flows).length, Object.keys(b.doc.nav).length], [2, 2]);
  eq('the sections it carried are noted', [b.doc.sections.nav, b.doc.sections.cash], [true, true]);
  const gone = mergeStatement(b.doc, xml.replace(/<CashTransaction type="Deposits\/Withdrawals" amount="-1000"[^>]*\/>/, ''), { period: { from: '2026-11-01', to: '2026-12-01' } });
  eq('a flow gone from IBKR\'s record within the period goes too', Object.keys(gone.doc.flows).sort(), ['c:77']);
}

// ── BACKFILL RANGES ──
{
  const doc = { nav: { '2026-11-02': { date: '2026-11-02', total: 1 } } };
  eq('back from the first stored day to PERF_START, at most 365 days', nextBackfill(doc, { start: '2025-12-01' }), { from: '2025-12-01', to: '2026-11-01' });
  eq('longer than a year: the latest 365 days first', nextBackfill(doc, { start: '2024-01-01' }), { from: '2025-11-02', to: '2026-11-01' });
  eq('reached the start: nothing to read', nextBackfill({ nav: { '2025-12-01': {} } }, { start: '2025-12-01' }), null);
  eq('an empty range read before (the floor): nothing older exists', nextBackfill({ ...doc, floor: '2026-11-01' }, { start: '2025-12-01' }), null);
  eq('no history yet: the year to yesterday, from PERF_START at the earliest', nextBackfill({ nav: {} }, { start: '2025-12-01', today: '2026-12-02' }), { from: '2025-12-02', to: '2026-12-01' });
  eq('…and without a date, nothing', nextBackfill({ nav: {} }), null);
}

// ── BENCHMARK, IRR, DRAWDOWN ──
{
  const adj = { '2026-03-02': 100, '2026-03-03': 102, '2026-03-04': 101.98, '2026-03-06': 104.0196 };
  const br = benchReturns(adj, ['2026-03-02', '2026-03-03', '2026-03-05', '2026-03-06']);
  near('SPY on the book\'s dates; a missing day takes the last close', br.get('2026-03-05'), 101.98 / 102 - 1, 1e-12);
  near('XIRR: 100 in, 110 out a year later is 10%', xirr([{ date: '2025-03-01', amount: -100 }, { date: '2026-03-01', amount: 110 }]), 0.1, 1e-6);
  eq('XIRR needs money both ways', xirr([{ date: '2025-03-01', amount: -100 }]), null);
  near('max drawdown from the running high', maxDrawdown([0.1, -0.2, 0.05]), 0.88 / 1.1 - 1 + 0, 1e-12);
}

// ── THE PANEL ──
{
  const dates = ['2026-10-29', '2026-10-30', '2026-11-02', '2026-11-03', '2026-11-30', '2026-12-01'];
  const totals = [100, 102, 103, 153.5, 160, 158];
  const nav = dates.map((d, i) => ({ date: d, total: totals[i] }));
  const flows = [{ id: 'c:1', date: '2026-11-03', amount: 50 }];
  const spyAdj = Object.fromEntries(dates.map((d, i) => [d, 500 * (1 + 0.01 * i)]));
  const p = performance({ nav, flows, spyAdj, rf: 0.04, today: '2026-12-01', sections: { nav: true, cash: true } });
  eq('months in order, the current one last', p.months.map(m => m.month), ['2026-10', '2026-11', '2026-12']);
  const nov = p.months[1];
  near('November: chained daily TWR, the deposit taken out', nov.book, Math.round(((103 / 102) * (1 + 0.5 / 128) * (160 / 153.5) - 1) * 1e4) / 1e4, 1e-9);
  eq('November SPY TR on the same days (the 30 Oct close to the 30 Nov close)', nov.spy, Math.round((520 / 505 - 1) * 1e4) / 1e4);
  eq('excess = book − SPY', nov.excess, Math.round((nov.book - nov.spy) * 1e4) / 1e4);
  eq('YTD and since inception are both there, with an IRR', [typeof p.ytd.book, typeof p.inception.book, typeof p.inception.irr], ['number', 'number', 'number']);
  eq('risk block', Object.keys(p.risk).sort(), ['maxDrawdown', 'rf', 'sharpe', 'spyMaxDrawdown', 'spySharpe', 'spyVol', 'vol']);
  eq('a curve point per return day, with the drawdown', [p.curve.length, Object.keys(p.curve[0]).sort()], [5, ['book', 'date', 'dd', 'spy']]);
  const s = perfSummary(p);
  eq('the connector summary', [s.ok, s.month, s.month_book === p.month.book, s.ytd === p.ytd.book, typeof s.ytd_vs_spy], [true, '2026-12', true, true, 'number']);
  eq('no history: said so', [performance({ nav: [] }).ok, performance({ nav: [] }).why], [false, 'no NAV history yet']);
}

// ── DATA QUALITY ──
{
  const N = [{ date: '2026-11-02', total: 100 }, { date: '2026-11-05', total: 140 }];
  const days = dailyReturns(N, []);
  const q = quality({ N, days, flows: [], sections: { cash: false, nav: true }, holidays: [] });
  eq('missing business days are counted', [q.missingDays, q.missingSample], [2, ['2026-11-03', '2026-11-04']]);
  eq('a 40% day with no flow is flagged as a probable unrecorded deposit', q.suspectDays, ['2026-11-05']);
  eq('no Cash Transactions section: said in words', /tick Cash Transactions/.test(q.note), true);
}

// ── TWO SAVED QUERIES (daily + IBKR_FLEX_PERF_QUERY_ID) ──
{
  const daily = '<FlexQueryResponse><EquitySummaryInBase><EquitySummaryByReportDateInBase reportDate="20261201" total="1000" /></EquitySummaryInBase></FlexQueryResponse>';
  const perf = '<FlexQueryResponse><CashTransactions><CashTransaction type="Deposits/Withdrawals" amount="50" currency="USD" fxRateToBase="1" reportDate="20261201" transactionID="9" /></CashTransactions><ChangeInNAV startingValue="1" endingValue="2" twr="1" /></FlexQueryResponse>';
  const a = mergeStatement({ nav: {}, flows: {} }, perf, { at: 'a', source: 'perf' });
  const b = mergeStatement(a.doc, daily, { at: 'b', source: 'daily' });
  eq('a daily read without cash does not hide the performance query\'s cash', [b.doc.sections.nav, b.doc.sections.cash, b.doc.sections.changeInNav], [true, true, true]);
  eq('…each query keeps its own sections', [b.doc.sectionsBy.daily.cash, b.doc.sectionsBy.perf.cash], [false, true]);
  eq('…and the deposit from the performance query is kept', Object.keys(b.doc.flows), ['c:9']);
}

// ── THE PERFORMANCE QUERY ANSWERS 1003 ──
{
  const { perfFallbackQueryId, notAvailable } = await import('../lib/flex.js');
  eq('1003 is "not available"', [notAvailable('SendRequest 1003: Statement is not available.'), notAvailable('SendRequest 1019: generating')], [true, false]);
  eq('…then the daily query is read instead', perfFallbackQueryId('SendRequest 1003: Statement is not available.', 'P1', 'D1'), 'D1');
  eq('no fallback for other errors, or when there is no separate query', [perfFallbackQueryId('timeout', 'P1', 'D1'), perfFallbackQueryId('1003', 'D1', 'D1')], [null, null]);
}

// ── IBKR'S 365-DAY WINDOW ──
{
  const { nextBackfill: nb, nextMtmMonth, windowStart, REREAD_TAG } = await import('../lib/performanceStore.js');
  eq('the window starts 365 days back (the read of 2 Dec reached 2 Dec 2025)', windowStart('2026-12-03'), '2025-12-03');
  eq('a gap older than the window is not asked for (it answers 1003 forever)', nb({ nav: { '2025-12-02': {} }, reread: REREAD_TAG }, { start: '2025-12-01', today: '2026-12-03' }), null);
  eq('…a gap inside it still is', nb({ nav: { '2025-12-20': {} }, reread: REREAD_TAG }, { start: '2025-12-01', today: '2026-12-03' }), { from: '2025-12-03', to: '2025-12-19' });
  eq('the one-off re-read: the whole year IBKR still holds, to yesterday, before anything else', nb({ nav: { '2025-12-02': {} } }, { start: '2025-12-01', today: '2026-12-21' }), { from: '2025-12-22', to: '2026-12-20', reread: true });
  eq('…once done, the history is complete again', nb({ nav: { '2025-12-02': {} }, reread: REREAD_TAG }, { start: '2025-12-01', today: '2026-12-21' }), null);
  const M = { months: { '2026-12': { at: '2026-12-03T10:00:00Z' } } };
  eq('a month that starts before the window is left to the daily chain; the next one is read', nextMtmMonth(M, { start: '2025-12-01', today: '2026-12-03' }), { month: '2026-01', from: '2026-01-01', to: '2026-01-31' });
}

// ── the month audit: an inflow nobody recorded shows up as a gain, and the audit says so ──
{
  const nav = [{ date: '2026-09-30', total: 100 }, { date: '2026-10-01', total: 101 }, { date: '2026-10-02', total: 202 }, { date: '2026-10-30', total: 203 },
               { date: '2026-11-02', total: 203 }, { date: '2026-11-03', total: 153 }, { date: '2026-11-30', total: 154 }];
  const flows = [{ date: '2026-11-03', amount: -50 }];
  const p = performance({ nav, flows, today: '2026-11-30' });
  const a = monthAudit(p, { nav, mtm: { months: { '2026-11': { cin: { twr: 0.0066, flows: -50 } } } } });
  const oct = a.find(x => x.month === '2026-10'), nov = a.find(x => x.month === '2026-11');
  eq('October: an unrecorded +100 reads as a near-doubling, and the biggest day shows it with no flow', [oct.daily > 0.9, oct.biggestDays[0].date, oct.biggestDays[0].flow], [true, '2026-10-02', 0]);
  eq('and it is flagged as a >20% day with no flow and no IBKR figure', oct.flags.some(f => /no recorded flow/.test(f)), true);
  eq('November: the recorded withdrawal is not a loss, and nothing is flagged', [nov.daily > -0.01 && nov.daily < 0.02, nov.flags], [true, []]);
  eq('the audit carries percentages, never amounts', JSON.stringify(a).includes('"total"') || JSON.stringify(a).includes('203'), false);
}

{
  const { parseCashFlows } = await import('../lib/performance.js');
  const x = '<CashTransaction type="Deposits/Withdrawals" amount="-5000" fxRateToBase="1" reportDate="2026-11-25" transactionID="c9" />'
    + '<Transfer type="INTERNAL" direction="OUT" cashTransfer="5000" fxRateToBase="1" reportDate="2026-11-25" transactionID="t9" />'
    + '<Transfer type="INTERNAL" direction="IN" cashTransfer="7000" fxRateToBase="1" reportDate="2026-10-15" transactionID="t8" />';
  eq('a transfer also listed as a withdrawal counts once; a transfer alone counts', parseCashFlows(x).map(f => [f.date, f.amount, f.kind]), [['2026-11-25', -5000, 'deposit/withdrawal'], ['2026-10-15', 7000, 'transfer']]);
}

{
  const { monthAudit } = await import('../lib/performanceStore.js');
  const nav = [{ date: '2026-11-30', total: 1000 }, { date: '2026-12-01', total: 1300 }];
  const p = { ok: true, months: [{ month: '2026-12', book: 0.3, flows: 0 }], daily: [{ date: '2026-12-01', r: 0.3, flow: 0 }] };
  const a = monthAudit(p, { nav, mtm: { months: { '2026-12': { cin: { twr: 0, flows: 300 } } } }, flows: [{ id: 't:1', date: '2026-12-01', amount: 300, kind: 'transfer' }] })[0];
  eq('a flagged month lists its flows as shares of NAV, never amounts', a.flowList, [{ date: '2026-12-01', kind: 'transfer', pct: 0.3 }]);
}

{
  const { monthAudit } = await import('../lib/performanceStore.js');
  // A deposit recorded, IBKR's money field at 0, all three returns agreeing: no flag.
  const nav = [{ date: '2026-11-30', total: 1000 }, { date: '2026-12-01', total: 1100 }];
  const p = { ok: true, months: [{ month: '2026-12', book: 0, flows: 100 }], daily: [{ date: '2026-12-01', r: 0, flow: 100 }] };
  eq('three returns agreeing silence a money-field mismatch', monthAudit(p, { nav, mtm: { months: { '2026-12': { cin: { twr: 0, flows: 0 } } } } })[0].flags, []);
}

{
  // The record start (lib/record.js): made-up NAV.
  const nav = [{ date: '2026-05-28', total: 100 }, { date: '2026-05-29', total: 101 }, { date: '2026-06-01', total: 102 }, { date: '2026-06-02', total: 103 }];
  const flows = [{ date: '2026-05-10', amount: 5 }, { date: '2026-05-29', amount: 1 }, { date: '2026-06-02', amount: 2 }];
  const r = fromRecord(nav, flows, '2026-06-01');
  eq('record: the last NAV day before the start opens it; flows after that base only', [r.nav.map(d => d.date), r.flows.map(f => f.date), r.base], [['2026-05-29', '2026-06-01', '2026-06-02'], ['2026-06-02'], '2026-05-29']);
  const p = performance({ nav: r.nav, flows: r.flows });
  eq('record: returns and the month table start on the record day', [p.daily[0].date, p.months.map(m => m.month)], ['2026-06-01', ['2026-06']]);
  eq('record: no history before the start: it opens on its first day', fromRecord(nav.slice(2), [], '2026-06-01').nav.length, 2);
}

{
  // Day trading vs everything else: made-up figures.
  const months = [{ month: '2026-06', pnl: 1000 }, { month: '2026-07', pnl: -500 }, { month: '2026-08' }];
  const ents = [{ kind: 'day', closeDate: '2026-06-03', pnlUsd: 300 }, { kind: 'day', closeDate: '2026-06-20', pnlUsd: -100 }, { kind: 'day', closeDate: '2026-07-01', pnlUsd: 200 },
    { kind: 'swing', closeDate: '2026-07-02', pnlUsd: 999 }, { kind: 'day', closeDate: '2026-08-05', pnlUsd: null }];
  const a = activitySplit(months, ents);
  eq('activity: day trades by close month, the rest is P&L less them', a.months.map(r => [r.month, r.day, r.rest, r.dayTrades]), [['2026-06', 200, 800, 2], ['2026-07', 200, -700, 1], ['2026-08', 0, null, 0]]);
  eq('activity: totals; a month with no P&L counts no rest; no-rate trades are counted apart', [a.total.day, a.total.rest, a.total.pnl, a.total.dayWon, a.total.unconverted, a.total.restMonths], [400, 100, 500, 2, 1, 2]);
}

console.log(fail ? `\n❌ ${fail} FAILED (${pass} passed)` : `\n✅ ALL ${pass} PASSED`);
process.exit(fail ? 1 : 0);
