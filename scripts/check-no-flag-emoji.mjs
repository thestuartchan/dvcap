#!/usr/bin/env node
// scripts/check-no-flag-emoji.mjs — no flag emoji on the dashboard's own screens.
//
// WHY (27 Dec 2026). Windows has no flag emoji: a flag (two "regional indicator" letters, U+1F1E6–
// U+1F1FF) is drawn as the bare letters, so the UAE income tab read "AE UAE income" on Stu's PC while
// every other emoji rendered. Text the browser draws (src/) uses words, a globe or another emoji
// instead. Discord posts (lib/, api/) may keep flags: Discord draws its own on every device.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const FLAG = /[\u{1F1E6}-\u{1F1FF}]{2}/u;
const bad = [];
const walk = (dir) => {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(jsx?|mjs|css|html)$/.test(f)) {
      readFileSync(p, 'utf8').split('\n').forEach((line, i) => {
        // A comment may quote what a line used to say; only code and text that render count.
        const code = line.replace(/\/\/.*$/, '');
        if (FLAG.test(code)) bad.push(`${p}:${i + 1}`);
      });
    }
  }
};
walk('src');
try { if (FLAG.test(readFileSync('index.html', 'utf8'))) bad.push('index.html'); } catch { /* no root page */ }
if (bad.length) {
  console.error(`✖ flag emoji on the dashboard (${bad.length}): Windows draws them as bare letters. Use a word, a globe or another emoji.`);
  for (const b of bad) console.error(`    ${b}`);
  process.exit(1);
}
console.log('✔ no flag emoji on the dashboard');
