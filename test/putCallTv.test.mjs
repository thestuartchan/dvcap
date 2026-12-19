// test/putCallTv.test.mjs — Cboe's equity put/call via TradingView (USI:PCCE), pushed in (19 Dec 2026).
// Made-up ratios only.
import { cleanRow, mergeRows, putCallBlock, pcceRoute, PCCE_KEY, PCCE_SOURCE } from '../lib/putCallTv.js';
import { buildSignalBoard } from '../lib/signalBoard.js';
import { fetchBoardInputs } from '../lib/signalBoardFeed.js';
let pass = 0, fail = 0;
const eq = (n, g, w) => { const ok = JSON.stringify(g) === JSON.stringify(w); console.log(`${ok ? '✅' : '❌'} ${n}` + (ok ? '' : `  got ${JSON.stringify(g)} want ${JSON.stringify(w)}`)); ok ? pass++ : fail++; };

// ── rows ──
eq('a clean row', cleanRow({ date: '2026-12-18', ratio: '0.5824312' }), { date: '2026-12-18', ratio: 0.582431 });
eq('a 0 bar, a bad date and a wild value are dropped', [cleanRow({ date: '2026-12-18', ratio: 0 }), cleanRow({ date: '18/12/2026', ratio: 0.6 }), cleanRow({ date: '2026-12-18', ratio: 9 })], [null, null, null]);
const m = mergeRows([{ date: '2026-12-17', ratio: 0.6 }, { date: '2026-12-18', ratio: 0.7 }], [{ date: '2026-12-18', ratio: 0.58 }, { date: '2026-12-16', ratio: 0.8 }, { date: 'x', ratio: 1 }]);
eq('merge: a date pushed again takes the new value, sorted, refused counted', [m.rows.map(r => `${r.date}:${r.ratio}`), m.taken, m.refused], [['2026-12-16:0.8', '2026-12-17:0.6', '2026-12-18:0.58'], 2, 1]);

// ── the block the board reads, in Cboe's file shape ──
const days = (n) => { const out = []; let t = Date.parse('2026-12-18T12:00:00Z'); while (out.length < n) { const d = new Date(t); if (d.getUTCDay() % 6) out.unshift(d.toISOString().slice(0, 10)); t -= 864e5; } return out; };
const hist = days(260).map((date, i) => ({ date, ratio: 0.5 + (i % 50) / 100 }));
hist[hist.length - 1].ratio = 1.2;   // the highest of the year
const blk = putCallBlock({ rows: hist, at: '2026-12-18T23:00:00Z' });
eq('block: last date, last ratio, a 100th percentile over 252 sessions, labelled', [blk.as_of, blk.sessions.at(-1).equity, blk.equity_pct_rank_1y, blk.rank_sample_sessions, blk.tradingview, blk.source], ['2026-12-18', 1.2, 100, 252, true, PCCE_SOURCE]);
eq('no rows, no block', putCallBlock({ rows: [] }), null);

// ── the board row votes again ──
{
  const b = buildSignalBoard({ putCall: blk }, { today: '2026-12-18' });
  const r = b.rows.find(x => x.id === 'put_call');
  eq('row: a value, risk-off at the top of its year, votes, says where it came from', [r.value, r.state, r.vote !== false, /USI:PCCE/.test(r.text), r.label], [100, 'off', true, true, 'Equity put/call (Cboe, via TradingView)']);
  const b2 = buildSignalBoard({ putCall: blk }, { today: '2026-12-29' });
  const r2 = b2.rows.find(x => x.id === 'put_call');
  eq('pushes stop → the row goes stale and stops voting', [r2.vote, /stale/.test((r2.flags || []).join(' '))], [false, true]);
  const b3 = buildSignalBoard({}, { today: '2026-12-18' });
  eq('nothing pushed → not available, no vote', [b3.rows.find(x => x.id === 'put_call').text, b3.rows.find(x => x.id === 'put_call').vote], ['not available: Cboe walled', false]);
}

// ── the feed reads the pushed copy, never Cboe's file ──
{
  const quiet = async () => [];
  const base = { yahooMap: async () => ({}), yahooBarsDaily: quiet, yahooAdj: async () => ({}), squeeze: async () => ({ ok: false, rows: [] }), state: async () => ({ series: {} }), narrative: async () => ({ series: [] }), earnings: async () => ({}), xcCache: { get: async () => { throw new Error('Cboe file cache must not be read'); } } };
  const withTv = await fetchBoardInputs({ ...base, tvPutCall: async () => blk });
  eq('feed: the TradingView block lands as the put/call series, no error', [withTv.series.putCall?.as_of, withTv.errors.some(e => /put\/call/i.test(e.series))], ['2026-12-18', false]);
  const none = await fetchBoardInputs({ ...base, tvPutCall: async () => null });
  eq('feed: nothing pushed → an error that says how to fill it', [none.series.putCall, (none.errors.find(e => /put\/call/i.test(e.series)) || {}).error?.includes('pcce=tv')], [null, true]);
}

// ── the door ──
{
  process.env.JOURNAL_READ_KEY = 'k'.repeat(24);
  const store = new Map();
  const io = { get: async k => store.get(k) ?? null, set: async (k, v) => { store.set(k, v); return true; }, configured: () => true, now: () => new Date('2026-12-18T23:00:00Z') };
  const call = async (req) => { const out = {}; const res = { setHeader() {}, status(c) { out.code = c; return this; }, json(b) { out.body = b; return this; } }; await pcceRoute(req, res, io); return out; };
  const key = { 'x-journal-key': 'k'.repeat(24) };
  eq('no key, no entry', (await call({ method: 'POST', headers: {}, body: { rows: [{ date: '2026-12-18', ratio: 0.6 }] } })).code, 401);
  const post = await call({ method: 'POST', headers: key, body: JSON.stringify({ rows: [{ date: '2026-12-17', ratio: 0.7 }, { date: '2026-12-18', ratio: 0.58 }, { date: '2026-12-19', ratio: 0 }] }) });
  eq('POST: taken, refused, stored without expiry', [post.code, post.body.taken, post.body.refused, post.body.sessions, store.get(PCCE_KEY)?.rows?.length], [200, 2, 1, 2, 2]);
  const get = await call({ method: 'GET', headers: key });
  eq('GET reads back counts and dates', [get.body.sessions, get.body.from, get.body.to, get.body.last], [2, '2026-12-17', '2026-12-18', 0.58]);
  eq('an empty push is refused', (await call({ method: 'POST', headers: key, body: { rows: [] } })).code, 422);
}

console.log(fail ? `\n❌ ${fail} FAILED (${pass} passed)` : `\n✅ ALL ${pass} PASSED`);
if (fail) process.exit(1);
