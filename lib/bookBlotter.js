// lib/bookBlotter.js — the Book page's blotter and inbox, from Book v2's rows (revamp Phase 2, 19 Dec 2026).
//
// One table of positions, a drawer's worth of detail per row, and the short list of things that
// need Stu. Built from the shadow book (lib/bookEngine.js, BOOK2_SHADOW_KEY): quantities are IBKR's,
// marks are IBKR's close of the statement day, so P&L here is "as of the statement", and says so.
// Pure: the stored shadow, the Desk's rule states and IBKR's live snapshot in; a view out.
import { bookOf, bookLabel, BOOKS } from './books.js';
import { legLabel } from './instruments.js';
import { SLEEVES } from './sleeves.js';
import { planForPosition, planView } from './plans.js';
import { positionKeys } from './bookRecon.js';

const r2 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 100) / 100);
const KIND = { option: 'option', spread: 'spread' };
const kindOf = (r) => KIND[r.instrument] || (r.margined ? 'future' : 'stock');
export const GROUP_OF = { option: 'Options', spread: 'Options', stock: 'Shares', future: 'Futures' };

// The inbox's words, by finding. `act` is what the drawer offers.
export const FINDING = Object.freeze({
  'group-flipped': { tag: 'Leg flipped', tone: 'alert', act: 'Regroup' },
  'group-broken': { tag: 'Regroup', tone: 'alert', act: 'Regroup' },
  'ungrouped': { tag: 'Group?', tone: 'warn', act: 'Group' },
  'group-closed': { tag: 'Closed', tone: 'info', act: 'Archive' },
  'pair-broken': { tag: 'Pair', tone: 'warn', act: 'Unpair' },
  'pair-closed': { tag: 'Pair closed', tone: 'info', act: 'Unpair' },
  'line-unbuilt': { tag: 'Unread', tone: 'alert', act: 'Check' },
  'proposal-unbuilt': { tag: 'Unread', tone: 'alert', act: 'Check' },
});
const TONE_ORDER = { alert: 0, warn: 1, info: 2 };

// The Desk's rules as the drawer shows them: each rule's own words (kind, text, level, condition)
// from dvcap's mirror of the Desk (lib/deskRules.js), with the state dvcap judged at the close. A
// rule judged but missing from the mirror still shows, by its id; a rule the mirror holds that has
// not been judged yet shows with no state.
export function deskRuleList(judged = [], written = []) {
  const byId = new Map((judged || []).map(x => [x.id, x]));
  const out = (written || []).map(w => {
    const j = byId.get(w.id); byId.delete(w.id);
    return { id: w.id, kind: w.kind || null, text: w.text || '', level: w.level ?? null, symbol: w.symbol || null, cond: w.cond || null, cadence: w.cadence || null, source: w.source || null,
      ...(w.editedIn ? { editedIn: w.editedIn } : {}), state: j?.state || null, note: j?.note || null };
  });
  for (const j of byId.values()) out.push({ id: j.id, kind: null, text: '', level: null, symbol: null, cond: null, cadence: null, source: null, state: j.state || null, note: j.note || null });
  return out;
}

export function blotterRow(r, rules = [], written = []) {
  const qty = r.derived?.qty ?? null;
  const avg = r.fills?.[0]?.price ?? null;
  const mult = Number(r.multiplier) || 1;
  const dir = r.side === 'short' ? -1 : 1;
  const pnl = r.mark != null && avg != null && qty != null ? r2((r.mark - avg) * qty * mult * dir) : null;
  const cost = avg != null && qty != null ? Math.abs(avg * qty * mult) : null;
  const legs = Array.isArray(r.legs) ? r.legs : [];
  const kind = kindOf(r);
  const count = (s) => rules.filter(x => x.state === s).length;
  return {
    id: r.id, symbol: r.symbol, kind, book: bookOf(r), bookSet: BOOKS.some(b => b.id === r.book), group: bookLabel(bookOf(r)), type: GROUP_OF[kind] || 'Other',
    label: legs.length ? `${r.symbol} ${legLabel(legs)}` : r.symbol,
    side: r.side, qty, avg, mark: r.mark ?? null, markAsOf: r.markAsOf ?? null, currency: r.currency || 'USD',
    pnl, pnlPct: pnl != null && cost ? r2((pnl / cost) * 100) : null,
    expiry: legs.map(l => l.expiry).filter(Boolean).sort()[0] || null,
    hardDate: r.hardDate || null, opened: r.opened || r.fills?.[0]?.date || null,
    origin: r.origin || null, thesis: r.thesis || '', tags: r.tags || [], sleeve: r.sleeve || null, tag: r.tag || null,
    pair: r.pair ? { id: r.pair.id, name: r.pair.name } : null,
    value: r.mark != null && qty != null ? r2(r.mark * qty * mult * dir) : null,
    legs: legs.map(l => ({ right: l.right, strike: l.strike, expiry: l.expiry, side: l.side, ratio: l.ratio })),
    rules: (() => { const list = deskRuleList(rules, written); return { hit: count('hit'), due: count('due'), near: count('near'), total: list.length, list }; })(),
    // Each contract as the edit layer names it (lib/bookEdits.js): a short row's legs are written as
    // the spread bought, so each leg's sign turns with the row's side.
    contracts: contractsOf(r, legs),
    edits: legs.length > 1 && r.origin !== 'new'
      ? { ...(r.origin === 'auto' ? { confirm: { op: 'confirm', id: r.id } } : {}), ungroup: { op: 'ungroup', id: r.id } }
      : {},
  };
}
function contractsOf(r, legs) {
  const ids = Array.isArray(r.conids) ? r.conids.map(String) : [];
  const dir = r.side === 'short' ? -1 : 1;
  if (!legs.length) return ids.length === 1 ? [{ conid: ids[0], ratio: 1, sign: dir }] : [];
  if (ids.length !== legs.length) return [];
  return legs.map((l, i) => ({ conid: ids[i], ratio: Number(l.ratio) || 1, sign: legs.length === 1 ? dir : (l.side === 'short' ? -1 : 1) * dir }));
}

// A lone option leg's likeliest partner: another option row on the same underlying and expiry, the
// same size, that together has a long and a short leg. Null when there is none, or more than one.
export function groupSuggestion(lone, rows) {
  if (!lone || lone.contracts.length !== 1 || !lone.legs.length) return null;
  const exp = lone.legs[0].expiry;
  const fits = rows.filter(r => r.id !== lone.id && r.symbol === lone.symbol && r.legs.length && r.contracts.length === r.legs.length
    && r.legs.every(l => l.expiry === exp) && r.qty === lone.qty && !r.contracts.some(c => c.conid === lone.contracts[0].conid))
    .filter(r => { const s = [...r.contracts, ...lone.contracts].map(c => c.sign); return s.includes(1) && s.includes(-1) && r.contracts.length + 1 <= 4; });
  if (fits.length !== 1) return null;
  const p = fits[0];
  const legs = [...p.contracts, ...lone.contracts].sort((a, b) => b.sign - a.sign);
  return { label: `Group with ${p.label}`, edit: { op: 'group', root: lone.symbol, legs, keep: p.origin === 'new' ? lone.id : p.id } };
}

// checks: the Desk's rule states (lib/bookMcp.js deskChecks shape). recon: lib/bookRecon.js
// reconcileBook of these rows against IBKR live, cash equivalents already taken out.
// plans: the staged plans (lib/plans.js PLANS_KEY .plans), matched by contract. journal: closed trades
// (lib/journalBook.js entries), the last three per symbol shown in the drawer.
// desk: dvcap's mirror of the Desk's rules (lib/deskRules.js DESK_RULES_KEY), for each rule's words.
// rates: units per USD by currency (lib/bookRisk.js ratesFrom), with rateSources naming where each
// came from. Each row then carries pnlUsd / valueUsd, null where its currency has no rate (named in
// `fx`, never summed as if it were dollars). Currency audit, 27 Dec 2026.
export function blotterView(shadow, { checks = null, recon = null, plans = null, journal = [], desk = null, rates = null, rateSources = {} } = {}) {
  if (!shadow?.rows) return { ok: false, why: 'the new book has not run yet: the next IBKR sync builds it' };
  const byId = new Map((checks?.positions || []).filter(p => p.dvcapId).map(p => [p.dvcapId, p.rules || []]));
  const writtenById = new Map();
  for (const p of desk?.positions || []) if (p?.dvcapId) writtenById.set(p.dvcapId, [...(writtenById.get(p.dvcapId) || []), ...(p.rules || [])]);
  const bare = (x) => String(x || '').toUpperCase().split(/[\s.]/)[0];
  const rows = shadow.rows.filter(r => r?.derived?.status === 'open').map(r => {
    const row = blotterRow(r, byId.get(r.id) || [], writtenById.get(r.id) || []);
    const pl = plans && Object.keys(plans).length ? planForPosition({ ...row, planId: r.planId }, plans, positionKeys) : null;
    const closed = (journal || []).filter(e => bare(e.symbol) === bare(row.symbol)).sort((a, b) => String(b.closedAt || '').localeCompare(String(a.closedAt || ''))).slice(0, 3)
      .map(e => ({ closedAt: String(e.closedAt || '').slice(0, 10), kind: e.kind || null, label: e.structure || e.contract || e.symbol, pnl: e.pnlUsd ?? null, r: e.r ?? null }));
    const rate = rates ? rates[String(row.currency || 'USD').toUpperCase()] : null;
    const toUsd = (v) => (v == null || !(rate > 0) ? null : r2(v / rate));
    return { ...row, pnlUsd: toUsd(row.pnl), valueUsd: row.kind === 'future' ? null : toUsd(row.value), plan: pl ? planView(pl) : null, journal: closed };
  });
  const label = new Map(rows.map(r => [r.id, r.label]));
  const inbox = [];
  for (const d of recon?.diffs || []) {
    if (d.today) continue;
    inbox.push({ kind: 'recon', tag: 'Recon', tone: 'alert', id: (d.ids || [])[0] || null, text: `${d.contract}: IBKR ${d.ibkr}, book ${d.dvcap}`, act: 'Check' });
  }
  const byRow = new Map(rows.map(r => [r.id, r]));
  for (const f of shadow.findings || []) {
    const w = FINDING[f.kind] || { tag: f.kind, tone: 'warn', act: 'Check' };
    const sug = f.kind === 'ungrouped' ? groupSuggestion(byRow.get(f.id), rows) : null;
    inbox.push({ kind: f.kind, tag: w.tag, tone: w.tone, id: f.id || null, text: `${label.get(f.id) || f.id || 'A contract'}: ${f.note}`, act: w.act,
      ...(sug ? { suggest: sug } : {}) });
  }
  for (const r of rows) {
    for (const x of r.rules.list) {
      if (x.state === 'hit') inbox.push({ kind: 'rule-hit', tag: 'Rule hit', tone: 'alert', id: r.id, text: `${r.label}: ${x.text || x.id} · ${x.note}`, act: 'Review' });
      else if (x.state === 'due') inbox.push({ kind: 'rule-due', tag: 'Due', tone: 'warn', id: r.id, text: `${r.label}: ${x.text || x.id} · ${x.note}`, act: 'Review' });
    }
  }
  inbox.sort((a, b) => (TONE_ORDER[a.tone] ?? 3) - (TONE_ORDER[b.tone] ?? 3));
  // Pairs: the legs, their P&L and net value added up (per currency: legs in two currencies are
  // not converted here), and the pair's own notes.
  const pairs = [];
  const pairNotes = shadow.pairs || {};
  for (const r of rows) {
    if (!r.pair) continue;
    let p = pairs.find(x => x.id === r.pair.id);
    if (!p) { p = { id: r.pair.id, name: r.pair.name, members: [], pnl: {}, value: {}, thesis: pairNotes[r.pair.id]?.thesis || '' }; pairs.push(p); }
    p.members.push({ id: r.id, label: r.label, side: r.side, qty: r.qty, pnl: r.pnl, currency: r.currency });
    if (r.pnl != null) p.pnl[r.currency] = r2((p.pnl[r.currency] || 0) + r.pnl);
    if (r.value != null) p.value[r.currency] = r2((p.value[r.currency] || 0) + r.value);
  }
  // The books in their own order (lib/books.js), Unlabelled last.
  const order = [...BOOKS.map(b => b.label), 'Unlabelled'];
  const groups = [...new Set(rows.map(r => r.group))].sort((a, b) => order.indexOf(a) - order.indexOf(b));
  const fx = [...new Set(rows.map(r => String(r.currency || 'USD').toUpperCase()))].filter(c => c !== 'USD').sort()
    .map(c => ({ currency: c, rate: rates?.[c] ?? null, source: rateSources?.[c] || null, rows: rows.filter(r => String(r.currency || 'USD').toUpperCase() === c).length }));
  return { ok: true, at: shadow.at, asOf: shadow.asOf, summary: shadow.summary || null, groups, rows, inbox, fx,
    sleeves: SLEEVES.map(x => ({ id: x.id, label: x.label })), books: BOOKS.map(b => ({ id: b.id, label: b.label })), bookLive: !!shadow.live, pairs,
    counts: { rows: rows.length, inbox: inbox.length, alert: inbox.filter(i => i.tone === 'alert').length } };
}
