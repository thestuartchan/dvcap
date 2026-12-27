// lib/bookPublish.js — Book v2 goes live (revamp switch-over, 21 Dec 2026).
//
// THE SWITCH. Every reader of the book (the console, the Book connector, trade cards, the Desk's
// close check, the journal, the UAE income page) reads one document: the console's (CONSOLE_KEY).
// From the switch-over its OPEN rows are Book v2's — IBKR's quantities and average costs joined to
// Stu's notes (lib/bookEngine.js) — on every scheduled statement sync. Its CLOSED rows stay as they
// were: the history the old reconcile built. Row ids are kept, so the Desk's links still hold.
//
// NOTES EDITED ON THE CONSOLE ARE NOT LOST. The console still saves whole rows. A note field Stu
// changed there since the last publish (a thesis, a level, a hard date) differs from what was
// published (the baseline) and is pulled into the v2 notes before the rows are rebuilt, logged as a
// console edit. A field changed elsewhere (the blotter, the connector) differs from the notes but
// not from the baseline, and so is left alone. Quantities and fills typed on the console are not
// notes: the next sync replaces them with IBKR's.
//
// Cash equivalents (USFR, IB01, bills) are not positions here: they are in the cash book. An open
// row v2 does not hold (not at IBKR) is dropped, and named in the answer.
//
// Pure. The caller reads and writes the keys.
import { contractKeys } from './bookRestore.js';
import { buildBook } from './bookEngine.js';
import { derivePosition } from './positions.js';

// The fields a console save can change and v2 keeps as notes. Name, exchange, quote symbol and the
// open date are the statement's or the listing check's, not Stu's typing.
export const PULL_FIELDS = Object.freeze(['thesis', 'tags', 'levels', 'hardDate', 'hardDateSet', 'sleeve', 'trade', 'plan', 'tag']);
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const isOpen = (r) => (r.derived || derivePosition(r.fills || [], { multiplier: r.multiplier, side: r.side }))?.status === 'open';
const fieldsOf = (o = {}) => Object.fromEntries(PULL_FIELDS.map(k => [k, o[k] ?? null]));

const CASH_RE = /^(USFR|IB01|SGOV|BIL|SHV|TFLO|IBTA|XEON)\b/i;
const cashLike = (r) => CASH_RE.test(String(r.symbol || '')) && !(Array.isArray(r.legs) && r.legs.length);

// Each contract of a row, signed as held (+ long, − short): a share's one line, or an option row's
// legs (a short row's legs are written as the spread bought).
export function rowContracts(r) {
  const ids = Array.isArray(r.conids) ? r.conids.map(String) : [];
  const dir = r.side === 'short' ? -1 : 1;
  const legs = Array.isArray(r.legs) ? r.legs : [];
  if (!legs.length) return ids.length === 1 ? [{ conid: ids[0], ratio: 1, sign: dir }] : [];
  if (ids.length !== legs.length) return [];
  return legs.map((l, i) => ({ conid: ids[i], ratio: Number(l.ratio) || 1, sign: legs.length === 1 ? dir : (l.side === 'short' ? -1 : 1) * dir }));
}

// The price a gone row closed at, in the row's own terms (per unit of the combo). trades: this
// statement's (lib/flexTrades.js parseTrades). → { price, date, how, note, tradeIds } or null.
export function closeOf(r, { trades = [], asOf = null } = {}) {
  const cs = rowContracts(r);
  if (cs.length) {
    const per = cs.map(c => {
      const ts = (trades || []).filter(t => String(t.conid) === c.conid && (!t.openClose || /C/.test(t.openClose)) && (t.side === 'sell') === (c.sign > 0));
      const q = ts.reduce((a, t) => a + Math.abs(t.qty || 0), 0);
      return q ? { c, vwap: ts.reduce((a, t) => a + Math.abs(t.qty) * t.price, 0) / q, date: ts.map(t => t.date).sort().at(-1), ids: ts.map(t => t.tradeId).filter(Boolean) } : null;
    });
    if (per.every(Boolean)) {
      const net = per.reduce((a, p) => a + p.c.sign * p.c.ratio * p.vwap, 0);
      const price = +(r.side === 'short' ? -net : net).toPrecision(10);
      return { price, date: per.map(p => p.date).sort().at(-1) || asOf, how: 'IBKR fills', note: 'closed at IBKR (statement fills)', tradeIds: per.flatMap(p => p.ids) };
    }
  }
  const legs = Array.isArray(r.legs) ? r.legs : [];
  const exp = legs.map(l => l.expiry).filter(Boolean).sort().at(-1);
  if (legs.length && exp && asOf && exp <= asOf) return { price: 0, date: exp, how: 'expired', note: 'expired (no longer held at IBKR after expiry)' };
  if (r.mark != null && Number.isFinite(Number(r.mark))) return { price: Number(r.mark), date: asOf, how: 'last mark', note: 'closed at IBKR; price is the last IBKR close mark (the journal has the fills)' };
  return null;
}

// Where a row id's notes live: { kind: 'group', key } or { kind: 'single', key: conid }.
function noteHome(notes, id) {
  if (notes.groups?.[id]) return { kind: 'group', key: id };
  const s = Object.entries(notes.singles || {}).find(([, v]) => v?.id === id);
  return s ? { kind: 'single', key: s[0] } : null;
}

// consoleRows: the console's rows after this sync's old reconcile (or as stored). notes: the v2
// notes (as shadowBook left them). baseline: { id: fields } from the last publish, or null (the
// first publish: every console note differing from v2 is pulled, the console being the record
// until now). positions: the statement's. → { notes, rows, baseline, pulled, dropped, counts }.
export function publishBook({ consoleRows = [], notes, baseline = null, positions = [], trades = [], asOf = null, now = new Date() } = {}) {
  const out = JSON.parse(JSON.stringify(notes));
  out.edits = out.edits || [];
  const pulled = [];
  for (const r of consoleRows) {
    if (!r?.id || !isOpen(r)) continue;
    const home = noteHome(out, r.id);
    if (!home) continue;
    const target = home.kind === 'group' ? out.groups[home.key] : out.singles[home.key];
    const was = baseline ? baseline[r.id] : null;
    const changed = [];
    for (const k of PULL_FIELDS) {
      const c = r[k] ?? null;
      if (same(c, target[k] ?? null)) continue;
      // First publish: the console is the record. After: only what moved on the console since.
      if (baseline && was && same(c, was[k] ?? null)) continue;
      if (baseline && !was) continue;
      if (c == null || c === '' || (Array.isArray(c) && !c.length)) { if (target[k] == null) continue; delete target[k]; }
      else target[k] = c;
      changed.push(k);
    }
    if (changed.length) {
      pulled.push({ id: r.id, fields: changed });
      out.edits.push({ at: now.toISOString(), by: 'console', op: 'note', id: r.id, fields: changed });
    }
  }
  out.edits = out.edits.slice(-300);
  const b = buildBook({ positions, notes: out, trades: [], asOf });
  const v2 = b.rows.map(r => ({ ...r, derived: r.derived || derivePosition(r.fills || [], { multiplier: r.multiplier, side: r.side }) }));
  const v2ids = new Set(v2.map(r => r.id));
  const closed = consoleRows.filter(r => r?.id && !isOpen(r) && !v2ids.has(r.id));
  // A row that was open and IBKR no longer holds is closed, at IBKR's own closing fills where this
  // statement has them; an option past expiry at 0; otherwise at its last IBKR close mark, said so.
  // Cash equivalents leave without a close: they moved to the cash book, they were not sold.
  const dropped = [];
  const heldKeys = new Set(v2.flatMap(contractKeys));
  for (const r of consoleRows.filter(x => x?.id && isOpen(x) && !v2ids.has(x.id))) {
    if (cashLike(r)) { dropped.push({ id: r.id, why: 'cash' }); continue; }
    const d = r.derived || derivePosition(r.fills || [], { multiplier: r.multiplier, side: r.side });
    // No fill, no expiry, no mark (an old row closed at IBKR before this statement): closed at its
    // own cost, so it stops counting as held. Its real P&L is the journal's.
    // Folded into another row (a grouping made since the last statement), not closed: every one of
    // its contracts is still held in a row of this book. Leaves without a close, as cash does.
    const realClose = closeOf(r, { trades, asOf });
    if (!realClose && contractKeys(r).length && contractKeys(r).every(k => heldKeys.has(k))) { dropped.push({ id: r.id, why: 'merged' }); continue; }
    const c = realClose || (Number.isFinite(d?.avgCost) ? { price: +d.avgCost.toPrecision(10), date: asOf, how: 'at cost', note: 'closed at IBKR before this statement; closed here at cost (the journal has the real fill)' } : null);
    if (!c) { dropped.push({ id: r.id, why: 'no price' }); continue; }
    const fill = { id: `close-${asOf}`, date: c.date || asOf, side: r.side === 'short' ? 'buy' : 'sell', qty: d.qty, price: c.price, note: c.note, ...(c.tradeIds?.length ? { tradeIds: c.tradeIds } : {}) };
    const fills2 = [...(r.fills || []), fill];
    closed.push({ ...r, fills: fills2, closedBy: 'ibkr', derived: derivePosition(fills2, { multiplier: r.multiplier, side: r.side }) });
    dropped.push({ id: r.id, why: c.how });
  }
  // A console row's fields v2 does not compute (its notes aside) ride along: a quote override, the
  // listing, a card's display preferences. Quantities, fills and cost are v2's.
  const old = new Map(consoleRows.filter(r => r?.id && isOpen(r)).map(r => [r.id, r]));
  const KEEP = ['quoteSymbol', 'name', 'exchange', 'pinned', 'color', 'note'];
  // The trades a row is made of, as ids on its one fill: the journal inbox treats a trade the book
  // already holds as known (api/flex-sync.js), as it did when the old book held every fill.
  const tradeIdsOf = (r, o) => {
    const own = new Set((r.conids || []).map(String));
    const ids = [...(o?.fills || []).flatMap(f => [f.tradeId, ...(f.tradeIds || [])]), ...(trades || []).filter(t => own.has(String(t.conid))).map(t => t.tradeId)];
    return [...new Set(ids.filter(Boolean).map(String))];
  };
  const rows = [...v2.map(r => {
    const o = old.get(r.id);
    const ids = tradeIdsOf(r, o);
    // The position's own opening date: the old row's first fill, else the saved note's. IBKR's
    // statement line carries no open date for a position built up over time.
    const firstOld = (o?.fills || []).map(f => f.date).filter(Boolean).sort()[0] || null;
    const opened = [firstOld, r.opened].filter(Boolean).sort()[0] || null;
    const f0 = r.fills?.length ? { ...r.fills[0], ...(ids.length ? { tradeIds: ids } : {}), ...(opened && opened < (r.fills[0].date || '9') ? { date: opened } : {}) } : null;
    const fills = f0 ? [f0, ...r.fills.slice(1)] : r.fills;
    const derived = derivePosition(fills || [], { multiplier: r.multiplier, side: r.side });
    if (!o) return { ...r, fills, derived, ...(opened ? { opened } : {}) };
    const extra = Object.fromEntries(KEEP.filter(k => o[k] != null && (r[k] == null || r[k] === '')).map(k => [k, o[k]]));
    return { ...r, ...extra, fills, derived, ...(opened ? { opened } : {}) };
  }), ...closed];
  const nextBaseline = Object.fromEntries(v2.map(r => [r.id, fieldsOf(r)]));
  return { notes: out, rows, baseline: nextBaseline, pulled, dropped: dropped.map(x => x.id), closes: dropped, findings: b.findings,
    counts: { open: v2.length, closed: closed.length, pulled: pulled.length, dropped: dropped.length } };
}
