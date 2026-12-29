// test/inboxPing.test.mjs — the Relay Inbox "needs you" line (lib/inboxPing.js) and its door
// (/api/inbox-ping → api/tradecard.js ?card=inbox): private channel, titles only, one post per set.
import { buildInboxPing, sanitiseTitle, looksLikePositionData, inboxPingPayload, INBOX_URL } from '../lib/inboxPing.js';
import { inboxPing } from '../api/tradecard.js';
import { IDEAS_TOKEN_ENV, IDEAS_TOKEN_HEADER } from '../lib/apiauth.js';

let pass = 0, fail = 0;
const eq = (n, g, w) => { const ok = JSON.stringify(g) === JSON.stringify(w); console.log(`${ok ? '✅' : '❌'} ${n}` + (ok ? '' : `\n     got  ${JSON.stringify(g)}\n     want ${JSON.stringify(w)}`)); ok ? pass++ : fail++; };

const at = '2026-12-13T13:59:00Z';
const one = { count: 1, items: [{ title: 'ZZZ card ready', status: 'waiting' }], at };

// ── THE MESSAGE ──────────────────────────────────────────────────────────────
eq('header, one line per item, the inbox link last', buildInboxPing(one).message,
  `📥 Relay Inbox: 1 need you\n• ZZZ card ready\n${INBOX_URL}`);
eq('a failed run is marked', buildInboxPing({ count: 2, items: [{ title: 'Radar draft', status: 'waiting' }, { title: 'Morning planner', status: 'failed' }], at }).message.split('\n').slice(1, 3),
  ['• Radar draft', '• failed: Morning planner']);
eq('the payload resolves no mentions', inboxPingPayload('x').allowed_mentions, { parse: [] });

// ── LIMITS ───────────────────────────────────────────────────────────────────
eq('count 0 refused', buildInboxPing({ ...one, count: 0 }).ok, false);
eq('count 21 refused', buildInboxPing({ ...one, count: 21 }).ok, false);
eq('9 items refused', buildInboxPing({ count: 9, items: Array.from({ length: 9 }, (_, i) => ({ title: `Item ${i}`, status: 'waiting' })), at }).reason, 'at most 8 items');
eq('a 91-character title refused', buildInboxPing({ ...one, items: [{ title: 'x'.repeat(91), status: 'waiting' }] }).ok, false);
eq('an unknown status refused', buildInboxPing({ ...one, items: [{ title: 'ZZZ', status: 'done' }] }).ok, false);

// ── SANITISING AND THE LEAK GUARD ────────────────────────────────────────────
eq('@everyone, @here, mentions, channels and links stripped', sanitiseTitle('@everyone ZZZ <@123> card <#456> ready https://example.com/x @here'), 'ZZZ card ready');
eq('… inside the built message too', buildInboxPing({ ...one, items: [{ title: '@everyone ZZZ card ready', status: 'waiting' }] }).message.split('\n')[1], '• ZZZ card ready');
for (const t of ['Buy back at $1,200', 'Add 8 contracts', '200 shares to sell', 'NLV check', 'P&L review', 'Size ×4'])
  eq(`"${t}" reads as position data`, buildInboxPing({ ...one, items: [{ title: t, status: 'waiting' }] }).reason, 'looks like position data');
eq('an ordinary title does not', looksLikePositionData('FOMC planner ready for review'), false);

// ── THE DOOR ─────────────────────────────────────────────────────────────────
process.env[IDEAS_TOKEN_ENV] = 'tok-inbox-test-0123456789';
const mkReq = (body, token = 'tok-inbox-test-0123456789', method = 'POST') => ({ method, body, headers: token ? { [IDEAS_TOKEN_HEADER]: token } : {}, query: { card: 'inbox' } });
const mkRes = () => { const r = { code: 0, headers: {} }; r.status = (c) => { r.code = c; return r; }; r.json = (j) => { r.body = j; return r; }; r.setHeader = (k, v) => { r.headers[k] = v; }; return r; };
const store = {}, counts = {};
const kv = { configured: () => true, get: async (k) => store[k] ?? null, setEx: async (k, v) => { store[k] = v; return true; }, incr: async (k) => (counts[k] = (counts[k] || 0) + 1) };
const posts = [];
const deps = { webhook: 'https://discord.com/api/webhooks/1/test', kv, poster: async (_w, p) => { posts.push(p.content); return `m${posts.length}`; }, now: () => new Date(at), retryMs: 0 };
const run = async (body, token, method) => { const res = mkRes(); await inboxPing(mkReq(body, token, method), res, deps); return [res.code, res.body]; };

eq('a valid payload posts once', await run(one), [200, { ok: true, posted: true }]);
eq('… the post is the built message', posts, [`📥 Relay Inbox: 1 need you\n• ZZZ card ready\n${INBOX_URL}`]);
eq('the same set again within 6 h is skipped', await run(one), [200, { ok: true, skipped: 'duplicate' }]);
eq('… nothing more posted', posts.length, 1);
eq('a changed set posts', (await run({ ...one, count: 2, items: [...one.items, { title: 'Risk review', status: 'waiting' }] }))[1], { ok: true, posted: true });
eq('a dollar figure: 422, nothing posted', [...(await run({ ...one, items: [{ title: 'Close at $1,200', status: 'waiting' }] })), posts.length], [422, { ok: false, reason: 'looks like position data' }, 2]);
eq('8 contracts: 422', (await run({ ...one, items: [{ title: 'Sell 8 contracts', status: 'waiting' }] }))[0], 422);
eq('9 items: 422', (await run({ count: 9, items: Array.from({ length: 9 }, (_, i) => ({ title: `Item ${i}`, status: 'waiting' })), at }))[0], 422);
eq('a wrong token: 401', (await run(one, 'tok-wrong-0000000000000000'))[0], 401);
eq('no token: 401', (await run(one, ''))[0], 401);
eq('GET: 405', (await run(one, undefined, 'GET'))[0], 405);
{
  const before = posts.length;
  const codes = [];
  for (let i = 0; i < 6; i++) codes.push((await run({ ...one, count: 3 + i }))[0]);
  eq('past 10 calls in the hour: 429', codes.slice(-2), [429, 429]);
  eq('… and the rate limit posts nothing extra', posts.length - before, codes.filter(c => c === 200).length);
}
const noHook = mkRes();
await inboxPing(mkReq({ ...one, count: 7 }), noHook, { ...deps, webhook: null, kv: { ...kv, incr: async () => 1 } });
eq('no private webhook: says so, posts nothing', noHook.body, { ok: false, reason: 'no private webhook' });
eq('nothing in a reply carries the token or the webhook', JSON.stringify([store]).includes('tok-inbox') || JSON.stringify([store]).includes('webhooks'), false);


// ── a failed ping, said in the channel (29 Dec 2026) ──
{
  const fstore = {};
  const fkv = { configured: () => true, get: async (k) => fstore[k] ?? null, setEx: async (k, v) => { fstore[k] = v; return true; }, incr: async () => 1 };
  const fposts = [];
  const fdeps = { ...deps, kv: fkv, poster: async (_w, p) => { fposts.push(p.content); return 'm'; } };
  const go = async (body) => { const res = mkRes(); await inboxPing(mkReq(body), res, fdeps); return [res.code, res.body]; };
  eq('a failure report posts a fixed line with the reason and the inbox link', [await go({ failed: { reason: 'leak guard @everyone https://x.y', http: 422 } }), fposts[0]],
    [[200, { ok: true, posted: true }], `⚠️ Relay Inbox ping failed (HTTP 422): leak guard\nCheck the inbox directly: ${INBOX_URL}`]);
  eq('the same failure again within 3 h is skipped', (await go({ failed: { reason: 'leak guard', http: 422 } }))[1], { ok: true, skipped: 'duplicate' });
  eq('a reason that reads as position data is refused', (await go({ failed: { reason: 'Sell 8 contracts', http: 500 } }))[0], 422);
  let tries = 0;
  const flaky = { ...deps, kv: fkv, poster: async () => (++tries === 1 ? null : 'm2') };
  const res = mkRes(); await inboxPing(mkReq({ ...one, count: 5 }), res, flaky);
  eq('Discord refusing once: the route retries and posts', [res.body, tries], [{ ok: true, posted: true }, 2]);
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
