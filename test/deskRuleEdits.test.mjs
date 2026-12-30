// test/deskRuleEdits.test.mjs — Desk rules written in dvcap's drawer, and Desk pushes merged
// (lib/deskRuleEdits.js, Book redesign B3). Made-up tickers only.
import { editRule, mergeDeskPush, cleanRule, deskRulesView } from '../lib/deskRuleEdits.js';
import { normalizeMirror } from '../lib/deskRules.js';
let pass = 0, fail = 0;
const eq = (n, g, w) => { const ok = JSON.stringify(g) === JSON.stringify(w); console.log(`${ok ? '✅' : '❌'} ${n}` + (ok ? '' : `  got ${JSON.stringify(g)} want ${JSON.stringify(w)}`)); ok ? pass++ : fail++; };
const NOW = '2026-12-27T12:00:00.000Z', LATER = '2026-12-28T12:00:00.000Z';

const desk = normalizeMirror({ positions: [
  { deskId: 'zzs', dvcapId: 'ZZS-flex-1', name: 'ZZS shares', group: 'stock', rules: [{ id: 'tp', kind: 'tp', text: 'Trim at 40', level: 40, symbol: 'NYSE:ZZS', cond: 'close_above' }, { id: 'stop', kind: 'stop', text: 'Weekly close below 30', level: 30, symbol: 'NYSE:ZZS', cond: 'weekly_close_below', cadence: 'weekly' }] },
], watch: ['ZZW'] }, { now: NOW }).mirror;

// ── editing ──
const a = editRule(desk, { op: 'set', dvcapId: 'ZZS-flex-1', rule: { id: 'tp', kind: 'tp', text: 'Trim at 42', level: 42, symbol: 'nyse:zzs', cond: 'close_above' } }, { now: NOW });
const tp = a.mirror.positions[0].rules.find(r => r.id === 'tp');
eq('an edit replaces the rule, cleaned by the Desk\'s own rules, marked as dvcap\'s', [tp.text, tp.level, tp.symbol, tp.editedIn, a.mirror.home], ['Trim at 42', 42, 'NYSE:ZZS', 'dvcap', 'dvcap']);
const b = editRule(a.mirror, { op: 'set', dvcapId: 'ZZT-c9', name: 'ZZT spread', side: 'long', group: 'tactical', rule: { kind: 'review', text: 'Review before expiry', cond: 'date 2027-03-01' } }, { now: NOW });
eq('a rule on a position the Desk never had creates it', [b.mirror.positions.length, b.mirror.positions[1].deskId, b.mirror.positions[1].rules[0].cond], [2, 'dvcap:ZZT-c9', 'date 2027-03-01']);
const c = editRule(b.mirror, { op: 'delete', dvcapId: 'ZZS-flex-1', ruleId: 'stop' }, { now: NOW });
eq('a delete removes it and leaves a tombstone', [c.mirror.positions[0].rules.map(r => r.id), c.mirror.positions[0].deleted.map(t => t.id)], [['tp'], ['stop']]);
eq('a rule needs words, and a symbol dvcap can price', [cleanRule({ kind: 'tp' }).error, /symbol not one dvcap can price/.test(cleanRule({ text: 'x', symbol: 'not a symbol!' }).error || '')], ['a rule needs its words (text)', true]);
eq('delete of an unknown rule is refused', editRule(c.mirror, { op: 'delete', dvcapId: 'ZZS-flex-1', ruleId: 'nope' }).error, 'no such rule');

// ── a Desk push after dvcap is home ──
const push = normalizeMirror({ positions: [
  { deskId: 'zzs', dvcapId: 'ZZS-flex-1', name: 'ZZS shares', group: 'stock', rules: [{ id: 'tp', kind: 'tp', text: 'Trim at 40', level: 40, symbol: 'NYSE:ZZS', cond: 'close_above' }, { id: 'stop', kind: 'stop', text: 'Weekly close below 30', level: 30, symbol: 'NYSE:ZZS', cond: 'weekly_close_below' }, { id: 'new', kind: 'add', text: 'Add below 33', level: 33, symbol: 'NYSE:ZZS', cond: 'close_below' }] },
], watch: ['ZZW', 'ZZV'] }, { now: LATER }).mirror;
const m = mergeDeskPush(c.mirror, push);
const zzs = m.positions.find(p => p.dvcapId === 'ZZS-flex-1');
eq('dvcap\'s edit wins over the Desk\'s old copy', zzs.rules.find(r => r.id === 'tp').text, 'Trim at 42');
eq('a rule deleted in dvcap does not come back', zzs.rules.some(r => r.id === 'stop'), false);
eq('a rule only the Desk has is taken', zzs.rules.some(r => r.id === 'new'), true);
eq('a dvcap-only position is kept; the watch list is the Desk\'s', [m.positions.some(p => p.dvcapId === 'ZZT-c9'), m.watch, m.home], [true, ['ZZW', 'ZZV'], 'dvcap']);
eq('no rule edited in dvcap yet: the merge is the push itself, now marked home dvcap', mergeDeskPush(desk, push), { ...push, home: 'dvcap', rulesAt: null });
eq('no stored copy: the push as sent, home dvcap', mergeDeskPush(null, push), { ...push, home: 'dvcap' });
eq('read back: dvcap is home even before any drawer edit', deskRulesView(desk).home, 'dvcap');

// ── read back ──
const v = deskRulesView(m);
eq('the Desk reads back each position\'s rules, with who edited them', [v.home, v.positions.find(p => p.dvcapId === 'ZZS-flex-1').rules.find(r => r.id === 'tp').editedIn, v.positions.find(p => p.dvcapId === 'ZZS-flex-1').deleted], ['dvcap', 'dvcap', ['stop']]);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
