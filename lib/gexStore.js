// lib/gexStore.js — the GEX capture and read, and the keys they share.
//
// WHY THIS IS A LIB AND NOT TWO API ROUTES. Vercel's Hobby plan caps a deployment at 12 Serverless
// Functions. Adding api/gex.js and api/gex-snapshot.js took this project from 11 to 13, and the
// whole deployment silently stopped shipping — the live site kept serving the previous build, so
// /api/atr answered 200 while both new routes 404'd and nothing anywhere said why. That is the
// second free-tier cap to bite in a day, after the 2-cron limit that took the US pre-read dark.
//
// So the two routes collapse into one function with a mode, and the work moves here where it can
// be read and tested independently of the HTTP shell.
import { snapshotSymbol } from './optionsChain.js';
import { gexSummary, walls, gammaGrid, atmIvByExpiry, foldGrid } from './gex.js';
import { decayRead } from './gexDecay.js';
import { yearsTo } from './blackscholes.js';
import { fetchCboeChain, cboeSummary, compareGex, cappedCallWall, CBOE_WALLED, CBOE_WALLED_REASON } from './cboe.js';
import { fetchYahooIvChain, oiWeightedIv, MIN_OI_WTD_IV } from './optionsChain.js';
import { mergeOccIv as joinOccIv } from './occ.js';
import { fetchOccOi, mergeOccIv, MIN_OCC_COVERAGE, defaultExpiries, refreshExpiries, occVintage,
         seenRecord, rollEntry, appendRoll, occRootsFor } from './occ.js';
import { healthSample, appendHealth } from './occHealth.js';
import { fredLatest } from './fred.js';
import { kvGetJson, kvSetJson, kvSetJsonEx } from './kv.js';
import { upsertByDate } from './series.js';
import { yahooDailyOHLC } from './yahoo.js';
import { atrSummary } from './atr.js';
import { levelsOf, levelsLog } from './gexLevels.js';
import { expiryPeaks } from './wallRoll.js';
import { uwGammaCapture, keepUwGamma } from './uwGamma.js';

// QQQ FIRST. It leads every rendering that walks this list, and it is the book the day trades are
// placed against; SPY is the corroborating second opinion. The order was incidental and showed up
// as SPY heading the pre-read's map.
export const GEX_SYMBOLS = ['QQQ', 'SPY'];
// Dividend yields. The RISK-FREE rate comes from FRED below and is never hardcoded; these move a
// few basis points a year and affect gamma at the fourth decimal.
export const DIV_YIELD = Object.freeze({ SPY: 0.012, QQQ: 0.005, SPX: 0.012 });
// ── SPX: A FEED BOARD, NOT A CAPTURED ONE (12 Oct) ──
// The S&P map reads SPX index options (SPX + SPXW) beside SPY. It is built only by the settled rung
// (OCC open interest on CBOE's surface, at the live spot) — there is no Yahoo capture and no daily
// series for it, so it is not in GEX_SYMBOLS. Its price series is the index's, ^GSPC on Yahoo.
export const FEED_ONLY_SYMBOLS = Object.freeze(['SPX']);
export const YAHOO_SYMBOL = Object.freeze({ SPX: '^GSPC' });
const yahooOf = (symbol) => YAHOO_SYMBOL[symbol] || symbol;
const allListedBook = (symbol) => FEED_ONLY_SYMBOLS.includes(symbol);
export const RAW_KEY = (sym, date) => `dvcap:gex:${sym}:${date}`;
export const SERIES_KEY = 'dvcap:gex:series:v1';
export const RAW_INDEX_KEY = 'dvcap:gex:rawindex:v1';
// What OCC's file looked like last time it was fetched, per symbol, so the code can tell whether it
// has ROLLED rather than trusting a publication hour. See the note on occVintage in lib/occ.js.
export const OCC_VINTAGE_KEY = 'dvcap:occ:vintage:v1';
// The transitions themselves, which the vintage key cannot hold: it is one record per symbol and a
// roll overwrites it. Bounded, appended only when a fingerprint actually changes.
export const OCC_ROLL_LOG_KEY = 'dvcap:occ:rolllog:v1';
// Every soundness verdict the settled rung reaches, kept. See lib/occHealth.js: all of it was
// already computed at request time and discarded, so "has the brief ever gone out on a stale book"
// had no answer.
export const OCC_HEALTH_KEY = 'dvcap:occ:health:v1';
// The MERGED CHAIN, cached briefly. See the note on settledGex — the cost of this rung is two
// network fetches, one of which is 4.5MB, and none of it depends on the spot.
export const OCC_CHAIN_KEY = (sym) => `dvcap:occ:chain:v1:${sym}`;
// A CUSTOM NAME'S chain — typed into the panel to plan a trade, not part of the book pair. Kept
// under its own key WITH AN EXPIRY, so a name looked at once does not sit in the store forever.
export const OCC_CHAIN_CUSTOM_KEY = (sym) => `dvcap:occ:chain:custom:v1:${sym}`;
export const OCC_CHAIN_CUSTOM_TTL_SEC = 15 * 60;
// What a typed root may look like. OCC's series search wants the underlying root; equity roots are
// letters, at most six. Anything else is refused before a fetch is made.
export const CUSTOM_ROOT_RE = /^[A-Z]{1,6}$/;
// CBOE's own snapshot runs about fifteen minutes behind, so a chain reused for five is not less
// current than one fetched fresh — it is the same surface, and the SPOT is recomputed either way.
export const OCC_CHAIN_TTL_MIN = 5;
// ── AND THE CACHE IS A LIFEBOAT, NOT ONLY A SAVING ───────────────────────────
// MEASURED 2026-09-10 at 13:42Z, twelve minutes after the open: every one of the 13,296 contracts
// in CBOE's published file carried `iv: 0`. Not our filter and not our strike band — the entire
// surface was zeroed. CBOE republishes at the bell and the greeks arrive after the quotes, exactly
// as Yahoo does, which this project already had documented for the other source.
//
// mergeOccIv correctly drops every contract with no vol, so the rung returned "no contract survived
// the OCC/CBOE join" and the cascade fell to `repriced` — yesterday's whole book — during the one
// window a trader is actually watching. The refusal was right; falling all the way back was not,
// because a vol surface from before the open is a far smaller compromise than a day-old book. The
// OPEN INTEREST is settled and unaffected, and the SPOT is recomputed either way.
//
// So a cached chain survives a source blackout for as long as it is defensible to use one. Four
// hours is past any plausible republish gap and still inside the session it belongs to.
export const OCC_CHAIN_BLACKOUT_MIN = 240;
export const RAW_RETENTION_DAYS = 30;

// 20-day average dollar volume — close x volume, not share count, because the figure GEX is
// normalised against is money traded and share counts are not comparable across two names at
// different prices. Under ten bars it is a guess, and the normalisation is better absent.
export async function adv20Usd(symbol) {
  try {
    const bars = await yahooDailyOHLC(symbol, '3mo');
    const rows = bars.filter(b => b.volume > 0 && b.close > 0).slice(-20);
    if (rows.length < 10) return null;
    return Math.round(rows.reduce((a, b) => a + b.close * b.volume, 0) / rows.length);
  } catch { return null; }
}

// ── THE RISK-FREE RATE, NEVER PRINTED AS 0.00 ────────────────────────────────
// Six consecutive boards read "Risk-free rate 0.00%" against a funds range of 3.75–4.00%. Two
// causes, both here. The daily capture fetched DTB3 and, on any failure, priced at zero and said
// nothing. The settled rung — the one every pre-open board and every panel refresh is drawn from
// — never fetched a rate at all: `rate ?? 0`, with no caller passing one. Gamma is insensitive to
// r at the front, and not at all at the Nov/Dec tenors.
//
// So one function, three states. `live` is today's print. `stale` is the last good print, kept in
// KV and dated, served when FRED is down — a fetch failure is not a value. `unavailable` is the
// honest blank when there is no last good print either; the row carries null and the panel greys
// the columns the rate actually moves. A zero print is treated as a failure: a bill cannot yield
// nothing while the funds rate is where it is, and FRED's placeholder for a missing day is what
// a zero here has always been.
export const RF_KEY = 'dvcap:gex:rf:v1';
const numOr = (v) => (v == null || v === '' || !Number.isFinite(+v)) ? null : +v;

export async function riskFreeRate({ fred = fredLatest, kv = { get: kvGetJson, set: kvSetJson }, now = new Date() } = {}) {
  let live;
  try { live = await fred('DTB3'); } catch { live = null; }
  const v = numOr(live?.value);
  if (v != null && v > 0) {
    try { await kv.set(RF_KEY, { value: v, date: live.date ?? null, at: now.toISOString() }); } catch { /* the next board reads live again */ }
    return { rate: v / 100, status: 'live', date: live.date ?? null, source: `DTB3 ${live.date ?? ''}`.trim() };
  }
  let last;
  try { last = await kv.get(RF_KEY); } catch { last = null; }
  const lv = numOr(last?.value);
  if (lv != null && lv > 0) {
    return { rate: lv / 100, status: 'stale', date: last.date ?? null, source: `DTB3 ${last.date ?? ''} (stale)`.trim(), fetchedAt: last.at ?? null };
  }
  return { rate: null, status: 'unavailable', date: null, source: null };
}

// ── ATR(14) OF THE UNDERLYING ────────────────────────────────────────────────
// The put-support distance floor is max(1%, one ATR): inside one ordinary day's range a strike
// is where price already is. Cached six hours — the ATR moves by one bar a day.
// ── THE LAST LIVE RECOMPUTE, KEPT BESIDE THE SERIES ──────────────────────────
// The panel's recompute never writes the series — captureGex owns it, and a second writer racing
// it would put two vintages under one date. So a reload went back to the last scheduled capture,
// and a board recomputed seconds earlier came back marked stale. The recompute is kept here
// instead, on its own key, and the stored read hands it back when it is the newer of the two.
// It expires after a session: a day-old recompute is not better than the capture that followed.
// Nothing downstream reads this key — the images, the pre-read and the routine stay on the series.
export const LAST_RECOMPUTE_KEY = (sym) => `dvcap:gex:recompute:v1:${sym}`;
export const LAST_RECOMPUTE_TTL_SEC = 18 * 3600;
// The fields the panel draws from, and nothing else. Either rung: the settled book, or the Yahoo
// fallback — a fresh chain, or yesterday's chain repriced at today's spot, which keeps the fields
// the panel's "repriced from" note is written from.
const REPRICE_NOTE = ['reason', 'liveIv', 'repricedFrom', 'capturedAt', 'capturedSpot', 'expiredSinceCapture'];
export function recomputeRecord(symbol, hit, at = new Date().toISOString()) {
  if (!hit?.ok || !hit.row) return null;
  const mode = hit.mode || 'settled';
  const note = mode === 'repriced' ? Object.fromEntries(REPRICE_NOTE.map(k => [k, hit[k] ?? null])) : {};
  return { symbol, at, mode, row: hit.row, byStrike: hit.byStrike || null, grid: hit.grid || null,
           decay: hit.decay || null, levels: hit.levels || null, crossCheck: hit.crossCheck ?? null, oi: hit.oi ?? null,
           iv: hit.iv ?? null, atmIv: hit.atmIv ?? null, vintage: hit.vintage ?? null, spotSource: hit.spotSource ?? null, contracts: hit.contracts ?? null, ...note };
}
// The recompute, when it is later than the stored row's capture and young enough to matter.
export function newerRecompute(latest, rec, { now = new Date(), maxHours = LAST_RECOMPUTE_TTL_SEC / 3600 } = {}) {
  const t = Date.parse(rec?.at || '');
  if (!rec?.row || !Number.isFinite(t)) return null;
  if ((now.getTime() - t) / 3600000 > maxHours) return null;
  const stored = Date.parse(latest?.asOf || (latest?.date ? `${latest.date}T13:00:00Z` : ''));
  return Number.isFinite(stored) && stored >= t ? null : rec;
}

export const ATR_KEY = (sym) => `dvcap:gex:atr:v1:${sym}`;
export const ATR_TTL_SEC = 6 * 3600;
export async function atr14(symbol, { kv = { get: kvGetJson, setEx: kvSetJsonEx }, bars: barsIn = null } = {}) {
  try {
    if (!barsIn) {
      const hit = await kv.get(ATR_KEY(symbol)).catch(() => null);
      if (hit?.atr > 0) return hit;
    }
    const bars = barsIn || await yahooDailyOHLC(yahooOf(symbol), '3mo');
    const a = atrSummary(bars, 14);
    if (!(a?.atr > 0)) return null;
    const out = { atr: a.atr, atrPct: a.atrPct, date: a.date };
    if (!barsIn) { try { await kv.setEx(ATR_KEY(symbol), out, ATR_TTL_SEC); } catch { /* uncached is slower, not wrong */ } }
    return out;
  } catch { return null; }
}

// TWO SESSIONS, ONE ROW, AND THE FIRST ONE WINS.
//
// The first run of the day reads open interest that OCC settled overnight, and it is the reading
// worth keeping. It is NOT a pre-open run and has not been since the schedule moved to 15:15 UTC:
// Yahoo does not serve open interest before the US open, which is the whole reason it moved. The
// evening run reads the same day late,
// after that day's expiries have decayed, and it produces a materially different picture: measured
// on 2026-09-01 across the close, net GEX halved (−$5.07B to −$2.75B), the flip moved four points
// and the fragility zone tripled from 6.5 to 17.1 points, turning a usable read into an unusable
// one.
//
// upsertByDate replaced the row wholesale, so the evening reading overwrote the morning one and
// every historical row would have been the wrong vintage — permanently, since open interest is not
// served historically anywhere. The pre-open figures are now canonical and the close is stored
// BESIDE them, which also makes the open-to-close change readable instead of destroying it.
//
// If the pre-open run failed, the close run writes canonical and says so via `vintage`. Losing the
// day entirely because the first of two runs missed would be a worse trade than a labelled one.
export function sessionFor(now = new Date()) {
  // Before 17:00 UTC is pre-open or intraday for the US; after is the close run.
  return now.getUTCHours() < 17 ? 'open' : 'close';
}

const CLOSE_FIELDS = ['asOf', 'spot', 'gexUsd', 'gexUsdInverse', 'flipLevel', 'flipZoneLo', 'flipZoneHi',
  'flipFragile', 'flipSpread', 'callWall', 'putWall', 'oiWeightedIv', 'callOi', 'putOi'];

// ── WEEKEND-DATED ROWS, FOLDED INTO THEIR FRIDAY (P5, 18 Oct audit) ──────────
// Before sessionDate, the Friday close run (00:10–01:32Z Saturday) was filed under Saturday: four
// such rows exist (09-26, 10-03, 10-10, 10-17) and each counted as a session of its own in the
// wall-roll comparison. No session trades on a weekend, so any weekend-dated row is a Friday close:
//   • Friday's open row has no close yet → the weekend row becomes its close overlay, exactly what
//     captureGex writes on a weekday (the walls follow the close);
//   • there is no Friday row → the weekend row is re-dated to Friday;
//   • Friday already has its close → the weekend row is a duplicate and is dropped.
// Pure and idempotent: a folded series has no weekend rows left to fold.
const weekendDay = (d) => { const w = new Date(`${d}T12:00:00Z`).getUTCDay(); return w === 6 ? 1 : w === 0 ? 2 : 0; };
export function foldWeekendRows(rows = []) {
  const list = Array.isArray(rows) ? rows : [];
  const moves = [];
  const byDate = new Map(list.filter(r => r?.date && !weekendDay(r.date)).map(r => [r.date, r]));
  for (const r of list) {
    const back = r?.date ? weekendDay(r.date) : 0;
    if (!back) continue;
    const to = new Date(Date.parse(`${r.date}T12:00:00Z`) - back * 86400000).toISOString().slice(0, 10);
    const fri = byDate.get(to);
    if (!fri) {
      byDate.set(to, { ...r, date: to, redatedFrom: r.date });
      moves.push({ from: r.date, to, how: 'redated' });
    } else if (fri.close == null && fri.vintage !== 'close') {
      const close = {};
      for (const k of CLOSE_FIELDS) close[k] = r[k] ?? null;
      byDate.set(to, { ...fri, close, expiryPeaks: r.expiryPeaks ?? fri.expiryPeaks, redatedFrom: r.date });
      moves.push({ from: r.date, to, how: 'overlaid' });
    } else {
      moves.push({ from: r.date, to, how: 'dropped' });
    }
  }
  if (!moves.length) return { rows: list, moves };
  return { rows: [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date)), moves };
}

// The stored copy, folded once: the series rows, and each weekend day's raw chain moved under its
// Friday (the raw kept for a day is its close's, as on a weekday). Runs at the top of every
// written capture, so it costs one read when there is nothing to do. Returns a count only — the
// capture's response lands in a public Actions log.
export async function migrateWeekendRows({ getJson = kvGetJson, setJson = kvSetJson } = {}) {
  const series = (await getJson(SERIES_KEY)) || {};
  let idx = null, folded = 0;
  for (const sym of Object.keys(series)) {
    const { rows, moves } = foldWeekendRows(series[sym]);
    if (!moves.length) continue;
    if (idx == null) idx = (await getJson(RAW_INDEX_KEY)) || [];
    for (const m of moves) {
      const raw = await getJson(RAW_KEY(sym, m.from));
      if (raw && m.how !== 'dropped') { await setJson(RAW_KEY(sym, m.to), { ...raw, date: m.to }); idx.push(`${sym}:${m.to}`); }
      if (raw) await setJson(RAW_KEY(sym, m.from), null);
      idx = idx.filter(k => k !== `${sym}:${m.from}`);
    }
    series[sym] = rows;
    folded += moves.length;
  }
  if (!folded) return { folded: 0 };
  await setJson(RAW_INDEX_KEY, [...new Set(idx)].sort());
  await setJson(SERIES_KEY, series);
  return { folded };
}
// A folded row whose raw chain has not been moved yet still finds it under the weekend date.
async function rawFor(symbol, row, getJson = kvGetJson) {
  if (row?.redatedFrom) { const r = await getJson(RAW_KEY(symbol, row.redatedFrom)); if (r?.contracts?.length) return r; }
  return getJson(RAW_KEY(symbol, row.date));
}

// One symbol's cross-check against CBOE. Returns a small object destined for the stored row, or a
// null with a reason — never throws, and never blocks the capture it decorates.
export async function crossCheck(symbol, ours, expiries = null, levels = null) {
  try {
    const chain = await fetchCboeChain(symbol, { expiries });
    // Walled is UNAVAILABLE, not a disagreement: the capture carries no second opinion and says why.
    if (chain.walled) return { source: 'cboe', ok: false, unavailable: true, reason: `unavailable — ${chain.reason}` };
    if (!chain.ok) return { source: 'cboe', ok: false, reason: chain.reason };
    const theirs = cboeSummary(chain.contracts, chain.spot);
    if (!theirs) return { source: 'cboe', ok: false, reason: 'CBOE chain produced no priced strikes' };
    // The stored capture is Yahoo's chain: its vols and gamma are a second opinion, its open
    // interest is OCC's like CBOE's (see compareGex).
    const cmp = compareGex(ours, { ...theirs, spot: chain.spot }, { spot: ours.spot, levels, sameSource: { oi: true } });
    return {
      source: 'cboe', ok: true, asOf: chain.asOf, fetchedAt: new Date().toISOString(),
      spot: chain.spot, callWall: theirs.callWall, putWall: theirs.putWall,
      // Their wall on our definition (within 5% of our spot) — what the 'call wall' check scores.
      callWallCapped: cappedCallWall(theirs.byStrike, ours.spot),
      callOi: theirs.callOi, putOi: theirs.putOi, oiWeightedIv: theirs.oiWeightedIv,
      netGexUsd: theirs.netGexUsd, contracts: theirs.contracts,
      // The by-strike profile is NOT stored. It is ~140 rows per symbol per day against a series
      // that has to stay small enough to read whole, and the comparison is about the headline
      // levels. It is recomputed on demand if anyone ever wants to see it.
      agree: cmp.agree, scored: cmp.scored, clean: cmp.clean, verdict: cmp.verdict, checks: cmp.checks, independent: cmp.independent ?? null,
    };
  } catch (e) {
    return { source: 'cboe', ok: false, reason: `cross-check failed — ${String(e?.message || e)}` };
  }
}

// ── ONE OBSERVATION, WITHOUT SOLVING A MAP ──────────────────────────────────
// Sampling the roll boundary needs the fingerprint and nothing else. settledGex would give it, and
// would also fetch CBOE's 4.5MB chain, merge it, and solve a gamma profile across six expiries —
// several seconds of a ten-second function budget, spent on a map nobody will read.
//
// This is the fetch and the fingerprint, and it writes the same two records settledGex does, so an
// overnight sample and a page load contribute the same evidence to the same log.
export async function observeRoll(symbol, { now = new Date() } = {}) {
  const occ = await fetchOccOi(symbol);
  if (!occ.ok) return { symbol, ok: false, why: occ.reason };
  const seen = (await kvGetJson(OCC_VINTAGE_KEY)) || {};
  const prev = seen[symbol] || null;
  const vintage = occVintage(occ, prev, now);
  if (!vintage) return { symbol, ok: false, why: 'no fingerprint' };
  await kvSetJson(OCC_VINTAGE_KEY, { ...seen, [symbol]: seenRecord(vintage, occ, now) });
  const entry = rollEntry(prev, vintage, occ, { symbol });
  if (entry) {
    const log = (await kvGetJson(OCC_ROLL_LOG_KEY)) || [];
    await kvSetJson(OCC_ROLL_LOG_KEY, appendRoll(log, entry));
  }
  return {
    symbol, ok: true, at: now.toISOString(),
    fingerprint: vintage.fingerprint, rows: occ.rows, totalOi: occ.totalOi,
    changed: vintage.changed, rolledSinceClose: vintage.rolledSinceClose,
    unchangedMin: vintage.unchangedMin, note: vintage.note,
    // Present only when THIS observation caught a transition — which is the whole point of taking it.
    roll: entry ?? undefined,
  };
}

// ── REPRICING THE SETTLED CHAIN WHEN TODAY'S QUOTES ARE UNUSABLE ────────────
//
// The IV guard is right and it made the live-recompute button unusable exactly when it is wanted.
// Three mornings in a row — 2026-09-02 13:40, 09-08 13:36, 09-09 13:39 UTC — the QQQ chain came
// back with settled open interest, full strike coverage and a healthy front expiry, and an
// open-interest-weighted implied vol of 6.6% against a real chain's ~20%. Yahoo populates the
// quote side progressively after the bell; for the first half hour the greeks are junk while the
// positioning is fine. Refusing is correct — gamma computed off a vol that low collapses onto the
// money — but refusing was also the whole answer, so every morning the panel said "cannot".
//
// The panel's own claim about that button is the fix: "the same settled open interest, repriced at
// the current spot and time decay". Open interest settles overnight and does not move during the
// session, and neither does the implied vol the chain was last captured with. So when the ONLY
// thing wrong with the live chain is its vol surface, take the last stored chain — which passed
// every guard when it was written — and recompute it at today's spot and today's clock.
//
// What is live: the spot, and the time to every expiry. What is not: the open interest, and the
// implied vols. That is a real limitation, not a footnote — a vol shift since the capture is
// invisible here — so the result carries `mode: 'repriced'` and the date it came from, and the
// panel says so on screen rather than passing it off as a fresh read.
//
// Contracts that have expired since the capture drop out on their own: yearsTo returns null past
// expiry and contractGamma refuses a null T. They are counted and reported, because a Friday chain
// repriced on Monday has lost its heaviest expiry and the walls will have moved for that reason
// alone.
export async function repriceStored(symbol, { spot, now = new Date(), rate = null, divYield = null } = {}) {
  if (!(spot > 0)) return null;
  const series = (await kvGetJson(SERIES_KEY)) || {};
  const rows = foldWeekendRows(series[symbol]).rows;
  const latest = rows.length ? rows[rows.length - 1] : null;
  if (!latest?.date) return null;
  const raw = await rawFor(symbol, latest);
  if (!raw?.contracts?.length) return null;

  const nowISO = now.toISOString();
  const alive = raw.contracts.filter(c => yearsTo(c?.expiry, nowISO) != null);
  if (!alive.length) return null;

  const r = rate ?? latest.rate ?? 0;
  const q = divYield ?? latest.divYield ?? DIV_YIELD[symbol] ?? 0;
  const opts = { S: spot, r, q, now: nowISO };
  const summary = gexSummary(alive, { ...opts, date: nowISO.slice(0, 10), symbol, advUsd: latest.advUsd ?? null });
  summary.rate = r;
  summary.rateSource = rate != null ? null : (latest.rateSource ?? null);
  summary.rateStatus = rate != null ? 'live' : (latest.rateStatus ?? (latest.rate > 0 ? 'live' : 'unavailable'));
  summary.divYield = q;
  summary.expiries = [...new Set(alive.map(c => c.expiry))].sort();
  summary.partial = false;
  const byStrike = walls(alive, opts).byStrike;
  const grid = gammaGrid(alive, opts);
  const atr = latest.atr > 0 ? { atr: latest.atr } : await atr14(symbol);
  const levels = levelsOf({ byStrike, grid, spot, atr: atr?.atr ?? null, callWall: summary.callWall });
  Object.assign(summary, levelsLog(levels, { rate: summary.rate, rateStatus: summary.rateStatus }));
  summary.atr = atr?.atr ?? null;

  return {
    row: summary,
    byStrike,
    grid,
    levels,
    from: latest.date,
    capturedAt: raw.asOf ?? null,
    capturedSpot: raw.spot ?? null,
    contracts: alive.length,
    expired: raw.contracts.length - alive.length,
  };
}

// ── THE `occ` RUNG — TODAY'S SETTLED BOOK, PRICED AT TODAY'S SPOT ────────────
// The top of the cascade in lib/gexBrief.js, declared there since the cascade was written and
// never implemented. Everything below it is a compromise:
//
//   repriced  yesterday's open interest at today's spot — the positioning is one settlement old
//   stored    yesterday's open interest at yesterday's spot — neither half is current
//
// Neither was a choice; they were what was available, because Yahoo serves no open interest before
// the US open and CBOE's is a settlement behind at that hour (both measured — see lib/occ.js).
//
// This rung takes OCC's settled open interest, CBOE's implied-vol surface, and our own spot, and
// recomputes gamma here through the same Black-Scholes path every other rung uses. The open
// interest is today's, the vol is the exchange's, and the spot is whatever the caller hands in —
// so before the open it is the pre-market print, and on the dashboard's refresh button it is the
// live one.
//
// NOTHING IS STORED. This is a read, not a capture: captureGex owns the write path and the daily
// series, and a second writer racing it would put two vintages under one date. It also means the
// rung costs nothing when it fails — the caller falls to `repriced` exactly as it does today.
export async function settledGex(symbol, { spot = null, now = new Date(), rate = null, divYield = null,
                                           bandPct = 10, minCoverage = MIN_OCC_COVERAGE,
                                           expiries = null, maxAgeMin = OCC_CHAIN_TTL_MIN,
                                           // True when this map will be PUT IN FRONT OF A READER —
                                           // the pre-read sets it. Panel traffic at 3am is worth
                                           // recording and says nothing about whether the brief was
                                           // right; the brief is the thing that cannot be taken back.
                                           published = false,
                                           // False for a CUSTOM name: the map is drawn and nothing
                                           // about the book pair is touched — no vintage, no roll
                                           // bracket, no health row, and the chain cache expires.
                                           // Those records describe QQQ and SPY's settled file and
                                           // a one-off look at INTC has no business in them.
                                           record = true } = {}) {
  // ── THE COST IS THE FETCH, AND NONE OF IT DEPENDS ON THE SPOT ──────────────
  // This rung costs two network round trips per symbol, one of them a 4.5MB CDN payload, and it
  // was paying them on every call. Measured at the US open on 2026-09-10: a pre-read that had
  // taken ~9s pre-open took 54s, and the cron's own 13:00Z run fell all the way back to `repriced`
  // — the CBOE fetch had blown its 20s timeout and the brief said "positioning is the 2026-09-09
  // close" on a morning when today's settled book was sitting there, stable, eleven hours old.
  //
  // Raising the timeout would have been the wrong fix: the function has a budget too, and a slower
  // success is still a brief that nearly did not arrive.
  //
  // So the MERGED CHAIN is cached and the gamma is not. Open interest is settled and does not move
  // intraday; CBOE's implied-vol snapshot runs about fifteen minutes behind, so reusing it for five
  // is not less current than fetching it again. The spot — the only thing that actually moves — is
  // recomputed on every call, which is what the rung is for.
  let occ = null, cboe = null, want = expiries, vintage = null, droppedExpiries = [];
  let cached = null;
  // ── A REFUSAL IS RECORDED TOO ──────────────────────────────────────────────
  // The health log kept every verdict the rung REACHED and nothing about the calls that never got
  // there — so an OCC or CBOE fetch failing at 23:00Z left no trace, and the panel's fallback then
  // reported Yahoo's refusal in its place. Every early return goes through here.
  const nowISO0 = now.toISOString();
  const refuse = async (reason) => {
    const out = { ok: false, reason };
    if (record && !allListedBook(symbol)) try {
      const hLog = (await kvGetJson(OCC_HEALTH_KEY)) || [];
      const sample = healthSample(out, { symbol, at: nowISO0, published: !!published });
      if (sample) await kvSetJson(OCC_HEALTH_KEY, appendHealth(hLog, sample));
    } catch { /* the refusal still returns */ }
    return out;
  };
  const chainKey = record ? OCC_CHAIN_KEY(symbol) : OCC_CHAIN_CUSTOM_KEY(symbol);
  try { cached = await kvGetJson(chainKey); } catch { /* a cache miss costs time, not correctness */ }
  const fresh = cached?.at && (now - Date.parse(cached.at)) / 60000 < maxAgeMin
    // A cache built over a DIFFERENT expiry set answers a different question, so it is not a hit.
    && JSON.stringify(cached.expiries || null) === JSON.stringify(want || cached.expiries || null);

  if (!fresh) {
    // OCC first, because its expiry list is what the default set is chosen FROM when the caller has
    // no stored row to match. Cheap either way: 280KB against CBOE's 4.5MB.
    occ = await fetchOccOi(symbol);
    if (!occ.ok) return refuse(`OCC did not answer — ${occ.reason}`);
    // LIKE FOR LIKE, OR THE CASCADE CANNOT BE CHECKED. See the note in lib/occ.js: the full listed
    // book is three times the stored capture's and costs three times as much to solve, and a map over
    // a different universe cannot be compared with the rung below it.
    // A REPLAYED LIST IS PRUNED FIRST. See refreshExpiries: a stored capture names the dates that
    // were live when it was taken, and replaying one across a session boundary carries an expiry
    // that has already gone — silently shrinking the universe every share below is measured against.
    // SPX READS EVERY LISTED EXPIRY. The six-to-eight-expiry shape exists so a settled map can be
    // checked against the Yahoo capture below it; SPX has no capture to match, and on 12 Oct the
    // eight-expiry set carried 40% of its gamma (+$40bn of +$99bn per 1%). The whole book is the map.
    const allListed = FEED_ONLY_SYMBOLS.includes(symbol);
    const refreshed = allListed ? { expiries: [], dropped: [] }
      : (expiries && expiries.length)
      ? refreshExpiries(expiries, occ.expiries, now)
      : { expiries: defaultExpiries(occ.expiries, now), dropped: [] };
    want = refreshed.expiries;
    droppedExpiries = refreshed.dropped;
    const roots = occRootsFor(symbol);
    // THE VOL SURFACE. CBOE's while it was open to automated clients; since 19 Nov 2026 (a Cloudflare
    // bot wall, lib/cboe.js CBOE_WALLED) Yahoo's chain, which may be published — the pre-read map
    // reaches a shared channel. The open interest stays OCC's either way; only the vols change hands.
    cboe = CBOE_WALLED
      ? await fetchYahooIvChain(symbol, { bandPct, expiries: want.length ? want : null, roots: roots.length > 1 ? roots : null, now })
      : { ...(await fetchCboeChain(symbol, { bandPct, expiries: want.length ? want : null, roots: roots.length > 1 ? roots : null })), source: 'CBOE' };
    // ── A CONTRACT WITH NO LIVE VOL ────────────────────────────────────────────
    // Yahoo's live vol first; then the last stored capture's for the same contract (QQQ and SPY are
    // captured at 10:15 and 17:00 ET, after the bell, when Yahoo's vols are filled in); then a vol
    // solved from the contract's last trade. Counted, so the board can say how much of its surface
    // is live.
    if (cboe?.ok && cboe.source === 'Yahoo') {
      let storedIv = null, captureDate = null;
      if (!allListed) {
        try {
          const series = (await kvGetJson(SERIES_KEY)) || {};
          const latest = foldWeekendRows(series[symbol]).rows.at(-1) || null;
          const raw = latest ? await rawFor(symbol, latest) : null;
          if (raw?.contracts?.length) { storedIv = new Map(raw.contracts.filter(c => c.iv > 0).map(c => [`${c.expiry}|${c.type}|${c.strike}`, c.iv])); captureDate = latest.date; }
        } catch { /* no capture to fill from: the last-trade vols stand in */ }
      }
      let live = 0, fromCapture = 0, fromTrade = 0;
      cboe.contracts = cboe.contracts.map(c => {
        if (c.iv > 0) { live++; return c; }
        const sv = storedIv?.get(`${c.expiry}|${c.type}|${c.strike}`);
        if (sv > 0) { fromCapture++; return { ...c, iv: sv }; }
        if (c.ivLast > 0) { fromTrade++; return { ...c, iv: c.ivLast }; }
        return c;
      });
      cboe.fill = { live, fromCapture, fromTrade, captureDate };
    }
    // ── CBOE DID NOT ANSWER, AND THE BOOK DID NOT CHANGE ──────────────────────
    // Open interest is OCC's and is already in hand; what CBOE supplies is the vol surface, and
    // outside the session that surface is frozen anyway. A cached chain over the same expiries and
    // inside the blackout window is a better answer than a refusal — the same rule the IV blackout
    // below applies, one step earlier. Marked as such, never silently.
    if (!cboe.ok) {
      const ageMin = cached?.at ? Math.round((now - Date.parse(cached.at)) / 60000) : null;
      const sameUniverse = cached?.merged?.contracts?.length
        && JSON.stringify(cached.expiries || null) === JSON.stringify(want || cached.expiries || null);
      if (sameUniverse && ageMin != null && ageMin <= OCC_CHAIN_BLACKOUT_MIN) {
        cboe = { ok: false, reason: cboe.reason, fellBack: true, ageMin, source: cboe.source };
      } else {
        return refuse(`${cboe.source || (CBOE_WALLED ? 'Yahoo' : 'CBOE')} did not answer — ${cboe.reason}${cached?.at ? ` (a cached surface exists but is ${ageMin}min old${sameUniverse ? '' : ' and over different expiries'})` : ''}`);
      }
    }

    // ── HAS THE FILE ROLLED? ─────────────────────────────────────────────────
    // Asked of the file itself rather than of the clock. A scheduled pull at a measured hour is
    // only as good as the day it was measured on; if OCC ever shifts, a fixed time serves the
    // previous session's positioning under today's date — the exact failure this rung escapes.
    //
    // Only on a real fetch. A cache hit has nothing new to say about the vintage and re-stamping
    // it would restart the stability clock every five minutes, which is the one thing that clock
    // must not do.
    if (record) try {
      const seen = (await kvGetJson(OCC_VINTAGE_KEY)) || {};
      const prev = seen[symbol] || null;
      vintage = occVintage(occ, prev, now);
      // ── EVERY OBSERVATION IS WRITTEN, NOT ONLY EVERY CHANGE ────────────────
      // The store kept the current fingerprint and nothing else, so the moment a roll was observed
      // the evidence for it was overwritten by the thing it proved. A bracket is the last sighting
      // of the old fingerprint and the first of the new; `lastSeenAt` is that first half and it was
      // never being kept, which is why three nights of hand-scheduled probes were needed to learn
      // what every page load already knew.
      //
      // Written on every real fetch. `firstSeenAt` is untouched by this — occVintage carries it
      // forward unchanged when the fingerprint holds, so the stability clock does not restart.
      await kvSetJson(OCC_VINTAGE_KEY, { ...seen, [symbol]: seenRecord(vintage, occ, now) });
      const entry = rollEntry(prev, vintage, occ, { symbol });
      if (entry) {
        const log = (await kvGetJson(OCC_ROLL_LOG_KEY)) || [];
        await kvSetJson(OCC_ROLL_LOG_KEY, appendRoll(log, entry));
      }
    } catch { /* no memory of the last fetch — the map still draws, the verdict is absent */ }
  }

  let merged = fresh ? cached.merged : cboe.fellBack ? cached.merged : mergeOccIv(occ, cboe.contracts);
  let ivBlackout = cboe.fellBack
    ? { ageMin: cboe.ageMin, note: `${cboe.source || 'The vol source'} did not answer on this fetch (${cboe.reason}) — using the surface from ${cboe.ageMin}min ago; the open interest and the spot are current` }
    : null;
  // ── THE SOURCE WENT DARK, NOT THE BOOK ─────────────────────────────────────
  // Nothing matched AND everything that failed to match failed for want of a vol is a blackout in
  // CBOE's surface, not a disagreement about what exists. The two are worth telling apart: the
  // first is survivable with an older surface, and the second means the join itself is broken and
  // an older chain would be just as wrong.
  const blacked = !fresh && merged && merged.matched === 0 && merged.noIv > 0;
  if (blacked && cached?.merged?.contracts?.length) {
    const ageMin = Math.round((now - Date.parse(cached.at)) / 60000);
    if (ageMin <= OCC_CHAIN_BLACKOUT_MIN
        && JSON.stringify(cached.expiries || null) === JSON.stringify(want || cached.expiries || null)) {
      merged = cached.merged;
      ivBlackout = { ageMin, note: `${cboe.source || 'The vol source'} published no implied vol on this fetch — using the surface from ${ageMin}min ago; the open interest and the spot are current` };
    }
  }
  // ── YAHOO'S SURFACE, CHECKED IN AGGREGATE ──────────────────────────────────
  // Each contract's vol can be legal while the surface is impossible: in the first half hour after
  // the bell Yahoo's quote side fills in progressively, and the OI-weighted vol has read 5–6% against
  // a real ~20% (lib/optionsChain.js MIN_OI_WTD_IV). Gamma off a vol that low collapses onto the
  // money, so a low surface is treated as a blackout: the recent cached surface if there is one,
  // otherwise a refusal, and the caller falls to the stored capture repriced.
  if (!fresh && !ivBlackout && cboe?.source === 'Yahoo' && merged?.contracts?.length) {
    // NEAR THE MONEY MUST BE PRICED. A surface that prices the wings and drops the money draws walls
    // wherever the vols happened to survive; under 70% of the open interest within 3% of spot is
    // refused, and the caller falls to the stored capture repriced.
    const Sx = spot > 0 ? spot : cboe.spot;
    const near = (c) => Sx > 0 && Math.abs(c.strike / Sx - 1) <= 0.03;
    const universe = joinOccIv(occ, cboe.contracts.map(c => ({ ...c, iv: 1 })));
    const totNear = (universe?.contracts || []).filter(near).reduce((a, c) => a + c.oi, 0);
    const gotNear = merged.contracts.filter(near).reduce((a, c) => a + c.oi, 0);
    if (totNear > 0 && gotNear / totNear < 0.7) {
      return refuse(`Yahoo's surface priced only ${(gotNear / totNear * 100).toFixed(0)}% of the open interest within 3% of spot (floor 70%)`);
    }
    cboe.nearPriced = totNear > 0 ? +(gotNear / totNear).toFixed(3) : null;
    // COVERAGE ON OCC'S OPEN INTEREST. mergeOccIv measures it on the vendor's, which was CBOE's real
    // book; Yahoo's open interest is near zero before the open (it repopulates through the
    // pre-market), so on Yahoo the share is OCC's open interest that got a vol.
    const totAll = (universe?.contracts || []).reduce((a, c) => a + c.oi, 0);
    const gotAll = merged.contracts.reduce((a, c) => a + c.oi, 0);
    merged = { ...merged, coverage: totAll > 0 ? +(gotAll / totAll).toFixed(4) : null, coverageBasis: 'OCC open interest with a vol' };
    const w = oiWeightedIv(merged.contracts);
    if (w != null && w < MIN_OI_WTD_IV) {
      const ageMin = cached?.at ? Math.round((now - Date.parse(cached.at)) / 60000) : null;
      if (cached?.merged?.contracts?.length && ageMin != null && ageMin <= OCC_CHAIN_BLACKOUT_MIN
          && JSON.stringify(cached.expiries || null) === JSON.stringify(want || cached.expiries || null)) {
        merged = cached.merged;
        ivBlackout = { ageMin, note: `Yahoo's vol surface reads ${(w * 100).toFixed(1)}% open-interest-weighted, under the ${(MIN_OI_WTD_IV * 100).toFixed(0)}% floor — using the surface from ${ageMin}min ago; the open interest and the spot are current` };
      } else {
        return refuse(`Yahoo's vol surface reads ${(w * 100).toFixed(1)}% open-interest-weighted, under the ${(MIN_OI_WTD_IV * 100).toFixed(0)}% floor, and no recent surface is cached`);
      }
    }
  }
  if (!merged?.contracts.length) {
    return refuse(blacked
      ? `CBOE published no implied vol on any contract (${merged.noIv} dropped) and no recent surface is cached`
      : 'no contract survived the OCC/CBOE join');
  }
  // A JOIN THAT LOSES THE BOOK IS NOT A BETTER SOURCE. Measured at 99.3% and 98.9% on QQQ and SPY;
  // a sharp fall means the two sides have stopped agreeing about what exists, and drawing a map
  // from whatever happened to match would be worse than the rung below, which at least knows what
  // it is missing.
  if (merged.coverage != null && merged.coverage < minCoverage) {
    return refuse(`OCC covered only ${(merged.coverage * 100).toFixed(1)}% of the in-band book (floor ${(minCoverage * 100).toFixed(0)}%)`);
  }

  // The provenance travels WITH the chain, so a cached answer reports the sources it was actually
  // built from rather than the ones this call happened not to make.
  const prov = (fresh || ivBlackout) ? cached.prov
    : { occTotalOi: occ.totalOi, cboeAsOf: cboe.asOf, cboeSpot: cboe.spot, vintage, ivSource: cboe.source || 'CBOE', ivFill: cboe.fill || null, nearPriced: cboe.nearPriced ?? null };
  // ── CBOE'S OWN READ, KEPT WHILE WE HAVE IT ────────────────────────────────
  // The settled recompute ran NO cross-check, so the panel fell back to the stored capture's —
  // computed the previous evening at a different spot — and rendered it undated under today's
  // headline. On 2026-09-11 that put "✗ disagrees with CBOE on put wall · ours 710, theirs 700" in
  // red beneath a headline of 700 that CBOE and an independent third-party read both agreed with.
  //
  // Nothing needed fetching to fix it. This function already pulls CBOE's full chain for the
  // implied-vol surface; their gamma, walls and open interest are in the same document and were
  // being thrown away. Summarised here and CACHED beside the merged chain, so the check survives a
  // cache hit too — otherwise it would exist only on the calls that paid for the fetch, which is
  // the intermittency that makes a check unreadable.
  const theirs = (fresh || ivBlackout) ? (cached.theirs ?? null)
    : (cboe.ok ? cboeSummary(cboe.contracts, cboe.spot) : null);
  // NEVER CACHE A BLACKED-OUT SURFACE over a good one — that would turn a transient source outage
  // into a poisoned entry that outlives it.
  if (!fresh && !ivBlackout) {
    try {
      const entry = { at: now.toISOString(), expiries: want, merged, prov, theirs };
      if (record) await kvSetJson(chainKey, entry);
      else await kvSetJsonEx(chainKey, entry, OCC_CHAIN_CUSTOM_TTL_SEC);
    } catch { /* an uncached chain is slower, not wrong */ }
  }

  // Expired contracts carry no gamma and yearsTo returns null for them.
  // THE YEAR FRACTION IS COMPUTED ONCE PER CONTRACT, not once per gamma evaluation: contractGamma
  // takes a precomputed T, and every caller below prices at this same `now`. The flip scan evaluates
  // each contract ~2,400 times (400 steps × six put assumptions), and two date parses per evaluation
  // were most of SPX's 30s solve (13k contracts → 6s). The numbers are identical.
  const nowISO = now.toISOString();
  const alive = merged.contracts.map(c => ({ ...c, T: yearsTo(c?.expiry, nowISO) })).filter(c => c.T != null);
  if (!alive.length) return refuse('every merged contract has already expired');

  // OUR SPOT WINS WHERE WE HAVE ONE. CBOE's is its own snapshot and can be minutes behind; the
  // caller's is the pre-market or live print, which is the whole reason to recompute rather than
  // read CBOE's published gamma.
  const S = spot > 0 ? spot : prov.cboeSpot;
  if (!(S > 0)) return refuse('no usable spot');

  // THE RATE IS FETCHED, NOT DEFAULTED. This rung priced every board at r = 0 because no caller
  // passed one; the Nov/Dec gamma was mis-priced on every pre-open map. See riskFreeRate.
  const rf = rate != null ? { rate, status: 'live', source: null } : await riskFreeRate({ now });
  const r = rf.rate ?? 0;
  const q = divYield ?? DIV_YIELD[symbol] ?? 0;
  const opts = { S, r, q, now: nowISO };
  const summary = gexSummary(alive, { ...opts, date: nowISO.slice(0, 10), symbol });
  summary.rate = rf.rate;
  summary.rateSource = rf.source;
  summary.rateStatus = rf.status;
  summary.divYield = q;
  summary.expiries = [...new Set(alive.map(c => c.expiry))].sort();
  summary.partial = false;

  const byStrike = walls(alive, opts).byStrike;
  const fullGrid = gammaGrid(alive, opts);
  // ── THE THREE DOWNSIDE OBJECTS, AND THE CALL WALL'S KIND ──
  const atr = await atr14(symbol);
  const levels = levelsOf({ byStrike, grid: fullGrid, spot: S, atr: atr?.atr ?? null, callWall: summary.callWall });
  // SPX's grid is ~55 expiries × ~310 strikes (480KB). The levels above are read from all of it; what
  // is carried on is folded: the near expiries and the next standard monthly as they are, the rest
  // summed into one column, so every per-strike total — the feed's and the connector ladder's — is
  // unchanged. QQQ and SPY are untouched.
  const grid = allListedBook(symbol) ? foldGrid(fullGrid, { today: nowISO.slice(0, 10) }) : fullGrid;
  Object.assign(summary, levelsLog(levels, { rate: rf.rate, rateStatus: rf.status }));
  summary.atr = atr?.atr ?? null;
  const out = {
    ok: true, row: summary,
    byStrike,
    grid,
    levels,
    // ── P8 — WHAT STOPS EXISTING TONIGHT ──────────────────────────────────────
    // Every level on this board has an expiry date and the board never said when. Computed here,
    // where the whole chain is in hand, because it is `walls()` and `flipLevel()` run over the
    // chain with the front expiry removed — exact, and impossible to reconstruct downstream from
    // the summarised grid, which carries only net gamma per cell.
    decay: decayRead(alive, { ...opts, callWall: summary.callWall, putWall: summary.putWall,
                              flip: summary.flipLevel, frontExpiry: grid.frontExpiry,
                              frontShare: grid.frontShare, today: nowISO.slice(0, 10) }),
    contracts: alive.length,
    expired: merged.contracts.length - alive.length,
    // The provenance, carried rather than summarised: two sources, and the reader is entitled to
    // know which half came from where and how much of the book made it through.
    oi: { source: 'OCC settled', totalOi: prov.occTotalOi, coverage: merged.coverage,
          matched: merged.matched, missingFromOcc: merged.missingFromOcc, noIv: merged.noIv,
          deltaVsCboe: merged.oiDeltaVsCboe },
    iv: { source: prov.ivSource || 'CBOE', asOf: prov.cboeAsOf, spot: prov.cboeSpot, ...(prov.ivFill ? { fill: prov.ivFill, nearPriced: prov.nearPriced } : {}) },
    // At the money, per expiry, off the same CBOE surface — the vol for an expected move, which
    // the OI-weighted figure is not (see atmIvByExpiry).
    atmIv: atmIvByExpiry(alive, S, { now: nowISO }),
    // ── CHECKED AGAINST THE NUMBERS ON SCREEN ─────────────────────────────────
    // Same shape as the stored capture's crossCheck so the panel renders one component, but run
    // over THIS recompute rather than over a previous session's — which is the whole point. Free:
    // CBOE's chain was already fetched for the vol surface.
    //
    // OUR SPOT IS THE COMPARISON BASE (`{ spot: S }`), not theirs. The two snapshots are minutes
    // apart by construction and compareGex already reports that gap as a clock rather than a
    // disagreement; measuring the wall distances against a spot we did not use would fold the
    // clock into every other check.
    crossCheck: theirs ? {
      source: 'cboe', ok: true, asOf: prov.cboeAsOf, fetchedAt: nowISO, spot: prov.cboeSpot,
      callWall: theirs.callWall, putWall: theirs.putWall, callOi: theirs.callOi, putOi: theirs.putOi,
      callWallCapped: cappedCallWall(theirs.byStrike, S),
      oiWeightedIv: theirs.oiWeightedIv, netGexUsd: theirs.netGexUsd, contracts: theirs.contracts,
      // OPEN INTEREST LIKE FOR LIKE: CBOE's OI on the contracts both books list, against OCC's
      // on the same contracts (which is what summary.callOi/putOi already are). Their all-in
      // figures stay on the response for the record; the check scores the matched ones.
      ...compareGex(summary, {
        ...theirs, spot: prov.cboeSpot,
        ...(merged.matchedBySide ? { callOi: merged.matchedBySide.callCboe, putOi: merged.matchedBySide.putCboe, oiBasis: `the ${merged.matched} contracts both books list` } : {}),
      // The settled board IS CBOE's surface on OCC's open interest: nothing here is a second opinion.
      }, { spot: S, levels, sameSource: { oi: true, iv: true, gamma: true } }),
      oiAllIn: { cboeCallOi: theirs.callOi, cboePutOi: theirs.putOi },
    } : (CBOE_WALLED ? { source: 'cboe', ok: false, unavailable: true, reason: `unavailable — ${CBOE_WALLED_REASON}` }
       : { source: 'cboe', ok: false, reason: 'CBOE published no priced strikes on this read' }),
    expiriesUsed: allListedBook(symbol) ? summary.expiries : want,
    expirySource: allListedBook(symbol) ? 'all listed' : (expiries && expiries.length) ? 'stored capture' : 'default horizon',
    // Named, because every percentage in this response is a share of THESE expiries and not of the
    // whole listed book. The stored capture keeps six of roughly twenty for the reasons in
    // lib/occ.js — a function budget, and a universe the rung below can be compared against.
    expiriesDropped: droppedExpiries.length ? droppedExpiries : undefined,
    spotUsed: S, spotSource: spot > 0 ? 'caller' : (prov.ivSource || 'CBOE'),
    // Carried, not enforced. Refusing to draw a map because the file has not rolled would be worse
    // than the rung below it, which is the SAME book with an extra day on it; the caller shows the
    // verdict and decides.
    vintage: prov.vintage ?? null,
    // So a caller can see whether it paid for the fetch, and how old the surface it is drawing on is.
    chain: { cached: !!fresh || !!ivBlackout, builtAt: (fresh || ivBlackout) ? cached.at : now.toISOString(),
             ageMin: (fresh || ivBlackout) ? Math.round((now - Date.parse(cached.at)) / 60000) : 0,
             ivBlackout },
  };

  // ── THE VERDICT IS RECORDED, NOT ONLY RENDERED ────────────────────────────
  // Everything above — did it roll, did it hold, does CBOE agree, how much of the book matched —
  // was computed on every call and discarded on every call. Kept now, so the questions that
  // actually matter about this rung have an answer that is not "read the footer at the moment it
  // was wrong". `published` is stamped by the caller that puts a map in front of a reader.
  // SPX's vintage is recorded (it is what says the open interest is yesterday's) but its verdicts stay
  // out of the health log, whose statistics describe the QQQ/SPY book pair the brief is built on.
  if (record && !allListedBook(symbol)) try {
    const hLog = (await kvGetJson(OCC_HEALTH_KEY)) || [];
    const sample = healthSample(out, { symbol, at: nowISO, published: !!published });
    if (sample) await kvSetJson(OCC_HEALTH_KEY, appendHealth(hLog, sample));
  } catch { /* a missing health row costs a data point, never the map */ }

  return out;
}

// The SESSION's date, in New York. Keyed on the UTC date, the close capture — scheduled 22:00Z and
// run by GitHub as late as 01:30Z — landed on the next day: a Friday close became a Saturday row,
// and Monday–Thursday closes were overwritten by the next morning's open run, so no row since
// 18 Sep carried its close overlay.
const NY_SESSION_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });
export const sessionDate = (now = new Date()) => NY_SESSION_DAY.format(new Date(now));

export async function captureGex({ symbols = GEX_SYMBOLS, dry = false, now = new Date(), session = null, compare = true, uwCheck = uwGammaCapture, uwKeep = keepUwGamma } = {}) {
  const date = sessionDate(now);
  const sess = session === 'open' || session === 'close' ? session : sessionFor(now);
  // The one-off P5 fold, idempotent. Guarded: history housekeeping never costs the capture.
  let weekendRowsFolded = null;
  if (!dry) { try { weekendRowsFolded = (await migrateWeekendRows()).folded; } catch { /* retried on the next capture */ } }

  // Live, else the last good print dated and marked stale, else null — never a silent zero.
  const rf = await riskFreeRate({ now });
  const r = rf.rate, rateSource = rf.source;

  const results = [];
  const uwRows = [];
  for (const symbol of symbols) {
    const snap = await snapshotSymbol(symbol, { now });
    // A chain with no open interest is not a chain. Gamma exposure IS open interest weighted by
    // gamma — with every weight at zero the aggregate is zero, the flip is undefined and the walls
    // are wherever the tie-break lands. Writing that row would put a fabricated zero into a series
    // that cannot be rebuilt, so the day is skipped and the reason is reported verbatim.
    if (!snap || snap.spot == null || !snap.ok) {
      // Only ever on a dry run. A repriced row is not a capture: its open interest and implied
      // vols belong to another day, and writing it into the series would put a number in the
      // historical record that was never observed. The panel asks dry; the cron does not.
      const fallback = (dry && snap?.ivOnly && snap.spot > 0)
        ? await repriceStored(symbol, { spot: snap.spot, now, rate: r, divYield: DIV_YIELD[symbol] ?? 0 })
        : null;
      if (fallback) {
        results.push({ symbol, ok: true, mode: 'repriced', wrote: false, session: sess,
          reason: snap.reason, liveIv: snap.oiWtdIv ?? null,
          repricedFrom: fallback.from, capturedAt: fallback.capturedAt, capturedSpot: fallback.capturedSpot,
          contracts: fallback.contracts, expiredSinceCapture: fallback.expired,
          flip: fallback.row.flipLevel, gexUsd: fallback.row.gexUsd,
          row: fallback.row, byStrike: fallback.byStrike, grid: fallback.grid });
        continue;
      }
      results.push({ symbol, ok: false, mode: 'refused',
        reason: snap?.reason || 'no chain',
        // Said plainly rather than left for the reader to infer from a null: the fallback exists,
        // and this is a chain it cannot rescue.
        repriceable: !!snap?.ivOnly,
        contractsSeen: snap?.contractsSeen ?? 0, withOi: snap?.withOi ?? 0,
        failed: snap?.failed || null });
      continue;
    }
    const summary = gexSummary(snap.contracts, {
      S: snap.spot, r: r ?? 0, q: DIV_YIELD[symbol] ?? 0,
      now: now.toISOString(), date, symbol, advUsd: await adv20Usd(symbol),
    });
    summary.rate = r; summary.rateSource = rateSource; summary.rateStatus = rf.status;
    summary.divYield = DIV_YIELD[symbol] ?? 0;
    summary.expiries = snap.expiries.map(e => e.date);
    summary.partial = snap.failed.length > 0;
    summary.ivRejected = snap.ivRejected ?? null;
    // The levels are logged on the daily row too — the series is what the monthly review reads.
    const opts0 = { S: snap.spot, r: r ?? 0, q: DIV_YIELD[symbol] ?? 0, now: now.toISOString() };
    const byStrike0 = walls(snap.contracts, opts0).byStrike;
    const grid0 = gammaGrid(snap.contracts, opts0);
    const atr = await atr14(symbol);
    const levels = levelsOf({ byStrike: byStrike0, grid: grid0, spot: snap.spot, atr: atr?.atr ?? null, callWall: summary.callWall });
    Object.assign(summary, levelsLog(levels, { rate: r, rateStatus: rf.status }));
    summary.atr = atr?.atr ?? null;
    // Each expiry's heaviest strike either side, for the wall-roll read (lib/wallRoll.js).
    summary.expiryPeaks = expiryPeaks(grid0);

    // ── THE SECOND OPINION, TAKEN AT THE SAME MOMENT ──────────────────────────
    // It has to happen HERE and not in a separate pass. Two GEX readings half an hour apart are
    // not a comparison: on 2026-09-09 spot crossed the flip between 14:04 and 14:32 and net GEX
    // went from +$1.08B to −$1.08B, so a comparison run on its own schedule would have reported a
    // catastrophic disagreement about a book that had not changed at all.
    //
    // Guarded so it can never cost the capture. CBOE being down, slow, or reshaped must degrade
    // this to a null on the row — the stored series is the thing that cannot be rebuilt, and no
    // diagnostic is worth risking it.
    summary.crossCheck = compare === false ? null : await crossCheck(symbol, summary, snap.expiries.map(e => e.date), levels);

    // ── UW BUILD STEP 11: UNUSUAL WHALES' BOOK, SCORED AT THE SAME MOMENT (lib/uwGamma.js) ──
    // Scheduled writes only. Its numbers go to their own private key, never onto this row (the
    // series feeds public answers) and never into the job answer: that carries a state word.
    let uwState = null;
    if (!dry && compare !== false && uwCheck) {
      const u = await uwCheck({ symbol, ours: summary, levels, now }).catch(e => ({ symbol, ok: false, reason: String(e?.message || e).slice(0, 60) }));
      uwRows.push(u);
      uwState = u?.ok ? 'scored' : u?.skipped ? 'skipped' : 'failed';
    }

    if (!dry) {
      await kvSetJson(RAW_KEY(symbol, date), {
        symbol, date, asOf: snap.asOf, spot: snap.spot,
        expiries: snap.expiries, failed: snap.failed, contracts: snap.contracts,
      });
      const idx = (await kvGetJson(RAW_INDEX_KEY)) || [];
      const keep = [...new Set([...idx, `${symbol}:${date}`])].sort();
      const cutoff = new Date(now.getTime() - RAW_RETENTION_DAYS * 86400000).toISOString().slice(0, 10);
      const live = keep.filter(k => (k.split(':')[1] || '') >= cutoff);
      for (const k of keep.filter(k => !live.includes(k))) {
        const [s2, d2] = k.split(':');
        await kvSetJson(RAW_KEY(s2, d2), null);
      }
      await kvSetJson(RAW_INDEX_KEY, live);
      const series = (await kvGetJson(SERIES_KEY)) || {};
      const rows = series[symbol] || [];
      const existing = rows.find(r => r?.date === date);
      let row;
      if (sess === 'close' && existing && existing.vintage === 'open') {
        // Overlay only. The canonical pre-open figures are left exactly as they were.
        const close = {};
        for (const k of CLOSE_FIELDS) close[k] = summary[k] ?? null;
        // The walls follow the CLOSE: the raw chain kept for the day is the close's, so a backfilled
        // day and a logged one read the same capture.
        row = { ...existing, close, expiryPeaks: summary.expiryPeaks };
      } else {
        row = { ...summary, vintage: sess, close: existing?.close ?? null };
      }
      series[symbol] = await backfillPeaks(symbol, upsertByDate(rows, row), cutoff);
      await kvSetJson(SERIES_KEY, series);
    }
    results.push({ symbol, ok: true, mode: 'fresh', session: sess, contracts: snap.contracts.length, expiries: snap.expiries.length,
      failed: snap.failed, ivRejected: snap.ivRejected ?? null,
      flip: summary.flipLevel, gexUsd: summary.gexUsd, wrote: !dry,
      crossCheck: summary.crossCheck ?? null,
      uw: uwState,
      // The whole row comes back, because the panel's live recompute renders from this rather than
      // from storage — a "refresh" that returned only two headline numbers and dropped the walls
      // would be a downgrade dressed as an update. byStrike only on a dry run: it is ~140 rows and
      // the scheduled writes have no reader for it.
      row: summary,
      levels,
      byStrike: dry ? byStrike0 : null,
      grid: dry ? grid0 : null });
  }
  if (uwRows.length && uwKeep) { try { await uwKeep(uwRows, { date, session: sess }); } catch { /* a second opinion never costs the capture */ } }
  return { ok: true, date, session: sess, rate: r, rateSource, rateStatus: rf.status, dry, weekendRowsFolded, results };
}

// ── THE WALL HISTORY, FILLED FROM WHAT IS KEPT (13 Oct) ──
// Rows written before expiryPeaks existed get them from that day's raw chain, while it is still
// kept (RAW_RETENTION_DAYS). Bounded per capture so a capture never spends its time on history.
export const PEAKS_BACKFILL_PER_RUN = 12;
export async function backfillPeaks(symbol, rows, cutoff, { getJson = kvGetJson, limit = PEAKS_BACKFILL_PER_RUN } = {}) {
  let n = 0;
  const out = [];
  for (const r of rows) {
    if (n >= limit || !r?.date || r.date < cutoff || Array.isArray(r.expiryPeaks)) { out.push(r); continue; }
    n++;
    try {
      const raw = await getJson(RAW_KEY(symbol, r.date));
      if (!raw?.contracts?.length || raw.spot == null) { out.push({ ...r, expiryPeaks: [] }); continue; }
      const grid = gammaGrid(raw.contracts, { S: raw.spot, r: r.rate ?? 0, q: r.divYield ?? 0, now: raw.asOf });
      out.push({ ...r, expiryPeaks: expiryPeaks(grid) });
    } catch { out.push(r); }
  }
  return out;
}

// The read side. The by-strike profile is rebuilt from the raw chain rather than stored twice —
// it is a view of the same numbers, and storing it would let the two drift apart.
export async function readGex(symbol) {
  const series = (await kvGetJson(SERIES_KEY)) || {};
  // Folded on read too, so the board is right before the next capture writes the fold.
  const rows = foldWeekendRows(series[symbol]).rows;
  const latest = rows.length ? rows[rows.length - 1] : null;
  let byStrike = null, grid = null, levels = null;
  if (latest?.date) {
    const raw = await rawFor(symbol, latest);
    if (raw?.contracts?.length && raw.spot != null) {
      const opts = { S: raw.spot, r: latest.rate ?? 0, q: latest.divYield ?? 0, now: raw.asOf };
      byStrike = walls(raw.contracts, opts).byStrike;
      // Same contracts, the dimension walls() collapses. It answers whether the headline walls are
      // a level several expiries agree on or one expiry's book about to expire.
      grid = gammaGrid(raw.contracts, opts);
      levels = levelsOf({ byStrike, grid, spot: raw.spot, atr: latest.atr ?? null, callWall: latest.callWall });
    }
  }
  return { available: rows.length > 0, symbol, symbols: GEX_SYMBOLS, latest, series: rows.slice(-180), byStrike, grid, levels, days: rows.length };
}
