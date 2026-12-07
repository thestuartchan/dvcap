// test/cronRouter.test.mjs — the one-tick scheduler (lib/cronRouter.js, api/regime-log.js ?tick).
import { JOBS, POLLERS, zonedToUtc, dueSlots, allDue, tick, runJob, outcomeOf, shouldAlert, alertStillOpen, ALERT_REPEAT_H, failureCard, nextSlot, statusView, claimKey, LAST_KEY, WINDOW_MIN, privateTestCard } from '../lib/cronRouter.js';
import handler from '../api/regime-log.js';
let pass = 0, fail = 0;
const eq = (n, g, w) => { const ok = JSON.stringify(g) === JSON.stringify(w); console.log(`${ok ? '✅' : '❌'} ${n}` + (ok ? '' : `  got ${JSON.stringify(g)} want ${JSON.stringify(w)}`)); ok ? pass++ : fail++; };
const ok = (n, c) => eq(n, !!c, true);
const at = (iso) => Date.parse(iso);
const job = (id) => JOBS.find(j => j.id === id);

// ── CLOCKS ───────────────────────────────────────────────────────────────────
{
  eq('10:02 New York in winter is 15:02 UTC', new Date(zonedToUtc('2026-11-06', '10:02', 'America/New_York')).toISOString(), '2026-11-06T15:02:00.000Z');
  eq('and in summer 14:02 UTC: one entry, no DST twin', new Date(zonedToUtc('2026-10-30', '10:02', 'America/New_York')).toISOString(), '2026-10-30T14:02:00.000Z');
  eq('UTC is UTC', new Date(zonedToUtc('2026-11-06', '21:40', 'UTC')).toISOString(), '2026-11-06T21:40:00.000Z');
}

// ── WHAT IS DUE ──────────────────────────────────────────────────────────────
{
  const cp = job('checkpoint');
  eq('the 10:02 layer is due three minutes after its slot', dueSlots(cp, at('2026-11-06T15:05:00Z')).map(s => s.at), ['10:02']);
  eq('and still due at nine minutes', dueSlots(cp, at('2026-11-06T15:11:00Z')).length, 1);
  eq(`but not after the ${WINDOW_MIN}-minute window`, dueSlots(cp, at('2026-11-06T15:12:00Z')).length, 0);
  eq('nor a minute before it', dueSlots(cp, at('2026-11-06T15:01:00Z')).length, 0);
  eq('not on a Saturday', dueSlots(cp, at('2026-11-07T15:05:00Z')).length, 0);
  eq('the 00:30 layer belongs to the New York day it falls in', dueSlots(cp, at('2026-11-06T05:31:00Z')).map(s => `${s.day} ${s.at}`), ['2026-11-06 00:30']);
  const gx = job('gex-recompute');
  eq('a market job skips a US holiday', dueSlots(gx, at('2026-11-26T12:16:00Z'), { usClosed: ['2026-11-26'] }).length, 0);
  eq('and runs the day after', dueSlots(gx, at('2026-11-27T12:16:00Z'), { usClosed: ['2026-11-26'] }).length, 1);
  eq('the wallet card every hour, on the hour', [dueSlots(job('walletcard'), at('2026-11-06T07:01:00Z')).map(s => s.at), dueSlots(job('walletcard'), at('2026-11-06T06:31:00Z')).map(s => s.at), job('walletcard').at.length], [['07:00'], [], 18]);
  eq('the Asia pre-read runs on UTC Sunday (Monday in Hong Kong)', dueSlots(job('preread-asia'), at('2026-11-08T23:13:00Z')).length, 1);
  eq('and not on UTC Friday (Saturday in Hong Kong)', dueSlots(job('preread-asia'), at('2026-11-06T23:13:00Z')).length, 0);
  eq('the weekend Global edition fires Sunday 18:20 New York', dueSlots(job('global-weekend'), at('2026-11-22T23:21:00Z')).map(s => s.at), ['18:20']);
  eq('and not on a Saturday', dueSlots(job('global-weekend'), at('2026-11-21T23:21:00Z')).length, 0);
  eq('the MLS trial on UTC Saturday, after Friday\'s US session', dueSlots(job('mls-paper'), at('2026-11-07T05:16:00Z')).length, 1);
  const quiet = allDue(JOBS, at('2026-11-07T03:03:00Z')).filter(d => !POLLERS.includes(d.job.id));
  eq('a Saturday night in UTC has nothing due (apart from the always-on pollers)', quiet.length, 0);
  // A poller with two slots inside the catch-up window runs once, on the newest.
  const polls = allDue(JOBS, at('2026-11-07T03:09:00Z')).filter(d => d.job.id === 'potus-posts');
  eq('latestOnly: one run per tick, the newest slot', [polls.length, polls[0]?.slot?.slice(11, 16)], [1, '03:07']);
  ok('every job has a route or a workflow, and a clock', JOBS.every(j => (j.path || j.workflow) && j.tz && j.at.length));
  ok('every route is relative to this deployment', JOBS.filter(j => j.path).every(j => j.path.startsWith('/api/')));
  eq('ids are unique', new Set(JOBS.map(j => j.id)).size, JOBS.length);
}

// ── ONE TICK ─────────────────────────────────────────────────────────────────
function fakeKv() {
  const m = new Map();
  return { m, setNx: async (k, v) => (m.has(k) ? false : (m.set(k, v), true)), get: async (k) => m.get(k) ?? null, set: async (k, v) => { m.set(k, v); } };
}
{
  const kv = fakeKv();
  const calls = [];
  const fetchImpl = async (url, opts) => { calls.push({ url, key: opts.headers['x-tradecard-key'] }); return { status: 200, json: async () => ({ ok: true, secret: 'account data' }) }; };
  const now = at('2026-11-06T15:03:00Z');
  const r1 = await tick({ now, kv, origin: 'https://example.test', env: { TRADECARD_KEY: 'k' }, fetchImpl, dispatch: async () => ({ ok: true }), jobs: JOBS.filter(x => !POLLERS.includes(x.id)) });
  eq('every due job runs once, with the service key (10:02 checkpoint, 15:00 wallet card, 10:00 level tape)', [r1.ran.map(x => x.id), calls.map(c => [c.url, c.key])],
     [['checkpoint', 'walletcard', 'level-tape'], [['https://example.test/api/tradecard?card=checkpoint', 'k'], ['https://example.test/api/tradecard?card=wallet', 'k'], ['https://example.test/api/gex?tape=capture', 'k']]]);
  ok('its slot is claimed', kv.m.has(claimKey('checkpoint', '2026-11-06T15:02:00.000Z')));
  const r2 = await tick({ now: now + 60000, kv, origin: 'https://example.test', env: {}, fetchImpl, dispatch: async () => ({ ok: true }), jobs: JOBS.filter(x => !POLLERS.includes(x.id)) });
  eq('the next tick does not run them again', [r2.ran.length, r2.skipped, calls.length], [0, 3, 3]);
  const last = kv.m.get(LAST_KEY);
  eq('the outcome is recorded', [last.checkpoint.ok, last.checkpoint.status, last.checkpoint.slot], [true, 200, '2026-11-06T15:02:00.000Z']);
  ok('and nothing from the route\'s body but its verdict', !JSON.stringify(last).includes('account data'));
  const idle = await tick({ now: at('2026-11-07T03:03:00Z'), kv: { setNx: async () => { throw new Error('touched'); } } });
  eq('a tick with nothing due does no I/O', idle.ran, []);
}
{
  eq('a route that says ok:false is a failure, with its reason', outcomeOf(200, { ok: false, why: 'already sent today' }, 5), { ok: false, status: 200, ms: 5, note: 'already sent today' });
  eq('an HTTP error is a failure', outcomeOf(500, null, 1).ok, false);
  eq('a job marked logState records what an ok run did: step, state and month labels only', outcomeOf(200, { ok: true, step: 'sleeves', state: 'read', month: '2026-01', days: 21, instruments: 40 }, 9, { logState: true }), { ok: true, status: 200, ms: 9, done: 'sleeves · read · 2026-01' });
  eq('without logState nothing extra is recorded', outcomeOf(200, { ok: true, state: 'read' }, 9).done ?? null, null);
  eq('a label that is not a short plain string is left out', outcomeOf(200, { ok: true, state: { x: 1 }, month: 'x'.repeat(200) }, 9, { logState: true }).done ?? null, null);
  const w = await runJob({ id: 'wf', workflow: 'some.yml' }, { dispatch: async (wf) => ({ ok: wf === 'some.yml', status: 204 }) });
  eq('a workflow job dispatches its workflow', [w.ok, w.status], [true, 204]);
  let seen = null;
  const k = await runJob(job('korea-fetch'), { origin: 'https://example.test', env: {}, fetchImpl: async (u, o) => { seen = [u, o.method]; return { status: 200, json: async () => ({ ok: true }) }; } });
  eq('the Korea fetch is a POST to its route on this deployment', [k.ok, seen], [true, ['https://example.test/api/korea-save?fetch=1&scheduled=1', 'POST']]);
  eq('no job commits data through a GitHub workflow any more', JOBS.filter(j => j.workflow).map(j => j.id), []);
  const t = await runJob({ id: 'x', path: '/api/x', timeoutMs: 1000 }, { origin: 'https://example.test', env: {}, fetchImpl: async () => { const e = new Error('t'); e.name = 'TimeoutError'; throw e; } });
  eq('a timeout says so', [t.ok, t.note], [false, 'no answer within 1s']);
}
{
  eq('the next checkpoint slot after 10:03 ET Friday is 10:32', nextSlot(job('checkpoint'), at('2026-11-06T15:03:00Z')), '2026-11-06T15:32:00.000Z');
  eq('and after Friday\'s last, Monday 00:30 ET', nextSlot(job('checkpoint'), at('2026-11-06T15:40:00Z')), '2026-11-09T05:30:00.000Z');
  const v = statusView({}, at('2026-11-06T15:03:00Z'));
  eq('the status page lists every job', v.length, JOBS.length);
  eq('in its own clock', v.find(x => x.id === 'gex-recompute').clock, 'New York');
}

{
  const c = privateTestCard(Date.parse('2026-11-07T12:00:00Z')).embeds[0];
  ok('the test card says what the channel is for, and when', /connected/.test(c.title) && /16:00 Dubai \(07:00 ET\)/.test(c.description) && c.fields.some(f => /Desk rules/.test(f.name)));
}

// ── THE DOOR ─────────────────────────────────────────────────────────────────
function fakeRes() {
  const r = { code: null, body: null, headers: {} };
  r.status = (c) => { r.code = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  r.setHeader = (k, v) => { r.headers[k] = v; };
  return r;
}
{
  const saved = process.env.CRON_SECRET;
  delete process.env.CRON_SECRET;
  let r = fakeRes(); await handler({ method: 'GET', query: { tick: '1' }, headers: { authorization: 'Bearer anything' } }, r);
  eq('no CRON_SECRET: every tick is refused', r.code, 401);
  r = fakeRes(); await handler({ method: 'GET', query: { tick: 'status' }, headers: {} }, r);
  eq('the status page needs the dashboard login', r.code, 401);
  r = fakeRes(); await handler({ method: 'POST', query: { tick: 'test-private' }, headers: {} }, r);
  eq('the private-channel test needs the dashboard login', r.code, 401);
  r = fakeRes(); await handler({ method: 'GET', query: { tick: 'test-private' }, headers: {} }, r);
  eq('and is a POST', r.code, 405);
  if (saved != null) process.env.CRON_SECRET = saved;
}

// ── RETRY SLOTS (flex-sync, 9 Nov 2026) ─────────────────────────────────────
{
  const fx = { id: 'fx', tz: 'UTC', at: ['12:00'], retryAfterMin: [3, 7], days: null, path: '/api/fx' };
  eq('a retry slot comes due three minutes after the base slot', dueSlots(fx, at('2026-11-09T12:04:00Z')).map(s => [s.retry ?? 0, s.base ?? null]),
     [[0, null], [1, '2026-11-09T12:00:00.000Z']]);
  const kv = fakeKv();
  let answers = [{ ok: false, error: 'statement still generating after 9 attempts', retryable: true }, { ok: false, error: 'statement still generating after 9 attempts', retryable: true }, { ok: true }];
  const calls = [];
  const fetchImpl = async (url) => { calls.push(url); const b = answers.shift(); return { status: 200, json: async () => b }; };
  const run = (iso) => tick({ now: at(iso), kv, origin: 'https://example.test', env: {}, fetchImpl, jobs: [fx] });
  const r1 = await run('2026-11-09T12:00:30Z');
  eq('a retryable failure says how many tries are left', [r1.ran[0].ok, r1.ran[0].retryable, r1.ran[0].retriesLeft], [false, true, 2]);
  const r2 = await run('2026-11-09T12:03:30Z');
  eq('the first retry runs and is still retryable', [r2.ran.length, r2.ran[0].retry, r2.ran[0].retriesLeft], [1, 1, 1]);
  const r3 = await run('2026-11-09T12:07:30Z');
  eq('the last retry succeeds', [r3.ran.length, r3.ran[0].ok, calls.length], [1, true, 3]);
  // A success ends the retries.
  const kv2 = fakeKv(); answers = [{ ok: true }];
  const t2 = (iso) => tick({ now: at(iso), kv: kv2, origin: 'https://example.test', env: {}, fetchImpl, jobs: [fx] });
  await t2('2026-11-09T12:00:30Z');
  const s2 = await t2('2026-11-09T12:03:30Z');
  eq('after a success the retry slot does not run', [s2.ran.length, calls.length], [0, 4]);
  // A hard failure (not retryable) ends them too.
  const kv3 = fakeKv(); answers = [{ ok: false, error: 'IBKR_FLEX_TOKEN / IBKR_FLEX_QUERY_ID not set' }];
  const t3 = (iso) => tick({ now: at(iso), kv: kv3, origin: 'https://example.test', env: {}, fetchImpl, jobs: [fx] });
  const h1 = await t3('2026-11-09T12:00:30Z');
  const h2 = await t3('2026-11-09T12:03:30Z');
  eq('after a hard failure the retry slot does not run', [h1.ran[0].retryable ?? false, h2.ran.length], [false, 0]);
  eq('outcomeOf keeps retryable only on a failure', [outcomeOf(200, { ok: false, retryable: true }, 1).retryable, outcomeOf(200, { ok: true, retryable: true }, 1).retryable ?? null], [true, null]);
  ok('the live flex-sync job has retry slots', (job('flex-sync').retryAfterMin || []).length >= 3);
}

// ── ALERT ON THE SECOND MISS FOR FREQUENT JOBS (11 Nov 2026) ─────────────────
{
  const fq = { id: 'fq', tz: 'UTC', at: ['08:00', '08:30', '09:00', '09:30'], days: null, alertAfter: 2, path: '/api/fq' };
  const kv = fakeKv();
  let answers = [{ ok: false, error: 'timeout' }, { ok: true }, { ok: false, error: 'timeout' }, { ok: false, error: 'timeout' }];
  const fetchImpl = async () => { const b = answers.shift(); return { status: 200, json: async () => b }; };
  const run = async (iso) => (await tick({ now: Date.parse(iso), kv, origin: 'https://example.test', env: {}, fetchImpl, jobs: [fq] })).ran[0];
  const a = await run('2026-11-11T08:00:30Z'), b = await run('2026-11-11T08:30:30Z'), c = await run('2026-11-11T09:00:30Z'), d = await run('2026-11-11T09:30:30Z');
  eq('streak counts consecutive failures and resets on a success', [a.streak, b.streak, c.streak, d.streak], [1, 0, 1, 2]);
  eq('a frequent job alerts only on its second failure in a row', [shouldAlert(a, fq), shouldAlert(c, fq), shouldAlert(d, fq)], [false, false, true]);
  eq('an ordinary job still alerts on its first failure', shouldAlert({ ok: false, streak: 1 }, { id: 'x' }), true);
  eq('the frequent public-feed jobs carry alertAfter 2', ['disclosures-insiders', 'disclosures-congress', 'walletcard', 'same-day-book'].map(id => job(id).alertAfter), [2, 2, 2, 2]);
}

// One failure card per outage (16 Nov 2026: one Senate outage across New York midnight posted twice).
{
  const at = Date.parse('2030-11-16T01:41:00Z');
  eq('no open alert: a card may go out', alertStillOpen(null, at), false);
  eq('an open alert 4 hours old (a new New York day): no second card', alertStillOpen({ slot: '2030-11-16T01:41:00Z', at: '2030-11-16T01:41:05Z' }, at + 4 * 3600000), true);
  eq('still broken after 72 hours: a reminder may go out', alertStillOpen({ at: '2030-11-16T01:41:05Z' }, at + ALERT_REPEAT_H * 3600000 + 10000), false);
  ok('the card says one per outage', /one card per outage/.test(failureCard({ id: 'disclosures-officials', slot: '2030-11-16T01:41:00Z', status: 200, note: 'x' }).embeds[0].footer.text));
}

console.log(fail ? `\n❌ ${fail} FAILED (${pass} passed)` : `\n✅ ALL ${pass} PASSED`);
process.exit(fail ? 1 : 0);
