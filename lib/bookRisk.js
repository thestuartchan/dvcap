// lib/bookRisk.js — the Book's Risk view (Book redesign B4, 27 Dec 2026): what the book is
// carrying, how it sits against the regime's allocation, and what the hedges pay in a drop.
//
// Built on Book v2's rows (lib/bookEngine.js), the book IBKR's statement makes, not the old
// console's. Pure: the route (api/flex-sync.js ?book2=risk) fetches the greeks, the daily closes
// and NLV, and hands them in.
//
// ── THREE QUESTIONS ──────────────────────────────────────────────────────────
//   Allocation  each book's value as % of NLV. Cash is what is left: NLV less everything invested,
//               so broker cash, T-bill ETFs and short-sale proceeds all land there. Futures carry
//               no capital (their P&L is already in cash): they count in exposure, not here.
//   Exposure    delta-notional per underlying, in USD, and the same weighted by each name's beta
//               to QQQ, so a book of 30 names reads as one QQQ-equivalent number.
//   Scenarios   QQQ moves by m; every underlying moves by its own beta × m at once; each option
//               leg is repriced (Black-Scholes at its own implied vol, same expiry), so a put
//               spread's payoff bends and caps the way the real one does. Shares and futures move
//               linearly. The hedge book's P&L against the rest is the cover.
//
// ── WHAT IT DOES NOT CLAIM ───────────────────────────────────────────────────
// Betas are 60 trading days of daily returns. In a crash correlations rise, so a credit hedge (a
// HYG put spread at beta ~0.3) usually pays MORE than this says, and a non-US name's same-day beta
// reads low (its session closes before New York opens). A line with no beta, no implied vol or no
// FX rate is left out of the scenario and named, never guessed.
//
// PRIVATE. Positions, sizes and NLV: the signed-in Book page only. Never a public route, a card
// or a log.
import { bookOf } from './books.js';
import { isCashEquivalent } from './cashEquivalents.js';
import { price as bsPrice, impliedVol, yearsTo } from './blackscholes.js';
import { familyOf, parentFamily } from './futuresContracts.js';
import { quoteSymbolFor } from './listings.js';
import { CURRENCIES } from './fxrates.js';

export const BOOK2_RISK_KEY = 'dvcap:book2:risk:v1';       // the computed view, cached a few minutes
export const BOOK2_RISK_PX_KEY = 'dvcap:book2:risk-px:v1';  // daily closes → betas, refreshed once a day
export const RISK_TTL_S = 300;
export const BETA_WINDOW = 60;
export const BETA_MIN = 20;                                 // fewer overlapping returns: no beta
export const BENCH = 'QQQ';
export const SCENARIOS = Object.freeze([-0.05, -0.1, -0.2, 0.05]);

const num = (v) => { if (v == null || v === '') return null; const n = Number(v); return Number.isFinite(n) ? n : null; };
const r0 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x));
const r1 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10) / 10);
const r2 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 100) / 100);

// The price series each underlying is read from. A futures family reads its continuous contract;
// a cash index option its index; anything else its own listing (lib/listings.js), bare for the US.
const FUTURE_YAHOO = Object.freeze({ ES: 'ES=F', NQ: 'NQ=F', CL: 'CL=F', GC: 'GC=F', NG: 'NG=F', BZ: 'BZ=F', NKD: 'NKD=F', N225MC: '^N225', '6J': '6J=F', ZN: 'ZN=F' });
const INDEX_YAHOO = Object.freeze({ SPX: '^GSPC', SPXW: '^GSPC', XSP: '^GSPC', NDX: '^NDX', NDXP: '^NDX', RUT: '^RUT', VIX: '^VIX' });

export const kindOf = (r) => (r?.instrument === 'option' || r?.instrument === 'spread' || (Array.isArray(r?.legs) && r.legs.length) ? 'option'
  : r?.margined || familyOf(r?.symbol) ? 'future' : 'stock');

export function yahooSymbolOf(r) {
  const kind = kindOf(r);
  const root = String(r?.underlying || r?.symbol || '').toUpperCase().trim().split(/\s/)[0];
  if (!root) return null;
  if (kind === 'future') { const f = familyOf(r.symbol); return f ? (FUTURE_YAHOO[parentFamily(f)] || FUTURE_YAHOO[f] || null) : null; }
  if (INDEX_YAHOO[root]) return INDEX_YAHOO[root];
  if (kind === 'option' && FUTURE_YAHOO[parentFamily(familyOf(root)) || '']) return FUTURE_YAHOO[parentFamily(familyOf(root))];
  const q = String(r?.quoteSymbol || '').trim().toUpperCase();
  if (q) return q;
  const listed = quoteSymbolFor({ root, symbol: r?.symbol, listingExchange: r?.exchange, currency: r?.currency });
  return listed || root;
}

// The FX symbols the route must read for a set of rows (units of the currency per USD).
export const fxSymbolsOf = (rows = []) => [...new Set((rows || []).map(r => String(r?.currency || 'USD').toUpperCase()))]
  .filter(c => c !== 'USD' && CURRENCIES[c]?.symbol).map(c => CURRENCIES[c].symbol);

// Units per USD from the closes read, with a hard peg's published parity as the fallback, and
// where each came from, so the page can say which rate turned a figure into dollars.
export function ratesFrom(series = {}) {
  const rates = { USD: 1 }, sources = {};
  for (const [code, meta] of Object.entries(CURRENCIES)) {
    if (code === 'USD') continue;
    const last = num(series?.[meta.symbol]?.last);
    if (last != null && last > 0) { rates[code] = last; sources[code] = `${meta.symbol} close ${series[meta.symbol].lastDate || ''}`.trim(); }
    else if (meta.peg === 'hard' && meta.pegRate) { rates[code] = meta.pegRate; sources[code] = 'published peg'; }
  }
  return { rates, sources };
}

// ── BETA ─────────────────────────────────────────────────────────────────────
// Daily closes {date: close} for a name and the benchmark → beta of daily returns over the last
// `window` dates both traded. null below BETA_MIN overlapping returns.
export function betaOf(closes = {}, bench = {}, { window = BETA_WINDOW, min = BETA_MIN } = {}) {
  const dates = Object.keys(closes || {}).filter(d => bench?.[d] != null && closes[d] != null).sort();
  const tail = dates.slice(-(window + 1));
  const x = [], y = [];
  for (let i = 1; i < tail.length; i++) {
    const a0 = num(closes[tail[i - 1]]), a1 = num(closes[tail[i]]), b0 = num(bench[tail[i - 1]]), b1 = num(bench[tail[i]]);
    if (!(a0 > 0 && a1 > 0 && b0 > 0 && b1 > 0)) continue;
    y.push(a1 / a0 - 1); x.push(b1 / b0 - 1);
  }
  if (x.length < min) return null;
  const mx = x.reduce((s, v) => s + v, 0) / x.length, my = y.reduce((s, v) => s + v, 0) / y.length;
  let cov = 0, vx = 0;
  for (let i = 0; i < x.length; i++) { cov += (x[i] - mx) * (y[i] - my); vx += (x[i] - mx) ** 2; }
  return vx > 0 ? r2(cov / vx) : null;
}

// The route's per-symbol summary of a close series: {last, lastDate, beta, n}.
export function seriesSummary(closes = {}, bench = {}, sym = null) {
  const dates = Object.keys(closes || {}).sort();
  const lastDate = dates[dates.length - 1] || null;
  return { last: lastDate ? num(closes[lastDate]) : null, lastDate, beta: sym === BENCH ? 1 : betaOf(closes, bench), n: dates.length };
}

// ── ONE ROW, PRICED ──────────────────────────────────────────────────────────
// The row's legs as signed contracts: a short row's legs are written as the spread bought, so each
// leg's sign turns with the row's side (the same rule as lib/bookBlotter.js contractsOf).
export function legsOf(r) {
  const qty = num(r?.derived?.qty) ?? 0, dir = r?.side === 'short' ? -1 : 1;
  return (Array.isArray(r?.legs) ? r.legs : []).map(l => ({
    right: String(l.right || '').toUpperCase() === 'P' ? 'P' : 'C', strike: num(l.strike), expiry: l.expiry || null,
    qty: qty * (num(l.ratio) || 1) * (l.side === 'short' ? -1 : 1) * dir,
    key: `${String(r.underlying || r.symbol || '').toUpperCase().split(/\s/)[0]}|${l.expiry}|${String(l.right || '').toUpperCase() === 'P' ? 'P' : 'C'}|${num(l.strike)}`,
  }));
}

// What a set of legs pays at expiry with the underlying at S, per one unit of the row (× mult).
const payoff = (legs, S) => legs.reduce((s, l) => s + l.qty * (l.right === 'C' ? Math.max(0, S - l.strike) : Math.max(0, l.strike - S)), 0);
// The most a row can be worth at expiry, or null when it is open-ended (still gaining above the top
// strike) or has no legs.
export function maxPayoff(legs = [], mult = 100) {
  const ks = legs.map(l => l.strike).filter(k => k > 0);
  if (!ks.length) return null;
  const top = Math.max(...ks);
  if (payoff(legs, top * 2) > payoff(legs, top * 1.5) + 1e-9) return null;
  return r0(Math.max(...[0, ...ks, top * 2].map(S => payoff(legs, S))) * mult);
}

// Each leg's implied vol: the feed's own, else backed out of the feed's mark at today's spot.
function legVol(l, g, S, now) {
  const T = yearsTo(l.expiry, now);
  if (!(T > 0) || !(S > 0) || !(l.strike > 0)) return { T, sigma: null };
  const iv = num(g?.iv);
  if (iv != null && iv > 0.01 && iv < 5) return { T, sigma: iv };
  const bid = num(g?.bid), ask = num(g?.ask);
  const mark = num(g?.mark) ?? (bid != null && ask != null && ask >= bid ? (bid + ask) / 2 : null);
  return { T, sigma: mark != null && mark > 0 ? impliedVol({ S, K: l.strike, T, mark, right: l.right }) : null };
}

// One row with everything the three questions need, all money in USD.
// ctx: { greeks: {key: {delta, gamma, iv, mark, bid, ask}}, px: {yahooSym: {last, beta}}, rates, now }
export function riskLine(r, { greeks = {}, px = {}, rates = { USD: 1 }, now = new Date().toISOString() } = {}) {
  const kind = kindOf(r);
  const qty = num(r?.derived?.qty) ?? 0, dir = r?.side === 'short' ? -1 : 1;
  const mult = num(r?.multiplier) || (kind === 'option' ? 100 : 1);
  const ccy = String(r?.currency || 'USD').toUpperCase();
  const rate = num(rates?.[ccy]);
  const usd = (v) => (v == null || !(rate > 0) ? null : v / rate);
  const ySym = yahooSymbolOf(r);
  const S = kind === 'stock' || kind === 'future' ? (num(px?.[ySym]?.last) ?? num(r?.mark)) : num(px?.[ySym]?.last);
  const beta = num(px?.[ySym]?.beta);
  const cash = kind === 'stock' && isCashEquivalent(r);
  const legs = kind === 'option' ? legsOf(r) : [];
  const book = cash ? 'cash' : bookOf(r);
  const label = legs.length ? `${r.underlying || r.symbol} ${legs.map(l => `${l.strike}${l.right}`).join('/')} ${legs[0]?.expiry || ''}`.trim() : r.symbol;
  const value = kind === 'future' ? 0 : (r?.mark != null ? usd(num(r.mark) * qty * mult * dir) : null);
  const why = [];
  if (!(rate > 0)) why.push(`no ${ccy} rate`);

  // Delta-notional and the scenario's repricing.
  let deltaNotional;
  const legPriced = [];
  if (kind === 'option') {
    let dn = 0, ok = true;
    for (const l of legs) {
      const g = greeks[l.key] || null;
      const { T, sigma } = legVol(l, g, S, now);
      const delta = num(g?.delta);
      legPriced.push({ ...l, T, sigma, delta, gamma: num(g?.gamma) });
      if (delta == null || S == null) ok = false; else dn += delta * l.qty * mult * S;
    }
    deltaNotional = ok && legs.length ? usd(dn) : null;
    if (S == null) why.push('no underlying price');
    else if (legPriced.some(l => l.sigma == null && l.delta == null)) why.push('no greeks for a leg');
  } else if (cash) {
    deltaNotional = 0;
  } else {
    deltaNotional = S != null ? usd(S * qty * mult * dir) : null;
    if (S == null) why.push('no price');
  }
  if (beta == null && !cash) why.push('no beta');

  // P&L if the underlying moves by `u` (a fraction), in USD; null when it cannot be priced.
  const pnlAt = (u) => {
    if (cash) return 0;
    if (S == null || !(rate > 0)) return null;
    if (kind !== 'option') return usd(S * u * qty * mult * dir);
    let p = 0;
    for (const l of legPriced) {
      const S1 = S * (1 + u);
      if (l.sigma != null && l.T > 0) p += (bsPrice({ S: S1, K: l.strike, T: l.T, sigma: l.sigma, right: l.right }) - bsPrice({ S, K: l.strike, T: l.T, sigma: l.sigma, right: l.right })) * l.qty * mult;
      else if (l.delta != null) { const dS = S * u; p += (l.delta * dS + 0.5 * (l.gamma || 0) * dS * dS) * l.qty * mult; }
      else return null;
    }
    return usd(p);
  };
  return {
    id: r.id, label, symbol: r.symbol, kind, book, cash, currency: ccy, ySym, spot: S, beta, rate: rate > 0 ? rate : null,
    value: r0(value), deltaNotional: r0(deltaNotional), betaNotional: deltaNotional != null && beta != null ? r0(deltaNotional * beta) : (cash ? 0 : null),
    maxValue: kind === 'option' ? (() => { const m = maxPayoff(legs, mult); return m == null ? null : r0(usd(m)); })() : null,
    excluded: why.length ? why.join(', ') : null,
    pnlAt: (m) => (beta == null && !cash ? null : pnlAt((beta ?? 0) * m)),
  };
}

// ── THE VIEW ─────────────────────────────────────────────────────────────────
export const BOOK_ORDER = Object.freeze(['core', 'tactical', 'hedge', 'income', 'cash', 'unlabelled']);

export function riskView({ rows = [], greeks = {}, px = {}, rates = { USD: 1 }, rateSources = {}, nlv = null, now = new Date().toISOString(), scenarios = SCENARIOS } = {}) {
  const open = (rows || []).filter(r => r?.derived?.status === 'open' && (num(r?.derived?.qty) ?? 0) !== 0);
  const lines = open.map(r => riskLine(r, { greeks, px, rates, now }));
  const N = num(nlv);
  const pct = (v) => (N > 0 && v != null ? r1((v / N) * 100) : null);

  // Allocation. Cash = NLV less everything invested (the T-bill ETFs are named inside it).
  const sums = {};
  for (const l of lines) { const b = l.book || 'unlabelled'; if (b === 'cash' || l.value == null) continue; sums[b] = (sums[b] || 0) + l.value; }
  const bills = lines.filter(l => l.cash).reduce((s, l) => s + (l.value || 0), 0);
  const invested = Object.values(sums).reduce((s, v) => s + v, 0);
  const cash = N > 0 ? N - invested : null;
  const allocation = BOOK_ORDER.map(b => {
    const v = b === 'cash' ? cash : sums[b] ?? (b === 'unlabelled' ? null : 0);
    return v == null ? null : { book: b, value: r0(v), pct: pct(v), lines: lines.filter(l => (l.book || 'unlabelled') === b).length,
      ...(b === 'cash' ? { bills: r0(bills), broker: cash != null ? r0(cash - bills) : null } : {}) };
  }).filter(Boolean);
  const unvalued = lines.filter(l => l.value == null && l.kind !== 'future').map(l => l.label);

  // Exposure per underlying.
  const byRoot = new Map();
  for (const l of lines) {
    if (l.cash) continue;
    const root = String(l.ySym || l.symbol || '').toUpperCase();
    const g = byRoot.get(root) || { root, currency: l.currency, deltaNotional: 0, shares: 0, options: 0, betaNotional: 0, beta: l.beta, lines: 0, unpriced: 0, books: new Set() };
    g.lines++; g.books.add(l.book || 'unlabelled');
    if (l.deltaNotional == null) g.unpriced++; else { g.deltaNotional += l.deltaNotional; if (l.kind === 'option') g.options += l.deltaNotional; else g.shares += l.deltaNotional; }
    if (l.betaNotional != null) g.betaNotional += l.betaNotional;
    byRoot.set(root, g);
  }
  const names = [...byRoot.values()].map(g => ({ root: g.root, currency: g.currency, deltaNotional: r0(g.deltaNotional), shares: r0(g.shares), options: r0(g.options), pct: pct(g.deltaNotional), beta: g.beta, betaNotional: r0(g.betaNotional),
    lines: g.lines, unpriced: g.unpriced, books: [...g.books] })).sort((a, b) => Math.abs(b.deltaNotional) - Math.abs(a.deltaNotional));
  const net = names.reduce((s, n) => s + (n.deltaNotional || 0), 0);
  const gross = names.reduce((s, n) => s + Math.abs(n.deltaNotional || 0), 0);
  const betaNet = names.reduce((s, n) => s + (n.betaNotional || 0), 0);
  const exposure = { net: r0(net), gross: r0(gross), betaNet: r0(betaNet), netPct: pct(net), grossPct: pct(gross), betaNetPct: pct(betaNet), names };

  // Scenarios: hedges against the rest.
  const excluded = lines.filter(l => l.excluded && !l.cash).map(l => ({ label: l.label, why: l.excluded }));
  const scen = scenarios.map(m => {
    const byBook = {};
    let hedge = 0, rest = 0, priced = 0;
    for (const l of lines) {
      const p = l.pnlAt(m);
      if (p == null) continue;
      priced++;
      const b = l.book || 'unlabelled';
      byBook[b] = r0((byBook[b] || 0) + p);
      if (b === 'hedge') hedge += p; else rest += p;
    }
    const netP = hedge + rest;
    return { move: m, hedges: r0(hedge), rest: r0(rest), net: r0(netP), netPct: pct(netP), cover: rest < 0 ? r0((hedge / -rest) * 100) : null, byBook, priced };
  });

  // The hedges themselves: each one's worth now, at QQQ −10%, and at most.
  const hedges = lines.filter(l => l.book === 'hedge').map(l => ({ id: l.id, label: l.label, currency: l.currency, value: l.value, at10: r0(l.pnlAt(-0.1)), maxValue: l.maxValue, beta: l.beta, excluded: l.excluded }))
    .sort((a, b) => (b.at10 ?? -Infinity) - (a.at10 ?? -Infinity));

  // Every currency the book holds besides USD: the rate used, where it came from, and how much of
  // the book (by value) was converted with it. A currency with no rate is named, never summed.
  const fx = [...new Set(lines.map(l => l.currency).filter(c => c !== 'USD'))].sort().map(c => ({
    currency: c, sign: CURRENCIES[c]?.sign || c, rate: rates?.[c] ?? null, source: rateSources?.[c] || null,
    lines: lines.filter(l => l.currency === c).length, value: r0(lines.filter(l => l.currency === c).reduce((s, l) => s + (l.value || 0), 0)),
  }));

  return { ok: true, currency: 'USD', nlv: r0(N), fx, allocation, unvalued, exposure, scenarios: scen, hedges, excluded, lines: lines.length };
}

// The targets each book sits against, from the Plan tab's blended posture (lib/plan.js
// blendedPosture). The Plan's buckets map one to one: long-term holds are Core, deployment-ready is
// Tactical, insurance is Hedges.
export const TARGET_BUCKET = Object.freeze({ core: 'longTermHolds', tactical: 'deploymentReady', hedge: 'insurance', income: 'income', cash: 'cash' });
export function targetsFrom(blend) {
  if (!blend?.buckets) return null;
  const out = {};
  for (const [book, k] of Object.entries(TARGET_BUCKET)) { const b = blend.buckets[k]; if (b) out[book] = { lo: b.lo, hi: b.hi, mid: b.mid }; }
  return out;
}
// Where a book sits against its target range: under, in, over (null without one).
export const versus = (pctNow, t) => (pctNow == null || !t ? null : pctNow < t.lo ? 'under' : pctNow > t.hi ? 'over' : 'in');
