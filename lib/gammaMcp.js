// lib/gammaMcp.js — the gamma board as a read-only MCP connector, for the Market Read dashboard.
//
// POST /api/mcp/<token> (vercel.json rewrites it onto api/gex.js ?mcp=). claude.ai custom
// connectors offer "No sign in", so the path token is the protection — its own secret
// (MCP_CONNECTOR_TOKEN), separate from the gamma feed's, so either can be rotated alone.
//
// WHAT IT CAN REACH. Two gamma tools, both built from the same board the gamma feed serves (feedBoard in
// api/gex.js → gexFeedPayload in lib/gexFeed.js), called in-process, so the numbers are the feed's; and
// get_signal_board, the same answer /api/indicators?board=1 serves (lib/signalBoardFeed.js), market data only.
// This module sees a board and a ticker and nothing else: no route here reads the book, the journal
// inbox or the manual-entry store, and the answers are checked for the feed's banned words before
// they leave.
//
// STATELESS. Every request stands alone (no Mcp-Session-Id, no server-sent stream): serverless
// invocations share no memory, and the three methods a connector needs — initialize, tools/list,
// tools/call — need none.
import { createHash, timingSafeEqual } from 'node:crypto';
import { gexFeedPayload, feedLeaks, nyToday, FEED_TICKERS } from './gexFeed.js';
import HOLIDAYS from '../data/holidays.json' with { type: 'json' };

// The tickers the connector serves. One list; a ticker added here must also be one the feed serves.
export const CONNECTOR_TICKERS = Object.freeze(['SPY', 'QQQ', 'SPX'].filter(t => FEED_TICKERS.includes(t)));
// What `tickers` means when it is not given — still SPY and QQQ, so every caller that never asked for
// SPX gets exactly the answer it always got. SPX is opt-in.
export const DEFAULT_TICKERS = Object.freeze(['SPY', 'QQQ'].filter(t => FEED_TICKERS.includes(t)));
export const DEFAULT_BAND_PCT = 3.5;
export const BAND_PCT_MIN = 0.5, BAND_PCT_MAX = 20;
export const MCP_RATE_PER_MIN = 30;               // per IP
export const MCP_TOKEN_MIN = 32;
export const MCP_TOKEN_ENV = 'MCP_CONNECTOR_TOKEN';
export const MCP_PROTOCOL_VERSIONS = Object.freeze(['2025-06-18', '2025-03-26', '2024-11-05']);
export const SERVER_INFO = Object.freeze({ name: 'dvcap-gamma', version: '1.0.0' });

const num = (v) => (v == null || v === '' || !Number.isFinite(+v)) ? null : +v;
const r2 = (v) => num(v) == null ? null : +(+v).toFixed(2);
const bn = (v) => num(v) == null ? null : +(+v / 1e9).toFixed(2);
const mn = (v) => Math.round(v / 1e6) || 0;       // `|| 0`: no -0 in the JSON

// ── THE TOKEN ────────────────────────────────────────────────────────────────
// Constant time, and length-blind: both sides are hashed to 32 bytes before the comparison, so a
// wrong guess learns nothing about the token's length either. An unset or short secret matches
// nothing — the route is then a 404 for everyone, never open.
// Both sides are trimmed first: a value pasted into Vercel's settings can carry a trailing newline
// or space, and the URL never can — that mismatch is a 404 that looks exactly like a wrong token.
export function tokenMatches(given, want) {
  const w = String(want || '').trim();
  if (w.length < MCP_TOKEN_MIN) return false;
  const h = (s) => createHash('sha256').update(String(s || '').trim()).digest();
  return timingSafeEqual(h(given), h(w));
}
// The per-minute bucket a request counts against; the IP is hashed by the caller.
export const mcpRateBucket = (ipHash, now = new Date()) => `dvcap:mcp:rl:v1:${ipHash}:${now.toISOString().slice(0, 16)}`;

// ── STANDARD MONTHLY ─────────────────────────────────────────────────────────
// The third Friday of the month — or the Thursday before it when that Friday is a US market holiday
// (data/holidays.json), which is when the monthly settles instead.
const usClosed = new Set(HOLIDAYS?.US?.closed || []);
const isThirdFriday = (d) => d.getUTCDay() === 5 && d.getUTCDate() >= 15 && d.getUTCDate() <= 21;
export function isStandardMonthly(date) {
  const t = Date.parse(`${date || ''}T12:00:00Z`);
  if (!Number.isFinite(t)) return false;
  const d = new Date(t);
  if (isThirdFriday(d)) return !usClosed.has(String(date));
  const fri = new Date(t + 864e5);
  return d.getUTCDay() === 4 && isThirdFriday(fri) && usClosed.has(fri.toISOString().slice(0, 10));
}

// ── THE DASHBOARD ROWS FOR ONE TICKER ────────────────────────────────────────
// board, mode, asOf, sourceSnapshot, today, staleReason: exactly what the feed route passes to
// gexFeedPayload — the levels ARE the feed's, reshaped. The ladder reads the board's full grid
// (every strike, not the heatmap's subset), with expiries before `today` dropped as the feed does.
// ── THE LEVELS, FROM THE FEED'S PAYLOAD ──────────────────────────────────────
// Keys, in reading order: spot, flip, wall, pin_hi, pin_lo, magnet (one row each), trap_near,
// trap_deep, pivot, em_hi, em_lo, net. A level the board lacks is omitted, never zeroed: no pin box
// on the board (its own rule found none) means no pin or magnet rows; no ATM vol (a stored capture
// carries none) means no ±1σ rows.
//   pin box   the front expiry's positive-gamma run around spot (p.pin_box), with its magnets — the
//             strikes inside it carrying the most gamma (gamma_bn each)
//   ±1σ       spot ± one standard deviation to the NEAREST expiry's close (spot × ATM vol × √years,
//             CBOE's surface): the next session's range after the close, today's rest during it
export function levelsFromPayload(ticker, p = {}) {
  const spot = num(p.spot);
  const levels = [];
  const add = (key, label, strike, gamma, extra = {}) => {
    if (key === 'net' ? gamma == null : strike == null) return;     // missing on the board: omit, never zero
    levels.push({ ticker, key, label, strike, gamma_bn: gamma, ...extra });
  };
  add('spot', 'Spot at board time', spot, null, { asof: p.as_of_utc, mode: p.mode });
  add('flip', 'Flip line', r2(p.flip?.line), null, { usable: p.flip?.usable ?? null, zone_lo: p.flip?.zone_lo ?? null, zone_hi: p.flip?.zone_hi ?? null });
  // scope "today_only": most of the wall's positive gamma is in today's expiry, so it goes at the
  // close; ex_today_strike is where the wall stands without today (null: nowhere above spot).
  add('wall', 'Call wall', num(p.call_wall?.strike), bn(p.call_wall?.gamma), {
    scope: p.call_wall?.scope ?? null, peak_expiries: p.call_wall?.peak_expiries ?? null,
    ex_today_strike: p.call_wall_ex_today?.strike ?? null });
  const pin = p.pin_box;
  if (pin) {
    add('pin_hi', 'Pin box top', num(pin.hi), null, { expiry: pin.expiry ?? null });
    add('pin_lo', 'Pin box bottom', num(pin.lo), null, { expiry: pin.expiry ?? null });
    for (const m of (pin.magnets || []).map(num).filter(v => v != null)) {
      add('magnet', 'Magnet', m, bn(pin.magnet_gamma?.[String(m)] ?? pin.magnet_gamma?.[m]), { expiry: pin.expiry ?? null });
    }
  }
  add('trap_near', 'Near trapdoor', num(p.trapdoor?.near?.strike), bn(p.trapdoor?.near?.gamma), { expiry: p.trapdoor?.near?.expiry ?? null });
  add('trap_deep', 'Deep trapdoor', num(p.trapdoor?.deep?.strike), bn(p.trapdoor?.deep?.gamma), { expiry: p.trapdoor?.deep?.expiry ?? null });
  add('pivot', 'Post-expiry pivot', r2(p.post_expiry_pivot?.to), null);
  const near = (p.expiries || [])[0];
  const sd = num(near?.move_1sd);
  if (spot != null && sd != null && sd > 0) {
    // move_1sd runs to the nearest expiry's close; session_1sd is a full session, named apart.
    const extra = { expiry: near.date ?? null, atm_iv_pct: near.atm_iv_pct ?? null, move_1sd: sd, session_1sd: p.session_1sd?.move ?? null };
    add('em_hi', '±1σ range, top', r2(spot + sd), null, extra);
    add('em_lo', '±1σ range, bottom', r2(spot - sd), null, extra);
  }
  add('net', 'Net gamma per 1%', null, bn(p.net_gex_per_1pct));
  return levels;
}

export function dashboardFor(ticker, board, { mode = 'settled', asOf = null, sourceSnapshot = null, today, staleReason = null, bandPct = DEFAULT_BAND_PCT } = {}) {
  const p = gexFeedPayload(ticker, board, { mode, asOf, sourceSnapshot, today, staleReason });
  const spot = num(p.spot);
  const levels = levelsFromPayload(ticker, p);

  // The ladder: per strike, the total split into the nearest expiry, the nearest standard monthly
  // and everything else. When the nearest IS the monthly it is counted once, as the monthly.
  // The trading date the feed used: given, or the board's own New York date.
  const day = today ?? (p.as_of_utc ? nyToday(new Date(p.as_of_utc)) : null);
  const cells = (board?.grid?.cells || []).filter(c => num(c?.strike) != null && num(c?.netGexUsd) != null && (!day || String(c.expiry) >= day));
  const expiries = [...new Set(cells.map(c => String(c.expiry)))].sort();
  const monthlyExpiry = expiries.find(isStandardMonthly) ?? null;
  const nearExpiry = expiries[0] ?? null;
  const nearIsMonthly = nearExpiry != null && nearExpiry === monthlyExpiry;
  // THE SPLIT (12 Dec 2026): calls and puts either side of the net, all expiries and the nearest
  // alone. A cell carries its calls' gamma (callGexUsd); puts = calls − net. A board stored before
  // the split has no calls on its cells: the split fields are then left out, never guessed.
  const split = cells.length > 0 && cells.every(c => num(c.callGexUsd) != null);
  const by = new Map();
  for (const c of cells) {
    const k = +c.strike;
    if (spot == null || Math.abs(k / spot - 1) * 100 > bandPct + 1e-9) continue;
    const s = by.get(k) || { total: 0, near: 0, monthly: 0, call: 0, front: 0, frontCall: 0 };
    const v = +c.netGexUsd;
    s.total += v;
    if (String(c.expiry) === monthlyExpiry) s.monthly += v;
    else if (!nearIsMonthly && String(c.expiry) === nearExpiry) s.near += v;
    if (split) {
      s.call += +c.callGexUsd;
      if (String(c.expiry) === nearExpiry) { s.front += v; s.frontCall += +c.callGexUsd; }
    }
    by.set(k, s);
  }
  const ladder = [...by.entries()].sort((a, b) => b[0] - a[0]).map(([strike, s]) => {
    const gamma = mn(s.total), near = mn(s.near), monthly = mn(s.monthly);
    // `other` is what is left, so the three always sum to the total exactly.
    const row = { ticker, strike, gamma_mn: gamma, near_mn: near, monthly_mn: monthly, other_mn: gamma - near - monthly,
             dist_pct: r2((strike / spot - 1) * 100),
             near_expiry: nearIsMonthly ? monthlyExpiry : nearExpiry, monthly_expiry: monthlyExpiry };
    if (!split) return row;
    // Calls are positive, puts are given as a positive size (the put side of the bar): call − put = net.
    const call = mn(s.call), frontCall = mn(s.frontCall), frontNet = mn(s.front);
    return { ...row, call_mn: call, put_mn: call - gamma,
             front_expiry: nearExpiry, front_net_mn: frontNet, front_call_mn: frontCall, front_put_mn: frontCall - frontNet };
  });

  const meta = { as_of_utc: p.as_of_utc, source_snapshot_utc: p.source_snapshot_utc, mode: p.mode, spot,
                 ...(p.stale_reason ? { stale_reason: p.stale_reason } : {}) };
  return { levels, ladder, meta };
}

// The dashboard answer's own leak check. Its rows carry a field NAMED "key" (spot, flip, wall…),
// which the feed's banned list would flag; the field name is set here and is not data, so it is
// taken out before the words are checked. Every value is still checked.
export const dashboardLeaks = (obj) => feedLeaks(JSON.stringify(obj).replace(/"key":/g, '"k":'));

// ── TOOLS ────────────────────────────────────────────────────────────────────
const SNAPSHOT = 'Each board is the one the dvcap gamma feed serves: a live recompute (OCC settled open interest on CBOE implied vol, repriced at the current spot, at most 5 minutes old) when one can be made, otherwise the last settled capture. meta.<ticker>.mode says which: "live_recompute" or "settled"; stale_reason appears when the open interest is the prior session\'s. Market data only: no account, position or trade data.';
export const TOOLS = Object.freeze([
  {
    name: 'get_gamma_dashboard',
    description: `Dealer gamma levels and a strike ladder for SPY and QQQ (and SPX, the S&P index book, on request), shaped for a dashboard. levels: spot, flip line (with its zone), call wall (scope "today_only" when most of its positive gamma is in today's expiry, else "carry"; ex_today_strike is the wall without today), the pin box (top, bottom) and its magnets, near and deep trapdoors, post-expiry pivot, the ±1σ range to the nearest expiry's close (from ATM vol; for today's expiry that is the rest of today — session_1sd on those rows is a full session), and net gamma per 1% move (gamma_bn in $bn per 1% move; a level the board lacks is omitted, never zeroed). ladder: every strike within ±band_pct% of spot, highest first, with net gamma in $M per 1% move split into the nearest expiry, the nearest standard monthly and the rest; and, where the board carries it, the split by side — call_mn and put_mn (all expiries; puts as a positive size, call − put = net) and front_call_mn, front_put_mn, front_net_mn for the nearest expiry alone (front_expiry). ${SNAPSHOT}`,
    inputSchema: {
      type: 'object',
      properties: {
        tickers: { type: 'array', items: { type: 'string', enum: [...CONNECTOR_TICKERS] }, description: `Default ${JSON.stringify(DEFAULT_TICKERS)}. SPX is the S&P index book (SPX + SPXW); with both SPY and SPX, sp_map carries SPX's levels converted into SPY prices and ES equivalents, with agreement flags.` },
        band_pct: { type: 'number', minimum: BAND_PCT_MIN, maximum: BAND_PCT_MAX, description: `Ladder half-width, % of spot. Default ${DEFAULT_BAND_PCT}.` },
      },
      additionalProperties: false,
    },
    annotations: { title: 'Gamma dashboard', readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'get_gamma_board',
    description: `The full dvcap gamma board for one ticker, exactly as the gamma feed returns it: flip line and zone, call wall (with scope today_only|carry, peak_expiries, and call_wall_ex_today, the wall without today's expiry), put support (with scope), trapdoors, pin box, balance, expiries with ATM vol (move_1sd runs to each expiry's close; session_1sd is one full session), the heatmap strikes, post-expiry pivot, the CBOE cross-check (status ok|unavailable|not_run_in_mode|error, with a reason) and the risk-free rate (status live|lagged|stale by the print's age in business days, age_bdays). For written reads. ${SNAPSHOT}`,
    inputSchema: {
      type: 'object',
      properties: { ticker: { type: 'string', enum: [...CONNECTOR_TICKERS] } },
      required: ['ticker'],
      additionalProperties: false,
    },
    annotations: { title: 'Gamma board', readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'get_spx_map',
    description: 'The S&P map rows for the Daily Read page, in the shape its writer used to build from CBOE chains (CBOE closed them to automated clients on 19 Nov 2026): rows[0] is kind "meta" (spx_spot, spy_spot, ratio, es, es_basis, net_bn in $bn per 1%, flip_spx, flip_spy, flip_usable, mode, source), then kind "node" rows (the five largest positive and three largest negative SPX strikes within ±3% of spot: spx_strike, spy_eq, es_eq, gamma_mn, sign) and kind "bucket" rows (SPX gamma summed into SPY $1 strikes within ±3.6%: spy_strike, gamma_mn). Built from the same SPX and SPY boards get_gamma_dashboard serves. Market data only, no account data.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { title: 'S&P map rows', readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'get_global_macro',
    description: 'The latest Daily Global Macro Overview, as posted after the US close (market data only, no model, no account data): ratios (7 cards with 5- and 20-session change, 60-session range breaks and the headline read), FX in the dollar\'s frame (DXY, EUR, JPY, GBP, CNY, KRW, AUD with 1/5/20-session moves, trend, and dollar breadth), cross-asset (gold, copper, copper ÷ gold, WTI, bitcoin, TLT, VIX, MOVE, OVX), rates / credit / oil / inflation, the trend-fund model, the week\'s global calendar and the global tripwires. `sections` holds each section\'s lines as posted; `at` is when it was posted.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { title: 'Global macro overview', readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'get_tape',
    description: 'The market tape, live during the session, cached one minute: quotes (QQQ, SPY, IWM, DIA, front NQ, ES and RTY futures, VIX, VXN, VIX9D, US 10Y and 30Y yields with bp changes, dollar index, USD/JPY, USD/CNH, Brent, WTI, gold, copper, bitcoin, Nikkei, KOSPI, Hang Seng; each with last, prior close, change, day high/low and when it printed); levels for QQQ and SPY (the prior session\'s high/low/close, the overnight range from the front future converted to ETF terms at the prior close\'s ETF ÷ future ratio, and the 09:30–10:00 ET opening range once complete); and the dashboard\'s ratio cards (NVDA ÷ META, chips ÷ AI spenders, MU ÷ SMH, CRWV ÷ NVDA, RSP ÷ SPY, IWM ÷ SPY, XLY ÷ XLP, plus IGV ÷ SMH and RSP ÷ QQQ in `extra`: last, 5- and 20-session change, 1-year percentile, 60-session range break, the 20-session move\'s z, the read lines and headline), with today\'s live price as the last point while the session runs. Yahoo chart feed: US stocks and ETFs near real time, futures and some indices 10–15 min behind. Not here: Cboe indices (COR1M, VIXEQ) and calendars (TradingView); gamma (get_gamma_board). Market data only, no account data.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { title: 'Market tape', readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'get_signal_board',
    description: 'The dvcap Signal Board, computed from market data only (no model, no account data): one row per signal — credit (HYG ÷ LQD 5d, HY OAS 5d), rates (10Y 5d bp, MOVE), oil (Brent in its 20-day box, breakout flag), dealers & vol (gamma cushion percentile, VIX ÷ realised, VIX9D ÷ VIX, SKEW, equity put/call, sessions to monthly opex), tape (RSP ÷ QQQ, RSP ÷ SPY breadth, SOXX and QQQ against their 20/50/100/200-day averages with distances), Asia (KOSPI close and the tested down-run pattern), crypto (BTC against its 20/50/100/200-day averages with the tested 200-day break flag, BTC ÷ QQQ 20 sessions, ETH ÷ BTC 20 days, BTC off its 52-week high — shown, not voted), narrative (GDELT AI build-out coverage share and dictionary tone, no model; shown and scored, not voted until it shows an edge), flows (share of S&P 500 members in the buyback blackout before earnings, and month-end rebalance drift = SPY minus AGG month-to-date return with sessions to month end — untested, shown, not voted) — each with value, rate of change, state (on = risk-on, neutral, off = risk-off) against thresholds stated in the row, benchmark text and as-of date; clusters (Macro, Dealers & vol, Tape, Narrative) and the lean as a cluster count; the 2–3 rows nearest a state change; the trade-day call v2 for QQQ and SPY (median R and P(R ≥ 1) from the backtest model, zone, the cushion band\'s median and share of days ≥1.0×, P(trend day) — the close in the top or bottom 20% of the range — shown as the cushion band\'s base rate while the fitted model has no out-of-sample skill, a conflict object when the call disagrees with this ticker\'s gamma board (both views shown, the call never changed), the 10:00 and 10:30 ET checkpoints; and `plans`, the three-way morning verdict on QQQ — free / check (decide at 08:35 ET) / desk — from P(R ≥ 1) with gap 0 against backtested cut-offs); and the scorecard of past snapshots.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { title: 'Signal Board', readOnlyHint: true, openWorldHint: false },
  },
]);

// Argument checks, with plain messages. Returns { args } or { error }.
export function checkArgs(name, a = {}) {
  const args = a && typeof a === 'object' && !Array.isArray(a) ? a : {};
  const tick = (t) => String(t ?? '').trim().toUpperCase();
  if (name === 'get_gamma_board') {
    const t = tick(args.ticker);
    if (!t) return { error: 'ticker is required' };
    if (!CONNECTOR_TICKERS.includes(t)) return { error: `ticker not allowed: ${t}` };
    return { args: { ticker: t } };
  }
  if (name === 'get_signal_board') return { args: {} };
  if (name === 'get_tape') return { args: {} };
  if (name === 'get_global_macro') return { args: {} };
  if (name === 'get_spx_map') return { args: {} };
  if (name === 'get_gamma_dashboard') {
    let tickers = args.tickers == null ? [...DEFAULT_TICKERS] : args.tickers;
    if (!Array.isArray(tickers) || !tickers.length) return { error: 'tickers must be a non-empty list' };
    tickers = [...new Set(tickers.map(tick))];
    const bad = tickers.filter(t => !CONNECTOR_TICKERS.includes(t));
    if (bad.length) return { error: `ticker not allowed: ${bad.join(', ')}` };
    const band = args.band_pct == null ? DEFAULT_BAND_PCT : num(args.band_pct);
    if (band == null || band < BAND_PCT_MIN || band > BAND_PCT_MAX) return { error: `band_pct must be between ${BAND_PCT_MIN} and ${BAND_PCT_MAX}` };
    return { args: { tickers, band_pct: band } };
  }
  return { error: `unknown tool: ${String(name)}` };
}

// A tool result: one JSON text block. Errors are a plain sentence, never a stack.
export const toolOk = (obj) => ({ content: [{ type: 'text', text: JSON.stringify(obj) }], isError: false });
export const toolError = (msg) => ({ content: [{ type: 'text', text: String(msg) }], isError: true });

// ── JSON-RPC ─────────────────────────────────────────────────────────────────
// One message in, one response out (null for a notification). `callTool(name, args)` does the work
// and resolves to a tool result; it is passed in so this stays free of the store.
const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
// The defaults are this connector's; lib/bookMcp.js passes its own tools, argument check, server
// info and instructions through the same plumbing.
const GAMMA_INSTRUCTIONS = 'Read-only dealer gamma boards for SPY and QQQ from dvcap. get_gamma_dashboard for levels and a strike ladder; get_gamma_board for the full board; get_signal_board for the market Signal Board and the trade-day call; get_tape for live quotes, QQQ/SPY prior-session, overnight and opening-range levels, and the ratio cards; get_spx_map for the S&P map rows the Daily Read draws; get_global_macro for the latest Daily Global Macro Overview (ratios, FX, cross-asset, rates, trend funds, the week). No account data.';
export async function handleRpc(msg, { callTool, tools = TOOLS, check = checkArgs, info = SERVER_INFO, instructions = GAMMA_INSTRUCTIONS }) {
  if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return rpcError(msg?.id, -32600, 'invalid request');
  const isNote = !('id' in msg);
  if (isNote) return null;                         // notifications/initialized and the like: nothing to say
  const { id, method, params = {} } = msg;
  if (method === 'initialize') {
    const asked = String(params?.protocolVersion || '');
    return { jsonrpc: '2.0', id, result: {
      protocolVersion: MCP_PROTOCOL_VERSIONS.includes(asked) ? asked : MCP_PROTOCOL_VERSIONS[0],
      capabilities: { tools: { listChanged: false } },
      serverInfo: info,
      instructions,
    } };
  }
  if (method === 'ping') return { jsonrpc: '2.0', id, result: {} };
  if (method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools } };
  if (method === 'tools/call') {
    const name = params?.name;
    if (!tools.some(t => t.name === name)) return rpcError(id, -32602, `unknown tool: ${String(name)}`);
    const checked = check(name, params?.arguments);
    if (checked.error) return { jsonrpc: '2.0', id, result: toolError(checked.error) };
    let result;
    try { result = await callTool(name, checked.args); } catch { result = toolError('board unavailable'); }
    return { jsonrpc: '2.0', id, result };
  }
  return rpcError(id, -32601, `method not found: ${method}`);
}
