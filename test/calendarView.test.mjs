// test/calendarView.test.mjs — Markets › Calendar (lib/calendarView.js).
import { calendarMonths, daysUntil, tzCity, LAST_ENTERED } from '../lib/calendarView.js';
import { eventsBetween } from '../lib/calendar.js';
import { readFileSync } from 'node:fs';

let pass = 0, fail = 0;
const eq = (n, g, w) => { const a = JSON.stringify(g), b = JSON.stringify(w);
  if (a === b) { pass++; console.log(`✅ ${n}`); } else { fail++; console.log(`❌ ${n}  got ${a} want ${b}`); } };
const ok = (n, c) => eq(n, !!c, true);

const today = '2026-10-18';   // a Sunday
const all = calendarMonths({ today });
const weeksOf = (v) => v.months.flatMap(m => m.weeks);
const rowsOf = (v) => weeksOf(v).flatMap(w => w.days.flatMap(d => d.events));
eq('two days back to the end of the third month after this one', [all.from, all.to], ['2026-10-16', '2027-01-31']);
eq('every month in the window is listed, an empty one too', all.months.map(m => m.month), ['2026-10', '2026-11', '2026-12', '2027-01']);
eq('the same events the pre-reads read, nothing invented', all.count, eventsBetween('2026-10-16', '2027-01-31').length);
ok('every day sits under its own month', all.months.every(m => m.weeks.every(w => w.days.every(d => d.date.startsWith(m.month)))));
ok('weeks start on Monday, in order', all.months.every(m => m.weeks.every((w, i, a) => new Date(`${w.monday}T00:00:00Z`).getUTCDay() === 1 && (!i || a[i - 1].monday < w.monday))));
eq('the week holding today is marked', weeksOf(all).filter(w => w.current).map(w => w.monday), ['2026-10-12']);
eq('a week straddling two months shows under each, for its own days', weeksOf(calendarMonths({ today: '2026-10-28' })).filter(w => w.monday === '2026-11-30').length, 2);
eq('months past the last entry are flagged partial', all.months.map(m => m.partial), [false, false, false, true]);
ok('month counts add up', all.months.reduce((a, m) => a + m.count, 0) === all.count);
const rows = rowsOf(all);
ok('past events are reported, future ones are not', rows.every(e => e.reported === (e.date < today)));
ok('every event carries its countdown', rows.every(e => e.days === daysUntil(e.date, today)));
ok('within a day, tier 1 comes first', weeksOf(all).every(w => w.days.every(d => d.events.every((e, i, a) => !i || (Number(a[i - 1].tier) || 9) <= (Number(e.tier) || 9)))));

// Filters.
const us = rowsOf(calendarMonths({ today, region: 'US' }));
ok('a region keeps its own events and the global ones', us.length && us.every(e => e.region === 'US' || e.scope === 'global'));
const major = rowsOf(calendarMonths({ today, majorOnly: true }));
ok('major only keeps tier 1', major.length && major.every(e => Number(e.tier) === 1));

// Feed rows (auctions) join, once.
const extra = [{ date: '2026-10-21', title: 'US 20Y bond auction', region: 'US', tier: 2 }, { date: '2026-10-21', title: 'US 20Y bond auction', region: 'US', tier: 2 },
  { date: '2027-03-01', title: 'Out of window', region: 'US', tier: 2 }];
const withFeed = calendarMonths({ today, extra });
eq('a feed row inside the window is added once; one outside is not', withFeed.count - all.count, 1);

// Where the hand-kept list ends.
// Compared with the file itself, not a literal: the weekly refresh extends the list, and a pinned
// date failed the build every time it did.
const fileLast = JSON.parse(readFileSync(new URL('../data/calendar.json', import.meta.url))).map(e => e.date).sort().at(-1);
eq('the last entered date is read from the file', LAST_ENTERED, fileLast);
eq('a window past it says so', [all.beyondEntered, calendarMonths({ today: '2026-08-20' }).beyondEntered], [true, false]);
eq('time zone to city', [tzCity('Asia/Shanghai'), tzCity('America/New_York'), tzCity(null)], ['Shanghai', 'New York', null]);
eq('a bad date gives an empty calendar, not a crash', calendarMonths({ today: 'soon' }).months, []);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
