// lib/cryptoBook.js — crypto as its own account in the Book's Positions (Stu, 29 Dec 2026).
//
// THREE HOLDINGS, KEPT APART (the same split as lib/wallet.js):
//   Hyperliquid perps   positions: size, entry, mark, leverage, the venue's own liquidation price,
//                       and what funding costs to carry them
//   Hyperliquid spot    balances on the exchange's ledger
//   The wallet          on-chain balances, from the weekly wallet card's snapshot (read once a week,
//                       so the paid chain feed is not called every time the page opens)
//
// NEVER MIXED WITH IBKR. Rows carry venue 'Hyperliquid' and their own USD subtotal; nothing here
// enters the IBKR statement book, its check against IBKR, or its NLV. Read-only, from the address in
// the environment (lib/hyperliquid.js); nothing is signed and nothing can trade.
//
// Each row is shaped like a Positions row (lib/bookBlotter.js blotterRow) so the table and drawer can
// show it, plus the crypto fields. A row's book defaults to Tactical for a perp, Core for a spot
// token, Cash for USDC; Stu sets it in the drawer (CRYPTO_NOTES_KEY).
// PRIVATE: positions and balances, the signed-in Book page only.
import { isPlainSymbol, symbolKey } from './walletcard.js';
import { fundingRead, HL_SPOT_QUOTE, SPOT_DUST_USD } from './hyperliquid.js';
import { BOOK_IDS, bookLabel } from './books.js';

export const CRYPTO_VIEW_KEY = 'dvcap:crypto:view:v1';
export const CRYPTO_NOTES_KEY = 'dvcap:crypto:notes:v1';
export const CRYPTO_TTL_S = 60;
export const LIQ_NEAR_PCT = 15;          // liquidation closer than this: amber in the table

const num = (v) => { if (v == null || v === '') return null; const n = Number(v); return Number.isFinite(n) ? n : null; };
const r2 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 100) / 100);
const NO_RULES = Object.freeze({ hit: 0, due: 0, near: 0, total: 0, list: [] });

const base = (id, symbol, kind, book) => ({
  id, symbol, kind, venue: 'Hyperliquid', currency: 'USD', book, bookSet: false, group: bookLabel(book), type: 'Crypto',
  legs: [], contracts: [], edits: {}, rules: NO_RULES, plan: null, journal: [], pair: null, opened: null, expiry: null, hardDate: null,
  origin: 'hyperliquid', thesis: '', tags: [],
});

// How far the mark is from the venue's liquidation price, as % of the mark, on the losing side.
export function liqDistance(side, mark, liq) {
  const m = num(mark), l = num(liq);
  if (!(m > 0) || !(l > 0)) return null;
  return r2(side === 'short' ? ((l - m) / m) * 100 : ((m - l) / m) * 100);
}

export function perpRow(p, { market = null, note = null } = {}) {
  const id = `hl-perp-${p.coin}`;
  const book = BOOK_IDS.includes(note?.book) ? note.book : 'tactical';
  const mark = num(market?.mark) ?? (p.notional && p.qty ? p.notional / p.qty : null);
  const pnl = num(p.unrealizedPnl);
  const cost = num(p.entry) && p.qty ? p.entry * p.qty : null;
  const f = market ? fundingRead(market, p.side) : null;
  return {
    ...base(id, p.coin, 'perp', book), bookSet: !!note?.book,
    label: `${p.coin} perp`, side: p.side, qty: p.qty, avg: num(p.entry), mark, markAsOf: null,
    pnl: r2(pnl), pnlUsd: r2(pnl), pnlPct: pnl != null && cost ? r2((pnl / cost) * 100) : null,
    // A perp's capital is its margin; its exposure is the notional (signed by side).
    value: null, valueUsd: null, margin: r2(num(p.marginUsed)), notional: r2(num(p.notional)),
    deltaUsd: num(p.notional) != null ? r2(p.side === 'short' ? -p.notional : p.notional) : null,
    leverage: num(p.leverage), leverageType: p.leverageType || null,
    liqPx: num(p.liquidationPx), liqDistPct: liqDistance(p.side, mark, p.liquidationPx),
    fundingApr: f?.aprToSide ?? null, fundingNote: f?.note ?? null, fundingPaying: f?.paying ?? null,
  };
}

export function spotRow(s, { note = null } = {}) {
  const id = `hl-spot-${s.coin}`;
  const dflt = s.coin === HL_SPOT_QUOTE ? 'cash' : 'core';
  const book = BOOK_IDS.includes(note?.book) ? note.book : dflt;
  return {
    ...base(id, s.coin, 'spot', book), bookSet: !!note?.book,
    label: `${s.coin} spot`, side: 'long', qty: s.total, avg: s.cost && s.total ? r2(s.cost / s.total) : null, mark: s.price ?? null, markAsOf: null,
    pnl: s.pnl ?? null, pnlUsd: s.pnl ?? null, pnlPct: s.pnlPct ?? null,
    value: s.value ?? null, valueUsd: s.value ?? null, deltaUsd: s.coin === HL_SPOT_QUOTE ? 0 : (s.value ?? null),
    thin: !!s.thin, locked: !!s.locked, priced: s.price != null,
  };
}

// THE ON-CHAIN WALLET, TOKEN BY TOKEN (31 Dec 2026). The weekly snapshot (WALLET_SNAPSHOT_KEY), on
// chain only (Hyperliquid spot is read live above), through the SAME gate the weekly card uses
// (lib/walletcard.js publishable: plain symbols, no unsolicited airdrops, one row per name) less the
// hidden symbols. The old summary kept only rows marked verified, which dropped real tokens Stu
// swapped into (an unverified contract he acquired), so the Book listed fewer than the card did.
// A thin market's price is shown but kept out of the total; an unpriced token is listed with no value.
const walletId = (chain, sym) => `wallet-${String(chain || 'chain').replace(/[^A-Za-z0-9]/g, '')}-${String(sym || '').replace(/[^A-Za-z0-9._-]/g, '')}`.slice(0, 40);
export function walletRow(r, { note = null, at = null } = {}) {
  const sym = symbolKey(r.coin), chain = r.chain || 'Chain', id = walletId(chain, sym);
  const book = BOOK_IDS.includes(note?.book) ? note.book : 'core';
  const total = num(r.total), price = num(r.price), value = total != null && price != null ? r2(total * price) : null;
  // COST BASIS (31 Dec 2026): typed by Stu in the drawer (setCryptoCost), as the average paid per
  // token; the chain reader knows a token was bought by a swap, not what was paid for it.
  const avg = num(note?.cost?.avg);
  const cost = avg != null && total != null ? r2(avg * total) : null;
  const pnl = cost != null && value != null ? r2(value - cost) : null;
  return {
    ...base(id, sym, 'wallet', book), venue: `${chain} wallet`, origin: 'wallet', bookSet: !!note?.book, verdict: r.verdict || walletVerdict(r), shownByYou: !!note?.show,
    label: sym, chain, side: 'long', qty: total, avg, cost, costAt: note?.cost?.at || null, mark: price, markAsOf: at,
    pnl, pnlUsd: pnl, pnlPct: pnl != null && cost > 0 ? Math.round((pnl / cost) * 1000) / 10 : null, value, valueUsd: r.thin ? null : value, deltaUsd: r.thin ? null : value,
    thin: !!r.thin, priced: price != null, verified: !!r.verified, acquired: r.acquired ?? null,
  };
}
// BOUGHT OR DROPPED ON YOU (2 Jan 2027, Stu: airdropped tokens are likely scams and don't belong in
// the dashboard). The wallet reader already asks the chain how each token arrived (lib/alchemy.js
// fetchAcquisition): a swap is one transaction in which the wallet both paid and received; an airdrop
// is a transfer in with nothing going out. The Book now keeps a token only when Stu acted on it:
//   native    the chain's own coin (ETH)
//   bought    arrived in a transaction the wallet paid in
//   known     a verified contract whose history the read could not reach (kept: USDC and the like)
//   airdrop   arrived with nothing paid: left out, whatever its contract or price
//   unchecked not verified and its history unread: left out until the chain says
// Stu can override either way from the Book (notes {show: true} or {hide: true}).
export function walletVerdict(r) {
  if (r?.native) return 'native';
  if (r?.acquired === true) return 'bought';
  if (r?.acquired === false) return 'airdrop';
  return r?.verified ? 'known' : 'unchecked';
}
const SHOWN = new Set(['native', 'bought', 'known']);
export function walletSummary(snap, { hide = new Set() } = {}) {
  if (!Array.isArray(snap?.rows)) return null;
  const onChain = snap.rows.filter(r => String(r.chain || '') !== 'Hyperliquid' && num(r.total) > 0 && isPlainSymbol(r.coin) && !hide.has(symbolKey(r.coin)));
  // One row per chain and name; two of a name keep the one bought, else the verified one (as the card's gate does).
  const byKey = new Map();
  for (const r of onChain) {
    const k = `${r.chain || ''}:${symbolKey(r.coin)}`, o = byKey.get(k);
    const rank = (x) => ({ native: 4, bought: 3, known: 2, unchecked: 1, airdrop: 0 }[walletVerdict(x)]);
    if (!o || rank(r) > rank(o)) byKey.set(k, r);
  }
  const rows = [...byKey.values()].map(r => ({ coin: r.coin, chain: r.chain || null, total: num(r.total), price: num(r.price), thin: !!r.thin, verified: !!r.verified,
    acquired: r.acquired ?? null, native: !!r.native, verdict: walletVerdict(r) }));
  return { at: snap.at || null, rows, tokens: rows.length, chains: [...new Set(rows.map(r => r.chain))].length };
}
// Which wallet rows the Book lists: Stu's override first, else the verdict.
export const walletShown = (r, note) => (note?.hide ? false : note?.show ? true : SHOWN.has(r.verdict || walletVerdict(r)));

// account: fetchHlAccount; markets: fetchHyperliquid().markets; spot: fetchHlSpot; notes: {id: {book}}
export function cryptoView({ account = null, markets = {}, spot = null, notes = {}, wallet = null, at = new Date().toISOString() } = {}) {
  const perps = (account?.positions || []).map(p => perpRow(p, { market: markets?.[p.coin] || null, note: notes[`hl-perp-${p.coin}`] }));
  const spots = (spot?.rows || []).filter(s => s.value == null ? s.total > 0 : s.value >= SPOT_DUST_USD || s.coin === HL_SPOT_QUOTE)
    .map(s => spotRow(s, { note: notes[`hl-spot-${s.coin}`] }));
  const noteOf = (r) => notes[walletId(r.chain || 'Chain', symbolKey(r.coin))];
  const wAll = wallet?.rows || [];
  const wallets = wAll.filter(r => walletShown(r, noteOf(r))).map(r => walletRow(r, { note: noteOf(r), at: wallet.at }));
  // What was left out, by name and reason, so the Book can say it and Stu can bring one back.
  const walletLeftOut = wAll.filter(r => !walletShown(r, noteOf(r))).map(r => ({ id: walletId(r.chain || 'Chain', symbolKey(r.coin)), symbol: symbolKey(r.coin), chain: r.chain,
    verdict: r.verdict || walletVerdict(r), hiddenByYou: !!noteOf(r)?.hide, priced: r.price != null }));
  const rows = [...perps, ...spots, ...wallets];
  const sum = (xs, k) => r2(xs.reduce((a, r) => a + (r[k] ?? 0), 0));
  const near = perps.filter(r => r.liqDistPct != null).sort((a, b) => a.liqDistPct - b.liqDistPct)[0] || null;
  return {
    ok: !!(account?.ok || spot?.ok), at, configured: account?.configured !== false,
    why: account?.ok || spot?.ok ? null : (account?.error || spot?.error || 'Hyperliquid did not answer'),
    rows,
    totals: {
      perpEquity: r2(num(account?.account?.accountValue)), perpPnl: sum(perps, 'pnl'), perpNotional: sum(perps, 'deltaUsd'),
      perpGross: r2(perps.reduce((a, r) => a + Math.abs(r.deltaUsd ?? 0), 0)),
      spotValue: sum(spots.filter(r => !r.thin), 'value'), spotThin: spots.filter(r => r.thin).length,
      nearestLiq: near ? { id: near.id, label: near.label, pct: near.liqDistPct } : null,
      // What the account is worth on the venue: perp equity (margin plus unrealised P&L) plus spot.
      venueValue: r2((num(account?.account?.accountValue) ?? 0) + spots.filter(r => !r.thin).reduce((a, r) => a + (r.value ?? 0), 0)),
      walletValue: wallet ? r2(wallets.filter(r => !r.thin && r.value != null).reduce((a, r) => a + r.value, 0)) : null, walletTokens: wallets.length,
      walletPnl: wallets.some(r => r.pnl != null) ? r2(wallets.reduce((a, r) => a + (r.pnl ?? 0), 0)) : null, walletCosted: wallets.filter(r => r.pnl != null).length,
    },
    wallet: wallet ? { at: wallet.at, value: r2(wallets.filter(r => !r.thin && r.value != null).reduce((a, r) => a + r.value, 0)), tokens: wallets.length,
      unpriced: wallets.filter(r => !r.priced).length, leftOut: walletLeftOut, chains: [...new Set(wallets.map(r => r.chain))].length } : null,
  };
}

// A wallet token's cost basis (the drawer): the average paid per token in USD, or the total paid with
// the holding to divide it by. null clears it. Hyperliquid rows carry the venue's own cost.
export function setCryptoCost(notes = {}, { id, avg = null, total = null, qty = null } = {}, { now = new Date().toISOString() } = {}) {
  if (!/^wallet-[A-Za-z0-9]{1,16}-[A-Za-z0-9._-]{1,24}$/.test(String(id || ''))) return { error: 'cost basis is typed for wallet tokens only' };
  const out = { ...notes };
  if (avg == null && total == null) { const { cost: _c, ...rest } = out[id] || {}; if (Object.keys(rest).length) out[id] = rest; else delete out[id]; return { notes: out }; }
  const a = avg != null ? +avg : (+total > 0 && +qty > 0 ? +total / +qty : NaN);
  if (!(a >= 0) || !Number.isFinite(a)) return { error: avg != null ? 'average cost: a number in USD per token' : 'total paid needs the holding to divide it by' };
  out[id] = { ...(out[id] || {}), cost: { avg: +a.toPrecision(8), at: now } };
  return { notes: out };
}

// Show a left-out wallet token anyway, or hide a listed one (the Book's wallet list). null clears it.
export function setWalletShow(notes = {}, { id, show = null } = {}) {
  if (!/^wallet-[A-Za-z0-9]{1,16}-[A-Za-z0-9._-]{1,24}$/.test(String(id || ''))) return { error: 'not a wallet token id' };
  const out = { ...notes };
  const { show: _s, hide: _h, ...rest } = out[id] || {};
  const next = show === true ? { ...rest, show: true } : show === false ? { ...rest, hide: true } : rest;
  if (Object.keys(next).length) out[id] = next; else delete out[id];
  return { notes: out };
}

// put a book on a crypto row (the drawer's Book select). null clears it back to the default.
export function setCryptoBook(notes = {}, { id, book } = {}) {
  if (!/^(hl-(perp|spot)-[A-Za-z0-9@._-]{1,24}|wallet-[A-Za-z0-9]{1,16}-[A-Za-z0-9._-]{1,24})$/.test(String(id || ''))) return { error: 'not a crypto row id' };
  if (book != null && !BOOK_IDS.includes(book)) return { error: `book: ${BOOK_IDS.join(', ')} or null` };
  const out = { ...notes };
  // Clearing the book keeps anything else on the row (a wallet token's cost basis).
  if (book == null) { const { book: _b, ...rest } = out[id] || {}; if (Object.keys(rest).length) out[id] = rest; else delete out[id]; } else out[id] = { ...(out[id] || {}), book };
  return { notes: out };
}
