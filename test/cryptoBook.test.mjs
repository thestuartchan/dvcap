// test/cryptoBook.test.mjs — crypto as its own account in Positions (lib/cryptoBook.js). Made-up coins and sizes.
import { cryptoView, perpRow, spotRow, liqDistance, walletSummary, setCryptoBook, setCryptoCost, setWalletShow, walletVerdict } from '../lib/cryptoBook.js';
let pass = 0, fail = 0;
const eq = (n, g, w) => { const ok = JSON.stringify(g) === JSON.stringify(w); console.log(`${ok ? '✅' : '❌'} ${n}` + (ok ? '' : `  got ${JSON.stringify(g)} want ${JSON.stringify(w)}`)); ok ? pass++ : fail++; };

eq('liquidation distance: long below the mark, short above', [liqDistance('long', 100, 80), liqDistance('short', 100, 125), liqDistance('long', 100, null)], [20, 25, null]);
const perp = { coin: 'ZZC', side: 'long', qty: 2, entry: 50, liquidationPx: 40, leverage: 5, leverageType: 'isolated', notional: 110, unrealizedPnl: 10, marginUsed: 22 };
const market = { coin: 'ZZC', mark: 55, fundingApr: 11 };
const p = perpRow(perp, { market });
eq('a perp row: Tactical by default, P&L on cost, exposure signed, liquidation 27% away, funding paid by the long', [p.book, p.pnlPct, p.deltaUsd, p.liqDistPct, p.fundingPaying, p.value], ['tactical', 10, 110, 27.27, true, null]);
eq('a short perp: exposure negative', perpRow({ ...perp, side: 'short' }, { market }).deltaUsd, -110);
const s = spotRow({ coin: 'ZZT', total: 10, price: 3, value: 30, cost: 20, pnl: 10, pnlPct: 50 });
eq('a spot token: Core by default, valued', [s.book, s.value, s.avg, s.deltaUsd], ['core', 30, 2, 30]);
eq('USDC is Cash and carries no exposure', [spotRow({ coin: 'USDC', total: 100, price: 1, value: 100 }).book, spotRow({ coin: 'USDC', total: 100, price: 1, value: 100 }).deltaUsd], ['cash', 0]);
eq('a book set in the drawer wins', perpRow(perp, { market, note: { book: 'hedge' } }).book, 'hedge');

const v = cryptoView({ account: { ok: true, positions: [perp], account: { accountValue: 500 } }, markets: { ZZC: market },
  spot: { ok: true, rows: [{ coin: 'ZZT', total: 10, price: 3, value: 30 }, { coin: 'ZZD', total: 1, price: 0.1, value: 0.1 }, { coin: 'ZZX', total: 5, price: 2, value: 10, thin: true }] } });
eq('the view: dust dropped, thin kept but out of the total', [v.rows.map(r => r.id), v.totals.spotValue, v.totals.spotThin], [['hl-perp-ZZC', 'hl-spot-ZZT', 'hl-spot-ZZX'], 30, 1]);
eq('venue value = perp equity + spot; nearest liquidation named', [v.totals.venueValue, v.totals.nearestLiq.pct], [530, 27.27]);
eq('nothing answers: says why', cryptoView({ account: { ok: false, error: 'HYPERLIQUID_ADDRESS is not set', configured: false } }).why, 'HYPERLIQUID_ADDRESS is not set');

{
  // The wallet through the weekly card's gate (made-up tokens): a swapped-into unverified token is kept,
  // an unsolicited airdrop and a hidden symbol are not; thin and unpriced are listed but not summed.
  const snap = { at: '2026-12-27T22:00:00Z', rows: [
    { coin: 'ZZA', chain: 'Arbitrum', total: 2, price: 10, verified: true },
    { coin: 'ZZB', chain: 'Robinhood Chain', total: 100, price: 0.5, verified: false, acquired: true },
    { coin: 'ZZC', chain: 'Robinhood Chain', total: 50, price: 1, thin: true, verified: false, acquired: true },
    { coin: 'ZZD', chain: 'Base', total: 3, price: null, verified: true },
    { coin: 'SPAM', chain: 'Base', total: 9, price: 9, verified: false, viaPool: true, acquired: false },
    { coin: 'ZZH', chain: 'Base', total: 4, price: 2, verified: true },
    { coin: 'ZZL', chain: 'Hyperliquid', total: 5, price: 1, verified: true }] };
  const w = walletSummary(snap, { hide: new Set(['ZZH']) });
  eq('wallet: every plain token with its verdict; hidden symbols and Hyperliquid out', w.rows.map(r => [r.coin, r.verdict]), [['ZZA', 'known'], ['ZZB', 'bought'], ['ZZC', 'bought'], ['ZZD', 'known'], ['SPAM', 'airdrop']]);
  const v2 = cryptoView({ account: { ok: true, account: { accountValue: 0 }, positions: [] }, spot: { ok: true, rows: [] }, wallet: w, notes: { 'wallet-RobinhoodChain-ZZB': { book: 'tactical' } } });
  const zb = v2.rows.find(r => r.symbol === 'ZZB');
  eq('the Book lists only what Stu acted on; the airdrop is left out and named', [v2.rows.map(r => r.symbol), v2.wallet.leftOut.map(l => [l.symbol, l.verdict])], [['ZZA', 'ZZB', 'ZZC', 'ZZD'], [['SPAM', 'airdrop']]]);
  eq('wallet rows: venue, value, book (default Core, a note wins); totals leave thin and unpriced out', [zb.venue, zb.value, zb.book, v2.rows.find(r => r.symbol === 'ZZA').book, v2.totals.walletValue, v2.wallet.unpriced], ['Robinhood Chain wallet', 50, 'tactical', 'core', 70, 1]);
  eq('a thin token is valued but kept out of exposure', [v2.rows.find(r => r.symbol === 'ZZC').value, v2.rows.find(r => r.symbol === 'ZZC').deltaUsd], [50, null]);
  eq('a wallet row can be filed under a book', setCryptoBook({}, { id: 'wallet-RobinhoodChain-ZZB', book: 'core' }).notes, { 'wallet-RobinhoodChain-ZZB': { book: 'core' } });
}

eq('set a book; clear it; refuse a bad id or book', [setCryptoBook({}, { id: 'hl-perp-ZZC', book: 'hedge' }).notes, setCryptoBook({ 'hl-perp-ZZC': { book: 'hedge' } }, { id: 'hl-perp-ZZC', book: null }).notes, !!setCryptoBook({}, { id: 'x', book: 'core' }).error, !!setCryptoBook({}, { id: 'hl-spot-ZZT', book: 'nope' }).error],
  [{ 'hl-perp-ZZC': { book: 'hedge' } }, {}, true, true]);

{
  // Cost basis for a wallet token (made-up figures).
  const id = 'wallet-RobinhoodChain-ZZB', NOW = '2026-12-31T10:00:00Z';
  const a = setCryptoCost({ [id]: { book: 'tactical' } }, { id, avg: 0.25 }, { now: NOW }).notes;
  eq('cost: average a token, kept beside the book', a[id], { book: 'tactical', cost: { avg: 0.25, at: NOW } });
  eq('cost: total paid divided by the holding', setCryptoCost({}, { id, total: 40, qty: 100 }, { now: NOW }).notes[id].cost.avg, 0.4);
  eq('cost: clearing keeps the book; clearing the book keeps the cost', [setCryptoCost(a, { id, avg: null }).notes[id], setCryptoBook(a, { id, book: null }).notes[id]], [{ book: 'tactical' }, { cost: { avg: 0.25, at: NOW } }]);
  eq('cost: wallet tokens only, and a number', [!!setCryptoCost({}, { id: 'hl-spot-ZZT', avg: 1 }).error, !!setCryptoCost({}, { id, avg: 'x' }).error, !!setCryptoCost({}, { id, total: 5 }).error], [true, true, true]);
  const w = walletSummary({ at: NOW, rows: [{ coin: 'ZZB', chain: 'Robinhood Chain', total: 100, price: 0.5, verified: true }] });
  const v3 = cryptoView({ account: { ok: true, account: { accountValue: 0 }, positions: [] }, spot: { ok: true, rows: [] }, wallet: w, notes: a });
  const zb = v3.rows[0];
  eq('a costed token has P&L; the totals sum it', [zb.avg, zb.cost, zb.pnl, zb.pnlPct, v3.totals.walletPnl, v3.totals.walletCosted], [0.25, 25, 25, 100, 25, 1]);
}

{
  // Bought or dropped on you (made-up tokens).
  eq('verdicts', [walletVerdict({ native: true, acquired: false }), walletVerdict({ acquired: true }), walletVerdict({ acquired: false, verified: true }), walletVerdict({ verified: true }), walletVerdict({})], ['native', 'bought', 'airdrop', 'known', 'unchecked']);
  const snap2 = { at: '2027-01-02T00:00:00Z', rows: [{ coin: 'ETH', chain: 'Robinhood Chain', total: 1, price: 3000, native: true }, { coin: 'ZZX', chain: 'Robinhood Chain', total: 1e6, price: 0.001, acquired: false },
    { coin: 'ZZY', chain: 'Base', total: 5, price: null }, { coin: 'ZZX', chain: 'Robinhood Chain', total: 10, price: 0.001, acquired: true }] };
  const w2 = walletSummary(snap2);
  eq('two of a name: the bought one is kept', w2.rows.filter(r => r.coin === 'ZZX').map(r => [r.total, r.verdict]), [[10, 'bought']]);
  const base2 = { account: { ok: true, account: { accountValue: 0 }, positions: [] }, spot: { ok: true, rows: [] }, wallet: w2 };
  eq('unchecked is left out until the chain says', cryptoView(base2).wallet.leftOut.map(l => [l.symbol, l.verdict]), [['ZZY', 'unchecked']]);
  const shown = setWalletShow({}, { id: 'wallet-Base-ZZY', show: true }).notes;
  eq('Stu can list one anyway, or hide one', [cryptoView({ ...base2, notes: shown }).rows.map(r => r.symbol), cryptoView({ ...base2, notes: setWalletShow({}, { id: 'wallet-RobinhoodChain-ETH', show: false }).notes }).rows.map(r => r.symbol)], [['ETH', 'ZZX', 'ZZY'], ['ZZX']]);
  eq('clearing the override keeps the book and cost', setWalletShow({ 'wallet-Base-ZZY': { show: true, book: 'core' } }, { id: 'wallet-Base-ZZY', show: null }).notes, { 'wallet-Base-ZZY': { book: 'core' } });
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
