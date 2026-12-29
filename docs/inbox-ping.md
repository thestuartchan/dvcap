# Relay Inbox ping — the private channel's "needs you" line

`POST /api/inbox-ping` (rewritten to `/api/tradecard?card=inbox`) · `lib/inboxPing.js`

| | |
|---|---|
| Caller | the Relay Inbox sweeper (Claude scheduled task, 4× a day), after its phone push |
| Door | `x-ideas-token` — the ideas token; opens nothing else |
| Channel | the **private** webhook only (`DISCORD_PRIVATE_WEBHOOK`) |
| Body | `{ "count": 1–20, "items": [{ "title", "status": "waiting" \| "failed" }] (≤ 8), "at": ISO UTC }` |
| Message | built by the server: `📥 Relay Inbox: N need you`, one `• [failed: ]title` line per item, the inbox link last |
| Titles | ≤ 90 chars; mentions, channel links and URLs stripped |
| Leak guard | a title with `$<digit>`, `N sh/shares/contracts/lots`, `NLV`, `P&L` or `×N` → 422 `looks like position data` |
| Dedupe | `inboxping:last` (hash of count + titles) for 6 h → `{ ok: true, skipped: "duplicate" }` |
| Rate | 10 calls an hour per token → 429 |
| Replies | `{ ok: true, posted: true }`, `{ ok: true, skipped }`, or `{ ok: false, reason }` (401 / 405 / 422 / 429) |

Never in a reply, log or test: the token or the webhook URL.

## A failed ping (29 Dec 2026)

The route retries Discord once before answering `Discord did not accept the post`. When the sweeper's own
ping still fails, it sends `{ "failed": { "reason": "<short reason, no token>", "http": <code> } }` to the
same route with the same token: one fixed line, `⚠️ Relay Inbox ping failed (HTTP <code>): <reason>`, plus the
inbox link, to the private channel. The same failure is posted at most once every 3 hours.
