// test/marketTape.test.mjs — the market tape behind the connector's get_tape (lib/marketTape.js).
// Made-up prices; no network.
import { quoteRow, priorSession, overnightRange, openingRange, buildTape, marketTapeNow, TAPE_QUOTES, TAPE_SYMBOLS, LEVEL_ETFS } from '../lib/marketTape.js';
import { checkArgs, TOOLS } from '../lib/gammaMcp.js';
import { nyAtUtc } from '../lib/yahoo.js';
let pass = 0, fail = 0;
const eq = (n, g, w) => { const ok = JSON.stringify(g) === JSON.stringify(w); console.log(`${ok ? '✅' : '❌'} ${n}` + (ok ? '' : `  got ${JSON.stringify(g)} want ${JSON.stringify(w)}`)); ok ? pass++ : fail++; };

// ── a quote ──
const q = quoteRow(['US10Y', '^TNX', 'US 10-year yield', 'yield'], { price: 4.62, prevClose: 4.55, changePct: 1.54, dayHigh: 0, dayLow: 0, ts: 1798300000 });
eq('a yield quotes its change in bp; a zero day range is missing, not zero', [q.last, q.chg, q.chg_bp, q.day_high, q.day_low], [4.62, 0.07, 7, null, null]);
eq('no price: unavailable, not a zero', quoteRow(['QQQ', 'QQQ', 'x', 'index'], null).available, false);

// ── the prior session ──
const bars = [{ date: '2026-12-22', high: 10, low: 8, close: 9 }, { date: '2026-12-23', high: 11, low: 9, close: 10 }, { date: '2026-12-24', high: 12, low: 10, close: 11 }];
eq('during the session, the prior session is the bar before today', priorSession(bars, { todayNy: '2026-12-24', nyMinutes: 11 * 60 }).date, '2026-12-23');
eq('after the close, today is the prior session for tomorrow', priorSession(bars, { todayNy: '2026-12-24', nyMinutes: 17 * 60 }).date, '2026-12-24');
eq('pre-market, the last bar (yesterday)', priorSession(bars.slice(0, 2), { todayNy: '2026-12-24', nyMinutes: 8 * 60 }).date, '2026-12-23');

// ── the overnight range ──
const close = nyAtUtc('2026-12-23', 16, 0), open = nyAtUtc('2026-12-24', 9, 30);
const fb = (minsAfterClose, h, l, c) => ({ t: (close + minsAfterClose * 60000) / 1000, h, l, c });
const fut = [fb(-15, 200, 199, 200), fb(0, 200, 199, 200), fb(120, 204, 200, 203), fb(600, 202, 196, 197), fb(1000, 201, 198, 199)];
const o = overnightRange(fut, { fromUtc: close, toUtc: open, etfClose: 100 });
eq('the future range after the cash close, converted at the close\'s ETF ÷ future ratio', [o.future_high, o.future_low, o.ratio, o.high, o.low, o.converted], [204, 196, 0.5, 102, 98, true]);
eq('no bars in the window: none', overnightRange(fut.slice(0, 2), { fromUtc: close, toUtc: open, etfClose: 100 }), null);

// ── the opening range ──
const b5 = [0, 5, 10, 25, 30, 35].map((m, i) => ({ t: (open + m * 60000) / 1000, h: 100 + i, l: 99 - i, c: 100 }));
eq('the first 30 minutes, once 10:00 has passed', openingRange(b5, { openUtc: open, nowMs: open + 31 * 60000 }), { high: 103, low: 96, bars: 4 });
eq('not before 10:00', openingRange(b5, { openUtc: open, nowMs: open + 20 * 60000 }), null);

// ── the whole tape, and the cache ──
const chart = (price) => ({ price, prevClose: price * 0.99, changePct: 1.01, dayHigh: price * 1.01, dayLow: price * 0.98, ts: 1798300000,
  bars: Array.from({ length: 300 }, (_, i) => ({ date: new Date(Date.UTC(2026, 0, 2) + i * 864e5).toISOString().slice(0, 10), high: price * 1.01, low: price * 0.99, close: price * (1 + 0.001 * Math.sin(i)) })) });
const charts = Object.fromEntries(TAPE_SYMBOLS.map(s => [s, chart(100)]));
const t = buildTape({ charts, fut15: {}, etf5: {}, nyAtUtc, clock: { now: Date.parse('2026-12-24T18:00:00Z'), todayNy: '2026-12-24', nyMinutes: 13 * 60, sessionOpenToday: true, session: 'open' } });
eq('every quote, both ETFs\' levels, every ratio card', [t.quotes.length, t.quotes.every(x => x.available), Object.keys(t.levels), t.ratios?.cards?.length > 0], [TAPE_QUOTES.length, true, Object.keys(LEVEL_ETFS), true]);
eq('the two extra ratios carry the same statistics', t.ratios.extra.map(x => [x.id, x.waiting ?? false, Number.isFinite(x.ch20_pct)]), [['igv-smh', false, true], ['rsp-qqq', false, true]]);
eq('market data only: no account words', /\b(nlv|qty|journal|position)\b/i.test(JSON.stringify(t)), false);
let calls = 0;
const store = {};
const deps = { chart: async (s) => { calls++; return charts[s]; }, bars: async () => [], nyAtUtc, marketState: () => 'open', localDateIn: () => '2026-12-24', localMinutesOfDay: () => 780,
  kv: { get: async (k) => store[k] || null, setEx: async (k, v) => { store[k] = v; return true; } } };
const now = Date.parse('2026-12-24T18:00:00Z');
await marketTapeNow(deps, { now });
const first = calls;
await marketTapeNow(deps, { now: now + 30000 });
eq('a second call inside a minute is served from the cache', [first, calls], [TAPE_SYMBOLS.length, TAPE_SYMBOLS.length]);
await marketTapeNow(deps, { now: now + 90000 });
eq('…and refetched after it', calls, TAPE_SYMBOLS.length * 2);

// ── the connector ──
eq('get_tape is a connector tool and takes no arguments', [TOOLS.some(x => x.name === 'get_tape'), checkArgs('get_tape', { x: 1 })], [true, { args: {} }]);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
