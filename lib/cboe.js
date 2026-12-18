// lib/cboe.js — the SECOND OPINION, and the only one in this project that is genuinely independent.
//
// WHY THIS EXISTS. Eight defects have been found in the gamma panel so far and not one of them was
// found by a test. Every single one was found by looking at production output and noticing it
// disagreed with something — the stored data, the panel's own table, or a screenshot of a
// commercial GEX provider. The tests were written afterwards and have held, but they are a record
// of what we already learned rather than a way of learning anything new.
//
// The check that actually did the finding was "compare our number to somebody else's at the same
// moment", performed by hand, irregularly, and only when someone happened to look. This automates
// exactly that and nothing more.
//
// WHY CBOE AND NOT ANOTHER VENDOR. A second vendor of the same Yahoo-shaped data would only catch
// transport failures. CBOE publishes the exchange's OWN open interest, its OWN implied vols, and —
// the part that matters — its OWN per-contract gamma. So the walls computed here go from their
// data through their model, touching no line of lib/blackscholes.js. When our walls and these
// walls agree, that is two independent chains and two independent greeks agreeing, which is a real
// statement. It is also free and needs no key: one public CDN endpoint, no auth, no quota.
//
// WHAT IS AND IS NOT INDEPENDENT — stated up front because a cross-check that overstates its own
// independence is worse than none:
//
//   spot          fully independent (their quote)
//   open interest fully independent (the exchange's own book)
//   implied vol   fully independent (their surface)
//   walls         fully independent — THEIR gamma, THEIR OI, none of our maths
//   flip          NOT independent. Solving a flip means repricing gamma at hypothetical spots, and
//                 their published gamma is a single number fixed at the current spot. A flip from
//                 this data would be their inputs through OUR Black-Scholes. That is worth
//                 something, but it is not the same claim, so it is not computed here at all.
//
// OPEN INTEREST DOES NOT MOVE INTRADAY, which is what makes this comparison sound despite the two
// snapshots never being simultaneous. OI settles overnight and is static all session, so a chain
// read a minute apart is the same chain. Spot is the one figure a time gap genuinely moves, so the
// spot delta is reported descriptively and never counted as a disagreement.
import { CONTRACT_MULTIPLIER } from './gex.js';
import { CALL_WALL_MAX_PCT } from './gexLevels.js';

// An index chain is published under an underscore: SPX is _SPX (both roots, SPX and SPXW, in one file).
export const CBOE_INDEX = Object.freeze({ SPX: '_SPX' });
// ── CLOSED TO AUTOMATED CLIENTS (19 Nov 2026) ───────────────────────────────
// cdn.cboe.com now redirects to cdn-api.cboe.com, which answers every automated pull with a
// Cloudflare "Attention Required — you have been blocked" page, and Cboe's delayed-quote terms prohibit
// auto-extraction and say the addresses of those who try will be blocked. So dvcap stops asking
// rather than retrying a refusal every five minutes; nothing here works round the wall. Every fetcher
// below answers { ok:false, walled:true } at once. If Cboe ever offers these again to automated
// clients, this is the one switch.
export const CBOE_WALLED = true;
export const CBOE_WALLED_REASON = 'Cboe closed its delayed quotes to automated clients on 19 Nov 2026 (a Cloudflare bot wall)';
// The one label every Cboe caller leads with while walled (18 Dec brief): loud, never a stale value.
export const CBOE_UNAVAILABLE = 'unavailable: Cboe walled';
const walled = (extra = {}) => ({ ok: false, walled: true, reason: CBOE_WALLED_REASON, ...extra });

export const CBOE_URL = (symbol) => `https://cdn.cboe.com/api/global/delayed_quotes/options/${encodeURIComponent(CBOE_INDEX[symbol] || symbol)}.json`;
export const CBOE_TIMEOUT_MS = 20000;

// The OSI contract symbol: root, YYMMDD, C|P, then the strike in thousandths on 8 digits.
// e.g. QQQ260909C00490000 → 2026-09-09 call at 490. The root is variable length (QQQ, SPXW), so it
// is matched greedily as letters rather than assumed to be three characters.
export const OSI_RE = /^([A-Z]+)(\d{6})([CP])(\d{8})$/;

export function parseOsi(sym) {
  const m = OSI_RE.exec(String(sym || '').trim());
  if (!m) return null;
  const [, root, ymd, cp, strike] = m;
  const expiry = `20${ymd.slice(0, 2)}-${ymd.slice(2, 4)}-${ymd.slice(4, 6)}`;
  // A parse that yields an impossible date is a parse failure, not a contract on the 47th.
  const d = new Date(`${expiry}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== expiry) return null;
  const k = +strike / 1000;
  if (!(k > 0)) return null;
  return { root, expiry, type: cp === 'C' ? 'call' : 'put', strike: k };
}

const num = (v) => (v == null || v === '' || !Number.isFinite(+v)) ? null : +v;

// CBOE stamps "YYYY-MM-DD HH:MM:SS" with no zone. Measured against the wall clock on 2026-09-09 it
// ran 106 seconds behind UTC, so it is read as UTC. If that is ever wrong the error shows up as a
// constant hours-wide age on the panel rather than as a silently wrong number.
export function cboeAsOf(ts) {
  const s = String(ts || '').trim();
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s)) return null;
  return `${s.replace(' ', 'T')}Z`;
}

// The payload → the same six fields lib/gex.js works in. Trimmed to the expiries and the strike
// band the other side actually used, because a comparison across two different universes measures
// the universes.
export function parseCboe(json, { expiries = null, bandPct = 10, roots = null } = {}) {
  const spot = num(json?.data?.current_price);
  const raw = Array.isArray(json?.data?.options) ? json.data.options : [];
  if (spot == null || !raw.length) return null;
  const want = expiries && expiries.length ? new Set(expiries) : null;
  // A multi-root book (SPX: SPX + SPXW) keeps each contract's root, so the OCC join can tell the
  // third Friday's AM and PM contracts apart. A single-root book is unchanged.
  const rootSet = roots && roots.length > 1 ? new Set(roots) : null;
  const lo = spot * (1 - bandPct / 100), hi = spot * (1 + bandPct / 100);

  const contracts = [];
  let seen = 0, inBand = 0, unparsed = 0;
  for (const o of raw) {
    const p = parseOsi(o?.option);
    if (!p) { unparsed++; continue; }
    if (rootSet && !rootSet.has(p.root)) continue;
    seen++;
    if (want && !want.has(p.expiry)) continue;
    if (p.strike < lo || p.strike > hi) continue;
    inBand++;
    const oi = num(o?.open_interest);
    // Zero open interest carries no gamma exposure by construction. Dropped, exactly as the Yahoo
    // side drops it, so the contract counts are comparable.
    if (!(oi > 0)) continue;
    contracts.push({
      expiry: p.expiry, type: p.type, strike: p.strike, oi,
      iv: num(o?.iv), gamma: num(o?.gamma), ...(rootSet ? { root: p.root } : {}),
    });
  }
  return { spot, asOf: cboeAsOf(json?.timestamp), contracts, seen, inBand, withOi: contracts.length, unparsed };
}

// ── NAMED CONTRACTS, WITH THEIR PUBLISHED GREEKS ─────────────────────────────
// A different question from the gamma walls, and it needs a different pass. parseCboe filters to a
// strike band and drops zero open interest, both correct for measuring where the market's gamma
// sits — and both wrong for looking up a contract someone HOLDS. A position does not stop existing
// because nobody else is in it, and a deep-in-the-money leg outside the band is exactly the one
// carrying the delta.
//
// Delta, gamma, theta and vega come back as CBOE publishes them. They are exchange numbers, not
// ours: no assumed rate, no assumed dividend, no Black-Scholes of our own — which is the property
// that makes a book exposure total a summing exercise rather than a modelling one.
export function pickCboeGreeks(json, wanted = []) {
  const spot = num(json?.data?.current_price);
  const raw = Array.isArray(json?.data?.options) ? json.data.options : [];
  if (!raw.length) return null;
  const want = new Set((wanted || []).filter(Boolean));
  const out = {};
  let matched = 0;
  for (const o of raw) {
    const p = parseOsi(o?.option);
    if (!p) continue;
    const key = `${p.root}|${p.expiry}|${p.type === 'call' ? 'C' : 'P'}|${p.strike}`;
    if (want.size && !want.has(key)) continue;
    matched++;
    out[key] = {
      // Greeks are per SHARE per unit — the caller multiplies by quantity and contract size.
      delta: num(o?.delta), gamma: num(o?.gamma), theta: num(o?.theta), vega: num(o?.vega),
      iv: num(o?.iv), oi: num(o?.open_interest),
      bid: num(o?.bid), ask: num(o?.ask), mark: num(o?.theo),
      strike: p.strike, expiry: p.expiry, type: p.type,
    };
  }
  return { spot, asOf: cboeAsOf(json?.timestamp), greeks: out, matched, requested: want.size || null };
}

// ── THE CHAIN AS A LIST, FOR AN ENTRY FORM ───────────────────────────────────
// Which expiries this root trades and which strikes each carries — no greeks, no open interest,
// nothing about any position. The brief asked for a pre-fill "from IBKR contract lookup where
// possible"; IBKR is read through Flex here, an end-of-day statement with no chain in it, so the
// list comes from the exchange's own delayed feed instead, which is the same chain.
export function pickCboeIndex(json, { today = new Date().toISOString().slice(0, 10) } = {}) {
  const spot = num(json?.data?.current_price);
  const raw = Array.isArray(json?.data?.options) ? json.data.options : [];
  if (!raw.length) return null;
  const byExpiry = new Map();
  for (const o of raw) {
    const p = parseOsi(o?.option);
    if (!p || p.expiry < today) continue;
    if (!byExpiry.has(p.expiry)) byExpiry.set(p.expiry, new Set());
    byExpiry.get(p.expiry).add(p.strike);
  }
  const expiries = [...byExpiry.entries()].sort(([a], [b]) => a.localeCompare(b))
    .map(([expiry, ks]) => ({ expiry, strikes: [...ks].sort((a, b) => a - b) }));
  return { spot, asOf: cboeAsOf(json?.timestamp), expiries, contracts: raw.length };
}

export async function fetchCboeIndex(symbol, { timeoutMs = CBOE_TIMEOUT_MS } = {}) {
  if (CBOE_WALLED) return walled({ symbol });
  try {
    const r = await fetch(CBOE_URL(symbol), { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
    if (!r.ok) return { ok: false, symbol, reason: `CBOE answered ${r.status}` };
    const idx = pickCboeIndex(await r.json());
    if (!idx) return { ok: false, symbol, reason: 'CBOE payload carried no options' };
    return { ok: true, symbol, ...idx };
  } catch (e) {
    return { ok: false, symbol, reason: `CBOE fetch failed — ${String(e?.message || e)}` };
  }
}

export async function fetchCboeGreeks(symbol, wanted = [], { timeoutMs = CBOE_TIMEOUT_MS } = {}) {
  if (CBOE_WALLED) return walled({ symbol });
  try {
    const r = await fetch(CBOE_URL(symbol), {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!r.ok) return { ok: false, symbol, reason: `CBOE answered ${r.status}` };
    const picked = pickCboeGreeks(await r.json(), wanted);
    if (!picked) return { ok: false, symbol, reason: 'CBOE payload carried no options' };
    return { ok: true, symbol, ...picked };
  } catch (e) {
    return { ok: false, symbol, reason: `CBOE fetch failed — ${String(e?.message || e)}` };
  }
}

export async function fetchCboeChain(symbol, { expiries = null, bandPct = 10, timeoutMs = CBOE_TIMEOUT_MS, roots = null } = {}) {
  if (CBOE_WALLED) return walled();
  try {
    const r = await fetch(CBOE_URL(symbol), {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!r.ok) return { ok: false, reason: `CBOE answered ${r.status}` };
    const parsed = parseCboe(await r.json(), { expiries, bandPct, roots });
    if (!parsed) return { ok: false, reason: 'CBOE payload had no spot or no contracts' };
    if (!parsed.contracts.length) return { ok: false, reason: 'no CBOE contracts survived the expiry and strike filter' };
    return { ok: true, ...parsed };
  } catch (e) {
    // Never fatal. This is a second opinion; losing it costs the comparison, not the capture.
    return { ok: false, reason: `CBOE fetch failed — ${String(e?.message || e)}` };
  }
}

// Dollar gamma per 1% move, from THEIR gamma and THEIR open interest. The formula matches
// toDollarGex in lib/gex.js — gamma x OI x multiplier x S^2 x 1% — but the gamma going into it was
// computed by CBOE, not here, which is the whole point.
export function cboeSummary(contracts = [], spot) {
  const s = num(spot);
  if (s == null || !contracts.length) return null;
  const scale = CONTRACT_MULTIPLIER * s * s * 0.01;
  const byStrike = new Map();
  let callOi = 0, putOi = 0, ivNum = 0, ivDen = 0, priced = 0;
  for (const c of contracts) {
    const g = num(c.gamma), oi = num(c.oi), k = num(c.strike);
    if (c.type === 'call') callOi += oi ?? 0; else putOi += oi ?? 0;
    const iv = num(c.iv);
    if (iv != null && iv > 0 && oi > 0) { ivNum += iv * oi; ivDen += oi; }
    if (g == null || oi == null || k == null) continue;
    priced++;
    const row = byStrike.get(k) || { strike: k, call: 0, put: 0 };
    const dollars = g * oi * scale;
    if (c.type === 'call') row.call += dollars; else row.put += dollars;
    byStrike.set(k, row);
  }
  const rows = [...byStrike.values()].sort((a, b) => a.strike - b.strike)
    .map(r => ({ ...r, netGexUsd: r.call - r.put }));
  if (!rows.length) return null;
  // The heaviest strike each side, which is what "wall" means on the other side of the comparison
  // too — same definition, so a mismatch is a real mismatch rather than a definitional one.
  const heaviest = (key) => rows.reduce((a, b) => (b[key] > a[key] ? b : a)).strike;
  const cw = heaviest('call'), pw = heaviest('put');
  // THE SIGN AT THEIR WALL. CBOE's put wall is the heaviest put-side strike, which is the
  // definition this panel retired for its own put side: it can be a positive node (a support)
  // or a negative one (a trapdoor), and the cross-check has to know which before it compares.
  const netAt = (k) => rows.find(r => r.strike === k)?.netGexUsd ?? null;
  return {
    callWall: cw, putWall: pw, callWallNet: netAt(cw), putWallNet: netAt(pw),
    netGexUsd: rows.reduce((a, r) => a + r.netGexUsd, 0),
    callOi, putOi, contracts: contracts.length, priced,
    oiWeightedIv: ivDen > 0 ? +(ivNum / ivDen).toFixed(4) : null,
    byStrike: rows,
  };
}

// ── WHAT COUNTS AS AGREEMENT ─────────────────────────────────────────────────
// Three states, not two. "Differs" and "differs by a strike" are not the same finding: the walls
// disagreed by 17 points on 2026-09-08 because our vol surface was broken, and by nothing at all
// on 2026-09-09 once it healed. A binary pass/fail would have called a one-strike rounding
// difference the same event as that, and a check that cries wolf gets ignored, which costs more
// than not having it.
//
// The tolerances are deliberately loose. This is a tripwire for the class of failure that has
// actually happened here — a wall in the wrong place by tens of points, open interest an order of
// magnitude out, a vol surface at a third of its true level — and not an attempt to reconcile two
// vendors to the basis point. Two feeds will never agree exactly and a check that demands it will
// be switched off within a week.
export const TOL = Object.freeze({
  wallNearPct: 0.5,    // within 0.5% of spot — a strike or two apart on a $700 name
  oiPct: 10,           // 10% on total open interest; vendors clean and stamp differently
  ivPts: 5,            // 5 percentage points of implied vol
  spotPct: 0.5,        // reported, never scored: the snapshots are minutes apart by construction
});

const pctOf = (a, b) => (b ? Math.abs(a - b) / Math.abs(b) * 100 : null);

// One comparison line. `score:false` marks a figure that is reported for context but must never
// contribute to a verdict — the spot, whose difference is a clock, not an error.
function check(name, ours, theirs, { state, detail, score = true }) {
  return { name, ours, theirs, state, detail, score };
}

// ── WHERE THEIR STRIKE SITS ON OUR MAP ──
// When we show no qualifying support, "✗ disagrees on put wall" compares two differently-defined
// numbers. The honest line says what their strike IS on our side: inside the pin box, our
// trapdoor, or a candidate that failed a named test.
function whereOnOurs(levels, k) {
  const pin = levels?.pin;
  if (pin?.pinned && k >= pin.lo && k <= pin.hi) return `their ${k} is inside our pin box ${pin.lo}–${pin.hi}`;
  const td = levels?.trapdoor;
  if (td?.near?.strike === k || td?.deep?.strike === k) return `their ${k} is our trapdoor (negative net gamma there)`;
  const rej = (levels?.support?.rejected || []).find(r => r.strike === k);
  if (rej) return `their ${k} fails our support test — ${rej.why}`;
  return `their ${k} is not a qualifying level on our map`;
}

// CBOE's call wall on the panel's definition: the largest positive net node above `spot`, within
// CALL_WALL_MAX_PCT. Null when there is none — which is an answer, not a failure.
export function cappedCallWall(byStrike, spot) {
  const s = num(spot);
  if (s == null || !Array.isArray(byStrike)) return null;
  const above = byStrike.filter(r => num(r?.strike) > s && num(r?.netGexUsd) > 0 && ((r.strike / s) - 1) * 100 <= CALL_WALL_MAX_PCT);
  return above.length ? above.reduce((a, b) => (b.netGexUsd > a.netGexUsd ? b : a)).strike : null;
}

// ── WHICH ROWS ARE A SECOND OPINION ──
// `sameSource` says which of the board's inputs ARE CBOE's: { oi, iv, gamma }. Open interest always
// is — CBOE republishes OCC's settled file, which is also what the board reads (or Yahoo's copy of
// it) — so two OI figures can only differ by settlement vintage, never by opinion. The settled
// recompute also takes CBOE's vols, so its walls are CBOE's inputs through our gamma arithmetic.
// A row built on shared inputs is labelled same_source and loses its verdict; `independent` says
// whether any scored row is left. On 2 and 5 Oct the settled board matched CBOE to the unit on OI
// and IV and the panel called that agreement — it was the board read back to itself.
const ROW_INPUT = (name) => /OI$/.test(name) && !/weighted/.test(name) ? 'oi' : /IV/.test(name) ? 'iv' : /wall/.test(name) ? 'gamma' : null;
// `vendor` names the other side in the words (CBOE by default; Unusual Whales uses the same checks).
export function compareGex(ours, theirs, { spot = null, tol = TOL, levels = null, sameSource = null, vendor = 'CBOE' } = {}) {
  if (!ours || !theirs) return { ok: false, reason: 'nothing to compare', checks: [], agree: 0, scored: 0 };
  const s = num(spot) ?? num(ours.spot);
  const checks = [];

  const wall = (name, a, b) => {
    if (a == null || b == null) return check(name, a, b, { state: 'unknown', detail: 'one side did not solve it' });
    if (a === b) return check(name, a, b, { state: 'match', detail: 'same strike' });
    const gap = Math.abs(a - b);
    const gapPct = s ? (gap / s) * 100 : null;
    const near = gapPct != null && gapPct <= tol.wallNearPct;
    return check(name, a, b, {
      state: near ? 'near' : 'differ',
      detail: `${gap.toFixed(2)} apart${gapPct != null ? ` (${gapPct.toFixed(2)}% of spot)` : ''}`,
    });
  };
  // OUR CALL WALL IS THE PAYLOAD'S. ours.callWall is the summary's nearest call-heavy node — the
  // value the call wall used to be — and on 1 Oct it compared SPY's 765, a −377M node, with CBOE's
  // 785 while the payload said 785. The largest positive node above spot (levels.callWall) is what
  // is compared; the old near-spot ceiling is the pin top, shown beside it for information only.
  //
  // ── AND ON ONE DEFINITION (P6, 18 Oct audit) ──
  // levels.callWall is capped: the largest positive node above spot WITHIN 5%. CBOE's callWall is
  // the heaviest call-gamma strike anywhere, uncapped — so a far node outside the cap on their side
  // read as "✗ disagrees" against a capped one on ours, two definitions rather than two opinions.
  // When their by-strike profile is to hand, their wall is re-solved on OUR definition at OUR spot,
  // and their uncapped heaviest strike rides alongside as information.
  const capped = levels && Array.isArray(theirs.byStrike) && s != null;
  if (capped) {
    // Ours stands only when it IS the capped node: callWallOf falls back to the heaviest call
    // strike when nothing qualifies, and says so in `source`.
    const k0 = num(levels.callWall?.strike), src = levels.callWall?.source;
    const oursK = k0 != null && k0 > s && ((k0 / s) - 1) * 100 <= CALL_WALL_MAX_PCT && (src == null || /^largest positive/.test(src)) ? k0 : null;
    const theirK = cappedCallWall(theirs.byStrike, s);
    const DEF = `largest positive node above spot within ${CALL_WALL_MAX_PCT}%, both sides`;
    if (oursK == null && theirK == null) {
      checks.push(check('call wall', null, null, { state: 'match', detail: `neither side has a positive node above spot within ${CALL_WALL_MAX_PCT}%` }));
    } else if (oursK == null || theirK == null) {
      checks.push(check('call wall', oursK, theirK, { state: 'differ',
        detail: `${oursK == null ? 'we have' : `${vendor} has`} no positive node above spot within ${CALL_WALL_MAX_PCT}% — ${DEF}` }));
    } else {
      const c = wall('call wall', oursK, theirK);
      c.detail = `${c.detail} — ${DEF}`;
      checks.push(c);
    }
    if (num(theirs.callWall) != null && num(theirs.callWall) !== theirK) {
      checks.push(check(`${vendor} heaviest call`, null, num(theirs.callWall), { state: 'context', score: false,
        detail: 'their heaviest call-gamma strike, uncapped — information, not scored' }));
    }
  } else {
    checks.push(wall('call wall', num(levels?.callWall?.strike) ?? num(ours.callWall), num(theirs.callWall)));
  }
  if (levels && num(levels.pinTop) != null) {
    checks.push(check('pin top', num(levels.pinTop), num(theirs.callWall), { state: 'context', score: false,
      detail: 'the upper edge of our pin box, beside their call wall — information, not scored' }));
  }
  // ── LIKE WITH LIKE ──
  // Their put wall is the heaviest put-side strike, sign untested. Ours is one of three objects.
  // A negative node on their side is compared to our TRAPDOOR; a positive one to our PUT
  // SUPPORT; and when we show no qualifying support the line is context, not a ✗. The check's
  // name says which comparison was made. Without `levels` the legacy put-wall comparison runs.
  if (levels) {
    const theirK = num(theirs.putWall), theirNet = num(theirs.putWallNet);
    if (theirK == null) {
      checks.push(check('put wall ↔ put support', num(levels.support?.strike), null, { state: 'unknown', detail: `${vendor} did not solve a put wall` }));
    } else if (theirNet != null && theirNet < 0) {
      const cands = [levels.trapdoor?.near?.strike, levels.trapdoor?.deep?.strike].filter(v => v != null);
      const oursK = cands.length ? cands.reduce((a, b) => Math.abs(b - theirK) < Math.abs(a - theirK) ? b : a) : null;
      const c = wall('put wall ↔ trapdoor', oursK, theirK);
      c.detail = `their put wall is a negative node, so it is compared to our trapdoor — ${c.detail}`;
      checks.push(c);
    } else {
      const oursK = num(levels.support?.strike);
      if (oursK == null) {
        checks.push(check('put wall ↔ put support', null, theirK, { state: 'context', score: false,
          detail: `${vendor} put wall ${theirK} — we show no qualifying support; ${whereOnOurs(levels, theirK)}` }));
      } else {
        const c = wall('put wall ↔ put support', oursK, theirK);
        c.detail = `their put wall is a positive node, so it is compared to our put support — ${c.detail}`;
        checks.push(c);
      }
    }
  } else {
    checks.push(wall('put wall', num(ours.putWall), num(theirs.putWall)));
  }

  const within = (name, a, b, limit, unit, fmt = (v) => v) => {
    if (a == null || b == null) return check(name, a, b, { state: 'unknown', detail: 'one side is missing' });
    const d = unit === 'pct' ? pctOf(a, b) : Math.abs(a - b);
    const shown = unit === 'pct' ? `${d.toFixed(1)}% apart` : `${d.toFixed(1)} pts apart`;
    return check(name, fmt(a), fmt(b), { state: d <= limit ? 'match' : 'differ', detail: shown });
  };
  const oiCall = within('call OI', num(ours.callOi), num(theirs.callOi), tol.oiPct, 'pct');
  const oiPut = within('put OI', num(ours.putOi), num(theirs.putOi), tol.oiPct, 'pct');
  // The basis is named when the caller narrowed it. A residual gap on the same contracts is a
  // settlement-vintage gap — OCC's overnight file against CBOE's earlier snapshot — and reads so.
  if (theirs.oiBasis) for (const c of [oiCall, oiPut]) if (c.state !== 'unknown') c.detail += ` on ${theirs.oiBasis}${c.state === 'differ' ? ' — the same contracts, so this is settlement vintage, not universe' : ''}`;
  checks.push(oiCall, oiPut);
  checks.push(within('OI-weighted IV',
    ours.oiWeightedIv == null ? null : +(ours.oiWeightedIv * 100).toFixed(1),
    theirs.oiWeightedIv == null ? null : +(theirs.oiWeightedIv * 100).toFixed(1),
    tol.ivPts, 'pts'));

  // Context only. Two chains fetched a minute or two apart cannot have the same spot, and treating
  // that as a failure would make the check fire every day for the one reason that is not a defect.
  const os = num(ours.spot), ts = num(theirs.spot);
  const sd = (os != null && ts != null) ? pctOf(os, ts) : null;
  checks.push(check('spot', os, ts, {
    state: 'context',
    score: false,
    detail: sd == null ? 'one side is missing'
      : `${Math.abs(os - ts).toFixed(2)} apart (${sd.toFixed(2)}%) — the snapshots are minutes apart, so this is a clock, not a disagreement`,
  }));

  for (const c of checks) {
    const input = ROW_INPUT(c.name);
    if (!input || !sameSource?.[input] || !c.score) continue;
    const was = c.state;
    Object.assign(c, { state: 'same_source', sameSource: true, score: false, arithmetic: was,
      detail: `same source — ${input === 'oi' ? 'both read OCC\'s settled open interest' : input === 'iv' ? 'our vols are CBOE\'s' : 'same open interest and vols; this checks our gamma arithmetic, not the data'}${was === 'match' ? '' : `; ${c.detail}`}` });
  }
  const scored = checks.filter(c => c.score && c.state !== 'unknown');
  const agree = scored.filter(c => c.state === 'match' || c.state === 'near').length;
  const differ = scored.filter(c => c.state === 'differ');
  const independent = scored.length > 0;
  if (!independent && checks.some(c => c.sameSource)) {
    return { ok: true, checks, agree: 0, scored: 0, independent: false, clean: null,
             verdict: 'no independent check — the board is built from the same CBOE / OCC data' };
  }
  return {
    ok: true, checks, agree, scored: scored.length, independent,
    // The verdict names the WALLS specifically when they are what broke, because they are the
    // output a trade is placed against and the rest is diagnosis.
    verdict: scored.length === 0 ? 'nothing could be scored'
      : differ.length === 0 ? `agrees with ${vendor} on all ${scored.length} checks`
        : `disagrees with ${vendor} on ${differ.map(c => c.name).join(', ')}`,
    clean: scored.length > 0 && differ.length === 0,
  };
}
