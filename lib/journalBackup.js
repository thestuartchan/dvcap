// lib/journalBackup.js — the trade journal's Google Drive backup, built from dvcap (Book redesign
// B5, 27 Dec 2026). dvcap is the journal's record since the move (cutover 1 Dec 2026), and Stu's
// lessons, tags and copy ticks live only there, so the Saturday backup reads dvcap's get_journal
// (the Book connector) instead of the Trade Journal page's old database, which nothing reads now.
//
// Files (same titles as before, so each upload replaces its old copy in Drive):
//   notes.json            Stu's fields on every entry that has any (lesson, tags, copy, from), the
//                         rule sets and the cutover. Small, and the one part no statement can
//                         rebuild: backed up whole every run.
//   journal-YYYY-MM.json  every closed trade of that month (close date, New York), all kinds.
//   manifest.json         per file: Drive title, sha256, bytes, entry count.
// The files hold Stu's trades: never printed, committed or posted. The script prints names, sizes
// and hashes only.
import crypto from 'node:crypto';

export const TITLE = (name) => `dvcap day journal · ${name}`;
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

// payload: get_journal's answer ({ok, entries, ruleSets, cutover, from, to}). months: only these
// YYYY-MM month files (plus notes.json); null for every month in the payload.
export function buildBackup(payload, { months = null, at = new Date().toISOString() } = {}) {
  if (!payload?.ok) return { error: 'get_journal did not answer ok' };
  const entries = Array.isArray(payload.entries) ? payload.entries : [];
  const ruleSets = Array.isArray(payload.ruleSets) ? payload.ruleSets : [];
  if (!entries.length && !ruleSets.length) return { error: 'no entries and no rule sets: refusing to write an empty backup' };
  const head = { kind: 'dvcap-journal-backup', v: 2, source: 'dvcap get_journal (the record since the move)', exportedAt: at,
    range: { from: payload.from || null, to: payload.to || null }, cutover: payload.cutover || null };
  const notes = {};
  for (const e of entries) {
    const n = { ...(e.lesson ? { lesson: e.lesson } : {}), ...((e.noteTags || []).length ? { tags: e.noteTags } : {}), ...(e.copy ? { copy: true } : {}), ...(e.from ? { from: e.from } : {}) };
    if (Object.keys(n).length) notes[e.id] = n;
  }
  const files = { 'notes.json': { ...head, part: 'notes', notes, ruleSets } };
  const byMonth = {};
  for (const e of entries) { const m = String(e.closeDate || e.closedAt || '').slice(0, 7); if (/^\d{4}-\d{2}$/.test(m)) (byMonth[m] ||= []).push(e); }
  const only = months ? new Set(months) : null;
  for (const [m, es] of Object.entries(byMonth).sort()) {
    if (only && !only.has(m)) continue;
    files[`journal-${m}.json`] = { ...head, part: m, entries: es.sort((a, b) => String(a.closedAt || a.closeDate).localeCompare(String(b.closedAt || b.closeDate))) };
  }
  const out = {}, manifest = {};
  for (const [name, body] of Object.entries(files)) {
    // One entry per line: short lines read back exactly, and a month reads in Drive's preview.
    const text = JSON.stringify(body).replace(/\},\{"id"/g, '},\n{"id"');
    out[name] = text;
    manifest[name] = { title: TITLE(name), sha256: sha(text), bytes: Buffer.byteLength(text), entries: body.entries ? body.entries.length : Object.keys(notes).length };
  }
  return { files: out, manifest, counts: { entries: entries.length, notes: Object.keys(notes).length, ruleSets: ruleSets.length, months: Object.keys(byMonth).length } };
}
