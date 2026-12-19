// test/bookEngine.test.mjs — Book v2: IBKR is the only source of quantities (revamp Phase 1, 19 Dec 2026).
// Made-up tickers, contracts and sizes only.
import { buildBook, migrateRows, compareBooks, emptyNotes, bookLines } from '../lib/bookEngine.js';
import { bookContracts } from '../lib/ibkrPositions.js';
let pass = 0, fail = 0;
const eq = (n, g, w) => { const ok = JSON.stringify(g) === JSON.stringify(w); console.log(`${ok ? '✅' : '❌'} ${n}` + (ok ? '' : `  got ${JSON.stringify(g)} want ${JSON.stringify(w)}`)); ok ? pass++ : fail++; };

const opt = (conid, root, putCall, strike, qty, cost, { expiry = '20270319', openDate = '2026-12-01', mark = null } = {}) =>
  ({ markPrice: mark, conid, symbol: `${root} ${expiry} ${strike}${putCall}`, root, assetCategory: 'OPT', currency: 'USD', qty, multiplier: 100,
     costBasisPrice: cost, openDate, expiry, strike, putCall });
const stk = (conid, root, qty, cost, { currency = 'USD', openDate = '2026-11-02' } = {}) =>
  ({ conid, symbol: root, root, assetCategory: 'STK', currency, qty, multiplier: 1, costBasisPrice: cost, openDate });
const legsOf = (r) => r.legs.map(l => `${l.side} ${l.ratio}x ${l.strike}${l.right}`).join(' / ');
const byId = (b, id) => b.rows.find(r => r.id === id);

// ── what the statement holds ──
{
  const { lines, skipped } = bookLines([stk('1', 'ZZA', 10, 5), { ...stk('2', 'ZZBILL', 5, 99), assetCategory: 'BILL' }, stk('3', 'ZZC', 0, 1)]);
  eq('cash equivalents and flat lines are not positions', [lines.map(l => l.id), skipped.cash], [['1'], 1]);
}

// ── saved groups follow IBKR's size ──
{
  const notes = { ...emptyNotes(), groups: { 'ZZV-spread': { legs: [{ conid: '11', ratio: 1, sign: 1 }, { conid: '12', ratio: 1, sign: -1 }], thesis: 'made-up thesis', tags: ['t'] } } };
  const b = buildBook({ positions: [opt('11', 'ZZV', 'C', 180, 8, 16), opt('12', 'ZZV', 'C', 200, -8, 7.5)], notes, asOf: '2026-12-18' });
  const r = byId(b, 'ZZV-spread');
  eq('an add at IBKR is in the row with no booking: 8 units, not the 4 once saved', [r.derived.qty, r.side, legsOf(r)], [8, 'long', 'long 1x 180C / short 1x 200C']);
  eq('the debit is the legs netted at IBKR cost', r.fills[0].price, 8.5);
  eq('Stu\'s notes ride on the row', [r.thesis, r.tags, r.origin, r.source], ['made-up thesis', ['t'], 'saved', 'ibkr']);
}

// ── a closed position simply goes, and says so ──
{
  const notes = { ...emptyNotes(), groups: { 'ZZP-750P': { legs: [{ conid: '21', ratio: 1, sign: 1 }] } } };
  const b = buildBook({ positions: [], notes });
  eq('a saved group with nothing held leaves no row and one finding', [b.rows.length, b.findings.map(f => f.kind)], [0, ['group-closed']]);
}

// ── a leg saved the wrong way round is not believed; the order regroups it ──
{
  const notes = { ...emptyNotes(), groups: { 'ZZP-690P': { legs: [{ conid: '31', ratio: 1, sign: -1 }] } } };
  const positions = [opt('31', 'ZZP', 'P', 690, 2, 18, { openDate: '2026-12-16' }), opt('32', 'ZZP', 'P', 640, -2, 8.5, { openDate: '2026-12-16' })];
  const trades = [{ orderId: '9001', conid: '31', side: 'buy', qty: 2, date: '2026-12-16', openClose: 'O' }, { orderId: '9001', conid: '32', side: 'sell', qty: 2, date: '2026-12-16', openClose: 'O' }];
  const b = buildBook({ positions, notes, trades });
  const r = b.rows[0];
  eq('the flipped saved leg is reported', b.findings.map(f => f.kind), ['group-flipped']);
  eq('the two legs of one order become one spread of 2', [b.rows.length, r.derived.qty, legsOf(r), r.origin], [1, 2, 'long 1x 690P / short 1x 640P', 'auto']);
  eq('and it is proposed for saving, under the old import\'s id', b.proposals.map(p => [p.id, p.how, p.legs.map(l => l.sign)]), [['ZZP-flex-opt-31-32', 'one IBKR order', [1, -1]]]);
}

// ── a credit spread is the spread sold ──
{
  const b = buildBook({ positions: [opt('41', 'ZZC', 'P', 100, -3, 4), opt('42', 'ZZC', 'P', 90, 3, 1.5)] });
  const r = b.rows[0];
  eq('same day and size, both signs: grouped; a net credit is a short row', [b.rows.length, r.side, r.fills[0].price, legsOf(r)], [1, 'short', 2.5, 'long 1x 100P / short 1x 90P']);
}

// ── a ratio spread from one order ──
{
  const positions = [opt('51', 'ZZR', 'C', 50, 1, 3, { openDate: '2026-12-10' }), opt('52', 'ZZR', 'C', 60, -2, 1, { openDate: '2026-12-10' })];
  const trades = [{ orderId: '77', conid: '51', side: 'buy', qty: 1, date: '2026-12-10' }, { orderId: '77', conid: '52', side: 'sell', qty: 2, date: '2026-12-10' }];
  const r = buildBook({ positions, trades }).rows[0];
  eq('1x2 from the order\'s own sizes', [r.derived.qty, legsOf(r), r.fills[0].price], [1, 'long 1x 50C / short 2x 60C', 1]);
}

// ── an option on its own, shares, a partial close ──
{
  const notes = { ...emptyNotes(), singles: { '62': { id: 'ZZF-open', thesis: 'parked cash' } } };
  const b = buildBook({ positions: [opt('61', 'ZZO', 'C', 30, 5, 2), stk('62', 'ZZF', 1000.75, 50.4), stk('63', 'ZZN', 32, 123)], notes });
  eq('a lone option is a row and a finding to group it', [byId(b, 'ZZO-c61')?.derived.qty, b.findings.map(f => f.kind)], [5, ['ungrouped']]);
  eq('shares follow IBKR exactly, partial close included, under the saved id', [byId(b, 'ZZF-open')?.derived.qty, byId(b, 'ZZF-open')?.thesis], [1000.75, 'parked cash']);
  eq('a new holding appears on its own', [b.rows.find(r => r.symbol === 'ZZN')?.origin, b.counts.rows], ['new', 3]);
}

// ── a short stock is short ──
{
  const r = buildBook({ positions: [stk('71', 'ZZS', -240, 104)] }).rows[0];
  eq('IBKR\'s negative quantity is a short row', [r.side, r.derived.qty], ['short', 240]);
}

// ── migration from the old book ──
{
  const rows = [
    { id: 'ZZV-old', symbol: 'ZZV', underlying: 'ZZV', instrument: 'spread', side: 'long', thesis: 'kept', hardDate: '2027-03-10',
      legs: [{ right: 'C', strike: 180, expiry: '2027-03-19', side: 'long', ratio: 1 }, { right: 'C', strike: 200, expiry: '2027-03-19', side: 'short', ratio: 1 }],
      fills: [{ side: 'buy', qty: 4, price: 8, date: '2026-12-14' }] },
    { id: 'ZZK-open', symbol: '0981.HK', currency: 'HKD', side: 'long', fills: [{ side: 'buy', qty: 1000, price: 60, date: '2026-07-10' }] },
    { id: 'ZZGONE', symbol: 'ZZG', side: 'long', fills: [{ side: 'buy', qty: 1, price: 100, date: '2026-10-15' }] },
    { id: 'ZZSHORTP', symbol: 'ZZV', underlying: 'ZZV', instrument: 'option', side: 'short', legs: [{ right: 'C', strike: 180, expiry: '2027-03-19', side: 'long', ratio: 1 }],
      fills: [{ side: 'sell', qty: 1, price: 30, date: '2026-11-25' }] },
  ];
  const positions = [opt('11', 'ZZV', 'C', 180, 8, 16), opt('12', 'ZZV', 'C', 200, -8, 7.5), { ...stk('81', '981', 1000, 65, { currency: 'HKD' }) }];
  const m = migrateRows(rows, positions);
  eq('a spread keeps its id, legs by contract id, and its notes', [Object.keys(m.notes.groups), m.notes.groups['ZZV-old'].legs, m.notes.groups['ZZV-old'].thesis, m.notes.groups['ZZV-old'].opened],
    [['ZZV-old'], [{ conid: '11', ratio: 1, sign: 1 }, { conid: '12', ratio: 1, sign: -1 }], 'kept', '2026-12-14']);
  eq('a Hong Kong share finds IBKR\'s unpadded code', m.notes.singles['81']?.id, 'ZZK-open');
  eq('a row IBKR does not hold, and a leg saved the wrong way round, are reported', m.report.map(r => [r.id, r.kind]), [['ZZGONE', 'not-held'], ['ZZSHORTP', 'flipped']]);
  const b = buildBook({ positions, notes: m.notes });
  eq('after migration the book is IBKR\'s size under the old ids', b.rows.map(r => [r.id, r.derived.qty]), [['ZZV-old', 8], ['ZZK-open', 1000]]);
  const cmp = compareBooks(rows, b.rows, bookContracts);
  eq('the shadow comparison names what the old ledger had wrong', cmp.differ > 0, true);
}

// ── two cards sharing one contract, when IBKR holds enough for both ──
{
  const rows = [
    { id: 'ZZJ-a', symbol: 'ZZJ', underlying: 'ZZJ', instrument: 'spread', side: 'long', legs: [{ right: 'C', strike: 63, expiry: '2027-01-08', side: 'long', ratio: 1 }, { right: 'C', strike: 68, expiry: '2027-01-08', side: 'short', ratio: 1 }], fills: [{ side: 'buy', qty: 1, price: 1, date: '2026-11-11' }] },
    { id: 'ZZJ-b', symbol: 'ZZJ', underlying: 'ZZJ', instrument: 'spread', side: 'long', legs: [{ right: 'C', strike: 63, expiry: '2027-01-08', side: 'long', ratio: 1 }, { right: 'C', strike: 65, expiry: '2027-01-08', side: 'short', ratio: 1 }], fills: [{ side: 'buy', qty: 1, price: 1, date: '2026-11-20' }] },
  ];
  const positions = [opt('91', 'ZZJ', 'C', 63, 2, 1, { expiry: '20270108' }), opt('92', 'ZZJ', 'C', 68, -1, 0.5, { expiry: '20270108' }), opt('93', 'ZZJ', 'C', 65, -1, 0.5, { expiry: '20270108' })];
  const m = migrateRows(rows, positions);
  eq('both cards keep their ids when IBKR holds 2 of the shared leg', [Object.keys(m.notes.groups), m.report.length], [['ZZJ-a', 'ZZJ-b'], 0]);
  eq('and the book builds both', buildBook({ positions, notes: m.notes }).rows.map(r => [r.id, r.derived.qty]), [['ZZJ-a', 1], ['ZZJ-b', 1]]);
}

// ── IBKR's close mark, in the row's own terms ──
{
  const debit = buildBook({ positions: [opt('101', 'ZZM', 'P', 100, 1, 6, { mark: 9 }), opt('102', 'ZZM', 'P', 90, -1, 2, { mark: 3 })] }).rows[0];
  const credit = buildBook({ positions: [opt('103', 'ZZM', 'C', 100, -1, 6, { mark: 4, openDate: '2026-12-02' }), opt('104', 'ZZM', 'C', 110, 1, 2, { mark: 1, openDate: '2026-12-02' })] }).rows[0];
  const share = buildBook({ positions: [{ ...stk('105', 'ZZM', 10, 50), markPrice: 55 }], asOf: '2026-12-18' }).rows[0];
  eq('a debit spread marks at the legs netted', [debit.fills[0].price, debit.mark], [4, 6]);
  eq('a credit spread marks at the cost to buy it back', [credit.side, credit.fills[0].price, credit.mark], ['short', 4, 3]);
  eq('a share marks at its close, dated', [share.mark, share.markAsOf], [55, '2026-12-18']);
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
