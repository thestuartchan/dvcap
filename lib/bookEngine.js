// lib/bookEngine.js — Book v2: IBKR is the only source of quantities (revamp Phase 1, 19 Dec 2026).
//
// WHY. The book was a second ledger. Every IBKR fill had to be guessed into it (lib/flex.js
// reconcile: adoption, phantom dates, acks), and every guess that missed, or every day the Flex
// token was dead, left the book and the broker apart. On 19 Dec the two differed on 14 contracts.
//
// THE MODEL. Three layers, and only the first holds a number of contracts:
//   1. POSITIONS: what the statement says is held, per contract (conid). Never edited here.
//   2. GROUPS: which contracts form one position (a spread's legs, with ratio and sign), plus Stu's
//      notes on it: thesis, tags, levels, hard date, sleeve. Keyed by IBKR contract id.
//   3. EDITS: Stu's changes to layer 2, logged. They always win over anything automatic.
// A row the console shows is layer 1 joined to layer 2. It cannot hold a quantity IBKR does not,
// so "IBKR holds more / less / opposite" cannot happen; only "not grouped yet" can.
//
// GROUPING, in order:
//   a. Saved groups (migrated from the old book, or confirmed by Stu): as many whole units as every
//      leg can cover. Leftover contracts fall through.
//   b. Legs filled in ONE IBKR ORDER (the Flex trades' orderId) on one underlying: a proposed group.
//   c. Same underlying, same open date, equal size, both signs (lib/flex.js optionAdds' old rule).
//   d. Anything left is a row of its own.
// Proposals (b, c) are returned for the caller to save, so a group stays put once seen. Their ids
// are the old import's (<root>-flex-opt-<conids>), so a card the old book already held keeps its id.
//
// Pure: statement positions, saved notes and trades in; rows and findings out. No I/O.
import { classOf, rowFromPosition, optionContractOf } from './flex.js';
import { optionRow } from './instruments.js';
import { derivePosition } from './positions.js';
import { fitId } from './rowIds.js';

export const BOOK2_NOTES_KEY = 'dvcap:book2:notes:v1';
export const BOOK2_SHADOW_KEY = 'dvcap:book2:shadow:v1';
// The last publish to the console (lib/bookPublish.js): the note baseline, what was pulled and closed.
export const BOOK2_PUBLISH_KEY = 'dvcap:book2:publish:v1';
// Stu's notes a group or a single carries onto its row. Quantity, cost and fills are never here.
// tag (position | swing | hedge | intraday) joined 27 Dec 2026: the Discord card sections the book by
// it, and the switch-over had dropped it with every console row (lib/bookRestore.js puts it back).
export const NOTE_FIELDS = Object.freeze(['thesis', 'tags', 'levels', 'hardDate', 'hardDateSet', 'sleeve', 'trade',
  'name', 'exchange', 'quoteSymbol', 'opened', 'plan', 'tag', 'book']);
const EPS = 1e-9;

// v2 (19 Dec 2026): migration shares a contract between cards by quantity and keeps the old import's
// ids. Notes of an older version, holding nothing Stu wrote yet, are migrated again.
export const NOTES_VERSION = 2;
export const emptyNotes = () => ({ v: NOTES_VERSION, groups: {}, singles: {}, pairs: {}, edits: [] });
const pick = (o = {}) => Object.fromEntries(NOTE_FIELDS.filter(k => o[k] !== undefined).map(k => [k, o[k]]));
const lineId = (p) => String(p.conid || `${p.assetCategory}:${p.symbol}`);
const sgn = (x) => (x < 0 ? -1 : 1);

// The statement's lines the book holds: shares, futures, options. Cash equivalents and FX are not
// positions here (lib/flex.js cashBookOf keeps them).
export function bookLines(positions = []) {
  const lines = [], skipped = { cash: 0, other: 0 };
  for (const p of positions || []) {
    const cls = classOf(p);
    if (cls === 'cash' || cls === 'other') { skipped[cls]++; continue; }
    if (!(Math.abs(Number(p.qty)) > EPS)) continue;
    lines.push({ ...p, id: lineId(p), cls });
  }
  return { lines, skipped };
}

// One option position from its legs: n units of the combo, each leg { line, ratio, sign }.
// Net price per unit = Σ sign × ratio × the leg's average cost. A net credit is the spread SOLD:
// a short row whose legs are written as the spread bought (the convention lib/flex.js optionAdds set).
function optionPosition(legs, n, { id, asOf }) {
  const first = legs[0].line;
  const net0 = +legs.reduce((a, l) => a + l.sign * l.ratio * (l.line.costBasisPrice ?? NaN), 0).toPrecision(12);
  if (!Number.isFinite(net0)) return null;
  const single = legs.length === 1;
  const short = single ? legs[0].sign < 0 : net0 < 0;
  const out = legs.map(l => {
    const c = optionContractOf(l.line);
    if (!c) return null;
    const legSign = single ? 1 : (short ? -l.sign : l.sign);
    return { right: c.type === 'put' ? 'P' : 'C', strike: c.strike, expiry: c.expiry, side: legSign < 0 ? 'short' : 'long', ratio: l.ratio };
  });
  if (out.some(l => !l)) return null;
  const opened = legs.map(l => l.line.openDate).filter(Boolean).sort()[0] || asOf;
  const made = optionRow({ underlying: first.root, legs: out, side: short ? 'short' : 'long', qty: n, price: Math.abs(net0),
    date: opened, currency: first.currency || 'USD', multiplier: first.multiplier, id });
  if (made.error) return null;
  return { ...made.row, fills: made.row.fills.map(f => ({ ...f, id: 'f0', note: single ? 'IBKR average cost' : 'IBKR legs\' average costs, netted' })) };
}

function shareRow(line, qty, { id, asOf }) {
  const r = rowFromPosition({ ...line, qty }, { asOf });
  return { ...r, id: id || r.id, tags: [] };
}

const withDerived = (r) => ({ ...r, derived: derivePosition(r.fills || [], { multiplier: r.multiplier, side: r.side }) });
// IBKR's close mark for the row, in the row's own terms: a share's or a lone option's mark; a
// combo's legs netted the way its price was (a credit spread's mark is what buying it back costs).
function markOf(legs, row) {
  if (legs.length === 1) return legs[0].line.markPrice ?? null;
  const m = legs.reduce((a, l) => a + l.sign * l.ratio * (l.line.markPrice ?? NaN), 0);
  return Number.isFinite(m) ? +(row.side === 'short' ? -m : m).toPrecision(12) : null;
}
// A saved opening date (the old book's first fill, migrated into the notes) dates the row's one
// fill: IBKR's statement line has no open date for a position built up over time.
const datedFills = (fills, opened) => (opened && fills?.length && opened < (fills[0].date || '9') ? [{ ...fills[0], date: opened }, ...fills.slice(1)] : fills);
const finish = (row, note, { conids, origin, legs, asOf }) => withDerived({ ...row, thesis: '', ...pick(note), source: 'ibkr', origin, conids,
  fills: datedFills(row.fills, note?.opened), mark: legs ? markOf(legs, row) : null, markAsOf: asOf || null });

// a. Saved groups. Whole units only: n = min over legs of |held| / ratio, and every leg must still
// point the way the group says. Returns the row and takes what it used from `left`.
function fromGroup(gid, g, byId, left, opts) {
  const legs = (g.legs || []).map(l => ({ ...l, line: byId.get(String(l.conid)) }));
  const missing = legs.filter(l => !l.line || Math.abs(left.get(l.line.id) || 0) < EPS);
  if (missing.length === legs.length) return { finding: { kind: 'group-closed', id: gid, note: 'no leg held at IBKR: closed, expired or assigned' } };
  if (missing.length) return { finding: { kind: 'group-broken', id: gid, note: `${missing.length} of ${legs.length} legs no longer held: regroup what is left`, conids: missing.map(l => String(l.conid)) } };
  const flipped = legs.filter(l => sgn(left.get(l.line.id)) !== l.sign);
  if (flipped.length) return { finding: { kind: 'group-flipped', id: gid, note: 'a leg is held the other way round from the saved group', conids: flipped.map(l => String(l.conid)) } };
  const n = Math.min(...legs.map(l => Math.floor(Math.abs(left.get(l.line.id)) / l.ratio + EPS)));
  if (!(n > 0)) return { finding: { kind: 'group-broken', id: gid, note: 'a leg holds less than one unit of the group' } };
  const row = legs[0].line.cls === 'option'
    ? optionPosition(legs.map(l => ({ line: l.line, ratio: l.ratio, sign: l.sign })), n, { id: gid, asOf: opts.asOf })
    : (legs.length === 1 ? shareRow(legs[0].line, legs[0].sign * n * legs[0].ratio, { id: gid, asOf: opts.asOf }) : null);
  if (!row) return { finding: { kind: 'group-unbuilt', id: gid, note: 'the legs could not be built into a row' } };
  for (const l of legs) left.set(l.line.id, +(left.get(l.line.id) - l.sign * n * l.ratio).toFixed(6));
  return { row: finish(row, g, { conids: legs.map(l => l.line.id), origin: g.auto ? 'auto' : 'saved', legs, asOf: opts.asOf }) };
}

// Ratios from sizes: [2, 4] → [1, 2]. Null when they do not reduce to small whole numbers.
function ratiosOf(sizes) {
  const ints = sizes.map(s => Math.round(Math.abs(s)));
  if (ints.some((s, i) => !(s > 0) || Math.abs(s - Math.abs(sizes[i])) > EPS)) return null;
  const gcd = (a, b) => (b ? gcd(b, a % b) : a);
  const g = ints.reduce(gcd);
  const r = ints.map(s => s / g);
  return r.every(x => x <= 10) ? r : null;
}

// b, c. Proposed groups among the options still unassigned.
function proposeGroups(lines, left, trades = []) {
  const open = lines.filter(l => l.cls === 'option' && Math.abs(left.get(l.id) || 0) > EPS);
  const byId = new Map(open.map(l => [l.id, l]));
  const taken = new Set(), out = [];
  // b. One order, one underlying, both signs. Newest orders first, so an add's order does not pull
  // legs away from the order that opened them (an add's legs are already in a saved group anyway).
  const orders = new Map();
  for (const t of trades || []) {
    if (!t?.orderId || !t.conid || !byId.has(String(t.conid))) continue;
    if (t.openClose && !/O/.test(t.openClose)) continue;   // closing fills say nothing about what is held
    const o = orders.get(t.orderId) || { date: t.date || '', legs: new Map() };
    o.legs.set(String(t.conid), (o.legs.get(String(t.conid)) || 0) + (t.side === 'sell' ? -1 : 1) * (t.qty || 0));
    orders.set(t.orderId, o);
  }
  for (const [, o] of [...orders.entries()].sort((a, b) => String(b[1].date).localeCompare(String(a[1].date)))) {
    const ids = [...o.legs.keys()].filter(id => !taken.has(id));
    if (ids.length < 2 || ids.length > 4) continue;
    const ls = ids.map(id => byId.get(id));
    if (new Set(ls.map(l => l.root)).size !== 1) continue;
    const sizes = ids.map(id => o.legs.get(id));
    if (!sizes.some(s => s > 0) || !sizes.some(s => s < 0)) continue;
    const ratio = ratiosOf(sizes);
    if (!ratio) continue;
    const legs = ids.map((id, i) => ({ conid: id, ratio: ratio[i], sign: sgn(sizes[i]) }));
    if (legs.some(l => sgn(left.get(l.conid)) !== l.sign)) continue;
    out.push({ id: fitId(`${ls[0].root}-flex-opt-${ids.join('-')}`), how: 'one IBKR order', legs, auto: true });
    ids.forEach(id => taken.add(id));
  }
  // c. Same underlying, same open date, equal size, both signs.
  const buckets = new Map();
  for (const l of open) {
    if (taken.has(l.id)) continue;
    const k = `${l.root}|${l.currency || 'USD'}|${l.openDate || ''}`;
    buckets.set(k, [...(buckets.get(k) || []), l]);
  }
  for (const ls of buckets.values()) {
    const q = ls.map(l => left.get(l.id));
    if (ls.length < 2 || ls.length > 4 || !q.every(x => Math.abs(Math.abs(x) - Math.abs(q[0])) < EPS)) continue;
    if (!q.some(x => x > 0) || !q.some(x => x < 0)) continue;
    out.push({ id: fitId(`${ls[0].root}-flex-opt-${ls.map(l => l.id).join('-')}`), how: 'same underlying, day and size', auto: true,
      legs: ls.map(l => ({ conid: l.id, ratio: 1, sign: sgn(left.get(l.id)) })) });
    ls.forEach(l => taken.add(l.id));
  }
  return out;
}

// THE BOOK. positions: lib/flex.js parseStatement(...).positions. notes: the BOOK2_NOTES_KEY doc.
// trades: lib/flexTrades.js parseTrades(...) (for order ids; optional).
export function buildBook({ positions = [], notes = emptyNotes(), trades = [], asOf = null } = {}) {
  const { lines, skipped } = bookLines(positions);
  const byId = new Map(lines.map(l => [l.id, l]));
  const left = new Map(lines.map(l => [l.id, Number(l.qty)]));
  const rows = [], findings = [];
  const opts = { asOf };
  for (const [gid, g] of Object.entries(notes?.groups || {}).sort(([a], [b]) => a.localeCompare(b))) {
    const r = fromGroup(gid, g, byId, left, opts);
    if (r.row) rows.push(r.row); else findings.push(r.finding);
  }
  const proposals = proposeGroups(lines, left, trades);
  for (const p of proposals) {
    const r = fromGroup(p.id, p, byId, left, opts);
    if (r.row) rows.push(r.row); else findings.push({ ...r.finding, kind: 'proposal-unbuilt' });
  }
  // d. What is left, one row per contract. A single's saved notes find it by contract id.
  for (const l of lines) {
    const q = left.get(l.id);
    if (Math.abs(q) < EPS) continue;
    const note = notes?.singles?.[l.id] || null;
    const row = l.cls === 'option'
      ? optionPosition([{ line: l, ratio: 1, sign: sgn(q) }], Math.abs(q), { id: note?.id || fitId(`${l.root}-c${l.id}`), asOf })
      : shareRow(l, q, { id: note?.id, asOf });
    if (!row) { findings.push({ kind: 'line-unbuilt', conid: l.id, note: 'the statement line could not be built into a row' }); continue; }
    rows.push(finish(row, note || {}, { conids: [l.id], origin: note ? 'saved' : 'new', legs: [{ line: l, ratio: 1, sign: sgn(q) }], asOf }));
    if (!note && l.cls === 'option') findings.push({ kind: 'ungrouped', id: row.id, conid: l.id, note: 'an option on its own: group it if it is a leg of a spread' });
    left.set(l.id, 0);
  }
  // PAIRS (21 Dec 2026): positions Stu trades as one relative-value idea (IEF against LQD). Each leg
  // stays its own row with IBKR's own size; the pair is a link and its notes, never a quantity.
  for (const [pid, pr] of Object.entries(notes?.pairs || {})) {
    const members = (pr.members || []).map(String);
    const held = rows.filter(r => members.includes(r.id));
    for (const r of held) r.pair = { id: pid, name: pr.name || pid, members };
    if (!held.length) findings.push({ kind: 'pair-closed', id: pid, note: `${pr.name || pid}: no leg held at IBKR` });
    else if (held.length < members.length) findings.push({ kind: 'pair-broken', id: held[0].id, pair: pid, note: `${pr.name || pid}: one leg left, the other is no longer held` });
  }
  return { rows, proposals: proposals.map(({ id, how, legs }) => ({ id, how, legs })), findings,
    counts: { lines: lines.length, rows: rows.length, saved: rows.filter(r => r.origin === 'saved').length,
      proposed: proposals.length, skipped } };
}

// ── MIGRATION: the old book's rows onto contract ids ──────────────────────────────────────────
// Each open row keeps its id (the Position Desk's rules point at it) and its notes. Its legs are
// found among the statement's lines by contract; a row whose legs are not all held is reported,
// not guessed. A contract two rows both claim goes to the first, and the second is reported.
export function migrateRows(rows = [], positions = []) {
  const { lines } = bookLines(positions);
  const opt = new Map(), other = new Map();
  for (const l of lines) {
    if (l.cls === 'option') { const c = optionContractOf(l); if (c) opt.set(`${c.root}|${c.expiry}|${c.type === 'put' ? 'P' : 'C'}|${+c.strike}`, l); }
    else other.set(`${l.cls}|${l.root}|${l.currency || 'USD'}`, l);
  }
  const notes = emptyNotes(), report = [];
  // What each contract still has to give, signed. Two cards may share a contract (a spread and its
  // roll on one strike) as long as IBKR holds enough of it for both.
  const avail = new Map(lines.map(l => [l.id, Number(l.qty)]));
  const covers = (id, need) => { const a = avail.get(id) || 0; return Math.sign(a) === Math.sign(need) && Math.abs(a) + 1e-9 >= Math.abs(need); };
  const take = (id, need) => avail.set(id, +((avail.get(id) || 0) - need).toFixed(6));
  for (const r of rows || []) {
    const d = r.derived || derivePosition(r.fills || [], { multiplier: r.multiplier, side: r.side });
    if (d?.status !== 'open' || !(d.qty > 0)) continue;
    const dir = String(r.side || 'long') === 'short' ? -1 : 1;
    const legs = Array.isArray(r.legs) && r.legs.length ? r.legs : null;
    if (legs) {
      const root = String(r.underlying || r.symbol || '').toUpperCase();
      const found = legs.map(l => ({ l, line: opt.get(`${root}|${l.expiry}|${String(l.right).toUpperCase().slice(0, 1)}|${+l.strike}`) }));
      const lost = found.filter(f => !f.line);
      if (lost.length) { report.push({ kind: 'not-held', id: r.id, note: `${lost.length} of ${legs.length} legs not held at IBKR` }); continue; }
      const legs2 = found.map(f => ({ conid: f.line.id, ratio: Math.round(Number(f.l.ratio) || 1), sign: (f.l.side === 'short' ? -1 : 1) * dir }));
      const short = legs2.find(l => !covers(l.conid, l.sign * l.ratio * d.qty));
      if (short) { report.push({ kind: sgn(avail.get(short.conid) || 0) !== short.sign && Math.abs(avail.get(short.conid) || 0) > 1e-9 ? 'flipped' : 'shared-contract', id: r.id, note: 'IBKR does not hold enough of a leg for this card as saved' }); continue; }
      legs2.forEach(l => take(l.conid, l.sign * l.ratio * d.qty));
      notes.groups[r.id] = { legs: legs2,
        ...pick(r), opened: r.opened || (r.fills || []).map(f => f.date).filter(Boolean).sort()[0] || null, migratedFrom: 'v1' };
    } else {
      const cls = r.margined ? 'futures' : 'shares';
      const root = String(r.symbol || '').toUpperCase().replace(/\.(HK|AE|L)$/, '').replace(/^0+(?=\d)/, '');
      const line = other.get(`${cls}|${root}|${String(r.currency || 'USD').toUpperCase()}`);
      if (!line) { report.push({ kind: 'not-held', id: r.id, note: 'not held at IBKR' }); continue; }
      if (notes.singles[line.id]) { report.push({ kind: 'shared-contract', id: r.id, with: notes.singles[line.id].id }); continue; }
      notes.singles[line.id] = { id: r.id, ...pick(r), migratedFrom: 'v1' };
    }
  }
  return { notes, report, counts: { groups: Object.keys(notes.groups).length, singles: Object.keys(notes.singles).length, reported: report.length } };
}

// ── SHADOW COMPARISON ─────────────────────────────────────────────────────────────────────────
// The old book against the new, per contract: what the old ledger has drifted to. Counts and keys
// only; the caller decides what to show.
export function compareBooks(oldRows = [], newRows = [], contractsOf) {
  const a = contractsOf(oldRows), b = contractsOf(newRows);
  const keys = [...new Set([...a.keys(), ...b.keys()])].sort();
  const diffs = [];
  for (const k of keys) {
    const x = a.get(k)?.qty ?? 0, y = b.get(k)?.qty ?? 0;
    if (Math.abs(x - y) > 1e-6) diffs.push({ key: k, label: (a.get(k) || b.get(k)).label, old: x, ibkr: y });
  }
  return { same: keys.length - diffs.length, differ: diffs.length, diffs };
}
