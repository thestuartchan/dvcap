// test/walletpublish.test.mjs — once a week (Sundays 22:00 UTC), without trusting a cron to fire.
//
// The card used to publish only when GitHub reported the schedule as '0 22 * * *'. GitHub does not
// honour that: on 2026-09-08 this workflow was scheduled for ~36 detect runs and one publish and
// got five, all detect. So the day, the hour and a recorded date decide instead, and any surviving
// Sunday-evening run carries the week. Weekly since 8 Dec 2026 (Stu).
import { shouldPublish, utcDate, PUBLISH_HOUR_UTC, PUBLISH_DAY_UTC } from '../api/tradecard.js';
import { changeOverWeek, fetchWeekChanges, WEEK_MS } from '../lib/hyperliquid.js';

let pass = 0, fail = 0;
const eq = (n, g, w) => { const ok = JSON.stringify(g) === JSON.stringify(w); console.log(`${ok ? '✅' : '❌'} ${n}` + (ok ? '' : `\n     got  ${JSON.stringify(g)}\n     want ${JSON.stringify(w)}`)); ok ? pass++ : fail++; };
const ok = (n, c) => eq(n, !!c, true);
const at = (iso) => new Date(iso);

eq('the publish hour is 22:00 UTC', PUBLISH_HOUR_UTC, 22);
eq('the publish day is Sunday', PUBLISH_DAY_UTC, 0);

// ── BEFORE THE HOUR ──────────────────────────────────────────────────────────
ok('a morning run does not publish', !shouldPublish({ clock: at('2026-09-13T06:00:00Z'), lastPosted: null }));
ok('nor one at 21:59', !shouldPublish({ clock: at('2026-09-13T21:59:00Z'), lastPosted: null }));

// ── AT AND AFTER IT ──────────────────────────────────────────────────────────
ok('the hour itself publishes', shouldPublish({ clock: at('2026-09-13T22:00:00Z'), lastPosted: null }));
ok('and so does any later run — this is what survives a dropped cron',
   shouldPublish({ clock: at('2026-09-13T23:30:00Z'), lastPosted: null }));
ok('including one that lands after a missed week',
   shouldPublish({ clock: at('2026-09-13T22:14:00Z'), lastPosted: '2026-09-06' }));

// ── ONCE A SUNDAY ──────────────────────────────────────────────────────────────
// Four scheduled runs sit between 22:00 and midnight. Exactly one must send.
{
  let posts = 0, lastPosted = null;
  for (const t of ['22:00', '22:30', '23:00', '23:30']) {
    const clock = at(`2026-09-13T${t}:00Z`);
    if (shouldPublish({ clock, lastPosted })) { posts++; lastPosted = utcDate(clock); }
  }
  eq('four evening runs produce exactly one card', posts, 1);
}
ok('a second run the same evening does not repeat it',
   !shouldPublish({ clock: at('2026-09-13T23:00:00Z'), lastPosted: '2026-09-13' }));
ok('but the next Sunday it goes again',
   shouldPublish({ clock: at('2026-09-20T22:00:00Z'), lastPosted: '2026-09-13' }));

// ── THE MANUAL OVERRIDE ──────────────────────────────────────────────────────
ok('a forced run publishes at any hour', shouldPublish({ forced: true, clock: at('2026-09-13T03:00:00Z'), lastPosted: null }));
ok('and even if today has already gone out', shouldPublish({ forced: true, clock: at('2026-09-13T23:00:00Z'), lastPosted: '2026-09-13' }));

// ── THE DATE IS UTC, NOT LOCAL ───────────────────────────────────────────────
// The stamp and the comparison must use the same calendar, or a run either side of midnight UTC
// reads as a different day and sends twice.
eq('the stamp is the UTC date', utcDate(at('2026-09-13T23:59:00Z')), '2026-09-13');
eq('and just past midnight it has rolled', utcDate(at('2026-09-14T00:01:00Z')), '2026-09-14');
ok('so a 00:01 run does not re-send the 23:00 card — it is before the hour anyway',
   !shouldPublish({ clock: at('2026-09-14T00:01:00Z'), lastPosted: '2026-09-13' }));

// ── ONLY ON SUNDAYS ──────────────────────────────────────────────────────────
ok('a weekday evening does not publish', !shouldPublish({ clock: at('2026-12-09T22:30:00Z'), lastPosted: null }));
ok('nor a Saturday evening', !shouldPublish({ clock: at('2026-12-12T23:00:00Z'), lastPosted: '2026-12-06' }));
ok('Sunday 22:00 does', shouldPublish({ clock: at('2026-12-13T22:00:00Z'), lastPosted: '2026-12-06' }));
ok('a forced run still goes on a weekday', shouldPublish({ forced: true, clock: at('2026-12-09T10:00:00Z'), lastPosted: '2026-12-06' }));
{
  // Every hourly run across a whole week posts exactly once.
  let posts = 0, lastPosted = '2026-12-06';
  for (let h = 0; h < 7 * 24; h++) {
    const clock = new Date(Date.parse('2026-12-07T00:00:00Z') + h * 3600e3);
    if (shouldPublish({ clock, lastPosted })) { posts++; lastPosted = utcDate(clock); }
  }
  eq('168 hourly runs in a week produce exactly one card', posts, 1);
}

// ── THE 7-DAY CHANGE ─────────────────────────────────────────────────────────
{
  const now = Date.parse('2026-12-13T22:00:00Z'), H = 3600e3, t0 = now - WEEK_MS;
  const candles = [{ t: t0 - 2 * H, o: '90' }, { t: t0 - H, o: '100' }, { t: t0, o: '110' }, { t: t0 + H, o: '120' }];
  eq('the open of the candle covering a week ago', changeOverWeek(candles, 121, now), 10);
  eq('string opens are read as numbers, rounded to 2dp', changeOverWeek([{ t: t0 - H / 2, o: '3' }], 2, now), -33.33);
  eq('history that starts days late is not a 7-day figure', changeOverWeek([{ t: t0 + 24 * H, o: '1' }], 2, now), null);
  eq('no price, no change', changeOverWeek(candles, null, now), null);
  eq('no candles, no change', changeOverWeek(null, 1, now), null);
  eq('a zero open is refused', changeOverWeek([{ t: t0, o: '0' }], 1, now), null);
}
{
  const now = Date.parse('2026-12-13T22:00:00Z'), t0 = now - WEEK_MS;
  const asked = [];
  const fetchImpl = async (url, opts) => {
    const b = JSON.parse(opts.body); asked.push(b.req.coin);
    if (b.req.coin === 'DOWN') return { ok: false, status: 500 };
    return { ok: true, json: async () => [{ t: t0, o: '50' }] };
  };
  const m = await fetchWeekChanges([{ src: 'AAA', price: 55 }, { src: 'AAA', price: 55 }, { src: '@9', price: 25 }, { src: 'DOWN', price: 1 }, { src: null, price: 3 }, { src: 'NOPX', price: null }], { now, fetchImpl });
  eq('one candle read per market, none without a market or a price', asked.sort(), ['@9', 'AAA', 'DOWN']);
  eq('perp coin change', m.get('AAA'), 10);
  eq('spot pair change', m.get('@9'), -50);
  ok('a market that does not answer is left out', !m.has('DOWN'));
}

console.log(fail ? `\n❌ ${fail} FAILED (${pass} passed)` : `\n✅ ALL ${pass} PASSED`);
process.exit(fail ? 1 : 0);
