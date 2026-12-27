// lib/bookEdits.js — Stu's edits to Book v2 (revamp Phase 2, 21 Dec 2026).
//
// IBKR decides how many of each contract are held (lib/bookEngine.js); Stu decides what they ARE:
// which contracts form one position, and the notes it carries. These are the only writes to the
// notes, each one logged in notes.edits (the log also stops the old book being migrated again).
//
//   group    {legs:[{conid, ratio?, sign}], id? | root?, keep?}  legs form one position. Groups
//            and singles wholly inside the new legs fold into it, their notes merged (`keep`'s
//            first). A group only partly inside is refused: ungroup it first.
//   ungroup  {id}                     the group goes; its legs fall back to rows of their own. Its
//            notes are kept under notes.retired, so a regroup can take them back (keep: id).
//   note     {id | conid, fields}     thesis, tags, levels, hardDate, sleeve, trade, plan, tag, book.
//   confirm  {id}                     an automatic grouping kept as Stu's own.
//   pair     {ids:[row ids], name, id?} positions traded as one relative-value idea (IEF against
//            LQD): each keeps its own row and IBKR size; the pair links them and carries notes.
//            A row already in another pair is refused: unpair it first.
//   unpair   {id}                     the link goes; the rows stay as they are.
//
// Pure (applyBookEdit) plus one store call (editBook2) shared by the console route and the Book
// connector. Private: positions and notes never leave the gated routes.
import { BOOK_IDS, TAG_FOR_BOOK } from './books.js';
import { NOTE_FIELDS, buildBook, BOOK2_NOTES_KEY, BOOK2_SHADOW_KEY } from './bookEngine.js';
import { fitId } from './rowIds.js';
import { legLabel } from './instruments.js';

export const EDIT_OPS = Object.freeze(['group', 'ungroup', 'note', 'confirm', 'pair', 'unpair']);
export const EDITABLE_FIELDS = Object.freeze(['thesis', 'tags', 'levels', 'hardDate', 'sleeve', 'trade', 'plan', 'tag', 'book']);
// What a position is FOR, as the Discord card sections it (lib/factorExposure.js TAGS); '' clears it.
const TAG_VALUES = ['position', 'swing', 'hedge', 'intraday'];
const EDIT_LOG_MAX = 300;
const clone = (o) => JSON.parse(JSON.stringify(o ?? null));
const notesOf = (o = {}) => Object.fromEntries(NOTE_FIELDS.filter(k => o[k] !== undefined && o[k] !== '' && !(Array.isArray(o[k]) && !o[k].length)).map(k => [k, o[k]]));

function normLegs(legs) {
  if (!Array.isArray(legs) || legs.length < 1 || legs.length > 4) return { error: 'legs: one to four contracts' };
  const out = [];
  for (const l of legs) {
    const conid = String(l?.conid ?? '').trim();
    const ratio = l?.ratio == null ? 1 : Number(l.ratio);
    const sign = Number(l?.sign);
    if (!/^\d{3,12}$/.test(conid)) return { error: 'each leg needs an IBKR contract id (conid)' };
    if (!Number.isInteger(ratio) || ratio < 1 || ratio > 10) return { error: 'ratio: a whole number from 1 to 10' };
    if (sign !== 1 && sign !== -1) return { error: 'sign: 1 for a long leg, -1 for a short one' };
    if (out.some(x => x.conid === conid)) return { error: `contract ${conid} is listed twice` };
    out.push({ conid, ratio, sign });
  }
  return { legs: out };
}

function cleanFields(fields) {
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return { error: 'fields: an object' };
  const bad = Object.keys(fields).filter(k => !EDITABLE_FIELDS.includes(k));
  if (bad.length) return { error: `not editable here: ${bad[0]} (editable: ${EDITABLE_FIELDS.join(', ')})` };
  const f = { ...fields };
  if (f.thesis != null && typeof f.thesis !== 'string') return { error: 'thesis: text' };
  if (f.tags != null && !(Array.isArray(f.tags) && f.tags.every(t => typeof t === 'string'))) return { error: 'tags: a list of words' };
  if (f.levels != null && !Array.isArray(f.levels)) return { error: 'levels: a list' };
  if (f.hardDate != null && f.hardDate !== '' && !/^\d{4}-\d{2}-\d{2}$/.test(String(f.hardDate))) return { error: 'hardDate: YYYY-MM-DD' };
  if (f.tag != null && f.tag !== '' && !TAG_VALUES.includes(f.tag)) return { error: `tag: one of ${TAG_VALUES.join(', ')}` };
  if (f.book != null && f.book !== '' && !BOOK_IDS.includes(f.book)) return { error: `book: one of ${BOOK_IDS.join(', ')}` };
  // The book is the label; the console tag follows it, so what still reads tags agrees.
  if (f.book && f.tag === undefined && TAG_FOR_BOOK[f.book]) f.tag = TAG_FOR_BOOK[f.book];
  if (typeof f.thesis === 'string') f.thesis = f.thesis.slice(0, 2000);
  if (Array.isArray(f.tags)) f.tags = [...new Set(f.tags.map(t => t.trim()).filter(Boolean))].slice(0, 20);
  return { fields: f };
}

// One edit on the notes. → { notes, applied: {op, id, ...} } or { error }. Never mutates its input.
export function applyBookEdit(notes0, edit = {}, { now = new Date(), by = 'stu' } = {}) {
  if (!notes0?.groups) return { error: 'the new book has no notes yet: wait for the next statement sync' };
  const op = String(edit.op || '');
  if (!EDIT_OPS.includes(op)) return { error: `op: one of ${EDIT_OPS.join(', ')}` };
  const notes = clone(notes0);
  notes.singles = notes.singles || {}; notes.edits = notes.edits || []; notes.retired = notes.retired || {}; notes.pairs = notes.pairs || {};
  const at = now.toISOString();
  let applied;

  if (op === 'group') {
    const n = normLegs(edit.legs);
    if (n.error) return { error: n.error };
    const set = new Set(n.legs.map(l => l.conid));
    const absorbed = [], partial = [];
    for (const [gid, g] of Object.entries(notes.groups)) {
      const ids = (g.legs || []).map(l => String(l.conid));
      const inside = ids.filter(c => set.has(c)).length;
      if (inside === ids.length && ids.length) absorbed.push(gid);
      else if (inside) partial.push(gid);
    }
    const id = edit.id ? fitId(String(edit.id)) : edit.root ? fitId(`${String(edit.root).toUpperCase()}-flex-opt-${n.legs.map(l => l.conid).join('-')}`) : null;
    if (!id) return { error: 'give the group an id, or the underlying (root) to name it by' };
    const blocking = partial.filter(g => g !== id);
    if (blocking.length) return { error: `${blocking[0]} holds some of these legs and others too: ungroup it first` };
    const singles = Object.entries(notes.singles).filter(([conid]) => set.has(conid));
    // Notes to carry: `keep` first (a group, a retired group or a single's id), then the rest.
    const sources = [];
    const keep = edit.keep ? String(edit.keep) : null;
    if (keep) {
      const k = notes.groups[keep] || notes.retired[keep] || singles.find(([, s]) => s.id === keep)?.[1];
      if (!k) return { error: `keep: no group or position ${keep}` };
      sources.push(k);
    }
    for (const gid of absorbed) if (gid !== keep) sources.push(notes.groups[gid]);
    for (const [, s] of singles) if (s.id !== keep) sources.push(s);
    const merged = {};
    for (const s of sources) for (const [k, v] of Object.entries(notesOf(s))) if (merged[k] === undefined) merged[k] = v;
    for (const gid of absorbed) delete notes.groups[gid];
    for (const [conid] of singles) delete notes.singles[conid];
    if (keep) delete notes.retired[keep];
    notes.groups[id] = { legs: n.legs, ...merged, by, editedAt: at };
    applied = { op, id, legs: n.legs, folded: [...absorbed.filter(g => g !== id), ...singles.map(([, s]) => s.id).filter(Boolean)] };
  } else if (op === 'ungroup') {
    const id = String(edit.id || '');
    const g = notes.groups[id];
    if (!g) return { error: `no group ${id}` };
    notes.retired[id] = { ...g, retiredAt: at };
    delete notes.groups[id];
    applied = { op, id, legs: g.legs };
  } else if (op === 'pair') {
    const ids = Array.isArray(edit.ids) ? [...new Set(edit.ids.map(x => String(x || '').trim()).filter(Boolean))] : [];
    if (ids.length < 2 || ids.length > 4) return { error: 'ids: two to four positions (their row ids)' };
    const name = String(edit.name || '').trim().slice(0, 60) || ids.map(x => x.split('-')[0]).join('/');
    const id = fitId(String(edit.id || `pair-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`));
    const taken = Object.entries(notes.pairs).find(([pid, p]) => pid !== id && (p.members || []).some(m => ids.includes(m)));
    if (taken) return { error: `${(taken[1].members || []).find(m => ids.includes(m))} is already in ${taken[1].name || taken[0]}: unpair it first` };
    notes.pairs[id] = { ...(notes.pairs[id] || {}), name, members: ids, by, editedAt: at };
    applied = { op, id, name, members: ids };
  } else if (op === 'unpair') {
    const id = String(edit.id || '');
    if (!notes.pairs[id]) return { error: `no pair ${id}` };
    notes.retired[id] = { ...notes.pairs[id], retiredAt: at };
    delete notes.pairs[id];
    applied = { op, id };
  } else if (op === 'confirm') {
    const id = String(edit.id || '');
    const g = notes.groups[id];
    if (!g) return { error: `no group ${id}` };
    const { auto: _a, how: _h, proposedAt: _p, ...rest } = g;
    notes.groups[id] = { ...rest, confirmedFrom: g.how || 'automatic', by, editedAt: at };
    applied = { op, id };
  } else {
    const c = cleanFields(edit.fields);
    if (c.error) return { error: c.error };
    const id = edit.id ? String(edit.id) : null, conid = edit.conid ? String(edit.conid) : null;
    if (id && notes.groups[id]) {
      notes.groups[id] = { ...notes.groups[id], ...c.fields, by, editedAt: at };
    } else if (id && notes.pairs[id]) {
      notes.pairs[id] = { ...notes.pairs[id], ...c.fields, by, editedAt: at };
    } else {
      const hit = Object.entries(notes.singles).find(([k, s]) => (conid && k === conid) || (id && s.id === id));
      if (hit) notes.singles[hit[0]] = { ...hit[1], ...c.fields, by, editedAt: at };
      else if (conid && /^\d{3,12}$/.test(conid)) notes.singles[conid] = { ...(id ? { id } : {}), ...c.fields, by, editedAt: at };
      else return { error: `no position ${id || conid}: give its id, or its conid for one not yet noted` };
    }
    applied = { op, id: id || conid, fields: Object.keys(c.fields) };
  }
  notes.edits = [...notes.edits, { at, by, ...applied, ...(edit.reason ? { reason: String(edit.reason).slice(0, 200) } : {}) }].slice(-EDIT_LOG_MAX);
  return { notes, applied };
}

// The shadow rebuilt from its own stored statement lines and the edited notes. Pure.
export function rebuildShadow(shadow, notes, { at = new Date().toISOString() } = {}) {
  if (!Array.isArray(shadow?.positions)) return null;
  const b = buildBook({ positions: shadow.positions, notes, trades: [], asOf: shadow.asOf });
  const kinds = {};
  for (const f of b.findings) kinds[f.kind] = (kinds[f.kind] || 0) + 1;
  return { ...shadow, at, rows: b.rows, findings: b.findings, pairs: notes.pairs || {},
    summary: { ...(shadow.summary || {}), rows: b.counts.rows, saved: b.counts.saved, proposed: b.counts.proposed, findings: kinds, edited: at } };
}

// Read, edit, write. kv: { get(key), set(key, value) }. → { ok, applied, rows?, findings? } or { ok:false, why }.
export async function editBook2(edit, { kv, by = 'stu', now = new Date() } = {}) {
  const [notes, shadow] = await Promise.all([kv.get(BOOK2_NOTES_KEY).catch(() => null), kv.get(BOOK2_SHADOW_KEY).catch(() => null)]);
  const r = applyBookEdit(notes, edit, { now, by });
  if (r.error) return { ok: false, why: r.error };
  const next = rebuildShadow(shadow, r.notes, { at: now.toISOString() });
  await kv.set(BOOK2_NOTES_KEY, r.notes);
  if (next) await kv.set(BOOK2_SHADOW_KEY, next);
  const touched = next ? next.rows.filter(x => (x.conids || []).some(c => (r.applied.legs || []).some(l => l.conid === c)) || x.id === r.applied.id || (r.applied.members || []).includes(x.id)) : [];
  return { ok: true, applied: r.applied, rebuilt: !!next,
    rows: touched.map(x => ({ id: x.id, symbol: x.symbol, side: x.side, qty: x.derived?.qty ?? null, structure: Array.isArray(x.legs) && x.legs.length ? legLabel(x.legs) : null, origin: x.origin })),
    findings: next ? next.findings.length : null };
}
