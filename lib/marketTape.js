// lib/marketTape.js — the market tape: the one read of live market data the skills and pages share.
//
// WHY (27 Dec 2026, revamp p4-2). Stu's GEX read, Market Read, morning brief and the Daily Read
// writer each fetched the same quotes, prior-day levels and ratios for themselves, mostly from
// TradingView, whose connector has a daily call cap shared by every task (the 09:33 ET alert run
// found it used up) and whose quote screener answers 429. dvcap already reads these from Yahoo and
// already computes the ratio cards (lib/ratios.js); this hands them out once, through the Market
// Read connector's get_tape, so every read quotes the same numbers as the dashboard.
//
// WHAT IT CARRIES. Market data only, no model, no account data:
//   quotes   index ETFs, index futures, vol, yields, dollar, yen, oil, gold, copper, bitcoin, Asia
//   levels   QQQ and SPY: the prior session's high / low / close; the overnight range from the front
//            future (NQ, ES), converted to ETF terms at the prior close's ETF ÷ future ratio and
//            labelled so; the opening range (09:30–10:00 ET) once it is complete
//   ratios   the dashboard's ratio cards (lib/globalMacro.js ratioRows over lib/ratios.js), with
//            today's live price as the last point while a session runs
// WHAT IT DOES NOT. Cboe indices (COR1M, VIXEQ: Cboe closed its data to automated clients) and the
// economic / earnings calendars stay with TradingView. Gamma stays get_gamma_board / _dashboard.
//
// Yahoo's chart feed: US stocks and ETFs near real time; futures and some indices lag 10–15 minutes.
// Every quote says when it was printed.
import { ratioRows, seriesStats } from './globalMacro.js';
import { LEGS } from './ratios.js';

// [key, Yahoo symbol, label, kind]. kind: 'yield' quotes are percent, shown with bp changes.
export const TAPE_QUOTES = Object.freeze([
  ['QQQ', 'QQQ', 'Nasdaq 100 ETF', 'index'], ['SPY', 'SPY', 'S&P 500 ETF', 'index'], ['IWM', 'IWM', 'Russell 2000 ETF', 'index'], ['DIA', 'DIA', 'Dow ETF', 'index'],
  ['NQ', 'NQ=F', 'Nasdaq 100 future (front)', 'future'], ['ES', 'ES=F', 'S&P 500 future (front)', 'future'], ['RTY', 'RTY=F', 'Russell 2000 future (front)', 'future'],
  ['VIX', '^VIX', 'VIX', 'vol'], ['VXN', '^VXN', 'Nasdaq VIX', 'vol'], ['VIX9D', '^VIX9D', '9-day VIX', 'vol'],
  ['US10Y', '^TNX', 'US 10-year yield', 'yield'], ['US30Y', '^TYX', 'US 30-year yield', 'yield'],
  ['DXY', 'DX-Y.NYB', 'Dollar index', 'fx'], ['USDJPY', 'JPY=X', 'USD/JPY', 'fx'], ['USDCNH', 'CNH=X', 'USD/CNH', 'fx'],
  ['BRENT', 'BZ=F', 'Brent (front)', 'commodity'], ['WTI', 'CL=F', 'WTI (front)', 'commodity'], ['GOLD', 'GC=F', 'Gold (front)', 'commodity'], ['COPPER', 'HG=F', 'Copper (front)', 'commodity'],
  ['BTC', 'BTC-USD', 'Bitcoin', 'crypto'],
  ['NIKKEI', '^N225', 'Nikkei 225', 'asia'], ['KOSPI', '^KS11', 'KOSPI', 'asia'], ['HSI', '^HSI', 'Hang Seng', 'asia'],
]);
export const LEVEL_ETFS = Object.freeze({ QQQ: 'NQ=F', SPY: 'ES=F' });
// Two ratios the Market Read reads that are not dashboard cards: software that uses AI vs the chips
// that build it, and the average stock vs the Nasdaq 100. Same statistics (globalMacro.seriesStats).
export const EXTRA_RATIOS = Object.freeze([
  { id: 'igv-smh', formula: 'IGV ÷ SMH', num: 'IGV', den: 'SMH' },
  { id: 'rsp-qqq', formula: 'RSP ÷ QQQ', num: 'RSP', den: 'QQQ' },
]);
export const TAPE_SYMBOLS = Object.freeze([...new Set([...TAPE_QUOTES.map(q => q[1]), ...LEGS, ...EXTRA_RATIOS.flatMap(r => [r.num, r.den])])]);
export const TAPE_CACHE_S = 60;
export const TAPE_KEY = 'dvcap:tape:v1';

const r2 = (x, d = 2) => (Number.isFinite(x) ? +x.toFixed(d) : null);
const isoAt = (sec) => (Number.isFinite(sec) ? new Date(sec * 1000).toISOString() : null);

// One quote row from a lib/yahoo.js yahooChart result.
export function quoteRow([key, symbol, label, kind], c) {
  if (!c || !Number.isFinite(c.price)) return { key, symbol, label, kind, available: false };
  const chg = Number.isFinite(c.prevClose) ? c.price - c.prevClose : null;
  return { key, symbol, label, kind, available: true, last: r2(c.price, kind === 'fx' && key === 'USDJPY' ? 3 : 2),
    prev_close: r2(c.prevClose), chg: r2(chg), chg_pct: Number.isFinite(c.changePct) ? r2(c.changePct) : null,
    ...(kind === 'yield' && chg != null ? { chg_bp: r2(chg * 100, 1) } : {}),
    // Yahoo answers 0 for an index's day range when it has none: missing, not zero.
    day_high: c.dayHigh > 0 ? r2(c.dayHigh) : null, day_low: c.dayLow > 0 ? r2(c.dayLow) : null, printed_at: isoAt(c.ts) };
}

// The prior session's bar: the last finished daily bar. Before 16:00 New York on a day whose bar
// is already in (the session is running), that is the bar before it.
export function priorSession(bars = [], { todayNy, nyMinutes }) {
  const b = (bars || []).filter(x => Number.isFinite(x?.close));
  if (!b.length) return null;
  const last = b.at(-1);
  const p = last.date === todayNy && nyMinutes < 16 * 60 ? b.at(-2) : last;
  return p ? { date: p.date, high: r2(p.high), low: r2(p.low), close: r2(p.close) } : null;
}

// The overnight range from the front future's 15-minute bars [{t, h, l, c}] between the prior cash
// close and the next open (or now), in ETF terms at the prior close's ETF ÷ future ratio.
export function overnightRange(futBars = [], { fromUtc, toUtc, etfClose }) {
  const all = (futBars || []).filter(x => Number.isFinite(x?.c) && Number.isFinite(x?.t));
  const win = all.filter(x => x.t * 1000 > fromUtc && x.t * 1000 <= toUtc);
  if (!win.length || !Number.isFinite(etfClose)) return null;
  // The future's price at the cash close: the last bar at or before it.
  const atClose = [...all].reverse().find(x => x.t * 1000 <= fromUtc)?.c ?? null;
  const ratio = atClose ? etfClose / atClose : null;
  const hi = Math.max(...win.map(x => x.h ?? x.c)), lo = Math.min(...win.map(x => x.l ?? x.c));
  return { from: new Date(fromUtc).toISOString(), to: new Date(Math.min(toUtc, win.at(-1).t * 1000 + 15 * 60000)).toISOString(), bars: win.length,
    future_high: r2(hi), future_low: r2(lo), ratio: ratio ? +ratio.toFixed(6) : null,
    high: ratio ? r2(hi * ratio) : null, low: ratio ? r2(lo * ratio) : null, converted: true,
    note: 'future range converted to ETF terms at the prior close\'s ETF ÷ future ratio' };
}

// The opening range: the ETF's 5-minute bars from 09:30 to 10:00 New York, once 10:00 has passed.
export function openingRange(bars5 = [], { openUtc, nowMs }) {
  const end = openUtc + 30 * 60000;
  if (!(nowMs >= end)) return null;
  const win = (bars5 || []).filter(x => Number.isFinite(x?.c) && x.t * 1000 >= openUtc && x.t * 1000 < end);
  if (!win.length) return null;
  return { high: r2(Math.max(...win.map(x => x.h ?? x.c))), low: r2(Math.min(...win.map(x => x.l ?? x.c))), bars: win.length };
}

// Daily closes [[date, close]] from a chart, with today's live price as the last point while the
// session runs (the chart's last bar already is today's, intraday: kept as is).
const closesOf = (c) => (c?.bars || []).filter(b => Number.isFinite(b.close)).map(b => [b.date, b.close]);

// The tape from fetched inputs. charts: {yahooSymbol: yahooChart result}; fut15: {'NQ=F': bars};
// etf5: {QQQ: bars}; clock: {now (ms), todayNy, nyMinutes, sessionOpenToday, session}.
export function buildTape({ charts = {}, fut15 = {}, etf5 = {}, clock, nyAtUtc }) {
  const { now, todayNy, nyMinutes, sessionOpenToday, session } = clock;
  const quotes = TAPE_QUOTES.map(q => quoteRow(q, charts[q[1]]));
  const levels = {};
  for (const [etf, fut] of Object.entries(LEVEL_ETFS)) {
    const prior = priorSession(charts[etf]?.bars, { todayNy, nyMinutes });
    const fromUtc = prior ? nyAtUtc(prior.date, 16, 0) : null;
    const openUtc = sessionOpenToday ? nyAtUtc(todayNy, 9, 30) : null;
    const toUtc = openUtc && now >= openUtc ? openUtc : now;
    levels[etf] = {
      prior_session: prior,
      overnight: prior && fromUtc ? overnightRange(fut15[fut], { fromUtc, toUtc, etfClose: prior.close }) : null,
      opening_range: openUtc ? openingRange(etf5[etf], { openUtc, nowMs: now }) : null,
      future: fut,
    };
  }
  const closes = Object.fromEntries(LEGS.map(s => [s, closesOf(charts[s])]));
  let ratios;
  try {
    const rr = ratioRows(closes, { now });
    ratios = { headline: rr.headline || null, lines: rr.lines,
      cards: rr.built.map(b => ({ id: b.card.id, formula: b.card.formula, group: b.card.group,
        ...(b.stats ? { last: +b.stats.last.toPrecision(6), ch5_pct: r2((b.stats.ch5 ?? NaN) * 100), ch20_pct: r2((b.stats.ch20 ?? NaN) * 100),
          year_pct: r2((b.stats.yearPos ?? NaN) * 100, 0), range_60: b.stats.broke || 'inside', z20: r2(b.stats.z ?? NaN) } : { waiting: true }) })),
      extra: EXTRA_RATIOS.map(x => {
        const den = new Map(closesOf(charts[x.den]));
        const st = seriesStats(closesOf(charts[x.num]).filter(([d]) => den.has(d)).map(([d, v]) => [d, v / den.get(d)]));
        return { id: x.id, formula: x.formula, ...(st ? { last: +st.last.toPrecision(6), ch5_pct: r2((st.ch5 ?? NaN) * 100), ch20_pct: r2((st.ch20 ?? NaN) * 100),
          year_pct: r2((st.yearPos ?? NaN) * 100, 0), range_60: st.broke || 'inside', z20: r2(st.z ?? NaN) } : { waiting: true }) };
      }),
      live_point: session === 'open' };
  } catch { ratios = null; }
  return { at: new Date(now).toISOString(), session, ny_date: todayNy, source: 'Yahoo chart feed (US stocks and ETFs near real time; futures and some indices lag 10–15 min)',
    quotes, levels, ratios, not_here: 'Cboe indices (COR1M, VIXEQ), economic and earnings calendars: TradingView. Gamma: get_gamma_board / get_gamma_dashboard.' };
}

// Fetch and build, cached a minute in Redis. deps: {chart(sym), bars(sym, {range, interval}),
// nyAtUtc, marketState(sym, now), localDateIn(tz, now), localMinutesOfDay(tz, now), kv?}.
export async function marketTapeNow(deps, { now = Date.now() } = {}) {
  const { chart, bars, kv } = deps;
  if (kv?.get) { const hit = await kv.get(TAPE_KEY).catch(() => null); if (hit?.at && now - Date.parse(hit.at) < TAPE_CACHE_S * 1000) return hit; }
  const nowD = new Date(now);
  const session = deps.marketState('QQQ', nowD);
  const todayNy = deps.localDateIn('America/New_York', nowD);
  const nyMinutes = deps.localMinutesOfDay('America/New_York', nowD);
  const wd = new Date(`${todayNy}T12:00:00Z`).getUTCDay();
  const sessionOpenToday = wd >= 1 && wd <= 5 && session !== 'holiday';
  const charts = {};
  const syms = TAPE_SYMBOLS;
  for (let i = 0; i < syms.length; i += 6) {
    if (i) await new Promise(r => setTimeout(r, 120));
    await Promise.all(syms.slice(i, i + 6).map(async s => { charts[s] = await chart(s).catch(() => null); }));
  }
  const fut15 = {}, etf5 = {};
  await Promise.all([
    ...Object.values(LEVEL_ETFS).map(async f => { fut15[f] = await bars(f, { range: '5d', interval: '15m' }).catch(() => []); }),
    ...(sessionOpenToday && nyMinutes >= 600 ? Object.keys(LEVEL_ETFS).map(async e => { etf5[e] = await bars(e, { range: '1d', interval: '5m' }).catch(() => []); }) : []),
  ]);
  const tape = buildTape({ charts, fut15, etf5, clock: { now, todayNy, nyMinutes, sessionOpenToday, session }, nyAtUtc: deps.nyAtUtc });
  if (kv?.setEx && tape.quotes.some(q => q.available)) await kv.setEx(TAPE_KEY, tape, TAPE_CACHE_S).catch(() => null);
  return tape;
}
