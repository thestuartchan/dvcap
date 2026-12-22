// test/bookPublish.test.mjs — Book v2 goes live: the console's open rows from IBKR (switch-over, 21 Dec 2026).
// Made-up tickers, contracts and sizes only.
import { publishBook, closeOf, rowContracts } from '../lib/bookPublish.js';
import { emptyNotes, buildBook } from '../lib/bookEngine.js';
let pass = 0, fail = 0;
const eq = (n, g, w) => { const ok = JSON.stringify(g) === JSON.stringify(w); console.log(`${ok ? '✅' : '❌'} ${n}` + (ok ? '' : `  got ${JSON.stringify(g)} want ${JSON.stringify(w)}`)); ok ? pass++ : fail++; };

const opt = (conid, root, putCall, strike, qty, cost, { expiry = '20270319', mark = null } = {}) =>
  ({ markPrice: mark, conid, symbol: `${root} ${expiry} ${strike}${putCall}`, root, assetCategory: 'OPT', currency: 'USD', qty, multiplier: 100,
     costBasisPrice: cost, openDate: '2026-12-01', expiry, strike, putCall });
const stk = (conid, root, qty, cost) => ({ conid, symbol: root, root, assetCategory: 'STK', currency: 'USD', qty, multiplier: 1, costBasisPrice: cost, openDate: '2026-11-02' });
const row = (id, symbol, side, fills, extra = {}) => ({ id, symbol, side, multiplier: 1, fills, ...extra });
const NOW = new Date('2026-12-22T12:00:00Z');

const notes = { ...emptyNotes(), groups: { 'ZZQ-spread': { legs: [{ conid: '11', ratio: 1, sign: 1 }, { conid: '12', ratio: 1, sign: -1 }], thesis: 'made-up v2 thesis' } },
  singles: { '21': { id: 'ZZA-open', thesis: 'made-up' } } };
const positions = [opt('11', 'ZZQ', 'P', 120, 3, 10), opt('12', 'ZZQ', 'P', 100, -3, 4), stk('21', 'ZZA', 150, 20)];
const consoleRows = [
  row('ZZA-open', 'ZZA', 'long', [{ id: 'f1', date: '2026-11-02', side: 'buy', qty: 100, price: 20, tradeId: 't-1' }], { thesis: 'made-up, edited on the console', levels: [{ kind: 'stop', at: 18 }] }),
  row('ZZQ-spread', 'ZZQ', 'long', [{ id: 'f1', date: '2026-12-01', side: 'buy', qty: 2, price: 6 }], { thesis: 'made-up v2 thesis' }),
  row('ZZOLD-done', 'ZZOLD', 'long', [{ id: 'f1', date: '2026-10-01', side: 'buy', qty: 5, price: 10 }, { id: 'f2', date: '2026-10-05', side: 'sell', qty: 5, price: 12 }]),
  row('ZZB-open', 'ZZB', 'long', [{ id: 'f1', date: '2026-11-03', side: 'buy', qty: 40, price: 50 }], { conids: ['31'], mark: 55 }),
  row('USFR-open', 'USFR', 'long', [{ id: 'f1', date: '2026-07-10', side: 'buy', qty: 1000, price: 50 }]),
];

{
  const p = publishBook({ consoleRows, notes, baseline: null, positions, trades: [{ tradeId: 't-9', conid: '31', side: 'sell', qty: 40, price: 57, date: '2026-12-21', openClose: 'C' }], asOf: '2026-12-21', now: NOW });
  const byId = new Map(p.rows.map(r => [r.id, r]));
  eq('open rows are IBKR\'s: the share 150 (console had 100), the spread 3 units', [byId.get('ZZA-open').fills.length, byId.get('ZZA-open').fills[0].qty, byId.get('ZZQ-spread').fills[0].qty], [1, 150, 3]);
  eq('first publish: a note changed on the console is pulled, and logged', [p.pulled, p.notes.singles['21'].thesis, p.notes.edits.at(-1).by], [[{ id: 'ZZA-open', fields: ['thesis', 'levels'] }], 'made-up, edited on the console', 'console']);
  eq('closed history is kept as it was', byId.get('ZZOLD-done').fills.length, 2);
  eq('a row IBKR no longer holds closes at IBKR\'s fill', [byId.get('ZZB-open').fills.at(-1).price, byId.get('ZZB-open').fills.at(-1).qty, byId.get('ZZB-open').closedBy], [57, 40, 'ibkr']);
  eq('a cash equivalent leaves without a close; the answer names both', p.closes, [{ id: 'ZZB-open', why: 'IBKR fills' }, { id: 'USFR-open', why: 'cash' }]);
  eq('the trade ids the old row held ride on the new fill', byId.get('ZZA-open').fills[0].tradeIds, ['t-1']);
  eq('counts', p.counts, { open: 2, closed: 2, pulled: 1, dropped: 2 });

  // The next day: the blotter changed the thesis; the console did not. The blotter's edit stands.
  const notes2 = JSON.parse(JSON.stringify(p.notes)); notes2.singles['21'].thesis = 'made-up, from the blotter';
  const console2 = p.rows.map(r => (r.id === 'ZZA-open' ? { ...r } : r));
  const q = publishBook({ consoleRows: console2, notes: notes2, baseline: p.baseline, positions, trades: [], asOf: '2026-12-22', now: NOW });
  eq('after the first publish only console changes are pulled: the blotter\'s edit stands', [q.pulled, q.notes.singles['21'].thesis], [[], 'made-up, from the blotter']);
  const console3 = p.rows.map(r => (r.id === 'ZZA-open' ? { ...r, hardDate: '2027-01-15' } : r));
  const s = publishBook({ consoleRows: console3, notes: notes2, baseline: p.baseline, positions, trades: [], asOf: '2026-12-22', now: NOW });
  eq('…and a console change is', [s.pulled, s.notes.singles['21'].hardDate, s.notes.singles['21'].thesis], [[{ id: 'ZZA-open', fields: ['hardDate'] }], '2027-01-15', 'made-up, from the blotter']);
}

// ── closing prices ──
{
  const b = buildBook({ positions: [opt('41', 'ZZC', 'C', 50, 2, 6, { mark: 7 }), opt('42', 'ZZC', 'C', 60, -2, 2, { mark: 3 })],
    notes: { ...emptyNotes(), groups: { 'ZZC-sp': { legs: [{ conid: '41', ratio: 1, sign: 1 }, { conid: '42', ratio: 1, sign: -1 }] } } }, asOf: '2026-12-18' });
  const r = b.rows[0];
  eq('a spread\'s contracts, signed as held', rowContracts(r), [{ conid: '41', ratio: 1, sign: 1 }, { conid: '42', ratio: 1, sign: -1 }]);
  const tr = [{ tradeId: 'a', conid: '41', side: 'sell', qty: 2, price: 9, date: '2026-12-21', openClose: 'C' }, { tradeId: 'b', conid: '42', side: 'buy', qty: 2, price: 3.5, date: '2026-12-21', openClose: 'C' }];
  eq('closed at the legs\' fills, netted', closeOf(r, { trades: tr, asOf: '2026-12-21' }), { price: 5.5, date: '2026-12-21', how: 'IBKR fills', note: 'closed at IBKR (statement fills)', tradeIds: ['a', 'b'] });
  eq('past expiry with no fill: 0', closeOf(r, { trades: [], asOf: '2027-03-20' }).price, 0);
  eq('otherwise the last mark, said so', closeOf(r, { trades: [], asOf: '2026-12-21' }).how, 'last mark');
}

{
  const p = publishBook({ consoleRows: [row('ZZD-750P', 'ZZD', 'long', [{ id: 'f1', date: '2026-11-01', side: 'buy', qty: 1, price: 30 }], { legs: [{ right: 'P', strike: 750, expiry: '2027-03-19', side: 'long', ratio: 1 }], multiplier: 100 })],
    notes: emptyNotes(), positions: [], trades: [], asOf: '2026-12-21', now: NOW });
  eq('an old row closed earlier, no contract ids and no mark: closed at cost, not left open', [p.closes, p.rows[0].fills.at(-1).price], [[{ id: 'ZZD-750P', why: 'at cost' }], 30]);
}

{
  // The live run's own rows (one fill each, dated the statement day) and a note that keeps the
  // real opening date: the date comes back, and a closed row is not left saying it is open.
  const n = { ...emptyNotes(), singles: { '21': { id: 'ZZA-open', opened: '2026-09-17' } } };
  const live1 = publishBook({ consoleRows: [row('ZZA-open', 'ZZA', 'long', [{ id: 'f0', date: '2026-12-21', side: 'buy', qty: 150, price: 20 }]),
    row('ZZOLD-leg', 'ZZOLD', 'long', [{ id: 'f1', date: '2026-12-01', side: 'buy', qty: 2, price: 5 }], { mark: 4 })], notes: n, positions: [stk('21', 'ZZA', 150, 20)], trades: [], asOf: '2026-12-22', now: NOW });
  const a = live1.rows.find(r => r.id === 'ZZA-open'), old = live1.rows.find(r => r.id === 'ZZOLD-leg');
  eq('the opening date is the note\'s, not the statement day', [a.fills[0].date, a.opened], ['2026-09-17', '2026-09-17']);
  eq('a row closed here reads closed, not open', old.derived.status, 'closed');
}

console.log(fail ? `\n❌ ${fail} FAILED (${pass} passed)` : `\n✅ ALL ${pass} PASSED`);
process.exit(fail ? 1 : 0);
