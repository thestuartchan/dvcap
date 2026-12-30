// lib/deskRuleEdits.js — dvcap is the home of the Position Desk's rules (Book redesign B3, 27 Dec 2026).
//
// WHY. Rules were written on the Position Desk page and pushed to dvcap's copy (DESK_RULES_KEY) with
// put_desk_rules, which replaced the whole copy. Stu chose (27 Dec) to edit them in dvcap's position
// drawer and make dvcap their home, with the Desk page reading them back. Two things follow:
//   1. editRule: an add / change / delete from the drawer, written straight into dvcap's copy and
//      marked editedIn 'dvcap'; a delete leaves a tombstone so the next Desk push cannot bring the
//      rule back.
//   2. mergeDeskPush: a Desk push MERGES instead of replacing (dvcap is home from 30 Dec 2026 for
//      every push, not only after the first drawer edit: until then a push still replaced, and
//      deskRules.home read 'desk'): a rule edited or deleted in dvcap wins; a rule dvcap never touched takes the Desk's
//      version (so the Desk keeps working while its page still has an editor); a position dvcap holds
//      rules for that the Desk did not send is kept while it has dvcap-edited rules.
// Pure. The routes (api/flex-sync.js ?book2=rule, api/tradecard.js storeDeskRules) read and write.
import { normalizeMirror } from './deskRules.js';

const MAX_TOMBSTONES = 40;
const ruleId = (now) => `r${Date.parse(now).toString(36)}`;

// One rule through the Desk's own validation (normalizeMirror), so dvcap stores exactly what a Desk
// push would. → the clean rule or { error }.
export function cleanRule(rule) {
  const n = normalizeMirror({ positions: [{ deskId: 'x', rules: [{ ...rule, id: rule?.id || 'tmp' }] }] });
  if (n.error) return { error: n.error };
  const r = n.mirror.positions[0]?.rules?.[0];
  if (!r) return { error: 'rule could not be read' };
  if (!r.text) return { error: 'a rule needs its words (text)' };
  if (r.badSymbol) return { error: `symbol not one dvcap can price: ${r.badSymbol} (use EXCHANGE:TICKER, or A/B for a ratio)` };
  return { rule: r };
}

// edit: { op: 'set' | 'delete', dvcapId, rule: {id?, kind, text, level, symbol, cond, cadence, source},
// ruleId (delete), name, side, group }. → { mirror, rule?, removed? } or { error }.
export function editRule(mirror0, edit = {}, { now = new Date().toISOString() } = {}) {
  const dvcapId = String(edit.dvcapId || '').slice(0, 80);
  if (!dvcapId) return { error: 'dvcapId: the position\'s id' };
  const mirror = JSON.parse(JSON.stringify(mirror0 || { positions: [], watch: [] }));
  mirror.positions = mirror.positions || [];
  let pos = mirror.positions.find(p => p.dvcapId === dvcapId);
  if (!pos) {
    if (edit.op === 'delete') return { error: 'no rules on that position' };
    pos = { deskId: `dvcap:${dvcapId}`.slice(0, 64), dvcapId, name: String(edit.name || dvcapId).slice(0, 80), group: edit.group ? String(edit.group).slice(0, 16) : null,
      side: edit.side === 'short' ? 'short' : edit.side === 'long' ? 'long' : null, rules: [] };
    mirror.positions.push(pos);
  }
  pos.rules = pos.rules || [];
  mirror.home = 'dvcap';
  mirror.rulesAt = now;
  if (edit.op === 'delete') {
    const id = String(edit.ruleId || '');
    const had = pos.rules.find(r => r.id === id);
    if (!had) return { error: 'no such rule' };
    pos.rules = pos.rules.filter(r => r.id !== id);
    pos.deleted = [...(pos.deleted || []).filter(t => t.id !== id), { id, at: now }].slice(-MAX_TOMBSTONES);
    return { mirror, removed: id };
  }
  if (edit.op !== 'set') return { error: 'op: set or delete' };
  const c = cleanRule(edit.rule || {});
  if (c.error) return { error: c.error };
  const id = edit.rule?.id && pos.rules.some(r => r.id === edit.rule.id) ? edit.rule.id : ruleId(now) + pos.rules.length;
  const rule = { ...c.rule, id, source: 'stu', editedIn: 'dvcap', editedAt: now };
  pos.rules = pos.rules.some(r => r.id === id) ? pos.rules.map(r => (r.id === id ? rule : r)) : [...pos.rules, rule];
  pos.deleted = (pos.deleted || []).filter(t => t.id !== id);
  return { mirror, rule };
}

// A Desk push (already normalised) against the stored copy. With no dvcap-edited rules the merge comes
// out as the push itself (positions the Desk did not send drop), so making dvcap home for every push
// changes nothing until a rule is edited here. → the mirror to store.
export const RULES_HOME = 'dvcap';
export function mergeDeskPush(stored, incoming) {
  if (!stored) return { ...incoming, home: RULES_HOME };
  const key = (p) => p.dvcapId || p.deskId;
  const old = new Map((stored.positions || []).map(p => [key(p), p]));
  const seen = new Set();
  const positions = (incoming.positions || []).map(p => {
    const o = old.get(key(p)) || (stored.positions || []).find(x => x.deskId === p.deskId) || null;
    if (!o) return p;
    seen.add(key(o));
    const dead = new Set((o.deleted || []).map(t => t.id));
    const mine = (o.rules || []).filter(r => r.editedIn === 'dvcap');
    const mineIds = new Set(mine.map(r => r.id));
    const theirs = (p.rules || []).filter(r => !dead.has(r.id) && !mineIds.has(r.id));
    return { ...p, dvcapId: p.dvcapId || o.dvcapId, rules: [...theirs, ...mine], ...(o.deleted?.length ? { deleted: o.deleted } : {}) };
  });
  // Positions whose rules were written in dvcap and that the Desk did not send: kept.
  for (const o of stored.positions || []) if (!seen.has(key(o)) && (o.rules || []).some(r => r.editedIn === 'dvcap')) positions.push(o);
  return { ...incoming, positions, home: RULES_HOME, rulesAt: stored.rulesAt || null };
}

// What the Desk reads back (get_positions .deskRules): each position's rules as dvcap holds them.
export function deskRulesView(mirror) {
  if (!mirror?.positions) return null;
  return { home: RULES_HOME, at: mirror.rulesAt || mirror.at || null,
    positions: mirror.positions.map(p => ({ deskId: p.deskId, dvcapId: p.dvcapId || null, name: p.name,
      rules: (p.rules || []).map(r => ({ id: r.id, kind: r.kind, text: r.text, level: r.level, symbol: r.symbol, cond: r.cond, cadence: r.cadence, source: r.source, ...(r.editedIn ? { editedIn: r.editedIn, editedAt: r.editedAt } : {}) })),
      ...(p.deleted?.length ? { deleted: p.deleted.map(t => t.id) } : {}) })) };
}
