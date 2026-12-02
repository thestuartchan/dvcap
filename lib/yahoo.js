// yahoo.js — shared Yahoo Finance v8 chart access (keyless).
// The dvcap universe is authored in Yahoo symbol format (0981.HK, 000660.KS,
// 2330.TW, ^HSI, CL=F), and lib/routes/prices.js already proves this endpoint handles
// them. The macro spine reads through here so equities, indices, and oil all
// come from one keyless provider instead of a plan-gated one.

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36";

// ── SPLITS (6 Nov 2026) ──────────────────────────────────────────────────────
// SOXX split 3-for-1 on 5 Nov 2026 and Yahoo's daily history came back HALF adjusted: closes before
// 2 Nov divided by 3, 2–4 Nov still at the old ~450 level, 5 Nov at ~132. The Signal Board read that
// as SOXX 37% under its 20-day average and the scorecard as +171% three-session returns. So the
// charts are fetched with events=split and every split is re-applied here, bar by bar: walking back
// from the split day, a bar is divided by the ratio only when that puts it nearer the bar after it
// than leaving it does. A bar Yahoo already adjusted is left alone, so a fully adjusted history (the
// usual case) passes through unchanged and the fix never applies a split twice.
export function splitEvents(result) {
  const s = result?.events?.splits;
  if (!s) return [];
  return Object.values(s)
    .map(e => ({ date: new Date(Number(e.date) * 1000).toISOString().slice(0, 10), ratio: Number(e.numerator) / Number(e.denominator) }))
    .filter(e => Number.isFinite(e.ratio) && e.ratio > 0 && e.ratio !== 1)
    .sort((a, b) => a.date.localeCompare(b.date));
}

// rows: [{date, close, ...}] oldest first (open/high/low scaled with close; volume scaled up).
// Returns new rows; rows without a split before them are returned as they came.
export function adjustSplits(rows = [], splits = []) {
  if (!splits.length || !rows.length) return rows;
  const out = rows.map(r => ({ ...r }));
  for (const { date, ratio } of splits) {
    let i = out.findIndex(r => r.date >= date);
    if (i <= 0) continue;
    let after = out[i].close;
    for (let j = i - 1; j >= 0; j--) {
      const r = out[j];
      if (!(r.close > 0) || !(after > 0)) continue;
      const keep = Math.abs(Math.log(r.close / after)), scaled = Math.abs(Math.log(r.close / ratio / after));
      if (scaled < keep) {
        for (const k of ['open', 'high', 'low', 'close', 'adj']) if (typeof r[k] === 'number') r[k] = r[k] / ratio;
        if (typeof r.volume === 'number') r.volume = r.volume * ratio;
      }
      after = r.close;
    }
  }
  return out;
}

// ── THE EXCHANGE'S WALL CLOCK (1 Nov 2026) ───────────────────────────────────
// Yahoo's meta.gmtoffset is the offset NOW, not the offset each bar was struck at. On the morning
// the US left daylight time it read −5h, and every bar stamped at midnight EDT (04:00 UTC) landed at
// 23:00 the day before: each daily bar was dated one session early — Friday's close as Thursday's,
// the CTA book a day behind — and no session before the change still had a 09:30 first-hour bar.
// Each stamp is read in the exchange's own zone instead, which knows when the clocks moved. The
// offset is the fallback only where the zone is missing or unknown.
const ZONE_FMT = new Map();
export function exchangeClock(meta) {
  const tz = meta?.exchangeTimezoneName;
  let fmt = tz ? ZONE_FMT.get(tz) : null;
  if (tz && fmt === undefined) {
    try { fmt = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }); }
    catch { fmt = null; }
    ZONE_FMT.set(tz, fmt);
  }
  const off = meta?.gmtoffset ?? 0;
  // t (seconds) → { date: "YYYY-MM-DD", hour, minute } on the exchange's clock.
  return (t) => {
    if (fmt) {
      const p = Object.fromEntries(fmt.formatToParts(new Date(t * 1000)).map(x => [x.type, x.value]));
      return { date: `${p.year}-${p.month}-${p.day}`, hour: +p.hour, minute: +p.minute };
    }
    const d = new Date((t + off) * 1000);
    return { date: d.toISOString().slice(0, 10), hour: d.getUTCHours(), minute: d.getUTCMinutes() };
  };
}

// ── CRUMB + COOKIE ──────────────────────────────────────────────────────────
// The v8 chart endpoint is keyless. The v7 endpoints are NOT, and have not been for some time:
// v7/finance/quote and v7/finance/options both answer 401 "Invalid Crumb" without one. Get a
// cookie from fc.yahoo.com, exchange it for a crumb, send both. Lifted out of lib/routes/prices.js so
// the options chain and the dividend fetch share one implementation rather than drifting apart.
function extractCookies(resp) {
  try {
    const arr = typeof resp.headers.getSetCookie === "function" ? resp.headers.getSetCookie() : [];
    const list = arr.length ? arr : (resp.headers.get("set-cookie") ? [resp.headers.get("set-cookie")] : []);
    return list.map(c => c.split(";")[0]).filter(Boolean);
  } catch { return []; }
}
export async function yahooAuth() {
  const cookies = [];
  try {
    const r1 = await fetch("https://fc.yahoo.com/", { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(8000) });
    cookies.push(...extractCookies(r1));
  } catch { /* a missing cookie usually still yields a usable crumb */ }
  const cookieHeader = cookies.join("; ");
  let crumb = null;
  try {
    const r2 = await fetch("https://query1.finance.yahoo.com/v1/test/getcrumb", {
      headers: { "User-Agent": UA, ...(cookieHeader ? { Cookie: cookieHeader } : {}) },
      signal: AbortSignal.timeout(8000),
    });
    cookies.push(...extractCookies(r2));
    const text = (await r2.text()).trim();
    if (text && text.length < 50 && !text.includes("<")) crumb = text;
  } catch { /* caller treats a null crumb as "no v7 access" */ }
  return { crumb, cookie: cookies.join("; ") };
}

// Fetch one symbol's daily chart. A single request yields the live quote AND
// enough daily closes to compute 50/200d SMAs — so moving averages are sourced
// from real closes here, not from a provider's (unreliable) precomputed field.
// Returns { price, prevClose, changePct, ma50, ma200, dayLow, dayHigh, ts } or
// null on any failure. ts is epoch seconds (feeds the caller's stale flag).
export async function yahooChart(symbol, { range = "1y", interval = "1d" } = {}) {
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}`
      + `?interval=${interval}&range=${range}`;
    const r = await fetch(url, {
      headers: { "User-Agent": UA, Accept: "application/json" },
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) return null;
    const d = await r.json();
    const result = d?.chart?.result?.[0];
    const meta = result?.meta;
    if (!meta) return null;

    // Daily closes for the SMA. Drop nulls (Yahoo pads gaps with null). The most
    // recent element is the current session's (possibly intraday) close — fine
    // for a read tool; the 50/200d level barely moves from including it.
    const closes = (result?.indicators?.quote?.[0]?.close || [])
      .filter(v => typeof v === "number");
    // THE BARS, NOT ONLY THE CLOSES. The same response carries a year of highs and lows, which
    // is what an ATR, a 52-week level and "narrowest day in seven" are made of — the watchlist's
    // setup tags come from these without a second fetch. Handed back as {date, high, low, close}.
    const q0 = result?.indicators?.quote?.[0] || {};
    const tsAll = result?.timestamp || [];
    const bars = [];
    for (let i = 0; i < tsAll.length; i++) {
      const h = q0.high?.[i], l = q0.low?.[i], cl = q0.close?.[i];
      if (typeof h !== "number" || typeof l !== "number" || typeof cl !== "number") continue;
      bars.push({ date: new Date(tsAll[i] * 1000).toISOString().slice(0, 10), high: h, low: l, close: cl });
    }
    const sma = n => closes.length >= n
      ? closes.slice(-n).reduce((a, b) => a + b, 0) / n
      : null;

    const price = meta.regularMarketPrice ?? closes.at(-1) ?? null;

    // Previous close aligned to the EXCHANGE's OWN trading calendar. Pair each daily
    // bar with its timestamp, shift by the exchange's gmt offset to get the bar's LOCAL
    // date, then take the prior close = the last bar on a day STRICTLY BEFORE "today"
    // (today = the local date of regularMarketTime, i.e. the live tick). Because Yahoo
    // only emits bars for real trading days, this skips holidays automatically (Marine
    // Day, Lunar New Year, etc.) instead of blindly using closes.at(-2). Falls back to
    // closes.at(-2)/chartPreviousClose when timestamps are unavailable.
    const stamps = result?.timestamp || [];
    const rawCloses = result?.indicators?.quote?.[0]?.close || [];
    const clock = exchangeClock(meta);
    const localDay = t => clock(t).date;
    const pairs = stamps
      .map((t, i) => ({ t, c: rawCloses[i] }))
      .filter(p => typeof p.c === "number");
    let prevClose = null;
    if (pairs.length) {
      const todayLocal = localDay(meta.regularMarketTime ?? pairs.at(-1).t);
      for (let i = pairs.length - 1; i >= 0; i--) {
        if (localDay(pairs[i].t) !== todayLocal) { prevClose = pairs[i].c; break; }
      }
    }
    if (prevClose == null) {
      prevClose = closes.length >= 2 ? closes.at(-2)
        : (meta.chartPreviousClose ?? meta.previousClose ?? null);
    }
    const changePct = (price != null && prevClose)
      ? ((price - prevClose) / prevClose) * 100
      : null;

    return {
      price,
      prevClose,
      changePct,
      ma50: sma(50),
      ma200: sma(200),
      dayLow: meta.regularMarketDayLow ?? null,
      dayHigh: meta.regularMarketDayHigh ?? null,
      ts: meta.regularMarketTime ?? null,
      bars,
    };
  } catch {
    return null;
  }
}

// Latest EXTENDED-HOURS (pre/post-market) print, keyless. Kept separate from
// yahooChart because pre/post bars need an INTRADAY interval, whereas yahooChart uses
// daily bars for the SMA — one request can't serve both. Returns { price, ts, base }
// where `base` is the last REGULAR close (the reference for the pre/post % change), or
// null when there is no extended-hours bar after the regular close (e.g. the overnight
// dead zone) — callers then fall back to the regular/prior-close print.
// Trend snapshot for the regime inputs (gold/BTC): 1d/5d/20d % change, 50/200d SMA, and
// distance off the 52-week high — so the classifier can smooth its read and be MA-sanity
// checked. Fetches a 1-year daily series. Returns null on failure.
export async function yahooTrend(symbol) {
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=1y`;
    const r = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) return null;
    const result = (await r.json())?.chart?.result?.[0];
    const meta = result?.meta;
    const closes = (result?.indicators?.quote?.[0]?.close || []).filter(v => typeof v === "number");
    if (!closes.length) return null;
    const price = meta?.regularMarketPrice ?? closes.at(-1);
    const chg = n => (closes.length > n && closes.at(-1 - n)) ? +(((price - closes.at(-1 - n)) / closes.at(-1 - n)) * 100).toFixed(2) : null;
    const sma = n => closes.length >= n ? +(closes.slice(-n).reduce((a, b) => a + b, 0) / n).toFixed(2) : null;
    const hi52 = Math.max(...closes);
    return {
      price, ts: meta?.regularMarketTime ?? null, prevClose: closes.at(-2) ?? meta?.chartPreviousClose ?? null,
      chg1d: chg(1), chg5d: chg(5), chg20d: chg(20),
      ma50: sma(50), ma200: sma(200),
      hi52, pctOffHi: hi52 ? +(((price - hi52) / hi52) * 100).toFixed(1) : null,
    };
  } catch {
    return null;
  }
}

// Today's low vs the prior session's low — the "lower low" structural tell. Needs the daily
// bars (yahooChart's meta only carries the CURRENT day's low), so it is its own small fetch.
// Returns null when there aren't two dated sessions to compare — never inferred from one bar.
export async function yahooLowerLow(symbol) {
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=1mo`;
    const r = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) return null;
    const result = (await r.json())?.chart?.result?.[0];
    const lows = (result?.indicators?.quote?.[0]?.low || []);
    const stamps = result?.timestamp || [];
    const clock = exchangeClock(result?.meta);
    const day = t => clock(t).date;
    const rows = stamps.map((t, i) => ({ date: day(t), low: lows[i] }))
      .filter(x => typeof x.low === "number");
    if (rows.length < 2) return null;
    const today = rows[rows.length - 1], prior = rows[rows.length - 2];
    return { dayLow: today.low, priorLow: prior.low, lowerLow: today.low < prior.low,
             date: today.date, priorDate: prior.date };
  } catch {
    return null;
  }
}

// P0.1 — last LIVE intraday bar during a regular session, keyless. yahooChart reads the DAILY
// endpoint, whose meta.regularMarketPrice can lag or serve a SETTLED prior close for some
// exchanges — HKEX on the keyless feed most notably — which renders an OPEN market as a stale
// prior-close print (SMIC/Tencent/Hua Hong dark while Korea/Japan/Taiwan are live). When the
// daily quote is stale-while-open, callers refetch here: the 5-minute series carries the real
// intraday tick. Returns { price, ts, dayLow, dayHigh } from the last real bar, or null.
export async function yahooIntradayLast(symbol) {
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=5m&range=1d`;
    const r = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) return null;
    const result = (await r.json())?.chart?.result?.[0];
    const stamps = result?.timestamp || [];
    const q = result?.indicators?.quote?.[0] || {};
    const closes = q.close || [], lows = q.low || [], highs = q.high || [];
    for (let i = stamps.length - 1; i >= 0; i--) {
      if (typeof closes[i] === "number") {
        const lo = lows.filter(v => typeof v === "number");
        const hi = highs.filter(v => typeof v === "number");
        return {
          price: closes[i], ts: stamps[i],
          dayLow: lo.length ? Math.min(...lo) : null,
          dayHigh: hi.length ? Math.max(...hi) : null,
        };
      }
    }
    return null;
  } catch {
    return null;
  }
}

// D4 — dated daily closes over ~3 months → { date: close } map, for cross-name correlation.
// Different exchanges keep different calendars, so callers align on COMMON dates rather than by
// index. Returns {} on any failure (a missing leg drops out of the correlation, never guesses).
export async function yahooDailyMap(symbol, range = '3mo') {
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=${range}&events=split`;
    const r = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) return {};
    const result = (await r.json())?.chart?.result?.[0];
    const stamps = result?.timestamp || [];
    const closes = result?.indicators?.quote?.[0]?.close || [];
    const rows = [];
    for (let i = 0; i < stamps.length; i++) {
      if (typeof closes[i] === "number") rows.push({ date: new Date(stamps[i] * 1000).toISOString().slice(0, 10), close: closes[i] });
    }
    const map = {};
    for (const x of adjustSplits(rows, splitEvents(result))) map[x.date] = x.close;
    return map;
  } catch {
    return {};
  }
}

// Dated daily closes with Yahoo's dividend-adjusted close beside them ({ adj: {date: adjclose},
// close: {date: close} }) — a total-return series for the Signal Board's month-end rebalance row.
// adj is {} when the response carries no adjclose block. Returns both {} on any failure.
export async function yahooDailyAdjMap(symbol, range = '3mo') {
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=${range}&events=split`;
    const r = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) return { adj: {}, close: {} };
    const result = (await r.json())?.chart?.result?.[0];
    const stamps = result?.timestamp || [];
    const closes = result?.indicators?.quote?.[0]?.close || [];
    const adjs = result?.indicators?.adjclose?.[0]?.adjclose || [];
    const cRows = [], aRows = [];
    for (let i = 0; i < stamps.length; i++) {
      const d = new Date(stamps[i] * 1000).toISOString().slice(0, 10);
      if (typeof closes[i] === "number") cRows.push({ date: d, close: closes[i] });
      if (typeof adjs[i] === "number") aRows.push({ date: d, close: adjs[i] });
    }
    const splits = splitEvents(result), adj = {}, close = {};
    for (const x of adjustSplits(cRows, splits)) close[x.date] = x.close;
    for (const x of adjustSplits(aRows, splits)) adj[x.date] = x.close;
    return { adj, close };
  } catch {
    return { adj: {}, close: {} };
  }
}

// P2 — full daily OHLC bars, for ATR. yahooDailyMap above returns closes only, and true range
// needs the high, the low AND the previous close; yahooLowerLow already reads `.low` off this same
// block, so nothing new is being asked of the feed. Returns [{date, open, high, low, close}] oldest
// first, or [] on any failure — an empty series makes ATR null, which the guard panel renders as
// "no ATR for this symbol" rather than as a passing check.
//
// FOR FUTURES, PASS THE SPECIFIC CONTRACT (MGCZ26=F), NOT THE CONTINUOUS SYMBOL (GC=F). A roll gap
// is a discontinuity between two different instruments and true range scores it as a real day's
// move, inflating the ATR for a fortnight — the same fortnight in which the new contract is being
// sized.
export async function yahooDailyOHLC(symbol, range = "1y") {
  return (await yahooDailyOHLCDetailed(symbol, range)).bars;
}

// WHY THERE ARE TWO. The plain form above returns [] for a transport failure, an HTTP error, a
// ticker Yahoo has never heard of, and a symbol with genuinely no bars — four different problems
// with four different remedies, flattened into one empty array. Callers that only need bars keep
// using it; callers that have to TELL A USER why there are none use this and get the reason.
export async function yahooDailyOHLCDetailed(symbol, range = "1y") {
  const fail = (status, extra = {}) => ({ bars: [], ok: false, status, symbol, ...extra });
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=${range}&events=split`;
    const r = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: AbortSignal.timeout(8000) });
    // A 404 is Yahoo saying it does not know the ticker; a 429 or 5xx is Yahoo saying "not now".
    // The first is the user's to fix, the second is worth retrying, and conflating them is what
    // made a throttled minute look identical to a typo.
    if (!r.ok) return fail(r.status === 404 ? "no-data" : "fetch-failed", { httpStatus: r.status });
    const body = await r.json();
    if (body?.chart?.error) return fail("no-data", { error: String(body.chart.error?.description || "").slice(0, 160) });
    const result = body?.chart?.result?.[0];
    const stamps = result?.timestamp || [];
    const q = result?.indicators?.quote?.[0] || {};
    const clock = exchangeClock(result?.meta);
    const day = t => clock(t).date;
    const out = [];
    for (let i = 0; i < stamps.length; i++) {
      const o = q.open?.[i], h = q.high?.[i], l = q.low?.[i], c = q.close?.[i], v = q.volume?.[i];
      // Yahoo pads non-trading days with nulls. A bar missing ANY leg is dropped whole rather
      // than half-filled: a high without its low produces a true range that is not a range.
      // Volume is carried but NOT required — ATR never needs it, and a bar with a good range and
      // a missing volume is still a good bar. It rides along so the GEX module can compute a
      // dollar ADV without a second fetch of the same series.
      if ([h, l, c].every(x => typeof x === "number") && h >= l) {
        out.push({ date: day(stamps[i]), open: typeof o === "number" ? o : null, high: h, low: l, close: c,
                   volume: typeof v === "number" ? v : null });
      }
    }
    if (!out.length) return fail("no-data", { rawBars: stamps.length });
    const bars = adjustSplits(out, splitEvents(result));
    // WHAT THE FEED RESOLVED. The chart's meta names the instrument — "W&T Offshore, Inc." for
    // WTI — and its type. Carried so every screen that answers for a symbol can say which one it
    // answered for; see lib/tickerHints.js for why that came to matter.
    const meta = result?.meta || {};
    return { bars, ok: true, status: "ok", symbol, rawBars: stamps.length,
             name: meta.shortName || meta.longName || null, quoteType: meta.instrumentType || null,
             exchange: meta.exchangeName || null };
  } catch (e) {
    // A timeout is a fetch failure, not a missing symbol. AbortSignal.timeout throws TimeoutError.
    return fail("fetch-failed", { error: String(e?.name || e).slice(0, 60) });
  }
}

// ── A FUTURES DAY'S SETTLEMENT, FROM FIVE-MINUTE BARS ─────────────────────────
// The price at the end of the settlement window (`settleEt`, New York) and the 17:00 last trade,
// for one date: the close of the last five-minute bar that started before each. On 27–28 Oct the
// first came within a tick or two of every official settlement; the second was up to 223 points
// off on the Nasdaq. See lib/cta.js, THE CLOSE IS THE SETTLEMENT. Nulls when the series has none.
export async function yahooSettlePrices(symbol, date, settleEt) {
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=5m&range=5d`;
    const r = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) return null;
    const result = (await r.json())?.chart?.result?.[0];
    return { settle: priceBeforeEt(result, date, settleEt), last: priceBeforeEt(result, date, "17:00") };
  } catch { return null; }
}
// New York wall time from the zone itself, not the chart's gmtoffset: five days of bars can span a
// clock change, and the offset Yahoo sends is today's.
const NY_PARTS = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
export function priceBeforeEt(result, date, hhmm) {
  const [H, M] = String(hhmm).split(":").map(Number), cut = H * 60 + M;
  const stamps = result?.timestamp || [], c = result?.indicators?.quote?.[0]?.close || [];
  let best = null;
  for (let i = 0; i < stamps.length; i++) {
    const p = Object.fromEntries(NY_PARTS.formatToParts(new Date(stamps[i] * 1000)).map(x => [x.type, x.value]));
    if (`${p.year}-${p.month}-${p.day}` !== date || +p.hour * 60 + +p.minute >= cut) continue;
    if (typeof c[i] === "number") best = c[i];
  }
  return best;
}

// ── A FUTURES DAY'S 17:00 CLOSE, FROM HOURLY BARS ─────────────────────────────
// Kept for the dollar index, which has no settlement.
// In the Globex evening Yahoo's daily bar for the finished day carries the live price (lib/cta.js
// closesForModel). Its 17:00 close is still in the hourly series: the last hourly bar of that date
// that started before 17:00 New York. Null when the series has none.
export async function yahooCloseBefore(symbol, date, { hourEt = 17 } = {}) {
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=60m&range=5d`;
    const r = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) return null;
    const result = (await r.json())?.chart?.result?.[0];
    return closeBeforeFrom(result, date, hourEt);
  } catch { return null; }
}
export function closeBeforeFrom(result, date, hourEt = 17) {
  const stamps = result?.timestamp || [], q = result?.indicators?.quote?.[0] || {};
  const clock = exchangeClock(result?.meta);
  let best = null;
  for (let i = 0; i < stamps.length; i++) {
    const local = clock(stamps[i]);
    if (local.date !== date || local.hour >= hourEt) continue;
    if (typeof q.close?.[i] === "number") best = q.close[i];
  }
  return best;
}

// ── THE FIRST HOUR ───────────────────────────────────────────────────────────
// The 09:30–10:30 New York hourly bar per session: { date: { open, close } }. The trend-day test
// of 8 Oct found the first hour the strongest tell of a clean day (and the one our own 25 days
// agreed with). Yahoo serves two years of hourly bars at most. Today's bar is included once it
// exists — that is the point of it.
export async function yahooFirstHour(symbol, range = "3mo") {
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=60m&range=${range}`;
    const r = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) return {};
    return firstHourFrom((await r.json())?.chart?.result?.[0]);
  } catch { return {}; }
}
export function firstHourFrom(result) {
  const stamps = result?.timestamp || [], q = result?.indicators?.quote?.[0] || {}, clock = exchangeClock(result?.meta);
  const out = {};
  for (let i = 0; i < stamps.length; i++) {
    const local = clock(stamps[i]);
    if (local.hour !== 9 || local.minute !== 30) continue;
    const d = local.date;
    if (out[d] || !Number.isFinite(q.open?.[i]) || !Number.isFinite(q.close?.[i])) continue;
    out[d] = { open: q.open[i], close: q.close[i] };
  }
  return out;
}

// ── DAILY CLOSES, AND ONLY CLOSES ────────────────────────────────────────────
// For anything that reads a close as a close (the ratio cards, the factor panel). Two corrections
// to the raw chart, both seen on 6 Oct 2026:
//   • A FINISHED session's bar can come back with a null close for hours after the bell, while the
//     chart's own meta already carries the official close (regularMarketPrice, stamped 16:00 ET).
//     That bar is filled from the meta — the same number the exchange printed — rather than the
//     series silently ending a day early.
//   • A session STILL TRADING has a bar whose "close" is the last trade. It is dropped, so a
//     ratio is never computed from one leg's live price against another's settled one.
// hh:mm New York on `date` (YYYY-MM-DD), in UTC ms. The offset is read from the time zone, not
// assumed, so it holds across the 1 Nov change.
export function nyAtUtc(date, hh, mm = 0) {
  const [y, m, d] = String(date).split("-").map(Number);
  if (!y || !m || !d) return null;
  for (const off of [4, 5]) {
    const t = Date.UTC(y, m - 1, d, hh + off, mm);
    const h = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "2-digit", hourCycle: "h23" }).format(new Date(t));
    if (+h === hh) return t;
  }
  return null;
}

export async function yahooDailyCloses(symbol, range = "1y", { now = Date.now() } = {}) {
  const fail = (status, extra = {}) => ({ closes: [], ok: false, status, symbol, ...extra });
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=${range}`;
    const r = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) return fail(r.status === 404 ? "no-data" : "fetch-failed", { httpStatus: r.status });
    const body = await r.json();
    if (body?.chart?.error) return fail("no-data", { error: String(body.chart.error?.description || "").slice(0, 160) });
    const result = body?.chart?.result?.[0];
    const meta = result?.meta || {};
    const stamps = result?.timestamp || [];
    const closes = result?.indicators?.quote?.[0]?.close || [];
    const clock = exchangeClock(meta);
    const day = t => clock(t).date;
    const out = [];
    for (let i = 0; i < stamps.length; i++) if (typeof closes[i] === "number") out.push([day(stamps[i]), closes[i]]);
    // The session the meta describes, and whether it has finished.
    const mt = meta.regularMarketTime, end = meta.currentTradingPeriod?.regular?.end;
    const lastStamp = stamps.length ? stamps[stamps.length - 1] : null;
    if (lastStamp != null && typeof mt === "number") {
      const d = day(lastStamp);
      // ── A DAY THAT RUNS ROUND THE CLOCK ──
      // For futures, the dollar index and FX the feed's "regular" period is the whole calendar
      // day (00:00–23:59 New York), so the test below held a SETTLED Friday back until 00:15 ET
      // Saturday — the factor panel read "→ 2026-10-15" on the morning of 17 Oct because CL, Brent,
      // gold and DXY had no 16th yet, and its calendar is where every factor has a close. Those
      // markets settle at 17:00 New York (CME and ICE alike), so that is when their day is done —
      // with one window kept out: Monday to Thursday the Globex evening reopens at 18:00 and the
      // feed writes its live prices into the bar just settled (lib/cta.js, THE GLOBEX EVENING), so
      // from 18:00 to midnight the old rule stands. Friday has no evening session.
      const start = meta.currentTradingPeriod?.regular?.start;
      const allDay = typeof start === "number" && typeof end === "number" && end - start >= 20 * 3600;
      const settledAt = allDay ? nyAtUtc(d, 17, 15) : null;
      const weekday = new Date(`${d}T12:00:00Z`).getUTCDay();
      const eveningAt = weekday >= 1 && weekday <= 4 ? nyAtUtc(d, 18, 0) : null;
      const settledWindow = settledAt != null && now >= settledAt && (eveningAt == null || now < eveningAt);
      // ── A PERIOD FOR A LATER DAY ──
      // After midnight New York the feed already describes the NEXT session as current (measured
      // 20 Nov 2026 at 03:38 ET: QQQ's period was Friday 14:30–21:00Z, its last bar Thursday). Judged
      // against Friday's close, Thursday's settled bar read as unfinished and was dropped, so every
      // stock and index series ended a day early from midnight to the close — the factor panel said
      // "closes to 11-18" all Friday morning. A bar whose day is before the period's day is done.
      const laterPeriod = typeof end === "number" && day(end) > d;
      const finished = laterPeriod || settledWindow || (typeof end === "number" ? mt >= end || now / 1000 >= end + 15 * 60 : false);
      const has = out.length && out[out.length - 1][0] === d;
      if (!finished && has) out.pop();
      else if (finished && !has && typeof meta.regularMarketPrice === "number" && day(mt) === d) out.push([d, meta.regularMarketPrice]);
    }
    if (!out.length) return fail("no-data", { rawBars: stamps.length });
    return { closes: out, ok: true, status: "ok", symbol, name: meta.shortName || meta.longName || null };
  } catch (e) {
    return fail("fetch-failed", { error: String(e?.name || e).slice(0, 60) });
  }
}

// Several symbols, staggered — the same 120ms spacing lib/routes/prices.js uses, because the keyless
// endpoint starts refusing a burst and a refused fetch here silently becomes a missing ATR.
// Sequential on purpose: this runs for a handful of open rows, not a universe.
export async function yahooDailyOHLCBatch(symbols = [], range = "1y", gapMs = 120) {
  const out = {};
  const list = [...new Set((symbols || []).filter(Boolean))];
  for (let i = 0; i < list.length; i++) {
    if (i > 0) await new Promise(r => setTimeout(r, gapMs));
    out[list[i]] = await yahooDailyOHLC(list[i], range);
  }
  return out;
}

export async function yahooPrePost(symbol) {
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}`
      + `?interval=5m&range=1d&includePrePost=true`;
    const r = await fetch(url, {
      headers: { "User-Agent": UA, Accept: "application/json" },
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) return null;
    const result = (await r.json())?.chart?.result?.[0];
    const meta = result?.meta;
    const base = meta?.regularMarketPrice;
    const regTs = meta?.regularMarketTime;
    if (base == null || regTs == null) return null;

    const ts = result?.timestamp || [];
    const closes = result?.indicators?.quote?.[0]?.close || [];
    // Walk back to the last traded bar; it's extended-hours only if it printed AFTER
    // the regular session close.
    for (let i = ts.length - 1; i >= 0; i--) {
      if (typeof closes[i] === "number") {
        return ts[i] > regTs ? { price: closes[i], ts: ts[i], base } : null;
      }
    }
    return null;
  } catch {
    return null;
  }
}

// Intraday (or daily) bars for one symbol, ascending, nulls dropped: [{ t (epoch s), o, h, l, c }].
// Yahoo serves 15m bars for up to 60 days and 60m for up to two years. [] on any failure.
export async function yahooBars(symbol, { range = "1mo", interval = "15m" } = {}) {
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=${interval}&range=${range}`;
    const r = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) return [];
    const result = (await r.json())?.chart?.result?.[0];
    const ts = result?.timestamp || [], q = result?.indicators?.quote?.[0] || {};
    const out = [];
    for (let i = 0; i < ts.length; i++) {
      if (typeof q.close?.[i] !== "number") continue;
      out.push({ t: ts[i], o: q.open?.[i] ?? null, h: q.high?.[i] ?? null, l: q.low?.[i] ?? null, c: q.close[i] });
    }
    return out;
  } catch {
    return [];
  }
}

// ── DIVIDEND HISTORY (2 Dec 2026, lib/uaeIncome.js) ──────────────────────────
// The keyless chart endpoint with events=div: every cash dividend in the range, by ex-date, in the
// listing's currency, plus the last price. { price, currency, divs: [{ date, amount }] } or null.
export async function yahooDividends(symbol, { range = '10y', fetchImpl = fetch } = {}) {
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1mo&range=${range}&events=div`;
    const r = await fetchImpl(url, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) return null;
    const res = (await r.json())?.chart?.result?.[0];
    if (!res?.meta) return null;
    const divs = Object.values(res.events?.dividends || {})
      .map(d => ({ date: new Date(d.date * 1000).toISOString().slice(0, 10), amount: +d.amount }))
      .filter(d => Number.isFinite(d.amount) && d.amount > 0)
      .sort((a, b) => a.date.localeCompare(b.date));
    return { price: typeof res.meta.regularMarketPrice === 'number' ? res.meta.regularMarketPrice : null, currency: res.meta.currency || null, divs };
  } catch {
    return null;
  }
}
