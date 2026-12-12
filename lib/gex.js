// lib/gex.js — gamma exposure: aggregate, flip level, walls, and how much of it is assumption.
//
// GEX = [Σ(Γcall · OIcall) − Σ(Γput · OIput)] × 100 × S² × 0.01
//
// The 100 is the contract multiplier. S² × 0.01 turns gamma — which is per $1 of spot — into
// dollars of delta the dealer must trade per 1% move, which is the only form in which the number
// means anything operationally.
//
// ── ON THE TWO CONVENTIONS ───────────────────────────────────────────────────
// The brief asks for both dealer sign conventions, and for a fragility flag when they disagree on
// the flip level. They cannot disagree. "Dealers long calls, short puts" is (+1, −1) and its
// inverse is (−1, +1), which is the first negated TERM BY TERM — so the second profile is the
// first reflected through zero, and a reflection has exactly the same zeros. Verified numerically
// in the tests: at every spot, B === −A to machine precision, and the two flip levels are equal.
//
// So both are computed and stored as asked, and the flag they were meant to raise is replaced with
// one that measures something. The real uncertainty is not WHICH way the signs point, it is that
// the whole model assumes every put is dealer-short — dealers are the other side of customer flow,
// and customers do not only buy puts. `flipFragility` relaxes that: it re-solves the flip with a
// fraction of put open interest held the other way, and reports how far the level moves. A flip
// that barely moves is a level worth trading around; one that slides fifteen points on a plausible
// change of assumption is a number with a story attached, and the panel says so.

import { gamma as bsGamma, yearsTo } from './blackscholes.js';

export const GEX_CONVENTIONS = Object.freeze({
  longCallsShortPuts: { call: 1, put: -1 },   // the classic, and the default everywhere it is quoted
  shortCallsLongPuts: { call: -1, put: 1 },   // its exact reflection — same flip, opposite sign
});
export const CONTRACT_MULTIPLIER = 100;
// How far either side of spot to look for the flip, and how finely. ±10% matches the strike trim:
// beyond it there is no open interest worth solving against.
export const FLIP_SCAN_PCT = 10;
export const FLIP_SCAN_STEPS = 400;
// The put-positioning assumption is relaxed this far when measuring fragility. 25% of put OI on
// the other side is a large but not absurd departure from "dealers are short every put".
export const FRAGILITY_FRACS = Object.freeze([0, 0.05, 0.10, 0.15, 0.20, 0.25]);

const num = (v) => (v == null || v === '' || !Number.isFinite(+v)) ? null : +v;

// One contract's gamma at a given spot. Returns null — never 0 — when it cannot be computed, so a
// missing IV drops out of the sum instead of quietly pulling the aggregate toward zero.
export function contractGamma(c, { S, r = 0, q = 0, now } = {}) {
  const T = c?.T != null ? num(c.T) : yearsTo(c?.expiry, now);
  const iv = num(c?.iv);
  if (T == null || iv == null || !(iv > 0)) return null;
  return bsGamma({ S, K: num(c?.strike), T, r, q, sigma: iv });
}

// Net GAMMA (not dollars) across the chain at a hypothetical spot.
// `dealerLongPutFrac` is the fragility knob: 0 means every put is dealer-short, 0.5 means puts net
// to nothing. It scales the put leg by (1 − 2f), which is the net of (1−f) short and f long.
export function netGammaAt(chain = [], S, {
  r = 0, q = 0, now, convention = 'longCallsShortPuts', dealerLongPutFrac = 0,
} = {}) {
  const sign = GEX_CONVENTIONS[convention] || GEX_CONVENTIONS.longCallsShortPuts;
  const f = Math.max(0, Math.min(0.5, num(dealerLongPutFrac) ?? 0));
  let net = 0, used = 0, skipped = 0;
  for (const c of (Array.isArray(chain) ? chain : [])) {
    const oi = num(c?.oi);
    const g = contractGamma(c, { S, r, q, now });
    if (g == null || oi == null || oi <= 0) { skipped++; continue; }
    const isCall = c.type === 'call';
    const s = isCall ? sign.call : sign.put * (1 - 2 * f);
    net += s * g * oi;
    used++;
  }
  return { net, used, skipped };
}

// Gamma → dollars per 1% move.
export const toDollarGex = (netGamma, S) => {
  const s = num(S), g = num(netGamma);
  return (s == null || g == null) ? null : g * CONTRACT_MULTIPLIER * s * s * 0.01;
};

// ── the flip ─────────────────────────────────────────────────────────────────
// The spot at which net gamma crosses zero. Solved by scanning, not by algebra: gamma is not
// monotone in S and the sum can cross more than once, so a closed form would be answering a
// different question. The scan reports the crossing NEAREST SPOT, which is the one that governs
// behaviour today, and says how many it found — more than one is itself information.
export function flipLevel(chain = [], { S, r = 0, q = 0, now, convention = 'longCallsShortPuts',
  dealerLongPutFrac = 0, scanPct = FLIP_SCAN_PCT, steps = FLIP_SCAN_STEPS } = {}) {
  const s = num(S);
  if (s == null || !(s > 0) || !Array.isArray(chain) || !chain.length) {
    return { level: null, crossings: 0, all: [], reason: 'no spot or no chain' };
  }
  const lo = s * (1 - scanPct / 100), hi = s * (1 + scanPct / 100);
  const step = (hi - lo) / steps;
  const opts = { r, q, now, convention, dealerLongPutFrac };
  const all = [];
  let prevX = lo, prevY = netGammaAt(chain, lo, opts).net;
  for (let i = 1; i <= steps; i++) {
    const x = lo + i * step;
    const y = netGammaAt(chain, x, opts).net;
    if (prevY === 0) all.push(prevX);
    else if ((prevY < 0) !== (y < 0)) {
      // Linear interpolation between the bracketing points. The profile is smooth at this
      // resolution, so this is accurate to well under a tick.
      all.push(prevX + (x - prevX) * (Math.abs(prevY) / (Math.abs(prevY) + Math.abs(y))));
    }
    prevX = x; prevY = y;
  }
  if (!all.length) {
    // No crossing inside the scan is a real answer: the book is one-signed across the whole
    // plausible range. Saying "no flip in ±10%" is very different from saying the flip is at spot.
    const sign = netGammaAt(chain, s, opts).net >= 0 ? 'positive' : 'negative';
    return { level: null, crossings: 0, all: [], reason: `net gamma stays ${sign} across ±${scanPct}% of spot` };
  }
  const nearest = all.reduce((a, b) => Math.abs(b - s) < Math.abs(a - s) ? b : a);
  return { level: +nearest.toFixed(4), crossings: all.length, all: all.map(v => +v.toFixed(4)), reason: null };
}

// How much of the flip is assumption. Re-solves it with a slice of put OI held the other way and
// reports the spread. This is what the two-conventions flag was reaching for and could not measure.
export function flipFragility(chain = [], opts = {}, fracs = FRAGILITY_FRACS) {
  const points = fracs.map(f => ({ frac: f, level: flipLevel(chain, { ...opts, dealerLongPutFrac: f }).level }))
    .filter(p => p.level != null);
  if (points.length < 2) {
    return { points, zone: null, spread: null, spreadPctOfSpot: null, fragile: false,
      note: 'not enough solutions to compare — the book has no flip across the assumption range' };
  }
  const levels = points.map(p => p.level);
  const lo = +Math.min(...levels).toFixed(4), hi = +Math.max(...levels).toFixed(4);
  const spread = +(hi - lo).toFixed(4);
  const S = num(opts?.S);
  const spreadPctOfSpot = S ? +((spread / S) * 100).toFixed(2) : null;
  // MEASURED, NOT GUESSED. Across every book shape tried — lopsided, thin-winged, wide — the flip
  // moves 3 to 5 points on a 25% change in the put assumption. That is not a quirk of one fixture:
  // the flip is BY DEFINITION the spot where call gamma balances put gamma, so reweighting the put
  // side moves it directly. The honest output is therefore a ZONE, and the boolean below fires
  // often on purpose. A flag that is usually true and correct beats one tuned until it is quiet.
  const fragile = spreadPctOfSpot != null && spreadPctOfSpot > 1.0;
  return {
    points, zone: { lo, hi }, spread, spreadPctOfSpot, fragile,
    note: fragile
      ? `flip zone ${lo}–${hi} (${spread} wide, ${spreadPctOfSpot}% of spot) as the dealer put assumption varies — a zone, not a line`
      : `the flip holds inside ${spread} (${spreadPctOfSpot}% of spot) across the assumption range — tight enough to read as a level`,
  };
}

// ── walls ────────────────────────────────────────────────────────────────────
// The strikes carrying the most gamma-weighted open interest. Weighted, not raw OI: a far strike
// with enormous OI and no gamma pins nothing, and a raw-OI "wall" is the most common way this
// analysis is got wrong.
export function walls(chain = [], { S, r = 0, q = 0, now } = {}) {
  const byStrike = new Map();
  for (const c of (Array.isArray(chain) ? chain : [])) {
    const k = num(c?.strike), oi = num(c?.oi);
    const g = contractGamma(c, { S, r, q, now });
    if (k == null || oi == null || g == null || oi <= 0) continue;
    if (!byStrike.has(k)) byStrike.set(k, { strike: k, callGamma: 0, putGamma: 0, callOi: 0, putOi: 0 });
    const row = byStrike.get(k);
    if (c.type === 'call') { row.callGamma += g * oi; row.callOi += oi; }
    else { row.putGamma += g * oi; row.putOi += oi; }
  }
  const rows = [...byStrike.values()]
    .map(r0 => ({ ...r0, netGamma: r0.callGamma - r0.putGamma,
      callGexUsd: toDollarGex(r0.callGamma, S), putGexUsd: toDollarGex(r0.putGamma, S),
      netGexUsd: toDollarGex(r0.callGamma - r0.putGamma, S) }))
    .sort((a, b) => a.strike - b.strike);
  const top = (key) => rows.reduce((best, r0) => (best == null || r0[key] > best[key]) ? r0 : best, null);
  const cw = top('callGamma'), pw = top('putGamma');
  return {
    byStrike: rows,
    callWall: cw && cw.callGamma > 0 ? cw.strike : null,
    putWall: pw && pw.putGamma > 0 ? pw.strike : null,
  };
}

// ── the row that gets stored ─────────────────────────────────────────────────
// ── AT-THE-MONEY IMPLIED VOL, PER EXPIRY ─────────────────────────────────────
// The vol an expected move should be scaled by. The OI-weighted figure on the summary is not it:
// weighting by open interest pulls in the put skew (the heavily held downside strikes carry the
// highest vols), so it reads several points above the money — measured on CBOE's chain on
// 2026-10-01, QQQ 29-day ATM 19.7% against 22.2% OI-weighted on the same expiry.
//
// Per strike, the mean of the call and put vol (either alone when only one is quoted), then linear
// in strike between the two strikes either side of spot. Vols outside the plausible band are
// skipped (the same 3%–500% band lib/optionsChain.js applies to a Yahoo quote). An expiry whose
// strikes do not straddle spot has no ATM vol — null, never the nearest wing.
export function atmIvByExpiry(contracts = [], spot, { now = new Date().toISOString(), minIv = 0.03, maxIv = 5 } = {}) {
  const S = num(spot);
  if (!(S > 0)) return [];
  const by = new Map();
  for (const c of contracts) {
    const k = num(c?.strike), iv = num(c?.iv);
    if (!c?.expiry || k == null || iv == null || iv < minIv || iv > maxIv) continue;
    const e = by.get(c.expiry) || new Map();
    const at = e.get(k) || [];
    at.push(iv); e.set(k, at); by.set(c.expiry, e);
  }
  const out = [];
  for (const [expiry, strikes] of [...by.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const T = yearsTo(expiry, now);
    if (T == null) continue;
    const ks = [...strikes.keys()].sort((a, b) => a - b);
    const lo = ks.filter(k => k <= S).pop(), hi = ks.find(k => k >= S);
    if (lo == null || hi == null) { out.push({ expiry, years: +T.toFixed(5), iv: null, strikes: null }); continue; }
    const mean = (k) => strikes.get(k).reduce((a, b) => a + b, 0) / strikes.get(k).length;
    const iv = hi === lo ? mean(lo) : mean(lo) + (mean(hi) - mean(lo)) * (S - lo) / (hi - lo);
    out.push({ expiry, years: +T.toFixed(5), iv: +iv.toFixed(4), strikes: hi === lo ? [lo] : [lo, hi] });
  }
  return out;
}

export function gexSummary(chain = [], { S, r = 0, q = 0, now, date = null, symbol = null, advUsd = null } = {}) {
  const s = num(S);
  const base = { r, q, now };
  const gA = netGammaAt(chain, s, { ...base, convention: 'longCallsShortPuts' });
  const gB = netGammaAt(chain, s, { ...base, convention: 'shortCallsLongPuts' });
  const w = walls(chain, { S: s, r, q, now });
  const flipA = flipLevel(chain, { S: s, ...base, convention: 'longCallsShortPuts' });
  const flipB = flipLevel(chain, { S: s, ...base, convention: 'shortCallsLongPuts' });
  const frag = flipFragility(chain, { S: s, ...base, convention: 'longCallsShortPuts' });

  const calls = chain.filter(c => c?.type === 'call');
  const puts = chain.filter(c => c?.type === 'put');
  const sumOi = (xs) => xs.reduce((a, c) => a + (num(c?.oi) ?? 0), 0);
  const oiWeightedIv = (xs) => {
    let wsum = 0, isum = 0;
    for (const c of xs) { const oi = num(c?.oi), iv = num(c?.iv); if (oi > 0 && iv > 0) { wsum += oi; isum += oi * iv; } }
    return wsum > 0 ? +(isum / wsum).toFixed(4) : null;
  };

  const gexUsd = toDollarGex(gA.net, s);
  return {
    date, symbol, spot: s,
    // WHEN, not just which day. A daily row quoted to two decimals at 14:00 off an 09:00 capture
    // is not wrong, it is stale — and stale reads precise, which is worse. The panel needs hours.
    asOf: now || new Date().toISOString(),
    // Both conventions, as asked. They are exact reflections; the tests assert it rather than
    // leaving a reader to wonder whether the second column is telling them anything new.
    gexUsd, gexUsdInverse: toDollarGex(gB.net, s),
    netGamma: gA.net,
    flipLevel: flipA.level, flipCrossings: flipA.crossings, flipReason: flipA.reason,
    flipLevelInverse: flipB.level,
    // True by construction; stored so a future change that breaks it is visible in the data.
    conventionsAgreeOnFlip: flipA.level != null && flipB.level != null
      ? Math.abs(flipA.level - flipB.level) < 1e-6 : null,
    flipSpread: frag.spread, flipSpreadPctOfSpot: frag.spreadPctOfSpot,
    flipZoneLo: frag.zone?.lo ?? null, flipZoneHi: frag.zone?.hi ?? null,
    flipFragile: frag.fragile, flipNote: frag.note,
    callWall: w.callWall, putWall: w.putWall,
    callOi: sumOi(calls), putOi: sumOi(puts),
    oiWeightedIv: oiWeightedIv(chain),
    contracts: chain.length, contractsUsed: gA.used, contractsSkipped: gA.skipped,
    // NORMALISED so the series stays comparable as the index level drifts. A raw dollar GEX from
    // 2026 cannot be read next to one from 2028 — the same positioning is a bigger number simply
    // because QQQ is higher.
    gexPctOfAdv: (gexUsd != null && num(advUsd) > 0) ? +((gexUsd / advUsd) * 100).toFixed(3) : null,
    gexPerSpotPct: gexUsd != null && s ? +(gexUsd / s).toFixed(2) : null,
    advUsd: num(advUsd),
  };
}

// ── WHICH EXPIRY IS THE WALL ACTUALLY IN ────────────────────────────────────
// walls() sums every expiry into one number per strike, which is the right aggregate and the wrong
// diagnostic. On 2026-09-01 this book's call wall and put wall both landed within a point of spot
// (707 and 708 against 707.14) while a commercial provider had them spread at 713 and 710 — the
// shape you get when a single 0DTE expiry swamps five others rather than when several expiries
// agree on a level.
//
// The contracts already carry their expiry and the raw chains are stored with it. The dimension is
// discarded at AGGREGATION, not at capture, so recovering it costs nothing but this function.
//
// A wall that six expiries agree on is a level. A wall that exists because today's expiry has
// enormous gamma at one strike is gone by tomorrow, and sizing around it is sizing around a
// number that will not survive the session.
export function gammaGrid(chain = [], { S, r = 0, q = 0, now } = {}) {
  const byExpiry = new Map();
  const cells = new Map();
  // The calls' share of each cell (12 Dec 2026, the split ladder): call gamma at the strike, so a
  // reader can draw calls and puts either side of the net. Puts = calls − net, so one number keeps it.
  const callCells = new Map();
  for (const c of (Array.isArray(chain) ? chain : [])) {
    const k = num(c?.strike), oi = num(c?.oi), e = c?.expiry || null;
    const g = contractGamma(c, { S, r, q, now });
    if (k == null || oi == null || g == null || oi <= 0 || !e) continue;
    const signed = (c.type === 'call' ? 1 : -1) * g * oi;

    if (!byExpiry.has(e)) byExpiry.set(e, { expiry: e, callGamma: 0, putGamma: 0, net: 0, callOi: 0, putOi: 0, strikes: new Map() });
    const ex = byExpiry.get(e);
    if (c.type === 'call') { ex.callGamma += g * oi; ex.callOi += oi; } else { ex.putGamma += g * oi; ex.putOi += oi; }
    ex.net += signed;
    ex.strikes.set(k, (ex.strikes.get(k) || 0) + signed);

    const ck = `${e}|${k}`;
    cells.set(ck, (cells.get(ck) || 0) + signed);
    if (c.type === 'call') callCells.set(ck, (callCells.get(ck) || 0) + g * oi);
  }

  const expiries = [...byExpiry.values()].sort((a, b) => String(a.expiry).localeCompare(String(b.expiry)));
  // THE SHARE IS OF GROSS GAMMA — Σ|cell| over the expiry's strikes, on the whole chain. It was
  // |net| ÷ Σ|net|, which hid a big book whose calls and puts offset: SPY's 2 Oct showed 0.7% while
  // carrying ~2.3B of gross gamma on the displayed strikes alone (~14% of the board).
  for (const e of expiries) e.gross = [...e.strikes.values()].reduce((a, v) => a + Math.abs(v), 0);
  const totalGross = expiries.reduce((a, e) => a + e.gross, 0);
  const totalAbs = expiries.reduce((a, e) => a + Math.abs(e.net), 0);
  const rows = expiries.map(e => {
    // Each expiry's own heaviest strike either side — this is what says whether the aggregate wall
    // is one expiry's opinion or a consensus.
    let topCall = null, topPut = null;
    for (const [k, v] of e.strikes) {
      if (v > 0 && (topCall == null || v > topCall.v)) topCall = { k, v };
      if (v < 0 && (topPut == null || v < topPut.v)) topPut = { k, v };
    }
    return {
      expiry: e.expiry,
      netGexUsd: toDollarGex(e.net, S),
      callGexUsd: toDollarGex(e.callGamma, S),
      putGexUsd: toDollarGex(e.putGamma, S),
      callOi: e.callOi, putOi: e.putOi,
      grossGexUsd: toDollarGex(e.gross, S),
      shareOfAbs: totalGross > 0 ? +((e.gross / totalGross) * 100).toFixed(1) : null,
      netShareOfAbs: totalAbs > 0 ? +((Math.abs(e.net) / totalAbs) * 100).toFixed(1) : null,
      peakCallStrike: topCall?.k ?? null,
      peakPutStrike: topPut?.k ?? null,
    };
  });

  const front = rows[0] || null;
  const frontShare = front?.shareOfAbs ?? null;
  // Above half, the aggregate is substantially one expiry's book. That is not wrong — it is what
  // the market is holding — but it is a different object from a multi-expiry level, and a reader
  // who is not told cannot know which one they are looking at.
  const dominated = frontShare != null && frontShare >= 50;

  return {
    expiries: rows,
    cells: [...cells.entries()].map(([ck, v]) => {
      const [expiry, k] = ck.split('|');
      return { expiry, strike: +k, netGexUsd: toDollarGex(v, S), callGexUsd: toDollarGex(callCells.get(ck) || 0, S) };
    }),
    frontExpiry: front?.expiry ?? null,
    frontShare, dominated,
    // SAYS WHAT IT MEASURES, which is gamma CONCENTRATION. It used to end "— the walls are a
    // multi-expiry level rather than one day's positioning", which is a claim about the WALLS and
    // does not follow: on QQQ 2026-09-08 the front carried only 24.9%, so this passed, while one
    // of the six expiries actually peaked at the headline strikes. Whether the walls hold is
    // counted in lib/gexRead.js, where the walls are known; this does not guess at it.
    note: frontShare == null ? 'no expiry breakdown available'
      : dominated
        ? `${front.expiry} carries ${frontShare}% of the gamma in the expiries read — the headline walls are largely that one expiry's book, and it expires`
        : `gamma is spread across ${rows.length} expiries, the nearest carrying ${frontShare}% — no single expiry dominates the book`,
  };
}

// ── A BOOK TOO WIDE TO CARRY WHOLE (SPX, 12 Oct) ─────────────────────────────
// SPX lists ~55 expiries; its full grid is ~17k cells (480KB) — more than a stored recompute or a
// served board should carry. The near expiries keep their own columns (everything inside
// FOLD_KEEP_DAYS, and at least FOLD_KEEP_MIN of them, which always includes the next standard
// monthly); every later one is summed into ONE column dated by the last expiry it holds, with one
// matching expiry row, so every per-strike total and every share computed from the cells is exactly
// what it was. Levels are read from the full grid before this runs.
// The standard monthlies inside FOLD_KEEP_MONTHLY_DAYS keep their own columns too, because SPY's
// board reads them (its Nov and Dec columns) and the S&P heatmap lines SPX up against SPY's columns.
export const FOLD_KEEP_DAYS = 35;
export const FOLD_KEEP_MIN = 8;
export const FOLD_KEEP_MONTHLY_DAYS = 100;
const isThirdFriday = (e) => { const d = new Date(`${e}T00:00:00Z`); return d.getUTCDay() === 5 && d.getUTCDate() >= 15 && d.getUTCDate() <= 21; };
export function foldGrid(grid, { today = null, keepDays = FOLD_KEEP_DAYS, keepMin = FOLD_KEEP_MIN, keepMonthlyDays = FOLD_KEEP_MONTHLY_DAYS } = {}) {
  const rows = Array.isArray(grid?.expiries) ? grid.expiries : [];
  if (!rows.length || !Array.isArray(grid?.cells)) return grid;
  const t0 = Date.parse(`${today || rows[0].expiry}T00:00:00Z`);
  const days = (e) => (Date.parse(`${e}T00:00:00Z`) - t0) / 864e5;
  const keep = (e, i) => i < keepMin || days(e.expiry) <= keepDays || (isThirdFriday(e.expiry) && days(e.expiry) <= keepMonthlyDays);
  const kept = rows.filter(keep);
  const folded = rows.filter((e, i) => !keep(e, i));
  if (folded.length < 2) return grid;
  const into = folded[folded.length - 1].expiry, from = folded[0].expiry;
  const away = new Set(folded.map(e => e.expiry));
  const sum = (k) => { const v = folded.map(e => num(e[k])).filter(x => x != null); return v.length ? v.reduce((a, b) => a + b, 0) : null; };
  const cells = [], fold = new Map(), foldCall = new Map();
  let hasCall = true;
  for (const c of grid.cells) {
    if (!away.has(c.expiry)) { cells.push(c); continue; }
    fold.set(c.strike, (fold.get(c.strike) || 0) + (num(c.netGexUsd) || 0));
    if (num(c.callGexUsd) == null) hasCall = false;
    else foldCall.set(c.strike, (foldCall.get(c.strike) || 0) + num(c.callGexUsd));
  }
  for (const [strike, v] of fold) cells.push({ expiry: into, strike, netGexUsd: v, ...(hasCall ? { callGexUsd: foldCall.get(strike) || 0 } : {}), folded: true });
  const row = { expiry: into, folded: { from, to: into, count: folded.length },
    netGexUsd: sum('netGexUsd'), callGexUsd: sum('callGexUsd'), putGexUsd: sum('putGexUsd'), callOi: sum('callOi'), putOi: sum('putOi'),
    grossGexUsd: sum('grossGexUsd'), shareOfAbs: sum('shareOfAbs') != null ? +sum('shareOfAbs').toFixed(1) : null,
    netShareOfAbs: sum('netShareOfAbs') != null ? +sum('netShareOfAbs').toFixed(1) : null, peakCallStrike: null, peakPutStrike: null };
  return { ...grid, expiries: [...kept, row], cells, folded: { from, to: into, count: folded.length },
           note: `${grid.note || ''}${grid.note ? ' · ' : ''}${folded.length} expiries ${from} → ${into} summed into one column` };
}

// ── THE WEEK VIEW (13 Oct) ───────────────────────────────────────────────────
// The heatmap read for a day is every column. Read for the week or the next few, today's expiry and
// the Mon–Thu dailies are noise: they are gone before the trade is. So the week view keeps the
// expiry that ENDS each calendar week (the Friday weekly, or the Thursday when the Friday is a
// holiday), every monthly, anything carrying WEEK_KEEP_SHARE% of the book or more (a quarter-end),
// and a folded or non-date column as it is. Today's expiry never stays. The colour scale and the
// per-column ranking are recomputed by heatCells on what is left, so a heavy 0DTE no longer sets it.
export const WEEK_KEEP_SHARE = 10;
const dayOf = (e) => new Date(`${e}T00:00:00Z`);
const isoDay = (d) => d.toISOString().slice(0, 10);
const weekKey = (e) => { const d = dayOf(e); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return isoDay(d); };
const isDate = (e) => /^\d{4}-\d{2}-\d{2}$/.test(String(e));
// The standard monthly: the third Friday, or the Thursday before it when that Friday is not listed
// (a holiday — Juneteenth fell on the third Friday in June 2026).
export function isMonthlyOpex(e, listed = null) {
  if (!isDate(e)) return false;
  if (isThirdFriday(e)) return true;
  const d = dayOf(e);
  if (d.getUTCDay() !== 4 || d.getUTCDate() < 14 || d.getUTCDate() > 20 || !listed) return false;
  d.setUTCDate(d.getUTCDate() + 1);
  return !listed.has(isoDay(d));
}
export function horizonGrid(grid, { view = 'day', today = null } = {}) {
  const rows = Array.isArray(grid?.expiries) ? grid.expiries : [];
  if (view !== 'week' || !rows.length || !Array.isArray(grid?.cells)) return grid;
  const listed = new Set(rows.map(e => e.expiry).filter(isDate));
  const lastOfWeek = new Map();
  for (const e of listed) { const k = weekKey(e); if (!lastOfWeek.has(k) || e > lastOfWeek.get(k)) lastOfWeek.set(k, e); }
  const gross = new Map();
  for (const c of grid.cells) gross.set(c.expiry, (gross.get(c.expiry) || 0) + Math.abs(num(c.netGexUsd) || 0));
  const tot = [...gross.values()].reduce((a, v) => a + v, 0);
  const share = (e) => tot > 0 ? ((gross.get(e) || 0) / tot) * 100 : 0;
  const keep = (row) => {
    const e = row.expiry;
    if (!isDate(e) || row.folded) return true;
    if (today && e <= today) return false;
    return lastOfWeek.get(weekKey(e)) === e || isMonthlyOpex(e, listed) || share(e) >= WEEK_KEEP_SHARE;
  };
  const kept = rows.filter(keep);
  if (!kept.length) return { ...grid, horizon: { view: 'day', reason: 'nothing outlives this week in the grid' } };
  const on = new Set(kept.map(e => e.expiry));
  const hidden = rows.filter(e => !on.has(e.expiry)).map(e => e.expiry);
  return { ...grid, expiries: kept, cells: grid.cells.filter(c => on.has(c.expiry)),
           horizon: { view: 'week', hidden, hiddenShare: +hidden.reduce((a, e) => a + share(e), 0).toFixed(1) } };
}

// ── THE HEATMAP, SHAPED ──────────────────────────────────────────────────────
// gammaGrid returns every strike-by-expiry cell — on a real QQQ chain that is upwards of five
// hundred, most of them noise. This decides which get pixels and how hard each is shaded. It lives
// here rather than in the panel because both decisions are judgement calls with a wrong answer,
// and a wrong answer here is a chart that says the opposite of the truth.
export const HEAT_ROWS = 26;
export const HEAT_PCTL = 0.90;

// ── WHICH STRIKES GET A ROW ──
// Top-N ACROSS THE GRID hid the flip zone twice: on 21 Sep the table omitted 715–719 while the
// day's negatives sat there, and on 22 Sep it omitted 720–725 with the flip zone at 711–736. A
// grid-wide ranking is owned by whichever expiry is heaviest, and the strikes that matter today
// are usually light in the back months. So the ranking is PER COLUMN — each expiry's own heaviest
// strikes make the cut — and a short list of strikes can never be dropped: the flip-zone edges
// (and one strike either side), the trapdoor, the support, the call wall and the pin box. N grows
// to fit; the table is the evidence for the tiles and cannot be allowed to hide what they are about.
export const HEAT_MIN_PER_COLUMN = 3;

export function heatCells(grid, { rows = HEAT_ROWS, must = [], flipZone = null } = {}) {
  const cells = grid?.cells;
  const expiries = (grid?.expiries || []).map(e => e.expiry);
  if (!Array.isArray(cells) || !cells.length || !expiries.length) return null;

  const gross = new Map();
  const at = new Map();
  const perExpiry = new Map(expiries.map(e => [e, []]));
  for (const c of cells) {
    const v = num(c?.netGexUsd);
    if (c?.strike == null || v == null) continue;
    gross.set(c.strike, (gross.get(c.strike) || 0) + Math.abs(v));
    at.set(`${c.expiry}|${c.strike}`, v);
    if (perExpiry.has(c.expiry) && v !== 0) perExpiry.get(c.expiry).push({ k: c.strike, a: Math.abs(v) });
  }
  const universe = [...gross.keys()].sort((a, b) => a - b);
  const keep = new Set();
  // 1. Each column's own heaviest strikes.
  const perCol = Math.max(HEAT_MIN_PER_COLUMN, Math.ceil(rows / expiries.length));
  for (const list of perExpiry.values()) {
    list.sort((x, y) => y.a - x.a).slice(0, perCol).forEach(x => keep.add(x.k));
  }
  // 2. Fill to N with the grid-wide ranking, which is still the right tiebreak for the remainder.
  for (const [k] of [...gross.entries()].sort((a, b) => b[1] - a[1])) {
    if (keep.size >= rows) break;
    keep.add(k);
  }
  // 3. The strikes that may never be dropped. A strike not listed at all is mapped to its nearest
  // listed neighbour, so a flip at 720.5 forces 720 (and, as an edge, 715 and 725 beside it).
  const nearest = (v) => universe.length ? universe.reduce((a, b) => Math.abs(b - v) < Math.abs(a - v) ? b : a) : null;
  const forced = new Set();
  for (const m of must) { const k = nearest(num(m)); if (k != null) forced.add(k); }
  if (flipZone && num(flipZone.lo) != null && num(flipZone.hi) != null) {
    for (const edge of [flipZone.lo, flipZone.hi]) {
      const k = nearest(edge);
      if (k == null) continue;
      const i = universe.indexOf(k);
      for (const j of [i - 1, i, i + 1]) if (j >= 0 && j < universe.length) forced.add(universe[j]);
    }
  }
  const added = [...forced].filter(k => !keep.has(k)).sort((a, b) => b - a);
  for (const k of forced) keep.add(k);
  const strikes = [...keep].sort((a, b) => b - a);

  // ── WHY NOT SCALE TO THE LARGEST CELL ──
  // That was the first version and it defeated the chart. On a book with 80% of its gamma in one
  // expiry — the exact case this view exists to diagnose — the single heaviest cell sets the scale
  // and every other column washes out to blank. A reader concludes the other expiries hold nothing,
  // when what happened is that one cell ate the range.
  //
  // So the scale is capped at the 90th percentile of the cells shown. Combined with the square root
  // the panel applies, mid-range cells get visible separation instead of being crushed against zero.
  // It costs the ability to read magnitude off colour — which the tooltip and the by-strike chart
  // both give exactly — and buys comparison ACROSS a row, which is the only thing this view is for.
  const mags = [];
  for (const k of strikes) for (const e of expiries) {
    const v = at.get(`${e}|${k}`);
    if (v != null && v !== 0) mags.push(Math.abs(v));
  }
  mags.sort((a, b) => a - b);
  const cap = mags.length ? mags[Math.min(mags.length - 1, Math.floor(mags.length * HEAT_PCTL))] : 0;

  // ── THE ONE LEVEL EACH EXPIRY IS ABOUT ──
  // The heaviest cell in each column, by size, whatever its sign. The panel draws exactly one
  // cell per column with a ring in the sign's own colour, so the eye finds the day's level first
  // and reads its sign from the ring — without the shading, which is capped and compressed on
  // purpose, having to carry that job.
  const colMax = new Map();
  for (const e of expiries) {
    let best = null;
    for (const k of strikes) {
      const v = at.get(`${e}|${k}`);
      if (v == null || v === 0) continue;
      if (!best || Math.abs(v) > Math.abs(best.v)) best = { k, v };
    }
    if (best) colMax.set(e, best.k);
  }
  return { expiries, strikes, at, cap, shown: strikes.length, total: gross.size, perColumn: perCol,
           forced: [...forced].sort((a, b) => b - a), added, colMax };
}

// ── WHERE SPOT SITS IN THE GRID ──────────────────────────────────────────────
// The row index the spot line is drawn above, in a strike list sorted high to low: the count of
// strikes above spot. Spot is a price, not a strike, so it goes BETWEEN two rows rather than onto
// the nearest one — the ±2.5 highlight it replaced lit five rows on QQQ and said nothing about
// which side of 736 price was on. 0 = above every row; strikes.length = below every row.
export function spotSlot(strikes, spot) {
  const s = spot == null || spot === '' ? NaN : Number(spot);
  if (!Array.isArray(strikes) || !Number.isFinite(s)) return null;
  return strikes.filter(k => k > s).length;
}

// How hard to shade one cell, 0..1. Square-rooted on top of the percentile cap: the cap stops an
// outlier owning the range, the root spreads the mid-range out instead of crushing it against zero.
// The floor keeps a real-but-small cell visible — a blank cell has to mean "no gamma here", because
// that is how it will be read.
export const HEAT_ALPHA_FLOOR = 0.14;
export function heatAlpha(v, cap) {
  const x = num(v);
  const c = num(cap);
  if (x == null || x === 0 || c == null || c <= 0) return 0;
  return +(HEAT_ALPHA_FLOOR + (1 - HEAT_ALPHA_FLOOR) * Math.sqrt(Math.min(1, Math.abs(x) / c))).toFixed(3);
}

// Gross gamma and its share per expiry, from the cells — for boards stored before gammaGrid carried
// `grossGexUsd`, and for a grid with expired dates dropped (the shares re-based on what is left).
export function withGrossShares(grid, { from = null } = {}) {
  if (!grid || !Array.isArray(grid.cells)) return grid;
  const keep = (e) => !from || String(e) >= from;
  const cells = grid.cells.filter(c => keep(c.expiry));
  const gross = new Map(), net = new Map();
  for (const c of cells) { const v = Number(c.netGexUsd) || 0; gross.set(c.expiry, (gross.get(c.expiry) || 0) + Math.abs(v)); net.set(c.expiry, (net.get(c.expiry) || 0) + v); }
  const tot = [...gross.values()].reduce((a, v) => a + v, 0);
  const expiries = (grid.expiries || []).filter(e => keep(e.expiry)).map(e => ({
    ...e, grossGexUsd: gross.get(e.expiry) ?? e.grossGexUsd ?? null,
    shareOfAbs: tot > 0 ? +(((gross.get(e.expiry) || 0) / tot) * 100).toFixed(1) : null,
  }));
  const front = expiries[0] || null;
  return { ...grid, cells, expiries, frontExpiry: front?.expiry ?? null, frontShare: front?.shareOfAbs ?? null,
           dominated: front?.shareOfAbs != null && front.shareOfAbs >= 50 };
}
