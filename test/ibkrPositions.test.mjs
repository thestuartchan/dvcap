// test/ibkrPositions.test.mjs — IBKR live positions as the truth (lib/ibkrPositions.js, lib/bookRecon.js,
// the Book connector's put_ibkr_positions). Fake tickers and made-up figures; JPY only because the
// rule is about the CME yen option.
import { parseDescription, displaySymbol, normaliseSnapshot, bookContracts, snapshotContracts, snapshotDelta, contractKeyOf } from '../lib/ibkrPositions.js';
import { reconcileBook, ibkrForPositions, ibkrOnly } from '../lib/bookRecon.js';
import { bookRpc, positionView } from '../lib/bookMcp.js';
import { derivePosition } from '../lib/positions.js';

let pass = 0, fail = 0;
const eq = (n, g, w) => { const a = JSON.stringify(g), b = JSON.stringify(w);
  if (a === b) { pass++; console.log(`✅ ${n}`); } else { fail++; console.log(`❌ ${n}  got ${a} want ${b}`); } };

// ── READING THE CONNECTOR'S LINES ──
eq('an option', parseDescription("ZZZ Dec17'27 400 PUT @AMEX", 'OPT'), { root: 'ZZZ', expiry: '2027-12-17', strike: 400, right: 'P', exchange: 'AMEX' });
eq('a CME yen option', parseDescription("JPY FOP Mar05'27 0.0071 CALL (JPU) @CME", 'FOP'), { root: 'JPY', expiry: '2027-03-05', strike: 0.0071, right: 'C', exchange: 'CME' });
eq('a future', parseDescription("FAKEM Mar'27 @OSE.JPN", 'FUT'), { root: 'FAKEM', month: '2027-03', exchange: 'OSE.JPN' });
eq('Desk spelling: SEHK padded, DFM/ADX .AE, yen option 6J', [displaySymbol({ root: '123', exchange: 'SEHK' }), displaySymbol({ root: 'ABCD', exchange: 'DFM' }), displaySymbol({ root: 'WXYZ', exchange: 'ADX' }), displaySymbol({ root: 'JPY', assetClass: 'FOP' })],
  ['0123.HK', 'ABCD.AE', 'WXYZ.AE', '6J']);

const RAW = { positions: [
  { contract_id: 1, contract_description: '123 @SEHK', position: 1000, average_price: 5, market_price: 4.9, currency: 'HKD', asset_class: 'STK' },
  { contract_id: 2, contract_description: 'ZZS', position: -50, average_price: 100, market_price: 99, currency: 'USD', asset_class: 'STK' },
  { contract_id: 3, contract_description: "ZZZ Mar19'27 100 PUT @AMEX", position: 2, average_price: 9, market_price: 8, currency: 'USD', asset_class: 'OPT' },
  { contract_id: 4, contract_description: "ZZZ Mar19'27 80 PUT @AMEX", position: -2, average_price: 3, market_price: 2, currency: 'USD', asset_class: 'OPT' },
  { contract_id: 5, contract_description: "JPY FOP Mar05'27 0.0071 CALL (JPU) @CME", position: 1, average_price: 0.0001, market_price: 0.00005, currency: 'USD', asset_class: 'FOP' },
  { contract_id: 6, contract_description: 'USD.HKD @IBFX', position: -100, currency: 'HKD', asset_class: 'CASH' },
] };
const n = normaliseSnapshot(RAW, { at: '2026-10-14T20:30:00.000Z' });
eq('cash lines skipped, the rest read', [n.ok, n.snapshot.positions.length, n.snapshot.skipped.cash], [true, 5, 1]);
eq('keys: shares by root and currency, options by contract', n.snapshot.positions.map(p => p.key),
  ['S:123|HKD', 'S:ZZS|USD', 'O:ZZZ|2027-03-19|P|100', 'O:ZZZ|2027-03-19|P|80', 'O:6J|2027-03-05|C|0.0071']);
eq('not an array: refused in words', normaliseSnapshot({ nope: 1 }).ok, false);

// ── THE BOOK, KEYED THE SAME WAY ──
const d = (r) => ({ ...r, derived: derivePosition(r.fills, { multiplier: r.multiplier || 1, side: r.side }) });
const ROWS = [
  d({ id: 'hk', symbol: '0123.HK', currency: 'HKD', side: 'long', fills: [{ id: 'a', side: 'buy', qty: 1000, price: 5, date: '2026-10-01' }] }),
  d({ id: 'zs', symbol: 'ZZS', currency: 'USD', side: 'short', fills: [{ id: 'a', side: 'sell', qty: 50, price: 100, date: '2026-10-01' }] }),
  d({ id: 'sp', instrument: 'spread', symbol: 'ZZZ', underlying: 'ZZZ', side: 'long', multiplier: 100, legs: [{ right: 'P', strike: 100, expiry: '2027-03-19', side: 'long', ratio: 1 }, { right: 'P', strike: 80, expiry: '2027-03-19', side: 'short', ratio: 1 }], fills: [{ id: 'a', side: 'buy', qty: 2, price: 6, date: '2026-10-01' }] }),
  d({ id: 'jp', instrument: 'option', symbol: '6JM7', underlying: '6JM7', side: 'long', multiplier: 12500000, legs: [{ right: 'C', strike: 0.0071, expiry: '2027-03-05', side: 'long', ratio: 1 }], fills: [{ id: 'a', side: 'buy', qty: 1, price: 0.0001, date: '2026-10-01' }] }),
];
eq('the console\'s 6JM7 leg keys as the yen option', [...bookContracts(ROWS).keys()].includes('O:6J|2027-03-05|C|0.0071'), true);
{
  const r = reconcileBook({ snapshot: n.snapshot, rows: ROWS, now: new Date('2026-10-14T21:00:00Z') });
  eq('a clean day: in step, nothing to say', [r.ok, r.diffs.length, r.compared, r.stale], [true, 0, 5, false]);
}
{
  // Seeded mismatch: the book still holds the spread, IBKR closed it; IBKR holds a share line the book lacks.
  const snap = { ...n.snapshot, positions: [...n.snapshot.positions.filter(p => p.kind !== 'option' || p.symbol === '6J'),
    { kind: 'stock', symbol: 'ZZN', currency: 'USD', key: 'S:ZZN|USD', label: 'ZZN', qty: 10, avgPrice: 20, mark: 21 }] };
  const r = reconcileBook({ snapshot: snap, rows: ROWS, now: new Date('2026-10-14T21:00:00Z') });
  eq('three contracts differ, each with both sizes and a cause', r.diffs.map(x => [x.contract, x.ibkr, x.dvcap, x.note.split(':')[0]]), [
    ['ZZZ Mar19\'27 100P', 0, 2, 'in the book, not at IBKR'], ['ZZZ Mar19\'27 80P', 0, -2, 'in the book, not at IBKR'], ['ZZN', 10, 0, 'held at IBKR, not in the book']]);
  eq('what only IBKR holds is listed for the Desk', ibkrOnly(r, snap).map(x => [x.symbol, x.qty]), [['ZZN', 10]]);
  const pos = ibkrForPositions(ROWS.map(positionView), r, snap);
  eq('per position: matched or not, and IBKR\'s size in its own terms', pos.map(p => [p.id, p.ibkr.matched, p.ibkr.qty]), [['hk', true, 1000], ['zs', true, 50], ['sp', false, 0], ['jp', true, 1]]);
}
eq('an old snapshot is said to be stale', reconcileBook({ snapshot: n.snapshot, rows: ROWS, now: new Date('2026-10-16T12:00:00Z') }).stale, true);
{
  const card = d({ id: 'qc', instrument: 'option', symbol: 'QQQ', underlying: 'QQQ', side: 'long', multiplier: 100, legs: [{ right: 'C', strike: 600, expiry: '2026-10-16', side: 'long', ratio: 1 }], fills: [{ id: 'a', side: 'buy', qty: 1, price: 2, date: '2026-10-13' }] });
  eq('…but a near-dated QQQ card the book holds and IBKR does not is a difference', reconcileBook({ snapshot: { at: '2026-10-14T20:00:00Z', positions: [] }, rows: [card], now: new Date('2026-10-14T21:00:00Z') }).diffs.map(x => x.note.split(':')[0]), ['in the book, not at IBKR']);
}
eq('a near-dated QQQ option is the journal\'s, left out', reconcileBook({ snapshot: { at: '2026-10-14T20:00:00Z', positions: [{ kind: 'option', symbol: 'QQQ', key: contractKeyOf({ kind: 'option', symbol: 'QQQ', right: 'C', strike: 600, expiry: '2026-10-16' }), label: 'q', qty: 1 }] }, rows: [], now: new Date('2026-10-14T21:00:00Z') }).diffs.length, 0);

// ── BETWEEN TWO SNAPSHOTS: WHAT IBKR FILLED ──
eq('the delta per contract', snapshotDelta(n.snapshot, { positions: n.snapshot.positions.map(p => (p.key === 'S:ZZS|USD' ? { ...p, qty: -80 } : p)) }).map(x => [x.key, x.change]), [['S:ZZS|USD', -30]]);
eq('two months of one future add up', snapshotContracts({ positions: [{ key: 'F:FAKEM', qty: -3 }, { key: 'F:FAKEM', qty: -2 }] }).get('F:FAKEM').qty, -5);

// ── THE CONNECTOR ──
{
  let stored = null;
  const call = (args) => bookRpc({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'put_ibkr_positions', arguments: args } },
    { snapshot: async () => ROWS, putIbkr: async (s) => { stored = s; return { ok: true }; }, now: () => new Date('2026-10-14T21:00:00Z') });
  const out = JSON.parse((await call({ positions: RAW.positions, at: '2026-10-14T20:30:00Z' })).result.content[0].text);
  eq('stored, and the answer is the recon', [out.ok, out.stored, out.recon.ok, stored.positions.length], [true, 5, true, 5]);
  ok_('an unknown argument is refused', (await call({ positions: [], extra: 1 })).result.isError);
  const view = JSON.parse((await bookRpc({ jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'get_positions', arguments: {} } },
    { snapshot: async () => ROWS, extras: async () => ({ ibkr: stored }), now: () => new Date('2026-10-14T21:00:00Z') })).result.content[0].text);
  eq('get_positions carries recon and ibkr per position', [view.recon.ok, view.positions.every(p => p.ibkr?.matched)], [true, true]);
}
function ok_(name, v) { eq(name, !!v, true); }

console.log(fail ? `\n❌ ${fail} FAILED (${pass} passed)` : `\n✅ ALL ${pass} PASSED`);
process.exit(fail ? 1 : 0);
