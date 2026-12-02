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
import { fetchStatement, FLEX_WAITS_MS } from './flex.js';
import { attemptsWithin } from './exitLookback.js';
import { parseNavRows, parseCashFlows, parseDividends, hasNavSection, hasCashSection, hasTransfersSection, performance, perfSummary } from './performance.js';
import { yahooDailyAdjMap } from './yahoo.js';
import { riskFreeRate } from './gexStore.js';
import HOLIDAYS from '../data/holidays.json' with { type: 'json' };
import { parseMtmRows, hasMtmSection, attributeMonth, SLEEVES } from './sleeves.js';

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
export function mergeStatement(doc, xml, { at = new Date().toISOString(), period = null } = {}) {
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
  if (!period?.backfill) out.sections = { nav: hasNavSection(xml), cash: hasCashSection(xml), transfers: hasTransfersSection(xml), at };
  return { doc: out, days: rows.length, flows: flows.length };
}

export async function recordStatement(xml, { kv = KV, period = null, now = new Date() } = {}) {
  if (!kv.on() || !hasNavSection(xml)) return { ok: false, why: kv.on() ? 'no NAV section in the statement' : 'Redis not configured' };
  const doc = await readPerf({ kv });
  const m = mergeStatement(doc, xml, { at: now.toISOString(), period });
  await kv.set(PERF_KEY, m.doc);
  return { ok: true, days: m.days, flows: m.flows, stored: Object.keys(m.doc.nav).length };
}

// The next range to read: from PERF_START (or 365 days before the first stored day, whichever is
// later) to the day before the first stored day. Null when the history already reaches PERF_START.
export function nextBackfill(doc, { start = PERF_START, today = null } = {}) {
  const dates = Object.keys(doc?.nav || {}).sort();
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
  if (!got.ok) return { ok: false, state: got.retryable ? 'pending' : 'failed', ...range, why: got.error ? String(got.error).slice(0, 80) : null };
  const m = mergeStatement(doc, got.xml, { at: now.toISOString(), period: { ...range, backfill: true } });
  // A range IBKR answered with no NAV days is before the account existed: the floor moves to its end
  // so the job does not ask for it again.
  m.doc.backfill = { ...range, at: now.toISOString(), days: m.days };
  if (!m.days) m.doc.floor = range.to;
  await kv.set(PERF_KEY, m.doc);
  return { ok: true, state: 'read', ...range, days: m.days, flows: m.flows, stored: Object.keys(m.doc.nav).length };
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
// The next month to read, or null. Pure.
export function nextMtmMonth(mtm, { start = PERF_START, today } = {}) {
  if (!today) return null;
  // The saved query lacks the section: try again once a day, not once a run.
  if (mtm?.noSection?.at && String(mtm.noSection.at).slice(0, 10) >= today) return null;
  const cur = today.slice(0, 7), M = mtm?.months || {};
  if (!M[cur] || String(M[cur].at).slice(0, 10) < today) return { month: cur, from: `${cur}-01`, to: today };
  for (let m = start.slice(0, 7); m < cur; m = nextMonth(m)) {
    if (M[m]?.final) continue;
    const to = monthEnd(m);
    return { month: m, from: m === start.slice(0, 7) ? start : `${m}-01`, to };
  }
  return null;
}
export async function mtmStep({ token, queryId, kv = KV, budgetMs = 40000, fetchImpl, now = new Date() } = {}) {
  if (!kv.on()) return { ok: false, why: 'Redis not configured' };
  const today = now.toISOString().slice(0, 10);
  const doc = await readMtm({ kv });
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
  if (!got.ok) return { ok: false, state: got.retryable ? 'pending' : 'failed', month: want.month, why: got.error ? String(got.error).slice(0, 80) : null };
  if (!hasMtmSection(got.xml)) {
    await kv.set(PERF_MTM_KEY, { ...doc, noSection: { at: now.toISOString() } });
    return { ok: false, state: 'no MTM section in the Flex query', month: want.month };
  }
  const rows = parseMtmRows(got.xml);
  const final = want.month < today.slice(0, 7) && today >= new Date(Date.parse(`${monthEnd(want.month)}T00:00:00Z`) + 3 * 864e5).toISOString().slice(0, 10);
  const out = { ...doc, noSection: null, months: { ...doc.months, [want.month]: { at: now.toISOString(), rows, final } } };
  await kv.set(PERF_MTM_KEY, out);
  return { ok: true, state: 'read', month: want.month, instruments: rows.length, final };
}

// The monthly table's sleeve columns. Pure: the table, the NAV series, the stored months, the rows.
export function attachSleeves(p, { nav = [], mtm = { months: {} }, rows = [] } = {}) {
  if (!p?.ok) return p;
  const N = nav.filter(Boolean).slice().sort((a, b) => a.date.localeCompare(b.date));
  const months = p.months.map(row => {
    const stored = mtm.months?.[row.month];
    if (!stored?.rows) return row;
    const before = N.filter(d => d.date < `${row.month}-01`).at(-1) || N[0];
    const end = N.filter(d => d.date.startsWith(row.month)).at(-1);
    const a = attributeMonth({ mtm: stored.rows, rows, navStart: before?.total ?? null, navEnd: end?.total ?? null, flows: row.flows || 0 });
    return { ...row, sleeves: a.sleeves, residual: a.residual, pnl: a.total, unmatched: a.unmatched, sleevesAt: stored.at, sleevesFinal: !!stored.final };
  });
  return { ...p, months, month: months.at(-1) || p.month, sleeveList: SLEEVES,
           quality: { ...p.quality, mtmMonths: Object.keys(mtm.months || {}).length, mtmSection: mtm.noSection ? false : (Object.keys(mtm.months || {}).length ? true : null) } };
}

export async function performancePayload({ kv = KV, yahoo = yahooDailyAdjMap, rf = riskFreeRate, now = new Date() } = {}) {
  const doc = await readPerf({ kv });
  const nav = Object.values(doc.nav || {}).filter(Boolean).sort((a, b) => a.date.localeCompare(b.date));
  const flows = Object.values(doc.flows || {}).sort((a, b) => a.date.localeCompare(b.date));
  const [adj, r] = await Promise.all([spyAdj({ kv, yahoo }), Promise.resolve().then(() => rf()).catch(() => null)]);
  const p0 = performance({ nav, flows, spyAdj: adj, rf: r?.rate ?? null, today: now.toISOString().slice(0, 10), sections: doc.sections || {}, holidays: US_CLOSED });
  const [mtm, consoleDoc] = await Promise.all([readMtm({ kv }), kv.on() ? kv.get(CONSOLE_KEY).catch(() => null) : null]);
  const p = attachSleeves(p0, { nav, mtm, rows: Array.isArray(consoleDoc?.rows) ? consoleDoc.rows : [] });
  return { ...p, backfill: doc.backfill || null, rfSource: r?.source || null, start: PERF_START };
}

export async function performanceSummary(opts = {}) {
  return perfSummary(await performancePayload(opts));
}
