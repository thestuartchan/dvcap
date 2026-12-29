// lib/inboxPing.js — the Relay Inbox "needs you" line for Stu's PRIVATE Discord channel (13 Dec 2026).
//
// The inbox sweeper (a Claude scheduled task, 4× a day) finds rows waiting on Stu and pushes his
// phone; this is the same line in his private channel, where notifications reach him reliably.
// POST /api/inbox-ping (vercel.json rewrites it to /api/tradecard?card=inbox), behind the ideas
// token. The caller sends titles and statuses only; the server writes the message, so no free text
// from the caller reaches the channel. See docs/inbox-ping.md.
//
// PRIVATE CHANNEL ONLY, TITLES ONLY. A title that reads like position data (a dollar figure, a
// share or contract count, NLV, P&L, a ×N size) is refused outright — the sweeper is told to send
// titles only, and this is the second line of defence.
import { createHash } from 'node:crypto';

export const INBOX_URL = 'https://claude.ai/artifact/K5dBfwuwRKEyea8wobUQ6k';
export const INBOX_PING_LAST_KEY = 'inboxping:last';
export const INBOX_PING_DEDUPE_S = 6 * 3600;
export const INBOX_PING_RATE_PER_HOUR = 10;
export const INBOX_PING_LIMITS = Object.freeze({ maxCount: 20, maxItems: 8, maxTitle: 90, maxMessage: 900 });
const STATUSES = new Set(['waiting', 'failed']);

// Position-style content: refused, never cleaned up and posted.
export const LEAK_PATTERNS = Object.freeze([
  /\$\s?\d/,
  /\b\d+\s?(sh|shares|contracts|lots)\b/i,
  /\bNLV\b/i,
  /\bP&L\b/i,
  /×\s?\d+/,
]);
export const looksLikePositionData = (s) => LEAK_PATTERNS.some(rx => rx.test(String(s || '')));

// Mentions, channel links and URLs out; plain text, one line.
export function sanitiseTitle(s) {
  return String(s ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/@(everyone|here)\b/gi, '')
    .replace(/<[@#][!&]?[^>\s]*>/g, '')
    .replace(/\bhttps?:\/\/\S+/gi, '')
    .replace(/\bwww\.\S+/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

// The body → { ok: true, message, key } or { ok: false, reason }. `key` is the dedupe hash of the
// count and the titles as posted.
export function buildInboxPing(body) {
  const L = INBOX_PING_LIMITS;
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, reason: 'expected { count, items, at }' };
  const count = body.count;
  if (!Number.isInteger(count) || count < 1 || count > L.maxCount) return { ok: false, reason: `count must be a whole number from 1 to ${L.maxCount}` };
  if (!Array.isArray(body.items)) return { ok: false, reason: 'items must be a list' };
  if (body.items.length > L.maxItems) return { ok: false, reason: `at most ${L.maxItems} items` };
  if (body.at != null && (typeof body.at !== 'string' || Number.isNaN(Date.parse(body.at)))) return { ok: false, reason: 'at must be an ISO UTC time' };
  const lines = [];
  for (const [i, it] of body.items.entries()) {
    if (!it || typeof it !== 'object') return { ok: false, reason: `item ${i + 1} is not an object` };
    const status = String(it.status ?? '').trim();
    if (!STATUSES.has(status)) return { ok: false, reason: `item ${i + 1}: status must be waiting or failed` };
    const raw = String(it.title ?? '').trim();
    if (!raw) return { ok: false, reason: `item ${i + 1}: title is empty` };
    if (raw.length > L.maxTitle) return { ok: false, reason: `item ${i + 1}: title is over ${L.maxTitle} characters` };
    if (looksLikePositionData(raw)) return { ok: false, reason: 'looks like position data' };
    const title = sanitiseTitle(raw);
    if (!title) return { ok: false, reason: `item ${i + 1}: title is empty once mentions and links are removed` };
    lines.push({ title, status });
  }
  const message = [`📥 Relay Inbox: ${count} need you`, ...lines.map(l => `• ${l.status === 'failed' ? 'failed: ' : ''}${l.title}`), INBOX_URL].join('\n');
  if (message.length > L.maxMessage) return { ok: false, reason: `message is over ${L.maxMessage} characters` };
  const key = createHash('sha256').update(JSON.stringify([count, lines.map(l => `${l.status}:${l.title}`)])).digest('hex').slice(0, 32);
  return { ok: true, message, key };
}

// A FAILED PING, SAID IN THE CHANNEL (Stu, 29 Dec 2026). The sweeper sends { failed: { reason, http } }
// after its own ping failed twice: this posts a fixed line naming the reason (trimmed, mention- and
// link-free, refused if it reads as position data) and a link to the inbox. Never a title or a row.
export const INBOX_FAIL_KEY = 'inboxping:fail:last';
export const INBOX_FAIL_DEDUPE_S = 3 * 3600;
export function buildPingFailure(body) {
  const f = body?.failed;
  if (!f || typeof f !== 'object' || Array.isArray(f)) return { ok: false, reason: 'expected { failed: { reason, http } }' };
  const reason = sanitiseTitle(String(f.reason ?? '').slice(0, 120)) || 'unknown reason';
  if (looksLikePositionData(reason)) return { ok: false, reason: 'looks like position data' };
  const http = Number.isInteger(f.http) && f.http >= 100 && f.http < 600 ? f.http : null;
  const message = [`⚠️ Relay Inbox ping failed${http ? ` (HTTP ${http})` : ''}: ${reason}`, `Check the inbox directly: ${INBOX_URL}`].join('\n');
  return { ok: true, message, key: createHash('sha256').update(`${http}:${reason}`).digest('hex').slice(0, 32) };
}

// Discord payload: plain content, no mentions resolved even if one slipped through.
export const inboxPingPayload = (message) => ({ content: message, allowed_mentions: { parse: [] } });

// The rate bucket names the token by a short hash, never the token itself.
export const inboxPingRateKey = (token, now = new Date()) =>
  `inboxping:rate:${createHash('sha256').update(String(token || '')).digest('hex').slice(0, 12)}:${Math.floor(now.getTime() / 3.6e6)}`;
