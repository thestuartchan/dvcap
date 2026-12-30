// lib/performanceStore.js — the book's NAV history and cash flows in Redis, and the panel's payload.
//
// One document (PERF_KEY): { nav: {date: row}, flows: {id: flow}, sections: {nav, cash, transfers, at},
// backfill: {...} }. Every statement read adds its days (api/flex-sync.js, the daily sync); a re-read
// replaces a day and never counts a flow twice (flows are keyed by IBKR's transaction id).
//
// BACKFILL. The saved Flex query covers about 30 days. The rest is read by date range (IBKR's fd/td,
// at most 365 days a request) back to PERF_START, one request per run of the perf-backfill job,
// resumed across runs while IBKR builds the statement. Once the history reaches PERF_START the job
// is a no-op.
//
// PRIVATE: nothing here posts or logs a figure. The routes are gated (lib/apiauth.js), and their
// scheduler-facing answers carry counts and dates only.
import { kvGetJson, kvSetJson, kvSetJsonEx, kvConfigured, CONSOLE_KEY } from './kv.js';
import { fetchStatement, FLEX_WAITS_MS, notAvailable } from './flex.js';
import { attemptsWithin } from './exitLookback.js';
import { parseNavRows, parseCashFlows, parseDividends, parseChangeInNav, chain, maxDrawdown, hasNavSection, hasCashSection, hasTransfersSection, performance, perfSummary } from './performance.js';
import { yahooDailyAdjMap } from './yahoo.js';
import { riskFreeRate } from './gexStore.js';
import HOLIDAYS from '../data/holidays.json' with { type: 'json' };
import { parseMtmRows, hasMtmSection, attributeMonth, SLEEVES } from './sleeves.js';
import { RECORD_START, fromRecord } from './record.js';

export const PERF_KEY = 'dvcap:perf:history:v1';
export const PERF_PENDING_KEY = 'dvcap:perf:backfill:pending:v1';
export const PERF_SPY_KEY = 'dvcap:perf:spyadj:v1';
export const PERF_SPY_TTL_S = 6 * 3600;
export const PERF_START = '2025-12-01';
const PENDING_TTL_S = 15 * 60;
const US_CLOSED = HOLIDAYS?.US?.closed || [];
const KV = { get: kvGetJson, set: kvSetJson, setEx: kvSetJsonEx, on: kvConfigured };
const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

const empty = () => ({ nav: {}, flows: {}, sections: {}, backfill: null, floor: null });
export async function readPerf({ kv = KV } = {}) {
  if (!kv.on()) return empty();
  const d = await kv.get(PERF_KEY).catch(() => null);
  return d && typeof d === 'object' ? { ...empty(), ...d } : empty();
}

// Merge one statement's days and flows into the document. Pure.
export function mergeStatement(doc, xml, { at = new Date().toISOString(), period = null, source = 'daily' } = {}) {
  const out = { ...doc, nav: { ...(doc?.nav || {}) }, flows: { ...(doc?.flows || {}) }, divs: { ...(doc?.divs || {}) }, sections: { ...(doc?.sections || {}) } };
  for (const d of parseDividends(xml)) out.divs[d.id] = d;
  const rows = parseNavRows(xml), flows = parseCashFlows(xml);
  for (const r of rows) out.nav[r.date] = r;
  // A flow re-read is the same id: replaced, never added twice. Within the statement's own period, a
  // flow that has vanished from IBKR's record (a cancelled deposit) goes too.
  if (period?.from && period?.to && hasCashSection(xml)) {
    const ids = new Set(flows.map(f => f.id));
    for (const [id, f] of Object.entries(out.flows)) if (id.startsWith('c:') && f.date >= period.from && f.date <= period.to && !ids.has(id)) delete out.flows[id];
  }
  for (const f of flows) out.flows[f.id] = f;
  // What the latest full read carried: the panel says so when deposits cannot be seen.
  // The same saved query answers the daily read and the backfill, so either tells which sections it has.
  // Two saved queries may feed the document (the daily one and IBKR_FLEX_PERF_QUERY_ID): each query's
  // own sections are kept, and a section counts as present when either query carries it.
  const mine = { nav: hasNavSection(xml), cash: hasCashSection(xml), transfers: hasTransfersSection(xml), changeInNav: /<ChangeInNAV\b/.test(String(xml || '')), at };
  const by = { ...(doc?.sectionsBy || {}), [source]: mine };
  out.sectionsBy = by;
  const all = Object.values(by);
  out.sections = { nav: all.some(x => x.nav), cash: all.some(x => x.cash), transfers: all.some(x => x.transfers), changeInNav: all.some(x => x.changeInNav), at };
  return { doc: out, days: rows.length, flows: flows.length };
}

export async function recordStatement(xml, { kv = KV, period = null, now = new Date(), source = 'daily' } = {}) {
  if (!kv.on() || (!hasNavSection(xml) && !hasCashSection(xml))) return { ok: false, why: kv.on() ? 'no NAV or cash section in the statement' : 'Redis not configured' };
  const doc = await readPerf({ kv });
  const m = mergeStatement(doc, xml, { at: now.toISOString(), period, source });
  await kv.set(PERF_KEY, m.doc);
  return { ok: true, days: m.days, flows: m.flows, stored: Object.keys(m.doc.nav).length };
}

// The next range to read: from PERF_START (or 365 days before the first stored day, whichever is
// later) to the day before the first stored day. Null when the history already reaches PERF_START.
// IBKR'S WINDOW (3 Dec 2026). A Flex date range reaches back 365 days and no further: older days answer
// 1003 "Statement is not available". The first stored day was a day inside the window when it was
// read; a day later the gap before it (PERF_START) fell outside, the backfill asked for it on every
// run, and the month figures behind it never got a turn. Ranges are clipped to the window.
export const IBKR_WINDOW_DAYS = 365;
export const windowStart = (today) => (today ? addDays(today, -IBKR_WINDOW_DAYS) : null);

// A ONE-OFF RE-READ (21 Dec 2026). The saved query gained its Transfers section on 20 Dec: money moved
// between accounts before then was never recorded (a 15 Oct transfer read as a +100% day). The year
// IBKR still holds is read again once, so those transfers land as flows. Bump the tag to re-read again.
export const REREAD_TAG = 'transfers-2026-12-21';
export function nextBackfill(doc, { start = PERF_START, today = null } = {}) {
  const earliest = windowStart(today);
  if (earliest && earliest > start) start = earliest;
  const dates = Object.keys(doc?.nav || {}).sort();
  if (dates.length && today && doc?.reread !== REREAD_TAG) {
    const to = addDays(today, -1), from0 = addDays(today, -IBKR_WINDOW_DAYS + 1);
    return { from: from0 < start ? start : from0, to, reread: true };
  }
  // No history yet: the year to yesterday, so the panel fills before the next daily sync.
  if (!dates.length) {
    if (!today) return null;
    const to = addDays(today, -1), from0 = addDays(to, -364);
    return { from: from0 < start ? start : from0, to };
  }
  const first = dates[0];
  if (first <= start) return null;
  if (doc?.floor && doc.floor >= addDays(first, -1)) return null;   // nothing older exists
  const to = addDays(first, -1), from0 = addDays(to, -364);
  const from = from0 < start ? start : from0;
  return from > to ? null : { from, to };
}

export async function backfillStep({ token, queryId, kv = KV, budgetMs = 40000, fetchImpl, now = new Date() } = {}) {
  if (!kv.on()) return { ok: false, why: 'Redis not configured' };
  const doc = await readPerf({ kv });
  const range = nextBackfill(doc, { today: now.toISOString().slice(0, 10) });
  if (!range) return { ok: true, state: Object.keys(doc.nav).length ? 'complete' : 'waiting for the first statement', days: Object.keys(doc.nav).length };
  let pending = null;
  try { const p = await kv.get(PERF_PENDING_KEY); if (p?.from === range.from && p?.to === range.to) pending = p; } catch { /* fresh */ }
  const opts = { token, queryId, range, pending: pending ? { url: pending.url, referenceCode: pending.referenceCode, at: pending.at } : null,
                 attempts: attemptsWithin(budgetMs, FLEX_WAITS_MS) };
  if (fetchImpl) opts.fetchImpl = fetchImpl;
  let got;
  try { got = await fetchStatement(opts); } catch (e) { return { ok: false, state: 'failed', ...range, why: String(e?.message || e).slice(0, 80) }; }
  try {
    if (got.pending) await kv.setEx(PERF_PENDING_KEY, { ...range, ...got.pending }, PENDING_TTL_S);
    else if (pending) await kv.setEx(PERF_PENDING_KEY, null, 1);
  } catch { /* the next run asks again */ }
  if (!got.ok) {
    // Out of IBKR's reach: the floor moves to the range's end so it is not asked for again.
    // A refused re-read is not asked again (and moves no floor): the history it would refresh stays.
    if (notAvailable(got.error) && range.reread) { await kv.set(PERF_KEY, { ...doc, reread: REREAD_TAG, backfill: { ...range, at: now.toISOString(), unavailable: true } }); return { ok: true, state: 're-read not available at IBKR: skipped', from: range.from, to: range.to }; }
    if (notAvailable(got.error)) { await kv.set(PERF_KEY, { ...doc, floor: range.to, backfill: { ...range, at: now.toISOString(), unavailable: true } }); return { ok: true, state: 'not available at IBKR: skipped', ...range }; }
    return { ok: false, state: got.retryable ? 'pending' : 'failed', ...range, why: got.error ? String(got.error).slice(0, 80) : null };
  }
  const m = mergeStatement(doc, got.xml, { at: now.toISOString(), period: { ...range, backfill: true }, source: 'perf' });
  // A range IBKR answered with no NAV days is before the account existed: the floor moves to its end
  // so the job does not ask for it again.
  m.doc.backfill = { from: range.from, to: range.to, at: now.toISOString(), days: m.days, ...(range.reread ? { reread: true } : {}) };
  if (range.reread) m.doc.reread = REREAD_TAG;
  else if (!m.days) m.doc.floor = range.to;
  await kv.set(PERF_KEY, m.doc);
  return { ok: true, state: range.reread ? 're-read' : 'read', from: range.from, to: range.to, days: m.days, flows: m.flows, stored: Object.keys(m.doc.nav).length };
}

// SPY adjusted closes, two years, cached six hours.
async function spyAdj({ kv = KV, yahoo = yahooDailyAdjMap } = {}) {
  if (kv.on()) { const hit = await kv.get(PERF_SPY_KEY).catch(() => null); if (hit?.adj && Object.keys(hit.adj).length && Date.now() - Date.parse(hit.at) < PERF_SPY_TTL_S * 1000) return hit.adj; }
  const r = await yahoo('SPY', '2y').catch(() => ({ adj: {} }));
  if (kv.on() && Object.keys(r?.adj || {}).length) await kv.set(PERF_SPY_KEY, { adj: r.adj, at: new Date().toISOString() }).catch(() => null);
  return r?.adj || {};
}

// ── SLEEVES (phase 2): IBKR's per-instrument P&L, one calendar month per date-range read ──────────
// { months: { 'YYYY-MM': { at, rows, final } }, noSection: { at } | null }. The current month is read
// again once a day; a past month is final once read three days after it ended (late corrections).
export const PERF_MTM_KEY = 'dvcap:perf:mtm:v1';
export const PERF_MTM_PENDING_KEY = 'dvcap:perf:mtm:pending:v1';
const monthEnd = (m) => { const [y, mo] = m.split('-').map(Number); return new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10); };
const nextMonth = (m) => { const [y, mo] = m.split('-').map(Number); return new Date(Date.UTC(y, mo, 1)).toISOString().slice(0, 7); };
export async function readMtm({ kv = KV } = {}) {
  if (!kv.on()) return { months: {} };
  const d = await kv.get(PERF_MTM_KEY).catch(() => null);
  return d && typeof d === 'object' ? { months: {}, ...d } : { months: {} };
}
// The last US session before `today`: weekends and NYSE closures skipped. Pure.
export function prevTradingDay(today, closed = US_CLOSED) {
  let d = addDays(today, -1);
  for (let i = 0; i < 10; i++) {
    const wd = new Date(`${d}T00:00:00Z`).getUTCDay();
    if (wd !== 0 && wd !== 6 && !closed.includes(d)) return d;
    d = addDays(d, -1);
  }
  return d;
}
// The next month to read, or null. Pure.
// THE CURRENT MONTH ENDS YESTERDAY (5 Dec 2026). A Flex statement never covers today: a range that
// ends today answers 1003 "Statement is not available". The current month was asked for to today on
// every run, failed every run, and as it comes first no earlier month ever got a turn. It now ends at
// the last US session before today, and is skipped when that session is in the month before (the
// first trading day of a month), or after a 1003 earlier the same day (mtm.curSkip).
export const UNAVAILABLE_TRIES = 3;
export function nextMtmMonth(mtm, { start = PERF_START, today, closed = US_CLOSED } = {}) {
  if (!today) return null;
  // The saved query lacks the section: try again once a day, not once a run.
  if (mtm?.noSection?.at && String(mtm.noSection.at).slice(0, 10) >= today) return null;
  const cur = today.slice(0, 7), M = mtm?.months || {};
  const last = prevTradingDay(today, closed);
  if (last >= `${cur}-01` && mtm?.curSkip !== today && (!M[cur] || String(M[cur].at).slice(0, 10) < today)) return { month: cur, from: `${cur}-01`, to: last };
  const earliest = windowStart(today);
  for (let m = start.slice(0, 7); m < cur; m = nextMonth(m)) {
    // A month IBKR once answered 1003 for is asked again, once a day, until it has refused
    // UNAVAILABLE_TRIES times (a single 1003 used to give the month up for good: 20 Dec 2026).
    const e = M[m];
    if (e?.unavailable) {
      // (An entry from before the count, final with no tries, is asked again.)
      if (e.final && e.tries != null) continue;
      if (String(e.at || '').slice(0, 10) >= today) continue;
    } else if (e?.final) continue;
    // A month that starts before IBKR's window cannot be read whole: its figure would be part of a
    // month passed off as the month. Left to the daily chain.
    const from = m === start.slice(0, 7) ? start : `${m}-01`;
    if (earliest && from < earliest) continue;
    return { month: m, from, to: monthEnd(m) };
  }
  return null;
}
// ASK A GIVEN-UP MONTH AGAIN (30 Dec 2026). October 2026 shows no IBKR month figure and no P&L by
// book: a month IBKR refused three times is given up. Once per tag, the months listed lose their
// given-up mark and are asked again (three more tries); a month already read is left alone.
export const MTM_REREAD = { tag: 'recheck-2026-10', months: ['2026-10'] };
export function withMtmReread(doc, reread = MTM_REREAD) {
  if (!doc || doc.rereadTag === reread.tag) return { doc, changed: false };
  const months = { ...(doc.months || {}) };
  for (const m of reread.months) if (months[m]?.unavailable) delete months[m];
  return { doc: { ...doc, months, rereadTag: reread.tag }, changed: true };
}
export async function mtmStep({ token, queryId, kv = KV, budgetMs = 40000, fetchImpl, now = new Date() } = {}) {
  if (!kv.on()) return { ok: false, why: 'Redis not configured' };
  const today = now.toISOString().slice(0, 10);
  let doc = await readMtm({ kv });
  { const rr = withMtmReread(doc); if (rr.changed) { doc = rr.doc; await kv.set(PERF_MTM_KEY, doc); } }
  const want = nextMtmMonth(doc, { today });
  if (!want) return { ok: true, state: doc.noSection ? 'no MTM section in the Flex query' : 'complete', months: Object.keys(doc.months).length };
  const range = { from: want.from, to: want.to };
  let pending = null;
  try { const p = await kv.get(PERF_MTM_PENDING_KEY); if (p?.from === range.from && p?.to === range.to) pending = p; } catch { /* fresh */ }
  const opts = { token, queryId, range, pending: pending ? { url: pending.url, referenceCode: pending.referenceCode, at: pending.at } : null,
                 attempts: attemptsWithin(budgetMs, FLEX_WAITS_MS) };
  if (fetchImpl) opts.fetchImpl = fetchImpl;
  let got;
  try { got = await fetchStatement(opts); } catch (e) { return { ok: false, state: 'failed', month: want.month, why: String(e?.message || e).slice(0, 80) }; }
  try {
    if (got.pending) await kv.setEx(PERF_MTM_PENDING_KEY, { ...range, ...got.pending }, PENDING_TTL_S);
    else if (pending) await kv.setEx(PERF_MTM_PENDING_KEY, null, 1);
  } catch { /* the next run asks again */ }
  if (!got.ok) {
    if (notAvailable(got.error) && want.month < today.slice(0, 7)) {
      const prev = doc.months?.[want.month] || {};
      const tries = (prev.unavailable ? (prev.tries || 1) : 0) + 1;
      const final = tries >= UNAVAILABLE_TRIES;
      await kv.set(PERF_MTM_KEY, { ...doc, months: { ...doc.months, [want.month]: { ...prev, at: now.toISOString(), final, unavailable: true, tries } } });
      return { ok: true, state: final ? 'not available at IBKR: given up' : 'not available at IBKR: asked again tomorrow', month: want.month };
    }
    // The current month answered 1003: not asked again today, so the earlier months get their turn.
    if (notAvailable(got.error)) {
      await kv.set(PERF_MTM_KEY, { ...doc, curSkip: today });
      return { ok: true, state: 'current month not available yet: skipped for today', month: want.month };
    }
    return { ok: false, state: got.retryable ? 'pending' : 'failed', month: want.month, why: got.error ? String(got.error).slice(0, 80) : null };
  }
  // IBKR's own Change in NAV for the month (its TWR and external money) rides on the same read.
  const cin = parseChangeInNav(got.xml);
  if (!hasMtmSection(got.xml) && !cin) {
    await kv.set(PERF_MTM_KEY, { ...doc, noSection: { at: now.toISOString() } });
    return { ok: false, state: 'no MTM or Change in NAV section in the Flex query', month: want.month };
  }
  const rows = hasMtmSection(got.xml) ? parseMtmRows(got.xml) : null;
  const final = want.month < today.slice(0, 7) && today >= new Date(Date.parse(`${monthEnd(want.month)}T00:00:00Z`) + 3 * 864e5).toISOString().slice(0, 10);
  const out = { ...doc, noSection: null, months: { ...doc.months, [want.month]: { at: now.toISOString(), to: want.to, rows, cin, final } } };
  await kv.set(PERF_MTM_KEY, out);
  // The same read's daily NAV, deposits and dividends go into the history too (with a separate
  // performance query, the daily sync no longer carries cash).
  try { await recordStatement(got.xml, { kv, period: range, now, source: 'perf' }); } catch { /* the sleeves are stored */ }
  return { ok: true, state: 'read', month: want.month, instruments: rows ? rows.length : null, ibkrTwr: cin?.twr != null, final };
}

// The monthly table, checked against IBKR month by month, with its sleeve columns. Pure.
// IBKR'S MONTH WINS. Where a month's statement carried Change in NAV, its TWR is the month's figure
// (it accounts for every deposit and transfer, as PortfolioAnalyst does) and the daily chain is kept
// beside it. Days in that month that jumped >20% with no recorded flow — money arriving, read as
// return — are re-set so the month chains to IBKR's figure; the curve, drawdown, volatility, the year
// and since-start are then built on the corrected days.
const r4 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 1e4) / 1e4);
// The last day a stored month's IBKR figure covers: the read's own range end, or (a read stored
// before the range was kept) the session before the read. A final month covers itself whole.
export function coveredTo(month, stored) {
  if (!stored) return null;
  if (stored.final) return monthEnd(month);
  if (stored.to) return stored.to;
  const at = String(stored.at || '').slice(0, 10);
  return at ? (prevTradingDay(at) < monthEnd(month) ? prevTradingDay(at) : monthEnd(month)) : null;
}
export function attachSleeves(p, { nav = [], mtm = { months: {} }, rows = [] } = {}) {
  if (!p?.ok) return p;
  const N = nav.filter(Boolean).slice().sort((a, b) => a.date.localeCompare(b.date));
  const suspect = new Set(p.quality?.suspectDays || []);
  const months = p.months.map(row => {
    const stored = mtm.months?.[row.month];
    let out = { ...row };
    const twr = stored?.cin?.twr;
    if (twr != null) {
      // IBKR'S FIGURE RUNS TO ITS READ, NOT TO TODAY (20 Dec 2026). The open month is read to the
      // session before the read; days after it (a read missed, the token down) chain on from the
      // daily NAV, or the month shows a figure days old as if it were today's.
      const to = coveredTo(row.month, stored);
      const after = (p.daily || []).filter(d => d.date.startsWith(row.month) && to && d.date > to && d.r != null);
      const val = after.length ? (1 + twr) * (1 + chain(after.map(d => d.r))) - 1 : twr;
      out = { ...out, dailyBook: row.book, book: r4(val), bookSource: 'IBKR', ibkrTo: to, chainedAfter: after.length, excess: row.spy == null ? null : r4(val - row.spy),
              flows: row.flows || stored.cin.flows || 0, ibkrFlows: stored.cin.flows };
    }
    if (stored?.rows) {
      const before = N.filter(d => d.date < `${row.month}-01`).at(-1) || N[0];
      const end = N.filter(d => d.date.startsWith(row.month)).at(-1);
      const a = attributeMonth({ mtm: stored.rows, rows, navStart: before?.total ?? null, navEnd: end?.total ?? null, flows: out.flows || 0 });
      out = { ...out, sleeves: a.sleeves, residual: a.residual, pnl: a.total, unmatched: a.unmatched, sleevesAt: stored.at, sleevesFinal: !!stored.final };
    }
    return out;
  });
  // Re-chain the days of every month IBKR covered.
  const daily = (p.daily || []).map(d => ({ ...d }));
  for (const m of months) {
    if (m.bookSource !== 'IBKR') continue;
    const inM = daily.filter(d => d.date.startsWith(m.month));
    const bad = inM.filter(d => suspect.has(d.date));
    if (!bad.length) continue;
    const c = chain(inM.filter(d => !suspect.has(d.date)).map(d => d.r));
    const fix = Math.pow((1 + m.book) / (1 + c), 1 / bad.length) - 1;
    for (const d of bad) { d.r = fix; d.rechained = true; }
  }
  const yr = (p.month?.month || '').slice(0, 4);
  const ytd = { book: r4(chain(months.filter(m => m.month.startsWith(yr)).map(m => m.book))), spy: p.ytd?.spy ?? null };
  const inception = { ...p.inception, book: r4(chain(months.map(m => m.book))) };
  let g = 1, gs = 1, pk = 1;
  const curve = daily.map(d => { if (d.r != null) g *= 1 + d.r; if (d.spy != null) gs *= 1 + d.spy; pk = Math.max(pk, g); return { date: d.date, book: r4(g - 1), spy: r4(gs - 1), dd: r4(g / pk - 1) }; });
  const rs = daily.map(d => d.r).filter(x => x != null);
  const sd = rs.length > 1 ? Math.sqrt(rs.reduce((a, x) => a + (x - rs.reduce((s, y) => s + y, 0) / rs.length) ** 2, 0) / (rs.length - 1)) : null;
  const rfd = p.risk?.rf != null ? p.risk.rf / 252 : 0;
  const risk = { ...p.risk, maxDrawdown: r4(maxDrawdown(rs)), vol: sd == null ? null : r4(sd * Math.sqrt(252)),
                 sharpe: sd ? Math.round(((rs.reduce((a, x) => a + x, 0) / rs.length - rfd) / sd) * Math.sqrt(252) * 100) / 100 : null };
  const ibkrMonths = months.filter(m => m.bookSource === 'IBKR').length;
  return { ...p, months, month: months.at(-1) || p.month, ytd, inception, curve, risk, daily, sleeveList: SLEEVES,
           quality: { ...p.quality, ibkrMonths, rechained: daily.filter(d => d.rechained).length,
                      mtmMonths: Object.values(mtm.months || {}).filter(x => x?.rows).length, mtmSection: mtm.noSection ? false : (Object.values(mtm.months || {}).some(x => x?.rows) ? true : null) } };
}

// ── THE MONTH AUDIT (20 Dec 2026) ──
// Three ways to the same month, side by side: the daily chain, IBKR's own return (Change in NAV),
// and the month's NAV and recorded flows taken whole (Modified Dietz, flows at mid-month). When they
// disagree, the cause is almost always money in or out on the wrong day or not recorded at all, and
// the biggest day says which. Percentages and dates only: no amount leaves this function.
const pctOf = (x, base) => (x == null || !base ? null : r4(x / base));
export function monthAudit(p, { nav = [], mtm = { months: {} }, shownOf = null, flows: flowList = [] } = {}) {
  if (!p?.ok) return [];
  const N = nav.filter(Boolean).slice().sort((a, b) => a.date.localeCompare(b.date));
  const navOn = new Map(N.map(d => [d.date, d.total]));
  const prevOf = (date) => N.filter(d => d.date < date).at(-1)?.total ?? null;
  const ws = windowStart(N.at(-1)?.date || null);
  const outside = (month) => !!ws && `${month}-01` < ws;
  return (p.months || []).map(m => {
    const start = N.filter(d => d.date < `${m.month}-01`).at(-1)?.total ?? N[0]?.total ?? null;
    const end = N.filter(d => d.date.startsWith(m.month)).at(-1)?.total ?? null;
    const flows = m.flows || 0;
    const dietz = start != null && end != null && start + flows / 2 > 0 ? r4((end - start - flows) / (start + flows / 2)) : null;
    const cin = mtm.months?.[m.month]?.cin || null;
    const days = (p.daily || []).filter(d => d.date.startsWith(m.month) && d.r != null);
    const daily = r4(days.reduce((g, d) => g * (1 + d.r), 1) - 1);
    const big = days.slice().sort((a, b) => Math.abs(b.r) - Math.abs(a.r)).slice(0, 3).map(d => {
      const prev = prevOf(d.date), cur = navOn.get(d.date);
      return { date: d.date, r: r4(d.r), navMove: prev && cur != null ? r4(cur / prev - 1) : null, flow: pctOf(d.flow, prev) };
    });
    const flags = [];
    if (dietz != null && daily != null && Math.abs(daily - dietz) > 0.02) flags.push('daily chain and month NAV disagree: money in or out on the wrong day, or a NAV day missing');
    // IBKR's month-to-date money in/out can read 0 while its own return accounts for a deposit: when
    // the three returns agree (within half a point), the recorded flows are right and nothing is said.
    const agree = cin?.twr != null && daily != null && dietz != null && Math.abs(cin.twr - daily) <= 0.005 && Math.abs(cin.twr - dietz) <= 0.005;
    if (cin?.flows != null && start && !agree && Math.abs((cin.flows - flows) / start) > 0.01) flags.push('IBKR counts different money in or out than the recorded flows');
    if (cin == null && big[0] && Math.abs(big[0].r) > 0.2 && !big[0].flow) flags.push('a >20% day with no recorded flow and no IBKR month figure yet');
    // Small flows leave little room between a time-weighted and a money-weighted month: a wide gap
    // then means IBKR's figure covers a different stretch (a stale read) or different money.
    if (cin?.twr != null && dietz != null && start && Math.abs(flows / start) < 0.1 && Math.abs(cin.twr - dietz) > 0.03) flags.push("IBKR's figure and the month's NAV disagree: the IBKR read covers fewer days, or other money");
    const st = mtm.months?.[m.month];
    return { month: m.month, shown: shownOf?.get(m.month) ?? m.book, daily, ibkrTo: cin ? coveredTo(m.month, st) : null, ibkrRead: st?.unavailable ? `not available (${st.tries || 1} tr${(st.tries || 1) === 1 ? 'y' : 'ies'})` : cin ? 'read' : outside(m.month) ? 'before IBKR\'s window' : 'not read yet', ibkr: cin?.twr != null ? r4(cin.twr) : null, dietz,
      flowsRecorded: pctOf(flows, start), flowsIbkr: cin?.flows != null ? pctOf(cin.flows, start) : null, biggestDays: big, flags,
      // A flagged month lists its recorded flows: date, kind and size as a share of the month's
      // opening NAV. Never an amount.
      ...(flags.length ? { flowList: (flowList || []).filter(f => String(f.date || '').startsWith(m.month)).map(f => ({ date: f.date, kind: f.kind || (String(f.id || '').startsWith('t:') ? 'transfer' : 'deposit/withdrawal'), pct: pctOf(f.amount, start) })) } : {}) };
  });
}

export async function performancePayload({ kv = KV, yahoo = yahooDailyAdjMap, rf = riskFreeRate, now = new Date() } = {}) {
  const doc = await readPerf({ kv });
  // THE RECORD STARTS 1 JUN 2026 (lib/record.js): the dormant months before it stay stored, not counted.
  const rec = fromRecord(Object.values(doc.nav || {}).filter(Boolean), Object.values(doc.flows || {}).sort((a, b) => a.date.localeCompare(b.date)));
  const { nav, flows } = rec;
  const [adj, r] = await Promise.all([spyAdj({ kv, yahoo }), Promise.resolve().then(() => rf()).catch(() => null)]);
  const p0 = performance({ nav, flows, spyAdj: adj, rf: r?.rate ?? null, today: now.toISOString().slice(0, 10), sections: doc.sections || {}, holidays: US_CLOSED });
  const [mtm, consoleDoc] = await Promise.all([readMtm({ kv }), kv.on() ? kv.get(CONSOLE_KEY).catch(() => null) : null]);
  const p = attachSleeves(p0, { nav, mtm, rows: Array.isArray(consoleDoc?.rows) ? consoleDoc.rows : [] });
  const shownOf = new Map((p.months || []).map(m => [m.month, m.book]));
  const first = p.daily?.find(d => d.r != null)?.date || null;
  return { ...p, ...(p.inception && first ? { inception: { ...p.inception, from: first } } : {}), audit: monthAudit(p0, { nav, mtm, shownOf, flows }), backfill: doc.backfill || null, rfSource: r?.source || null, start: PERF_START, recordStart: RECORD_START, recordBase: rec.base };
}

export async function performanceSummary(opts = {}) {
  return perfSummary(await performancePayload(opts));
}
