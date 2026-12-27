// lib/uaeAnnouncements.js — DFM / ADX company news for the UAE basket, to Stu's private channel
// (brief of 2 Dec 2026), and the income panel's data.
//
// WHERE EACH COMES FROM, checked 2 Dec 2026:
//   DFM  the exchange's own disclosure feed (api2.dfm.ae/efsah/v1, the JSON the DFM website reads):
//        results, board meetings, dividend decisions, AGMs, contracts — per company, with a link.
//   ADX  adx.ae answers automated clients with a Cloudflare challenge. That is a wall: it is not
//        worked around (no browser, cookies or proxies). ADX names are covered instead by:
//   TradingView's public scanner: a dividend appears there as "upcoming" once declared, with its
//        ex-date, amount and pay date — for DFM and ADX alike. A new upcoming dividend is posted as a
//        declaration and becomes the CONFIRMED ex-date (it replaces the estimate).
//   TradingView's public headlines for ADX names, kept only when they are about dividends, results,
//        board or general-assembly meetings or contracts.
//
// One line per item to the PRIVATE channel (lib/discord.js privateWebhookFromEnv) — never the event
// channel. The first run only records what is there, so the channel is not flooded with history.
import { UAE_BASKET, tvDividend, TV_DIV_FIELDS, incomeRow, basket, aedOf } from './uaeIncome.js';
import { yahooDividends } from './yahoo.js';
import { kvGetJson, kvSetJson, kvConfigured, CONSOLE_KEY } from './kv.js';
import { DESK_RULES_KEY } from './deskRules.js';
import { derivePosition } from './positions.js';
import { PERF_KEY } from './performanceStore.js';
import HOLIDAYS from '../data/holidays.json' with { type: 'json' };
import { riskFreeRate } from './gexStore.js';

export const UAE_STATE_KEY = 'dvcap:uae:announce:v1';
export const UAE_YAHOO_KEY = 'dvcap:uae:yahoo:v1';
const YAHOO_TTL_MS = 6 * 3600 * 1000;
const UA = 'Mozilla/5.0 (compatible; dvcap/1.0)';
const UAE_CLOSED = HOLIDAYS?.UAE?.closed || [];
const KV = { get: kvGetJson, set: kvSetJson, on: kvConfigured };

// What an announcement is about, from its headline.
export function kindOf(text) {
  const t = String(text || '').toLowerCase();
  // "Distribution" alone can be part of a company name, not a payout: only a cash or profit
  // distribution counts (3 Dec 2026, press releases were posted as dividends).
  if (/dividend|bonus share|cash distribution|distribution of (cash|profits?|dividends?)|profit distribution/.test(t)) return 'dividend';
  if (/general assembly|\bagm\b|\begm\b/.test(t)) return 'agm';
  if (/board (of directors )?meeting|board meeting/.test(t)) return 'board';
  if (/financial (statements|results)|results|quarter|\bq[1-4]\b|\b9m\b|\bh[12]\b|annual report|profit|earnings|revenue|guidance/.test(t)) return 'results';
  if (/contract|award|agreement|acquisition|mou\b/.test(t)) return 'contract';
  return 'other';
}
const KIND_WORD = { dividend: 'dividend', agm: 'general assembly', board: 'board meeting', results: 'results', contract: 'contract', other: 'disclosure' };

// "Nov 12, 2026 11:35:27 AM" → ISO.
const dfmDate = (s) => { const t = Date.parse(String(s || '').replace(/(\d{1,2}:\d{2}:\d{2})\s*([AP]M)/i, '$1 $2') + ' GMT+0400'); return Number.isFinite(t) ? new Date(t).toISOString() : null; };

export function parseDfmFeed(j, item) {
  const rows = Array.isArray(j?.root) ? j.root : [];
  return rows.filter(r => r?.id && r?.headline).map(r => ({
    id: `dfm:${r.id}`, name: item.id, exchange: 'DFM', at: dfmDate(r.publication_date), headline: String(r.headline).trim(),
    kind: kindOf(r.headline), payDate: r.dividends_payment_date ? String(r.dividends_payment_date).slice(0, 10) : null,
    link: `https://www.dfm.ae/the-exchange/news-disclosures/disclosures/${r.id}`, source: 'DFM disclosure',
  }));
}

export async function fetchDfm(item, { fetchImpl = fetch, take = 10 } = {}) {
  const sym = item.tv.split(':')[1];
  const url = `https://api2.dfm.ae/efsah/v1/prototype_efsah?types=%20&announcement_type=Disclosure&symbol=${encodeURIComponent(sym)}&take=${take}&lang=en&cms_resources=true`;
  const r = await fetchImpl(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error(`DFM ${r.status}`);
  const text = (await r.text()).replace(/^\uFEFF/, '');
  return parseDfmFeed(JSON.parse(text), item);
}

export async function fetchTv(item, { fetchImpl = fetch } = {}) {
  const r = await fetchImpl(`https://scanner.tradingview.com/symbol?symbol=${encodeURIComponent(item.tv)}&fields=${TV_DIV_FIELDS}`, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`TradingView ${r.status}`);
  return tvDividend(await r.json());
}

// ADX names: TradingView headlines, kept only when they are about the company and one of the kinds
// that matter (not every ADNOC group story is ADNOC Distribution's).
export async function fetchTvHeadlines(item, { fetchImpl = fetch } = {}) {
  const r = await fetchImpl(`https://news-headlines.tradingview.com/v2/headlines?client=web&lang=en&symbol=${encodeURIComponent(item.tv)}`, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`TradingView news ${r.status}`);
  const j = await r.json();
  const tag = item.tv.split(':')[1].toLowerCase(), nm = item.name.toLowerCase();
  return (j?.items || []).filter(x => x?.id && x?.title).map(x => ({
    id: `tvn:${x.id}`, name: item.id, exchange: item.exchange, at: x.published ? new Date(x.published * 1000).toISOString() : null,
    headline: String(x.title).trim(), kind: kindOf(x.title), link: x.storyPath ? `https://www.tradingview.com${x.storyPath}` : null, source: `TradingView news (${x.provider || 'provider'})`,
  })).filter(x => x.kind !== 'other' && (x.headline.toLowerCase().startsWith(`${tag}:`) || x.headline.toLowerCase().includes(nm)));
}

// The channel line: name, what, and the ex-date / amount for a dividend.
export function lineOf(x) {
  const div = x.kind === 'dividend' && (x.exDate || x.amount) ? ` — ex ${x.exDate || '?'}${x.amount ? `, AED ${x.amount}` : ''}${x.payDate ? `, pay ${x.payDate}` : ''}` : '';
  return `🇦🇪 ${x.name} · ${KIND_WORD[x.kind] || 'disclosure'}: ${x.headline}${div}${x.link ? ` <${x.link}>` : ''}`;
}

// One run: every basket name, its new items, the confirmed ex-dates. `post(lines)` delivers.
export const POST_MAX_AGE_DAYS = 3;
export async function runAnnouncements({ kv = KV, now = new Date(), fetchImpl = fetch, post = null, items: list = UAE_BASKET } = {}) {
  if (!kv.on()) return { ok: false, why: 'Redis not configured' };
  const st = (await kv.get(UAE_STATE_KEY).catch(() => null)) || { seen: {}, confirmed: {}, items: [], tvUpcoming: {}, seeded: false };
  const fresh = [], errors = [];
  for (const item of list) {
    if (item.exchange === 'DFM') {
      try { fresh.push(...(await fetchDfm(item, { fetchImpl }))); } catch (e) { errors.push(`${item.id}: ${String(e.message).slice(0, 30)}`); }
    } else {
      try { fresh.push(...(await fetchTvHeadlines(item, { fetchImpl }))); } catch (e) { errors.push(`${item.id} news: ${String(e.message).slice(0, 30)}`); }
    }
    try {
      const tv = await fetchTv(item, { fetchImpl });
      const up = tv?.upcoming;
      if (up?.exDate && st.tvUpcoming[item.id] !== up.exDate) {
        st.tvUpcoming[item.id] = up.exDate;
        st.confirmed[item.id] = { exDate: up.exDate, amount: up.amount, payDate: up.payDate, source: 'TradingView (declared)', at: now.toISOString() };
        fresh.push({ id: `tvdiv:${item.id}:${up.exDate}`, name: item.id, exchange: item.exchange, at: now.toISOString(), headline: 'dividend declared', kind: 'dividend',
          exDate: up.exDate, amount: up.amount, payDate: up.payDate, link: `https://www.tradingview.com/symbols/${item.tv.replace(':', '-')}/`, source: 'TradingView' });
      }
    } catch (e) { errors.push(`${item.id} dividend: ${String(e.message).slice(0, 30)}`); }
  }
  const news = fresh.filter(x => !st.seen[x.id]);
  // SEEN IS DATED BY WHEN dvcap FIRST SAW IT (3 Dec 2026). Dated by the headline's own publish date,
  // anything published more than 400 days ago was pruned on the next run and posted again, hourly.
  const today0 = now.toISOString().slice(0, 10);
  for (const x of news) st.seen[x.id] = today0;
  // Only recent news reaches the channel: TradingView's headline feed reaches back a year or more.
  const recent = news.filter(x => !x.at || now.getTime() - Date.parse(x.at) <= POST_MAX_AGE_DAYS * 864e5);
  // A confirmed ex-date in the past is history: dropped so the panel goes back to estimating.
  const today = now.toISOString().slice(0, 10);
  for (const [k, c] of Object.entries(st.confirmed)) if (c.exDate < today) delete st.confirmed[k];
  // Keep seen ids 400 days.
  const cutoff = new Date(now.getTime() - 400 * 864e5).toISOString().slice(0, 10);
  for (const [k, d] of Object.entries(st.seen)) if (d < cutoff) delete st.seen[k];
  const known = new Set((st.items || []).map(x => x.id));
  st.items = [...news.filter(x => !known.has(x.id)), ...(st.items || [])].sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 80);
  let posted = 0;
  if (st.seeded && recent.length && post) {
    const ok = await post(recent.slice(0, 15).map(lineOf)).catch(() => false);
    if (ok) posted = Math.min(recent.length, 15);
  }
  const seeding = !st.seeded;
  st.seeded = true;
  st.at = now.toISOString();
  await kv.set(UAE_STATE_KEY, st);
  // Counts only: this answer reaches the scheduler's log.
  return { ok: true, names: list.length, fresh: news.length, recent: recent.length, posted, seeding, errors: errors.length };
}

// The panel: one row per name, plus AED rows on the console the basket does not list.
async function yahooCached(item, { kv, fetchImpl }) {
  const cache = (await kv.get(UAE_YAHOO_KEY).catch(() => null)) || {};
  const hit = cache[item.id];
  if (hit?.at && Date.now() - Date.parse(hit.at) < YAHOO_TTL_MS) return hit.data;
  const data = await yahooDividends(item.yahoo, { fetchImpl }).catch(() => null);
  if (data) { cache[item.id] = { at: new Date().toISOString(), data }; await kv.set(UAE_YAHOO_KEY, cache).catch(() => null); }
  return data || hit?.data || null;
}

export async function uaeIncomePayload({ kv = KV, now = new Date(), fetchImpl = fetch, rf = riskFreeRate } = {}) {
  const today = now.toISOString().slice(0, 10);
  const [st, consoleDoc, desk, perf] = kv.on()
    ? await Promise.all([kv.get(UAE_STATE_KEY), kv.get(CONSOLE_KEY), kv.get(DESK_RULES_KEY), kv.get(PERF_KEY)].map(p => p.catch(() => null)))
    : [null, null, null, null];
  const rows = (Array.isArray(consoleDoc?.rows) ? consoleDoc.rows : []).map(r => ({ ...r, derived: derivePosition(r.fills || [], { multiplier: r.multiplier, side: r.side }) }));
  const out = [];
  for (const item of UAE_BASKET) {
    const [yahoo, tv] = await Promise.all([item.yahoo ? yahooCached(item, { kv, fetchImpl }) : null, fetchTv(item, { fetchImpl }).catch(() => null)]);
    const lastNews = (st?.items || []).find(x => x.name === item.id) || null;
    out.push(incomeRow(item, { yahoo, tv, rows, desk, confirmed: st?.confirmed?.[item.id] || null, today, closed: UAE_CLOSED, lastNews: lastNews ? { at: lastNews.at, headline: lastNews.headline, kind: lastNews.kind, link: lastNews.link } : null }));
  }
  // Received this year: the Flex statement's dividend cash for UAE listings.
  const uaeSyms = new Set(UAE_BASKET.flatMap(i => [i.id, i.tv.split(':')[1]]));
  const received = Object.values(perf?.divs || {}).filter(d => d.currency === 'AED' || uaeSyms.has(String(d.symbol).split('.')[0]));
  for (const r of out) { const mine = received.filter(d => String(d.symbol).split('.')[0] === r.id || (r.id === 'EAND' && /ETISALAT|EAND/.test(d.symbol))); r.receivedYtdAed = mine.filter(d => d.date.startsWith(today.slice(0, 4))).reduce((a, d) => a + (aedOf(d) || 0), 0) || null; }
  const upcoming = out.filter(r => r.next?.exDate && r.next.exDate >= today).map(r => ({ date: r.next.exDate, what: `${r.name} ex-dividend${r.next.estimated ? ' (estimated)' : ''}`, kind: 'ex' }));
  const closures = UAE_CLOSED.filter(d => d >= today).slice(0, 8).map(d => ({ date: d, what: 'DFM / ADX closed', kind: 'closed' }));
  const tentative = (HOLIDAYS?.UAE?.tentative || []).filter(t => (t.date || t) >= today).slice(0, 6).map(t => ({ date: t.date || t, what: `${t.name || 'UAE holiday'} (tentative)`, kind: 'tentative' }));
  // THE BENCHMARK: the US 3-month bill — AED is pegged to the dollar, so cash in AED earns about it.
  const bill = await Promise.resolve().then(() => rf()).catch(() => null);
  return {
    ok: true, asOf: now.toISOString(), rows: out, basket: basket(out, { received, today }),
    benchmark: { label: 'US 3-month T-bill (AED is pegged to USD)', pct: bill?.rate != null ? Math.round(bill.rate * 10000) / 100 : null, source: bill?.source || null },
    calendar: [...upcoming, ...closures, ...tentative].sort((a, b) => a.date.localeCompare(b.date)).slice(0, 20),
    news: (st?.items || []).slice(0, 20), announcedAt: st?.at || null,
    sources: 'Yahoo (DFM dividend history) · TradingView scanner (all names; amounts converted from USD at 3.6725) · DFM disclosures · ADX: TradingView only — adx.ae shows automated clients a Cloudflare challenge',
  };
}

// For the Book connector's holdings news: the last week's items, words only.
export async function holdingsNews({ kv = KV, now = new Date() } = {}) {
  if (!kv.on()) return null;
  const st = await kv.get(UAE_STATE_KEY).catch(() => null);
  const since = new Date(now.getTime() - 7 * 864e5).toISOString();
  return (st?.items || []).filter(x => String(x.at) >= since).slice(0, 20).map(x => ({ name: x.name, exchange: x.exchange, at: x.at, kind: x.kind, headline: x.headline, exDate: x.exDate ?? null, amount: x.amount ?? null, ...(x.amount != null ? { ccy: 'AED' } : {}), link: x.link, source: x.source }));
}
