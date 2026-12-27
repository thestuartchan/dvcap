// test/bookRisk.test.mjs — the Book's Risk view (Book redesign B4). Made-up tickers and sizes only.
import { buildBook } from '../lib/bookEngine.js';
import { riskView, riskLine, betaOf, maxPayoff, legsOf, yahooSymbolOf, ratesFrom, targetsFrom, versus, fxSymbolsOf, seriesSummary } from '../lib/bookRisk.js';
let pass = 0, fail = 0;
const eq = (n, g, w) => { const ok = JSON.stringify(g) === JSON.stringify(w); console.log(`${ok ? '✅' : '❌'} ${n}` + (ok ? '' : `  got ${JSON.stringify(g)} want ${JSON.stringify(w)}`)); ok ? pass++ : fail++; };

const opt = (conid, putCall, strike, qty, cost, mark) => ({ conid, symbol: `ZZQ ${strike}${putCall}`, root: 'ZZQ', assetCategory: 'OPT', currency: 'USD', qty, multiplier: 100, costBasisPrice: cost, markPrice: mark, openDate: '2026-12-01', expiry: '20270319', strike, putCall });
const stk = (conid, root, qty, cost, mark, currency = 'USD', exchange = null) => ({ conid, symbol: root, root, assetCategory: 'STK', currency, qty, multiplier: 1, costBasisPrice: cost, markPrice: mark, openDate: '2026-11-02', ...(exchange ? { listingExchange: exchange } : {}) });

// ── beta ──
{
  const bench = {}, twice = {}, flat = {};
  let b = 100, a = 50;
  for (let i = 0; i < 70; i++) { const d = `2026-${String(9 + Math.floor(i / 28)).padStart(2, '0')}-${String(1 + (i % 28)).padStart(2, '0')}`; const r = (i % 3 - 1) * 0.01; b *= 1 + r; a *= 1 + 2 * r; bench[d] = b; twice[d] = a; flat[d] = 10; }
  eq('a name moving twice the benchmark has beta 2', betaOf(twice, bench), 2);
  eq('a name that never moves has beta 0', betaOf(flat, bench), 0);
  eq('too few overlapping days: no beta', betaOf({ '2026-01-02': 1, '2026-01-03': 2 }, bench), null);
  eq('the benchmark is beta 1 by definition', seriesSummary(bench, bench, 'QQQ').beta, 1);
}

// ── legs, payoffs, symbols, currencies ──
{
  const b = buildBook({ positions: [opt('1', 'P', 100, 2, 6, 9), opt('2', 'P', 90, -2, 2, 3)], asOf: '2026-12-18' });
  const sp = b.rows.find(r => r.legs?.length === 2) || b.rows[0];
  if (sp.legs?.length === 2) {
    const legs = legsOf(sp);
    eq('a long put spread: long the 100, short the 90, signed by quantity', legs.map(l => [l.strike, l.qty]).sort((x, y) => y[0] - x[0]), [[100, 2], [90, -2]]);
    eq('its most at expiry is the width: 10 × 2 × 100', maxPayoff(legs, 100), 2000);
  }
  eq('a long call is open-ended: no maximum', maxPayoff([{ right: 'C', strike: 50, qty: 1 }], 100), null);
  eq('a short row\'s legs turn with its side', legsOf({ side: 'short', derived: { qty: 3 }, symbol: 'ZZQ', legs: [{ right: 'C', strike: 10, expiry: '2027-01-15', side: 'long', ratio: 1 }] })[0].qty, -3);
  eq('price series: US bare, HK padded, futures continuous, cash index', [
    yahooSymbolOf({ symbol: 'ZZS' }), yahooSymbolOf({ symbol: '981', exchange: 'SEHK', currency: 'HKD' }), yahooSymbolOf({ symbol: 'MESH7', margined: true }), yahooSymbolOf({ symbol: 'SPX', instrument: 'option', legs: [{}] })],
    ['ZZS', '0981.HK', 'ES=F', '^GSPC']);
  const { rates, sources } = ratesFrom({ 'HKD=X': { last: 7.8, lastDate: '2026-12-24' } });
  eq('rates: a read close, a hard peg when unread, each with its source', [rates.HKD, rates.AED, sources.HKD, sources.AED], [7.8, 3.6725, 'HKD=X close 2026-12-24', 'published peg']);
  eq('FX symbols only for the currencies held', fxSymbolsOf([{ currency: 'USD' }, { currency: 'HKD' }, { currency: 'hkd' }]), ['HKD=X']);
}

// ── the view ──
{
  const b = buildBook({ positions: [stk('1', 'ZZC', 100, 40, 50), stk('2', 'ZZB', 1000, 100, 100), stk('3', 'ZZA', 3672.5, 1, 1, 'AED'), stk('4', 'ZZK', 7800, 1, 1, 'HKD', 'SEHK')], asOf: '2026-12-18' });
  const rows = b.rows.map(r => r.symbol === 'ZZC' ? { ...r, book: 'core' } : r.symbol === 'ZZA' ? { ...r, book: 'income' } : r.symbol === 'ZZK' ? { ...r, book: 'tactical' } : r);
  const px = { ZZC: { last: 50, beta: 1.5 }, ZZB: { last: 100, beta: 0 }, 'ZZA.AE': { last: 1, beta: 0.1 } };
  // ZZB is not a cash equivalent here (made-up), so treat as an unlabelled share; ZZK has no beta and no rate.
  const v = riskView({ rows, px, rates: { USD: 1, AED: 3.6725 }, rateSources: { AED: 'published peg' }, nlv: 200000, now: '2026-12-20T00:00:00Z' });
  const a = Object.fromEntries(v.allocation.map(x => [x.book, x]));
  eq('allocation: core $5,000 = 2.5% of NLV; income AED 3,672.50 = $1,000', [a.core.value, a.core.pct, a.income.value], [5000, 2.5, 1000]);
  eq('a line in a currency with no rate is not valued, and is named', v.unvalued.some(x => x.startsWith('ZZK')), true);
  eq('cash is NLV less everything invested', a.cash.value, 200000 - 5000 - 1000 - 100000);
  eq('every non-USD currency is listed with its rate and source', v.fx.map(f => [f.currency, f.rate, f.source]), [['AED', 3.6725, 'published peg'], ['HKD', null, null]]);
  eq('exposure: QQQ-weighted, core at beta 1.5', v.exposure.names.find(n => n.root === 'ZZC').betaNotional, 7500);
  const s10 = v.scenarios.find(s => s.move === -0.1);
  eq('QQQ −10%: core loses 1.5 × 10% of $5,000, income 0.1 × 10% of $1,000', [s10.byBook.core, s10.byBook.income], [-750, -10]);
  eq('lines with no beta or rate are left out and named', v.excluded.map(x => x.label).includes('ZZK'), true);
  eq('the view says its currency', v.currency, 'USD');
}

// ── a hedge repriced, not drawn as a straight line ──
{
  const b = buildBook({ positions: [opt('1', 'P', 100, 1, 3, 3), opt('2', 'P', 80, -1, 1, 1)], asOf: '2026-12-18' });
  const rows = b.rows.map(r => ({ ...r, book: 'hedge' }));
  const greeks = { 'ZZQ|2027-03-19|P|100': { iv: 0.3, delta: -0.4, mark: 3 }, 'ZZQ|2027-03-19|P|80': { iv: 0.35, delta: -0.1, mark: 1 } };
  const px = { ZZQ: { last: 105, beta: 1 } };
  const v = riskView({ rows, greeks, px, nlv: 100000, now: '2026-12-20T00:00:00Z', scenarios: [-0.1, -0.5] });
  const [s10, s50] = v.scenarios;
  eq('a −10% drop: the hedge gains', s10.hedges > 0, true);
  const sp = b.rows.find(r => r.legs?.length === 2);
  if (sp) {
    eq('a −50% drop: the spread\'s gain stays under its 20-point width (×100, less what it is worth now)', s50.hedges < 2000, true);
    eq('…and the hedge lists its most', v.hedges[0].maxValue, 2000);
  }
  eq('no greeks at all: the option is left out and named', riskLine(rows[0], { px, now: '2026-12-20T00:00:00Z' }).excluded, 'no greeks for a leg');
}

// ── targets ──
{
  const t = targetsFrom({ buckets: { longTermHolds: { lo: 15, hi: 20, mid: 17.5 }, deploymentReady: { lo: 5, hi: 10, mid: 7.5 }, insurance: { lo: 0, hi: 3, mid: 1.5 }, income: { lo: 8, hi: 12, mid: 10 }, cash: { lo: 55, hi: 65, mid: 60 } } });
  eq('the Plan\'s buckets map onto the books', [t.core.lo, t.tactical.hi, t.hedge.hi, t.cash.mid], [15, 10, 3, 60]);
  eq('under, in, over', [versus(10, t.core), versus(17, t.core), versus(25, t.core), versus(null, t.core)], ['under', 'in', 'over', null]);
}


// ── the feed: cache, closes once a day, NLV from the flex note ──
{
  const { bookRiskPayload } = await import('../lib/bookRiskFeed.js');
  const b = buildBook({ positions: [stk('1', 'ZZC', 100, 40, 50)], asOf: '2026-12-18' });
  const store = { shadow: { at: 's1', asOf: '2026-12-18', rows: b.rows.map(r => ({ ...r, book: 'core' })) }, note: { nav: { value: 100000, asOf: '2026-12-18', currency: 'USD' } } };
  const closes = {}; let q = 100, z = 50;
  for (let i = 0; i < 40; i++) { const d = `2026-11-${String(1 + i % 28).padStart(2, '0')}`; const day = i < 28 ? d : `2026-12-${String(i - 27).padStart(2, '0')}`; const r = (i % 2 ? 1 : -1) * 0.01; q *= 1 + r; z *= 1 + r; closes[day] = [q, z]; }
  let reads = 0;
  const deps = { get: async (k) => store[k] ?? null, set: async (k, v) => { store[k] = v; }, greeksFor: async () => ({ ok: true, greeks: {} }),
    closesFor: async (sym) => { reads++; return Object.fromEntries(Object.entries(closes).map(([d, [a, c]]) => [d, sym === 'QQQ' ? a : c])); }, shadowKey: 'shadow', noteKey: 'note' };
  const now = new Date('2026-12-20T15:00:00Z');
  const v1 = await bookRiskPayload({ ...deps, now });
  eq('the feed builds the view: NLV from the note, core at beta 1', [v1.ok, v1.nlv, v1.exposure.names[0].beta], [true, 100000, 1]);
  const v2 = await bookRiskPayload({ ...deps, now: new Date(now.getTime() + 60e3) });
  eq('a minute later: the cached view, no new reads', [v2.cached, reads], [true, 2]);
  const v3 = await bookRiskPayload({ ...deps, now: new Date(now.getTime() + 120e3), fresh: true });
  eq('fresh: rebuilt, but the day\'s closes are kept', [!!v3.cached, reads], [false, 2]);
  eq('no book yet says why', (await bookRiskPayload({ ...deps, get: async () => null })).ok, false);
}

console.log(`\n${pass} pass, ${fail} fail`);
if (fail) process.exit(1);
