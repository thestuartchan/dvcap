// test/tradeJournal.test.mjs — dvcap as the trade journal (lib/tradeJournal.js, lib/journalBook.js,
// the Book connector's journal tools). Fake tickers and made-up trades throughout.
import { deskPlanOf, roundTripsFromFlex, dayEntriesOf, entryFromRow, kindOf, planFor, planSummary, plannedRisk, rOf, dayContext, ruleHitsFor,
         ruleSetFor, validateNote, validateRuleSet, stats, riskStats, byRuleSet, byTrader, assemble, filterEntries, monthsBetween,
         entriesFromArtifact, notesFromMarks, ONE_R_USD } from '../lib/tradeJournal.js';
import { mergeDeskPlans, buildFromStatement, importArtifact, readTradeJournal, putNote, putRuleSet, recordRuleHits, keepTodayOrders,
         ENTRIES_KEY, META_KEY, FILLS_KEY } from '../lib/journalBook.js';
import { checkBookArgs, bookRpc, BOOK_TOOLS } from '../lib/bookMcp.js';
import { derivePosition, applyRolls } from '../lib/positions.js';
import { REVIEW_REASON } from '../lib/dayTradeJournal.js';
import { CONSOLE_KEY } from '../lib/kv.js';
import { PLANS_KEY } from '../lib/plans.js';

let pass = 0, fail = 0;
const eq = (n, g, w) => { const ok = JSON.stringify(g) === JSON.stringify(w); console.log(`${ok ? '✅' : '❌'} ${n}` + (ok ? '' : `\n     got  ${JSON.stringify(g)}\n     want ${JSON.stringify(w)}`)); ok ? pass++ : fail++; };
const ok = (n, c) => eq(n, !!c, true);
const near = (a, b, e = 0.005) => Math.abs(a - b) <= e;

// A fake Redis.
const fakeKv = (seed = {}) => { const m = new Map(Object.entries(seed)); return { m, on: () => true, get: async (k) => (m.has(k) ? JSON.parse(JSON.stringify(m.get(k))) : null), set: async (k, v) => { m.set(k, JSON.parse(JSON.stringify(v))); return true; }, setEx: async (k, v) => { m.set(k, v); return true; } }; };

// A Flex order (lib/flexTrades.js parseTrades shape). Price has the commission folded in.
const opt = (o) => ({ assetCategory: 'OPT', root: 'XYZQ', symbol: 'XYZQ  261208C00651000', currency: 'USD', multiplier: 100, right: 'C', strike: 651, expiry: '2026-12-08',
  conid: '9001', commission: 1, transactionType: 'ExchTrade', ...o });

// ── 1. FLEX ROUND TRIPS ──────────────────────────────────────────────────────────────────────────
{
  const fills = [
    opt({ tradeId: 'A1:9001', orderId: 'A1', side: 'buy', qty: 2, price: 1.005, rawPrice: 1.0, date: '2026-12-08', time: '20261208;093500', openClose: 'O' }),
    opt({ tradeId: 'A2:9001', orderId: 'A2', side: 'buy', qty: 1, price: 1.205, rawPrice: 1.2, date: '2026-12-08', time: '20261208;094000', openClose: 'O' }),
    opt({ tradeId: 'A3:9001', orderId: 'A3', side: 'sell', qty: 3, price: 0.795, rawPrice: 0.8, date: '2026-12-08', time: '20261208;103000', openClose: 'C' }),
  ];
  const rts = roundTripsFromFlex(fills, []);
  eq('a 0DTE scalp in pieces is one round trip', rts.length, 1);
  const r = rts[0];
  eq('its id is the first order and contract (stable across syncs)', r.id, 'fx-A1:9001');
  eq('avg in, by size, on the printed price', r.avgIn, 1.0666667);
  eq('avg out', r.avgOut, 0.8);
  // cash in 3 × 0.795 × 100 = 238.5; cash out 2 × 1.005 × 100 + 1 × 1.205 × 100 = 321.5 → −83
  eq('P&L after commission, from cash', r.pnl, -83);
  eq('a day trade by the same rule as before', r.reason, 'opened and closed the same session');
  eq('instrument kept apart from the trade kind', [r.instrument, r.kind], ['option', null]);
  eq('times are New York stamps read as instants', r.openedAt, '2026-12-08T14:35:00.000Z');
  eq('held 55 minutes', r.holdMin, 55);
  eq('it is an entry', dayEntriesOf(rts).length, 1);
}
{
  // Held from before the window: the statement's position is the end of the window, so the walk
  // starts where IBKR actually was. A scalp on top of a held position is not a round trip.
  const fills = [
    opt({ tradeId: 'B1:9001', orderId: 'B1', side: 'buy', qty: 1, price: 2, rawPrice: 2, date: '2026-12-08', time: '20261208;100000', openClose: 'O' }),
    opt({ tradeId: 'B2:9001', orderId: 'B2', side: 'sell', qty: 1, price: 2.5, rawPrice: 2.5, date: '2026-12-08', time: '20261208;110000', openClose: 'C' }),
  ];
  eq('a scalp on a held position is not a round trip', roundTripsFromFlex(fills, [{ conid: '9001', qty: 4 }]).length, 0);
  eq('flat at the end and flat at the start: it is', roundTripsFromFlex(fills, []).length, 1);
  // A spread (one order, two contracts) is the console's.
  const spread = [opt({ tradeId: 'S1:9001', orderId: 'S1', side: 'buy', qty: 1, price: 1, rawPrice: 1, date: '2026-12-08', time: '20261208;100000', openClose: 'O' }),
                  opt({ tradeId: 'S1:9002', orderId: 'S1', conid: '9002', strike: 655, side: 'sell', qty: 1, price: 0.5, rawPrice: 0.5, date: '2026-12-08', time: '20261208;100000', openClose: 'O' }),
                  opt({ tradeId: 'S2:9001', orderId: 'S2', side: 'sell', qty: 1, price: 1.2, rawPrice: 1.2, date: '2026-12-08', time: '20261208;110000', openClose: 'C' })];
  eq('a spread order is never one', roundTripsFromFlex(spread, []).length, 0);
}
{
  // 1DTE bought late, carried a night, closed next morning: still the day's decision.
  const fills = [
    opt({ tradeId: 'C1:9003', orderId: 'C1', conid: '9003', expiry: '2026-12-09', side: 'buy', qty: 5, price: 0.5, rawPrice: 0.5, date: '2026-12-08', time: '20261208;155500', openClose: 'O' }),
    opt({ tradeId: 'C2:9003', orderId: 'C2', conid: '9003', expiry: '2026-12-09', side: 'sell', qty: 2, price: 0.7, rawPrice: 0.7, date: '2026-12-09', time: '20261209;093100', openClose: 'C' }),
    opt({ tradeId: 'C3:9003', orderId: 'C3', conid: '9003', expiry: '2026-12-09', side: 'sell', qty: 3, price: 0.9, rawPrice: 0.9, date: '2026-12-09', time: '20261209;100000', openClose: 'C' }),
  ];
  const [r] = roundTripsFromFlex(fills, []);
  eq('partial exits across two days are one round trip', [r.fills, r.date, r.closeDate], [3, '2026-12-08', '2026-12-09']);
  eq('its exit average weighs the pieces', r.avgOut, 0.82);
  eq('carried at 1 DTE: a day trade', r.reason, 'opened at 1 DTE, carried overnight');
  // A 20 DTE option on a root the console takes, held overnight: the console row is its entry.
  const swing = fills.map(f => ({ ...f, expiry: '2026-12-28', root: 'XYZR' }));
  const rs = roundTripsFromFlex(swing, []);
  eq('held back for a tick under the old rule…', rs[0].reason, REVIEW_REASON);
  eq('…but not an entry here: the console row is', dayEntriesOf(rs).length, 0);
}
{
  // Expiry: the broker books the close at 0, which is the whole premium lost.
  const fills = [
    opt({ tradeId: 'E1:9004', orderId: 'E1', conid: '9004', side: 'buy', qty: 2, price: 0.31, rawPrice: 0.3, date: '2026-12-08', time: '20261208;150000', openClose: 'O' }),
    opt({ tradeId: 'E2:9004', orderId: 'E2', conid: '9004', side: 'sell', qty: 2, price: 0, rawPrice: 0, commission: 0, transactionType: 'BookTrade', date: '2026-12-08', time: '20261208;162000', openClose: 'C' }),
  ];
  const [r] = roundTripsFromFlex(fills, []);
  eq('expired worthless: the premium and commission lost', [r.pnl, r.expired], [-62, true]);
}

// ── 2. A CLOSED CONSOLE ROW, ITS PLAN AND ITS R ──────────────────────────────────────────────────
const spreadRow = { id: 'XYZW-1211-ps', symbol: 'XYZW', currency: 'USD', multiplier: 100, side: 'long', tag: 'swing',
  legs: [{ right: 'P', strike: 48.5, expiry: '2026-12-11', side: 'long', ratio: 1 }, { right: 'P', strike: 45, expiry: '2026-12-11', side: 'short', ratio: 1 }],
  fills: [{ side: 'buy', qty: 6, price: 1.1, date: '2026-12-01', tradeId: 'T1' }, { side: 'buy', qty: 4, price: 1.2, date: '2026-12-02', tradeId: 'T2' },
          { side: 'sell', qty: 4, price: 2.15, date: '2026-12-04', tradeId: 'T3' }, { side: 'sell', qty: 6, price: 1.6, date: '2026-12-10', tradeId: 'T4' }] };
const withDerived = (r) => applyRolls([{ ...r, derived: derivePosition(r.fills, { multiplier: r.multiplier, side: r.side }) }])[0];
const plan = { id: 'pl1', state: 'closed', qty: 10, filled: 10, stagedAt: '2026-12-01T13:00:00Z', thesis: 'made-up thesis', wrongIf: { level: 52, symbol: 'NASDAQ:XYZW' }, stop: null, tp: { text: 'half at 2.15' }, sleeve: 'trading', source: 'own',
  legs: [{ kind: 'option', symbol: 'XYZW', right: 'P', strike: 48.5, expiry: '2026-12-11', side: 'long', ratio: 1 }, { kind: 'option', symbol: 'XYZW', right: 'P', strike: 45, expiry: '2026-12-11', side: 'short', ratio: 1 }] };
{
  const e = entryFromRow(withDerived(spreadRow));
  eq('a closed spread is one entry', [e.id, e.instrument, e.legs.length], ['cr-XYZW-1211-ps', 'option spread', 2]);
  eq('its dates are its first and last fill', [e.date, e.closeDate], ['2026-12-01', '2026-12-10']);
  eq('avg in across the two buys', e.avgIn, 1.14);
  eq('both exits shown: the partial at 2.15 and the final', e.exits.map(x => x.price), [2.15, 1.6]);
  // realised: (2.15 − 1.14) × 4 × 100 + (1.6 − 1.14) × 6 × 100 = 404 + 276 = 680
  eq('P&L from the console', e.pnl, 680);
  eq('a swing by its sleeve and length', kindOf(e), 'swing');
  const p = planFor(e, { pl1: plan });
  eq('the plan whose contracts it traded', p?.id, 'pl1');
  const risk = plannedRisk({ ...e, kind: 'swing' }, p);
  eq('a debit spread risks the debit paid', [risk.usd, risk.basis], [1140, 'debit paid']);
  eq('R from the plan', rOf(e.pnlUsd, risk), 0.6);
  eq('the console\'s own choice wins (no plan)', planFor({ ...e, planId: null }, { pl1: plan }), null);
  eq('a plan staged after the trade opened is not its plan', planFor(e, { pl1: { ...plan, stagedAt: '2026-12-05T13:00:00Z' } }), null);
}
{
  // A plan matched to a partially filled order: 3,340 of 10,000 shares.
  const row = { id: 'XYZD-flex-1', symbol: 'XYZD.AE', currency: 'AED', multiplier: 1, side: 'long', tags: [],
    fills: [{ side: 'buy', qty: 3340, price: 3.76, date: '2026-12-02', tradeId: 'U1' }, { side: 'sell', qty: 3340, price: 3.95, date: '2026-12-09', tradeId: 'U2' }] };
  const e = entryFromRow(withDerived(row));
  const pl = { id: 'pl2', state: 'partial', qty: 10000, filled: 3340, stagedAt: '2026-12-01T05:00:00Z', stop: { level: 3.5 }, legs: [{ kind: 'stock', symbol: 'XYZD.AE', currency: 'AED', side: 'long', ratio: 1 }] };
  const p = planFor(e, { pl2: pl });
  eq('a partly filled plan still matches', p?.id, 'pl2');
  eq('…and says how much of it filled', planSummary(p).filledPct, 33);
  const risk = plannedRisk(e, p);
  eq('a share stop on its own price: (entry − stop) × size, in dollars', [risk.basis, Math.round(risk.usd)], ['plan stop', Math.round(0.26 * 3340 / 3.6725)]);
  eq('UAE dirhams converted at the peg', e.pnlUsd, Math.round(0.19 * 3340 / 3.6725 * 100) / 100);
  eq('the UAE sleeve is a hold', kindOf(e), 'hold');
}
{
  const e = { pnlUsd: -1000, kind: 'day', instrument: 'option', qty: 1, avgIn: 1, multiplier: 100, ccy: 'USD' };
  eq('no plan: Stu\'s 1R', plannedRisk(e, null), { usd: ONE_R_USD, basis: '1R: no plan' });
  eq('…so −$1,000 is −0.5R', rOf(-1000, plannedRisk(e, null)), -0.5);
  // A day trade with no plan, closed while a day-trading sleeve row was in force: that row's 1R (made-up figures).
  const SL = [{ from: '2026-06-01', capital: 1000, riskPct: 0.05 }, { from: '2026-07-01', capital: 4000, riskPct: 0.01 }];
  eq('day trade, no plan, sleeve in force: the sleeve\'s 1R', plannedRisk({ ...e, kind: 'day', closeDate: '2026-06-10' }, null, { sleeves: SL }), { usd: 50, basis: '1R: the day-trading sleeve from 2026-06-01 (no plan)' });
  eq('…the later row from its date', plannedRisk({ ...e, kind: 'day', closeDate: '2026-07-01' }, null, { sleeves: SL }).usd, 40);
  eq('…before the first row, and for a swing: Stu\'s 1R', [plannedRisk({ ...e, kind: 'day', closeDate: '2026-05-29' }, null, { sleeves: SL }).usd, plannedRisk({ ...e, kind: 'swing', closeDate: '2026-06-10' }, null, { sleeves: SL }).usd], [ONE_R_USD, ONE_R_USD]);
  eq('a family tag wins', kindOf({ source: 'console', tags: ['family'], date: '2026-11-01', closeDate: '2026-11-20' }), 'family');
  eq('a hedge sleeve', kindOf({ source: 'console', sleeve: 'hedges', date: '2026-11-01', closeDate: '2026-11-20' }), 'hedge');
  eq('a swing kept 30 days is a hold', kindOf({ source: 'console', sleeve: 'trading', date: '2026-10-01', closeDate: '2026-11-05' }), 'hold');
  eq('a console card opened and closed the same day is a day trade', kindOf({ source: 'console', sleeve: 'trading', date: '2026-11-05', closeDate: '2026-11-05' }), 'day');
}

// ── 3. CONTEXT, RULE HITS, RULE SETS ─────────────────────────────────────────────────────────────
{
  const rows = [{ date: '2026-12-07', target: '2026-12-08', plans: { verdict: 'check', p: 0.43 }, lean: 'off', rows: { cushion: { v: 17.46 } },
    call: { QQQ: { median_r: 0.97, p1: 0.46, zone: 'selective' }, SPY: { median_r: 0.92, p1: 0.42, zone: 'selective' } } }];
  const c = dayContext({ kind: 'day', instrument: 'option', date: '2026-12-08' }, rows);
  eq('that morning\'s Daily Read call is attached', [c.plans, c.QQQ.medianR, c.QQQ.p1, c.cushionPct], ['check', 0.97, 0.46, 17.46]);
  eq('…only to an option day trade', dayContext({ kind: 'swing', instrument: 'option', date: '2026-12-08' }, rows), null);
  const hits = { 'XYZW-1211-ps': [{ date: '2026-11-30', ruleId: 'old', kind: 'stop', state: 'hit' }, { date: '2026-12-04', ruleId: 'plan-tp', kind: 'tp', state: 'hit', text: 'half at 2.15' }] };
  eq('rules that fired while it was open', ruleHitsFor({ rowId: 'XYZW-1211-ps', date: '2026-12-01', closeDate: '2026-12-10' }, hits).map(h => h.rule), ['plan-tp']);
  const sets = [{ id: 'a', date: '2026-10-06', name: 'v1' }, { id: 'b', date: '2026-11-14', name: 'v2' }];
  eq('the rule set in force at the close', ruleSetFor({ closeDate: '2026-11-20' }, sets).name, 'v2');
  eq('a note is Stu\'s fields only', validateNote({ id: 'x', rank: 1 }).error, 'unknown argument: rank');
  eq('a lesson is at most 200 characters', !!validateNote({ id: 'x', lesson: 'a'.repeat(201) }).error, true);
  eq('tags are short words', validateNote({ id: 'x', tags: ['Chased Entry', 'fomo'] }).note.tags, ['chased-entry', 'fomo']);
  eq('a copy tick wins over not-a-copy', validateNote({ id: 'x', copy: true, notCopy: true }).note.notCopy, false);
  eq('a rule set needs a date and name', !!validateRuleSet({ name: 'v3' }).error, true);
  eq('delete by id', validateRuleSet({ id: 'b', delete: true }).del, 'b');
}

// ── 4. THE STATS (the page's maths) ──────────────────────────────────────────────────────────────
{
  const ts = [{ pnlUsd: 300, closeDate: '2026-11-02', r: 0.15 }, { pnlUsd: -100, closeDate: '2026-11-02', r: -0.05 }, { pnlUsd: -400, closeDate: '2026-11-03' }, { pnlUsd: 500, closeDate: '2026-11-04', copy: true, from: 'Desk A' }];
  const s = stats(ts);
  eq('net, wins, losses, win rate', [s.net, s.wins, s.losses, s.winRate], [300, 2, 2, 0.5]);
  eq('profit factor = gross won ÷ gross lost', s.pf, 1.6);
  eq('avg win / loss, per trade, per day', [s.avgWin, s.avgLoss, s.perTrade, s.perDay], [400, -250, 75, 100]);
  const rk = riskStats(ts);
  // days: +200, −400, +500 → cum 200, −200, 300; drawdown −400 from 2 Nov, recovered
  eq('max drawdown by trading day, and recovered', [rk.maxDrawdown, rk.ddFrom, rk.ddTo, rk.recovered], [-400, '2026-11-02', '2026-11-03', true]);
  const mean = 100, down = Math.sqrt((0 + 160000 + 0) / 3);
  ok('Sortino: mean day ÷ downside deviation × √252', near(rk.sortino, +(mean / down * Math.sqrt(252)).toFixed(2)));
  eq('by trader', byTrader(ts), [{ trader: 'Desk A', trades: 1, winRate: 1, net: 500 }]);
  const per = byRuleSet(ts, [{ date: '2026-11-03', name: 'v2' }], { today: '2026-11-05' });
  eq('by rule set: periods and the change in per-trade P&L', per.map(p => [p.name, p.trades, p.net, p.perTradeChange]), [['Before any rule set', 2, 200, null], ['v2', 2, 100, -50]]);
}

// ── 5. ASSEMBLY: COPY MARKS, NOT-A-COPY, PROVISIONAL ─────────────────────────────────────────────
{
  const weeks = [{ week: '2026-W45', trades: [
    { id: 'ib-1', venue: 'IBKR', source: 'ibkr', kind: 'option', symbol: 'XYZQ 2026-11-03 600C', underlying: 'XYZQ', contract: 'XYZQ 2026-11-03 600C', side: 'long', qty: 1, pnl: 120, pnlUsd: 120, ccy: 'USD', date: '2026-11-03', closeDate: '2026-11-03', reason: 'opened and closed the same session' },
    { id: 'ib-2', venue: 'IBKR', source: 'ibkr', kind: 'option', symbol: 'XYZR 2026-11-20 50C', underlying: 'XYZR', contract: 'XYZR 2026-11-20 50C', side: 'long', qty: 1, pnl: -80, pnlUsd: -80, ccy: 'USD', date: '2026-11-03', closeDate: '2026-11-05', reason: REVIEW_REASON },
    { id: 'ib-3', venue: 'IBKR', source: 'ibkr', kind: 'stock', symbol: 'XYZS', underlying: 'XYZS', side: 'long', qty: 10, pnl: 40, pnlUsd: 40, ccy: 'USD', date: '2026-11-06', closeDate: '2026-11-06', reason: 'opened and closed the same session' }] }];
  const marks = { 'ib-1': { copy: true, from: 'Desk A', at: 'x' }, 'ib-2': { copy: false, from: '', notCopy: true } };
  const stored = entriesFromArtifact(weeks, { until: '2026-11-30' });
  const all = assemble({ stored, notes: notesFromMarks(marks) });
  eq('copy marks survive the import', all.find(e => e.id === 'ib-1').copy && all.find(e => e.id === 'ib-1').from, 'Desk A');
  eq('a held-back trade ticked not a copy stays out', all.some(e => e.id === 'ib-2'), false);
  eq('imported history is day kind, its instrument kept', [all[0].kind, all[0].instrument], ['day', 'option']);
  eq('own scope leaves the copy out', filterEntries(all, { scope: 'own' }).map(e => e.id), ['ib-3']);
  // Same-day provisional, then the statement: replaced, not duplicated.
  const prov = [{ id: 'fx-A1:9001', source: 'flex', instrument: 'option', reason: 'opened and closed the same session', pnlUsd: -80, closeDate: '2026-12-08', date: '2026-12-08' }];
  const before = assemble({ provisional: prov });
  eq('today\'s round trip shows as provisional', [before.length, before[0].provisional], [1, true]);
  const after = assemble({ stored: [{ ...prov[0], pnlUsd: -83 }], provisional: prov });
  eq('the statement\'s entry replaces it', [after.length, after[0].provisional ?? false, after[0].pnlUsd], [1, false, -83]);
  // A console card taken flat the same day and a stored round trip of the same fills: one entry.
  const card = withDerived({ id: 'XYZQ-card', symbol: 'XYZQ', currency: 'USD', multiplier: 1, side: 'long', fills: [{ side: 'buy', qty: 1, price: 10, date: '2026-12-08', tradeId: 'K1' }, { side: 'sell', qty: 1, price: 11, date: '2026-12-08', tradeId: 'K2' }] });
  const both = assemble({ stored: [{ id: 'fx-K1', source: 'flex', reason: 'opened and closed the same session', tradeIds: ['K1', 'K2'], closeDate: '2026-12-08', date: '2026-12-08', pnlUsd: 1 }], rows: [card] });
  eq('the same trade from the console and the statement is one entry', both.map(e => e.id), ['fx-K1']);
  // Before the cutover the import is the record of same-day trades: a console card for the same
  // underlying that day is dropped (its fill ids differ from the import's), one for another kept.
  const imp = [{ id: 'ib-X1', source: 'artifact', kind: 'day', underlying: 'XYZQ', symbol: 'XYZQ 2026-11-25 50C', closeDate: '2026-11-25', date: '2026-11-25', pnlUsd: 3 }];
  const sameDay = (id, sym, d) => withDerived({ id, symbol: sym, currency: 'USD', multiplier: 1, side: 'long', fills: [{ side: 'buy', qty: 1, price: 10, date: d, tradeId: id + 'a' }, { side: 'sell', qty: 1, price: 11, date: d, tradeId: id + 'b' }] });
  const pre = assemble({ stored: imp, rows: [sameDay('XYZQ-c1', 'XYZQ', '2026-11-25'), sameDay('ABCQ-c1', 'ABCQ', '2026-11-25')], cutover: '2026-12-01' });
  eq('a same-day console card the import already holds is dropped; another underlying is kept', pre.map(e => e.id).sort(), ['cr-ABCQ-c1', 'ib-X1']);
  const post = assemble({ stored: [{ ...imp[0], closeDate: '2026-12-03', date: '2026-12-03' }], rows: [sameDay('XYZQ-c2', 'XYZQ', '2026-12-03')], cutover: '2026-12-01' });
  eq('…after the cutover the console card stays', post.length, 2);
  eq('a same-day split of a card tagged swing stays a swing', kindOf({ source: 'console', date: '2026-10-14', closeDate: '2026-10-14', tags: ['swing', 'split'] }), 'swing');
  eq('…an untagged same-day card is a day trade', kindOf({ source: 'console', date: '2026-10-14', closeDate: '2026-10-14', tags: [] }), 'day');
  // No staged plan: the Desk card its console row was tracked under stands in, kept past the close.
  const card2 = { deskId: 'xyzq-dec', dvcapId: 'XYZQ-sw1', name: 'XYZQ put spread', rules: [
    { id: 'stop', kind: 'stop', level: 52, symbol: 'NASDAQ:XYZQ', text: 'close above 52' }, { id: 'tp', kind: 'tp', level: 44, symbol: 'NASDAQ:XYZQ', text: 'close below 44' }] };
  const kept = mergeDeskPlans({}, { at: '2026-12-05T21:00:00Z', positions: [card2] }, new Date('2026-12-05T21:00:00Z'));
  const later = mergeDeskPlans(kept, { at: '2026-12-11T21:00:00Z', positions: [] }, new Date('2026-12-11T21:00:00Z'));
  eq('a Desk card\'s rules are kept after the mirror drops it', Object.keys(later), ['XYZQ-sw1']);
  const closedToo = mergeDeskPlans({}, { at: '2026-12-11T21:00:00Z', positions: [], closed: [{ ...card2, dvcapId: 'XYZQ-sw2', group: 'closed' }] }, new Date('2026-12-11T21:00:00Z'));
  eq('…and rules saved on a card already closed are kept too', Object.keys(closedToo), ['XYZQ-sw2']);
  const dp = deskPlanOf(later['XYZQ-sw1'], later['XYZQ-sw1'].at);
  eq('…as a plan: stop, take-profit, wrong-if', [dp.id, dp.stop.level, dp.tp.level, dp.wrongIf, dp.source], ['desk:xyzq-dec', 52, 44, 'close above 52', 'desk']);
  eq('a card with no rules is no plan', deskPlanOf({ deskId: 'empty', rules: [] }), null);
  const spread = { id: 'cr-XYZQ-sw1', rowId: 'XYZQ-sw1', source: 'console', kind: 'swing', instrument: 'option spread', side: 'long', qty: 2, multiplier: 100, avgIn: 1.5, ccy: 'USD', pnlUsd: 150,
    legs: [{ right: 'P', strike: 50, side: 'long' }, { right: 'P', strike: 46, side: 'short' }], date: '2026-12-04', closeDate: '2026-12-10', tradeIds: [] };
  const withDesk = assemble({ stored: [spread], deskPlans: { 'XYZQ-sw1': dp } })[0];
  eq('an entry with no staged plan takes its Desk card\'s', [withDesk.plan?.planId, withDesk.plan?.deskId, withDesk.rBasis, withDesk.r], ['desk:xyzq-dec', 'xyzq-dec', 'debit paid', 0.5]);
  eq('…a console "no plan" correction still wins', assemble({ stored: [{ ...spread, planId: null }], deskPlans: { 'XYZQ-sw1': dp } })[0].plan, null);
  // Anchors and the 14-day expiry of an unticked held-back option.
  const held = [{ id: 'ib-0001de5e.6b07622f.01.01', source: 'artifact', kind: 'day', reason: REVIEW_REASON, closeDate: '2026-11-20', date: '2026-11-19', pnlUsd: 5 }];
  eq('an entry carries a link-safe anchor', assemble({ stored: held })[0].anchor, 'j-ib-0001de5e-6b07622f-01-01');
  eq('an unticked held-back option leaves after 14 days', assemble({ stored: held, today: '2026-12-10' }).length, 0);
  eq('…a ticked one stays', assemble({ stored: held, notes: { [held[0].id]: { copy: true } }, today: '2026-12-10' }).length, 1);
  eq('instrument filter', filterEntries([{ instrument: 'option spread', closeDate: 'x' }, { instrument: 'stock', closeDate: 'x' }], { instrument: 'option' }).length, 1);
  eq('months between', monthsBetween('2026-11-15', '2027-01-02'), ['2026-11', '2026-12', '2027-01']);
}

// ── 6. THE STORE ─────────────────────────────────────────────────────────────────────────────────
{
  const kv = fakeKv();
  const weeks = [{ week: '2026-W48', trades: [
    { id: 'ib-9', venue: 'IBKR', source: 'ibkr', kind: 'option', symbol: 'XYZQ 2026-11-24 590P', underlying: 'XYZQ', contract: 'XYZQ 2026-11-24 590P', side: 'long', qty: 2, pnl: -210.5, pnlUsd: -210.5, ccy: 'USD', date: '2026-11-24', closeDate: '2026-11-24', reason: 'opened and closed the same session' },
    { id: 'ib-10', venue: 'IBKR', source: 'ibkr', kind: 'option', symbol: 'XYZQ 2026-12-05 600C', underlying: 'XYZQ', contract: 'XYZQ 2026-12-05 600C', side: 'long', qty: 1, pnl: 55, pnlUsd: 55, ccy: 'USD', date: '2026-12-05', closeDate: '2026-12-05', reason: 'opened and closed the same session' }] }];
  const imp = await importArtifact({ weeks, marks: { 'ib-9': { copy: true, from: 'Desk B' } }, rules: { r1: { date: '2026-11-14', name: 'v2', note: 'made-up' } }, cutover: '2026-12-04' }, { kv });
  eq('import: entries up to the cutover only, and each month\'s net to check', [imp.entries, imp.monthly], [1, { '2026-11': { n: 1, netUsd: -210.5 } }]);
  eq('import is idempotent', (await importArtifact({ weeks, cutover: '2026-12-04' }, { kv })).entries, 1);
  eq('import keeps the cutover', (await kv.get(META_KEY)).cutover, '2026-12-04');
  // The nightly build: orders after the cutover become entries; the import's are untouched.
  const orders = [
    opt({ tradeId: 'A1:9001', orderId: 'A1', side: 'buy', qty: 1, price: 1.005, rawPrice: 1, date: '2026-12-08', time: '20261208;093500', openClose: 'O' }),
    opt({ tradeId: 'A3:9001', orderId: 'A3', side: 'sell', qty: 1, price: 0.795, rawPrice: 0.8, date: '2026-12-08', time: '20261208;103000', openClose: 'C' }),
    opt({ tradeId: 'Z1:9009', orderId: 'Z1', conid: '9009', side: 'buy', qty: 1, price: 1, rawPrice: 1, date: '2026-12-03', time: '20261203;100000', openClose: 'O' }),
    opt({ tradeId: 'Z2:9009', orderId: 'Z2', conid: '9009', side: 'sell', qty: 1, price: 2, rawPrice: 2, date: '2026-12-03', time: '20261203;110000', openClose: 'C' }),
  ];
  const b = await buildFromStatement({ orders, positions: [], asOf: '2026-12-08', kv });
  eq('build: one entry after the cutover (the 3 Dec one is the import\'s to keep)', [b.ok, b.entries], [true, 1]);
  eq('orders kept by month', Object.keys(await kv.get(FILLS_KEY('2026-12'))).length, 4);
  const b2 = await buildFromStatement({ orders, positions: [], asOf: '2026-12-08', kv });
  eq('a rebuild does not duplicate', [b2.entries, Object.keys(await kv.get(ENTRIES_KEY('2026-12'))).length], [1, 1]);
  // Stu's fields, rule sets, rule hits.
  eq('a note is written', (await putNote({ id: 'fx-A1:9001', lesson: 'Waited for the 10:00 checkpoint.', tags: ['patience'] }, { kv })).ok, true);
  eq('a note keeps fields left out', (await putNote({ id: 'fx-A1:9001', copy: false }, { kv })).note.lesson, 'Waited for the 10:00 checkpoint.');
  eq('a bad note is refused', (await putNote({ id: 'fx-A1:9001', pnl: 5 }, { kv })).ok, false);
  eq('a rule set is added', (await putRuleSet({ date: '2026-12-08', name: 'v3' }, { kv })).count, 2);
  eq('and deleted', (await putRuleSet({ id: 'r1', delete: true }, { kv })).count, 1);
  const checks = { today: '2026-12-08', positions: [{ deskId: 'd1', dvcapId: 'XYZW-1211-ps', rules: [{ id: 'plan-tp', kind: 'tp', state: 'hit', text: 'tp' }, { id: 'x', kind: 'stop', state: 'ok' }] }] };
  eq('a hit is kept against its row', (await recordRuleHits(checks, { kv })).added, 1);
  eq('once per rule per day', (await recordRuleHits(checks, { kv })).added, 0);
  // Read: the console's closed spread, the stored day trade, a provisional one, with notes.
  await kv.set(CONSOLE_KEY, { rows: [spreadRow] });
  await kv.set(PLANS_KEY, { plans: { pl1: plan } });
  await keepTodayOrders([opt({ tradeId: 'P1:9010', orderId: 'P1', conid: '9010', side: 'buy', qty: 1, price: 2, rawPrice: 2, date: '2026-12-10', time: '20261210;100000', openClose: 'O' }),
                         opt({ tradeId: 'P2:9010', orderId: 'P2', conid: '9010', side: 'sell', qty: 1, price: 2.5, rawPrice: 2.5, date: '2026-12-10', time: '20261210;101500', openClose: 'C' })], { today: '2026-12-10', at: 'x', kv });
  const j = await readTradeJournal({ from: '2026-11-01', to: '2026-12-10', kv, now: new Date('2026-12-10T18:00:00Z') });
  eq('get_journal: imported, built, console and provisional entries', j.entries.map(e => e.id).sort(), ['cr-XYZW-1211-ps', 'fx-A1:9001', 'fx-P1:9010', 'ib-9']);
  const sp = j.entries.find(e => e.id === 'cr-XYZW-1211-ps');
  eq('the spread carries its plan, R and the rule that fired', [sp.plan.planId, sp.r, sp.ruleHits.length, sp.kind], ['pl1', 0.6, 1, 'swing']);
  eq('the day trade carries Stu\'s lesson', j.entries.find(e => e.id === 'fx-A1:9001').lesson, 'Waited for the 10:00 checkpoint.');
  eq('the copy mark on the imported trade', j.entries.find(e => e.id === 'ib-9').from, 'Desk B');
  eq('the summary is server-side', [j.summary.n, j.summary.byKind.swing.n, j.summary.copy.n], [4, 1, 1]);
  eq('kind filter', (await readTradeJournal({ from: '2026-11-01', to: '2026-12-10', kind: 'day', kv, now: new Date('2026-12-10T18:00:00Z') })).count, 3);
}

// ── 7. THE CONNECTOR ─────────────────────────────────────────────────────────────────────────────
{
  ok('the journal tools are listed', ['get_journal', 'put_journal_note', 'put_rule_set', 'put_journal_import', 'put_journal_rebuild'].every(n => BOOK_TOOLS.some(t => t.name === n)));
  eq('get_journal: a bad kind is refused', checkBookArgs('get_journal', { kind: 'scalp' }).error, 'kind: day, swing, hold, hedge or family');
  eq('get_journal: an unknown argument is refused', checkBookArgs('get_journal', { limit: 5 }).error, 'unknown argument: limit');
  eq('get_journal: defaults', checkBookArgs('get_journal', {}).args, { from: null, to: null, kind: null, scope: 'all', instrument: null, withEntries: true });
  eq('get_journal: a bad instrument is refused', checkBookArgs('get_journal', { instrument: 'bond' }).error, 'instrument: option, stock or future');
  eq('import needs the cutover', checkBookArgs('put_journal_import', { weeks: [] }).error, 'weeks (a list) and cutover (YYYY-MM-DD) are required');
  const call = (name, args, journal) => bookRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, { snapshot: async () => [], journal });
  const r = await call('put_journal_note', { id: 'x', lesson: 'ok' }, { putNote: async (a) => ({ ok: true, id: a.id }) });
  eq('a note goes through to the store', JSON.parse(r.result.content[0].text).id, 'x');
  const r2 = await call('put_journal_note', { id: 'x' }, { putNote: async () => ({ ok: false, why: 'note store unavailable' }) });
  eq('a store refusal comes back as a tool error', [r2.result.isError, r2.result.content[0].text], [true, 'note store unavailable']);
  const r3 = await call('get_journal', {}, null);
  eq('no journal wired: a clear error', r3.result.content[0].text, 'journal unavailable');
}

// ── a currency with no fixed rate converts at IBKR's own rate (currency audit, 27 Dec 2026) ──
{
  const fut = (o) => ({ assetCategory: 'FUT', root: 'ZZN', symbol: 'ZZNH7', currency: 'JPY', multiplier: 10, conid: '9101', commission: 0, transactionType: 'ExchTrade', ...o });
  const fills = [
    fut({ tradeId: 'J1:9101', orderId: 'J1', side: 'sell', qty: 1, price: 50000, rawPrice: 50000, date: '2026-12-08', time: '20261208;093500', openClose: 'O', fxRateToBase: 0.0066 }),
    fut({ tradeId: 'J2:9101', orderId: 'J2', side: 'buy', qty: 1, price: 49000, rawPrice: 49000, date: '2026-12-08', time: '20261208;103000', openClose: 'C', fxRateToBase: 0.0065 }),
  ];
  const [r] = roundTripsFromFlex(fills, []);
  eq('a yen trade: ¥10,000 at IBKR\'s closing-fill rate is $65, and says so', [r.pnl, r.ccy, r.pnlUsd, r.fxSource], [10000, 'JPY', 65, 'IBKR fxRateToBase']);
  const s = stats([{ pnlUsd: 100, closeDate: '2026-12-08' }, { pnlUsd: null, pnl: 5, closeDate: '2026-12-08' }]);
  eq('a trade with no USD figure is left out of the stats, not counted as $0', [s.n, s.winRate, s.net], [1, 1, 100]);
}

{
  const es = [{ kind: 'day', closeDate: '2026-12-01' }, { kind: 'swing', closeDate: '2026-12-01' }, { kind: 'hedge', closeDate: '2026-12-01' }];
  eq('filter: a list of kinds (everything but day trades)', filterEntries(es, { kind: ['swing', 'hedge'] }).map(e => e.kind), ['swing', 'hedge']);
  const ex = [{ kind: 'day', closeDate: '2026-12-01', instrument: 'option', ccy: 'USD', side: 'long' }, { kind: 'hold', closeDate: '2026-12-01', instrument: 'stock', ccy: 'HKD', side: 'long' },
    { kind: 'swing', closeDate: '2026-12-01', instrument: 'future', ccy: 'JPY', side: 'short' }, { kind: 'hold', closeDate: '2026-12-01', instrument: 'option spread', ccy: 'AED', side: 'short' }];
  eq('filter: types, a spread is an option', filterEntries(ex, { instrument: ['option'] }).map(e => e.ccy), ['USD', 'AED']);
  eq('filter: markets by currency', filterEntries(ex, { market: ['HK', 'Japan'] }).map(e => e.kind), ['hold', 'swing']);
  eq('filter: sides', filterEntries(ex, { side: 'short' }).length, 2);
  eq('filter: combined', filterEntries(ex, { instrument: ['option', 'stock'], side: ['long'] }).length, 2);
  eq('filter: one kind, and an empty list means all', [filterEntries(es, { kind: 'day' }).length, filterEntries(es, { kind: [] }).length], [1, 3]);
}

console.log(fail ? `\n❌ ${fail} FAILED (${pass} passed)` : `\n✅ ALL ${pass} PASSED`);
process.exit(fail ? 1 : 0);
