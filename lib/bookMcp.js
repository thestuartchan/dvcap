// lib/bookMcp.js — the open book as a read-only MCP connector, for the Position Desk.
//
// WHY (5 Nov 2026). The Position Desk artifact kept its own copy of the book: a daily Claude task
// read IBKR's positions and wrote quantities, costs and marks onto the Desk, while dvcap's console
// held the reconciled book — every fill from the Flex statement, the option ledger's leg-outs,
// rolls and splits, live or IBKR-close marks. Two copies of one book drift. This connector lets the
// Desk read dvcap's instead; the Desk keeps what is its own (books, rules, alert requests).
//
// POST /api/book/<token> (vercel.json rewrites it onto api/tradecard.js ?bookmcp=). Its OWN secret,
// BOOK_MCP_TOKEN, deliberately not the gamma connector's: that connector is attached to every
// scheduled task and promises "no account data", and a leak of one must not open the other. Unset
// or short → every request is a 404, never open.
//
// WHAT IT ANSWERS. Open positions only, through a whitelist (bookView): what is held, its structure,
// quantity, average cost, mark, unrealised P&L, hard exit date and levels. Never the fills, notes,
// tags or account equity. (The trade journal's tools, below, are the one place closed trades,
// their plans and Stu's lessons leave — to the same private connector.)
//
// 3 Dec 2026: put_ibkr_positions (IBKR's live positions, pushed by a Claude routine through the IBKR
// connector) and, on get_positions, ibkr {qty, matched} per position, recon and ibkrOnly.
// 6 Nov 2026: also today's not-yet-booked fills as per-contract counts (lib/sameDayFills.js
// todayNet; no prices, no order ids), the Desk rule states dvcap judged at the close
// (lib/deskRules.js), and ONE write, put_desk_rules, which merges into dvcap's copy of the Desk's rules (dvcap is home).
// It touches only that copy (DESK_RULES_KEY); the book stays read-only.
// 10 Dec 2026 (Stu: "dvcap is the record; every page reads from it"): the trade journal —
// get_journal, put_journal_note (Stu's lesson, tags, copy marks), put_rule_set, and the one-off
// put_journal_import / put_journal_rebuild (lib/journalBook.js). Still nothing here changes the book.
import { validateIdeas } from './ideas.js';
import { createHash } from 'node:crypto';
import { tokenMatches, handleRpc, toolOk, toolError } from './gammaMcp.js';
import { legsOf, legLabel } from './instruments.js';
import { legKeyOf } from './sameDayFills.js';
import { normalizeMirror, linkDeskPositions } from './deskRules.js';
import { normaliseSnapshot, contractKeyOf } from './ibkrPositions.js';
import { canonicalSymbol } from './listings.js';
import { isCashEquivalent } from './cashEquivalents.js';
const isCashDiff = (d) => isCashEquivalent({ symbol: String(d.key || '').slice(2).split('|')[0] || d.contract, conid: (d.conids || [])[0] });
import { reconcileBook, ibkrForPositions, ibkrOnly, positionKeys } from './bookRecon.js';
import { validatePlan, planForPosition, planView } from './plans.js';

export const BOOK_TOKEN_ENV = 'BOOK_MCP_TOKEN';
export const BOOK_RATE_PER_MIN = 20;               // per IP
export const BOOK_SERVER_INFO = Object.freeze({ name: 'dvcap-book', version: '1.0.0' });
export const BOOK_INSTRUCTIONS = 'Stu\'s open positions as dvcap\'s trade console holds them (reconciled from IBKR Flex statements), with marks and unrealised P&L. get_positions lists them, with today\'s fills the book does not hold yet (unconfirmed, from IBKR\'s same-day report), the Position Desk rule states dvcap judged at the last US close, and, once IBKR\'s live positions have been sent, ibkr {qty, matched} per position, recon (IBKR vs the book, contract by contract) and ibkrOnly. Writes: put_desk_rules merges the Desk\'s rules into dvcap\'s copy, the rules\' home, which dvcap checks at the close (rules edited in dvcap win); put_ideas copies the Trading Ideas cards for the Book page\'s Pipeline; put_ibkr_positions takes the IBKR connector\'s live positions and answers with the recon and the plan matches; put_plan stages a trade plan; put_book_edit groups legs and edits notes in the new book (never quantities). The trade journal: get_journal lists every closed trade (day trades, swings, holds, hedges) with its plan, R, the rules that fired, that morning\'s Daily Read call and Stu\'s lesson, plus the page\'s summary stats; put_journal_note writes Stu\'s lesson, tags and copy marks; put_rule_set adds, edits or deletes a rule set. None of them changes a quantity: the IBKR statement does. Private account data: never post it to Discord or anywhere public.';
export const bookRateBucket = (ipHash, now = new Date()) => `dvcap:mcp:book:rl:v1:${ipHash}:${now.toISOString().slice(0, 16)}`;
export const ipHashOf = (ip) => createHash('sha256').update(String(ip || 'unknown')).digest('hex').slice(0, 16);
export const bookTokenMatches = (given, env = process.env) => tokenMatches(given, env?.[BOOK_TOKEN_ENV]);
export const BOOK_LOG_KEY = 'dvcap:mcp:book:requests:v1';

// ?bookcheck=1 (behind the dashboard login): is the secret deployed, long enough, and usable inside a
// URL path? A password-manager secret with / # ? % + or a space cannot be pasted into the connector
// URL and match — the most likely reason a connector that works with curl fails in claude.ai. The
// SHA-256 prefix lets the owner compare with a hash of what they hold; it cannot recover the secret.
export function bookSecretReport(env = process.env) {
  const t = String(env?.[BOOK_TOKEN_ENV] || '').trim();
  return {
    configured: t.length > 0, length: t.length, long_enough: t.length >= 32,
    url_safe: t.length > 0 && /^[A-Za-z0-9._~-]+$/.test(t),
    sha256_prefix: t ? createHash('sha256').update(t).digest('hex').slice(0, 8) : null,
    env: String(env?.VERCEL_ENV || 'unknown'),
  };
}
// One request as a shape for the log: time, method, whether the token matched, the JSON-RPC method
// and a few headers. Never the token, never an IP.
export function bookRequestShape(req, matched, now = new Date()) {
  const h = (k) => String(req?.headers?.[k] || '').slice(0, 80) || null;
  const b = req?.body && typeof req.body === 'object' ? req.body : null;
  const rpc = Array.isArray(b) ? b.map(x => x?.method).join(',') : b?.method ?? null;
  return { at: now.toISOString(), method: req?.method ?? null, matched: !!matched, rpc,
           accept: h('accept'), contentType: h('content-type'), protocol: h('mcp-protocol-version'),
           auth: !!req?.headers?.authorization, ua: h('user-agent') };
}

export const BOOK_TOOLS = Object.freeze([
  {
    name: 'get_positions',
    title: 'Open positions',
    description: 'Every open position in dvcap\'s trade console: id (stable, use it to match), symbol, instrument, side, structure (option legs), quantity, average cost, mark with its source and time, underlying price, unrealised P&L, hard exit date and levels. Money and prices are in each position\'s own `currency` (USD, HKD, AED, JPY): never add them across currencies. Read-only. Also performance: the book\'s time-weighted return this month and year to date against SPY\'s total return, for a one-line summary. And holdingsNews: the last week\'s DFM / ADX announcements for the UAE dividend basket (dividend declarations with ex-date and amount, results, board meetings, AGMs, contracts), for a Holdings news block.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'put_desk_rules',
    title: 'Send the Desk\'s rules to dvcap',
    description: 'Merges the Position Desk\'s rules into dvcap\'s copy (dvcap is the rules\' home since 27 Dec 2026), which dvcap checks at 16:20 New York and posts newly hit rules to Stu\'s private Discord channel. A rule edited or deleted in dvcap\'s position drawer wins over the pushed one; a rule dvcap never touched takes the pushed version; a position sent without rules edited in dvcap is replaced as sent, and one not sent is dropped unless it has rules edited in dvcap. get_positions .deskRules reads dvcap\'s copy back (home: dvcap). Send every open Desk position: {deskId, dvcapId, symbol (optional ticker; dvcap links a position sent without dvcapId by it, or by its deskId read as a ticker, when exactly one open position matches, and answers with linked/unlinked), name, group, side, rules:[{id, kind add|tp|stop|exit|review, text, level, symbol (TradingView ticker), cond, cadence, source stu|draft}]}. Optional watch: tickers of active Trading Ideas (no positions, no sizes), which dvcap adds to the private after-close flow check. Never changes the book.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['positions'],
      properties: { positions: { type: 'array', maxItems: 200, items: { type: 'object' } },
        watch: { type: 'array', maxItems: 60, items: { type: 'string' } } } },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'put_ideas',
    title: 'Copy the Trading Ideas cards to dvcap',
    description: 'Replaces dvcap\'s copy of the Trading Ideas board for the Book page\'s Pipeline (ideas, staged plans, entered, live). Send every card that is not archived, plus any closed, passed or expired in the last 14 days: {id, ticker, side, play, status, taken, structure, thesisTag, thesis, entry, invalidation, exit, catalyst, sector, expiry, validUntil, updated, closedAt, archived, triggered}. Text is trimmed; other fields are ignored. Never changes the book or a plan.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['ideas'], properties: { ideas: { type: 'array', maxItems: 120, items: { type: 'object' } } } },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'put_ibkr_positions',
    title: 'Send IBKR\'s live positions to dvcap',
    description: 'IBKR is the truth for what is held. Pass the IBKR connector\'s get_account_positions answer unchanged as `positions` (the array). dvcap keeps it as the live snapshot, compares it with its book contract by contract (each option leg signed; shares and futures by signed quantity) and answers with recon: {ok, diffs:[{contract, ibkr, dvcap, note}]}. ok true means the book is in step; nothing to post. Never changes the book. Private: never post the answer anywhere public.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['positions'],
      properties: { positions: { type: 'array', maxItems: 400, items: { type: 'object' } }, at: { type: 'string' } } },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'put_plan',
    title: 'Stage a trade plan',
    description: 'One plan per trade, written when the trade is staged. When IBKR\'s fills match it (every contract moved by the same number of plan units, within 3 US sessions), dvcap attaches the thesis and rules to the position, adds the rules to the 16:20 New York close check and returns the Trading Ideas card to flip to taken. Fields: legs [{symbol, right C|P, strike, expiry YYYY-MM-DD, side long|short, ratio, conid?}] (a share leg has no right), qty, limit, stop, tp, wrongIf (a number, or {level, symbol TradingView ticker, cond, text}), timeStop YYYY-MM-DD, symbol (the TradingView ticker the levels are on; omit for levels on the position\'s own value), thesis, source own|crown, sleeve, ideaId, stagedAt, ibkrInstructionId. Send an existing id to edit a plan (Stu\'s edit wins; stateOverride cancelled|closed|open to change its state). Private.',
    inputSchema: { type: 'object', required: ['legs', 'qty'], properties: { legs: { type: 'array', maxItems: 4, items: { type: 'object' } }, qty: { type: 'number' } } },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'put_book_edit',
    title: 'Edit the new book (group, notes)',
    description: 'Stu\'s edits to Book v2, where IBKR decides quantities and Stu decides what they are. op group: legs [{conid, ratio (1-10, default 1), sign 1 long / -1 short}] form one position, named by id or by root (the underlying, giving <root>-flex-opt-<conids>); groups and singles wholly inside fold in with their notes (keep: the id whose notes come first); a group only partly inside is refused. op ungroup: id; its legs become rows of their own, its notes kept for a regroup. op note: id (or conid for a contract not yet noted) and fields {thesis, tags, levels, hardDate, sleeve, trade, plan, book (core|tactical|hedge|income|cash: what the position is for, the one label every screen reads), tag (the old console label; follows book)}. op confirm: id; an automatic grouping kept as Stu\'s. op pair: ids (2-4 row ids from get_positions) and name; positions traded as one relative-value idea (IEF against LQD) stay separate rows with IBKR\'s sizes, linked, and the pair takes notes (op note with the pair id). op unpair: id. reason: optional, logged. Never changes a quantity. Answers with the rows rebuilt from the last statement. Only on Stu\'s instruction. Private.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['op'],
      properties: { op: { type: 'string', enum: ['group', 'ungroup', 'note', 'confirm', 'pair', 'unpair'] }, id: { type: 'string' }, root: { type: 'string' }, keep: { type: 'string' }, conid: { type: 'string' },
        ids: { type: 'array', maxItems: 4, items: { type: 'string' } }, name: { type: 'string' },
        legs: { type: 'array', maxItems: 4, items: { type: 'object' } }, fields: { type: 'object' }, reason: { type: 'string' } } },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'get_journal',
    title: 'The trade journal',
    description: 'One entry per closed trade, every instrument and holding period, by New York close date: id, kind (day, swing, hold, hedge, family), instrument, symbol, contract or structure and legs, side, qty, openedAt, closedAt, holdMin, avgIn, avgOut, fills, pnl, ccy, pnlUsd, r (pnlUsd ÷ risk; rBasis says whether the risk is the plan\'s stop, the debit paid, the spread\'s width less the credit, or Stu\'s 1R of $2,000), plan {planId, thesis, wrongIf, stop, tp, sleeve, source, stagedAt, filledPct} and planMismatch (IBKR is right: the entry shows the fills), ruleHits (Desk rules hit or due while it was open), dayContext (for an option held under a session: that morning\'s Daily Read call — plans verdict, QQQ/SPY median R and P(≥1×), cushion percentile), ruleSet, copy, from, lesson, noteTags, anchor (the page anchor: link to the journal page as #<anchor>), provisional (today\'s, from IBKR\'s same-day report, until tomorrow\'s statement). summary (money in USD, from pnlUsd; a trade with no USD rate is left out and counted as unconverted): net, win rate, profit factor, avg win/loss, per trade, per day, best/worst, avg R, Sortino, max drawdown, own vs copy, byKind, byRuleSet, byTrader — computed here, so every page shows the same figures. Defaults: the last 30 days, all kinds, all trades. entries:false returns the summary only. Private: never post any of it anywhere public.',
    inputSchema: { type: 'object', additionalProperties: false, properties: {
      from: { type: 'string', description: 'YYYY-MM-DD, close date on or after' }, to: { type: 'string', description: 'YYYY-MM-DD, close date on or before' },
      kind: { type: 'string', enum: ['day', 'swing', 'hold', 'hedge', 'family'] }, scope: { type: 'string', enum: ['all', 'own', 'copy'] },
      instrument: { type: 'string', enum: ['option', 'stock', 'future'] },
      entries: { type: 'boolean' } } },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'put_journal_note',
    title: 'Write Stu\'s fields on a journal entry',
    description: 'Stu\'s fields only, by entry id: lesson (at most 200 characters, Stu\'s own words; null clears it), tags (up to 8 short words), copy (true: a copy trade) with from (who was copied), notCopy (true: not a copy; a held-back overnight option ticked so leaves the journal). Fields left out are kept. Nothing else on an entry can be written: the rest comes from IBKR and the plans.',
    inputSchema: { type: 'object', required: ['id'], additionalProperties: false, properties: {
      id: { type: 'string' }, lesson: { type: ['string', 'null'] }, tags: { type: 'array', items: { type: 'string' } },
      copy: { type: 'boolean' }, from: { type: 'string' }, notCopy: { type: 'boolean' } } },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'put_rule_set',
    title: 'Add, edit or delete a journal rule set',
    description: 'A rule set Stu adopted: date (YYYY-MM-DD), name, note (what changed). Send an existing id to edit it; {id, delete:true} deletes it. Each one starts a period in the journal\'s byRuleSet comparison.',
    inputSchema: { type: 'object', additionalProperties: false, properties: {
      id: { type: 'string' }, date: { type: 'string' }, name: { type: 'string' }, note: { type: 'string' }, delete: { type: 'boolean' } } },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'put_journal_import',
    title: 'Import the Day Trading Journal artifact\'s record (one-off)',
    description: 'The migration: the artifact\'s database as it stands — weeks [{week, trades:[...]}], marks {id: {copy, from, notCopy}}, rules {id: {date, name, note}} — and cutover, the last close date the artifact covers. Entries closed up to the cutover are stored with their own ids; dvcap builds everything after it from the Flex statement. Idempotent. Answers counts and each month\'s net, to check against the page before switching it.',
    inputSchema: { type: 'object', required: ['weeks', 'cutover'], additionalProperties: false, properties: {
      weeks: { type: 'array', maxItems: 200, items: { type: 'object' } }, marks: { type: 'object' }, rules: { type: 'object' }, cutover: { type: 'string' } } },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'put_journal_rebuild',
    title: 'Read a date range from IBKR into the journal',
    description: 'Reads the Flex statement for from..to (YYYY-MM-DD, at most 92 days, ending no later than yesterday), keeps its orders and rebuilds the round trips the console never held. The nightly statement does this for each day by itself; use it to fill a gap. Answers counts only.',
    inputSchema: { type: 'object', required: ['from', 'to'], additionalProperties: false, properties: { from: { type: 'string' }, to: { type: 'string' } } },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
]);
const JOURNAL_ARGS = { get_journal: ['from', 'to', 'kind', 'scope', 'instrument', 'entries'], put_journal_import: ['weeks', 'marks', 'rules', 'cutover'], put_journal_rebuild: ['from', 'to'] };
export function checkBookArgs(name, args) {
  if (JOURNAL_ARGS[name]) {
    const extra = Object.keys(args || {}).filter(k => !JOURNAL_ARGS[name].includes(k));
    if (extra.length) return { error: `unknown argument: ${extra[0]}` };
    const day = (v) => v == null || /^\d{4}-\d{2}-\d{2}$/.test(String(v));
    if (name === 'get_journal') {
      const a = args || {};
      if (!day(a.from) || !day(a.to)) return { error: 'from and to are YYYY-MM-DD' };
      if (a.kind != null && !['day', 'swing', 'hold', 'hedge', 'family'].includes(a.kind)) return { error: 'kind: day, swing, hold, hedge or family' };
      if (a.scope != null && !['all', 'own', 'copy'].includes(a.scope)) return { error: 'scope: all, own or copy' };
      if (a.instrument != null && !['option', 'stock', 'future'].includes(a.instrument)) return { error: 'instrument: option, stock or future' };
      return { args: { from: a.from || null, to: a.to || null, kind: a.kind || null, scope: a.scope || 'all', instrument: a.instrument || null, withEntries: a.entries !== false } };
    }
    if (name === 'put_journal_rebuild' && (!day(args?.from) || !day(args?.to) || !args?.from || !args?.to)) return { error: 'from and to are required, as YYYY-MM-DD' };
    if (name === 'put_journal_import' && (!Array.isArray(args?.weeks) || !day(args?.cutover) || !args?.cutover)) return { error: 'weeks (a list) and cutover (YYYY-MM-DD) are required' };
    return { args: args || {} };
  }
  if (name === 'put_journal_note' || name === 'put_rule_set') {
    if (args != null && (typeof args !== 'object' || Array.isArray(args))) return { error: 'arguments must be an object' };
    return { args: args || {} };
  }
  if (args != null && (typeof args !== 'object' || Array.isArray(args))) return { error: 'arguments must be an object' };
  if (name === 'put_ideas') {
    const v = validateIdeas(args || {});
    return v.error ? { error: v.error } : { args: { ideas: v.ideas } };
  }
  if (name === 'put_desk_rules') {
    const extra = Object.keys(args || {}).filter(k => k !== 'positions' && k !== 'watch');
    if (extra.length) return { error: `unknown argument: ${extra[0]}` };
    const n = normalizeMirror(args || {});
    return n.error ? { error: n.error } : { args: n.mirror };
  }
  if (name === 'put_book_edit') {
    const allowed = ['op', 'id', 'root', 'keep', 'conid', 'legs', 'fields', 'reason', 'ids', 'name'];
    const extra = Object.keys(args || {}).filter(k => !allowed.includes(k));
    if (extra.length) return { error: `unknown argument: ${extra[0]}` };
    if (!['group', 'ungroup', 'note', 'confirm', 'pair', 'unpair'].includes(args?.op)) return { error: 'op: group, ungroup, note, confirm, pair or unpair' };
    return { args: args || {} };
  }
  if (name === 'put_plan') {
    const v = validatePlan(args || {});
    return v.ok ? { args: { ...v.plan, ...(typeof args?.stateOverride === 'string' ? { stateOverride: args.stateOverride } : {}) } } : { error: v.error };
  }
  if (name === 'put_ibkr_positions') {
    const extra = Object.keys(args || {}).filter(k => k !== 'positions' && k !== 'at');
    if (extra.length) return { error: `unknown argument: ${extra[0]}` };
    const at = typeof args?.at === 'string' && !Number.isNaN(Date.parse(args.at)) ? new Date(args.at).toISOString() : new Date().toISOString();
    const n = normaliseSnapshot(args?.positions, { at });
    return n.ok ? { args: n.snapshot } : { error: n.error };
  }
  const extra = Object.keys(args || {});
  if (extra.length) return { error: `unknown argument: ${extra[0]}` };
  return { args: {} };
}

const num = (v) => (v == null || v === '' || !Number.isFinite(+v)) ? null : +v;
const round = (v, dp) => num(v) == null ? null : +(+v).toFixed(dp);
// Prices keep six significant digits, not a fixed number of decimals: a yen futures option trades
// near 0.00005, and four decimals turned its cost and mark into 0 (5 Nov 2026).
const sig = (v) => num(v) == null ? null : +(+v).toPrecision(6);
const isoDay = (s) => (typeof s === 'string' && /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null);

// One snapshot row (api/tradecard.js snapshot: the row + derived + price + pnl) → what leaves.
// Built field by field: a field added to the console's rows later does not reach the connector
// until it is named here.
export function positionView(r) {
  const d = r?.derived || {};
  const legs = legsOf(r);
  const option = legs.length > 0;
  const firstFill = (d.fills || []).map(f => isoDay(f?.date)).filter(Boolean).sort()[0] || null;
  return {
    id: String(r?.id || ''),
    // A share's canonical spelling (a dirham share as <root>.AE, lib/listings.js), whatever the row
    // was stored as, so old and new rows read the same until the next sync rewrites them.
    symbol: option || r?.margined ? String(r?.symbol || '').toUpperCase() : String(canonicalSymbol(r?.symbol || '', { currency: r?.currency, exchange: r?.exchange }) || '').toUpperCase(),
    ...(!option && !r?.margined && /^(DFM|ADX)$/i.test(String(r?.exchange || '')) ? { exchange: String(r.exchange).toUpperCase() } : {}),
    instrument: option ? (legs.length > 1 ? 'option spread' : 'option') : r?.margined ? 'future' : 'stock',
    side: d.side === 'short' ? 'short' : 'long',
    structure: option ? legLabel(legs) : null,
    legs: option ? legs.map(l => ({ right: l.right, strike: num(l.strike), expiry: isoDay(l.expiry), side: l.side, ratio: num(l.ratio) ?? 1 })) : [],
    currency: String(r?.currency || 'USD').toUpperCase(),
    multiplier: num(d.multiplier) ?? num(r?.multiplier) ?? 1,
    qty: round(d.qty, 4),
    avgCost: sig(d.avgCost),
    mark: sig(r?.price),
    markSource: option ? (r?.markSource ?? null) : (num(r?.price) != null ? (r?.markSource === 'close' ? 'close' : 'quote') : null),
    markAsOf: r?.markAsOf ?? null,
    underlying: sig(option ? r?.underlyingPx : r?.price),
    unrealized: num(r?.pnl?.unrealized) == null ? null : Math.round(r.pnl.unrealized),
    unrealizedPct: round(r?.pnl?.unrealizedPct, 2),
    marketValue: num(r?.pnl?.marketValue) == null ? null : Math.round(r.pnl.marketValue),
    opened: firstFill,
    hardDate: isoDay(r?.hardDate),
    levels: (Array.isArray(r?.levels) ? r.levels : []).map(lv => ({
      kind: String(lv?.kind || ''), at: num(lv?.at), to: num(lv?.to), on: lv?.on === 'underlying' ? 'underlying' : 'position',
    })).filter(lv => lv.kind && lv.at != null),
    levelHits: Array.isArray(r?.levelHits) ? r.levelHits.map(String).slice(0, 8) : [],
    // The console's own plan choice, when it has made one (a correction wins over the auto-match).
    ...(r?.planId === null || typeof r?.planId === 'string' ? { planId: r.planId } : {}),
  };
}

// The tool's answer: open positions only (a setup with no fills is not held), sorted by symbol.
// performance: lib/performance.js perfSummary — the book's time-weighted return for the month and the
// year against SPY's total return (2 Dec 2026), for the Position Desk's one-line summary.
// holdingsNews: lib/uaeAnnouncements.js — the last week's DFM/ADX items for the UAE basket (2 Dec 2026),
// for the morning brief's Holdings news block. Private, like everything here.
// BOOK V2 IN SHADOW (lib/bookEngine.js, revamp Phase 1): what the engine built from IBKR's
// statement, its findings, where the old ledger differs, and its own check against IBKR live.
export function book2View(b2, ibkr, asOf) {
  if (!b2?.rows) return null;
  const rows = b2.rows;
  const live = ibkr?.positions ? reconcileBook({ snapshot: ibkr, rows, now: new Date(asOf) }) : null;
  return { at: b2.at, asOf: b2.asOf, summary: b2.summary,
    positions: rows.map(r => ({ id: r.id, symbol: r.symbol, origin: r.origin, side: r.side, qty: r.derived?.qty ?? null,
      structure: Array.isArray(r.legs) && r.legs.length ? legLabel(r.legs) : null })),
    findings: (b2.findings || []).map(f => ({ kind: f.kind, id: f.id ?? null, note: f.note })),
    oldBookDiffers: (b2.oldBook || []).map(d => ({ contract: d.label, oldBook: d.old, ibkr: d.ibkr })),
    ...(live ? (() => {
      // Cash equivalents (USFR, IB01, bills) are the cash line in v2, not positions: not a difference.
      const cash = live.diffs.filter(isCashDiff);
      const diffs = live.diffs.filter(d => !cash.includes(d));
      return { recon: { at: live.at, ok: diffs.every(d => d.today), diffs: diffs.map(reconDiffView), ...(cash.length ? { cashEquivalents: cash.map(d => d.contract || String(d.key || '').slice(2).split('|')[0]) } : {}) } };
    })() : {}) };
}
export function bookView(rows = [], { asOf = new Date().toISOString(), sameDay = null, checks = null, performance = null, holdingsNews = null, ibkr = null, plans = null, book2 = null } = {}) {
  const open = (Array.isArray(rows) ? rows : []).filter(r => r?.derived?.status === 'open' && num(r?.derived?.qty) > 0);
  let positions = open.map(positionView).sort((a, b) => a.symbol.localeCompare(b.symbol) || a.id.localeCompare(b.id));
  const today = attachToday(positions, sameDay, asOf);
  // IBKR LIVE BESIDE THE BOOK (3 Dec 2026): per position what IBKR holds of it, and the book's own
  // contract-by-contract check against the last snapshot (lib/bookRecon.js). A difference today's
  // fills account for is labelled as such, not as missing (15 Dec 2026).
  const recon = ibkr?.positions ? reconcileBook({ snapshot: ibkr, rows, now: new Date(asOf), todayNets: todayNets(sameDay, asOf) }) : null;
  if (recon) positions = ibkrForPositions(positions, recon, ibkr);
  // Each position's plan (lib/plans.js): the console's choice, else the filled plan it holds.
  if (plans && Object.keys(plans).length) positions = positions.map(p => { const pl = planForPosition(p, plans, positionKeys); return pl ? { ...p, plan: planView(pl) } : p; });
  return { asOf, count: positions.length, positions,
           // Cash equivalents (USFR, bills) are the cash book's since Book v2 went live: listed apart,
           // not as a difference.
           ...(recon ? (() => {
             const cash = recon.diffs.filter(isCashDiff), diffs = recon.diffs.filter(d => !isCashDiff(d));
             const only = ibkrOnly(recon, ibkr).filter(o => !isCashEquivalent({ symbol: o.symbol }));
             return { recon: { at: recon.at, ok: diffs.every(d => d.today), stale: recon.stale, ...(recon.pendingToday ? { pendingToday: recon.pendingToday } : {}), diffs: diffs.map(reconDiffView),
               ...(cash.length ? { cashEquivalents: cash.map(d => d.contract || String(d.key || '').slice(2).split('|')[0]) } : {}) }, ibkrOnly: only };
           })() : {}),
           ...(today ? { sameDay: today } : {}),
           ...(checks ? { deskChecks: checks } : {}),
           ...(performance ? { performance } : {}),
           ...(Array.isArray(holdingsNews) ? { holdingsNews } : {}),
           ...(book2 ? (() => { const v = book2View(book2, ibkr, asOf); return v ? { book2: v } : {}; })() : {}),
           note: 'Marks: options from Cboe delayed quotes (live) or IBKR\'s close mark (close); shares and futures from the dashboard quote feed. A null mark means none was available.'
             + (today ? ' `today` on a position and sameDay.unbooked are fills from IBKR\'s same-day report the book does not hold yet: unconfirmed until tomorrow\'s statement. On a position, today.change is the change in its quantity (bought/sold count that position\'s held-long leg, or the held-short leg when it has none): book qty + today.change is the position now.' : '') };
}

// TODAY'S FILLS beside the book (lib/sameDayFills.js todayNet). Only today's New York date counts:
// yesterday's summary is what the book already took in this morning. Each contract is matched to
// at most one position, by option leg or by symbol; the rest is `unbooked`.
const nyDate = (iso) => { try { return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(iso)); } catch { return null; } };
// A share's key either side: the root without its listing suffix, numeric codes without their
// padding (the report says 981, the book 0981.HK; the report says ABCD, the book ABCD.AE).
const shareKey = (s) => { const b = String(s || '').toUpperCase().split('.')[0]; return /^\d+$/.test(b) ? String(Number(b)) : b; };
const itemKey = (i) => (String(i.key).includes('|') ? i.key : shareKey(i.key));
// A same-day item's contract in the IBKR comparison's terms (lib/ibkrPositions.js contractKeyOf).
export const todayContractKey = (i) => contractKeyOf(i.instrument === 'option'
  ? { kind: 'option', symbol: i.root, right: i.right, strike: i.strike, expiry: i.expiry }
  : { kind: i.instrument === 'future' ? 'future' : 'stock', symbol: i.root, currency: i.currency || 'USD' });
const sameDayIsToday = (sameDay, asOf) => !!sameDay && Array.isArray(sameDay.items) && sameDay.date === nyDate(asOf);
// Today's signed net per contract, for the IBKR comparison. Null when the summary is not today's.
export function todayNets(sameDay, asOf) {
  if (!sameDayIsToday(sameDay, asOf)) return null;
  const m = new Map();
  for (const i of sameDay.items) { const k = todayContractKey(i); m.set(k, +((m.get(k) || 0) + (Number(i.net) || 0)).toFixed(4)); }
  return m;
}
export const reconDiffView = (d) => ({ contract: d.contract, ibkr: d.ibkr, dvcap: d.dvcap, note: d.note, ...(d.today ? { today: true } : {}) });
export function attachToday(positions, sameDay, asOf) {
  if (!sameDayIsToday(sameDay, asOf)) return null;
  const left = new Map(sameDay.items.map(i => [itemKey(i), i]));
  for (const p of positions) {
    const legs = p.legs.length ? p.legs.map(l => ({ side: l.side, key: legKeyOf({ root: p.symbol, right: l.right, strike: l.strike, expiry: l.expiry }) }))
                               : [{ side: p.side, key: shareKey(p.symbol) }];
    const hits = legs.map(l => ({ ...l, item: left.get(l.key) })).filter(l => l.item);
    if (!hits.length) continue;
    hits.forEach(h => left.delete(h.key));
    // A spread's legs trade together, so one leg tells the spread's story: a leg HELD long grows the
    // position when bought (debit or credit spread alike); a leg held short grows it when sold.
    const lead = hits.find(h => h.side === 'long') || hits[0];
    const change = lead.side === 'short' ? -lead.item.net : lead.item.net;
    p.today = { bought: lead.item.bought, sold: lead.item.sold, change: +change.toFixed(4), contracts: hits.length };
  }
  // Legs of one order (a combo) share a tag; `combo` names it on each, so the legs read as one trade.
  const seen = new Map();
  for (const i of left.values()) for (const t of (i.orders || [])) seen.set(t, (seen.get(t) || 0) + 1);
  const unbooked = [...left.values()].map(i => {
    const opt = i.instrument === 'option';
    const combo = (i.orders || []).find(t => seen.get(t) > 1) || null;
    return { symbol: i.root, instrument: i.instrument,
      contract: opt ? `${i.expiry} ${i.strike}${i.right}` : i.symbol,
      ...(opt ? { expiry: i.expiry, strike: i.strike, right: i.right } : {}),
      key: todayContractKey(i),
      bought: i.bought, sold: i.sold, net: i.net,
      ...(combo ? { combo, comboLegs: seen.get(combo) } : {}) };
  });
  return { asOf: sameDay.at, unbooked };
}

// JSON-RPC over the shared plumbing (lib/gammaMcp.js handleRpc) with this connector's tools.
// `snapshot()` resolves to the rows bookView reads.
// `extras()` resolves to { sameDay, checks } (both optional); `putRules(mirror)` stores the Desk's
// rules and resolves to { ok, count }.
export function bookRpc(msg, { snapshot, extras = async () => ({}), putRules = null, putIbkr = null, putPlan = null, journal = null, editBook = null, putIdeas = null, now = () => new Date() }) {
  const callTool = async (name, args) => {
    // THE TRADING IDEAS CARDS, copied for the Pipeline (lib/ideas.js).
    if (name === 'put_ideas') {
      if (!putIdeas) return toolError('idea store unavailable');
      try {
        const r = await putIdeas(args);
        return r?.ok ? toolOk({ ok: true, cards: args.ideas.length, at: r.at }) : toolError('idea store unavailable');
      } catch { return toolError('idea store unavailable'); }
    }
    // BOOK V2 EDITS (lib/bookEdits.js): group, ungroup, note, confirm.
    if (name === 'put_book_edit') {
      if (!editBook) return toolError('book edits unavailable');
      try {
        const r = await editBook(args);
        return r?.ok ? toolOk(r) : toolError(r?.why || 'book edits unavailable');
      } catch { return toolError('book edits unavailable'); }
    }
    // THE TRADE JOURNAL (lib/journalBook.js). `journal` carries read, putNote, putRuleSet, importArtifact
    // and rebuild; each answers {ok, ...} or {ok:false, why}.
    const J = { get_journal: 'read', put_journal_note: 'putNote', put_rule_set: 'putRuleSet', put_journal_import: 'importArtifact', put_journal_rebuild: 'rebuild' };
    if (J[name]) {
      const fn = journal?.[J[name]];
      if (!fn) return toolError('journal unavailable');
      try {
        const r = await fn(args);
        if (!r?.ok) return toolError(r?.why || 'journal unavailable');
        const { ok: _ok, ...rest } = r;
        return toolOk({ ok: true, ...rest });
      } catch { return toolError('journal unavailable'); }
    }
    if (name === 'put_plan') {
      if (!putPlan) return toolError('plan store unavailable');
      try {
        const r = await putPlan(args);
        return r?.ok ? toolOk({ ok: true, id: r.plan.id, state: r.plan.state, edited: !!r.plan.manual, contracts: r.contracts }) : toolError(r?.why || 'plan store unavailable');
      } catch { return toolError('plan store unavailable'); }
    }
    if (name === 'put_ibkr_positions') {
      if (!putIbkr) return toolError('snapshot store unavailable');
      try {
        const [rows, more] = await Promise.all([snapshot(), extras().catch(() => ({}))]);
        const r = await putIbkr(args);
        if (!r?.ok) return toolError(r?.why || 'snapshot store unavailable');
        const at = now();
        const recon = reconcileBook({ snapshot: args, rows, now: at, todayNets: todayNets(more?.sameDay ?? null, at.toISOString()) });
        return toolOk({ ok: true, stored: args.positions.length, skipped: args.skipped, at: args.at,
          recon: { ok: recon.ok, compared: recon.compared, ...(recon.pendingToday ? { pendingToday: recon.pendingToday } : {}), diffs: recon.diffs.map(reconDiffView) },
          ...(r.extra || {}) });
      } catch { return toolError('snapshot store unavailable'); }
    }
    if (name === 'put_desk_rules') {
      if (!putRules) return toolError('rule store unavailable');
      try {
        // A position sent without its dvcapId is linked by ticker where one open position matches
        // (lib/deskRules.js linkDeskPositions); the answer says which, so the Desk can store the id.
        let mirror = args, link = { linked: [], unlinked: [] };
        if (args.positions.some(p => !p.dvcapId)) {
          try { link = linkDeskPositions(args, bookView(await snapshot()).positions); mirror = link.mirror; } catch { /* stored as sent */ }
        }
        const r = await putRules(mirror);
        return r?.ok ? toolOk({ ok: true, positions: mirror.positions.length, rules: mirror.positions.reduce((n, p) => n + p.rules.length, 0), watch: (mirror.watch || []).length, checkedAt: '16:20 New York, US trading days',
          ...(link.linked.length ? { linked: link.linked } : {}), ...(link.unlinked.length ? { unlinked: link.unlinked } : {}) }) : toolError('rule store unavailable');
      } catch { return toolError('rule store unavailable'); }
    }
    if (name !== 'get_positions') return toolError(`unknown tool: ${name}`);
    try {
      const [rows, more, closed] = await Promise.all([snapshot(), extras().catch(() => ({})), journal?.closedToday ? journal.closedToday().catch(() => null) : null]);
      const view = bookView(rows, { asOf: now().toISOString(), sameDay: more?.sameDay ?? null, checks: more?.checks ?? null, performance: more?.performance ?? null, holdingsNews: more?.holdingsNews ?? null, ibkr: more?.ibkr ?? null, plans: more?.plans ?? null, book2: more?.book2 ?? null });
      // Positions closed today, with their journal entry (journalId: deep-link the journal page to it).
      // The Desk's rules as dvcap holds them (dvcap is their home since Book redesign B3): the Desk
      // task writes them back onto the Desk page.
      const withRules = more?.deskRules ? { ...view, deskRules: more.deskRules } : view;
      return toolOk(Array.isArray(closed) ? { ...withRules, closedToday: closed } : withRules);
    } catch { return toolError('book unavailable'); }
  };
  return handleRpc(msg, { callTool, tools: BOOK_TOOLS, check: checkBookArgs, info: BOOK_SERVER_INFO, instructions: BOOK_INSTRUCTIONS });
}
