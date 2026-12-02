// lib/privateRows.js — rows licensed for Stu's private use only, and where they may go (2 Dec 2026).
//
// A board row marked `audience: 'private'` (today: the Unusual Whales rows, lib/uwSignals.js) may reach
// Stu's private pages and his locked Discord channels, and nothing else: not the public
// /api/indicators?board=1, not the event-card channel (@Gayros role), not any channel friends read.
//
// THE ALLOWLIST. A webhook is private when its id is in DISCORD_PRIVATE_WEBHOOKS (comma-separated
// webhook ids, server-side), or it is one of the locked channels' own URLs: the job-alert channel
// (DISCORD_PRIVATE_WEBHOOK), the daytrade card (DISCORD_DAYTRADE_WEBHOOK), the private ideas channel
// (DISCORD_IDEAS_WEBHOOK), the disclosures channel (DISCORD_DISCLOSURES_WEBHOOK). The shared channels
// ALWAYS lose: a URL that is also the events, trades, wallet or legacy channel's is refused even if it
// is listed, so a misconfigured fallback (the daytrade card falls back to the trades channel) can never
// carry a private row. Anything unknown is shared.
import { isWebhookUrl } from './discord.js';

const ALLOW_ENV = ['DISCORD_PRIVATE_WEBHOOK', 'DISCORD_DAYTRADE_WEBHOOK', 'DISCORD_IDEAS_WEBHOOK', 'DISCORD_DISCLOSURES_WEBHOOK'];
const DENY_ENV = ['DISCORD_EVENTS_WEBHOOK', 'DISCORD_TRADES_WEBHOOK', 'DISCORD_WALLET_WEBHOOK', 'DISCORD_WEBHOOK'];

// The numeric id in a webhook URL (…/webhooks/{id}/{token}). Never the token.
export const webhookId = (url) => (isWebhookUrl(url) ? /\/webhooks\/(\d+)\//.exec(String(url).trim())?.[1] || null : null);

export function isPrivateWebhook(url, env = process.env) {
  const id = webhookId(url);
  if (!id) return false;
  const idsOf = (names) => new Set(names.map(n => webhookId(String(env?.[n] || '').trim())).filter(Boolean));
  if (idsOf(DENY_ENV).has(id)) return false;
  const listed = new Set(String(env?.DISCORD_PRIVATE_WEBHOOKS || '').split(',').map(s => s.trim()).filter(s => /^\d{5,32}$/.test(s)));
  return listed.has(id) || idsOf(ALLOW_ENV).has(id);
}

export const isPrivateRow = (r) => r?.audience === 'private' || r?.source === 'uw';

// The payload with every private row removed (board.rows and any top-level rows array). A copy.
export function stripPrivate(payload) {
  if (!payload || typeof payload !== 'object') return payload;
  const out = { ...payload };
  if (out.board && Array.isArray(out.board.rows)) out.board = { ...out.board, rows: out.board.rows.filter(r => !isPrivateRow(r)) };
  if (Array.isArray(out.rows)) out.rows = out.rows.filter(r => !isPrivateRow(r));
  delete out.uw;
  return out;
}

// What a Discord path may post: the whole payload for a private channel, the stripped one otherwise.
export const boardForWebhook = (payload, webhook, env = process.env) => (isPrivateWebhook(webhook, env) ? payload : stripPrivate(payload));
