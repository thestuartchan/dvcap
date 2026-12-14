// test/uaeSymbolsSameDay.test.mjs — the 15 Dec 2026 brief: one spelling for UAE shares, today's
// combo fills readable leg by leg, and Desk positions linked by ticker. Fake tickers throughout
// (test/fixtures/book-uae-mixed.json, test/fixtures/sameday-combo.json).
import BOOK from './fixtures/book-uae-mixed.json' with { type: 'json' };
import TC from './fixtures/sameday-combo.json' with { type: 'json' };
import { canonicalSymbol, canonicalRow, canonicalRows } from '../lib/listings.js';
import { rowFromPosition, rootOf, instrumentKey, reconcile } from '../lib/flex.js';
import { rowFromTrade, parseTradeConfirms } from '../lib/flexTrades.js';
import { derivePosition, positionPnl } from '../lib/positions.js';
import { bookView, positionView, attachToday, todayNets, bookRpc } from '../lib/bookMcp.js';
import { normaliseSnapshot, contractKeyOf } from '../lib/ibkrPositions.js';
import { reconcileBook } from '../lib/bookRecon.js';
import { todayNet } from '../lib/sameDayFills.js';
import { normalizeMirror, linkDeskPositions } from '../lib/deskRules.js';
let pass = 0, fail = 0;
const eq = (n, g, w) => { const a = JSON.stringify(g), b = JSON.stringify(w);
  if (a === b) { pass++; console.log(`✅ ${n}`); } else { fail++; console.log(`❌ ${n}  got ${a} want ${b}`); } };
const ok = (n, c) => eq(n, !!c, true);
const withDerived = (r) => { const derived = derivePosition(r.fills || [], { multiplier: r.multiplier, side: r.side }); return { ...r, derived, price: null, pnl: positionPnl(derived, null) }; };
const AT = `${TC.day}T20:45:00.000Z`;   // 15:45 New York, the same trading day

// ── 1. ONE SPELLING ──
{
  eq('a dirham share is <root>.AE', [canonicalSymbol('abcd', { currency: 'AED' }), canonicalSymbol('ABCD', { exchange: 'ADX' }), canonicalSymbol('WXYZ.AE', { currency: 'AED' })], ['ABCD.AE', 'ABCD.AE', 'WXYZ.AE']);
  eq('…anything else is left as given', [canonicalSymbol('ZZZ', { currency: 'USD' }), canonicalSymbol('0123.HK', { currency: 'HKD' }), canonicalSymbol('ZZL.L', { currency: 'AED' })], ['ZZZ', '0123.HK', 'ZZL.L']);
  const flexRow = rowFromPosition(BOOK.statementPositions[0], { asOf: '2026-12-11' });
  eq('a DFM statement line becomes a <root>.AE row with its venue; the id keeps the bare root', [flexRow.symbol, flexRow.exchange, flexRow.id.startsWith('WXYZ-flex-')], ['WXYZ.AE', 'DFM', true]);
  const tradeRow = rowFromTrade({ root: 'ABCD', currency: 'AED', listingExchange: 'ADX', tradeId: '555000111:90000002', assetCategory: 'STK' }, '2026-12-14');
  eq('…a trade-opened row too', [tradeRow.symbol, tradeRow.exchange], ['ABCD.AE', 'ADX']);
  const journalRow = BOOK.rows.find(r => r.id === 'WXYZ-j123456');
  eq('ACCEPTANCE: a DFM Flex row and a journal row for the same name share one symbol', flexRow.symbol, journalRow.symbol);
  eq('…and one key, so they are one position to every matcher', [instrumentKey(rootOf(flexRow.symbol), flexRow.currency), contractKeyOf({ kind: 'stock', symbol: flexRow.symbol, currency: 'AED' })],
     [instrumentKey(rootOf(journalRow.symbol), journalRow.currency), contractKeyOf({ kind: 'stock', symbol: journalRow.symbol, currency: 'AED' })]);
  const rec = reconcile(BOOK.rows.filter(r => r.id === 'WXYZ-j123456').map(withDerived), [BOOK.statementPositions[0]], { asOf: '2026-12-11' });
  eq('…the statement agrees with the journal row instead of adding a second one', [rec.adds.length, rec.agree.length], [0, 1]);
}
{
  const { rows, changed } = canonicalRows(BOOK.rows);
  eq('a mixed book: only the bare dirham share is re-spelt', [changed, rows.map(r => r.symbol)], [1, ['ABCD.AE', 'WXYZ.AE', 'ZZZ', 'ZZQ']]);
  eq('…ids, fills and everything else unchanged', rows.map(r => [r.id, r.fills.length]), BOOK.rows.map(r => [r.id, r.fills.length]));
  eq('…and a second pass changes nothing', canonicalRows(rows).changed, 0);
  eq('an option row keeps its underlying as its symbol', canonicalRow({ ...BOOK.rows[3], currency: 'AED' }).symbol, 'ZZQ');
  eq('a future is never re-spelt', canonicalRow({ id: 'f', symbol: 'ABCD', currency: 'AED', margined: true }).symbol, 'ABCD');
  // Read side: a row still stored bare reads canonically.
  const view = positionView(withDerived(BOOK.rows[0]));
  eq('get_positions shows a stored bare row as <root>.AE', view.symbol, 'ABCD.AE');
  const snap = normaliseSnapshot(BOOK.ibkrSnapshot, { at: AT }).snapshot;
  const v = bookView(BOOK.rows.map(withDerived), { asOf: AT, ibkr: snap });
  eq('IBKR (bare root @DFM/ADX) against a mixed book: in step, nothing flagged', [v.recon.ok, v.recon.diffs, v.ibkrOnly], [true, [], []]);
  eq('…both UAE positions read .AE', v.positions.filter(p => p.currency === 'AED').map(p => p.symbol).sort(), ['ABCD.AE', 'WXYZ.AE']);
}

// ── 2. TODAY'S COMBO FILL ──
const trades = parseTradeConfirms(TC.xml);
const items = todayNet(trades, { today: TC.day });
{
  eq('the report reads 5 orders (both combo legs, a round trip, a share)', trades.length, 5);
  const legs = items.filter(i => i.root === 'ZZV');
  eq('both combo legs are in the summary, one bought, one sold', legs.map(l => [l.right, l.strike, l.net]).sort(), [['C', 180, 4], ['C', 200, -4]]);
  ok('…carrying one shared order tag, never the order id', legs[0].orders.length === 1 && legs[0].orders[0] === legs[1].orders[0] && !/9000000001/.test(JSON.stringify(items)));
}
{
  const sameDay = { date: TC.day, at: AT, items };
  const rows = BOOK.rows.map(withDerived);
  const positions = rows.filter(r => r.derived.status === 'open').map(positionView);
  const t = attachToday(positions, sameDay, AT);
  const zzv = t.unbooked.filter(u => u.symbol === 'ZZV');
  eq('unbooked: each combo leg with expiry, strike, right and the comparison key', zzv.map(u => [u.expiry, u.strike, u.right, u.key]).sort(),
     [['2028-01-21', 180, 'C', 'O:ZZV|2028-01-21|C|180'], ['2028-01-21', 200, 'C', 'O:ZZV|2028-01-21|C|200']]);
  eq('…marked as the two legs of one combo', [zzv[0].combo === zzv[1].combo, zzv.map(u => u.comboLegs)], [true, [2, 2]]);
  eq('…the round trip nets to zero and is not a combo', t.unbooked.filter(u => u.symbol === 'ZZQ').map(u => [u.net, 'combo' in u]), [[0, false]]);
  const wxyz = positions.find(p => p.symbol === 'WXYZ.AE');
  eq('a UAE share bought today lands on its .AE position, not in unbooked', [wxyz.today?.change, t.unbooked.some(u => u.symbol === 'WXYZ')], [500, false]);
  const snap = normaliseSnapshot(TC.ibkrSnapshot.concat(BOOK.ibkrSnapshot.filter(p => !/WXYZ/.test(p.contract_description))), { at: AT }).snapshot;
  const recon = reconcileBook({ snapshot: snap, rows, now: new Date(AT), todayNets: todayNets(sameDay, AT) });
  eq('IBKR holds the combo, the book does not yet: labelled today\'s fill, not missing', recon.diffs.filter(d => d.today && /ZZV/.test(d.contract)).map(d => d.contract).sort(), ["ZZV Jan21'28 180C", "ZZV Jan21'28 200C"]);
  eq('…and the UAE share bought today too (IBKR 5,500, book 5,000, today +500)', recon.diffs.find(d => /WXYZ/.test(d.contract))?.today, true);
  eq('…so the book reads in step, with the pending count', [recon.ok, recon.pendingToday], [true, 3]);
  const stale = reconcileBook({ snapshot: snap, rows, now: new Date(AT), todayNets: todayNets({ ...sameDay, date: '2026-12-11' }, AT) });
  eq('yesterday\'s summary explains nothing: the same legs are plain differences', [stale.ok, stale.diffs.some(d => d.today)], [false, false]);
  const view = bookView(rows, { asOf: AT, ibkr: snap, sameDay });
  eq('get_positions: the diffs and ibkrOnly carry today: true', [view.recon.pendingToday, view.ibkrOnly.filter(o => o.today).length], [3, 2]);
}

// ── 3. DESK POSITIONS WITHOUT A dvcapId ──
{
  const m = normalizeMirror({ positions: [
    { deskId: 'abcd', dvcapId: null, name: 'ABCD shares', rules: [] },
    { deskId: 'zzz-core', dvcapId: null, symbol: 'zzz', name: 'Core', rules: [] },
    { deskId: 'zzq-jun27p', dvcapId: 'ZZQ-j777777', name: 'ZZQ puts', rules: [] },
    { deskId: 'nothing', dvcapId: null, name: 'Gone', rules: [] },
  ] }).mirror;
  const positions = BOOK.rows.map(withDerived).map(positionView);
  const r = linkDeskPositions(m, positions);
  eq('linked by deskId read as a ticker (bare ↔ .AE), and by an explicit symbol', r.linked, [{ deskId: 'abcd', dvcapId: 'ABCD-flex-11111111', by: 'ABCD' }, { deskId: 'zzz-core', dvcapId: 'ZZZ-open', by: 'ZZZ' }]);
  eq('…a position that already has its id is left alone', r.mirror.positions.find(p => p.deskId === 'zzq-jun27p').dvcapId, 'ZZQ-j777777');
  eq('…no match stays unlinked, with why', r.unlinked.map(u => u.deskId), ['nothing']);
  const two = linkDeskPositions({ positions: [{ deskId: 'zzq', dvcapId: null, rules: [] }] }, [...positions, { ...positions[3], id: 'ZZQ-j888888' }]);
  eq('two open positions in one ticker: not guessed', [two.linked.length, /2 open positions/.test(two.unlinked[0]?.why)], [0, true]);
}
{
  // Through the connector: put_desk_rules answers with what it linked, and stores the link.
  let stored = null;
  const rows = BOOK.rows.map(withDerived);
  const res = await bookRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'put_desk_rules', arguments: { positions: [{ deskId: 'abcd', dvcapId: null, name: 'ABCD shares', rules: [] }] } } },
    { snapshot: async () => rows, putRules: async (mirror) => { stored = mirror; return { ok: true }; } });
  const body = JSON.parse(res.result.content[0].text);
  eq('put_desk_rules: the answer names the link', body.linked, [{ deskId: 'abcd', dvcapId: 'ABCD-flex-11111111', by: 'ABCD' }]);
  eq('…and the stored mirror carries it', [stored.positions[0].dvcapId, stored.positions[0].linkedBy], ['ABCD-flex-11111111', 'symbol']);
}
console.log(`${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
