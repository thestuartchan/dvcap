// lib/bookRestore.js — put back what the switch-over to Book v2 dropped: each position's tag and a
// share's opening date. Pure: the route (api/flex-sync.js goLive) reads the stores and writes once.
//
// WHY (27 Dec 2026). The Discord portfolio card sections the book by the console's tag (Positions,
// Swings, Hedges) and says how long each was held from its first fill. Book v2's notes never carried
// the tag, and its migration saved an opening date only for multi-leg groups, so the first live
// sync (22 Dec) rewrote every console row without a tag and dated every share's one fill the
// statement day: the card went to one "Untagged" list, every share "held 4d".
//
// WHERE THE TRUTH IS. The console's rollback copies (lib/kv.js CONSOLE_SNAP_PREFIX, 90 days): the
// newest one taken before the switch-over holds each row's tag and real first fill, by the same row
// id Book v2 kept. Where it has no tag for a row (opened after it was taken), the Position Desk's
// book for that position is the next-best statement of what it is for, mapped below. Nothing here
// overwrites a value that is set: it fills gaps, once.
const TAGS = ['position', 'swing', 'hedge', 'intraday'];
// The Desk's books (Stu's call on the Desk page) → the console's tags.
export const DESK_TO_TAG = Object.freeze({ hold: 'position', stock: 'swing', trade: 'swing', hedge: 'hedge', family: 'hedge' });

const firstFill = (row) => (row?.fills || []).map(f => f?.date).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''))).sort()[0] || null;

// The newest copy taken before `before` (ISO), from the index [{label, at}]. → its label or null.
export function pickSnapshot(index = [], before) {
  return (index || []).filter(x => x?.label && x.at && (!before || x.at < before)).sort((a, b) => String(b.at).localeCompare(String(a.at)))[0]?.label || null;
}

// notes: Book v2 notes; snapshotRows: the copy's console rows; desk: the Desk mirror
// ({positions: [{dvcapId, group}]}); liveFrom: the switch-over day (YYYY-MM-DD) — an opening date on
// or after it is the statement's, not the position's. → { notes, counts: {tag, tagFromDesk, opened} }.
export function restoreNotes(notes0, { snapshotRows = [], desk = null, liveFrom = null } = {}) {
  const notes = JSON.parse(JSON.stringify(notes0 || {}));
  const snap = new Map((snapshotRows || []).filter(r => r?.id).map(r => [r.id, r]));
  const deskGroup = new Map((desk?.positions || []).filter(p => p?.dvcapId && DESK_TO_TAG[p.group]).map(p => [p.dvcapId, DESK_TO_TAG[p.group]]));
  const counts = { tag: 0, tagFromDesk: 0, opened: 0 };
  const fix = (id, note) => {
    const old = snap.get(id);
    if (!note.tag) {
      if (TAGS.includes(old?.tag)) { note.tag = old.tag; counts.tag++; }
      else if (deskGroup.has(id)) { note.tag = deskGroup.get(id); counts.tagFromDesk++; }
    }
    const first = firstFill(old);
    if (first && (!liveFrom || first < liveFrom) && (!note.opened || note.opened >= (liveFrom || '9') || first < note.opened)) {
      if (note.opened !== first) { note.opened = first; counts.opened++; }
    }
  };
  for (const [id, g] of Object.entries(notes.groups || {})) fix(id, g);
  for (const s of Object.values(notes.singles || {})) if (s?.id) fix(s.id, s);
  return { notes, counts };
}

// ── THE CONSOLE ROWS THEMSELVES, OPEN AND CLOSED (27 Dec 2026) ───────────────
// A position closed after the switch-over closed from a row whose one fill already carried the
// statement day, so the Closed card read "held 3d" for trades held for months; and its tag was
// gone too. Same copy, same rule: a tag only where none is set, an opening date only where the
// row's first fill is on or after the switch-over and the copy's is before it.
export function restoreRows(rows = [], { snapshotRows = [], liveFrom = null } = {}) {
  const snap = new Map((snapshotRows || []).filter(r => r?.id).map(r => [r.id, r]));
  const counts = { tag: 0, opened: 0 };
  const out = (rows || []).map(r => {
    const old = r?.id ? snap.get(r.id) : null;
    if (!old) return r;
    let next = r;
    if (!r.tag && TAGS.includes(old.tag)) { next = { ...next, tag: old.tag }; counts.tag++; }
    const first = firstFill(old), f0 = next.fills?.[0];
    if (first && f0 && liveFrom && first < liveFrom && String(f0.date || '') >= liveFrom) {
      next = { ...next, fills: [{ ...f0, date: first }, ...next.fills.slice(1)] }; counts.opened++;
    }
    return next;
  });
  return { rows: out, counts };
}

// Each contract a row is made of, by what it IS rather than an id (an old console row often has
// none): "ROOT|expiry|C|strike" for an option leg, "ROOT" for shares or a future.
export function contractKeys(r) {
  const root = String(r?.underlying || r?.symbol || '').toUpperCase().split(/\s/)[0].replace(/\.(HK|AE|L)$/, '').replace(/^0+(?=\d)/, '');
  const legs = Array.isArray(r?.legs) ? r.legs : [];
  // No legs: shares or a future by its root. A leg-less row whose symbol names an option ("ZZT 100P")
  // matches nothing: by root it would pass for the shares.
  if (!legs.length) return root && !/\s\S*\d/.test(String(r?.symbol || '').trim()) ? [root] : [];
  return legs.map(l => `${root}|${l.expiry}|${String(l.right || '').toUpperCase().slice(0, 1)}|${+l.strike}`);
}

// An old row "closed at cost" whose every contract is still held inside another row was never
// closed: it was folded into that row (a grouping), and its close is a phantom 0R trade on the
// Closed card. → the rows without them, and their ids.
export function dropPhantomCloses(rows = []) {
  const held = new Set(rows.filter(r => r?.derived?.status === 'open').flatMap(contractKeys));
  const phantom = (r) => r?.closedBy === 'ibkr' && /closed here at cost/.test(String(r.fills?.at(-1)?.note || ''))
    && contractKeys(r).length > 0 && contractKeys(r).every(k => held.has(k));
  const ids = rows.filter(phantom).map(r => r.id);
  return { rows: rows.filter(r => !phantom(r)), ids };
}
