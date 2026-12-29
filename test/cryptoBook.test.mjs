// test/cryptoBook.test.mjs — crypto as its own account in Positions (lib/cryptoBook.js). Made-up coins and sizes.
import { cryptoView, perpRow, spotRow, liqDistance, walletSummary, setCryptoBook } from '../lib/cryptoBook.js';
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

eq('wallet summary: on-chain, vouched and priced only, Hyperliquid left to the live read', walletSummary({ at: '2026-12-27T22:00:00Z', rows: [
  { chain: 'Arbitrum', total: 2, price: 10, verified: true }, { chain: 'Hyperliquid', total: 5, price: 1 }, { chain: 'Base', total: 1, price: null }, { chain: 'Base', total: 9, price: 9, verified: false }] }),
  { at: '2026-12-27T22:00:00Z', value: 20, tokens: 1, unpriced: 2, chains: 1 });

eq('set a book; clear it; refuse a bad id or book', [setCryptoBook({}, { id: 'hl-perp-ZZC', book: 'hedge' }).notes, setCryptoBook({ 'hl-perp-ZZC': { book: 'hedge' } }, { id: 'hl-perp-ZZC', book: null }).notes, !!setCryptoBook({}, { id: 'x', book: 'core' }).error, !!setCryptoBook({}, { id: 'hl-spot-ZZT', book: 'nope' }).error],
  [{ 'hl-perp-ZZC': { book: 'hedge' } }, {}, true, true]);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
