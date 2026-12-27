// test/journalBackup.test.mjs — the journal's Drive backup from dvcap (lib/journalBackup.js). Made-up trades.
import { buildBackup, TITLE } from '../lib/journalBackup.js';
import crypto from 'node:crypto';
let pass = 0, fail = 0;
const eq = (n, g, w) => { const ok = JSON.stringify(g) === JSON.stringify(w); console.log(`${ok ? '✅' : '❌'} ${n}` + (ok ? '' : `  got ${JSON.stringify(g)} want ${JSON.stringify(w)}`)); ok ? pass++ : fail++; };

const payload = { ok: true, from: '2026-06-01', to: '2026-12-27', cutover: '2026-12-01', ruleSets: [{ id: 'rs1', date: '2026-08-27', name: 'Made-up rule' }],
  entries: [
    { id: 'a', closeDate: '2026-11-30', closedAt: '2026-11-30T20:00:00Z', symbol: 'ZZQ', pnl: 10, lesson: 'made-up', noteTags: ['early'] },
    { id: 'b', closeDate: '2026-12-02', closedAt: '2026-12-02T15:00:00Z', symbol: 'ZZS', pnl: -5, copy: true, from: 'made-up trader' },
    { id: 'c', closeDate: '2026-12-01', closedAt: '2026-12-01T15:00:00Z', symbol: 'ZZT', pnl: 3 },
  ] };
const b = buildBackup(payload, { at: '2026-12-27T10:00:00Z' });
eq('files: notes plus one per month', Object.keys(b.files), ['notes.json', 'journal-2026-11.json', 'journal-2026-12.json']);
const notes = JSON.parse(b.files['notes.json']);
eq('notes: only entries with Stu\'s fields, and the rule sets and cutover', [notes.notes, notes.ruleSets.length, notes.cutover], [{ a: { lesson: 'made-up', tags: ['early'] }, b: { copy: true, from: 'made-up trader' } }, 1, '2026-12-01']);
eq('a month holds its trades, by close time', JSON.parse(b.files['journal-2026-12.json']).entries.map(e => e.id), ['c', 'b']);
eq('the manifest hashes the exact bytes and keeps the old titles', [b.manifest['notes.json'].sha256 === crypto.createHash('sha256').update(b.files['notes.json']).digest('hex'), b.manifest['journal-2026-11.json'].title], [true, TITLE('journal-2026-11.json')]);
eq('--months: only those months, notes always', Object.keys(buildBackup(payload, { months: ['2026-12'] }).files), ['notes.json', 'journal-2026-12.json']);
eq('an empty answer is refused', !!buildBackup({ ok: true, entries: [], ruleSets: [] }).error, true);
eq('a failed answer is refused', !!buildBackup({ ok: false }).error, true);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
