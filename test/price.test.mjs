// test/price.test.mjs — a price is rounded by its SCALE, not to two decimal places.
//
// Every quote left lib/routes/prices.js through `price.toFixed(2)`. For a share that is exactly right —
// cents are the unit one trades in. For anything quoted below a dollar it is destruction, and it
// happened at the SOURCE, so nothing downstream could recover it.
//
// The case that surfaced it: MJY micro yen futures print 0.00641 and were stored as 0.01. The
// console then reported two buy zones at 0.006452 and 0.00629 as 35.48% and 37.1% below the last
// price. They are 0.7% and 1.9% away.
import { roundQuote, fmtPrice, distinctlyShown, STORE_SIG, DISPLAY_SIG, MIN_DP, CRYPTO_MAX_DP, majorUnit } from '../lib/price.js';
import { distancePct, levelHit } from '../lib/positions.js';
import { sizeSuggestion } from '../lib/sizing.js';

let pass = 0, fail = 0;
const eq = (n, g, w) => { const ok = JSON.stringify(g) === JSON.stringify(w); console.log(`${ok ? '✅' : '❌'} ${n}` + (ok ? '' : `\n     got  ${JSON.stringify(g)}\n     want ${JSON.stringify(w)}`)); ok ? pass++ : fail++; };
const ok = (n, c) => eq(n, !!c, true);
const near = (a, b, tol = 0.01) => Math.abs(a - b) <= tol;

// ── STORAGE LOSES NOTHING, AT ANY SCALE ──────────────────────────────────────
// The first version of this kept `toFixed(2)` above $1 "to avoid a regression". That is where the
// rule was still wrong: it quietly cost XRP its real 2.4471 by storing 2.45, and SOL its 214.883.
// Refusing to round is simpler and has no such edge — twelve significant figures is float-noise
// normalisation, not a precision decision.
for (const v of [149.375, 4649.3, 1.5, 18.06, 500, 214.883, 2.4471, 111235.42, 0.995, 0.08412])
  eq(`${v} survives storage exactly`, roundQuote(v), v);

// The three the old rule destroyed, each in its own way.
eq('toFixed(2) rounded XRP away', +(2.4471).toFixed(2), 2.45);
eq('and shaved a digit off 0.995', +(0.995).toFixed(2), 0.99);
eq('and turned MJY into a different instrument', +(0.0064105).toFixed(2), 0.01);

// ── BELOW A DOLLAR, SIGNIFICANT FIGURES SURVIVE ──────────────────────────────
eq('the MJY quote survives storage', roundQuote(0.0064105), 0.0064105);
ok('and is nowhere near the 0.01 it used to become', roundQuote(0.0064105) !== 0.01);
eq('a very small price keeps its digits', roundQuote(0.00000123), 0.00000123);
ok('twelve significant figures is far past any venue', STORE_SIG >= DISPLAY_SIG);
eq('zero and null are themselves', [roundQuote(0), roundQuote(null), roundQuote('x')], [0, null, null]);

// ── THE CONSEQUENCE, MEASURED ────────────────────────────────────────────────
// Not a display complaint. The stored number drives the distance, the ±0.25% trigger tolerance and
// the per-unit risk that sizes the position — so the row was wrong about how close it was, would
// not have fired when it should, and would have sized off a stop distance inflated ~15x.
{
  const real = roundQuote(0.0064105), broken = +(0.0064105).toFixed(2);
  const lvl = { kind: 'buy', at: 0.006452 };
  ok('the true distance is under a percent', Math.abs(distancePct(lvl, real)) < 1);
  ok('the old one claimed a third of the price away', Math.abs(distancePct(lvl, broken)) > 30);
  // A buy zone 0.7% below the tape is close. At 0.01 it is 35% away and reads as unreachable.
  ok('the level is genuinely near the money', near(distancePct(lvl, real), 0.66, 0.05));

  // Sizing: risk per unit is |price − stop|, and on a 1,250,000-multiplier contract the error is
  // not academic.
  const stop = 0.00600;
  const good = sizeSuggestion({ mode: 'risk', equityInPos: 200000, price: real, stop, multiplier: 1250000 });
  const bad  = sizeSuggestion({ mode: 'risk', equityInPos: 200000, price: broken, stop, multiplier: 1250000 });
  ok('both size successfully', good.ok && bad.ok);
  ok('the broken price inflates per-unit risk by more than 8x', bad.perUnitRisk / good.perUnitRisk > 8);
  ok('and therefore sizes the position far too small', bad.fullQty < good.fullQty);
}

// ── TWO DIFFERENT PRICES MUST NEVER READ AS ONE ──────────────────────────────
// The property, stated directly. The old display rule (toFixed(4) under 1.0) rendered the two MJY
// levels as "0.0065" and "0.0063" — legible, and still wrong by enough to matter.
ok('the two MJY levels stay distinct', distinctlyShown(0.006452, 0.00629));
eq('and each reads as itself', [fmtPrice(0.006452), fmtPrice(0.00629)], ['0.006452', '0.00629']);
ok('the old rule collapsed them toward each other', (0.006452).toFixed(4) === '0.0065' && (0.00629).toFixed(4) === '0.0063');

// ── DISPLAY, AT EVERY SCALE ──────────────────────────────────────────────────
eq('ordinary prices keep at least two decimals', [fmtPrice(4649.3), fmtPrice(1.5), fmtPrice(18.06)], ['4649.30', '1.50', '18.06']);
// ...and NOT more, which is where the first version of this rule was wrong. Eight significant
// figures above a dollar printed an average cost as "63.921452" and "246.72567" on the card —
// five and six decimals of division residue from a weighted mean of fills, read as precision.
// Nobody holds a basis to a hundredth of a cent. Two decimals is what a share, an index, a future
// and a coin at four figures are all quoted in.
eq('and never more above a unit', [fmtPrice(149.375), fmtPrice(214.883)], ['149.38', '214.88']);
eq('the values from the card that prompted this',
   [fmtPrice(63.921452), fmtPrice(246.72567), fmtPrice(730.53504)], ['63.92', '246.73', '730.54']);
// The precision is not LOST, only not shown — storage is untouched, so nothing computed off these
// changes. That distinction is the whole reason the two functions are separate.
eq('storage still keeps every digit', [roundQuote(63.921452), roundQuote(214.883)], [63.921452, 214.883]);
eq('sub-dollar keeps at least two', [fmtPrice(0.5), fmtPrice(0.05)], ['0.50', '0.05']);
eq('and never grows a trailing-zero tail', fmtPrice(0.1234), '0.1234');
eq('zero is zero', fmtPrice(0), '0.00');
eq('missing is a dash', [fmtPrice(null), fmtPrice(undefined), fmtPrice(NaN)], ['—', '—', '—']);
eq('negatives format too', fmtPrice(-0.006452), '-0.006452');

// A stored quote and its display must agree — a round trip that changed the number would put the
// two back out of step, which is the whole defect in miniature.
for (const v of [0.0064105, 0.006452, 0.00629, 149.375, 0.5])
  ok(`${v} survives store-then-show`, near(+fmtPrice(roundQuote(v)), v, Math.abs(v) * 0.001));

// The trigger tolerance is a PERCENTAGE of the level, so it scales on its own — but only if the
// price it is compared against is real.
{
  const real = 0.0064105;
  ok('a level at the tape fires', levelHit({ kind: 'buy', at: real * 1.0001 }, real));
  ok('and one 35% away does not', !levelHit({ kind: 'buy', at: real * 0.65 }, real));
}

// ── TWO MORE DECIMAL PLACES WOULD NOT HAVE FIXED IT ──────────────────────────
// The obvious repair is `toFixed(4)`. It moves the cliff rather than removing it: this book spans
// BTC at 111,000 to SHIB at 0.0000089 — eleven orders of magnitude — and any FIXED number of
// decimal places encodes an assumption about scale that some real instrument violates.
{
  const CRYPTO = [['BTC', 111235.42], ['ETH', 4128.77], ['SOL', 214.883], ['XRP', 2.4471],
                  ['DOGE', 0.08412], ['SHIB', 0.00000892], ['PEPE', 0.00000112], ['BONK', 0.0000198]];
  // Three real tickers become exactly ZERO at four decimal places — a price of nothing, on which
  // every percentage is a division by zero and every distance is meaningless.
  const zeroedAt4 = CRYPTO.filter(([, v]) => +v.toFixed(4) === 0).map(([s]) => s);
  eq('toFixed(4) still annihilates three of them', zeroedAt4, ['SHIB', 'PEPE', 'BONK']);
  eq('toFixed(2) annihilates the same three', CRYPTO.filter(([, v]) => +v.toFixed(2) === 0).map(([s]) => s),
     ['SHIB', 'PEPE', 'BONK']);
  // DOGE is the subtler and far more common failure: not zeroed, just WRONG. 0.08412 stored as
  // 0.08 is a 4.9% error that looks like a perfectly ordinary price and never announces itself.
  ok('and quietly moves DOGE by ~5%', Math.abs(+(0.08412).toFixed(2) - 0.08412) / 0.08412 > 0.048);
  ok('where ours is exact', roundQuote(0.08412) === 0.08412);
  // Significant figures have no scale assumption, so every one survives both ways.
  for (const [sym, v] of CRYPTO) {
    eq(`${sym} stores exactly`, roundQuote(v), v);
    // Below a dollar the display must be faithful — that is the case two decimals destroys.
    // Above it, two decimals is the intended rounding and fidelity is not the property being
    // asserted; that a coin at four figures reads like a price is.
    if (Math.abs(v) < 1) ok(`${sym} displays without loss`, Math.abs(+fmtPrice(v) - v) <= Math.abs(v) * 1e-7);
    else ok(`${sym} displays as an ordinary price`, /^\d+\.\d\d$/.test(fmtPrice(v)));
  }
  // And they stay distinguishable from each other, which is the property that matters for levels.
  ok('two nearby dust prices do not collapse', distinctlyShown(0.00000892, 0.00000893));
}

// Below about 1e-10 no decimal string survives the cap, so the FORMAT changes rather than the
// claim — a non-zero price must never read as zero, the same rule the level distances follow.
{
  eq('1e-12 still reads as itself', fmtPrice(1e-12), '0.000000000001');
  ok('and something smaller goes exponential rather than to zero', /e-/.test(fmtPrice(1e-15)));
  ok('never zero for a non-zero price', +fmtPrice(1e-15) !== 0);
}

// ── HOW FAR PAST TWO DECIMALS, ABOVE A DOLLAR ────────────────────────────────
// Two decimals above a unit is right for a share — cents are the unit it trades in, and an average
// cost carrying five is division residue rather than precision. It is wrong for a coin: XRP is
// genuinely quoted at 2.4471, and storing the quote only to round it to 2.45 on the way out is the
// same class of loss as MJY's 0.01, smaller and just as invented.
//
// The cap is an ARGUMENT rather than something inferred from the number, because no property of
// 2.4471 says whether it is a coin or a share. Only the symbol does, and this file knows numbers,
// not instruments — lib/crypto.js answers that and passes the answer in.
{
  eq('a share stays at two by default', fmtPrice(2.4471), '2.45');
  eq('asked for four, the quote survives', fmtPrice(2.4471, { maxDp: CRYPTO_MAX_DP }), '2.4471');
  eq('and the four-figure case reads like a price', fmtPrice(79969.1234, { maxDp: 4 }), '79969.1234');

  // Trailing zeros trim back to the two-decimal floor, so raising the cap never pads a round price
  // into looking finer than it is. This is the half that makes the rule invisible when unused.
  eq('a round price does not grow a tail', fmtPrice(106.05, { maxDp: 4 }), '106.05');
  eq('a whole number still reads as a price', fmtPrice(79969, { maxDp: 4 }), '79969.00');
  eq('one digit past the floor keeps the floor', fmtPrice(2.4, { maxDp: 4 }), '2.40');
  eq('a partial tail loses only the zeros', fmtPrice(1.234, { maxDp: 4 }), '1.234');
  eq('and a negative behaves the same', fmtPrice(-2.4471, { maxDp: 4 }), '-2.4471');

  // The floor and the ceiling both hold, so a caller cannot ask for something the format cannot
  // mean: below two decimals a price stops reading as a price, above MAX_DP it is float noise.
  eq('a cap under the floor is raised to it', fmtPrice(2.4471, { maxDp: 0 }), '2.45');
  eq('a nonsense cap falls back to the floor', fmtPrice(2.4471, { maxDp: 'four' }), '2.45');
  eq('a cap over the ceiling is clamped', fmtPrice(2.4471, { maxDp: 99 }), '2.4471');
  eq('and MIN_DP is still what "default" means', fmtPrice(2.4471, { maxDp: MIN_DP }), fmtPrice(2.4471));

  // BELOW a dollar the cap does not apply at all. That branch is on significant figures precisely
  // because a fixed number of decimals is what destroyed MJY, and four is still fixed: it zeroes
  // SHIB and moves DOGE by 5%. Handing the sub-dollar branch a cap would reintroduce the defect
  // this file exists to document.
  eq('MJY ignores the cap entirely', fmtPrice(0.0064105, { maxDp: 4 }), fmtPrice(0.0064105));
  eq('and is not rounded to four', fmtPrice(0.0064105, { maxDp: 4 }), '0.0064105');
  eq('SHIB survives a four-decimal cap', fmtPrice(0.00000892, { maxDp: 4 }), '0.00000892');
  ok('nothing sub-dollar is annihilated by it',
     [0.00000892, 0.00000112, 0.0000198, 0.08412].every(v => +fmtPrice(v, { maxDp: 4 }) !== 0));
  // The boundary itself: 0.995 is below a unit, so it takes the significant-figure branch and keeps
  // its third digit rather than being shaved to 0.99 by either cap.
  eq('the boundary belongs to the branch below it', fmtPrice(0.995, { maxDp: 4 }), '0.995');
  eq('and a unit exactly takes the branch above', fmtPrice(1, { maxDp: 4 }), '1.00');
}

// ── minor-unit quotes: a London share in pence is pounds on the book ──
eq('GBp is pounds', majorUnit(12750, 'GBp'), { price: 127.5, currency: 'GBP', scaled: true });
eq('ZAc and ILA too', [majorUnit(5000, 'ZAc').currency, majorUnit(5000, 'ILA').price], ['ZAR', 50]);
eq('a pound quote is left alone', majorUnit(127.5, 'GBP'), { price: 127.5, currency: 'GBP', scaled: false });
eq('no currency is left alone', majorUnit(10, null), { price: 10, currency: null, scaled: false });

console.log(fail ? `\n❌ ${fail} FAILED (${pass} passed)` : `\n✅ ALL ${pass} PASSED`);
process.exit(fail ? 1 : 0);
