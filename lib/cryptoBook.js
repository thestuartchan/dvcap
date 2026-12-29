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

// The weekly wallet snapshot, summed: on-chain only (Hyperliquid spot is read live above), vouched
// and priced rows only, with the snapshot's date. Never per token: a summary line.
export function walletSummary(snap) {
  if (!Array.isArray(snap?.rows)) return null;
  const rows = snap.rows.filter(r => String(r.chain || '') !== 'Hyperliquid');
  const ok = rows.filter(r => r.price != null && !r.thin && r.verified !== false && num(r.total) != null);
  return { at: snap.at || null, value: r2(ok.reduce((a, r) => a + num(r.total) * num(r.price), 0)), tokens: ok.length,
    unpriced: rows.length - ok.length, chains: [...new Set(ok.map(r => r.chain))].length };
}

// account: fetchHlAccount; markets: fetchHyperliquid().markets; spot: fetchHlSpot; notes: {id: {book}}
export function cryptoView({ account = null, markets = {}, spot = null, notes = {}, wallet = null, at = new Date().toISOString() } = {}) {
  const perps = (account?.positions || []).map(p => perpRow(p, { market: markets?.[p.coin] || null, note: notes[`hl-perp-${p.coin}`] }));
  const spots = (spot?.rows || []).filter(s => s.value == null ? s.total > 0 : s.value >= SPOT_DUST_USD || s.coin === HL_SPOT_QUOTE)
    .map(s => spotRow(s, { note: notes[`hl-spot-${s.coin}`] }));
  const rows = [...perps, ...spots];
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
    },
    wallet,
  };
}

// put a book on a crypto row (the drawer's Book select). null clears it back to the default.
export function setCryptoBook(notes = {}, { id, book } = {}) {
  if (!/^hl-(perp|spot)-[A-Za-z0-9@._-]{1,24}$/.test(String(id || ''))) return { error: 'not a crypto row id' };
  if (book != null && !BOOK_IDS.includes(book)) return { error: `book: ${BOOK_IDS.join(', ')} or null` };
  const out = { ...notes };
  if (book == null) delete out[id]; else out[id] = { ...(out[id] || {}), book };
  return { notes: out };
}
