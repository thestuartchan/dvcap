// test/bookExposure.test.mjs — what the book is carrying, in delta.
import { US_CASH_EQUIVALENTS } from '../lib/cashEquivalents.js';
import { bookExposure, positionExposure, parseOptionSymbol, contractKey, equityDelta, isCashLike, byUnderlying,
         trendRead, EXPOSURE_LIMITS, LEVERAGED_ETF, TREND_MIN } from '../lib/bookExposure.js';
import { pickCboeGreeks } from '../lib/cboe.js';

let pass = 0, fail = 0;
const ok = (n, c) => { if (c) { pass++; console.log(`✅ ${n}`); } else { fail++; console.log(`❌ ${n}`); } };
const eq = (n, g, w) => { const a = JSON.stringify(g), b = JSON.stringify(w);
  if (a === b) { pass++; console.log(`✅ ${n}`); } else { fail++; console.log(`❌ ${n}  got ${a} want ${b}`); } };
const near = (n, g, w, tol) => ok(`${n} (${g} ≈ ${w})`, g != null && Math.abs(g - w) <= tol);

const NOW = new Date('2026-09-10T20:00:00Z');

// ── THE LIVE ACCOUNT, 2026-09-10 ────────────────────────────────────────────
// Broker leverage line 0.74×. Premium at risk $41,269 on a $210,335 NLV. Delta-notional ~$737,000
// — 3.5× NLV. The broker's own figure understates directional exposure by roughly five times,
// because it counts long options at PREMIUM rather than at DELTA.
const NLV = 210335;
const ROWS = [
  { symbol: 'QQQ   261016C00730000', qty: 20, multiplier: 100, livePrice: 20.6, assetCategory: 'OPT' },
  { symbol: 'AVGO  261016C00390000', qty: 10, multiplier: 100, livePrice: 14.0, assetCategory: 'OPT' },
  { symbol: 'XLE   270115C00055000', qty: 5,  multiplier: 100, livePrice: 8.2,  assetCategory: 'OPT' },
  { symbol: 'AAPU', qty: 1000, livePrice: 36.5 },
];
const GREEKS = {
  'QQQ|2026-10-16|C|730':  { delta: 0.352, theta: -0.25, vega: 0.55, gamma: 0.006 },
  'AVGO|2026-10-16|C|390': { delta: 0.28,  theta: -0.18, vega: 0.40 },
  'XLE|2027-01-15|C|55':   { delta: 0.90,  theta: -0.01, vega: 0.10 },
};
const SPOTS = { QQQ: 709, AVGO: 357, XLE: 64, AAPU: 36.5 };
const book = bookExposure({ rows: ROWS, greeks: GREEKS, underlyings: SPOTS, nlv: NLV, now: NOW });

{
  // THE FINDING. One option line carrying more than twice the account.
  const qqq = book.lines.find(l => l.symbol.startsWith('QQQ'));
  near('the QQQ line carries about $499,000', qqq.deltaNotional, 499000, 1500);
  eq('which is 2.37× NLV on its own', +(qqq.deltaNotional / NLV).toFixed(2), 2.37);
  near('the book carries about $700,000 in delta', book.deltaNotional, 700000, 5000);
  ok('while premium is a fraction of it', book.premium < book.deltaNotional / 5);
  eq('the state is over the ceiling', book.state, 'OVER CEILING');
  ok('and the ratio is far past it', book.ratio > EXPOSURE_LIMITS.ceiling);

  // EST. BOOK VOL IS WHAT THE COLOUR KEYS OFF, not the delta multiple: the same delta-notional is
  // twice as risky when underlying vol doubles, so a fixed multiple is wrong across regimes.
  near('estimated book volatility is about 60%', Math.round(book.bookVol * 100), 60, 2);
  near('a one-sigma year is about ±$126k', book.oneSd, 126000, 3000);
  eq('the assumptions behind it are stated', [book.limits.underlyingVol, book.limits.correlation], [0.18, 0.75]);

  // Every breach is named, with the number it was judged against.
  ok('the ceiling breach is named', book.breaches.some(b => /over the 1.5× ceiling/.test(b)));
  ok('the single-name cap too, per underlying at 10%', book.breaches.some(b => /over the 10% single-name cap/.test(b)));
  ok('and the theta ceiling', book.breaches.some(b => /over the 0.25% ceiling/.test(b)));
  ok('and the vol target', book.breaches.some(b => /above the 20–25% target/.test(b)));
  eq('the largest line is flagged by name', book.largest.symbol.trim(), 'QQQ   261016C00730000'.trim());
  ok('QQQ is on the exempt list: the largest line, shown and not flagged', !book.largest.overCap && !book.overCap.some(o => o.symbol === 'QQQ'));
  eq('the names over 10% of NLV', book.overCap.map(o => o.symbol).sort(), ['AAPU', 'AVGO', 'XLE']);
  near('theta is about 0.33% of NLV per day', book.thetaPct, 0.33, 0.02);
}

// ── LEVERAGED ETFs ──────────────────────────────────────────────────────────
// AAPU is 2× AAPL. Counted at 1.0 the book understates by the whole leveraged half.
{
  const aapu = book.lines.find(l => l.symbol === 'AAPU');
  eq('AAPU is counted at 2× delta', aapu.delta, 2);
  eq('so it carries $73,000, not $36,500', aapu.deltaNotional, 73000);
  ok('and the source of the multiple is stated', /leveraged-etf/.test(aapu.deltaSource));
  eq('an ordinary equity is 1×', equityDelta('AAPL').delta, 1);
  // ── CASH LEGS CARRY NO MARKET DELTA ──
  // USFR at 1.0 delta put a quarter of NLV into delta-notional as if a T-bill wrapper moved with the market.
  eq('a cash-like ETF is 0×, and says why', equityDelta('USFR'), { delta: 0, source: 'cash-like ETF' });
  ok('the table names the usual T-bill wrappers', ['USFR', 'SGOV', 'BIL', 'SHV'].every(isCashLike) && US_CASH_EQUIVALENTS.length >= 8);
  eq('a stated delta still wins over the cash table', equityDelta('USFR', 0.1).source, 'row');
  {
    const rows = [{ symbol: 'USFR', qty: 1058, livePrice: 50.46 }, { symbol: 'QQQ', qty: 100, livePrice: 712 }];
    const book = bookExposure({ rows, nlv: 212000, underlyings: { USFR: 50.46, QQQ: 712 } });
    eq('the cash leg is held out of delta-notional', book.deltaNotional, 71200);
    eq('and named with its value and share of NLV', [book.cashLegs.symbols, book.cashLegs.value, book.cashLegs.pctNlv], [['USFR'], 53386.68, 25.2]);
    eq('so the ratio is the book that moves', book.ratio, 0.34);
  }
  eq('an inverse fund keeps its sign', equityDelta('SQQQ').delta, -3);
  // A ROW MAY STATE ITS OWN. The table only fills a gap — the same reasoning as lib/futures.js,
  // where a wrong default is worse than a missing one.
  eq('a stated multiple wins over the table', equityDelta('AAPU', 1.5), { delta: 1.5, source: 'row' });
  ok('the table is not empty and carries both directions',
     Object.keys(LEVERAGED_ETF).length > 5 && Object.values(LEVERAGED_ETF).some(v => v < 0));
}

// ── A LINE THE FEED DID NOT CARRY IS NAMED, NEVER DROPPED ───────────────────
// A book total that quietly omits its largest position is the failure this tile exists to fix.
{
  const blind = bookExposure({ rows: ROWS, greeks: { 'AVGO|2026-10-16|C|390': GREEKS['AVGO|2026-10-16|C|390'] },
                               underlyings: SPOTS, nlv: NLV, now: NOW });
  eq('two option lines have no published greek', blind.unpriced.length, 2);
  ok('and they are named', blind.unpriced.some(u => u.symbol.startsWith('QQQ')));
  ok('with the reason', /no published delta/.test(blind.unpriced[0].why));
  // Their premium still counts — what is withheld is the delta, not the position.
  eq('their premium is still in the total', blind.premium, book.premium);
  ok('but their delta is not', blind.deltaNotional < book.deltaNotional);
  // No underlying price is a different reason, and says so.
  const noSpot = bookExposure({ rows: [ROWS[0]], greeks: GREEKS, underlyings: {}, nlv: NLV, now: NOW });
  ok('a missing underlying is its own reason', /no underlying price/.test(noSpot.unpriced[0].why));
}

// ── OPTION SYMBOLS ──────────────────────────────────────────────────────────
// A misread strike is a silent order-of-magnitude error in every number below it.
{
  eq('the OCC 21-character form', parseOptionSymbol('QQQ   261016C00730000'),
     { root: 'QQQ', expiry: '2026-10-16', type: 'call', strike: 730, form: 'occ' });
  eq('unpadded', parseOptionSymbol('QQQ261016C00730000').strike, 730);
  eq('a fractional strike survives', parseOptionSymbol('SPY   261016P00612500').strike, 612.5);
  eq('a put is a put', parseOptionSymbol('SPY   261016P00612500').type, 'put');
  eq('the compact form', parseOptionSymbol('AVGO 261016C390').strike, 390);
  eq('an ISO date form', parseOptionSymbol('XLE 2027-01-15 C55').expiry, '2027-01-15');
  eq('a human form', parseOptionSymbol("QQQ OCT 16'26 730 C").strike, 730);
  eq('a bare equity ticker is not an option', parseOptionSymbol('AAPL'), null);
  eq('and neither is nothing', parseOptionSymbol(''), null);
  eq('the key is stable across forms',
     contractKey(parseOptionSymbol('QQQ   261016C00730000')), contractKey(parseOptionSymbol('QQQ 261016C730')));
}

// ── DAYS TO EXPIRY AND DISTANCE TO STRIKE, KEPT FROM THE ORIGINAL SPEC ──────
{
  const l = positionExposure(ROWS[0], { greek: GREEKS['QQQ|2026-10-16|C|730'], underlying: 709, now: NOW });
  eq('days to expiry', l.dte, 36);
  near('distance to strike, in per cent', l.distanceToStrikePct, 2.96, 0.05);
  eq('premium is quantity × mark × contract size', l.premium, 41200);
  near('theta is per day, in money', l.theta, -500, 1);
  eq('and vega is per vol point', l.vega, 1100);
}

// ── THE TREND IS THE MOST IMPORTANT ROW ─────────────────────────────────────
// One reading says where the book is. The series says it arrived there gradually without anyone
// deciding to — which is what exposure creep looks like and what a point-in-time number cannot show.
{
  const days = (vals) => vals.map((ratio, i) => ({ date: `2026-08-${String(i + 1).padStart(2, '0')}`, ratio }));
  const rising = trendRead(days([2.1, 2.3, 2.6, 2.9, 3.2, 3.5]));
  eq('a rising series is named as rising', rising.dir, 'rising');
  eq('with the arrow', rising.arrow, '▲');
  ok('and the two ends', /2\.1× → 3\.5×/.test(rising.note));
  eq('falling is falling', trendRead(days([3.5, 3.0, 2.6, 2.2, 1.8])).dir, 'falling');
  eq('and a flat book is flat', trendRead(days([2.0, 2.02, 1.98, 2.01, 2.0])).dir, 'flat');
  // A DIRECTION IS NOT CLAIMED OFF TOO FEW READINGS.
  const thin = trendRead(days([2.1, 3.5]));
  eq('two readings claim nothing', thin.available, false);
  ok('and say how many are needed', /2 of 5 daily readings/.test(thin.note));
  eq('the minimum is a named constant', TREND_MIN, 5);
  // Today's live ratio wins over the last stored close — the stored row is this morning's.
  eq('today overrides the last stored reading', trendRead(days([2.1, 2.2, 2.3, 2.4, 2.5]), 3.5).to, 3.5);
}

// ── THRESHOLDS ARE CONFIGURABLE, AND THE READING SAYS WHICH IT USED ─────────
// Judgement calls calibrated to a ~$210k personal account, not universal constants.
{
  eq('the shipped defaults are the decided ones (6 Oct): 1.0 target · 1.2 + 0.3 · 1.5 · 10% · theta 0.25%',
     [EXPOSURE_LIMITS.target, EXPOSURE_LIMITS.positionMax, EXPOSURE_LIMITS.swingMax, EXPOSURE_LIMITS.ceiling,
      EXPOSURE_LIMITS.singleNamePct, EXPOSURE_LIMITS.thetaPctPerDay],
     [1.0, 1.2, 0.3, 1.5, 10, 0.25]);
  const loose = bookExposure({ rows: ROWS, greeks: GREEKS, underlyings: SPOTS, nlv: NLV,
                               limits: { ceiling: 5.0, positionMax: 5.0, swingMax: 5.0, singleNamePct: 300, thetaPctPerDay: 1.0 }, now: NOW });
  ok('a raised ceiling is respected', loose.state !== 'OVER CEILING');
  eq('and no cap breach is reported', loose.overCap.length, 0);
  eq('the reading carries the limits it was judged against', loose.limits.ceiling, 5.0);

  // The bands, walked.
  const at = (dn) => bookExposure({ rows: [{ symbol: 'SPY', qty: dn / 100, livePrice: 100 }],
                                    greeks: {}, underlyings: { SPY: 100 }, nlv: 100000, now: NOW }).state;
  eq('at 0.8× the book is conservative', at(80000), 'CONSERVATIVE');
  eq('at 1.0× it is on target', at(100000), 'TARGET');
  eq('at 1.2× still on target — the position limit is not crossed', at(120000), 'TARGET');
  eq('at 1.3× the position book is over 1.2×: elevated', at(130000), 'ELEVATED');
  eq('and past 1.5× it is over the ceiling', at(170000), 'OVER CEILING');
  // The swing bucket over its 0.3× is amber even with the total inside 1.5×.
  const sw = bookExposure({ rows: [{ symbol: 'SPY', qty: 1000, livePrice: 100 }, { symbol: 'TQQQ', qty: 133, livePrice: 100 }],
                            greeks: {}, underlyings: {}, nlv: 100000, now: NOW });
  eq('swing 0.4× over its 0.3×, total 1.4×: elevated, and said why', [sw.ratio <= 1.5, sw.state, sw.breaches.some(b => /swing bucket .* over its 0.3× limit/.test(b))], [true, 'ELEVATED', true]);
}

// ── NOTHING TO MEASURE IS NOT A ZERO ────────────────────────────────────────
{
  eq('an empty book renders nothing', bookExposure({ rows: [], nlv: NLV }).available, false);
  const noNlv = bookExposure({ rows: ROWS, greeks: GREEKS, underlyings: SPOTS, nlv: null, now: NOW });
  eq('without an account value there is no ratio', noNlv.ratio, null);
  eq('and no state to claim', noNlv.state, 'UNKNOWN');
  ok('but the delta-notional is still a real number', noNlv.deltaNotional > 0);
  // Closed rows are not carried.
  eq('a closed row is not in the book',
     bookExposure({ rows: [{ symbol: 'AAPL', qty: 0, livePrice: 200 }], nlv: NLV }).available, false);
}

// ── THE GREEKS ARE THE EXCHANGE'S, NOT OURS ─────────────────────────────────
// A modelled delta carries an assumed rate and an assumed dividend and turns a summing exercise
// into a modelling one. CBOE publishes delta, gamma, theta and vega per contract on the same feed
// this board already reads for the gamma walls.
{
  const payload = { timestamp: '2026-09-10 20:05:00', data: { current_price: 709, options: [
    { option: 'QQQ261016C00730000', delta: 0.3375, gamma: 0.009, theta: -0.2028, vega: 0.8163, iv: 0.1812, open_interest: 19409, bid: 8.67, ask: 8.74, theo: 8.713 },
    // Zero open interest, and deep out of the band — parseCboe drops both, and both can be held.
    { option: 'QQQ261016C00900000', delta: 0.0011, gamma: 0.0, theta: -0.0002, vega: 0.01, iv: 0.32, open_interest: 0, bid: 0.01, ask: 0.03, theo: 0.02 },
    { option: 'QQQ261016P00600000', delta: -0.03, gamma: 0.001, theta: -0.04, vega: 0.2, iv: 0.28, open_interest: 500 },
  ] } };
  const all = pickCboeGreeks(payload);
  eq('every contract comes back when none is named', Object.keys(all.greeks).length, 3);
  // A POSITION DOES NOT STOP EXISTING BECAUSE NOBODY ELSE IS IN IT. parseCboe drops zero open
  // interest and anything outside the strike band; both are right for measuring the market's
  // gamma and wrong for looking up a contract someone holds.
  ok('a zero-open-interest contract is kept', !!all.greeks['QQQ|2026-10-16|C|900']);
  ok('and so is one far outside the band', all.greeks['QQQ|2026-10-16|C|900'].delta === 0.0011);
  const one = pickCboeGreeks(payload, ['QQQ|2026-10-16|C|730']);
  eq('naming a contract returns only it', Object.keys(one.greeks), ['QQQ|2026-10-16|C|730']);
  eq('with all four greeks', [one.greeks['QQQ|2026-10-16|C|730'].delta, one.greeks['QQQ|2026-10-16|C|730'].gamma,
      one.greeks['QQQ|2026-10-16|C|730'].theta, one.greeks['QQQ|2026-10-16|C|730'].vega],
     [0.3375, 0.009, -0.2028, 0.8163]);
  eq('the underlying comes with them', one.spot, 709);
  eq('and the stamp, because a risk number without one cannot be checked', one.asOf, '2026-09-10T20:05:00Z');
  eq('a put keeps its negative delta', all.greeks['QQQ|2026-10-16|P|600'].delta, -0.03);
  eq('an empty payload yields nothing rather than a zero', pickCboeGreeks({ data: { options: [] } }), null);
}

// ── PER UNDERLYING: A COVERED CALL IS A REDUCTION ────────────────────────────
{
  const rows = [
    { symbol: 'RKLB', qty: 200, livePrice: 40 },
    { symbol: 'RKLB  261016C00045000', qty: -2, multiplier: 100, livePrice: 2.1, assetCategory: 'OPT' },
    { symbol: 'INTC', qty: 30, livePrice: 110.9 },
    { symbol: 'INTC  261002C00115000', qty: 6, multiplier: 100, livePrice: 3.7, assetCategory: 'OPT' },
    { symbol: 'USFR', qty: 1000, livePrice: 50.4 },
  ];
  const greeks = { 'RKLB|2026-10-16|C|45': { delta: 0.5 }, 'INTC|2026-10-02|C|115': { delta: 0.42 } };
  const b = bookExposure({ rows, greeks, underlyings: { RKLB: 40, INTC: 110.9 }, nlv: 206358, now: NOW });
  const u = b.byUnderlying;
  eq('RKLB: 200 shares less the written call', [u.RKLB.shares, u.RKLB.options, u.RKLB.deltaNotional], [8000, -4000, 4000]);
  eq('…is 100 shares\' worth, under the shares alone', [u.RKLB.shareEquivalent, u.RKLB.shareEquivalent < 200], [100, true]);
  eq('INTC: shares and calls are one number', [u.INTC.shares, u.INTC.options, u.INTC.deltaNotional], [3327, 27946.8, 31273.8]);
  eq('…15.2% of NLV, 282 shares', [u.INTC.pctNlv, u.INTC.shareEquivalent], [15.2, 282]);
  eq('the cash-like leg is not an underlying', u.USFR, undefined);
  eq('unpriced lines are counted, not summed', byUnderlying([{ root: 'X', kind: 'option', unpriced: true, deltaNotional: null }]).X.unpriced, 1);
}

// ── TWO BUGS ON THE EXPOSURE TILE, 22 SEP 2026 ───────────────────────────────
// A: PREMIUM AT RISK $398,338 (187.9% of NLV) with one open option worth ~$5,200 — every share
//    and futures line's market value was being summed as premium.
// B: THETA/DAY $0 with an open long call and the greeks not yet in — an empty sum read as no decay.
{
  const rows = [
    { symbol: 'XLE   270115C00055000', qty: 5, multiplier: 100, livePrice: 10.41, assetCategory: 'OPT' },
    { symbol: 'INTC', qty: 30, livePrice: 110.9 },
    { symbol: '0008.HK', qty: 20000, livePrice: 3.96 },
    { symbol: 'MGC', qty: 2, multiplier: 10, livePrice: 4402 },
    { symbol: 'USFR', qty: 2100, livePrice: 50.4 },
  ];
  const noGreeks = bookExposure({ rows, greeks: {}, underlyings: { XLE: 64.4, INTC: 110.9, '0008.HK': 3.96, MGC: 4402 }, nlv: 212000, now: NOW });
  eq('A: premium at risk is the option alone — $5,205, 2.5% of NLV', [noGreeks.premium, noGreeks.premiumPct], [5205, 2.5]);
  eq('B: with an option open and no greek in, theta and vega are unknown, not zero', [noGreeks.theta, noGreeks.vega, noGreeks.greeksPending, noGreeks.optionLines], [null, null, true, 1]);
  const withGreeks = bookExposure({ rows, greeks: { 'XLE|2027-01-15|C|55': { delta: 0.9, theta: -0.0123, vega: 0.21 } }, underlyings: { XLE: 64.4, INTC: 110.9, '0008.HK': 3.96, MGC: 4402 }, nlv: 212000, now: NOW });
  eq('…and are summed once it arrives', [withGreeks.theta, withGreeks.vega, withGreeks.greeksPending], [-6.15, 105, false]);
  const noOptions = bookExposure({ rows: rows.filter(r => !r.assetCategory), greeks: {}, underlyings: { INTC: 110.9, '0008.HK': 3.96, MGC: 4402 }, nlv: 212000, now: NOW });
  eq('a book with no options has zero premium and zero theta, honestly', [noOptions.premium, noOptions.theta, noOptions.greeksPending], [0, 0, false]);
  // A futures row is a future, rooted at its family's parent, so MGC and GC are one underlying.
  const mgc = noGreeks.lines.find(l => l.symbol === 'MGC');
  eq('MGC is a future rooted at GC, with its delta-notional at the multiplier', [mgc.kind, mgc.root, mgc.deltaNotional, mgc.premium], ['future', 'GC', 88040, null]);
  eq('…and byUnderlying files it under GC', [noGreeks.byUnderlying.GC.deltaNotional, noGreeks.byUnderlying.GC.shares, noGreeks.byUnderlying.MGC], [88040, 88040, undefined]);
}

// ── THE TWO BUCKETS, AND 7709.HK AT ITS FACTOR ───────────────────────────────
{
  const rows = [
    { symbol: 'INTC', qty: 100, livePrice: 110.9, derived: { firstDate: '2026-08-01' } },
    { symbol: '7709.HK', qty: 800, livePrice: 39.6, derived: { firstDate: '2026-09-21' } },      // 2× — a swing trade, session 2
    { symbol: 'TQQQ', qty: 100, livePrice: 73, derived: { firstDate: '2026-09-15' } },            // swing, but open since the 15th: session 6
    { symbol: 'MNQ', qty: 1, multiplier: 2, livePrice: 30227, derived: { firstDate: '2026-09-22' } }, // index future, session 1
    { symbol: 'MGC', qty: 2, multiplier: 10, livePrice: 4402, derived: { firstDate: '2026-09-10' } },  // gold: the position book
  ];
  const now = new Date('2026-09-22T20:00:00Z');
  const b = bookExposure({ rows, greeks: {}, underlyings: { INTC: 110.9, '7709.HK': 39.6, TQQQ: 73, MNQ: 30227, MGC: 4402 }, nlv: 220000, now });
  const line = (sym) => b.lines.find(l => l.symbol === sym);
  eq('7709.HK ×800 is counted at 2× its market value', [line('7709.HK').delta, line('7709.HK').deltaNotional, line('7709.HK').bucket, line('7709.HK').sessionsHeld], [2, 63360, 'swing', 2]);
  eq('TQQQ open since the 15th is session 6: re-classified into the position book', [line('TQQQ').bucket, line('TQQQ').reclassified, line('TQQQ').sessionsHeld], ['position', true, 6]);
  eq('an index future held overnight is a swing trade', [line('MNQ').bucket, line('MNQ').deltaNotional], ['swing', 60454]);
  eq('gold and shares are the position book', [line('MGC').bucket, line('INTC').bucket], ['position', 'position']);
  eq('the buckets sum: position = INTC + MGC + TQQQ, swing = 7709 + MNQ', [b.buckets.positionUsd, b.buckets.swingUsd], [11090 + 88040 + 21900, 63360 + 60454]);
  ok('…and the reclassification is listed for the panel and the log', b.buckets.reclassified.length === 1 && b.buckets.reclassified[0].symbol === 'TQQQ');
  const b2 = bookExposure({ rows: rows.map(r => r.symbol === 'TQQQ' ? { ...r, bucket: 'position' } : r), greeks: {}, underlyings: { INTC: 110.9, '7709.HK': 39.6, TQQQ: 73, MNQ: 30227, MGC: 4402 }, nlv: 220000, now });
  eq('a row that says position is the position book and not a reclassification', [b2.lines.find(l => l.symbol === 'TQQQ').bucket, b2.buckets.reclassified.length], ['position', 0]);
}

// ── ONE CURRENCY: an HKD line is converted before it is summed ──
{
  const HKD = 7.8465;
  const toBase = (v, ccy) => (ccy === 'USD' ? v : ccy === 'HKD' ? v / HKD : null);
  const rowsX = [{ symbol: '0981.HK', currency: 'HKD', qty: 1000, livePrice: 61.3 }, { symbol: 'AAPL', currency: 'USD', qty: 10, livePrice: 250 }];
  const raw = bookExposure({ rows: rowsX, nlv: 215000 });
  const fx = bookExposure({ rows: rowsX, nlv: 215000, toBase });
  eq('without FX the HK line was summed as dollars (the bug)', raw.lines[0].deltaNotional, 61300);
  near('with FX it is HK$61,300 ÷ 7.8465', fx.lines[0].deltaNotional, 61300 / HKD, 0.01);
  near('…so the book ratio is the converted one', fx.ratio, +((61300 / HKD + 2500) / 215000).toFixed(2), 0.001);
  eq('a USD line is untouched', fx.lines[1].deltaNotional, 2500);
  const none = bookExposure({ rows: [{ symbol: '7203.T', currency: 'JPY', qty: 100, livePrice: 2500 }], nlv: 215000, toBase });
  eq('no rate: unpriced and named, never summed unconverted', [none.lines[0].deltaNotional, none.lines[0].unpriced, none.unpriced[0]?.why, none.deltaNotional], [null, true, 'no JPY exchange rate', 0]);
}

// The OSE micro Nikkei, priced in yen: converted, and exempt from the single-name cap like NKD.
{
  const rows = [{ symbol: 'N225MC', instrument: 'future', assetCategory: 'FUT', qty: -4, multiplier: 10, currency: 'JPY', livePrice: 50000, openedAt: '2026-11-02' }];
  const b = bookExposure({ rows, nlv: 100000, toBase: (a, c) => (c === 'JPY' ? a / 160 : a), now: new Date('2026-11-25T21:00:00Z') });
  const l = b.lines[0];
  eq('a yen future is converted to dollars', [l.kind, l.root, Math.round(l.deltaNotional)], ['future', 'N225MC', Math.round(-4 * 10 * 50000 / 160)]);
  eq('and is not a single-name breach', [b.overCap.length, b.breaches.some(x => /N225MC/.test(x))], [0, false]);
}
// A FEED WITH A MARK AND NO DELTA (2 Dec 2026): the leg is modelled from its mark, as the option row
// already does, instead of being counted unpriced. With no underlying price it stays unpriced.
{
  const now = new Date('2026-12-01T15:00:00Z');
  const rows = [{ symbol: 'ZZZ   261204C00100000', qty: 2, multiplier: 100, assetCategory: 'OPT' }];
  const g = { 'ZZZ|2026-12-04|C|100': { bid: 6.0, ask: 6.4 } };
  const b = bookExposure({ rows, greeks: g, underlyings: { ZZZ: 105 }, nlv: 100000, now });
  const l = b.lines[0];
  eq('mark but no delta: modelled, not unpriced', [l.unpriced, l.deltaSource], [false, 'modelled']);
  ok('an in-the-money call models a delta between 0.5 and 1', l.delta > 0.5 && l.delta < 1);
  eq('and the underlying line counts it', [b.byUnderlying.ZZZ.unpriced, b.byUnderlying.ZZZ.deltaNotional === l.deltaNotional], [0, true]);
  const noSpot = bookExposure({ rows, greeks: g, underlyings: {}, nlv: 100000, now });
  eq('no underlying price: still unpriced, and says why', [noSpot.lines[0].unpriced, noSpot.lines[0].unpricedWhy], [true, 'no published delta for this contract']);
  const pub = bookExposure({ rows, greeks: { 'ZZZ|2026-12-04|C|100': { delta: 0.7, bid: 6.0, ask: 6.4 } }, underlyings: { ZZZ: 105 }, nlv: 100000, now });
  eq('a published delta wins over the model', [pub.lines[0].delta, pub.lines[0].deltaSource], [0.7, 'exchange']);
}
console.log(fail ? `\n❌ ${fail} FAILED (${pass} passed)` : `\n✅ ALL ${pass} PASSED`);
process.exit(fail ? 1 : 0);
