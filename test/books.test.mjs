// test/books.test.mjs — the one label for what a position is for (lib/books.js, Book redesign B1).
// Made-up tickers only.
import { bookOf, bookLabel, BOOK_IDS, TAG_FOR_BOOK } from '../lib/books.js';
import { applyBookEdit } from '../lib/bookEdits.js';
let pass = 0, fail = 0;
const eq = (n, g, w) => { const ok = JSON.stringify(g) === JSON.stringify(w); console.log(`${ok ? '✅' : '❌'} ${n}` + (ok ? '' : `  got ${JSON.stringify(g)} want ${JSON.stringify(w)}`)); ok ? pass++ : fail++; };

eq('the five books, in order', BOOK_IDS, ['core', 'tactical', 'hedge', 'income', 'cash']);
eq('a book set on the row wins over everything', bookOf({ symbol: 'USFR', book: 'core', tag: 'hedge' }), 'core');
eq('cash equivalents are Cash', bookOf({ symbol: 'USFR' }), 'cash');
eq('a DFM / ADX listing is Income', [bookOf({ symbol: 'ZZZ.AE', currency: 'AED' }), bookOf({ symbol: 'ZZZ', currency: 'AED', tag: 'position' })], ['income', 'income']);
eq('the Nikkei short is Tactical', bookOf({ symbol: 'N225MC', tag: 'hedge' }), 'tactical');
eq('the old tags map: position → Core, swing / intraday → Tactical, hedge → Hedges',
  [bookOf({ symbol: 'ZZA', tag: 'position' }), bookOf({ symbol: 'ZZB', tag: 'swing' }), bookOf({ symbol: 'ZZC', tag: 'intraday' }), bookOf({ symbol: 'ZZD', tag: 'hedge' })],
  ['core', 'tactical', 'tactical', 'hedge']);
eq('nothing says: unlabelled, never guessed as Core', [bookOf({ symbol: 'ZZE' }), bookLabel(bookOf({ symbol: 'ZZE' }))], [null, 'Unlabelled']);
eq('a junk book is ignored', bookOf({ symbol: 'ZZF', book: 'yolo', tag: 'swing' }), 'tactical');

const base = { groups: {}, singles: { '1': { id: 'ZZA-flex-1' } }, retired: {}, pairs: {}, edits: [] };
const set = applyBookEdit(base, { op: 'note', id: 'ZZA-flex-1', fields: { book: 'hedge' } });
eq('the drawer sets a book, and the old tag follows it', [set.notes?.singles['1'].book, set.notes?.singles['1'].tag], ['hedge', TAG_FOR_BOOK.hedge]);
eq('only one of the five', /book: one of/.test(applyBookEdit(base, { op: 'note', id: 'ZZA-flex-1', fields: { book: 'yolo' } }).error || ''), true);


{
  const { booksFromSleeves } = await import('../lib/books.js');
  eq('sleeves roll up to books: trading + Nikkei are Tactical', booksFromSleeves({ trading: 100, nikkei: -40, long: 25.5, hedges: -10, uae: 3, cash: 1 }), { tactical: 60, core: 25.5, hedge: -10, income: 3, cash: 1 });
  eq('no sleeves, no books', booksFromSleeves(null), null);
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
