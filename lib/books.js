// lib/books.js — the one label for what a position is FOR (Book redesign B1, 27 Dec 2026).
//
// WHY. Four labels described the same thing, each set somewhere else and each disagreeing: the
// console's tag (position / swing / hedge / intraday: the Discord card's sections), the performance
// sleeve (lib/sleeves.js), the Position Desk's book (hold / stock / trade / hedge / family) and the
// journal's kind. Stu chose five books (27 Dec): Core, Tactical, Hedge, Income, Cash. Every screen and
// card reads bookOf(row); a book set in the Blotter drawer wins over anything derived.
//
// DERIVED, until set:
//   cash      the one cash list (USFR, IB01, bills)              lib/cashEquivalents.js
//   income    DFM / ADX listings: the UAE dividend basket        lib/sleeves.js isUae
//   tactical  the Nikkei short (futures and EWJ sleeve), and anything tagged swing or intraday
//   hedge     tagged hedge (the family crash hedges included)
//   core      tagged position
//   null      nothing says: shown as Unlabelled, so a gap is visible rather than guessed
import { sleeveOfRow } from './sleeves.js';

export const BOOKS = Object.freeze([
  { id: 'core', label: 'Core', what: 'held for the thesis, months or longer' },
  { id: 'tactical', label: 'Tactical', what: 'swings and option trades with a plan and an exit' },
  { id: 'hedge', label: 'Hedges', what: 'protection, the family hedges included' },
  { id: 'income', label: 'Income', what: 'held for the dividend' },
  { id: 'cash', label: 'Cash', what: 'parked, not invested' },
]);
export const BOOK_IDS = Object.freeze(BOOKS.map(b => b.id));
export const bookLabel = (id) => BOOKS.find(b => b.id === id)?.label || 'Unlabelled';

// The console tag a book implies, for what still reads tags (the Discord card's old sections, the
// sleeves): kept in step when a book is set, so nothing reads a stale label.
export const TAG_FOR_BOOK = Object.freeze({ core: 'position', tactical: 'swing', hedge: 'hedge', income: 'position', cash: null });
const FROM_SLEEVE = { cash: 'cash', uae: 'income', nikkei: 'tactical', hedges: 'hedge', trading: 'tactical' };

export function bookOf(row) {
  if (!row) return null;
  if (BOOK_IDS.includes(row.book)) return row.book;
  let sleeve;
  try { sleeve = sleeveOfRow(row); } catch { sleeve = null; }
  if (FROM_SLEEVE[sleeve]) return FROM_SLEEVE[sleeve];
  // sleeveOfRow calls an untagged row "long"; only a row tagged position is Core.
  return row.tag === 'position' ? 'core' : null;
}

// ── THE PERFORMANCE SLEEVES AS BOOKS (Book redesign B5, 27 Dec 2026) ──────────────────────────────
// IBKR's month-by-month P&L is attributed to sleeves (lib/sleeves.js); Results shows it by book.
// One to one, except Tactical, which is the trading sleeve plus the Nikkei short. "long" (untagged
// holds included) is Core here: a month's P&L has to land somewhere, and Unlabelled is not a book.
export const SLEEVE_BOOK = Object.freeze({ long: 'core', trading: 'tactical', nikkei: 'tactical', hedges: 'hedge', uae: 'income', cash: 'cash' });
export function booksFromSleeves(sleeves) {
  if (!sleeves) return null;
  const out = {};
  for (const [k, v] of Object.entries(sleeves)) {
    const b = SLEEVE_BOOK[k];
    if (!b || v == null || !Number.isFinite(+v)) continue;
    out[b] = Math.round(((out[b] || 0) + +v) * 100) / 100;
  }
  return out;
}
