// lib/putCallTv.js — Cboe's equity put/call ratio, as TradingView carries it (USI:PCCE), pushed in (19 Dec 2026).
//
// WHY PUSHED. Cboe closed its daily statistics to automated clients on 19 Nov 2026 (lib/cboe.js), and
// dvcap does not ask Cboe. TradingView's USI:PCCE ("PUT/CALL RATIO (EQUITIES) - CBOE") is the same
// series, still published daily, but only through Stu's TradingView connector: the keyless scanner
// dvcap reads for other quotes does not carry it. So a scheduled task reads the daily closes through
// the connector and POSTs them to /api/flex-sync?pcce=tv (the journal read key, as the other task doors).
//
// SAME DEFINITION AS BEFORE. Cboe's equity ratio (it includes ETF options; index options are out),
// one value per session, so the Signal Board's put_call row reads it exactly as it read Cboe's own
// file: the latest ratio and its percentile over the last 252 sessions. When the pushes stop, the row's
// as-of date ages and the board's staleness rule (lib/signalBoard.js STALE_SESSIONS) stops its vote.
import { kvConfigured, kvGetJson, kvSetJson } from './kv.js';
import { hasJournalReadKey } from './apiauth.js';
import { computePutCall } from './crossCheck.js';

export const PCCE_KEY = 'dvcap:pcce:v1';
export const PCCE_SOURCE = 'Cboe equity put/call via TradingView (USI:PCCE)';
const KEEP = 400;   // sessions kept: the 252-session rank plus room
const ISO = /^\d{4}-\d{2}-\d{2}$/;

// One pushed row → { date, ratio } or null. A ratio is a positive number in a sane band; TradingView
// carries the odd 0 bar (a session with no print), which is dropped rather than ranked.
export function cleanRow(r) {
  const date = String(r?.date ?? '').slice(0, 10);
  const ratio = Number(r?.ratio);
  if (!ISO.test(date) || !Number.isFinite(ratio) || ratio < 0.1 || ratio > 5) return null;
  return { date, ratio: Math.round(ratio * 1e6) / 1e6 };
}

// Merge pushed rows into the stored ones: a date pushed again takes the new value (TradingView's last
// bar can still be forming when read), sorted, the newest KEEP kept.
export function mergeRows(stored = [], pushed = []) {
  const m = new Map((stored || []).map(r => [r.date, r]));
  let taken = 0, refused = 0;
  for (const raw of pushed || []) { const r = cleanRow(raw); if (r) { m.set(r.date, r); taken++; } else refused++; }
  const rows = [...m.values()].sort((a, b) => a.date.localeCompare(b.date)).slice(-KEEP);
  return { rows, taken, refused };
}

// The block the Signal Board reads, in the shape Cboe's own file gave (lib/crossCheck.js computePutCall).
export function putCallBlock(store) {
  const rows = (store?.rows || []).map(r => ({ date: r.date, equity: r.ratio }));
  const out = computePutCall(rows);
  return out ? { ...out, source: PCCE_SOURCE, tradingview: true, pushed_at: store?.at ?? null } : null;
}

export async function readTvPutCall({ get = kvGetJson, configured = kvConfigured } = {}) {
  if (!configured()) return null;
  return putCallBlock(await get(PCCE_KEY).catch(() => null));
}

// /api/flex-sync?pcce=tv — GET reads back what is stored (counts and dates), POST { rows: [{ date, ratio }] }.
export async function pcceRoute(req, res, { get = kvGetJson, set = kvSetJson, configured = kvConfigured, now = () => new Date() } = {}) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (!hasJournalReadKey(req)) return res.status(401).json({ error: 'not authorised for the put/call door' });
  if (!configured()) return res.status(500).json({ error: 'store not configured' });
  const stored = (await get(PCCE_KEY).catch(() => null)) || { rows: [] };
  const summary = (rows) => ({ sessions: rows.length, from: rows[0]?.date ?? null, to: rows.at(-1)?.date ?? null, last: rows.at(-1)?.ratio ?? null });
  if (req.method === 'GET') return res.status(200).json({ ok: true, ...summary(stored.rows || []), at: stored.at ?? null });
  if (req.method !== 'POST') return res.status(405).json({ error: 'GET or POST only' });
  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { return res.status(400).json({ error: 'the body is not JSON' }); } }
  if (!Array.isArray(body?.rows) || !body.rows.length) return res.status(422).json({ error: 'send { rows: [{ date: "YYYY-MM-DD", ratio }] }' });
  const m = mergeRows(stored.rows, body.rows);
  if (!m.taken) return res.status(422).json({ error: 'no usable rows', refused: m.refused });
  const next = { rows: m.rows, at: now().toISOString(), source: PCCE_SOURCE };
  if (!(await set(PCCE_KEY, next))) return res.status(502).json({ error: 'the store did not take the write' });
  return res.status(200).json({ ok: true, taken: m.taken, refused: m.refused, ...summary(m.rows) });
}
