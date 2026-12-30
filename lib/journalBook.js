// lib/journalBook.js — the trade journal's Redis side (lib/tradeJournal.js decides; this reads and
// writes). Server only. Private: every key here holds Stu's trades, P&L or words.
//
// KEYS (all under dvcap:tradejournal:, apart from the journal inbox's dvcap:journal:* keys):
//   fills:v1:<YYYY-MM>    {tradeId: Flex order}        every order of every statement read, by trade date
//   entries:v1:<YYYY-MM>  {id: entry}                  stored entries by CLOSE month: Flex round trips
//                                                      the console never held, and the imported history
//   notes:v1              {id: {lesson, tags, copy, from, notCopy, at}}   Stu's fields, never rebuilt over
//   rulesets:v1           {id: {date, name, note}}     moved from the artifact's rules/*
//   rulehits:v1           {rowId: [{date, deskId, ruleId, kind, state, text}]}   from the 16:20 check
//   today:v1              {date, at, trades}           the same-day report's orders, for provisional entries
//   meta:v1               {cutover, imported, built}
//
// WHY MONTH DOCUMENTS and not one key per entry (the brief's journal:<tradeId>): a month is read in
// one request and a year in twelve; a key per trade would mean a scan or an index for every page
// load. The entry id is still the key inside its month.
//
// THE CONSOLE'S CLOSED ROWS ARE NOT STORED: they are read from the console on every get_journal, so a
// correction there (a fill, a plan link) shows at once. Notes are kept by entry id apart from the
// entries, so a rebuild never touches what Stu wrote.
import { kvGetJson, kvSetJson, kvSetJsonEx, kvConfigured, CONSOLE_KEY } from './kv.js';
import { normalizeRows } from './rowRepairs.js';
import { derivePosition, applyRolls } from './positions.js';
import { PLANS_KEY } from './plans.js';
import { DESK_RULES_KEY } from './deskRules.js';
import { DAY_SLEEVE_KEY } from './daySleeve.js';
import { readDoc } from './docStore.js';
import { USD_PER } from './dayTradeJournal.js';
import { deskPlanOf, roundTripsFromFlex, dayEntriesOf, assemble, filterEntries, summaryOf, monthsBetween, entriesFromArtifact, notesFromMarks,
         validateNote, validateRuleSet, JOURNAL_FROM, KINDS } from './tradeJournal.js';

export const TJ = 'dvcap:tradejournal';
export const FILLS_KEY = (m) => `${TJ}:fills:v1:${m}`;
export const ENTRIES_KEY = (m) => `${TJ}:entries:v1:${m}`;
export const NOTES_KEY = `${TJ}:notes:v1`;
export const RULESETS_KEY = `${TJ}:rulesets:v1`;
export const RULEHITS_KEY = `${TJ}:rulehits:v1`;
export const TODAY_KEY = `${TJ}:today:v1`;
export const META_KEY = `${TJ}:meta:v1`;
export const TODAY_TTL_S = 36 * 3600;
export const RULEHITS_KEEP_DAYS = 400;

const defaultKv = { get: kvGetJson, set: kvSetJson, setEx: kvSetJsonEx, on: kvConfigured };
const monthOf = (d) => String(d || '').slice(0, 7);
const nyToday = (now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(now);
const addDay = (d, n) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

// ── FILLS ────────────────────────────────────────────────────────────────────────────────────
// Every order of a statement (lib/flexTrades.js parseTrades), merged by tradeId into its month.
export async function recordFills(orders = [], { kv = defaultKv } = {}) {
  const byMonth = new Map();
  for (const o of orders) if (o?.tradeId && o.date) byMonth.set(monthOf(o.date), [...(byMonth.get(monthOf(o.date)) || []), o]);
  let added = 0;
  for (const [m, os] of byMonth) {
    const doc = (await kv.get(FILLS_KEY(m)).catch(() => null)) || {};
    for (const o of os) { if (!doc[o.tradeId]) added++; doc[o.tradeId] = o; }
    await kv.set(FILLS_KEY(m), doc);
  }
  return { months: [...byMonth.keys()].sort(), added };
}
async function readFills(months, kv) {
  const docs = await Promise.all(months.map(m => kv.get(FILLS_KEY(m)).catch(() => null)));
  return docs.flatMap(d => Object.values(d || {}));
}

// ── THE NIGHTLY BUILD ────────────────────────────────────────────────────────────────────────
// After a statement is read: its orders are kept, then every round trip the console never held is
// rebuilt from all kept orders since the cutover and written into its close month. `positions` are
// the statement's open positions (as of `asOf`, the statement's last day), which every contract's
// walk starts from. Entries the import wrote (source 'artifact') are never touched.
export async function buildFromStatement({ orders = [], positions = [], asOf, kv = defaultKv, fx = USD_PER } = {}) {
  if (!kv.on()) return { ok: false, why: 'Redis not configured' };
  const rec = await recordFills(orders, { kv });
  const meta = (await kv.get(META_KEY).catch(() => null)) || {};
  const since = meta.cutover ? addDay(meta.cutover, 1) : JOURNAL_FROM;
  const months = monthsBetween(monthOf(addDay(since, -10)) + '-01', asOf || nyToday());
  const fills = (await readFills(months, kv)).filter(f => !asOf || f.date <= asOf);
  const entries = dayEntriesOf(roundTripsFromFlex(fills, positions, { since, fx })).filter(e => e.closeDate >= since);
  const byMonth = new Map();
  for (const e of entries) byMonth.set(monthOf(e.closeDate), [...(byMonth.get(monthOf(e.closeDate)) || []), e]);
  // Every month the walk covered is rewritten for its flex entries, so a round trip a later statement
  // re-cut (a fill that arrived late) replaces the old one instead of sitting beside it.
  const touched = [...new Set([...months.filter(m => m >= monthOf(since)), ...byMonth.keys()])];
  for (const m of touched) {
    const doc = (await kv.get(ENTRIES_KEY(m)).catch(() => null)) || {};
    const keep = Object.fromEntries(Object.entries(doc).filter(([, e]) => e?.source !== 'flex'));
    for (const e of byMonth.get(m) || []) keep[e.id] = e;
    await kv.set(ENTRIES_KEY(m), keep);
  }
  await kv.set(META_KEY, { ...meta, built: { at: new Date().toISOString(), asOf: asOf || null, fills: fills.length, entries: entries.length, since } });
  return { ok: true, fillsAdded: rec.added, entries: entries.length, months: touched.length };
}

// The same-day report's orders, for today's provisional entries (replaced by tomorrow's statement:
// the ids are the same, order id and contract).
export async function keepTodayOrders(trades = [], { today, at, kv = defaultKv } = {}) {
  if (!kv.on()) return false;
  return !!(await kv.setEx(TODAY_KEY, { date: today, at, trades }, TODAY_TTL_S));
}

// ── RULE HITS (the 16:20 close check) ──────────────────────────────────────────────────────────
// checks: lib/deskRules.js runChecks' answer. A rule hit or due on a position with a console row is
// kept against that row, once per rule per day.
export async function recordRuleHits(checks, { kv = defaultKv } = {}) {
  if (!kv.on() || !checks?.positions) return { ok: false };
  const doc = (await kv.get(RULEHITS_KEY).catch(() => null)) || {};
  const day = checks.today;
  const cutoff = addDay(day, -RULEHITS_KEEP_DAYS);
  let added = 0;
  for (const p of checks.positions) {
    if (!p.dvcapId) continue;
    for (const r of p.rules || []) {
      if (r.state !== 'hit' && r.state !== 'due') continue;
      const list = doc[p.dvcapId] || [];
      if (list.some(h => h.date === day && h.ruleId === r.id)) continue;
      list.push({ date: day, deskId: p.deskId, ruleId: r.id, kind: r.kind, state: r.state, text: String(r.text || '').slice(0, 140) });
      doc[p.dvcapId] = list; added++;
    }
  }
  for (const k of Object.keys(doc)) { doc[k] = doc[k].filter(h => h.date >= cutoff); if (!doc[k].length) delete doc[k]; }
  if (added) await kv.set(RULEHITS_KEY, doc);
  return { ok: true, added };
}

// ── READ ─────────────────────────────────────────────────────────────────────────────────────
// get_journal: every entry closed in [from, to], assembled (lib/tradeJournal.js assemble), filtered
// and summarised. The summary is computed here, server-side, so the page and anything else that
// reads the journal share one set of maths.
// ── THE DESK'S RULES, KEPT PAST THE CLOSE ──
// The Desk mirror drops a card once its position closes, so each save is also kept here by console
// row (dvcapId), the last rules seen for it, for the journal to read as that trade's plan.
export const DESK_PLANS_KEY = 'dvcap:tradejournal:deskplans:v1';   // {dvcapId: {deskId, rules, at}}
const DESK_PLAN_DAYS = 400;
export function mergeDeskPlans(kept = {}, mirror = null, now = new Date()) {
  const out = { ...(kept || {}) };
  const at = mirror?.at || now.toISOString();
  for (const p of [...(mirror?.positions || []), ...(mirror?.closed || [])]) if (p?.dvcapId && Array.isArray(p.rules) && p.rules.length) out[p.dvcapId] = { deskId: p.deskId, name: p.name || p.deskId, rules: p.rules, at };
  const cut = new Date(now.getTime() - DESK_PLAN_DAYS * 864e5).toISOString();
  for (const [k, v] of Object.entries(out)) if (String(v?.at || '') < cut) delete out[k];
  return out;
}
function deskPlansFrom(kept, mirror) {
  const merged = mergeDeskPlans(kept || {}, mirror);
  return Object.fromEntries(Object.entries(merged).map(([id, v]) => [id, deskPlanOf(v, v.at)]).filter(([, p]) => p));
}
export async function rememberDeskPlans(mirror, { kv = defaultKv, now = new Date() } = {}) {
  const kept = await kv.get(DESK_PLANS_KEY).catch(() => null);
  return kv.set(DESK_PLANS_KEY, mergeDeskPlans(kept || {}, mirror, now));
}

export async function readTradeJournal({ from = null, to = null, kind = null, scope = 'all', instrument = null, market = null, side = null, kv = defaultKv, now = new Date(), fx = USD_PER, withEntries = true } = {}) {
  if (!kv.on()) return { ok: false, why: 'Redis not configured' };
  const today = nyToday(now);
  const t = to || today, f = from || addDay(t, -30);
  const months = monthsBetween(f, t);
  const [entryDocs, consoleDoc, plansDoc, notes, rulesDoc, hits, todayDoc, sb, meta, deskNow, deskKept, sleeveDoc] = await Promise.all([
    Promise.all(months.map(m => kv.get(ENTRIES_KEY(m)).catch(() => null))),
    kv.get(CONSOLE_KEY).catch(() => null), kv.get(PLANS_KEY).catch(() => null), kv.get(NOTES_KEY).catch(() => null),
    kv.get(RULESETS_KEY).catch(() => null), kv.get(RULEHITS_KEY).catch(() => null), kv.get(TODAY_KEY).catch(() => null),
    readDoc('signalBoard', { kv: { configured: kv.on, get: kv.get } }).catch(() => null), kv.get(META_KEY).catch(() => null),
    kv.get(DESK_RULES_KEY).catch(() => null), kv.get(DESK_PLANS_KEY).catch(() => null), kv.get(DAY_SLEEVE_KEY).catch(() => null),
  ]);
  const stored = entryDocs.flatMap(d => Object.values(d || {}));
  const rows = applyRolls(normalizeRows(Array.isArray(consoleDoc?.rows) ? consoleDoc.rows : []).rows
    .map(r => ({ ...r, derived: derivePosition(r.fills || [], { multiplier: r.multiplier, side: r.side }) })));
  const provisional = todayDoc?.date === today && t >= today
    ? dayEntriesOf(roundTripsFromFlex(todayDoc.trades || [], [], { since: today, fx, startFlat: true })) : [];
  const ruleSets = Object.entries(rulesDoc || {}).map(([id, r]) => ({ id, ...r }));
  const snapshots = Array.isArray(sb?.doc?.rows) ? sb.doc.rows : [];
  const all = assemble({ stored, rows, provisional, plans: plansDoc?.plans || {}, notes: notes || {}, ruleSets, hits: hits || {}, snapshots, fx, today, cutover: meta?.cutover || null,
    deskPlans: deskPlansFrom(deskKept, deskNow), sleeves: Array.isArray(sleeveDoc?.sleeves) ? sleeveDoc.sleeves : [] });
  const entries = filterEntries(all, { from: f, to: t, kind, scope, instrument, market, side });
  return {
    ok: true, from: f, to: t, kind: kind || 'all', scope, instrument: instrument || 'all', count: entries.length,
    summary: summaryOf(entries, ruleSets, { today }),
    ruleSets: ruleSets.sort((a, b) => a.date.localeCompare(b.date)),
    ...(withEntries ? { entries } : {}),
    cutover: meta?.cutover || null,
    note: 'Entries closed in [from, to] by New York close date. Stored: Flex round trips the console never held (day trades) and the Day Trading Journal history imported up to the cutover; read live: every closed console row (swings, holds, hedges, spreads with their partial exits). provisional: today\'s round trips from IBKR\'s same-day report, replaced by tomorrow\'s statement. r = pnlUsd ÷ risk (rBasis says where the risk came from). Private: never post any of it anywhere public.',
  };
}

// The entry ids of positions closed today, for get_positions (journalId): console rows whose last
// fill is today, and today's provisional round trips.
export async function closedTodayIds({ kv = defaultKv, now = new Date() } = {}) {
  const j = await readTradeJournal({ from: nyToday(now), to: nyToday(now), kv, now });
  return j.ok ? j.entries.map(e => ({ journalId: e.id, anchor: e.anchor, rowId: e.rowId || null, symbol: e.symbol, kind: e.kind, provisional: !!e.provisional })) : [];
}

// ── WRITES (Stu's fields only) ─────────────────────────────────────────────────────────────────
export async function putNote(args, { kv = defaultKv, now = new Date() } = {}) {
  const v = validateNote(args);
  if (v.error) return { ok: false, why: v.error };
  if (!kv.on()) return { ok: false, why: 'Redis not configured' };
  const doc = (await kv.get(NOTES_KEY).catch(() => null)) || {};
  const { id, ...fields } = v.note;
  doc[id] = { ...(doc[id] || {}), ...fields, at: now.toISOString() };
  if (!(await kv.set(NOTES_KEY, doc))) return { ok: false, why: 'note store unavailable' };
  return { ok: true, id, note: doc[id] };
}
export async function putRuleSet(args, { kv = defaultKv } = {}) {
  const v = validateRuleSet(args);
  if (v.error) return { ok: false, why: v.error };
  if (!kv.on()) return { ok: false, why: 'Redis not configured' };
  const doc = (await kv.get(RULESETS_KEY).catch(() => null)) || {};
  if (v.del) { if (!doc[v.del]) return { ok: false, why: `no rule set ${v.del}` }; delete doc[v.del]; }
  else { const { id, ...rs } = v.ruleSet; doc[id] = rs; }
  if (!(await kv.set(RULESETS_KEY, doc))) return { ok: false, why: 'rule set store unavailable' };
  return { ok: true, ...(v.del ? { deleted: v.del } : { id: v.ruleSet.id }), count: Object.keys(doc).length };
}

// ── THE ONE-OFF IMPORT (the Day Trading Journal artifact's database) ─────────────────────────────
// weeks, marks, rules as the artifact stores them. Entries closed up to `cutover` are written as
// source 'artifact' with their own ids (any copy mark still points at them); marks become notes
// (an existing note's lesson and tags are kept); rule sets are merged by id. Idempotent: running it
// again rewrites the same entries. Answers counts and each month's net, to check against the page.
export async function importArtifact({ weeks = [], marks = {}, rules = {}, cutover }, { kv = defaultKv, now = new Date() } = {}) {
  if (!kv.on()) return { ok: false, why: 'Redis not configured' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(cutover || ''))) return { ok: false, why: 'cutover (YYYY-MM-DD) is required: the last close date the artifact covers' };
  const entries = entriesFromArtifact(weeks, { until: cutover });
  const byMonth = new Map();
  for (const e of entries) byMonth.set(monthOf(e.closeDate), [...(byMonth.get(monthOf(e.closeDate)) || []), e]);
  for (const [m, es] of byMonth) {
    const doc = (await kv.get(ENTRIES_KEY(m)).catch(() => null)) || {};
    const keep = Object.fromEntries(Object.entries(doc).filter(([, e]) => e?.source !== 'artifact'));
    for (const e of es) keep[e.id] = e;
    await kv.set(ENTRIES_KEY(m), keep);
  }
  const noteDoc = (await kv.get(NOTES_KEY).catch(() => null)) || {};
  const fromMarks = notesFromMarks(marks);
  for (const [id, n] of Object.entries(fromMarks)) noteDoc[id] = { ...n, ...(noteDoc[id]?.lesson ? { lesson: noteDoc[id].lesson } : {}), ...(noteDoc[id]?.tags ? { tags: noteDoc[id].tags } : {}) };
  await kv.set(NOTES_KEY, noteDoc);
  const ruleDoc = (await kv.get(RULESETS_KEY).catch(() => null)) || {};
  for (const [id, r] of Object.entries(rules || {})) {
    if (r && /^\d{4}-\d{2}-\d{2}$/.test(String(r.date || '')) && r.name) ruleDoc[String(id).slice(0, 40)] = { date: r.date, name: String(r.name).slice(0, 80), note: String(r.note || '').slice(0, 600) };
  }
  await kv.set(RULESETS_KEY, ruleDoc);
  const meta = (await kv.get(META_KEY).catch(() => null)) || {};
  const monthly = Object.fromEntries([...byMonth.entries()].sort(([a], [b]) => a.localeCompare(b))
    .map(([m, es]) => [m, { n: es.length, netUsd: Math.round(es.reduce((a, e) => a + (e.pnlUsd || 0), 0) * 100) / 100 }]));
  await kv.set(META_KEY, { ...meta, cutover, imported: { at: now.toISOString(), entries: entries.length, notes: Object.keys(fromMarks).length, ruleSets: Object.keys(rules || {}).length, monthly } });
  return { ok: true, cutover, entries: entries.length, notes: Object.keys(fromMarks).length, ruleSets: Object.keys(ruleDoc).length, monthly };
}

export { KINDS };

// ── BACKFILL: a ranged statement read, kept and built (put_journal_rebuild) ─────────────────────
// The Flex query with IBKR's date override (as the weekly journal sync reads it); its open positions
// are as of the range's last day, which is what the walk needs. At most 92 days per read.
export async function backfillFromFlex({ from, to }, { kv = defaultKv, fetchStatement, parseTrades, flexEnv, isoDate } = {}) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(from || '')) || !/^\d{4}-\d{2}-\d{2}$/.test(String(to || ''))) return { ok: false, why: 'from and to are required, as YYYY-MM-DD' };
  const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 864e5;
  if (!(days >= 0) || days > 92) return { ok: false, why: 'from on or before to, at most 92 days' };
  const { token, queryId } = flexEnv();
  if (!token || !queryId) return { ok: false, why: 'IBKR_FLEX_TOKEN / IBKR_FLEX_QUERY_ID not set' };
  const got = await fetchStatement({ token, queryId, range: { from, to } });
  if (!got.ok) return { ok: false, why: got.retryable ? 'IBKR is still building the statement: ask again in a minute' : `the statement could not be read: ${String(got.error).slice(0, 80)}` };
  const orders = parseTrades(got.xml);
  const b = await buildFromStatement({ orders, positions: got.statement?.positions || [], asOf: isoDate(got.statement?.toDate) || to, kv });
  return { ...b, read: orders.length, from, to };
}
