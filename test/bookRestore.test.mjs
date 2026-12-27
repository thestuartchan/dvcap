// test/bookRestore.test.mjs — putting back the tags and share opening dates the switch-over dropped
// (lib/bookRestore.js, 27 Dec 2026). Made-up tickers and sizes only.
import { restoreNotes, pickSnapshot, DESK_TO_TAG, restoreRows, contractKeys, dropPhantomCloses } from '../lib/bookRestore.js';
import { publishBook } from '../lib/bookPublish.js';
import { derivePosition } from '../lib/positions.js';
import { buildBook, NOTE_FIELDS } from '../lib/bookEngine.js';
import { applyBookEdit } from '../lib/bookEdits.js';
let pass = 0, fail = 0;
const eq = (n, g, w) => { const ok = JSON.stringify(g) === JSON.stringify(w); console.log(`${ok ? '✅' : '❌'} ${n}` + (ok ? '' : `  got ${JSON.stringify(g)} want ${JSON.stringify(w)}`)); ok ? pass++ : fail++; };

const notes = {
  groups: { 'ZZT-spread': { legs: [], opened: '2026-10-02' } },
  singles: { '101': { id: 'ZZS-flex-101' }, '102': { id: 'ZZQ-flex-102', tag: 'swing' }, '103': { id: 'ZZN-flex-103', opened: '2026-12-21' }, '104': { id: 'ZZW-flex-104' } },
};
const snapshotRows = [
  { id: 'ZZT-spread', tag: 'hedge', fills: [{ date: '2026-10-02' }] },
  { id: 'ZZS-flex-101', tag: 'position', fills: [{ date: '2026-09-15' }, { date: '2026-11-01' }] },
  { id: 'ZZQ-flex-102', tag: 'hedge', fills: [{ date: '2026-08-01' }] },
  { id: 'ZZN-flex-103', tag: 'bogus', fills: [{ date: '2026-11-20' }] },
];
const desk = { positions: [{ dvcapId: 'ZZN-flex-103', group: 'trade' }, { dvcapId: 'ZZW-flex-104', group: 'hold' }, { dvcapId: 'ZZS-flex-101', group: 'trade' }] };
const r = restoreNotes(notes, { snapshotRows, desk, liveFrom: '2026-12-21' });

eq('a missing tag comes from the rollback copy', [r.notes.groups['ZZT-spread'].tag, r.notes.singles['101'].tag], ['hedge', 'position']);
eq('a tag that is set is never overwritten', r.notes.singles['102'].tag, 'swing');
eq('the copy wins over the Desk; the Desk fills only what the copy lacks or has wrong', [r.notes.singles['103'].tag, r.notes.singles['104'].tag], ['swing', 'position']);
eq('a share gets its real first fill as its opening date', r.notes.singles['101'].opened, '2026-09-15');
eq('an opening date set to the statement day is replaced', r.notes.singles['103'].opened, '2026-11-20');
eq('a correct opening date stays', r.notes.groups['ZZT-spread'].opened, '2026-10-02');
eq('counts', r.counts, { tag: 2, tagFromDesk: 2, opened: 3 });
eq('the input is not changed', notes.singles['101'].tag, undefined);
eq('no copy, no Desk: nothing changes', restoreNotes(notes).counts, { tag: 0, tagFromDesk: 0, opened: 0 });
eq('a fill on or after the switch-over is not an opening date', restoreNotes({ singles: { a: { id: 'x' } } }, { snapshotRows: [{ id: 'x', fills: [{ date: '2026-12-22' }] }], liveFrom: '2026-12-21' }).notes.singles.a.opened, undefined);
eq('the Desk books map to card sections', DESK_TO_TAG, { hold: 'position', stock: 'swing', trade: 'swing', hedge: 'hedge', family: 'hedge' });

eq('the newest copy before the switch-over is chosen', pickSnapshot([{ label: 'a', at: '2026-11-01T00:00:00Z' }, { label: 'b', at: '2026-12-20T00:00:00Z' }, { label: 'c', at: '2026-12-23T00:00:00Z' }], '2026-12-22T12:00:00Z'), 'b');
eq('no copy before it: none', pickSnapshot([{ label: 'c', at: '2026-12-23T00:00:00Z' }], '2026-12-22T12:00:00Z'), null);

// The tag rides on the row from the notes, and can be edited in the drawer.
eq('tag is a note field', NOTE_FIELDS.includes('tag'), true);
const b = buildBook({ positions: [{ conid: '201', symbol: 'ZZS', root: 'ZZS', assetCategory: 'STK', currency: 'USD', qty: 10, multiplier: 1, costBasisPrice: 5, markPrice: 6 }],
  notes: { groups: {}, singles: { '201': { id: 'ZZS-flex-201', tag: 'position', opened: '2026-09-15' } }, retired: {}, pairs: {}, edits: [] }, asOf: '2026-12-24' });
const row = b.rows.find(x => x.id === 'ZZS-flex-201');
eq('a single row carries its tag and is dated from its opening date', [row?.tag, row?.fills?.[0]?.date], ['position', '2026-09-15']);
const base = { groups: {}, singles: { '201': { id: 'ZZS-flex-201' } }, retired: {}, pairs: {}, edits: [] };
eq('the drawer can set a tag', applyBookEdit(base, { op: 'note', id: 'ZZS-flex-201', fields: { tag: 'hedge' } }).notes?.singles['201'].tag, 'hedge');
eq('and only one of the four', /tag: one of/.test(applyBookEdit(base, { op: 'note', id: 'ZZS-flex-201', fields: { tag: 'yolo' } }).error || ''), true);

// ── the console rows, closed ones included, and the phantom closes (27 Dec 2026) ──
{
  const rows = [
    { id: 'ZZS-flex-101', fills: [{ date: '2026-12-21', side: 'buy', qty: 10, price: 5 }, { date: '2026-12-24', side: 'sell', qty: 10, price: 4 }], closedBy: 'ibkr' },
    { id: 'ZZQ-flex-102', tag: 'swing', fills: [{ date: '2026-12-21', side: 'buy', qty: 1, price: 5 }] },
    { id: 'NEW-1', fills: [{ date: '2026-12-23', side: 'buy', qty: 1, price: 5 }] },
  ];
  const r = restoreRows(rows, { snapshotRows, liveFrom: '2026-12-21' });
  eq('a closed row gets its tag and real opening date back', [r.rows[0].tag, r.rows[0].fills[0].date, r.rows[0].fills[1].date], ['position', '2026-09-15', '2026-12-24']);
  eq('a set tag stays; the date still comes back', [r.rows[1].tag, r.rows[1].fills[0].date], ['swing', '2026-08-01']);
  eq('a row the copy never saw is left alone', r.rows[2], rows[2]);
  eq('row counts', r.counts, { tag: 1, opened: 2 });
}
eq('contract keys: legs by what they are, shares by root, a leg-less option by nothing',
  [contractKeys({ symbol: 'ZZT', legs: [{ expiry: '2027-03-19', right: 'P', strike: 100 }] }), contractKeys({ symbol: '0981.HK' }), contractKeys({ symbol: 'ZZT 100P' })],
  [['ZZT|2027-03-19|P|100'], ['981'], []]);
{
  const leg = (strike) => ({ expiry: '2027-03-19', right: 'P', strike, side: 'long', ratio: 1 });
  const open = { id: 'G', symbol: 'ZZT', legs: [leg(100), { ...leg(90), side: 'short' }], derived: { status: 'open' } };
  const phantom = { id: 'A', symbol: 'ZZT', legs: [leg(100)], closedBy: 'ibkr', fills: [{ note: 'x' }, { note: 'closed at IBKR before this statement; closed here at cost (the journal has the real fill)' }], derived: { status: 'closed' } };
  const real = { ...phantom, id: 'B', legs: [leg(80)] };
  const sold = { ...phantom, id: 'C', fills: [{ note: 'x' }, { note: 'IBKR closing fill' }] };
  const d = dropPhantomCloses([open, phantom, real, sold]);
  eq('a close at cost whose contracts are still held is dropped; a real close or one not held stays', [d.ids, d.rows.map(x => x.id)], [['A'], ['G', 'B', 'C']]);
}
{
  // publishBook: two old single-leg rows (no contract ids) folded into one saved group are not closed.
  const pos = (conid, strike, qty) => ({ conid, symbol: `ZZT ${strike}P`, root: 'ZZT', assetCategory: 'OPT', currency: 'USD', qty, multiplier: 100, costBasisPrice: 5, markPrice: 6, expiry: '20270319', strike, putCall: 'P' });
  const old = (id, strike, side) => { const fills = [{ id: 'f', date: '2026-11-02', side: side === 'short' ? 'sell' : 'buy', qty: 2, price: 5 }];
    return { id, symbol: 'ZZT', side, multiplier: 100, legs: [{ expiry: '2027-03-19', right: 'P', strike, side: 'long', ratio: 1 }], fills, derived: derivePosition(fills, { multiplier: 100, side }) }; };
  const notes = { groups: { G: { legs: [{ conid: '1', ratio: 1, sign: 1 }, { conid: '2', ratio: 1, sign: -1 }] } }, singles: {}, retired: {}, pairs: {}, edits: [] };
  const p = publishBook({ consoleRows: [old('A', 100, 'long'), old('B', 90, 'short')], notes, baseline: null, positions: [pos('1', 100, 2), pos('2', 90, -2)], trades: [], asOf: '2026-12-24' });
  eq('old rows folded into a group leave as merged, with no 0R close', [p.closes.map(c => c.why), p.rows.filter(r => r.closedBy).length], [['merged', 'merged'], 0]);
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
