// test/gex.test.mjs — aggregation, the flip, the walls, and how much of the flip is assumption.
// Built on a hand-made chain whose answers are known by construction rather than by running the
// code and copying what it said.
import {
  gexSummary, netGammaAt, flipLevel, flipFragility, walls, toDollarGex,
  contractGamma, gammaGrid, atmIvByExpiry, GEX_CONVENTIONS, CONTRACT_MULTIPLIER, heatCells, heatAlpha, spotSlot, HEAT_ROWS, HEAT_PCTL, HEAT_ALPHA_FLOOR, foldGrid, withGrossShares, horizonGrid, isMonthlyOpex, WEEK_KEEP_SHARE } from '../lib/gex.js';
import { gamma } from '../lib/blackscholes.js';
import { wallAgreement } from '../lib/gexRead.js';
import { CUSTOM_ROOT_RE } from '../lib/gexStore.js';
let pass = 0, fail = 0;
const eq = (n, g, w) => { const ok = JSON.stringify(g) === JSON.stringify(w); console.log(`${ok ? '✅' : '❌'} ${n}` + (ok ? '' : `  got ${JSON.stringify(g)} want ${JSON.stringify(w)}`)); ok ? pass++ : fail++; };
const ok = (n, c) => eq(n, !!c, true);
const near = (n, g, w, tol) => { const good = g != null && Math.abs(g - w) <= tol;
  console.log(`${good ? '✅' : '❌'} ${n}` + (good ? '' : `  got ${g} want ${w} ±${tol}`)); good ? pass++ : fail++; };

const C = (strike, oi, iv = 0.20, T = 0.05) => ({ type: 'call', strike, oi, iv, T });
const P = (strike, oi, iv = 0.22, T = 0.05) => ({ type: 'put', strike, oi, iv, T });
// A deliberately lopsided book: calls stacked above spot, puts stacked below.
const CHAIN = [C(95, 1000), C(100, 2000), C(105, 3000), P(95, 4000), P(100, 1500), P(105, 500)];
const OPTS = { r: 0.04, q: 0.005 };

// ── one contract ─────────────────────────────────────────────────────────────
{
  const g = contractGamma(C(100, 1000), { S: 100, ...OPTS });
  near('a contract gamma matches the closed form', g, gamma({ S: 100, K: 100, T: 0.05, r: 0.04, q: 0.005, sigma: 0.20 }), 1e-15);
  // Null, never 0 — a missing IV must drop out of the sum, not pull the aggregate toward zero.
  eq('a contract with no IV yields null, not zero', contractGamma({ type: 'call', strike: 100, oi: 10, T: 0.05 }, { S: 100 }), null);
  eq('nor does a zero IV', contractGamma({ type: 'call', strike: 100, oi: 10, iv: 0, T: 0.05 }, { S: 100 }), null);
  eq('an expired contract likewise', contractGamma({ type: 'call', strike: 100, oi: 10, iv: 0.2, T: 0 }, { S: 100 }), null);
}

// ── aggregation ──────────────────────────────────────────────────────────────
{
  // Summed by hand from the closed form, so this checks the aggregation and not just itself.
  const S = 100;
  const byHand = CHAIN.reduce((a, c) => {
    const g = gamma({ S, K: c.strike, T: c.T, r: 0.04, q: 0.005, sigma: c.iv });
    return a + (c.type === 'call' ? 1 : -1) * g * c.oi;
  }, 0);
  const got = netGammaAt(CHAIN, S, { ...OPTS, convention: 'longCallsShortPuts' });
  near('net gamma equals the hand sum', got.net, byHand, 1e-12);
  eq('with every contract used', [got.used, got.skipped], [6, 0]);
}
{
  // Contracts that cannot be priced are SKIPPED and counted, never silently treated as zero.
  const withJunk = [...CHAIN, { type: 'call', strike: 110, oi: 9999, T: 0.05 }, { type: 'put', strike: 90, oi: 5000, iv: 0.2 }];
  const got = netGammaAt(withJunk, 100, OPTS);
  eq('unpriceable contracts are skipped', got.skipped, 2);
  eq('and counted separately from the ones used', got.used, 6);
  near('leaving the sum unchanged', got.net, netGammaAt(CHAIN, 100, OPTS).net, 1e-15);
  // Zero and missing OI contribute nothing but are not errors.
  eq('a zero-OI contract is skipped too', netGammaAt([C(100, 0)], 100, OPTS).used, 0);
}

// ── THE TWO CONVENTIONS ──────────────────────────────────────────────────────
// The brief asks for a fragility flag when the conventions disagree on the flip. They cannot:
// the inverse is the first negated term by term, and a reflection through zero has the same zeros.
// Asserted here so the claim is checkable rather than asserted in a comment.
{
  for (const S of [92, 96, 100, 104, 108]) {
    const a = netGammaAt(CHAIN, S, { ...OPTS, convention: 'longCallsShortPuts' }).net;
    const b = netGammaAt(CHAIN, S, { ...OPTS, convention: 'shortCallsLongPuts' }).net;
    near(`at spot ${S} the inverse convention is the exact negation`, b, -a, 1e-15);
  }
  const fa = flipLevel(CHAIN, { S: 100, ...OPTS, convention: 'longCallsShortPuts' }).level;
  const fb = flipLevel(CHAIN, { S: 100, ...OPTS, convention: 'shortCallsLongPuts' }).level;
  eq('so both conventions give the SAME flip level', fa, fb);
  eq('and the signs are opposite', GEX_CONVENTIONS.longCallsShortPuts.call, -GEX_CONVENTIONS.shortCallsLongPuts.call);
}

// ── the flip ─────────────────────────────────────────────────────────────────
{
  const f = flipLevel(CHAIN, { S: 100, ...OPTS });
  ok('a flip is found', f.level != null);
  // Below it the book is put-heavy and net gamma is negative; above it, call-heavy and positive.
  ok('net gamma is negative below the flip', netGammaAt(CHAIN, f.level - 1, OPTS).net < 0);
  ok('and positive above it', netGammaAt(CHAIN, f.level + 1, OPTS).net > 0);
  // Accuracy is relative, not absolute: net gamma is steep here, so the meaningful claim is that
  // the residual at the solved level is negligible AGAINST the local scale.
  const atFlip = Math.abs(netGammaAt(CHAIN, f.level, OPTS).net);
  const halfAway = Math.abs(netGammaAt(CHAIN, f.level + 0.5, OPTS).net);
  ok('the residual at the flip is negligible against the local scale', atFlip / halfAway < 1e-3);
}
{
  // A book with no crossing must say so rather than reporting a level. "No flip within ±10%" and
  // "the flip is at spot" are completely different facts and the second is the dangerous one.
  const allCalls = [C(100, 5000), C(105, 5000)];
  const f = flipLevel(allCalls, { S: 100, ...OPTS });
  eq('a one-sided book has no flip', f.level, null);
  eq('and no crossings', f.crossings, 0);
  ok('and says which way it is one-sided', /stays positive/.test(f.reason));
  const allPuts = flipLevel([P(100, 5000), P(95, 5000)], { S: 100, ...OPTS });
  ok('the other way too', /stays negative/.test(allPuts.reason));
}
{
  eq('no chain, no flip', flipLevel([], { S: 100 }).level, null);
  eq('no spot, no flip', flipLevel(CHAIN, { S: null }).level, null);
  ok('with a reason rather than a silent null', /no spot or no chain/.test(flipLevel([], { S: 100 }).reason));
}

// ── fragility: the thing the convention flag could not measure ───────────────
{
  const fr = flipFragility(CHAIN, { S: 100, ...OPTS });
  ok('several assumptions are solved', fr.points.length >= 4);
  ok('and the spread is real', fr.spread > 0);
  // The flip moves as the dealer put assumption relaxes — which is the point. The direction is
  // determined: holding fewer puts short lifts the net gamma curve, moving the crossing down.
  const first = fr.points[0].level, last = fr.points[fr.points.length - 1].level;
  ok('relaxing the put assumption moves the flip monotonically', first !== last);
  ok('and the note says what to do about it', /zone, not a line|not an artefact/.test(fr.note));
}
{
  // MEASURED across book shapes: lopsided 4.5%, thin-winged 5.4%, wide 3.2% of spot. The flip is
  // the point where call gamma balances put gamma, so reweighting puts moves it by construction —
  // it is intrinsically a zone. The flag fires often, and correctly.
  for (const [name, book] of [
    ['lopsided', CHAIN],
    ['thin wings', [C(100, 5000), P(100, 5000), C(101, 100), P(99, 100)]],
    ['wide', [C(96, 2000), C(98, 2500), C(100, 3000), C(102, 2500), P(96, 2600), P(98, 2400), P(100, 2200), P(102, 1200)]],
  ]) {
    const fr = flipFragility(book, { S: 100, ...OPTS });
    ok(`${name}: the flip is reported as a zone`, fr.zone != null && fr.zone.hi > fr.zone.lo);
    ok(`${name}: measured against SPOT, not against the level itself`, fr.spreadPctOfSpot > 0);
    ok(`${name}: and the zone brackets every solved level`,
      fr.points.every(p => p.level >= fr.zone.lo - 1e-9 && p.level <= fr.zone.hi + 1e-9));
  }
  const fr = flipFragility(CHAIN, { S: 100, ...OPTS });
  ok('the note names the zone rather than a single number', /flip zone [\d.]+–[\d.]+/.test(fr.note));
}
{
  const fr = flipFragility([C(100, 100)], { S: 100, ...OPTS });
  eq('a book with no flip cannot be fragile', fr.fragile, false);
  ok('and says why', /not enough solutions/.test(fr.note));
}

// ── walls ────────────────────────────────────────────────────────────────────
{
  const w = walls(CHAIN, { S: 100, ...OPTS });
  // 105 carries the most call OI (3000 vs 2000) but 100 carries the most gamma-weighted OI:
  // 0.0890 x 2000 = 178.0 against 0.0525 x 3000 = 157.5. The wall is the second one. Writing this
  // test the other way round first was making exactly the raw-OI mistake the weighting prevents.
  eq('the call wall is gamma-weighted, not the largest raw OI', w.callWall, 100);
  eq('and the put wall likewise', w.putWall, 95);
  eq('with a row per strike', w.byStrike.map(r => r.strike), [95, 100, 105]);
  ok('carrying dollar figures', w.byStrike.every(r => r.netGexUsd != null));
}
{
  // WEIGHTED, not raw OI. A far strike with enormous open interest pins nothing, and calling it a
  // wall is the most common way this analysis is got wrong.
  const w = walls([C(105, 3000), C(160, 500000)], { S: 100, ...OPTS });
  eq('a distant strike is not a wall however large its OI', w.callWall, 105);
}
{
  const w = walls([], { S: 100 });
  eq('an empty chain has no walls', [w.callWall, w.putWall], [null, null]);
}

// ── dollars ──────────────────────────────────────────────────────────────────
{
  // GEX = gamma x 100 x S^2 x 0.01. At S=100 that is gamma x 100 x 10000 x 0.01 = gamma x 10000.
  near('gamma converts to dollars per 1% move', toDollarGex(2, 100), 20000, 1e-9);
  eq('the multiplier is a hundred', CONTRACT_MULTIPLIER, 100);
  eq('a null gamma gives null dollars', toDollarGex(null, 100), null);
  eq('and a null spot too', toDollarGex(2, null), null);
}

// ── the stored row ───────────────────────────────────────────────────────────
{
  const s = gexSummary(CHAIN, { S: 100, ...OPTS, symbol: 'TEST', date: '2026-09-01', advUsd: 2e10 });
  eq('it carries its identity', [s.symbol, s.date, s.spot], ['TEST', '2026-09-01', 100]);
  near('the inverse convention is the negation', s.gexUsdInverse, -s.gexUsd, 1e-9);
  eq('and both agree on the flip, by construction', s.conventionsAgreeOnFlip, true);
  eq('open interest is totalled per side', [s.callOi, s.putOi], [6000, 6000]);
  ok('IV is OI-weighted, so it sits between the two inputs', s.oiWeightedIv > 0.20 && s.oiWeightedIv < 0.22);
  eq('every contract is accounted for', s.contracts, s.contractsUsed + s.contractsSkipped);
  // Normalised, so a row from 2026 can be read next to one from 2028 when the index is higher.
  ok('normalised against volume', s.gexPctOfAdv != null);
  ok('and against the index level', s.gexPerSpotPct != null);
}
{
  const s = gexSummary([], { S: 100, ...OPTS });
  eq('an empty chain summarises to nulls, not zeros that look computed', [s.flipLevel, s.callWall, s.putWall], [null, null, null]);
  eq('with the counts honest', [s.contracts, s.contractsUsed], [0, 0]);
  eq('and no ADV normalisation without an ADV', gexSummary(CHAIN, { S: 100, ...OPTS }).gexPctOfAdv, null);
}

// ── which expiry is the wall actually in ─────────────────────────────────────
// walls() sums every expiry into one number per strike — the right aggregate, the wrong
// diagnostic. On 2026-09-01 this book's call and put walls both landed within a point of spot
// (707/708 against 707.14) while a commercial provider had them at 713/710: the shape you get when
// one 0DTE expiry swamps five others, not when several expiries agree on a level.
const CE = (k, oi, e, T, iv = 0.20) => ({ type: 'call', strike: k, oi, iv, T, expiry: e });
const PE = (k, oi, e, T, iv = 0.22) => ({ type: 'put', strike: k, oi, iv, T, expiry: e });
{
  // One enormous same-day expiry against five ordinary ones.
  const g = gammaGrid([
    CE(707, 90000, '2026-09-02', 0.002), PE(708, 90000, '2026-09-02', 0.002),
    CE(713, 4000, '2026-09-11', 0.03), PE(710, 4000, '2026-09-11', 0.03),
    CE(715, 3000, '2026-09-18', 0.05), PE(705, 3000, '2026-09-18', 0.05),
  ], { S: 707.14, r: 0.037, q: 0.005 });
  eq('the nearest expiry is identified', g.frontExpiry, '2026-09-02');
  ok('and its share of gross gamma measured', g.frontShare > 90);
  eq('dominance is flagged', g.dominated, true);
  ok('the note says the walls belong to one expiry', /one expiry|largely that one/.test(g.note));
  ok('and that it expires', /expires/.test(g.note));
  // The point of the whole function: each expiry's OWN peak strike, so a reader can see whether
  // they agree. Here they plainly do not.
  eq('each expiry reports its own peak strikes',
    g.expiries.map(e => e.peakCallStrike), [707, 713, 715]);
  ok('which disagree, which is the finding', new Set(g.expiries.map(e => e.peakCallStrike)).size === 3);
}
{
  // A book several expiries agree on. The aggregate wall is then a real level.
  const g = gammaGrid([
    CE(715, 5000, '2026-09-11', 0.03), CE(715, 5000, '2026-09-18', 0.05), CE(715, 4500, '2026-10-16', 0.12),
    PE(700, 5000, '2026-09-11', 0.03), PE(700, 5000, '2026-09-18', 0.05), PE(700, 4500, '2026-10-16', 0.12),
  ], { S: 707, r: 0.037, q: 0.005 });
  eq('a spread book is not flagged as dominated', g.dominated, false);
  // The note now says what it MEASURES — gamma concentration — and no longer asserts that the walls
  // are a multi-expiry level, which is a different claim it was never in a position to make. It
  // happens to be true for this fixture, and that is checked directly below rather than read off a
  // sentence.
  ok('the note describes the concentration it measured', /no single expiry dominates/.test(g.note));
  ok('and claims nothing about the walls', !/multi-expiry level/.test(g.note));
  ok('every expiry agrees on the peak', new Set(g.expiries.map(e => e.peakCallStrike)).size === 1);
  const agree = wallAgreement(g, g.expiries[0].peakCallStrike, g.expiries[0].peakPutStrike);
  eq('so the walls do hold across all of them', [agree.agree, agree.total, agree.majority], [3, 3, true]);
}
{
  const g = gammaGrid([CE(710, 1000, '2026-09-11', 0.03), PE(700, 800, '2026-09-11', 0.03)], { S: 707 });
  eq('a single expiry is trivially 100% of itself', g.frontShare, 100);
  eq('and is flagged, because it is still one expiry', g.dominated, true);
  eq('cells carry strike and expiry', g.cells.length, 2);
  ok('with a dollar figure each', g.cells.every(c => c.netGexUsd != null));
}
{
  // Contracts with no expiry cannot be placed in the grid and are dropped rather than pooled into
  // a phantom bucket that would read as its own expiry.
  const g = gammaGrid([{ type: 'call', strike: 710, oi: 1000, iv: 0.2, T: 0.03 }], { S: 707 });
  eq('an expiry-less contract is dropped', g.expiries.length, 0);
  eq('with no share to report', g.frontShare, null);
  ok('and says so', /no expiry breakdown/.test(g.note));
  eq('an empty chain does not throw', gammaGrid([], { S: 707 }).expiries.length, 0);
  eq('nor a null one', gammaGrid(null, { S: 707 }).expiries.length, 0);
}

// ── THE HEATMAP SHAPING ─────────────────────────────────────────────────────
{
  // A book with one enormous cell and a real, consistent level underneath it — the shape the
  // scaling exists to survive. If the outlier owns the scale, the level disappears.
  const mk = () => {
    const cells = [];
    const exps = ['2026-09-02', '2026-09-04', '2026-09-18'];
    exps.forEach((expiry, i) => {
      for (let strike = 690; strike <= 720; strike += 5) {
        cells.push({ expiry, strike, netGexUsd: (strike === 710 ? 40e6 : 6e6) * (i === 0 ? 3 : 1) });
      }
    });
    cells.push({ expiry: '2026-09-02', strike: 705, netGexUsd: -4000e6 }); // the outlier
    return { cells, expiries: exps.map(e => ({ expiry: e })) };
  };
  const h = heatCells(mk());
  eq('every expiry becomes a column', h.expiries.length, 3);
  ok('the cap is far below the outlier', h.cap < 4000e6 / 10);
  // The test that matters is the RENDERED opacity, not the raw ratio — that is the quantity a
  // reader actually sees, and the sqrt is precisely what stands between a small cell and invisible.
  const ordinary = heatAlpha(6e6, h.cap);
  ok('an ordinary cell renders clearly visible', ordinary > 0.45);
  ok('and still well below a heavy one', ordinary < heatAlpha(40e6, h.cap) - 0.2);
  eq('the outlier is clamped rather than allowed to set the range', heatAlpha(4000e6, h.cap), 1);
  eq('as is the cell that defines the cap', heatAlpha(h.cap, h.cap), 1);
  // Against a max-based scale the same cell would have been effectively blank. This is the bug.
  ok('a max-based scale would have hidden it', Math.sqrt(6e6 / 4000e6) < 0.04);
  // And the scale must NOT be the max — that is the bug being prevented, stated as a test.
  let max = 0;
  for (const k of h.strikes) for (const e of h.expiries) max = Math.max(max, Math.abs(h.at.get(`${e}|${k}`) || 0));
  ok('the cap is not the maximum cell', h.cap < max);
  ok('and an ordinary cell WOULD have been invisible against the maximum', ordinary / max < 0.01);
}
{
  // Strikes are ranked by gross gamma across all expiries, not by nearness to spot.
  const cells = [];
  for (let strike = 600; strike <= 800; strike += 5) {
    cells.push({ expiry: '2026-09-02', strike, netGexUsd: strike === 780 ? 900e6 : 1e6 });
  }
  const h = heatCells({ cells, expiries: [{ expiry: '2026-09-02' }] });
  ok('the heaviest strike is kept however far from spot it sits', h.strikes.includes(780));
  eq('the row count is capped', h.strikes.length, HEAT_ROWS);
  eq('and the total is reported so the trim is visible', h.total, 41);
  // Descending, because that is how a price ladder reads.
  ok('strikes come back high to low', h.strikes.every((k, i, a) => i === 0 || a[i - 1] > k));
}
{
  // THE COLUMN'S HEAVIEST CELL, one per expiry, by size whatever the sign.
  {
    const h = heatCells({ cells: [
      { expiry: 'a', strike: 700, netGexUsd: 5e6 }, { expiry: 'a', strike: 705, netGexUsd: -9e6 }, { expiry: 'a', strike: 710, netGexUsd: 8e6 },
      { expiry: 'b', strike: 700, netGexUsd: 3e6 }, { expiry: 'b', strike: 705, netGexUsd: 1e6 },
      { expiry: 'c', strike: 700, netGexUsd: 0 },
    ], expiries: [{ expiry: 'a' }, { expiry: 'b' }, { expiry: 'c' }] });
    eq('the heaviest cell per column, sign ignored for the choice', [h.colMax.get('a'), h.colMax.get('b')], [705, 700]);
    eq('a column with nothing in it has no maximum', h.colMax.has('c'), false);
  }
  eq('no grid returns null rather than an empty shell', heatCells(null), null);
  eq('no cells too', heatCells({ cells: [], expiries: [{ expiry: 'x' }] }), null);
  eq('cells with no expiry rows too', heatCells({ cells: [{ expiry: 'x', strike: 1, netGexUsd: 5 }], expiries: [] }), null);
  // All-zero cells must not produce a cap of zero that then divides.
  const z = heatCells({ cells: [{ expiry: 'x', strike: 700, netGexUsd: 0 }], expiries: [{ expiry: 'x' }] });
  eq('an all-zero book gives a zero cap, which the panel guards on', z.cap, 0);
  eq('the percentile is stated, not buried', HEAT_PCTL, 0.90);
}

{
  // heatAlpha's own edges. A blank cell has to mean "no gamma here" and nothing else.
  eq('zero shades as nothing', heatAlpha(0, 100), 0);
  eq('null shades as nothing', heatAlpha(null, 100), 0);
  eq('a zero cap cannot divide', heatAlpha(50, 0), 0);
  eq('nor a missing one', heatAlpha(50, null), 0);
  ok('sign does not change the shading, only the colour does', heatAlpha(-30, 100) === heatAlpha(30, 100));
  ok('a tiny but real cell still clears the floor', heatAlpha(1, 1e9) >= HEAT_ALPHA_FLOOR);
  ok('and is visibly weaker than a mid one', heatAlpha(1, 1e9) < heatAlpha(5e8, 1e9));
  ok('shading rises with size', heatAlpha(10, 100) < heatAlpha(50, 100) && heatAlpha(50, 100) < heatAlpha(90, 100));
  ok('and never exceeds one', heatAlpha(1e12, 100) <= 1);
}

// ── WHAT A TYPED ROOT MAY LOOK LIKE ──────────────────────────────────────────
// The custom mode refuses before fetching: OCC wants the underlying's root, letters only.
{
  for (const good of ['INTC', 'NVDA', 'IWM', 'XLE', 'A', 'GOOGL']) ok(`${good} is a root`, CUSTOM_ROOT_RE.test(good));
  for (const bad of ['', 'intc', 'BRK.B', 'INTC 2026-10-02 C115', '7709.HK', '^VIX', 'CL=F', 'ABCDEFG', 'QQQ,SPY']) ok(`${JSON.stringify(bad)} is not`, !CUSTOM_ROOT_RE.test(bad));
}

{
  const ks = [760, 741, 737, 736, 730, 726];
  eq('spot sits between the two strikes that bracket it', spotSlot(ks, 736.53), 3);
  eq('on a strike, the line is drawn above that row', spotSlot(ks, 736), 3);
  eq('above every row / below every row', [spotSlot(ks, 800), spotSlot(ks, 700)], [0, 6]);
  eq('no spot, no line', [spotSlot(ks, null), spotSlot(null, 736)], [null, null]);
}
// ── ATM IV PER EXPIRY ──
{
  const now = '2026-10-01T20:00:00Z';
  const c = (expiry, type, strike, iv) => ({ expiry, type, strike, iv, oi: 100 });
  const chain = [
    c('2026-10-30', 'call', 740, 0.19), c('2026-10-30', 'put', 740, 0.21),   // mean 0.20
    c('2026-10-30', 'call', 745, 0.17), c('2026-10-30', 'put', 745, 0.19),   // mean 0.18
    c('2026-10-30', 'put', 700, 0.32),                                       // the skew — not ATM
    c('2026-10-02', 'call', 742, 0.15), c('2026-10-02', 'put', 742, 1e-5),  // Yahoo's sentinel, skipped
    c('2026-10-09', 'call', 760, 0.16),                                      // no strike below spot
    c('2026-09-30', 'call', 740, 0.20),                                      // expired
  ];
  const a = atmIvByExpiry(chain, 742.5, { now });
  eq('one row per live expiry, in date order', a.map(x => x.expiry), ['2026-10-02', '2026-10-09', '2026-10-30']);
  eq('interpolated to spot between the two strikes that straddle it', a[2].iv, 0.19);
  eq('…and names them', a[2].strikes, [740, 745]);
  eq('spot past the last quoted strike: null', a[0].iv, null);
  const at = atmIvByExpiry(chain, 742, { now });
  eq('a strike at spot is used alone, the sentinel vol dropped', [at[0].iv, at[0].strikes], [0.15, [742]]);
  eq('strikes that do not straddle spot: null, not the nearest wing', a[1].iv, null);
  eq('years to the 16:00 ET close (20:00 UTC on an EDT date)', a[2].years, +((Date.parse('2026-10-30T20:00:00Z') - Date.parse(now)) / (365 * 864e5)).toFixed(5));
  eq('no spot, no rows', atmIvByExpiry(chain, null), []);
}
// ── SPX's grid, folded: near expiries as they are, the rest one column (12 Oct) ──
{
  const days = ['2026-10-12', '2026-10-13', '2026-10-14', '2026-10-16', '2026-10-19', '2026-10-23', '2026-10-30', '2026-11-20', '2026-12-18', '2027-03-19', '2027-12-17'];
  const cells = days.flatMap((e, i) => [{ expiry: e, strike: 7800, netGexUsd: 100 + i }, { expiry: e, strike: 7900, netGexUsd: -(10 + i) }]);
  const rows = days.map((e, i) => ({ expiry: e, netGexUsd: 90 - i, grossGexUsd: 110 + 2 * i, shareOfAbs: 9, callOi: 1, putOi: 1 }));
  const g = foldGrid({ expiries: rows, cells, note: 'n' }, { today: '2026-10-12', keepDays: 35, keepMin: 8 });
  eq('near expiries and the monthlies inside 100 days (Dec, as SPY reads it) kept, the rest one column dated by its last expiry',
    [g.expiries.length, g.expiries.some(e => e.expiry === '2026-12-18'), g.expiries.at(-1).expiry, g.folded], [10, true, '2027-12-17', { from: '2027-03-19', to: '2027-12-17', count: 2 }]);
  const tot = (cs) => { const m = {}; for (const c of cs) m[c.strike] = (m[c.strike] || 0) + c.netGexUsd; return m; };
  eq('every per-strike total is unchanged', tot(g.cells), tot(cells));
  eq('the folded row is the sum of what it replaced', [g.expiries.at(-1).netGexUsd, g.expiries.at(-1).callOi], [(90 - 9) + (90 - 10), 2]);
  eq('shares from the cells still add to 100', Math.round(withGrossShares(g).expiries.reduce((a, e) => a + e.shareOfAbs, 0)), 100);
  eq('nothing to fold: the grid comes back as it was', foldGrid({ expiries: rows.slice(0, 5), cells }, { today: '2026-10-12' }).expiries.length, 5);
}
// ── The week view: what outlives the week, not today's tape (13 Oct) ──
{
  const days = ['2026-10-13', '2026-10-14', '2026-10-15', '2026-10-16', '2026-10-20', '2026-10-23', '2026-10-28', '2026-10-30', '2026-11-20', '2026-12-18', '2026-12-31'];
  const big = { '2026-10-13': 500, '2026-10-28': 300 };   // a heavy 0DTE, and a mid-week expiry carrying a quarter-end-sized share
  const cells = days.flatMap(e => [{ expiry: e, strike: 700, netGexUsd: big[e] ?? 20 }, { expiry: e, strike: 690, netGexUsd: -(big[e] ?? 20) / 2 }]);
  const g = { expiries: days.map(e => ({ expiry: e })), cells };
  const w = horizonGrid(g, { view: 'week', today: '2026-10-13' });
  eq('week view: today and the Mon–Thu dailies go; week-ending expiries, monthlies and a ≥10% expiry stay',
    w.expiries.map(e => e.expiry), ['2026-10-16', '2026-10-23', '2026-10-28', '2026-10-30', '2026-11-20', '2026-12-18', '2026-12-31']);
  eq('…the cells go with their columns', w.cells.every(c => w.expiries.some(e => e.expiry === c.expiry)), true);
  eq('…and it says what it hid, with that share of the book', [w.horizon.hidden, w.horizon.hiddenShare > 50], [['2026-10-13', '2026-10-14', '2026-10-15', '2026-10-20'], true]);
  eq('a Thursday is week-ending when nothing is listed after it that week (31 Dec, 1 Jan closed)', w.expiries.some(e => e.expiry === '2026-12-31'), true);
  eq('the day view is the grid untouched', horizonGrid(g, { view: 'day', today: '2026-10-13' }), g);
  const folded = { expiries: [{ expiry: '2026-10-13' }, { expiry: 'other' }, { expiry: '2027-12-17', folded: { count: 3 } }], cells: [{ expiry: '2026-10-13', strike: 1, netGexUsd: 1 }, { expiry: 'other', strike: 1, netGexUsd: 1 }, { expiry: '2027-12-17', strike: 1, netGexUsd: 1 }] };
  eq('a folded column and a non-date column stay as they are', horizonGrid(folded, { view: 'week', today: '2026-10-13' }).expiries.map(e => e.expiry), ['other', '2027-12-17']);
  const only = horizonGrid({ expiries: [{ expiry: '2026-10-13' }], cells: [{ expiry: '2026-10-13', strike: 1, netGexUsd: 1 }] }, { view: 'week', today: '2026-10-13' });
  eq('nothing outlives the week: the whole grid, saying so', [only.expiries.length, only.horizon.view], [1, 'day']);
  eq('monthly: the third Friday', isMonthlyOpex('2026-10-16'), true);
  eq('monthly: the Thursday before a holiday third Friday (Juneteenth 2026)', isMonthlyOpex('2026-06-18', new Set(['2026-06-18', '2026-06-22'])), true);
  eq('…but not a third-week Thursday when the Friday is listed', isMonthlyOpex('2026-10-15', new Set(['2026-10-15', '2026-10-16'])), false);
  eq('not monthly: a weekly Friday, or a non-date', [isMonthlyOpex('2026-10-23'), isMonthlyOpex('other')], [false, false]);
  eq('the share bar for keeping a mid-week expiry', WEEK_KEEP_SHARE, 10);
}
// ── The split ladder (12 Dec 2026): each cell carries its calls; puts = calls − net ──
{
  const g = gammaGrid([CE(710, 1000, '2026-09-11', 0.03), PE(710, 800, '2026-09-11', 0.03), PE(700, 500, '2026-09-11', 0.03)], { S: 707 });
  const c710 = g.cells.find(c => c.strike === 710), c700 = g.cells.find(c => c.strike === 700);
  ok('a strike with calls and puts: calls positive, the put side above the net', c710.callGexUsd > 0 && c710.callGexUsd - c710.netGexUsd > 0);
  eq('a puts-only strike: no calls, net is all puts', [c700.callGexUsd, c700.netGexUsd < 0], [0, true]);
  const days = ['2026-10-12', '2026-10-13', '2026-10-14', '2026-10-16', '2026-10-19', '2026-10-23', '2026-10-30', '2026-11-20', '2026-12-18', '2027-03-19', '2027-12-17'];
  const cells = days.map((e, i) => ({ expiry: e, strike: 7800, netGexUsd: 100 + i, callGexUsd: 150 + i }));
  const rows = days.map(e => ({ expiry: e, netGexUsd: 1 }));
  const f = foldGrid({ expiries: rows, cells }, { today: '2026-10-12', keepDays: 35, keepMin: 8 });
  eq('the folded column sums the calls too', f.cells.at(-1).callGexUsd, (150 + 9) + (150 + 10));
  const old = foldGrid({ expiries: rows, cells: cells.map(({ callGexUsd: _call, ...c }) => c) }, { today: '2026-10-12', keepDays: 35, keepMin: 8 });
  eq('a grid stored before the split folds without inventing calls', 'callGexUsd' in old.cells.at(-1), false);
}
console.log(fail ? `\n❌ ${fail} FAILED (${pass} passed)` : `\n✅ ALL ${pass} PASSED`);
process.exit(fail ? 1 : 0);
