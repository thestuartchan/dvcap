// lib/bookRiskFeed.js — gathers what the Risk view needs (lib/bookRisk.js) and caches it: Book v2's
// rows, the broker's NLV, each option leg's greeks, and 6 months of daily closes for every
// underlying, the benchmark and the currencies held (betas and FX rates). Dependencies are passed
// in, so the route (api/flex-sync.js ?book2=risk) supplies KV, the greeks feed and Yahoo.
//
// Closes are read once a New York day and kept (BOOK2_RISK_PX_KEY); the view itself for a few
// minutes (BOOK2_RISK_KEY), and rebuilt early when the book changes or `fresh` is asked for.
// PRIVATE: positions and NLV, the signed-in Book page only. Logs carry counts, never names.
import { riskView, legsOf, yahooSymbolOf, fxSymbolsOf, seriesSummary, ratesFrom, BENCH, BOOK2_RISK_KEY, BOOK2_RISK_PX_KEY, RISK_TTL_S } from './bookRisk.js';
import { CURRENCIES } from './fxrates.js';

const nyDate = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(d);

async function inBatches(items, n, fn) {
  const out = [];
  for (let i = 0; i < items.length; i += n) out.push(...await Promise.all(items.slice(i, i + n).map(fn)));
  return out;
}

// get(key), set(key, value, ttlSeconds?), greeksFor(spec) → {ok, greeks, source, asOf}, closesFor(sym) → {date: close}
export async function bookRiskPayload({ get, set, greeksFor, closesFor, shadowKey, noteKey, fresh = false, now = new Date() } = {}) {
  const shadow = await get(shadowKey).catch(() => null);
  if (!shadow?.rows) return { ok: false, why: 'the new book has not run yet: the next IBKR sync builds it' };
  const at = now.toISOString();
  if (!fresh) {
    const c = await get(BOOK2_RISK_KEY).catch(() => null);
    if (c?.ok && c.shadowAt === shadow.at && Date.parse(c.at) > now.getTime() - RISK_TTL_S * 1000) return { ...c, cached: true };
  }
  const rows = shadow.rows.filter(r => r?.derived?.status === 'open');

  // Closes: every underlying's series, the benchmark's and the currencies'.
  const want = [...new Set([BENCH, ...rows.map(yahooSymbolOf).filter(Boolean), ...fxSymbolsOf(rows)])].sort();
  const today = nyDate(now);
  let stored = await get(BOOK2_RISK_PX_KEY).catch(() => null);
  const missing = stored?.date === today ? want.filter(s => !stored.series?.[s]) : want;
  if (missing.length) {
    const fetched = {};
    const benchCloses = await closesFor(BENCH).catch(() => ({}));
    await inBatches(missing.filter(s => s !== BENCH), 6, async (s) => { fetched[s] = await closesFor(s).catch(() => ({})); });
    fetched[BENCH] = benchCloses;
    const keep = stored?.date === today ? { ...stored.series } : {};
    const fxSyms = new Set(Object.values(CURRENCIES).map(c => c.symbol).filter(Boolean));
    for (const [s, closes] of Object.entries(fetched)) {
      if (!closes || !Object.keys(closes).length) continue;
      const sum = seriesSummary(closes, benchCloses, s);
      keep[s] = fxSyms.has(s) ? { last: sum.last, lastDate: sum.lastDate } : sum;
    }
    stored = { date: today, at, series: keep };
    await set(BOOK2_RISK_PX_KEY, stored).catch(() => {});
  }
  const px = stored?.series || {};
  const { rates, sources } = ratesFrom(px);

  // Greeks for every option leg held.
  const spec = [...new Set(rows.flatMap(r => legsOf(r).map(l => l.key)))].sort().join(',');
  const g = spec ? await greeksFor(spec).catch(() => null) : null;

  // NLV, converted to USD when the account's base is another currency.
  const note = await get(noteKey).catch(() => null);
  const nav = note?.nav || null;
  const navCcy = String(nav?.currency || 'USD').toUpperCase();
  const nlv = nav?.value != null ? (navCcy === 'USD' ? nav.value : (rates[navCcy] > 0 ? nav.value / rates[navCcy] : null)) : null;

  const view = riskView({ rows, greeks: g?.greeks || {}, px, rates, rateSources: sources, nlv, now: at });
  const out = { ...view, at, shadowAt: shadow.at, asOf: shadow.asOf || null,
    nav: nav ? { asOf: nav.asOf || null, currency: navCcy, missing: nav.missing || null } : null,
    greeks: g ? { source: g.source || null, asOf: g.asOf || null, missing: (g.missing || []).length } : null,
    closes: { date: stored?.date || null, symbols: Object.keys(px).length } };
  await set(BOOK2_RISK_KEY, out, RISK_TTL_S * 4).catch(() => {});
  console.log(`book2 risk: ${view.lines} lines · ${view.excluded.length} left out · closes ${missing.length ? 'read' : 'kept'}`);
  return out;
}
