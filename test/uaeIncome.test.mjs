// test/uaeIncome.test.mjs — the UAE dividend basket and its announcements (lib/uaeIncome.js,
// lib/uaeAnnouncements.js). Made-up figures; fetches are faked.
import { tvDividend, divStats, incomeRow, uaeSessionsBetween, bookFor, basket, AED_PER_USD } from '../lib/uaeIncome.js';
import { kindOf, parseDfmFeed, lineOf, runAnnouncements } from '../lib/uaeAnnouncements.js';
import { parseDividends } from '../lib/performance.js';

let pass = 0, fail = 0;
const eq = (n, g, w) => { const a = JSON.stringify(g), b = JSON.stringify(w);
  if (a === b) { pass++; console.log(`✅ ${n}`); } else { fail++; console.log(`❌ ${n}  got ${a} want ${b}`); } };
const unix = (d) => Date.parse(`${d}T12:00:00Z`) / 1000;

// ── TRADINGVIEW: USD AMOUNTS, AED PRICE ──
{
  const t = tvDividend({ close: 3, currency: 'AED', dividends_yield_current: 6, dps_common_stock_prim_issue_fy: 0.05, dividend_ex_date_recent: unix('2026-10-15'), dividend_amount_recent: 0.02,
    dividend_ex_date_upcoming: unix('2027-04-14'), dividend_amount_upcoming: 0.03, dividend_payment_date_upcoming: unix('2027-05-01') });
  eq('amounts converted at the peg; dates read', [t.dpsFy, t.recent.amount, t.recent.exDate, t.upcoming.exDate, t.upcoming.amount, t.upcoming.payDate],
    [Math.round(0.05 * AED_PER_USD * 1e4) / 1e4, Math.round(0.02 * AED_PER_USD * 1e4) / 1e4, '2026-10-15', '2027-04-14', Math.round(0.03 * AED_PER_USD * 1e4) / 1e4, '2027-05-01']);
  eq('no price: nothing', tvDividend({ code: 'symbol_not_exists' }), null);
}

// ── HISTORY ──
const DIVS = [['2022-04-10', 0.05], ['2022-10-10', 0.05], ['2023-04-10', 0.06], ['2023-10-10', 0.06], ['2024-04-10', 0.07], ['2024-10-10', 0.07], ['2025-04-10', 0.08], ['2025-10-10', 0.08], ['2026-04-10', 0.09], ['2026-10-10', 0.09]].map(([date, amount]) => ({ date, amount }));
{
  const s = divStats(DIVS, { today: '2026-12-02' });
  eq('trailing 12 months, twice a year', [s.ttm, s.perYear], [0.18, 2]);
  eq('3-year growth on calendar-year totals (2022 → 2025)', s.growth3y, Math.round((Math.pow(0.16 / 0.10, 1 / 3) - 1) * 1e4) / 1e4);
  eq('next ex-date: the last rolled forward six months, estimated', s.next, { exDate: '2027-04-10', estimated: true, amount: 0.09 });
  eq('no history: all null', divStats([], { today: '2026-12-02' }).ttm, null);
}

// ── SESSIONS AND THE BOOK ──
eq('UAE sessions: weekdays, less closures', uaeSessionsBetween('2026-12-01', '2026-12-08', ['2026-12-02', '2026-12-03']), 3);
const ITEM = { id: 'ZZZ', name: 'Zed', exchange: 'DFM', yahoo: 'ZZZ.AE', tv: 'DFM:ZZZ' };
const ROWS = [
  { id: 'a', symbol: 'ZZZ.AE', currency: 'AED', derived: { status: 'open', qty: 1000, avgCost: 2.5 }, levels: [{ kind: 'buy', at: 2.4 }] },
  { id: 'b', symbol: 'QQQ', derived: { status: 'open', qty: 1, avgCost: 1 } },
];
const DESK = { positions: [{ deskId: 'zzz', name: 'ZZZ', rules: [{ id: 'add1', kind: 'add', level: 2.45 }, { id: 'tp', kind: 'tp', level: 4 }] }] };
eq('held lots and working levels, console and Desk, highest first', bookFor(ITEM, { rows: ROWS, desk: DESK }), { held: [{ id: 'a', qty: 1000, avgCost: 2.5 }], levels: [{ at: 2.45, from: 'desk', id: 'add1' }, { at: 2.4, from: 'console' }] });

// ── ONE ROW ──
{
  const r = incomeRow(ITEM, { yahoo: { price: 3, divs: DIVS }, tv: { price: 3, yieldPct: 6.1 }, rows: ROWS, desk: DESK, today: '2027-03-30', closed: [] });
  eq('yield and yield on cost from the trailing figure', [r.ttm, r.yieldPct, r.held.yieldOnCost, r.held.incomePerYear], [0.18, 6, 7.2, 180]);
  eq('the ex-date is estimated, 8 sessions out (30 Mar → Sat 10 Apr): the working buy is flagged', [r.next.estimated, r.sessionsToEx, /a fill before it captures the payout/.test(r.exFlag)], [true, 8, true]);
  const c = incomeRow(ITEM, { yahoo: { price: 3, divs: DIVS }, rows: [], today: '2026-12-02', confirmed: { exDate: '2027-03-20', amount: 0.1 } });
  eq('a declaration overwrites the estimate', [c.next.exDate, c.next.estimated], ['2027-03-20', false]);
  const adx = incomeRow({ id: 'YYY', name: 'Why', exchange: 'ADX', yahoo: null, tv: 'ADX:YYY' }, { tv: { price: 10, dpsFy: 0.6, recent: { exDate: '2026-03-11', amount: 0.6 } }, today: '2026-12-02' });
  eq('ADX: no history, said so; the fiscal-year dividend stands in', [adx.ttm, adx.yieldPct, /annual report/.test(adx.manual), adx.history.length], [0.6, 6, true, 1]);
  const b = basket([r, adx], { received: [{ date: '2027-01-05', amountLocal: 90, amount: 24.51 }], today: '2027-03-30' });
  eq('basket: held yield, income, received this year', [b.heldYieldPct, b.incomePerYear, b.receivedYtdAed, b.receivedCount], [6, 180, 90, 1]);
  const b2 = basket([r, adx], { received: [{ date: '2027-01-05', amountLocal: 90, amount: 24.51, currency: 'AED' }, { date: '2027-01-06', amountLocal: 10, amount: 10, currency: 'USD' }], today: '2027-03-30' });
  eq('a dividend paid in dollars is turned into dirhams at the peg, not added as if it were', b2.receivedYtdAed, 126.73);
}

// ── ANNOUNCEMENTS ──
eq('kinds from the headline', ['Board of Directors decision to distribute cash dividends', 'Financial statements for the 3rd QTR of 2026', 'Invitation to the General Assembly', 'Board meeting date', 'Award of a major contract', 'Change of auditor']
  .map(kindOf), ['dividend', 'results', 'agm', 'board', 'contract', 'other']);
{
  const items = parseDfmFeed({ root: [{ id: 'x1', publication_date: 'Nov 12, 2026 11:35:27 AM', headline: 'Cash dividend distribution', dividends_payment_date: '2026-12-10T00:00:00' }] }, ITEM);
  eq('a DFM disclosure: id, Dubai time, kind, pay date, link', [items[0].id, items[0].at, items[0].kind, items[0].payDate, items[0].link], ['dfm:x1', '2026-11-12T07:35:27.000Z', 'dividend', '2026-12-10', 'https://www.dfm.ae/the-exchange/news-disclosures/disclosures/x1']);
  eq('one line: name, what, ex-date and amount, link', lineOf({ name: 'ZZZ', kind: 'dividend', headline: 'dividend declared', exDate: '2027-04-14', amount: 0.11, payDate: '2027-05-01', link: 'https://x' }),
    '🇦🇪 ZZZ · dividend: dividend declared — ex 2027-04-14, AED 0.11, pay 2027-05-01 <https://x>');
}
{
  const store = {}; const kv = { on: () => true, get: async (k) => store[k] ?? null, set: async (k, v) => { store[k] = v; } };
  let feed = [{ id: 'a', publication_date: 'Nov 01, 2026 10:00:00 AM', headline: 'Financial statements for Q3' }];
  let upcoming = null;
  const fetchImpl = async (url) => {
    if (url.includes('dfm.ae')) return { ok: true, text: async () => '﻿' + JSON.stringify({ root: feed }) };
    if (url.includes('scanner')) return { ok: true, json: async () => ({ close: 3, ...(upcoming ? { dividend_ex_date_upcoming: unix(upcoming), dividend_amount_upcoming: 0.03 } : {}) }) };
    return { ok: true, json: async () => ({ items: [] }) };
  };
  const sent = []; const post = async (lines) => { sent.push(...lines); return true; };
  const one = await runAnnouncements({ kv, fetchImpl, post, items: [ITEM], now: new Date('2026-12-02T08:00:00Z') });
  eq('first run: records what is there, posts nothing', [one.seeding, one.posted, sent.length], [true, 0, 0]);
  feed = [{ id: 'b', publication_date: 'Dec 02, 2026 12:00:00 PM', headline: 'Board decision to distribute cash dividends' }, ...feed];
  upcoming = '2026-12-20';
  const two = await runAnnouncements({ kv, fetchImpl, post, items: [ITEM], now: new Date('2026-12-02T09:00:00Z') });
  eq('second run: the new disclosure and the declared dividend, posted to the private channel', [two.fresh, two.posted, sent.length], [2, 2, 2]);
  eq('the declaration becomes the confirmed ex-date', store['dvcap:uae:announce:v1'].confirmed.ZZZ.exDate, '2026-12-20');
  const three = await runAnnouncements({ kv, fetchImpl, post, items: [ITEM], now: new Date('2026-12-02T10:00:00Z') });
  eq('nothing new: nothing posted again', [three.fresh, sent.length], [0, 2]);
  eq('"Acme Distribution" is a company, not a payout', [kindOf('Acme Distribution launches a battery-swapping station'), kindOf('Board approves cash distribution of AED 0.10')], ['other', 'dividend']);
  // Old headlines: recorded, never posted; and never posted again an hour later.
  const oldFeed = async (u) => (u.includes('dfm') ? { ok: true, text: async () => JSON.stringify({ root: [{ id: 'old1', publication_date: 'Sep 30, 2025 10:00:00 AM', headline: 'Financial statements for Q2 2025' }] }) } : fetchImpl(u));
  const o1 = await runAnnouncements({ kv, fetchImpl: oldFeed, post, items: [ITEM], now: new Date('2026-12-02T12:00:00Z') });
  const o2 = await runAnnouncements({ kv, fetchImpl: oldFeed, post, items: [ITEM], now: new Date('2026-12-02T13:00:00Z') });
  eq('a year-old item is recorded, not posted, and not offered again next hour', [o1.fresh, o1.posted, o2.fresh, sent.length], [1, 0, 0, 2]);
  const quiet = await runAnnouncements({ kv, fetchImpl: async (u) => (u.includes('dfm') ? { ok: true, text: async () => JSON.stringify({ root: [{ id: 'c', publication_date: 'Dec 02, 2026 1:00:00 PM', headline: 'x' }] }) } : fetchImpl(u)), post: null, items: [ITEM], now: new Date('2026-12-02T11:00:00Z') });
  eq('no private webhook: stored, never sent anywhere', [quiet.fresh, quiet.posted], [1, 0]);
}

// ── DIVIDENDS RECEIVED (IBKR statement) ──
eq('dividend cash by symbol, local and base; withholding and summaries skipped', parseDividends(`<CashTransactions>
  <CashTransaction type="Dividends" symbol="ZZZ" amount="90" currency="AED" fxRateToBase="0.2723" reportDate="20270105" transactionID="5" />
  <CashTransaction type="Withholding Tax" symbol="ZZZ" amount="-1" currency="AED" fxRateToBase="0.2723" reportDate="20270105" transactionID="6" />
  <CashTransaction type="Dividends" symbol="ZZZ" amount="90" currency="AED" levelOfDetail="SUMMARY" reportDate="20270105" />
  </CashTransactions>`), [{ id: 'd:5', date: '2027-01-05', symbol: 'ZZZ', currency: 'AED', amountLocal: 90, amount: 24.51 }]);

// ── AN EXTRA PAYMENT IS NOT YIELD (20 Dec 2026) ──
{
  // An annual March payer that paid a one-off in November: the special is left out and shown.
  const A = [['2022-03-31', 0.15], ['2023-03-31', 0.25], ['2024-04-30', 0.5], ['2025-03-31', 1.0], ['2026-03-31', 1.0], ['2026-11-13', 0.5]].map(([date, amount]) => ({ date, amount }));
  const s = divStats(A, { today: '2026-12-20' });
  eq('the November one-off is extra; trailing is the ordinary dividend', [s.ttm, s.ttmAll, s.extra], [1, 1.5, [{ date: '2026-11-13', amount: 0.5 }]]);
  eq('…the rhythm stays annual and the next estimate follows March, not the one-off', [s.perYear, s.next.exDate, s.next.amount], [1, '2027-03-31', 1]);
  eq('a steady semi-annual payer has nothing extra', divStats(DIVS, { today: '2026-12-02' }).extra, []);
  eq('too little history to know the usual months: nothing called extra', divStats(A.slice(-3), { today: '2026-12-20' }).extra, []);
  const row = incomeRow({ ...ITEM }, { yahoo: { divs: A, price: 14.5 }, today: '2026-12-20' });
  eq('the row yields on the ordinary dividend and says what it left out', [row.yieldPct, !!row.extra, /10\.34%/.test(row.extraNote || '')], [6.9, true, true]);
}

console.log(fail ? `\n❌ ${fail} FAILED (${pass} passed)` : `\n✅ ALL ${pass} PASSED`);
process.exit(fail ? 1 : 0);
