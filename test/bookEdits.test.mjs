// test/bookEdits.test.mjs — Stu's edits to Book v2 (revamp Phase 2, 21 Dec 2026).
// Made-up tickers, contracts and sizes only.
import { applyBookEdit, rebuildShadow, editBook2 } from '../lib/bookEdits.js';
import { emptyNotes, BOOK2_NOTES_KEY, BOOK2_SHADOW_KEY } from '../lib/bookEngine.js';
let pass = 0, fail = 0;
const eq = (n, g, w) => { const ok = JSON.stringify(g) === JSON.stringify(w); console.log(`${ok ? '✅' : '❌'} ${n}` + (ok ? '' : `  got ${JSON.stringify(g)} want ${JSON.stringify(w)}`)); ok ? pass++ : fail++; };

const opt = (conid, root, putCall, strike, qty, cost, { expiry = '20270319', openDate = '2026-12-18' } = {}) =>
  ({ markPrice: null, conid, symbol: `${root} ${expiry} ${strike}${putCall}`, root, assetCategory: 'OPT', currency: 'USD', qty, multiplier: 100,
     costBasisPrice: cost, openDate, expiry, strike, putCall });
const NOW = new Date('2026-12-21T22:00:00Z');

// The case that started it: the short leg saved on its own, the long leg a new single.
const notes0 = { ...emptyNotes(), groups: { 'ZZS-flex-opt-202': { legs: [{ conid: '202', ratio: 1, sign: -1 }], thesis: 'made-up hedge', tags: ['hedge'] } }, singles: {} };
const positions = [opt('201', 'ZZS', 'P', 690, 2, 18.2), opt('202', 'ZZS', 'P', 640, -2, 8.6)];

{
  const r = applyBookEdit(notes0, { op: 'group', root: 'ZZS', legs: [{ conid: '201', sign: 1 }, { conid: '202', sign: -1 }] }, { now: NOW });
  eq('group: named the old import way, the lone leg folded in', [Object.keys(r.notes.groups), r.applied.folded], [['ZZS-flex-opt-201-202'], ['ZZS-flex-opt-202']]);
  eq('…its notes carried, the edit logged', [r.notes.groups['ZZS-flex-opt-201-202'].thesis, r.notes.edits.map(e => [e.op, e.id])], ['made-up hedge', [['group', 'ZZS-flex-opt-201-202']]]);
  eq('…the input untouched', Object.keys(notes0.groups), ['ZZS-flex-opt-202']);
  const shadow = rebuildShadow({ asOf: '2026-12-18', positions, summary: {} }, r.notes, { at: NOW.toISOString() });
  const row = shadow.rows[0];
  eq('rebuilt: one put spread, bought, two units, saved', [shadow.rows.length, row.side, row.derived.qty, row.origin, shadow.findings.length], [1, 'long', 2, 'saved', 0]);
}

{
  const g = applyBookEdit(notes0, { op: 'group', root: 'ZZS', legs: [{ conid: '201', sign: 1 }, { conid: '202', sign: -1 }] }, { now: NOW }).notes;
  const u = applyBookEdit(g, { op: 'ungroup', id: 'ZZS-flex-opt-201-202' }, { now: NOW });
  eq('ungroup: the group goes, its notes kept aside', [Object.keys(u.notes.groups), u.notes.retired['ZZS-flex-opt-201-202'].thesis], [[], 'made-up hedge']);
  const back = applyBookEdit(u.notes, { op: 'group', id: 'ZZS-again', keep: 'ZZS-flex-opt-201-202', legs: [{ conid: '201', sign: 1 }, { conid: '202', sign: -1 }] }, { now: NOW });
  eq('…and a regroup can take them back', [back.notes.groups['ZZS-again'].thesis, Object.keys(back.notes.retired)], ['made-up hedge', []]);
}

{
  const n = { ...emptyNotes(), groups: { 'ZZT-3leg': { legs: [{ conid: '301', ratio: 1, sign: 1 }, { conid: '302', ratio: 1, sign: -1 }, { conid: '303', ratio: 1, sign: -1 }] } } };
  eq('a group only partly inside is refused', applyBookEdit(n, { op: 'group', root: 'ZZT', legs: [{ conid: '301', sign: 1 }, { conid: '302', sign: -1 }] }).error, 'ZZT-3leg holds some of these legs and others too: ungroup it first');
  eq('bad legs are refused', [applyBookEdit(n, { op: 'group', root: 'ZZT', legs: [{ conid: 'x', sign: 1 }] }).error, applyBookEdit(n, { op: 'group', root: 'ZZT', legs: [{ conid: '301', sign: 2 }] }).error],
    ['each leg needs an IBKR contract id (conid)', 'sign: 1 for a long leg, -1 for a short one']);
  eq('no notes yet: refused, with why', applyBookEdit(null, { op: 'note', id: 'x', fields: {} }).error, 'the new book has no notes yet: wait for the next statement sync');
}

{
  const n = { ...emptyNotes(), groups: { 'ZZU-auto': { legs: [{ conid: '401', ratio: 1, sign: 1 }], auto: true, how: 'one IBKR order', proposedAt: '2026-12-18' } }, singles: { '501': { id: 'ZZW-open', thesis: '' } } };
  const c = applyBookEdit(n, { op: 'confirm', id: 'ZZU-auto' }, { now: NOW });
  eq('confirm: an automatic group becomes Stu\'s', [c.notes.groups['ZZU-auto'].auto, c.notes.groups['ZZU-auto'].confirmedFrom], [undefined, 'one IBKR order']);
  const t = applyBookEdit(n, { op: 'note', id: 'ZZW-open', fields: { thesis: 'made-up income', tags: ['income', ' income ', 'uae'], sleeve: 'uae' } }, { now: NOW });
  eq('note: on a single by its row id; tags cleaned', [t.notes.singles['501'].thesis, t.notes.singles['501'].tags, t.applied.fields], ['made-up income', ['income', 'uae'], ['thesis', 'tags', 'sleeve']]);
  eq('note: a contract not yet noted, by conid', applyBookEdit(n, { op: 'note', conid: '601', fields: { sleeve: 'trading' } }, { now: NOW }).notes.singles['601'], { sleeve: 'trading', by: 'stu', editedAt: NOW.toISOString() });
  eq('note: quantities are not Stu\'s to edit', applyBookEdit(n, { op: 'note', id: 'ZZW-open', fields: { qty: 5 } }).error, 'not editable here: qty (editable: thesis, tags, levels, hardDate, sleeve, trade, plan, tag, book)');
}

// ── the store call ──
{
  const m = new Map([[BOOK2_NOTES_KEY, notes0], [BOOK2_SHADOW_KEY, { asOf: '2026-12-18', positions, summary: { rows: 2 } }]]);
  const kv = { get: async (k) => m.get(k) ?? null, set: async (k, v) => { m.set(k, v); } };
  const r = await editBook2({ op: 'group', root: 'ZZS', legs: [{ conid: '201', sign: 1 }, { conid: '202', sign: -1 }], reason: 'made-up' }, { kv, now: NOW });
  eq('editBook2: written and rebuilt at once', [r.ok, r.rebuilt, r.rows.map(x => [x.id, x.side, x.qty]), m.get(BOOK2_SHADOW_KEY).summary.rows], [true, true, [['ZZS-flex-opt-201-202', 'long', 2]], 1]);
  const bad = await editBook2({ op: 'ungroup', id: 'nope' }, { kv, now: NOW });
  eq('…a refused edit writes nothing', [bad.ok, bad.why], [false, 'no group nope']);
}

// ── PAIRS: two share positions traded as one idea ──
{
  const stk = (conid, root, qty, cost, mark) => ({ conid, symbol: root, root, assetCategory: 'STK', currency: 'USD', qty, multiplier: 1, costBasisPrice: cost, markPrice: mark, openDate: '2026-11-25' });
  const pos = [stk('701', 'ZZI', 300, 92, 91), stk('702', 'ZZL', -240, 104, 103)];
  const n0 = { ...emptyNotes(), singles: {} };
  const ids = rebuildShadow({ asOf: '2026-12-21', positions: pos, summary: {} }, n0).rows.map(r => r.id);
  const p = applyBookEdit(n0, { op: 'pair', ids, name: 'ZZI/ZZL RV' }, { now: NOW });
  eq('pair: named, both rows linked', [Object.keys(p.notes.pairs), p.notes.pairs['pair-zzi-zzl-rv'].members], [['pair-zzi-zzl-rv'], ids]);
  const sh = rebuildShadow({ asOf: '2026-12-21', positions: pos, summary: {} }, p.notes);
  eq('…each leg keeps IBKR\'s own size and carries the pair', sh.rows.map(r => [r.side, r.derived.qty, r.pair?.name]), [['long', 300, 'ZZI/ZZL RV'], ['short', 240, 'ZZI/ZZL RV']]);
  eq('a leg already paired is refused', applyBookEdit(p.notes, { op: 'pair', ids: [ids[0], 'ZZX-row'], name: 'other' }).error, `${ids[0]} is already in ZZI/ZZL RV: unpair it first`);
  eq('the pair takes notes', applyBookEdit(p.notes, { op: 'note', id: 'pair-zzi-zzl-rv', fields: { thesis: 'made-up spread view' } }, { now: NOW }).notes.pairs['pair-zzi-zzl-rv'].thesis, 'made-up spread view');
  const one = rebuildShadow({ asOf: '2026-12-22', positions: [pos[0]], summary: {} }, p.notes);
  eq('one leg closed at IBKR: the pair says so', one.findings.map(f => [f.kind, f.note]), [['pair-broken', 'ZZI/ZZL RV: one leg left, the other is no longer held']]);
  const u = applyBookEdit(p.notes, { op: 'unpair', id: 'pair-zzi-zzl-rv' }, { now: NOW });
  eq('unpair: the link goes, kept aside', [Object.keys(u.notes.pairs), !!u.notes.retired['pair-zzi-zzl-rv']], [[], true]);
  const { blotterView } = await import('../lib/bookBlotter.js');
  const v = blotterView(sh);
  eq('the blotter adds the legs up', v.pairs.map(x => [x.name, x.members.length, x.pnl, x.value]), [['ZZI/ZZL RV', 2, { USD: -60 }, { USD: 2580 }]]);
}

console.log(fail ? `\n❌ ${fail} FAILED (${pass} passed)` : `\n✅ ALL ${pass} PASSED`);
process.exit(fail ? 1 : 0);
