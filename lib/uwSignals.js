// lib/uwSignals.js — Unusual Whales readings for the Signal Board (2 Dec 2026).
//
// WHY. Cboe walled its data on 19 Nov 2026, so the board's put/call row went blank. Stu (2 Dec 2026):
// UW data may be used in the Signal Board, kept on his private pages and posted to his locked Discord
// channels, never to shared or community channels, the repo, logs or public routes.
//
// WHAT. Two rows, both `source: 'uw'`, `audience: 'private'`, `vote: false` until tested:
//   uw_spy_pc  SPY put/call volume vs its own 30-day average, from GET /api/market/sector-etfs
//              (all exchanges). Value = today's P/C ÷ 30-day P/C − 1, in %.
//   uw_tide    Market Tide net premium, calls − puts, at the last point of the session, and its change
//              over 5 sessions once the history holds them (GET /api/market/market-tide).
//
// HISTORY. One row per session in Redis (UW_SIGNALS_HISTORY_KEY), written by the end-of-day job, so a
// one-year percentile can be built. Thresholds wait for UW_MIN_SESSIONS (120); then the quartiles and a
// QQQ 1/3/5-day backtest like the other rows, before either row may vote. Never committed to the repo.
//
// WHERE IT GOES. Only callers that ask (lib/signalBoardFeed.js signalBoardPayload({ uw: true })): the
// token-gated connector, and Discord only through lib/privateRows.js, which drops these rows for any
// webhook not on the private allowlist. The public /api/indicators?board=1 never fetches them.
//
// KEY. UW_API_KEY via lib/uw.js uwGet; it is a header there, never in a URL, a log line or an answer.
// Errors carry the status only.
import { uwGet, uwConfigured, tideSummary } from './uw.js';
import { kvGetJson, kvSetJsonEx, kvConfigured } from './kv.js';

export const UW_SIGNALS_CACHE_KEY = 'dvcap:uw:signals:live:v1';
export const UW_SIGNALS_CACHE_TTL_S = 10 * 60;                 // ≤ 10 minutes during the session
export const UW_SIGNALS_HISTORY_KEY = 'dvcap:uw:signals:history:v1';
export const UW_SIGNALS_HISTORY_TTL_S = 3 * 366 * 86400;
export const UW_HISTORY_MAX = 400;
export const UW_MIN_SESSIONS = 120;
export const UW_SOURCE = 'Unusual Whales, all exchanges';

const num = (v) => { const n = typeof v === 'string' ? parseFloat(v) : v; return Number.isFinite(n) ? n : null; };
const rowsOf = (a) => (Array.isArray(a) ? a : Array.isArray(a?.data) ? a.data : Array.isArray(a?.result) ? a.result : null);
const r2 = (v) => (v == null ? null : Math.round(v * 100) / 100);
const r1 = (v) => (v == null ? null : Math.round(v * 10) / 10);
const ratio = (a, b) => (a != null && b != null && b > 0 ? a / b : null);
const sgnPct = (v) => (v == null ? '—' : `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(Math.round(v))}%`);
export const usdM = (v) => (v == null ? '—' : `${v < 0 ? '−' : '+'}$${Math.abs(v) >= 1e9 ? (Math.abs(v) / 1e9).toFixed(2) + 'bn' : Math.round(Math.abs(v) / 1e6) + 'M'}`);

// The SPY row of /api/market/sector-etfs → { pc, pc30, pc7, premPc, value, date }.
export function spyPutCall(answer, { ticker = 'SPY' } = {}) {
  const row = (rowsOf(answer) || []).find(r => String(r?.ticker || '').toUpperCase() === ticker);
  if (!row) return null;
  const pc = ratio(num(row.put_volume), num(row.call_volume));
  const pc30 = ratio(num(row.avg_30_day_put_volume ?? row.avg30_put_volume), num(row.avg_30_day_call_volume ?? row.avg30_call_volume));
  const pc7 = ratio(num(row.avg_7_day_put_volume), num(row.avg_7_day_call_volume));
  const premPc = ratio(num(row.put_premium), num(row.call_premium));
  if (pc == null) return null;
  return { ticker, pc: r2(pc), pc30: r2(pc30), pc7: r2(pc7), premPc: r2(premPc),
           value: pc30 ? r1((pc / pc30 - 1) * 100) : null, prevDate: row.prev_date || null };
}

// Percentile of `v` in `xs` (0–100), or null under UW_MIN_SESSIONS readings.
export function pctOf(xs = [], v, { min = UW_MIN_SESSIONS } = {}) {
  const a = xs.filter(x => x != null && Number.isFinite(x));
  if (v == null || a.length < min) return null;
  return Math.round((a.filter(x => x <= v).length / a.length) * 100);
}

// The readings → the two board rows. `history`: [{ date, spyPc, spyPcVs30, premPc, tideNet }], oldest first.
export function uwRows(live, history = [], { today = null } = {}) {
  const H = Array.isArray(history) ? history.filter(h => h?.date && (!today || h.date < today)) : [];
  const base = { vote: false, state: null, thresholds: null, flip: null, flags: [], roc: null, roc_label: '', source: 'uw', audience: 'private' };
  const s = live?.spy || null;
  const p1y = s ? pctOf(H.slice(-252).map(h => h.spyPcVs30), s.value) : null;
  const pcRow = {
    ...base, dim: 'dealers', id: 'uw_spy_pc', label: 'SPY put/call vs 30-day (UW)',
    value: s?.value ?? null, as_of: live?.date ?? null,
    benchmark: `today's SPY put/call volume ÷ its 30-day average − 1; not voting until ${UW_MIN_SESSIONS} sessions of history set its quartiles (${H.length} so far)`,
    pct_1y: p1y, sessions: H.length,
    text: s ? `SPY put/call ${s.pc.toFixed(2)} vs 30-day ${s.pc30 != null ? s.pc30.toFixed(2) : '—'} (${sgnPct(s.value)}); premium P/C ${s.premPc != null ? s.premPc.toFixed(2) : '—'}${p1y != null ? ` · ${p1y}th pct, 1y` : ''} · ${UW_SOURCE}`
      : `no SPY put/call from Unusual Whales${live?.error ? ` (${live.error})` : ''}`,
  };
  const t = live?.tide || null;
  const back5 = H.length >= 5 ? H[H.length - 5]?.tideNet : null;
  const ch5 = t && back5 != null ? t.net - back5 : null;
  const tideRow = {
    ...base, dim: 'dealers', id: 'uw_tide', label: 'Market Tide net premium (UW)',
    value: t ? Math.round(t.net) : null, roc: ch5 == null ? null : Math.round(ch5), roc_label: ch5 == null ? '' : '5-session change, $',
    as_of: t?.date ?? live?.date ?? null,
    benchmark: 'Market Tide: net call premium − net put premium at the last point of the session; not voting until tested',
    text: t ? `Market Tide calls − puts ${usdM(t.net)} (net call ${usdM(t.netCall)}, net put ${usdM(t.netPut)})${ch5 != null ? `; ${usdM(ch5)} vs 5 sessions back` : ''} · Unusual Whales`
      : `no Market Tide from Unusual Whales${live?.error ? ` (${live.error})` : ''}`,
  };
  return [pcRow, tideRow];
}

// One live read, both endpoints. Errors are the status only (lib/uw.js throws "UW 4xx").
export async function readUwSignals({ get = (p, o) => uwGet(p, o), now = new Date() } = {}) {
  // The status only ("UW 429"), never the message: an answer carrying a banned word (lib/gexFeed.js
  // FEED_BANNED) is refused whole by the connector, and nothing about the request may leave.
  const errs = [];
  const errOf = (e) => { const m = /^UW \d{3}$/.exec(String(e?.message || '')); errs.push(m ? m[0] : 'no answer'); return null; };
  const [sec, tide] = await Promise.all([
    get('/api/market/sector-etfs').catch(errOf),
    get('/api/market/market-tide', { query: { interval_5m: true } }).catch(errOf),
  ]);
  const spy = sec ? spyPutCall(sec) : null;
  const ts = tide ? tideSummary(tide) : null;
  return { at: now.toISOString(), date: ts?.date || null, spy, tide: ts ? { date: ts.date, net: ts.net, netCall: ts.netCall, netPut: ts.netPut } : null,
           error: errs.length ? errs.join('; ') : null };
}

// Cached live read (≤ 10 min). Returns null when UW is not configured.
export async function uwSignalsLive({ now = new Date(), read = readUwSignals, kv = { get: kvGetJson, set: kvSetJsonEx, on: kvConfigured } } = {}) {
  if (!uwConfigured()) return null;
  if (kv.on()) {
    const hit = await kv.get(UW_SIGNALS_CACHE_KEY).catch(() => null);
    if (hit?.at && now.getTime() - Date.parse(hit.at) < UW_SIGNALS_CACHE_TTL_S * 1000) return hit;
  }
  const live = await read({ now });
  if (kv.on() && (live.spy || live.tide)) await kv.set(UW_SIGNALS_CACHE_KEY, live, UW_SIGNALS_CACHE_TTL_S).catch(() => null);
  return live;
}

export async function uwHistory({ kv = { get: kvGetJson, on: kvConfigured } } = {}) {
  if (!kv.on()) return [];
  const h = await kv.get(UW_SIGNALS_HISTORY_KEY).catch(() => null);
  return Array.isArray(h?.rows) ? h.rows : [];
}

// The end-of-day row: one per date, replaced on a re-run. Pure.
export function addHistoryRow(rows = [], live) {
  const date = live?.date || live?.tide?.date;
  if (!date || !(live.spy || live.tide)) return { rows, added: false };
  const row = { date, spyPc: live.spy?.pc ?? null, spyPc30: live.spy?.pc30 ?? null, spyPcVs30: live.spy?.value ?? null,
                premPc: live.spy?.premPc ?? null, tideNet: live.tide?.net != null ? Math.round(live.tide.net) : null };
  const out = [...rows.filter(r => r.date !== date), row].sort((a, b) => a.date.localeCompare(b.date)).slice(-UW_HISTORY_MAX);
  return { rows: out, added: true };
}

// Called by the end-of-day job (gated). A fresh read, not the cache, so the row is the close.
export async function snapshotUwSignals({ now = new Date(), read = readUwSignals, kv = { get: kvGetJson, set: kvSetJsonEx, on: kvConfigured } } = {}) {
  if (!uwConfigured()) return { ok: false, why: 'UW_API_KEY unset' };
  if (!kv.on()) return { ok: false, why: 'Redis not configured' };
  const live = await read({ now });
  const prev = await uwHistory({ kv });
  const { rows, added } = addHistoryRow(prev, live);
  if (!added) return { ok: false, why: live.error ? `no reading (${live.error})` : 'no reading' };
  await kv.set(UW_SIGNALS_HISTORY_KEY, { rows }, UW_SIGNALS_HISTORY_TTL_S);
  // Counts only: this answer can reach a scheduler log.
  return { ok: true, sessions: rows.length, date: live.date };
}
