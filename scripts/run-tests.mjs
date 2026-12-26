#!/usr/bin/env node
// scripts/run-tests.mjs — every test file, several at a time, each in its own process.
//
// WHY (26 Dec 2026). `npm test` was a shell loop: one file after another, 216 of them. Most of the
// wall time was node starting up 216 times in a row, on a build machine with idle cores. Run them
// side by side instead and the suite takes a fraction of the time, with nothing about any single
// test changed: each file still gets its own process, its own globals and its own exit code.
//
// The output stays readable: each file's lines are printed together, in file order, never
// interleaved. A failing file's output is printed again at the end, so the reason is the last
// thing on screen. Exit 1 if any file failed.
//
// Usage: node scripts/run-tests.mjs — no arguments; the pool size is the
// machine's parallelism (at least 2), or TEST_JOBS when set.
import { readdirSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { availableParallelism } from 'node:os';

// Run files with `env` in a pool of `jobs`; → [{file, code, out}] in file order.
export async function runFiles(files, { env = process.env, jobs = Math.max(2, availableParallelism()), onDone = () => {} } = {}) {
  const results = new Array(files.length);
  let next = 0;
  const one = (i) => new Promise(resolve => {
    const file = files[i];
    const child = spawn(process.execPath, [file], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { out += d; });
    child.on('close', code => { results[i] = { file, code: code ?? 1, out }; onDone(i, results[i]); resolve(); });
    child.on('error', e => { results[i] = { file, code: 1, out: String(e) }; onDone(i, results[i]); resolve(); });
  });
  const worker = async () => { while (next < files.length) await one(next++); };
  await Promise.all(Array.from({ length: Math.min(jobs, files.length) }, worker));
  return results;
}

export const testFiles = (dir = 'test') => readdirSync(dir).filter(f => f.endsWith('.test.mjs')).sort().map(f => `${dir}/${f}`);

if (import.meta.url === `file://${process.argv[1]}`) {
  const files = testFiles();
  const jobs = Number(process.env.TEST_JOBS) > 0 ? Number(process.env.TEST_JOBS) : Math.max(2, availableParallelism());
  const t0 = Date.now();
  // Print each file's output as soon as every file before it is done, so the log reads in order.
  let printed = 0;
  const done = [];
  const results = await runFiles(files, { jobs, onDone: (i, r) => {
    done[i] = r;
    while (done[printed]) { process.stdout.write(done[printed].out); printed++; }
  } });
  const failed = results.filter(r => r.code !== 0);
  for (const r of failed) {
    console.error(`\n✖ ${r.file} failed (exit ${r.code}):`);
    console.error(r.out.split('\n').filter(l => l.includes('❌') || /error/i.test(l)).slice(0, 20).join('\n') || r.out.slice(-2000));
  }
  console.log(`\n${failed.length ? '✖' : '✔'} ${files.length - failed.length}/${files.length} test files passed in ${((Date.now() - t0) / 1000).toFixed(1)}s (${jobs} at a time)`);
  process.exit(failed.length ? 1 : 0);
}
