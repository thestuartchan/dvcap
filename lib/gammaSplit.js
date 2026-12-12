// lib/gammaSplit.js — gamma by strike with calls and puts either side of the net (12 Dec 2026).
//
// WHY. The net bar says which way dealer hedging pushes, but a strike with heavy calls AND heavy
// puts nets to almost nothing and looks unimportant, though it is often the most crowded strike on
// the board, and so a pin. Drawing both sides, with the net marked on them, shows the walls and the
// balance at once.
//
// THE SIDES. Calls are positive gamma to dealers on the board's convention, puts negative; `put` is
// given here as a positive size, so call − put = net. A board stored before the split carries no
// calls on its cells: the rows then hold the net alone (call and put null), never a guess.
//
// VIEWS. 'all' — every expiry the board holds (the per-strike rows when they carry both sides, else
// the grid's cells summed). 'front' — the nearest expiry not yet past, from the grid alone.
//
// Pure: no I/O.

const num = (v) => (v == null || v === '' || !Number.isFinite(+v)) ? null : +v;

function fromCells(cells, keep) {
  const by = new Map();
  let split = true;
  for (const c of cells) {
    const k = num(c?.strike), net = num(c?.netGexUsd);
    if (k == null || net == null || !keep(c)) continue;
    const call = num(c.callGexUsd);
    if (call == null) split = false;
    const s = by.get(k) || { net: 0, call: 0 };
    s.net += net; s.call += call ?? 0;
    by.set(k, s);
  }
  return [...by.entries()].map(([strike, s]) => split
    ? { strike, net: s.net, call: s.call, put: s.call - s.net }
    : { strike, net: s.net, call: null, put: null });
}

// The nearest expiry on the grid that is not before `today` (YYYY-MM-DD; null: the first listed).
export function frontExpiryOf(grid, today = null) {
  const list = [...new Set((grid?.expiries || []).map(e => String(e.expiry)).concat((grid?.cells || []).map(c => String(c.expiry))))]
    .filter(e => e && e !== 'undefined' && (!today || e >= today)).sort();
  return list[0] || null;
}

// → { rows (highest strike first), split (both sides known), view, frontExpiry, walls: {call, put} }
export function splitRows({ byStrike = null, grid = null, view = 'all', today = null } = {}) {
  let rows = [], frontExpiry = null;
  if (view === 'front') {
    frontExpiry = frontExpiryOf(grid, today);
    rows = frontExpiry ? fromCells(grid?.cells || [], c => String(c.expiry) === frontExpiry) : [];
  } else {
    const bs = Array.isArray(byStrike) ? byStrike.filter(r => num(r?.strike) != null && num(r?.netGexUsd) != null) : [];
    if (bs.length && bs.every(r => num(r.callGexUsd) != null && num(r.putGexUsd) != null)) {
      rows = bs.map(r => ({ strike: +r.strike, net: +r.netGexUsd, call: +r.callGexUsd, put: Math.abs(+r.putGexUsd) }));
    } else {
      const fromGrid = fromCells(grid?.cells || [], c => !today || String(c.expiry) >= today);
      const gridSplit = fromGrid.length && fromGrid.every(r => r.call != null);
      rows = gridSplit ? fromGrid : bs.length ? bs.map(r => ({ strike: +r.strike, net: +r.netGexUsd, call: null, put: null })) : fromGrid;
    }
  }
  rows.sort((a, b) => b.strike - a.strike);
  const split = rows.length > 0 && rows.every(r => r.call != null);
  const top = (k) => rows.reduce((m, r) => (r[k] != null && r[k] > 0 && (!m || r[k] > m.v) ? { strike: r.strike, v: r[k] } : m), null);
  return { rows, split, view, frontExpiry, walls: split ? { call: top('call'), put: top('put') } : { call: null, put: null } };
}
