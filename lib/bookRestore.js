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
