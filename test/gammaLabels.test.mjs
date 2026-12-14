// test/gammaLabels.test.mjs — the 14 Dec labels brief, on the 14 Dec boards (test/fixtures/gamma-board-2026-12-14.json):
// a today-only call wall says so, the rate says how old it is, an empty cross-check says why, and the
// full-session 1σ is named apart from the rest-of-today one. Labels only: every level is the one the
// board already picked.
import FIX from './fixtures/gamma-board-2026-12-14.json' with { type: 'json' };
import { gexFeedPayload, feedLeaks, scopeAt, callWallExToday, crossCheckState, riskFreeLabel } from '../lib/gexFeed.js';
import { levelsFromPayload } from '../lib/gammaMcp.js';
import { CBOE_WALLED_REASON } from '../lib/cboe.js';
let pass = 0, fail = 0;
const eq = (n, g, w) => { const a = JSON.stringify(g), b = JSON.stringify(w);
  if (a === b) { pass++; console.log(`✅ ${n}`); } else { fail++; console.log(`❌ ${n}  got ${a} want ${b}`); } };
const ok = (n, c) => eq(n, !!c, true);

// The board the feed would have held: the served heatmap cells as the grid, each expiry's peaks and
// ATM vol (years back out of the served 1σ: move = spot × iv × √years), and the cross-check the
// walled recompute attaches (lib/gexStore.js: Cboe walled → ok false, unavailable).
const TODAY = '2026-12-14';
function boardOf(f) {
  const cells = f.strikes.flatMap(s => Object.entries(s.by_expiry).map(([expiry, v]) => ({ expiry, strike: s.strike, netGexUsd: v })));
  const m = new Map();
  for (const c of cells) m.set(c.strike, (m.get(c.strike) || 0) + c.netGexUsd);
  return {
    row: { symbol: f.ticker, spot: f.spot, asOf: f.as_of_utc, callWall: f.call_wall.strike,
           rate: f.risk_free_as_served.rate, rateSource: f.risk_free_as_served.source, rateStatus: 'live' },
    byStrike: [...m.entries()].sort((a, b) => a[0] - b[0]).map(([strike, netGexUsd]) => ({ strike, netGexUsd })),
    grid: { cells, expiries: f.expiries.map(e => ({ expiry: e.date, peakCallStrike: e.peak_call, peakPutStrike: e.peak_put })) },
    atmIv: f.expiries.map(e => ({ expiry: e.date, iv: e.atm_iv_pct / 100, years: (e.move_1sd / (f.spot * e.atm_iv_pct / 100)) ** 2 })),
    crossCheck: { source: 'cboe', ok: false, unavailable: true, reason: `unavailable — ${CBOE_WALLED_REASON}` },
  };
}
const feed = (t) => gexFeedPayload(t, boardOf(FIX[t]), { mode: 'live_recompute', asOf: FIX[t].as_of_utc, today: TODAY });
const spy = feed('SPY'), qqq = feed('QQQ');

// ── 1. THE CALL WALL'S SCOPE ──
{
  eq('the walls are the ones the board served (labels only, no level moved)', [spy.call_wall.strike, qqq.call_wall.strike], [711, 650]);
  eq('…with the same gamma', [spy.call_wall.gamma, qqq.call_wall.gamma], [FIX.SPY.call_wall.gamma, FIX.QQQ.call_wall.gamma]);
  eq('SPY 711: peaks in 0 of 8, 83% of its positive gamma in today\'s cell — today_only',
     [spy.call_wall.peak_expiries, spy.call_wall.of, spy.call_wall.scope, spy.call_wall.today_share_pct], [0, 8, 'today_only', 82.7]);
  eq('QQQ 650: peaks in 3 of 8 but today holds 72% — today_only',
     [qqq.call_wall.peak_expiries, qqq.call_wall.scope, qqq.call_wall.today_share_pct], [3, 'today_only', 72.1]);
  eq('without today, SPY\'s wall is 716 (Dec 15\'s node), not 711', spy.call_wall_ex_today, { strike: 716, gamma: 152802202, peak_expiries: 1, of: 7 });
  eq('…and QQQ\'s is 660', [qqq.call_wall_ex_today.strike, qqq.call_wall_ex_today.gamma], [660, 170547870]);
  ok('…neither ex-today wall is the today-only one', spy.call_wall_ex_today.strike !== 711 && qqq.call_wall_ex_today.strike !== 650);
  eq('no put support on either board: no scope added', ['scope' in spy.put_support, 'scope' in qqq.put_support], [false, false]);
}
{
  // The brief's case, by itself: positive only in the 0DTE cell, negative in the monthly.
  const grid = { cells: [
    { expiry: TODAY, strike: 711, netGexUsd: 110e6 }, { expiry: '2026-12-18', strike: 711, netGexUsd: -459e6 },
    { expiry: TODAY, strike: 716, netGexUsd: 5e6 }, { expiry: '2026-12-18', strike: 716, netGexUsd: 40e6 },
  ], expiries: [{ expiry: TODAY }, { expiry: '2026-12-18' }] };
  eq('0DTE-only positive, monthly negative → today_only', scopeAt(grid.cells, 711, TODAY), { scope: 'today_only', today_share_pct: 100 });
  eq('…a strike carried by the monthly → carry', scopeAt(grid.cells, 716, TODAY).scope, 'carry');
  eq('…the ex-today wall skips it', callWallExToday(grid, { spot: 710, day: TODAY })?.strike, 716);
  const only = { cells: grid.cells.filter(c => c.strike === 711), expiries: grid.expiries };
  eq('…and is null when nothing above spot is positive without today', callWallExToday(only, { spot: 710, day: TODAY }), null);
  eq('no expiry today: carry', scopeAt(grid.cells, 711, '2026-12-15').scope, 'carry');
  const sup = gexFeedPayload('SPY', { row: { spot: 720, asOf: '2026-12-14T14:39:00Z' }, grid,
    byStrike: [{ strike: 711, netGexUsd: 300e6 }, { strike: 716, netGexUsd: 45e6 }],
    levels: { support: { strike: 711, netGexUsd: 300e6, expiry: TODAY, peaks: 1, of: 2 } } }, { today: TODAY });
  ok('put support carries a scope when it exists', sup.put_support.strike == null || typeof sup.put_support.scope === 'string');
}

// ── 2. THE RATE'S LABEL ──
{
  eq('the 10 Dec print on Mon 14 Dec: lagged by one, not "live"', [spy.risk_free.status, spy.risk_free.age_bdays, FIX.SPY.risk_free_as_served.status], ['lagged', 1, 'live']);
  ok('…with the usual-lag note', /posts a business day late/.test(spy.risk_free.note));
  eq('…Friday\'s print would be live', riskFreeLabel({ rate: 0.0425, source: 'DTB3 2026-12-11', status: 'live', boardDate: TODAY }).status, 'live');
  eq('…Tuesday\'s is three behind Friday: still lagged', [riskFreeLabel({ rate: 0.0425, source: 'DTB3 2026-12-08', status: 'live', boardDate: TODAY }).status,
     riskFreeLabel({ rate: 0.0425, source: 'DTB3 2026-12-08', status: 'live', boardDate: TODAY }).age_bdays], ['lagged', 3]);
  eq('…and the Friday before that is stale', riskFreeLabel({ rate: 0.0425, source: 'DTB3 2026-12-04', status: 'live', boardDate: TODAY }).status, 'stale');
  eq('a holiday is not a business day: Thanksgiving Friday\'s print on Monday 30 Nov is live',
     riskFreeLabel({ rate: 0.0422, source: 'DTB3 2026-11-27', status: 'live', boardDate: '2026-11-30' }).status, 'live');
}

// ── 3. THE CROSS-CHECK SAYS WHY ──
{
  eq('both boards: unavailable, with the reason', [spy.cross_check.status, qqq.cross_check.status], ['unavailable', 'unavailable']);
  eq('…the reason is the wall, without the "unavailable —" prefix', spy.cross_check.reason, CBOE_WALLED_REASON);
  eq('…and the rows stay empty as before', [spy.cross_check.agrees, spy.cross_check.disagrees], [[], []]);
  eq('a failed fetch is an error', crossCheckState({ ok: false, reason: 'CBOE HTTP 500' }, 'settled'), { status: 'error', reason: 'CBOE HTTP 500' });
  eq('no cross-check on the board: not run in this mode', crossCheckState(null, 'live_recompute').status, 'not_run_in_mode');
  eq('an answer is ok, with the count', crossCheckState({ ok: true, agree: 3, scored: 4, checks: [] }, 'settled'), { status: 'ok', reason: '3 of 4 scored checks agree' });
}

// ── LOWER PRIORITY: A FULL SESSION'S 1σ ──
{
  eq('today\'s expiry 1σ is the rest of today, as served', qqq.expiries[0].move_1sd, 5.34);
  eq('session_1sd: a full session at today\'s ATM vol (648.42 × 30.7% × √(1/252))',
     [qqq.session_1sd.move, qqq.session_1sd.atm_iv_pct, qqq.session_1sd.expiry], [+(648.42 * 0.307 / Math.sqrt(252)).toFixed(2), 30.7, TODAY]);
  ok('…bigger than the rest-of-today figure', qqq.session_1sd.move > qqq.expiries[0].move_1sd);
  ok('the basis is said', /rest of today/.test(qqq.move_1sd_basis));
}

// ── THE DASHBOARD ROWS CARRY IT ──
{
  const wall = levelsFromPayload('SPY', spy).find(l => l.key === 'wall');
  eq('dashboard wall row: scope, peaks, ex-today strike', [wall.strike, wall.scope, wall.peak_expiries, wall.ex_today_strike], [711, 'today_only', 0, 716]);
  const em = levelsFromPayload('QQQ', qqq).find(l => l.key === 'em_hi');
  eq('dashboard ±1σ rows carry session_1sd beside move_1sd', [em.move_1sd, em.session_1sd], [5.34, qqq.session_1sd.move]);
  eq('the feed scan stays clean', [feedLeaks(JSON.stringify(spy)), feedLeaks(JSON.stringify(qqq))], [[], []]);
}
console.log(`${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
