// lib/gexFeed.js — the gamma board as read-only JSON, for a consumer that cannot log in.
//
// GET /api/g/<slug>/<ticker> (rewritten onto api/gex.js ?feed=). No auth header — the consumer
// cannot send one — so the unguessable slug is the protection, and the payload is built HERE from
// an explicit list of gamma fields rather than by passing a board object through. Nothing about
// the account can leak because nothing about the account is ever read: this module sees a board
// and a ticker. `feedLeaks` checks the serialised answer for the brief's banned words anyway, and
// the route refuses to send anything it flags.
//
// THE SAME NUMBERS AS THE GAMMA TAB. The feed and the tab read one cache (LAST_RECOMPUTE_KEY in
// lib/gexStore.js): whichever recomputed last, the other opens on it. The strikes are the set the
// heatmap draws (mustShow + heatCells, the same calls the panel makes), and the flag on an expiry
// is the panel's own "✓ call wall + trapdoor" agreement label.
import { heatCells, withGrossShares } from './gex.js';
import { mustShow, levelsOf, callWallOf } from './gexLevels.js';
import HOLIDAYS from '../data/holidays.json' with { type: 'json' };

const num = (v) => (v == null || v === '' || !Number.isFinite(+v)) ? null : +v;
const r2 = (v) => num(v) == null ? null : +(+v).toFixed(2);
const r4 = (v) => num(v) == null ? null : +(+v).toFixed(4);
const usd = (v) => num(v) == null ? null : Math.round(+v);
const iso = (v) => { const t = Date.parse(v || ''); return Number.isFinite(t) ? new Date(t).toISOString() : null; };

// SPX (12 Oct): the S&P index book, SPX + SPXW, read through the same settled rung — a feed board only
// (no capture, no series; lib/gexStore.js FEED_ONLY_SYMBOLS). QQQ and SPY are unchanged.
export const FEED_TICKERS = Object.freeze(['QQQ', 'SPY', 'SPX']);
export const FEED_RECOMPUTE_MIN = 5;              // at most one recompute per ticker per 5 minutes
export const FEED_RATE_PER_HOUR = 30;             // per IP
export const FEED_SLUG_MIN = 32;

// The words the brief says must never appear in an answer. Checked on the serialised JSON, keys
// and values alike, case-insensitively.
export const FEED_BANNED = Object.freeze(['position', 'qty', 'nlv', 'journal', 'alert', 'key', 'token']);
// The wall roll, as the feed carries it: the paths and the read, nothing else.
export function wallRollBlock(w) {
  if (!w?.available) return { available: false, reason: w?.reason ?? 'no wall history' };
  return { available: true, as_of: w.as_of, note: w.note, expiries: w.expiries.map(e => ({
    expiry: e.expiry, sessions: e.sessions, since: e.since ?? null,
    path: e.path.map(p => ({ date: p.date, spot: p.spot, call: p.call, put: p.put })),
    ...(e.read ? { spot_pct: e.spot_pct, call: e.call, put: e.put, box: e.box,
                   read: { call: e.read.call.text, put: e.read.put.text, box: e.read.box } } : { reason: e.reason ?? null }),
  })) };
}
export function feedLeaks(json) {
  const s = String(typeof json === 'string' ? json : JSON.stringify(json)).toLowerCase();
  return FEED_BANNED.filter(w => s.includes(w));
}

// Constant-time comparison of the presented slug with the stored one. Unequal lengths are
// rejected before the comparison, which leaks only the length — and the length is public (32+).
export function slugMatches(given, stored) {
  const a = String(given || ''), b = String(stored || '');
  if (b.length < FEED_SLUG_MIN || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// The hourly bucket a request counts against. The IP is hashed by the caller before it gets here,
// so the store never holds an address.
export function rateBucket(ipHash, now = new Date()) {
  return `dvcap:gex:feed:rl:v1:${ipHash}:${now.toISOString().slice(0, 13)}`;
}

// The agreement label the panel prints on an expiry row: which headline level that expiry's own
// peak lands on. Same three tests, same order, same words.
export function expiryFlag(e, { callWall = null, levels = null } = {}) {
  const mC = callWall != null && e?.peakCallStrike === callWall;
  const mT = !!levels?.trapdoor && (e?.peakPutStrike === levels.trapdoor.near?.strike || e?.peakPutStrike === levels.trapdoor.deep?.strike);
  const mS = levels?.support?.strike != null && e?.peakCallStrike === levels.support.strike;
  return [mC ? 'call wall' : null, mS ? 'support' : null, mT ? 'trapdoor' : null].filter(Boolean).join(' + ') || null;
}

// ── WHICH DAY'S OPEN INTEREST ─────────────────────────────────────────────────
// OCC publishes each session's settled open interest overnight (~06:00–07:00 ET). The chain's
// vintage (lib/gexStore.js occVintage) says whether the file has rolled since the last close.
const NY_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });
const nyDate = (t) => NY_DAY.format(new Date(t));
export function oiSettledLabel(vintage) {
  if (!vintage?.priorClose) return 'OI settled';
  return vintage.rolledSinceClose === false ? `OI from before the ${nyDate(vintage.priorClose)} close (today's not yet published)`
    : `OI settled ${nyDate(vintage.priorClose)}`;
}
// A board repriced on YESTERDAY's open interest because today's file has not rolled: the vintage
// says not rolled and its last close is before today (New York). After today's close the file
// legitimately has not rolled yet and the OI is today's — not stale.
export function oiStaleReason(vintage, now = new Date()) {
  if (!vintage || vintage.rolledSinceClose !== false || !vintage.priorClose) return null;
  return nyDate(vintage.priorClose) < nyDate(now) ? 'oi_not_published' : null;
}
export const nyToday = (now = new Date()) => nyDate(now);

// Business days from one ISO date to a later one: weekdays that are not US market holidays
// (data/holidays.json). 0 when `to` is not after `from`.
const usClosed = new Set(HOLIDAYS?.US?.closed || []);
const isBiz = (t) => { const d = new Date(t); const w = d.getUTCDay(); return w !== 0 && w !== 6 && !usClosed.has(d.toISOString().slice(0, 10)); };
export function bizDaysApart(from, to) {
  const a = Date.parse(`${from || ''}T00:00:00Z`), b = Date.parse(`${to || ''}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return Infinity;
  let n = 0;
  for (let t = a + 864e5; t <= b; t += 864e5) if (isBiz(t)) n++;
  return n;
}
// The business day before a date (the last session whose print could exist by then).
export function priorBizDay(date) {
  const b = Date.parse(`${date || ''}T00:00:00Z`);
  if (!Number.isFinite(b)) return null;
  for (let t = b - 864e5, i = 0; i < 15; t -= 864e5, i++) if (isBiz(t)) return new Date(t).toISOString().slice(0, 10);
  return null;
}

// ── THE RATE'S LABEL, FROM ITS AGE (14 Dec brief) ────────────────────────────
// "live" said only that the fetch worked: on Mon 14 Dec a 10 Dec print read live. The label now says
// how old the print is, counted in business days behind the last business day before the board's
// own New York date:
//   live    from that business day or newer (age 0)
//   lagged  1–3 business days behind, with age_bdays
//   stale   older than that
// DTB3 posts a business day late (Friday's print lands Monday afternoon), so lagged by 1 is the usual
// state in the morning and says so. A failed fetch with no last good print stays "unavailable".
export const RF_LAGGED_MAX_BDAYS = 3;
export function riskFreeLabel({ rate, source, status, boardDate } = {}) {
  const asOf = dateIn(source);
  const out = { rate: r4(rate), source: source ?? null, as_of: asOf };
  if (status === 'unavailable' || num(rate) == null) return { ...out, status: status ?? 'unavailable' };
  const last = priorBizDay(boardDate);
  if (!asOf || !last) return { ...out, status: status ?? null };
  const age = asOf >= last ? 0 : bizDaysApart(asOf, last);
  const label = age === 0 ? 'live' : age <= RF_LAGGED_MAX_BDAYS ? 'lagged' : 'stale';
  return { ...out, status: label, age_bdays: age,
           ...(label === 'lagged' && age === 1 ? { note: `usual for DTB3, which posts a business day late: the ${last} print lands that afternoon` } : {}) };
}

// "DTB3 2026-09-25" → "2026-09-25".
const dateIn = (s) => (String(s || '').match(/\d{4}-\d{2}-\d{2}/) || [null])[0];

// ── TODAY-ONLY LEVELS (14 Dec brief) ─────────────────────────────────────────
// On 14 Dec SPY's call wall at 711 peaked in 0 of 8 expiries: its positive gamma sat in today's cell,
// and Dec 18 at the strike next door was large and negative. It was gone at the close, yet it read as
// a ceiling. These are labels on the level the board already picked; the level itself is unchanged.
//   scope "today_only"  today's cell holds most (over half) of the strike's positive gamma
//   scope "carry"       otherwise, or there is no expiry today
export const TODAY_ONLY_SHARE = 0.5;
export function scopeAt(cells, strike, day) {
  const k = num(strike);
  if (k == null || !Array.isArray(cells)) return null;
  let pos = 0, today = 0;
  for (const c of cells) {
    if (num(c?.strike) !== k) continue;
    const v = num(c?.netGexUsd);
    if (v == null || v <= 0) continue;
    pos += v;
    if (day && String(c.expiry) === day) today += v;
  }
  if (!(pos > 0)) return { scope: 'carry', today_share_pct: 0 };
  const share = today / pos;
  return { scope: share > TODAY_ONLY_SHARE ? 'today_only' : 'carry', today_share_pct: +(share * 100).toFixed(1) };
}
// The call wall with today's expiry taken out: the same rule (largest positive node above spot,
// within 5%) on what is left. Null when nothing qualifies — never the heaviest-call fallback.
export function callWallExToday(grid, { spot, day, atr = null } = {}) {
  const cells = Array.isArray(grid?.cells) ? grid.cells.filter(c => !day || String(c.expiry) !== day) : [];
  if (!cells.length || num(spot) == null) return null;
  const m = new Map();
  for (const c of cells) { const k = num(c.strike), v = num(c.netGexUsd); if (k != null && v != null) m.set(k, (m.get(k) || 0) + v); }
  const byStrike = [...m.entries()].sort((a, b) => a[0] - b[0]).map(([strike, netGexUsd]) => ({ strike, netGexUsd }));
  const exGrid = { ...grid, cells, expiries: (grid.expiries || []).filter(e => !day || String(e.expiry) !== day) };
  const cw = callWallOf(byStrike, exGrid, { spot: +spot, atr, callWall: null, quiet: true });
  if (cw?.strike == null || !String(cw.source || '').startsWith('largest positive')) return null;
  return { strike: num(cw.strike), gamma: usd(cw.netGexUsd), peak_expiries: cw.peaks ?? null, of: cw.of ?? null };
}

// ── THE CBOE CROSS-CHECK'S STATE, ALWAYS SAID (14 Dec brief) ──────────────────
// An empty cross_check could mean failed, walled or never run. The status says which:
//   ok               CBOE answered; agrees/disagrees as before
//   unavailable      the source is out of reach (Cboe walled its delayed quotes on 19 Nov 2026)
//   error            it was tried and failed
//   not_run_in_mode  no cross-check is attached to this kind of board
export function crossCheckState(cc, mode) {
  if (!cc) return { status: 'not_run_in_mode', reason: `no CBOE cross-check is attached to a ${mode || 'board'} read` };
  const why = String(cc.reason || '').replace(/^unavailable\s*[—-]\s*/i, '') || null;
  if (cc.ok === false && (cc.unavailable || cc.walled)) return { status: 'unavailable', reason: why || 'CBOE unavailable' };
  if (cc.ok === false) return { status: 'error', reason: why || 'CBOE cross-check failed' };
  if (cc.independent === false) return { status: 'ok', reason: "CBOE's chain is this board's own input here, so its rows are context, not verdicts" };
  return { status: 'ok', reason: cc.scored != null ? `${cc.agree ?? 0} of ${cc.scored} scored checks agree` : 'CBOE answered' };
}

// The nearest expiry's 1σ is to THAT expiry's close from the board's time — for today's expiry, the
// rest of today. A full session's 1σ is spot × the same ATM vol × √(1/252), named apart so one is
// never read as the other.
export const SESSIONS_PER_YEAR = 252;

// board: { row, levels, grid, byStrike, decay?, crossCheck? } — a recompute record or a stored board.
// `today` is the New York trading date the payload is for: expiries before it are dropped (a board
// recomputed yesterday still carried yesterday's expiry the next morning), the shares re-based on
// what is left, and the levels rebuilt by lib/gexLevels.js from the board's own rows at its spot —
// so a record stored before a rule changed is read with today's rules.
export function gexFeedPayload(ticker, board, { mode = 'settled', asOf = null, sourceSnapshot = null, today = null, staleReason = null, wallRoll = null } = {}) {
  const row = board?.row || {};
  const day = today ?? (iso(asOf) ?? iso(row.asOf) ? nyDate(iso(asOf) ?? iso(row.asOf)) : null);
  const rawGrid = board?.grid || null;
  const expired = !!(day && rawGrid?.expiries?.some(e => String(e.expiry) < day));
  const grid = rawGrid ? withGrossShares(rawGrid, { from: day }) : null;
  // With an expiry dropped, the per-strike nets are rebuilt from the cells that remain.
  let byStrike = board?.byStrike || null;
  if (expired && grid?.cells) {
    const m = new Map();
    for (const c of grid.cells) m.set(c.strike, (m.get(c.strike) || 0) + (Number(c.netGexUsd) || 0));
    byStrike = [...m.entries()].sort((a, b) => a[0] - b[0]).map(([strike, netGexUsd]) => ({ strike, netGexUsd }));
  }
  const lv = (byStrike?.length && num(row.spot))
    ? levelsOf({ byStrike, grid, spot: +row.spot, atr: row.atr ?? board?.levels?.atr ?? null, callWall: row.callWall, today: day })
    : (board?.levels || null);
  const cw = lv?.callWall || null;
  const sup = lv?.support || null;
  const tdoor = (t) => t ? { strike: num(t.strike), ...(t.pair ? { pair: t.pair.map(num), label: t.pairLabel } : {}),
                             gamma: usd(t.netGexUsd), gamma_today: usd(t.todayGexUsd), expiry: t.expiry ?? null } : null;
  const pin = lv?.pin?.pinned ? lv.pin : null;
  const tb = lv?.todayBook || null;
  const wallK = num(cw?.strike ?? row.callWall);

  // The heatmap's strike set, exactly as the panel builds it.
  const m = mustShow(lv, { flipZoneLo: row.flipZoneLo, flipZoneHi: row.flipZoneHi });
  const heat = heatCells(grid, { must: m.strikes, flipZone: m.flipZone });

  // ATM vol per expiry, from the settled recompute's CBOE surface. A stored capture or a repriced
  // board carries none (its vols are Yahoo's, which run low), so the field is null with a reason.
  const atm = new Map((Array.isArray(board?.atmIv) ? board.atmIv : []).map(a => [a.expiry, a]));
  const atmRow = (date) => {
    const a = atm.get(date);
    if (!a || a.iv == null) return { atm_iv_pct: null, move_1sd: null };
    const S = num(row.spot), T = num(a.years);
    return { atm_iv_pct: +(a.iv * 100).toFixed(1),
             // One standard deviation to that expiry's close: spot x ATM vol x sqrt(years).
             move_1sd: S != null && T != null ? r2(S * a.iv * Math.sqrt(T)) : null };
  };

  // A full session's 1σ at the nearest live expiry's ATM vol.
  const frontAtm = (grid?.expiries || []).map(e => atm.get(e.expiry)).find(a => a && a.iv != null) || null;
  const sessionSd = frontAtm && num(row.spot) != null
    ? { move: r2(+row.spot * frontAtm.iv * Math.sqrt(1 / SESSIONS_PER_YEAR)), atm_iv_pct: +(frontAtm.iv * 100).toFixed(1), expiry: frontAtm.expiry,
        basis: 'one full session: spot × that expiry\'s ATM vol × √(1/252)' }
    : null;

  const cc = board?.crossCheck || null;
  const checks = Array.isArray(cc?.checks) ? cc.checks.filter(c => c.score) : [];
  const item = (c) => ({ check: c.name, ours: c.ours ?? null, theirs: c.theirs ?? null });

  return {
    ticker,
    as_of_utc: iso(asOf) ?? iso(row.asOf),
    source_snapshot_utc: iso(sourceSnapshot) ?? iso(row.asOf),
    mode,
    spot: r2(row.spot),
    net_gex_per_1pct: usd(row.gexUsd),
    // The board without today's expiry — what it looks like tomorrow at the same spot.
    net_ex_today: usd(tb?.exToday),
    net_today: usd(tb?.today),
    flip: {
      line: r2(row.flipLevel),
      zone_lo: r2(row.flipZoneLo),
      zone_hi: r2(row.flipZoneHi),
      zone_pct: r2(row.flipSpreadPctOfSpot),
      // Usable = a single level the board stands behind. A fragile flip (the zone is wide as the
      // dealer put assumption varies) is flagged on the tab as "a zone, not a line".
      usable: row.flipLevel != null && !row.flipFragile,
    },
    call_wall: {
      strike: wallK,
      kind: cw?.kind ?? null,
      gamma: usd(cw?.netGexUsd),
      expiries_peaking: cw?.peaks ?? null,
      peak_expiries: cw?.peaks ?? null,
      of: cw?.of ?? null,
      ...(scopeAt(grid?.cells, wallK, day) || {}),
    },
    // The wall with today's expiry left out: where it stands once today's cells are gone. Null when
    // no strike above spot qualifies without them.
    call_wall_ex_today: grid?.cells ? callWallExToday(grid, { spot: row.spot, day, atr: row.atr ?? board?.levels?.atr ?? null }) : null,
    // The near-spot ceiling the call wall used to name: the pin box's upper edge.
    pin_top: num(lv?.pinTop),
    put_support: {
      strike: num(sup?.strike),
      gamma: usd(sup?.netGexUsd),
      expiry: sup?.expiry ?? null,
      peaks: sup?.peaks ?? null,
      of: sup?.of ?? null,
      ...(sup?.strike != null ? (scopeAt(grid?.cells, sup.strike, day) || {}) : {}),
    },
    trapdoor: { near: tdoor(lv?.trapdoor?.near), deep: tdoor(lv?.trapdoor?.deep),
                ...(lv?.trapdoor?.deep ? {} : { deep_note: lv?.trapdoor?.deepNote ?? null }) },
    pin_box: pin ? { lo: num(pin.lo), hi: num(pin.hi), expiry: pin.front ?? null, share_pct: r2(pin.share),
                     magnets: (pin.magnets || []).map(num), magnet_gamma: Object.fromEntries(Object.entries(pin.magnetGex || {}).map(([k, v]) => [k, usd(v)])) } : null,
    // Why there is no box, when there is none — never a bare null.
    ...(pin ? {} : { pin_box_reason: lv?.pin?.reason ?? 'no expiry breakdown on this board' }),
    // The label and the rule's inputs: sign first (opposed), then the 2× ratio (asymmetric).
    balance: lv?.balance ? { below: usd(lv.balance.below), above: usd(lv.balance.above), state: lv.balance.state ?? null,
                             same_sign: lv.balance.inputs?.same_sign ?? null, ratio: lv.balance.ratio ?? null,
                             asymmetric_at: lv.balance.inputs?.asymmetric_at ?? null } : null,
    // share_pct is of GROSS gamma (Σ|cell|), on the full chain; net and gross beside it.
    expiries: (grid?.expiries || []).map(e => ({
      date: e.expiry, share_pct: r2(e.shareOfAbs), net: usd(e.netGexUsd), gross: usd(e.grossGexUsd),
      peak_put: num(e.peakPutStrike), peak_call: num(e.peakCallStrike),
      flag: expiryFlag(e, { callWall: num(cw?.strike ?? row.callWall), levels: lv }),
      ...atmRow(e.expiry),
    })),
    strikes: heat ? heat.strikes.map(k => ({
      strike: k,
      by_expiry: Object.fromEntries(heat.expiries.filter(e => heat.at.has(`${e}|${k}`)).map(e => [e, usd(heat.at.get(`${e}|${k}`))])),
    })) : [],
    post_expiry_pivot: board?.decay?.moves?.flip ? { from: r2(board.decay.moves.flip.from), to: r2(board.decay.moves.flip.to) } : null,
    // Where each monthly's walls have moved, session to session, with the read in English
    // (lib/wallRoll.js). Absent for SPX, which has no daily series.
    ...(wallRoll ? { wall_roll: wallRollBlock(wallRoll) } : {}),
    cross_check: cc ? {
      ...crossCheckState(cc, mode),
      // False when every row reads the board's own inputs back (the settled recompute is CBOE's
      // vols on OCC's open interest) — then there are no verdicts, only the same_source rows.
      independent: cc.independent ?? (checks.length > 0 ? true : null),
      agrees: checks.filter(c => c.state === 'match').map(item),
      disagrees: checks.filter(c => c.state !== 'match').map(item),
      // Unscored rows, shown for context: the pin top beside CBOE's call wall, and the spot gap.
      informational: (Array.isArray(cc?.checks) ? cc.checks : []).filter(c => c.state === 'context').map(item),
      same_source: (Array.isArray(cc?.checks) ? cc.checks : []).filter(c => c.state === 'same_source').map(c => ({ ...item(c), same_source: true })),
      cboe_snapshot_utc: iso(cc.asOf),
    } : { ...crossCheckState(null, mode), independent: null, agrees: [], disagrees: [], informational: [], same_source: [], cboe_snapshot_utc: null },
    // The rate's label comes from the print's age, not from whether the fetch worked (riskFreeLabel).
    risk_free: riskFreeLabel({ rate: row.rate, source: row.rateSource, status: row.rateStatus,
                               boardDate: day ?? (iso(asOf) ?? iso(row.asOf) ?? '').slice(0, 10) }),
    // expiries[].move_1sd runs to that expiry's close from the board's time; session_1sd is a full
    // session at the nearest expiry's ATM vol, so today's remaining move is never read as the day's.
    move_1sd_basis: "to each expiry's close from the board's time: for today's expiry, the rest of today, not a full session",
    session_1sd: sessionSd,    // Where expiries[].atm_iv_pct comes from — or why it is null throughout.
    atm_iv_source: atm.size ? 'CBOE, at the money (call/put mean, interpolated to spot)' : null,
    ...(atm.size ? {} : { atm_iv_reason: 'this board is not a settled recompute, so it has no CBOE surface' }),
    ...(staleReason ? { stale_reason: staleReason } : {}),
  };
}
