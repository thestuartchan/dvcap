// test/sleeves.test.mjs — monthly P&L by sleeve (lib/sleeves.js, lib/performanceStore.js).
// Made-up figures. Product names appear only where the rule is about the product (the cash list, the
// Nikkei futures family); trades use fake tickers.
import { parseMtmRows, sleeveOfRow, rowFor, attributeMonth, hasMtmSection } from '../lib/sleeves.js';
import { nextMtmMonth, attachSleeves } from '../lib/performanceStore.js';
import { performance } from '../lib/performance.js';

let pass = 0, fail = 0;
const eq = (n, g, w) => { const a = JSON.stringify(g), b = JSON.stringify(w);
  if (a === b) { pass++; console.log(`✅ ${n}`); } else { fail++; console.log(`❌ ${n}  got ${a} want ${b}`); } };

const XML = `<FlexQueryResponse><MTMPerformanceSummaryInBase>
  <MTMPerformanceSummaryUnderlying assetCategory="OPT" symbol="ZZZ   270319P00600000" underlyingSymbol="ZZZ" putCall="P" strike="600" expiry="20270319" total="120.5" levelOfDetail="SYMBOL" />
  <MTMPerformanceSummaryUnderlying assetCategory="OPT" symbol="ZZZ   261204C00655000" underlyingSymbol="ZZZ" putCall="C" strike="655" expiry="20261204" total="-80" levelOfDetail="SYMBOL" />
  <MTMPerformanceSummaryUnderlying assetCategory="STK" symbol="981" total="-40" currency="HKD" levelOfDetail="SYMBOL" />
  <MTMPerformanceSummaryUnderlying assetCategory="STK" symbol="USFR" total="30" levelOfDetail="SYMBOL" />
  <MTMPerformanceSummaryUnderlying assetCategory="STK" symbol="YYY" total="200" currency="AED" levelOfDetail="SYMBOL" />
  <MTMPerformanceSummaryUnderlying assetCategory="FUT" symbol="N225MCZ6" total="-500" currency="JPY" levelOfDetail="SYMBOL" />
  <MTMPerformanceSummaryUnderlying assetCategory="STK" symbol="XXX" total="60" levelOfDetail="SYMBOL" />
  <MTMPerformanceSummaryUnderlying assetCategory="CASH" symbol="USD.HKD" total="-5" levelOfDetail="SYMBOL" />
  <MTMPerformanceSummaryUnderlying assetCategory="STK" symbol="" total="9999" levelOfDetail="SUMMARY" />
  </MTMPerformanceSummaryInBase></FlexQueryResponse>`;

const mtm = parseMtmRows(XML);
eq('the section is recognised', hasMtmSection(XML), true);
eq('one row per instrument, summary rows skipped', [mtm.length, mtm.reduce((a, m) => a + m.total, 0)], [8, -214.5]);
eq('an option row carries its contract', [mtm[0].root, mtm[0].right, mtm[0].strike, mtm[0].expiry], ['ZZZ', 'P', 600, '2027-03-19']);

// The console's rows (one closed, so last month's trade still finds it).
const ROWS = [
  { id: 'h', symbol: 'ZZZ', underlying: 'ZZZ', instrument: 'spread', tag: 'hedge', legs: [{ right: 'P', strike: 600, expiry: '2027-03-19', side: 'long', ratio: 1 }, { right: 'P', strike: 500, expiry: '2027-03-19', side: 'short', ratio: 1 }] },
  { id: 's', symbol: 'ZZZ', underlying: 'ZZZ', instrument: 'spread', tag: 'swing', legs: [{ right: 'C', strike: 655, expiry: '2026-12-04', side: 'long', ratio: 1 }] },
  { id: 'k', symbol: '0981.HK', currency: 'HKD' },
  { id: 'c', symbol: 'USFR', tag: 'position' },
  { id: 'u', symbol: 'YYY.AE', currency: 'AED', tag: 'position' },
  { id: 'n', symbol: 'N225MC', margined: true, side: 'short', currency: 'JPY' },
];
eq('options find their row by contract', [rowFor(mtm[0], ROWS)?.id, rowFor(mtm[1], ROWS)?.id], ['h', 's']);
eq('a padded HK listing finds its row (981 ↔ 0981.HK)', rowFor(mtm[2], ROWS)?.id, 'k');
eq('sleeves: hedge, swing → trading, untagged → long, cash list wins over a tag, AED → UAE, Nikkei family',
  mtm.slice(0, 6).map(m => sleeveOfRow(rowFor(m, ROWS), m)), ['hedges', 'trading', 'long', 'cash', 'uae', 'nikkei']);
eq('on no console row: a day trade, trading', sleeveOfRow(rowFor(mtm[6], ROWS), mtm[6]), 'trading');
eq('FX conversion goes to the residual', sleeveOfRow(rowFor(mtm[7], ROWS), mtm[7]), null);

{
  const a = attributeMonth({ mtm, rows: ROWS, navStart: 10000, navEnd: 12000, flows: 2000 });
  eq('by sleeve', a.sleeves, { trading: -20, long: -40, hedges: 120.5, uae: 200, nikkei: -500, cash: 30 });
  eq('the residual makes the sleeves add up to the month exactly', [a.total, Math.round((Object.values(a.sleeves).reduce((x, y) => x + y, 0) + a.residual) * 100) / 100], [0, 0]);
  eq('…and carries FX; one instrument unmatched', [a.residual, a.fx, a.unmatched, a.matched], [209.5, -5, 1, 6]);
}

// ── WHICH MONTH NEXT ──
{
  const today = '2026-12-02';
  eq('first: the current month to the last session before today (a statement never covers today)', nextMtmMonth({ months: {} }, { start: '2026-10-15', today }), { month: '2026-12', from: '2026-12-01', to: '2026-12-01' });
  eq('on a month\'s first session the current month waits; the oldest open month goes', nextMtmMonth({ months: {} }, { start: '2026-10-15', today: '2026-12-01' }), { month: '2026-10', from: '2026-10-15', to: '2026-10-31' });
  eq('a Monday reads to the Friday before', nextMtmMonth({ months: {} }, { start: '2026-10-15', today: '2026-12-07' })?.to, '2026-12-04');
  eq('after a 1003 on the current month, the earlier months get the rest of the day', nextMtmMonth({ months: {}, curSkip: today }, { start: '2026-10-15', today })?.month, '2026-10');
  const cur = { months: { '2026-12': { at: '2026-12-02T14:00:00Z' } } };
  eq('then the oldest month not final, from the start date', nextMtmMonth(cur, { start: '2026-10-15', today }), { month: '2026-10', from: '2026-10-15', to: '2026-10-31' });
  const all = { months: { ...cur.months, '2026-10': { final: true }, '2026-11': { final: true } } };
  eq('everything final and today read: nothing', nextMtmMonth(all, { start: '2026-10-15', today }), null);
  eq('the current month again the next day', nextMtmMonth(all, { start: '2026-10-15', today: '2026-12-03' })?.month, '2026-12');
  eq('no MTM section: asked again tomorrow, not every run', nextMtmMonth({ months: {}, noSection: { at: '2026-12-02T13:40:00Z' } }, { today }), null);
}

// ── ON THE PANEL ──
{
  const nav = [{ date: '2026-11-27', total: 10000 }, { date: '2026-11-30', total: 10100 }, { date: '2026-12-01', total: 12050 }];
  const p = performance({ nav, flows: [{ id: 'c:1', date: '2026-12-01', amount: 2000 }], today: '2026-12-01' });
  const out = attachSleeves(p, { nav, mtm: { months: { '2026-12': { at: '2026-12-01T20:00:00Z', rows: [{ symbol: 'XXX', cat: 'STK', root: 'XXX', total: -60 }] } } }, rows: [] });
  const dec = out.months.find(m => m.month === '2026-12');
  eq('December: P&L = NAV change − deposit; one day-trade row; the rest is Other', [dec.pnl, dec.sleeves.trading, dec.residual, dec.sleevesFinal], [-50, -60, 10, false]);
  eq('a month without IBKR rows has no sleeve columns', 'sleeves' in out.months.find(m => m.month === '2026-11'), false);
  eq('the sleeve list rides along for the table header', out.sleeveList.map(s => s.id), ['trading', 'long', 'hedges', 'uae', 'nikkei', 'cash']);
}

// ── IBKR'S MONTH WINS (Change in NAV) ──
{
  const { parseChangeInNav, perfSummary } = await import('../lib/performance.js');
  eq('Change in NAV: TWR in percent → fraction; deposits and transfers summed', parseChangeInNav('<ChangeInNAV startingValue="100" endingValue="300" depositsWithdrawals="150" internalCashTransfers="40" twr="9.5" />'),
    { start: 100, end: 300, twr: 0.095, flows: 190, fields: ['depositsWithdrawals', 'internalCashTransfers'] });
  // A month where 100k arrived on one day and nothing recorded it: the daily chain reads it as +100%.
  const nav = [{ date: '2026-08-31', total: 100000 }, { date: '2026-09-01', total: 101000 }, { date: '2026-09-02', total: 202000 }, { date: '2026-09-03', total: 204020 }];
  const p = performance({ nav, flows: [], today: '2026-09-03' });
  eq('without flows the jump is flagged and the month is nonsense', [p.quality.suspectDays, p.months[0].book > 1], [['2026-09-02'], true]);
  eq('…and the connector refuses the year', [perfSummary(p).reliable, perfSummary(p).ytd], [false, null]);
  const out = attachSleeves(p, { nav, mtm: { months: { '2026-09': { cin: { twr: 0.0201, flows: 100000 } } } }, rows: [] });
  eq("IBKR's month figure replaces it; the daily chain is kept beside it", [out.months[0].book, out.months[0].bookSource, out.months[0].flows], [0.0201, 'IBKR', 100000]);
  eq("the jump day is re-chained so the curve ends on IBKR's month", [out.quality.rechained, out.curve.at(-1).book, out.ytd.book], [1, 0.0201, 0.0201]);
  eq('…and the connector trusts the year again', [perfSummary(out).reliable, perfSummary(out).ytd], [true, 0.0201]);
}

// ── A 1003 ON A PAST MONTH IS NOT FOREVER (20 Dec 2026) ──
{
  const today = '2026-12-21';
  const cur = { '2026-12': { at: '2026-12-21T14:00:00Z' } };
  const legacy = { months: { ...cur, '2026-10': { at: '2026-11-05T13:40:00Z', final: true, unavailable: true }, '2026-11': { final: true } } };
  eq('a month given up before the count is asked again', nextMtmMonth(legacy, { start: '2026-10-01', today })?.month, '2026-10');
  const once = { months: { ...cur, '2026-10': { at: '2026-12-21T13:40:00Z', final: false, unavailable: true, tries: 1 }, '2026-11': { final: true } } };
  eq('…once a day, not every run', nextMtmMonth(once, { start: '2026-10-01', today }), null);
  eq('…and again the next day', nextMtmMonth(once, { start: '2026-10-01', today: '2026-12-22' })?.month, '2026-12');
  const done = { months: { ...cur, '2026-10': { at: '2026-12-18T13:40:00Z', final: true, unavailable: true, tries: 3 }, '2026-11': { final: true } } };
  eq('after three refusals it is left to the daily chain', nextMtmMonth(done, { start: '2026-10-01', today }), null);
}

// ── IBKR'S OPEN-MONTH FIGURE RUNS TO ITS READ (20 Dec 2026) ──
{
  const { coveredTo, monthAudit } = await import('../lib/performanceStore.js');
  eq('covered to: the stored range end, else the session before the read, a final month whole',
    [coveredTo('2026-12', { to: '2026-12-10' }), coveredTo('2026-12', { at: '2026-12-16T13:40:00Z' }), coveredTo('2026-11', { final: true })], ['2026-12-10', '2026-12-15', '2026-11-30']);
  // IBKR read the month to the 2nd (+10%); the book then fell 10% on the 3rd. The month is +(1.1×0.9 − 1).
  const nav = [{ date: '2026-11-30', total: 1000 }, { date: '2026-12-01', total: 1050 }, { date: '2026-12-02', total: 1100 }, { date: '2026-12-03', total: 990 }];
  const p = performance({ nav, flows: [], today: '2026-12-04' });
  const out = attachSleeves(p, { nav, mtm: { months: { '2026-12': { at: '2026-12-03T13:40:00Z', to: '2026-12-02', cin: { twr: 0.1, flows: 0 } } } }, rows: [] });
  const dec = out.months.find(m => m.month === '2026-12');
  eq('the days after the read chain on from the daily NAV', [dec.book, dec.ibkrTo, dec.chainedAfter], [-0.01, '2026-12-02', 1]);
  const stale = { months: { '2026-12': { at: '2026-12-03T13:40:00Z', to: '2026-12-02', cin: { twr: 0.1, flows: 0 } } } };
  const a = monthAudit(p, { nav, mtm: stale }).find(x => x.month === '2026-12');
  eq('the audit flags an IBKR figure far from the month NAV, and says how far it runs', [a.flags.some(f => /IBKR's figure and the month's NAV disagree/.test(f)), a.ibkrTo, a.ibkrRead], [true, '2026-12-02', 'read']);
}

// ── NO TRANSFERS SECTION: SAID ──
{
  const nav = [{ date: '2026-12-01', total: 1000 }, { date: '2026-12-02', total: 1010 }];
  const p = performance({ nav, flows: [], today: '2026-12-03', sections: { nav: true, cash: true, transfers: false } });
  eq('a query without Transfers is named on the quality line', [p.quality.transfersSection, /Transfers section/.test(p.quality.note || '')], [false, true]);
}

console.log(fail ? `\n❌ ${fail} FAILED (${pass} passed)` : `\n✅ ALL ${pass} PASSED`);
process.exit(fail ? 1 : 0);
