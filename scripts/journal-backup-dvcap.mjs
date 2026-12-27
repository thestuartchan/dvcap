#!/usr/bin/env node
// scripts/journal-backup-dvcap.mjs — the trade journal's Drive backup files, from dvcap's get_journal.
//
//   node scripts/journal-backup-dvcap.mjs <get_journal.json> <out-dir> [--months=2026-12,2027-01]
//
// <get_journal.json>  the Book connector's get_journal answer saved to a file (entries: true).
// <out-dir>           receives notes.json, journal-YYYY-MM.json and manifest.json (lib/journalBackup.js).
// --months            only these months' files (plus notes.json); without it, every month.
// Prints names, sizes, hashes and counts only: the files hold Stu's trades.
import fs from 'node:fs';
import path from 'node:path';
import { buildBackup } from '../lib/journalBackup.js';

const args = process.argv.slice(2);
const flag = (n) => args.find(a => a.startsWith(`--${n}=`))?.split('=')[1];
const [src, outDir] = args.filter(a => !a.startsWith('--'));
if (!src || !outDir) { console.error('usage: journal-backup-dvcap.mjs <get_journal.json> <out-dir> [--months=YYYY-MM,...]'); process.exit(2); }
let payload = JSON.parse(fs.readFileSync(src, 'utf8'));
// A saved MCP result can wrap the payload: {content:[{type:'text', text:'{...}'}]} or {result:{...}}.
if (payload?.content?.[0]?.text) payload = JSON.parse(payload.content[0].text);
if (payload?.result?.ok !== undefined) payload = payload.result;
const b = buildBackup(payload, { months: flag('months') ? flag('months').split(',') : null });
if (b.error) { console.error(b.error); process.exit(1); }
fs.mkdirSync(outDir, { recursive: true });
for (const [name, text] of Object.entries(b.files)) fs.writeFileSync(path.join(outDir, name), text);
fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(b.manifest, null, 1));
for (const [name, m] of Object.entries(b.manifest)) console.log(`${name}  ${m.bytes} bytes  ${m.entries} ${name === 'notes.json' ? 'notes' : 'entries'}  sha256 ${m.sha256.slice(0, 12)}`);
console.log(`counts: ${b.counts.entries} entries · ${b.counts.notes} with notes · ${b.counts.ruleSets} rule sets · ${b.counts.months} months`);
