// api/tradecard.js — keep one Discord message in sync with the trade console.
//
// The channel holds ONE card that is rewritten as trades move, plus alerts when something actually
// happens. That shape is why this is a webhook and not a bot (see lib/discord.js) and why the
// card's message id lives in Redis: without it there is nothing to edit and every refresh would
// post a new message, which is precisely the noise the design is avoiding.
//
// TWO CALLERS, one path:
//   • a console save (api/manual-entry) → refresh(), so the card is current the moment you record
//   • a scheduled GET → refresh(), for P&L that moves while you do nothing, plus the alert sweep
//
// PRIVACY. Nothing in this file formats a number. Everything the channel sees is built by
// lib/tradecard.js from a whitelisted projection of a row, so a size or a dollar figure cannot
// reach Discord even by accident. See the header of that file.

import { IDEAS_KEY } from '../lib/ideas.js';
import { BOOK2_SHADOW_KEY } from '../lib/bookEngine.js';
import { performanceSummary } from '../lib/performanceStore.js';
import { holdingsNews } from '../lib/uaeAnnouncements.js';
import { normalizeRows } from '../lib/rowRepairs.js';
import { entrylessCards } from '../lib/optionLedger.js';
import { kvGetJson, kvSetJson, kvSetJsonEx, kvConfigured, kvSetNxEx, kvDel, kvIncrEx, CONSOLE_KEY, OPTION_MARKS_KEY, FLEX_NOTE_KEY, WALLET_SNAPSHOT_KEY, WALLET_PROVENANCE_KEY, WALLET_PENDING_KEY } from '../lib/kv.js';
import { contractsByRoot, markOf } from '../lib/instruments.js';
import { fetchCboeGreeks } from '../lib/cboe.js';
import { derivePosition, positionPnl, levelHits, levelHit, distancePct, applyRolls } from '../lib/positions.js';
import { sendAlert, ruleList, logView, channelView, webhookFor, ALERT_LOG_KEY, SOURCES } from '../lib/alerts.js';
import { buildCard, buildClosedCard, buildAlert, diffRows, showsOnCard, isStaleEvent, isOptionTrade } from '../lib/tradecard.js';
import { upsertCard, post, remove, send, webhookFromEnv, walletWebhookFromEnv, ideasWebhookFromEnv, eventsWebhookFromEnv, daytradeWebhookFromEnv, postWithFiles, editWithFiles, webhookInfo, mentionFromEnv, ideasMentionFromEnv, alertTtlMin, CARD_KEY, IDEAS_CARD_KEY, privateWebhookFromEnv, disclosuresWebhookFromEnv } from '../lib/discord.js';
import { parseUpsert, eventPayload, cardHash, roleFromEnv, EVENTS_CARD_KEY, jumpLink, noticePayload } from '../lib/eventcard.js';
import { authorised as gate, refusalReason, hasIdeasToken, hasCronSecret, refuse, IDEAS_TOKEN_HEADER } from '../lib/apiauth.js';
import { reconcileIdeas, parseAlerts, alertPayload } from '../lib/ideacard.js';
import { checkpointPing } from '../lib/checkpointPing.js';
import { IBKR_POSITIONS_KEY, IBKR_PREV_KEY, snapshotDelta, snapshotContracts, bookContracts } from '../lib/ibkrPositions.js';
import { PLANS_KEY, matchPlans, planContracts, planDeskPositions } from '../lib/plans.js';
import { storePlan } from '../lib/planStore.js';
import { readTradeJournal, putNote as putJournalNote, putRuleSet as putJournalRuleSet, importArtifact as importJournal, backfillFromFlex, closedTodayIds as journalClosedToday, recordRuleHits, rememberDeskPlans } from '../lib/journalBook.js';
import { fetchStatement, flexEnv, isoDate as flexIsoDate } from '../lib/flex.js';
import { parseTrades as parseFlexTrades } from '../lib/flexTrades.js';
import { editBook2 } from '../lib/bookEdits.js';
import { bookRpc, bookView, bookTokenMatches, bookRateBucket, ipHashOf, bookSecretReport, bookRequestShape, BOOK_RATE_PER_MIN, BOOK_LOG_KEY } from '../lib/bookMcp.js';
import { signalBoardPayload } from '../lib/signalBoardFeed.js';
import { mergeDeskPush, deskRulesView } from '../lib/deskRuleEdits.js';
import { DESK_RULES_KEY, DESK_CHECKS_KEY, runChecks, newHits, deskAlertCard, checksView, periodEnds, isRatioSymbol, quoteRatio, closedTodayIds } from '../lib/deskRules.js';
import { TC_TODAY_KEY } from '../lib/sameDayFills.js';
import { tvDaily } from '../lib/tradingview.js';
import { tvFutureSymbol } from '../lib/futuresQuote.js';
import { statementMark } from '../lib/listings.js';
import { buildInboxPing, buildPingFailure, inboxPingPayload, inboxPingRateKey, INBOX_PING_LAST_KEY, INBOX_PING_DEDUPE_S, INBOX_PING_RATE_PER_HOUR, INBOX_FAIL_KEY, INBOX_FAIL_DEDUPE_S } from '../lib/inboxPing.js';
import { runCongress, runInsiderScan, runInsiderRoundup, watchSet, ideaTickers, IDEAS_TICKERS_KEY, DISCLOSURES_EXTRA_KEY } from '../lib/disclosures.js';
import { runSenate, runOge, runOgeAnnual } from '../lib/officials.js';
import { secUserAgent } from '../lib/secDes.js';
import HOLIDAYS from '../data/holidays.json' with { type: 'json' };
import { fetchWallets } from '../lib/wallet.js';
import { fetchSpotContext, fetchHyperliquid, fetchHlAccount, fetchHlSpot, fetchHlOrders, fetchWeekChanges } from '../lib/hyperliquid.js';
import { diffHoldings, walletPublicView, buildWalletCard, mergePending, perpPublicView, publishable, inheritProvenance, rememberProvenance, applyMemory, publishReport, pinsFromMemory, symbolKey, carryUnanswered } from '../lib/walletcard.js';

// A row's symbol is what you call it; the quote feed may call it something else. Mirrors the tab's
// own resolution — Yahoo has no MNQ, and its MGC is an unrelated stock.
const FUTURES_ROOTS = new Set(['MGC', 'MNQ', 'MES', 'MYM', 'M2K', 'MCL', 'SIL', 'GC', 'NQ', 'ES', 'CL', 'SI', 'HG', 'ZN', 'ZB']);
const quoteSym = (r) => {
  const explicit = String(r?.quoteSymbol || '').trim();
  if (explicit) return explicit;
  const sym = String(r?.symbol || '').trim();
  // A future Yahoo does not list is quoted on its exact TradingView contract (lib/futuresQuote.js).
  const tv = r?.margined ? tvFutureSymbol(sym, r?.expiry || r?.contractMonth || null) : null;
  if (tv) return tv;
  return (r?.margined || FUTURES_ROOTS.has(sym.toUpperCase())) && !sym.includes('=') && !sym.includes('.')
    ? `${sym.toUpperCase()}=F` : sym;
};

// Quotes come from the same passthrough the tab uses, so the card and the tab cannot disagree
// about a price. A missing quote leaves a row's percentage null rather than stale.
// /api/prices takes `tickers`, not `symbols`, and answers with the quote map at the TOP level
// rather than under a `prices` key. Getting either wrong fails the way it did on the first live
// run: a 400, an empty map, every price "—" and every return 0.00%, with nothing saying so. The
// timeout is generous because that endpoint deliberately paces its upstream calls 120ms apart.
async function quotesFor(symbols, origin) {
  if (!symbols.length) return {};
  try {
    const r = await fetch(`${origin}/api/prices?tickers=${encodeURIComponent(symbols.join(','))}`,
      { signal: AbortSignal.timeout(20000) });
    if (!r.ok) { console.error('tradecard: /api/prices returned', r.status); return {}; }
    const j = await r.json();
    return (j && typeof j === 'object' && !j.error) ? j : {};
  } catch (e) { console.error('tradecard: price fetch failed', e?.message || e); return {}; }
}

// Console rows → the shape lib/tradecard.js expects. Note `levelHits`: a level's alert lives in the
// console as a level plus a price, and the card needs it as a stable STRING so the same hit is not
// announced twice on every refresh.
export async function snapshot(origin) {
  const stored = await kvGetJson(CONSOLE_KEY);
  // Read as the console reads it (lib/rowRepairs.js): one id per card, credit combos as short cards.
  const rows = normalizeRows(Array.isArray(stored?.rows) ? stored.rows : []).rows;
  const live = rows.filter(r => derivePosition(r.fills || [], { multiplier: r.multiplier, side: r.side }).status !== 'closed');
  // ── OPTION MARKS ── An option row's symbol is its UNDERLYING, so the quote above prices the
  // underlying, not the contract. The contract comes from CBOE's delayed feed (the one the console's
  // greeks use), one request per root; what CBOE does not list — an option on a future — from
  // IBKR's own close mark, kept by the daily statement sync. Neither: no mark, and the line says so.
  const optRows = live.filter(isOptionTrade);
  const [prices, cboe, close, flexNote] = await Promise.all([
    quotesFor([...new Set(live.map(quoteSym).filter(Boolean))], origin),
    optionGreeks(optRows),
    optRows.length ? kvGetJson(OPTION_MARKS_KEY).catch(() => null) : null,
    // IBKR's close for a share the quote feed does not price — the Abu Dhabi (ADX) listings, which
    // Yahoo does not carry. The console already values them this way (lib/listings.js statementMark).
    kvGetJson(FLEX_NOTE_KEY).catch(() => null),
  ]);
  // applyRolls BEFORE the P&L: a rolled contract's entry is back-adjusted through the legs behind
  // it, so a percentage computed first would be the contract's rather than the trade's.
  return applyRolls(rows.map(r => ({ ...r, derived: derivePosition(r.fills || [], { multiplier: r.multiplier, side: r.side }) })))
    .map(r => {
      const quoted = prices?.[quoteSym(r)]?.price ?? null;
      if (!isOptionTrade(r) || r.derived.status === 'closed') {
        // No quote: the last statement's close, dated, so it is never read as live.
        const sm = quoted == null && r.derived.status !== 'closed' ? statementMark(r, flexNote, { derivative: isOptionTrade(r) }) : null;
        const px = quoted ?? sm?.price ?? null;
        const hits = levelHits([r], () => px)
          .map(h => `${h.level.kind} ${h.level.at}${h.level.to ? `–${h.level.to}` : ''} reached`);
        return { ...r, price: px, ...(sm ? { markSource: 'close', markAsOf: sm.asOf } : {}), pnl: positionPnl(r.derived, px), levelHits: hits,
                 levelStates: r.derived.status === 'closed' ? [] : levelStatesOf(r, () => px) };
      }
      // A typed mark or the last fill is NOT a price for the card — a spread marked at its own
      // entry is a P&L of zero that reads as flat. Live or IBKR's close, or nothing.
      const m = markOf(r, { greeks: cboe, close });
      const price = m.source === 'live' || m.source === 'close' ? m.value : null;
      const hits = levelHits([r], (_p, lv) => (lv?.on === 'underlying' ? quoted : price))
        .map(h => `${h.level.kind} ${h.level.on === 'underlying' ? `${r.symbol} ` : ''}${h.level.at}${h.level.to ? `–${h.level.to}` : ''} reached`);
      return { ...r, price, underlyingPx: quoted, markSource: price == null ? null : m.source, markAsOf: m.asOf || null,
               pnl: positionPnl(r.derived, price), levelHits: hits, levelStates: levelStatesOf(r, (lv) => (lv?.on === 'underlying' ? quoted : price)) };
    });
}

// Every level on a card with its live state, for the Rules & Alerts page and for naming the rule an
// alert came from (lib/alerts.js). `label` is the same text a hit announces ("stop 50 reached"), so a
// hit can be traced back to its level.
function levelStatesOf(r, priceFor) {
  const side = r?.derived?.side === 'short' ? 'short' : (r?.side || 'long');
  return (r.levels || []).map(lv => {
    const price = priceFor(lv);
    const p = Number.isFinite(Number(price)) && price != null ? Number(price) : null;
    const label = `${lv.kind} ${isOptionTrade(r) && lv.on === 'underlying' ? `${r.symbol} ` : ''}${lv.at}${lv.to ? `–${lv.to}` : ''} reached`;
    return { ruleId: `console:${r.id}:${lv.id || label}`, id: lv.id ?? null, kind: lv.kind, at: lv.at, to: lv.to ?? null, on: lv.on ?? null,
             price: p, hit: p != null && levelHit(lv, p, side), distPct: p == null ? null : distancePct(lv, p), label };
  });
}

// Published marks for the contracts the open option rows hold, keyed as lib/instruments.js keys
// them. Only contract identifiers go out; a root CBOE does not list just comes back empty.
async function optionGreeks(optRows) {
  const want = contractsByRoot(optRows);
  if (!want.size) return {};
  const got = await Promise.all([...want].map(([root, keys]) => fetchCboeGreeks(root, keys, { timeoutMs: 8000 })));
  return Object.assign({}, ...got.filter(g => g.ok).map(g => g.greeks));
}

export async function refresh(origin, { now = Date.now() } = {}) {
  const webhook = webhookFromEnv();
  if (!webhook) return { skipped: 'DISCORD_TRADES_WEBHOOK is unset or not a Discord webhook URL' };
  if (!kvConfigured()) return { skipped: 'Redis is not configured — there is nowhere to keep the card id' };

  const rows = await snapshot(origin);
  // One rule for both cards: cash parked in a bill fund, and options, which this book treats as
  // trades rather than holds.
  const live = rows.filter(r => r.derived.status !== 'closed' && showsOnCard(r));
  const state = (await kvGetJson(CARD_KEY)) || {};

  // Announce first, so an event is not lost if the card edit fails.
  // The same exclusion the card uses. Filtering only the card meant USFR was kept off the list and
  // still announced itself as a new trade, which is the one place cash had nothing to say at all.
  // Legs are excluded here too: a roll would otherwise fire "🏁 Closed — MGC" on a position that
  // is still open, which is the exact misreading the chaining exists to remove.
  const announceable = rows.filter(r => !r.derived.rolledInto && showsOnCard(r));
  const shape = (r) => ({ id: r.id, derived: { status: r.derived.status }, levelHits: r.levelHits });

  // COLD START. With no stored snapshot every existing position looks new, so the first run
  // announced the entire book — nine notifications for trades that were weeks old. A first run
  // seeds the state silently; a channel's history should begin with the card, not with a backlog.
  const firstRun = !state.rows;
  // THE DAY OPTIONS JOINED THE CARD (6 Oct) every option already held would look newly opened.
  // The first run that sees them takes them in silently, exactly as a cold start does.
  const optionsJoining = !state.optionsOn;
  const isOptId = (id) => isOptionTrade(rows.find(r => r.id === id));
  const events = firstRun ? [] : diffRows(state.rows, announceable.map(shape)).filter(ev => !(optionsJoining && isOptId(ev.row.id)));
  const mention = mentionFromEnv();
  const ttl = alertTtlMin();
  const pending = Array.isArray(state.alerts) ? [...state.alerts] : [];
  const alertKv = { get: kvGetJson, set: kvSetJson };
  for (const ev of events) {
    const row = rows.find(r => r.id === ev.row.id);
    if (!row || isStaleEvent(ev, row, now)) continue;
    // Through the one alert module (lib/alerts.js): same channel, now logged against its rule.
    const ruleId = ev.kind === 'level'
      ? ((row.levelStates || []).find(s => s.label === ev.level)?.ruleId || `console:${row.id}:${ev.level}`)
      : `console:${row.id}:${ev.kind}`;
    const { messageId: id } = await sendAlert({ source: 'console', payload: buildAlert({ ...ev, row }, { mentionId: mention }),
      items: [{ ruleId, title: ev.kind === 'level' ? ev.level : ev.kind === 'opened' ? 'trade opened' : 'trade closed', symbol: row.symbol, state: ev.kind === 'level' ? 'hit' : ev.kind }] },
      { deliver: post, kv: alertKv, webhook, now: new Date(now) });
    if (id && ttl > 0) pending.push({ id, expires: now + ttl * 60000 });
  }

  // Sweep expired alerts. With no TTL configured this list stays empty and nothing is ever deleted.
  const kept = [];
  for (const a of pending) {
    if (a.expires > now) { kept.push(a); continue; }
    if (!(await remove(webhook, a.id))) kept.push(a);   // keep it and retry next time
  }

  const card = buildCard(live, { updatedAt: new Date(now).toISOString() });
  const { id, created, failed } = await upsertCard(webhook, state.messageId, card);

  // A SECOND message for the closed book, edited in place like the first. Two messages rather than
  // two sections because they answer different questions and are read at different times — and
  // because one embed carrying both would hit Discord's 6000-character ceiling far sooner.
  // A rolled-out contract is not a closed trade — it was replaced, and its P&L now lives inside the
  // position that replaced it. Left here it would post as a completed winner that no longer exists.
  // A trade carried over from the old sheet (tag broker-fills) is history, not news: it stays off
  // the public card, which would otherwise fill with months-old exits the moment it was imported.
  // A card with an exit and no entry (lib/optionLedger.js entrylessCards) has no P&L to post; the
  // statement banner names it until it is fixed.
  const noEntry = new Set(entrylessCards(rows).map(c => c.id));
  const closedRows = rows.filter(r => r.derived.status === 'closed' && !r.derived.rolledInto && showsOnCard(r) && !(r.tags || []).includes('broker-fills') && !noEntry.has(r.id));
  // `related`: every row, so a trade split leg by leg waits off the card until its last piece is
  // closed and then posts once (lib/tradecard.js splitRootOf).
  const closed = buildClosedCard(closedRows, { updatedAt: new Date(now).toISOString(), related: rows });
  const c = closedRows.length ? await upsertCard(webhook, state.closedMessageId, closed) : { id: state.closedMessageId };

  await kvSetJson(CARD_KEY, {
    messageId: id ?? state.messageId ?? null,
    closedMessageId: c.id ?? state.closedMessageId ?? null,
    alerts: kept,
    // Only what diffRows needs, so the stored snapshot cannot become a second copy of the book.
    rows: announceable.map(shape),
    optionsOn: true,
    updatedAt: new Date(now).toISOString(),
  });

  return { posted: events.length, seeded: firstRun, cardCreated: created, cardFailed: !!failed, closed: closedRows.length,
           open: live.length, priced: live.filter(r => r.price != null).length, sweptAlerts: pending.length - kept.length };
}

// OPTIONAL SHARED SECRET. Without one this endpoint is reachable by anyone who knows the URL, and
// while a repeated call posts nothing — alerts only fire on a diff, and the diff is stored — it can
// still be used to make the card churn. Set TRADECARD_SECRET and the scheduler must present it.
// Left unset it stays open, so the thing works before anyone has thought about hardening it.
// FAILS CLOSED. This read `if (!want) return true` — no secret configured, everyone welcome —
// and TRADECARD_SECRET was not set in production, so the endpoint was open to anyone. It does not
// merely read: it rebuilds the Discord card and POSTS it. A dashboard session is accepted so the
// browser path keeps working; the cron must present the key.
const authorised = (req) => gate(req);   // async — the caller must await it

// ── THE WALLET CARD, IN A DIFFERENT CHANNEL ──────────────────────────────────
// Lives in this route rather than its own because the deployment is at 12 of 12 serverless
// functions; scripts/check-function-count.mjs says so in those words, and merging beats deleting
// something else. Reached as ?card=wallet.
//
// RE-SENT, NEVER EDITED. The trades card edits one message in place because a swing book that
// re-posts all day is noise. This one fires only when the composition actually changed, so a fresh
// message is both simpler and the better behaviour — it surfaces in the channel exactly when
// something happened and never otherwise.
//
// The channel is PUBLIC. lib/walletcard.js publishes prices and composition and no size of any
// kind; the snapshot below keeps quantities, which is why it lives in Redis and not in a card.
// `post` false  — the half-hourly DETECTION run. Diffs, buffers whatever changed, stays silent.
// `post` true   — the once-a-day run. Detects first (so a swap minutes before the hour is not held
//                 over), then publishes the day and drains the buffer.
//
// WHY DETECTION AND PUBLICATION ARE SPLIT. Posting within half an hour of a trade puts the trade in
// a half-hour window, and on a quiet chain the swaps of one obscure token in half an hour may number
// in the single digits — the post time is itself the filter. Batching to a fixed hour widens that
// window to a day. Detection still runs every half hour because a position opened and closed between
// two daily posts would otherwise never have existed: the snapshot either side of it is identical.
//
// AND WHY IT POSTS EVEN ON A QUIET WEEK. A card that appears only when something happened makes its
// own presence the signal. A card every Sunday at the same hour says nothing by existing.
// PUBLISHING IS OPPORTUNISTIC, NOT BOUND TO ONE CRON FIRING.
//
// It used to publish only when GitHub reported the schedule as '0 22 * * *'. GitHub's scheduler
// does not honour that reliably: on 2026-09-08 the workflow was scheduled for ~36 detect runs and
// one publish, and got five runs — 00:37, 11:00, 15:15, 18:55, 21:45 — all of them detect. The 22:00
// entry was dropped outright, and the card has never published on its own schedule. Every post so
// far was a manual dispatch.
//
// So the hour decides, not which cron woke us: at or after PUBLISH_HOUR_UTC, if today's card has
// not gone out, this run sends it. Any surviving run in the evening carries the day, and the
// once-a-day guarantee comes from a recorded date rather than from a timer nobody controls.
// WEEKLY SINCE 8 DEC 2026 (Stu): Sundays only. Detection still runs hourly and buffers every buy and
// sell until the post, so the Sunday card carries the whole week; the % beside each token is its
// 7-day move (lib/hyperliquid.js fetchWeekChanges).
export const PUBLISH_HOUR_UTC = 22;
export const PUBLISH_DAY_UTC = 0; // Sunday
export const utcDate = (d = new Date()) => d.toISOString().slice(0, 10);

// Exported so the rule is testable without a network or a Redis. Forced posts always go; otherwise
// it must be the publish day, the hour must have come, and today's card must not already have gone out.
export function shouldPublish({ forced = false, clock = new Date(), lastPosted = null,
                                hour = PUBLISH_HOUR_UTC, day = PUBLISH_DAY_UTC } = {}) {
  if (forced) return true;
  return clock.getUTCDay() === day && clock.getUTCHours() >= hour && lastPosted !== utcDate(clock);
}

export async function refreshWallet({ post = false, clock = new Date() } = {}) {
  const hook = walletWebhookFromEnv();
  if (!hook) return { ok: false, skipped: 'DISCORD_WALLET_WEBHOOK is not set' };
  if (!kvConfigured()) return { ok: false, skipped: 'no Redis — nothing to compare against' };

  // The provenance memory is read FIRST now, because it does two jobs: it answers for rows the
  // chain would not confirm today (below), and it names contracts the wallet read must reach even
  // when discovery stops short (lib/wallet.js, "what was chosen is always read").
  const [spotCtx, hlMarkets, memRec] = await Promise.all([fetchSpotContext(), fetchHyperliquid(),
    kvGetJson(WALLET_PROVENANCE_KEY).then(v => v || { memory: {} })]);
  const pinned = pinsFromMemory(memRec.memory || {});
  const [w, hlSpot, hlAcct] = await Promise.all([
    fetchWallets({ spotMeta: spotCtx.meta, spotPrices: spotCtx.prices, markets: hlMarkets.markets, pinned }),
    fetchHlSpot({ context: spotCtx }),
    fetchHlAccount(),
  ]);
  if (!w.ok) return { ok: false, skipped: 'no chain answered' };

  // Flattened across chains, because the same token on two chains is two holdings. Hyperliquid's
  // SPOT ledger joins as one more chain: it is a balance like any other, and diffing it the same
  // way means a spot buy there is announced like a spot buy anywhere else. The EVM side is already
  // covered separately as HyperEVM — different venue, different balances, so both belong.
  let now = w.chains.filter(c => c.ok).flatMap(c =>
    // `thin` rides along: a price from a market with no volume in it is not the same fact as a
    // price from a real one, and the card was publishing both with identical authority.
    // …and so do the three facts lib/walletcard.js `publishable` reads: whether the contract is
    // vouched for, whether the price is a pool's, and whether the wallet swapped for it. Without
    // them an airdropped lookalike is a holding and its arrival is a buy (2026-09-21, PONS).
    c.rows.map(r => ({ coin: r.coin, chain: c.chain, total: r.total, price: r.price, thin: !!r.thin,
                       verified: !!r.verified, viaPool: !!r.viaPool, acquired: r.acquired ?? null, native: !!r.native,
                       // The contract, so tomorrow's read can tell this token from one wearing its name.
                       address: r.address ?? null,
                       // The venue market that priced it, for the 7-day change on the weekly card.
                       priceSrc: r.priceSrc ?? null })));
  // How the provenance check went, per chain — counts and reasons, never balances — so a morning
  // the history could not be read is visible in the run's answer rather than only in its effect.
  const provenance = {
    unchecked: w.chains.filter(c => c.ok && c.acquisition?.asked && !c.acquisition.ok).map(c => ({ chain: c.chain, error: c.acquisition.error })),
    truncated: w.chains.filter(c => c.ok && c.acquisition?.truncated).map(c => c.chain),
    // Discovery that stopped short, and how many chosen contracts were read on top of it.
    discovery: w.chains.filter(c => c.ok && (c.discovery?.truncated || c.discovery?.recovered)).map(c => ({ chain: c.chain, truncated: !!c.discovery.truncated, seen: c.discovery.seen, pinned: c.discovery.pinned ?? 0, recovered: c.discovery.recovered ?? 0 })),
    unknown: now.filter(r => !r.verified && r.acquired == null).length,
    inherited: 0,
  };
  if (hlSpot.ok) {
    for (const r of hlSpot.rows) now.push({ coin: r.coin, chain: 'Hyperliquid', total: r.total, price: r.price, thin: !!r.thin, verified: true, viaPool: false, acquired: null, priceSrc: r.priceSrc ?? null });
  }

  // PERPS ARE NOT DIFFED. A position is not a balance that went up or down — it has a direction, an
  // invalidation level and an objective, and it is reported as it stands rather than as a change.
  // Levels come from resting trigger orders, and they are read AFTER the positions because the
  // classifier needs each position's entry to tell a stop from a target.
  let perps = [];
  if (hlAcct.ok && hlAcct.positions.length) {
    const orders = await fetchHlOrders({ positions: hlAcct.positions });
    perps = hlAcct.positions
      .map(p => perpPublicView(p, orders.levels.get(p.coin) || null, hlMarkets.markets?.[p.coin]?.mark ?? null))
      .filter(Boolean);
  }

  // The long memory first: every contract the chain has ever confirmed, applied to whatever it
  // would not confirm today, then extended with today's confirmations. Then the one-day snapshot,
  // which still covers rows from before addresses existed.
  const applied = applyMemory(now, memRec.memory || {});
  now = applied.rows;
  provenance.remembered = applied.applied;
  const remembered = rememberProvenance(now, memRec.memory || {});
  if (remembered.added) await kvSetJson(WALLET_PROVENANCE_KEY, { memory: remembered.memory, at: new Date().toISOString() });
  provenance.memorised = remembered.added;

  const prevSnap = (await kvGetJson(WALLET_SNAPSHOT_KEY)) || null;
  // FIRST RUN POSTS NOTHING. With nothing to compare against, every holding looks newly bought and
  // the first card would be a fabricated buying spree. Record and stay quiet.
  if (!prevSnap?.rows) {
    await kvSetJson(WALLET_SNAPSHOT_KEY, { rows: now, at: new Date().toISOString() });
    return { ok: true, posted: false, seeded: now.length, provenance };
  }

  // A chain that did not answer, or answered empty where it held something, keeps yesterday's rows
  // (lib/walletcard.js carryUnanswered) — before the diff, and into the snapshot, so its return is
  // not a buy either. Named in the answer, by chain, never by balance.
  const answered = [
    ...w.chains.map(c => ({ chain: c.chain, ok: !!c.ok, rows: c.rows?.length ?? 0 })),
    { chain: 'Hyperliquid', ok: !!hlSpot.ok, rows: hlSpot.rows?.length ?? 0 },
  ];
  const held = carryUnanswered(now, prevSnap.rows, answered, { suspect: prevSnap.suspect || {} });
  now = held.rows;
  provenance.unanswered = answered.filter(c => !c.ok).map(c => c.chain);
  provenance.carried = held.carried;

  // What the chain would not say today, yesterday's snapshot may still know (lib/walletcard.js
  // inheritProvenance). Applied before the diff AND before the snapshot is written, so the answer
  // carries forward through a run of bad mornings rather than surviving exactly one.
  const carried = inheritProvenance(now, prevSnap.rows);
  now = carried.rows;
  provenance.inherited = carried.inherited;
  provenance.unknown = now.filter(r => !r.verified && r.acquired == null).length;

  // What the gate is withholding today, by name and reason — the card's absences, said out loud.
  provenance.gate = publishReport(now);
  // What the gate kept but the card will still drop, because nothing priced it. It used to vanish
  // here without a word — 2026-09-25, the real PONS.
  // With the TOKEN's contract beside it — a public address, not the wallet's — so "which PONS is
  // this" can be answered from a block explorer rather than guessed.
  provenance.gate.unpriced = publishable(now).filter(r => r.price == null).map(r => `${r.chain || ''}:${symbolKey(r.coin)}${r.address ? '@' + r.address : ''}`);

  const fresh = diffHoldings(prevSnap.rows, now);
  const pendingRec = await kvGetJson(WALLET_PENDING_KEY);
  const buffered = pendingRec?.events || [];
  // Carried through every buffer write, or a detect run would erase the record of today's post
  // and the next run would send a second one.
  const lastPostedStamp = pendingRec?.postedOn ?? null;
  const pending = mergePending(buffered, fresh);

  // ORDER IS LOAD-BEARING. The buffer is written BEFORE the snapshot moves, so a failure between the
  // two re-detects the same events next run and mergePending folds them back into one entry. The
  // reverse order would advance the watermark past events that were never recorded anywhere.
  if (fresh.length) {
    if (!(await kvSetJson(WALLET_PENDING_KEY, { events: pending, at: new Date().toISOString(), postedOn: lastPostedStamp }))) {
      return { ok: false, posted: false, error: 'could not buffer events — snapshot left where it was' };
    }
  }
  await kvSetJson(WALLET_SNAPSHOT_KEY, { rows: now, suspect: held.suspect, at: new Date().toISOString() });

  // `post` forces it (the manual dispatch); otherwise the clock and the record decide.
  const today = utcDate(clock);
  const lastPosted = lastPostedStamp;
  if (!shouldPublish({ forced: post, clock, lastPosted })) {
    return { ok: true, posted: false, detected: fresh.length, pending: pending.length,
             due: `Sun ${PUBLISH_HOUR_UTC}:00Z`, lastPosted, provenance };
  }

  // A carried chain's rows hold yesterday's prices; the card says "prices at time of post", so they
  // stay out of it. They exist only so the diff does not read a silent chain as a sale.
  const shown = publishable(now).filter(r => r.price != null && !held.carried.includes(r.chain));
  // The 7-day move replaces the 24-hour one on the card. Rows the venue does not price (pools, par)
  // have no history to ask, so they show no % rather than a day's move passed off as a week's.
  const week = await fetchWeekChanges(shown.map(r => ({ src: r.priceSrc, price: r.price })), { now: clock.getTime() });
  const holdings = shown.map(r => walletPublicView({ ...r, changePercent: r.priceSrc ? (week.get(r.priceSrc) ?? null) : null }, r.chain));
  const card = buildWalletCard(pending, holdings, { perps });
  const r = await fetch(hook, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(card), signal: AbortSignal.timeout(10000),
  });
  // The buffer is drained ONLY on a confirmed post. A failed webhook that cleared it anyway would
  // swallow the day permanently — tomorrow's card would show a wallet that changed by itself.
  if (!r.ok) return { ok: false, posted: false, pending: pending.length, error: `discord HTTP ${r.status}` };
  // The date is what makes it once per Sunday; the buffer clearing is what makes it not repeat itself.
  await kvSetJson(WALLET_PENDING_KEY, { events: [], at: clock.toISOString(), postedOn: today });
  return { ok: true, posted: true, events: pending.length, provenance };
}

// ── THE IDEAS CARDS, IN A THIRD CHANNEL ──────────────────────────────────────
// POST /api/ideas-card (vercel.json rewrites it to ?card=ideas here — the deployment is at 12 of 12
// functions). Body { ideas: [...] } is the WHOLE set of selected ideas; the channel is reconciled to
// it, one card per idea (lib/ideacard.js). See docs/ideas-card.md.
//
// ITS OWN DOOR. Checked BEFORE the shared gate, and only against IDEAS_CARD_TOKEN in the
// x-ideas-token header: the dashboard session and the service key do not open it, and the ideas
// token opens nothing else (lib/apiauth.js). Unset token → nobody gets in.
const IDEAS_LOCK_KEY = `${IDEAS_CARD_KEY}:lock`;
export async function ideasCard(req, res, { webhook = ideasWebhookFromEnv(), kv = { get: kvGetJson, set: kvSetJson, lock: kvSetNxEx, unlock: kvDel, configured: kvConfigured }, sender = send, notifier = post, info = webhookInfo, mention = ideasMentionFromEnv() } = {}) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (!hasIdeasToken(req)) return refuse(res, 'not authorised for the ideas card');
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  if (!webhook) return res.status(200).json({ ok: false, reason: 'no webhook' });
  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { return res.status(400).json({ error: 'the body is not JSON' }); } }
  // `alerts` (optional) are trigger notices posted as NEW messages; with alerts and no `ideas`, the
  // call only notifies and leaves the cards alone (a missing `ideas` is NOT an empty set).
  const hasAlerts = Array.isArray(body?.alerts) && body.alerts.length > 0;
  // { disclosuresWatch: [tickers] } — the disclosures watchlist's extra names (lib/disclosures.js),
  // the WHOLE set each time, kept in Redis so Stu adds or drops a name by asking in chat instead of
  // editing a Vercel variable. Same ideas token; touches no card. Answered on its own when sent alone.
  if (Array.isArray(body?.disclosuresWatch)) {
    const extra = [...watchSet([], body.disclosuresWatch.join(','))];
    // Through the injected store, like the rest of this route: a test must never reach the real Redis.
    const ok = kv.configured() ? !!(await kv.set(DISCLOSURES_EXTRA_KEY, extra).catch(() => null)) : false;
    if (!Array.isArray(body.ideas) && !hasAlerts) return res.status(200).json({ ok, disclosuresWatch: extra });
  }
  if (!body || typeof body !== 'object' || (!Array.isArray(body.ideas) && !hasAlerts)) return res.status(400).json({ error: 'expected { ideas: [...] } and/or { alerts: [...] }' });
  if (!kv.configured()) return res.status(200).json({ ok: false, reason: 'no store — Redis is not configured, there is nowhere to keep the message ids' });
  // ONE RECONCILE AT A TIME. Two overlapping calls would each see the same stored map and each
  // post the same new idea — two cards for one idea. The lock expires on its own.
  if (!(await kv.lock(IDEAS_LOCK_KEY, { at: new Date().toISOString() }, 120))) return res.status(200).json({ ok: false, reason: 'busy — another ideas sync is running' });
  try {
    const stored = (await kv.get(IDEAS_CARD_KEY)) || {};
    const r = Array.isArray(body.ideas)
      ? await reconcileIdeas(body.ideas, { webhook, state: stored.cards || {}, send: sender })
      : { posted: [], edited: [], deleted: [], unchanged: [], errors: [], state: stored.cards || {} };
    const sent = Array.isArray(stored.alertsSent) ? stored.alertsSent.slice(-50) : [];
    const alerted = [], skipped = [];
    if (hasAlerts) {
      const { alerts, errors } = parseAlerts(body.alerts);
      r.errors.push(...errors);
      let where = null;
      for (const a of alerts) {
        if (sent.includes(a.key)) { skipped.push(a.id || a.key); continue; }
        const mid = a.id && r.state?.[a.id]?.messageId;
        if (mid && !where) where = await info(webhook).catch(() => null);
        const jump = mid ? jumpLink(where?.guildId, where?.channelId, mid) : null;
        const { messageId: id } = await sendAlert({ source: 'idea', payload: alertPayload(a, { mention, jump }),
          items: [{ ruleId: `idea:${a.id || a.key}`, title: a.text, symbol: a.symbol || null, state: 'hit' }] },
          { deliver: notifier, kv: { get: kv.get, set: kv.set }, webhook });
        if (id) { sent.push(a.key); alerted.push(a.id || a.key); }
        else r.errors.push({ id: a.id, error: 'alert post failed' });
      }
    }
    const saved = await kv.set(IDEAS_CARD_KEY, { cards: r.state, alertsSent: sent.slice(-50), updatedAt: new Date().toISOString() });
    // The disclosures watchlist (lib/disclosures.js): the ideas' tickers, straight to Redis (not the
    // injected card store, whose one slot is the card map).
    if (Array.isArray(body.ideas) && kvConfigured()) await kvSetJson(IDEAS_TICKERS_KEY, ideaTickers(body.ideas)).catch(() => {});
    if (!saved) r.errors.push({ error: 'could not save the message ids — the next call may re-post' });
    return res.status(200).json({ ok: r.errors.length === 0, posted: r.posted, edited: r.edited, deleted: r.deleted, unchanged: r.unchanged, ...(hasAlerts ? { alerted, skipped } : {}), errors: r.errors });
  } catch (e) {
    console.error('ideascard', e?.message || e);
    return res.status(200).json({ ok: false, posted: [], edited: [], deleted: [], unchanged: [], errors: [{ error: String(e?.message || e) }] });
  } finally {
    await kv.unlock(IDEAS_LOCK_KEY);
  }
}

// ── THE RELAY INBOX "NEEDS YOU" LINE, IN THE PRIVATE CHANNEL ─────────────────
// POST /api/inbox-ping (vercel.json rewrites it to ?card=inbox here — still 12 of 12 functions).
// The inbox sweeper (a Claude scheduled task) calls it after its phone push, with the ideas token
// it already holds. Body { count, items: [{ title, status }], at }; the server writes the message
// (lib/inboxPing.js), refuses position-like titles, and skips a repeat of the same set within 6 h.
// PRIVATE webhook only. Never echoes the token or the webhook. See docs/inbox-ping.md.
export async function inboxPing(req, res, {
  webhook = privateWebhookFromEnv(),
  kv = { get: kvGetJson, setEx: kvSetJsonEx, incr: kvIncrEx, configured: kvConfigured },
  poster = post, now = () => new Date(), retryMs = 1500,
} = {}) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (!hasIdeasToken(req)) return refuse(res, 'not authorised for the inbox ping');
  if (req.method !== 'POST') return res.status(405).json({ ok: false, reason: 'POST only' });
  if (!kv.configured()) return res.status(200).json({ ok: false, reason: 'no store — Redis is not configured' });
  const n = await kv.incr(inboxPingRateKey(req.headers?.[IDEAS_TOKEN_HEADER], now()), 3600).catch(() => null);
  if (n != null && n > INBOX_PING_RATE_PER_HOUR) return res.status(429).json({ ok: false, reason: `at most ${INBOX_PING_RATE_PER_HOUR} calls an hour` });
  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { return res.status(422).json({ ok: false, reason: 'the body is not JSON' }); } }
  // { failed: {...} }: the sweeper reporting that its own ping failed (lib/inboxPing.js buildPingFailure).
  const failure = body && typeof body === 'object' && body.failed !== undefined;
  const built = failure ? buildPingFailure(body) : buildInboxPing(body);
  if (!built.ok) return res.status(422).json({ ok: false, reason: built.reason });
  if (!webhook) return res.status(200).json({ ok: false, reason: 'no private webhook' });
  const lastKey = failure ? INBOX_FAIL_KEY : INBOX_PING_LAST_KEY;
  const last = await kv.get(lastKey).catch(() => null);
  if (last && last.key === built.key) return res.status(200).json({ ok: true, skipped: 'duplicate' });
  // One retry: a Discord hiccup should not cost the ping.
  let id = await poster(webhook, inboxPingPayload(built.message)).catch(() => null);
  if (!id) { await new Promise(r => setTimeout(r, retryMs)); id = await poster(webhook, inboxPingPayload(built.message)).catch(() => null); }
  if (!id) return res.status(200).json({ ok: false, reason: 'Discord did not accept the post' });
  await kv.setEx(lastKey, { key: built.key, at: now().toISOString() }, failure ? INBOX_FAIL_DEDUPE_S : INBOX_PING_DEDUPE_S).catch(() => null);
  return res.status(200).json({ ok: true, posted: true });
}

// ── MACRO EVENT CARDS, IN A FOURTH CHANNEL ───────────────────────────────────
// POST /api/event-card (vercel.json rewrites it to ?card=event here — still 12 of 12 functions).
// Same door as the ideas cards (x-ideas-token): the caller is the same Claude session that keeps
// the ideas channel, and this token opens nothing else. Actions:
//   { action: 'upsert', id, heading, text, image_b64, notify? }  post, or edit the same message in place;
//                                                       with `notify`, an edit also posts an "updated" notice
//                                                       linking to the card (the previous notice is removed)
//   { action: 'delete', id }                            remove the message and forget it
//   { action: 'list' }                                  ids, headings and times — no content
// Redis keeps id → { messageId, noticeId?, hash, heading, postedAt, updatedAt }. See docs/event-card.md.
const EVENTS_LOCK_KEY = `${EVENTS_CARD_KEY}:lock`;
export async function eventCard(req, res, {
  webhook = eventsWebhookFromEnv(), roleId = roleFromEnv(),
  kv = { get: kvGetJson, set: kvSetJson, lock: kvSetNxEx, unlock: kvDel, configured: kvConfigured },
  poster = postWithFiles, editor = editWithFiles, remover = remove, now = () => new Date(),
  notifier = post, info = webhookInfo,
} = {}) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (!hasIdeasToken(req)) return refuse(res, 'not authorised for the event cards');
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { return res.status(400).json({ error: 'the body is not JSON' }); } }
  const action = String(body?.action || 'upsert');
  if (!kv.configured()) return res.status(200).json({ ok: false, reason: 'no store — Redis is not configured' });
  if (action === 'list') {
    const stored = (await kv.get(EVENTS_CARD_KEY)) || {};
    const cards = Object.entries(stored.cards || {}).map(([id, c]) => ({ id, heading: c.heading, postedAt: c.postedAt, updatedAt: c.updatedAt }));
    return res.status(200).json({ ok: true, cards });
  }
  if (!webhook) return res.status(200).json({ ok: false, reason: 'no webhook' });
  if (!(await kv.lock(EVENTS_LOCK_KEY, { at: now().toISOString() }, 60))) return res.status(200).json({ ok: false, reason: 'busy — another event-card call is running' });
  try {
    const stored = (await kv.get(EVENTS_CARD_KEY)) || {};
    const cards = { ...(stored.cards || {}) };
    if (action === 'delete') {
      const id = String(body?.id || '');
      const c = cards[id];
      if (!c) return res.status(200).json({ ok: true, deleted: false, reason: 'unknown id' });
      if (!(await remover(webhook, c.messageId))) return res.status(200).json({ ok: false, reason: 'Discord refused the delete' });
      if (c.noticeId) await remover(webhook, c.noticeId);
      delete cards[id];
      await kv.set(EVENTS_CARD_KEY, { cards, updatedAt: now().toISOString() });
      return res.status(200).json({ ok: true, deleted: true, id });
    }
    if (action !== 'upsert') return res.status(400).json({ error: `unknown action ${action}` });
    const p = parseUpsert(body);
    if (!p.ok) return res.status(400).json({ error: p.error });
    const card = p.card;
    const hash = cardHash(card);
    const prev = cards[card.id];
    if (prev && prev.hash === hash) return res.status(200).json({ ok: true, id: card.id, result: 'unchanged' });
    const payload = eventPayload(card, { roleId });
    const files = [{ filename: card.filename, bytes: card.bytes }];
    let result, messageId = prev?.messageId || null;
    if (messageId) {
      const e = await editor(webhook, messageId, payload, files);
      if (e.ok) result = 'edited';
      else if (!e.gone) return res.status(200).json({ ok: false, id: card.id, reason: 'Discord refused the edit' });
      else messageId = null;
    }
    if (!messageId) {
      messageId = await poster(webhook, payload, files);
      if (!messageId) return res.status(200).json({ ok: false, id: card.id, reason: 'Discord refused the post' });
      result = 'posted';
    }
    const at = now().toISOString();
    // The notice: only for a refresh of a card already in the channel (an edit, or a re-post of a
    // card that had been deleted by hand), never for a first post. A failed notice never fails the
    // upsert — the card itself is what matters.
    let noticeId = prev?.noticeId || null, notice;
    if (card.notify && prev) {
      const where = await info(webhook).catch(() => null);
      const jump = jumpLink(where?.guildId, where?.channelId, messageId);
      const id = await notifier(webhook, noticePayload(card, { jump, roleId }));
      if (id) {
        if (noticeId) await remover(webhook, noticeId);
        noticeId = id; notice = jump ? 'posted' : 'posted without a link';
      } else notice = 'failed';
    }
    cards[card.id] = { messageId, ...(noticeId ? { noticeId } : {}), hash, heading: card.heading, postedAt: result === 'posted' ? at : (prev?.postedAt || at), updatedAt: at };
    const saved = await kv.set(EVENTS_CARD_KEY, { cards, updatedAt: at });
    return res.status(200).json({ ok: !!saved, id: card.id, result, ...(notice ? { notice } : {}), ...(saved ? {} : { warning: 'posted, but the message id was not saved — a refresh would post a second message' }) });
  } catch (e) {
    console.error('eventcard', e?.message || e);
    return res.status(200).json({ ok: false, error: String(e?.message || e) });
  } finally {
    await kv.unlock(EVENTS_LOCK_KEY);
  }
}

// THE BOOK CONNECTOR (lib/bookMcp.js): POST /api/book/<token>, rewritten here as ?bookmcp=. Its own
// secret (BOOK_MCP_TOKEN); a wrong or unset token is a 404, before anything is read. Read-only: the
// same snapshot the Discord card is built from, through bookView's whitelist.
// The trade journal's side of the connector (lib/journalBook.js).
export const bookJournal = {
  read: (a) => readTradeJournal(a),
  putNote: (a) => putJournalNote(a),
  putRuleSet: (a) => putJournalRuleSet(a),
  importArtifact: (a) => importJournal(a),
  rebuild: (a) => backfillFromFlex(a, { fetchStatement, parseTrades: parseFlexTrades, flexEnv, isoDate: flexIsoDate }),
  closedToday: () => journalClosedToday(),
};
// The Trading Ideas cards, copied for the Pipeline (lib/ideas.js IDEAS_KEY): the whole set replaced.
async function storeIdeas(args) {
  const at = new Date().toISOString();
  return (await kvSetJson(IDEAS_KEY, { at, ideas: args.ideas })) ? { ok: true, at } : { ok: false };
}
export async function serveBookMcp(req, res, { env = process.env, snap = snapshot, bookExtras = readBookExtras, putRules = storeDeskRules, putIbkr = storeIbkrPositions, putPlan = storePlan, journal = bookJournal, putIdeas = storeIdeas } = {}) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (kvConfigured()) {
    const ip = String(req.headers?.['x-forwarded-for'] || '').split(',')[0].trim() || String(req.headers?.['x-real-ip'] || '') || 'unknown';
    const n = await kvIncrEx(bookRateBucket(ipHashOf(ip)), 60).catch(() => null);
    if (n != null && n > BOOK_RATE_PER_MIN) { res.setHeader('Retry-After', '60'); return res.status(429).json({ error: `limit is ${BOOK_RATE_PER_MIN} requests a minute` }); }
  }
  const matched = bookTokenMatches(req.query?.bookmcp, env);
  await logBook(req, matched);
  if (!matched) return res.status(404).json({ error: 'not found' });
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return res.status(405).json({ error: 'POST only' }); }
  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { return res.status(400).json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }); } }
  const proto = req.headers?.['x-forwarded-proto'] || 'https';
  const origin = `${proto}://${req.headers?.host}`;
  let pending = null;                                // one snapshot per request, however many calls it carries
  const snapshotOnce = () => (pending ??= snap(origin));
  const msgs = Array.isArray(body) ? body : [body];
  let more = null;                                   // and one read of the extras
  const extrasOnce = () => (more ??= bookExtras());
  const out = (await Promise.all(msgs.map(m => bookRpc(m, { snapshot: snapshotOnce, extras: extrasOnce, putRules, putIbkr, putPlan, journal, putIdeas, editBook: (args) => editBook2(args, { kv: { get: kvGetJson, set: kvSetJson }, by: 'claude' }) })))).filter(Boolean);
  if (!out.length) return res.status(202).end();
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  return res.status(200).send(JSON.stringify(Array.isArray(body) ? out : out[0]));
}

// What get_positions carries beside the book: today's not-yet-booked fills and the Desk rule states.
async function readBookExtras() {
  if (!kvConfigured()) return {};
  const [sameDay, checks, performance, news, ibkr, plansDoc, book2, mirror] = await Promise.all([kvGetJson(TC_TODAY_KEY).catch(() => null), kvGetJson(DESK_CHECKS_KEY).catch(() => null),
    performanceSummary().catch(() => null), holdingsNews().catch(() => null), kvGetJson(IBKR_POSITIONS_KEY).catch(() => null), kvGetJson(PLANS_KEY).catch(() => null),
    kvGetJson(BOOK2_SHADOW_KEY).catch(() => null), kvGetJson(DESK_RULES_KEY).catch(() => null)]);
  return { sameDay, checks: checksView(checks), performance, holdingsNews: news, ibkr, plans: plansDoc?.plans || null, book2, deskRules: deskRulesView(mirror) };
}
// IBKR's live positions from the routine (lib/ibkrPositions.js). The one before is kept beside it:
// what moved between the two is what IBKR filled in between. An older snapshot never replaces a newer.
async function storeIbkrPositions(snapshot) {
  if (!kvConfigured()) return { ok: false, why: 'Redis is not configured' };
  const cur = await kvGetJson(IBKR_POSITIONS_KEY).catch(() => null);
  if (cur?.at && Date.parse(cur.at) > Date.parse(snapshot.at)) return { ok: false, why: 'a newer snapshot is already stored' };
  if (cur?.positions) await kvSetJson(IBKR_PREV_KEY, cur);
  if (!(await kvSetJson(IBKR_POSITIONS_KEY, snapshot))) return { ok: false, why: 'snapshot store unavailable' };
  // What IBKR filled since the last snapshot, matched to the staged plans (lib/plans.js). The first
  // snapshot is a baseline: nothing is matched or flagged against it.
  if (!cur?.positions) return { ok: true, extra: { plans: { baseline: true } } };
  const doc = (await kvGetJson(PLANS_KEY).catch(() => null)) || { plans: {} };
  const m = matchPlans(doc.plans || {}, { delta: snapshotDelta(cur, snapshot), held: new Map([...snapshotContracts(snapshot)].map(([k, v]) => [k, v.qty])), at: snapshot.at, holidays: HOLIDAYS?.US?.closed || [] });
  if (m.matched.length || m.exceptions.length) await kvSetJson(PLANS_KEY, { ...doc, plans: m.plans, at: new Date().toISOString() });
  return { ok: true, extra: { plans: { matched: m.matched, exceptions: m.exceptions, ideaUpdates: m.ideaUpdates } } };
}
async function storeDeskRules(mirror0) {
  if (!kvConfigured()) return { ok: false };
  // Since Book redesign B3 dvcap is the rules' home: a Desk push merges and never undoes an edit
  // made in dvcap's drawer (lib/deskRuleEdits.js mergeDeskPush).
  const mirror = mergeDeskPush(await kvGetJson(DESK_RULES_KEY).catch(() => null), mirror0);
  const ok = !!(await kvSetJson(DESK_RULES_KEY, mirror));
  // The journal keeps each card's last rules past its close (lib/journalBook.js).
  if (ok) await rememberDeskPlans(mirror).catch(() => null);
  return { ok };
}

// ?deskrules=1 — the Desk's rules judged on the US close (lib/deskRules.js), 16:20 New York from the
// scheduler. Prices: TradingView's delayed scanner for a rule's own symbol (the Desk writes rules in
// TradingView tickers), dvcap's mark for a rule on the position's value. Newly hit rules of Stu's go
// to the PRIVATE channel only. The answer is counts only: it lands in the scheduler's log.
export async function deskRulesCheck({ origin, now = new Date(), quote = tvDaily, snap = snapshot, deliver = post, webhook = privateWebhookFromEnv() } = {}) {
  if (!kvConfigured()) return { ok: false, why: 'Redis is not configured' };
  const mirror0 = await kvGetJson(DESK_RULES_KEY);
  // Plans' rules join the Desk's (lib/plans.js planDeskPositions); the Desk's own position wins when
  // both name the same console row.
  const plansDoc = await kvGetJson(PLANS_KEY).catch(() => null);
  let planned = [];
  if (plansDoc?.plans && Object.values(plansDoc.plans).some(p => p.state === 'filled' || p.state === 'partial')) {
    try {
      const book = bookContracts(await snap(origin));
      const rowFor = (p) => { const ks = planContracts(p).map(c => c.key); const ids = ks.map(k => book.get(k)?.ids || []); return ids.length ? (ids.reduce((a, b) => a.filter(x => b.includes(x)))[0] || null) : null; };
      const deskIds = new Set((mirror0?.positions || []).map(p => p.dvcapId).filter(Boolean));
      planned = planDeskPositions(plansDoc.plans, { rowFor }).filter(p => !p.dvcapId || !deskIds.has(p.dvcapId));
    } catch { planned = []; }
  }
  const mirror = { ...(mirror0 || {}), positions: [...(mirror0?.positions || []), ...planned] };
  if (!mirror.positions.length) return { ok: true, skipped: 'the Desk has not sent its rules yet' };
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(now);
  const symbols = [...new Set(mirror.positions.flatMap(p => p.rules.map(r => r.symbol)).filter(Boolean))].slice(0, 80);
  const quotes = {};
  // One at a time: a public endpoint. A pair rule's ratio (RSP/QQQ) is priced from its two legs.
  for (const s of symbols) { const q = isRatioSymbol(s) ? await quoteRatio(s, quote) : await quote(s); if (q) quotes[s] = q; }
  const marks = {};
  let closedToday = null;
  if (mirror.positions.some(p => p.dvcapId)) {
    try {
      const rows = await snap(origin);
      for (const r of rows) if (r?.id) marks[r.id] = { mark: r.price ?? null, side: r?.derived?.side === 'short' ? 'short' : 'long' };
      // Positions closed today are in the book until tomorrow's statement: IBKR's same-day report says so now.
      const sameDay = await kvGetJson(TC_TODAY_KEY).catch(() => null);
      if (sameDay) closedToday = closedTodayIds(bookView(rows, { asOf: now.toISOString(), sameDay }).positions);
    } catch { /* rules on a position's value stay unchecked */ }
  }
  const prev = await kvGetJson(DESK_CHECKS_KEY).catch(() => null);
  const checks = runChecks(mirror, { quotes, marks, today, ...periodEnds(today, HOLIDAYS?.US?.closed || []), prev, closedToday, now: now.toISOString() });
  await kvSetJson(DESK_CHECKS_KEY, checks);
  // The trade journal keeps each rule hit or due against its position, so a closed trade shows which
  // rules fired while it was open (lib/journalBook.js recordRuleHits).
  await recordRuleHits(checks).catch(() => null);
  const hits = newHits(prev, checks);
  // No flow lines on this card (Stu, 29 Dec 2026: alert noise review): the 16:12 "flow on your names"
  // card already posts them to the same channel eight minutes earlier.
  const card = deskAlertCard(hits, { today, now: now.toISOString() });
  let posted = false;
  if (card) {
    // One message, one log line per rule it carries (lib/alerts.js).
    const items = hits.fresh.map(x => ({ ruleId: `desk:${x.deskId}:${x.rule.id}`, title: `${x.name} · ${x.rule.kind}${x.rule.note ? ` · ${x.rule.note}` : ''}`, symbol: x.rule.symbol || null, state: x.rule.state }));
    posted = (await sendAlert({ source: 'desk', payload: card, items }, { deliver, kv: { get: kvGetJson, set: kvSetJson }, webhook: webhook || null, now })).ok;
  }
  return { ok: true, ...checks.counts, symbols: symbols.length, priced: Object.keys(quotes).length, alert: card ? (posted ? 'posted' : webhook ? 'post failed' : 'DISCORD_PRIVATE_WEBHOOK unset') : 'nothing new' };
}


// ?disclosures=congress|insiders|roundup|officials — politicians' and insiders' trades from the filings
// (officials: the Senate and the President / Vice President, lib/officials.js)
// themselves (lib/disclosures.js): the House Clerk's index hourly, every new Form 4 across the market
// every 30 minutes, and Friday's insider roundup. Public-filing data to the PRIVATE disclosures
// channel. The watchlist maintains itself: dvcap's US book symbols, the tickers of the Trading Ideas
// cards (stored as the ideas card syncs), plus extra names Claude sends on the ideas endpoint
// ({ disclosuresWatch: [...] }) when Stu asks in chat — no Vercel variable to edit. The card
// says "watchlist", never "held". &dry=1 answers with the cards instead of posting (no state written).
async function pdfText(bytes) {
  const { getDocumentProxy, extractText } = await import('unpdf');
  const pdf = await getDocumentProxy(bytes);
  return (await extractText(pdf, { mergePages: true })).text || '';
}
async function disclosureWatch(origin, snap = snapshot) {
  let syms = [];
  try { syms = (await snap(origin)).map(r => r?.symbol || r?.underlying || r?.ticker).filter(Boolean); } catch { /* ideas and env only */ }
  const ideas = (await kvGetJson(IDEAS_TICKERS_KEY).catch(() => null)) || [];
  const extra = (await kvGetJson(DISCLOSURES_EXTRA_KEY).catch(() => null)) || [];
  return watchSet([...syms, ...ideas, ...extra]);
}
export async function disclosuresRun(kind, { origin, dry = false, now = new Date() } = {}) {
  if (!kvConfigured()) return { ok: false, why: 'Redis is not configured' };
  const webhook = disclosuresWebhookFromEnv();
  const deliver = webhook ? (card) => post(webhook, card) : null;
  const kv = { get: kvGetJson, set: kvSetJson };
  const channel = webhook ? 'set' : 'DISCORD_DISCLOSURES_WEBHOOK unset';
  if (kind === 'roundup') return { ...(await runInsiderRoundup({ now, kv, deliver, dry })), channel };
  const watch = await disclosureWatch(origin);
  if (kind === 'congress') return { ...(await runCongress({ now, kv, pdfText, deliver, watch, dry })), watch: watch.size, channel };
  if (kind === 'insiders') return { ...(await runInsiderScan({ now, kv, ua: secUserAgent(), deliver, watch, dry })), watch: watch.size, channel };
  // The Senate and the President / VP (lib/officials.js), hourly; each part fails alone.
  if (kind === 'officials') {
    const senate = await runSenate({ now, kv, deliver, watch, dry }).catch(e => ({ ok: false, why: String(e?.message || e).slice(0, 80) }));
    // The President's and VP's filings go to the Trump channel too (Stu, 13 Nov), when it is set.
    const trumpHook = webhookFor('trump');
    const also = trumpHook ? (card) => post(trumpHook, card) : null;
    const oge = await runOge({ kv, deliver, alsoDeliver: also, dry }).catch(e => ({ ok: false, why: String(e?.message || e).slice(0, 80) }));
    // Their annual reports (holdings), same channels.
    const annual = await runOgeAnnual({ kv, deliver, alsoDeliver: also, dry }).catch(e => ({ ok: false, why: String(e?.message || e).slice(0, 80) }));
    // The failing part and its reason, top level, so Job health and the failure card can say which.
    const why = [senate.ok ? null : `Senate: ${senate.why || 'failed'}`, oge.ok ? null : `OGE: ${oge.why || 'failed'}`, annual.ok ? null : `OGE annual: ${annual.why || 'failed'}`].filter(Boolean).join(' · ') || null;
    return { ok: !!(senate.ok && oge.ok && annual.ok), ...(why ? { why } : {}), senate, oge, annual, channel };
  }
  return { ok: false, why: 'disclosures must be congress, insiders, roundup or officials' };
}

// The Rules & Alerts page's data (lib/alerts.js): the Desk rules with the close check's states, the
// console levels priced now, the last 100 alerts and what went out in the last 7 days per source.
export async function alertsView({ origin, now = new Date(), snap = snapshot, kv = { get: kvGetJson } } = {}) {
  if (!kvConfigured()) return { ok: false, why: 'Redis is not configured' };
  const [mirror, checks, log] = await Promise.all([kv.get(DESK_RULES_KEY), kv.get(DESK_CHECKS_KEY), kv.get(ALERT_LOG_KEY)].map(p => p.catch(() => null)));
  let consoleRows = [], consoleError = null;
  try { consoleRows = await snap(origin); } catch (e) { consoleError = String(e?.message || e).slice(0, 100); }
  const { rules, counts } = ruleList({ mirror, checks, consoleRows });
  const since = now.getTime() - 7 * 86400000;
  const week = {};
  for (const l of Array.isArray(log) ? log : []) if (Date.parse(l.at) >= since) {
    const w = (week[l.source] ||= { sent: 0, failed: 0 }); l.ok ? w.sent++ : w.failed++;
  }
  return { ok: true, at: now.toISOString(), sources: SOURCES, channels: channelView(), rules, counts, week,
           deskCheckedAt: checks?.at || null, deskMirrorAt: mirror?.at || null, consoleError, log: logView(log, { limit: 100 }) };
}

// The last 20 book-connector requests as SHAPES (lib/bookMcp.js bookRequestShape): never the token,
// never an IP. What claude.ai's connector check actually sent is seen rather than guessed.
async function logBook(req, matched) {
  if (!kvConfigured()) return;
  try {
    const log = (await kvGetJson(BOOK_LOG_KEY).catch(() => null)) || [];
    await kvSetJson(BOOK_LOG_KEY, [...log, bookRequestShape(req, matched)].slice(-20));
  } catch { /* a log that fails must not fail the request */ }
}

export default async function handler(req, res) {
  if (req.query?.bookmcp != null) return serveBookMcp(req, res);
  // ?bookcheck=1 — is the book connector's secret deployed, and usable in a URL? Behind the login.
  if (String(req.query?.bookcheck || '') === '1') {
    res.setHeader('Cache-Control', 'private, no-store');
    if (!(await authorised(req))) return res.status(401).json({ error: 'sign in to the dashboard first' });
    const recent = kvConfigured() ? ((await kvGetJson(BOOK_LOG_KEY).catch(() => null)) || []).slice(-20).reverse() : null;
    return res.status(200).json({ ...bookSecretReport(process.env), recent });
  }
  if (String(req.query?.card || '') === 'ideas') return ideasCard(req, res);
  if (String(req.query?.card || '') === 'event') return eventCard(req, res);
  if (String(req.query?.card || '') === 'inbox') return inboxPing(req, res);
  if (req.method !== 'GET' && req.method !== 'POST') { res.status(405).json({ error: 'method not allowed' }); return; }
  // The checkpoint card also opens to Vercel's scheduler (CRON_SECRET, lib/apiauth.js), and only this card.
  const cronCheckpoint = String(req.query?.card || '') === 'checkpoint' && hasCronSecret(req);
  if (!cronCheckpoint && !(await authorised(req))) { res.status(401).json({ error: 'unauthorised', why: refusalReason(req) }); return; }
  // THE LAYERED TRADE-DAY PINGS (lib/checkpointPing.js): 08:40 ET pre-open on Check/Desk days, the 10:00 ET
  // confirm on every day plus the outcome on Check/Desk days, 10:30 ET after a 10:00 middle. The layer comes
  // from the New York clock. Same gate as the card. One embed card a day in the daytrade channel
  // (DISCORD_DAYTRADE_WEBHOOK, else the trades webhook), edited in place per layer, no mention.
  if (String(req.query?.card || '') === 'checkpoint') {
    try {
      res.status(200).json(await checkpointPing({ now: new Date(), payload: signalBoardPayload, webhook: daytradeWebhookFromEnv() || webhookFromEnv(), upsert: upsertCard,
        kv: { configured: kvConfigured, get: kvGetJson, set: kvSetJson } }));
    } catch (e) { console.error('checkpoint ping', e); res.status(200).json({ ok: false, error: String(e?.message || e) }); }
    return;
  }
  if (req.query?.disclosures != null) {
    res.setHeader('Cache-Control', 'private, no-store');
    const proto = req.headers['x-forwarded-proto'] || 'https';
    try { res.status(200).json(await disclosuresRun(String(req.query.disclosures), { origin: `${proto}://${req.headers.host}`, dry: /^(1|true)$/i.test(String(req.query?.dry || '')) })); }
    catch (e) { console.error('disclosures failed'); res.status(200).json({ ok: false, why: String(e?.message || e).slice(0, 140) }); }
    return;
  }
  // ?alerts=1 — the Rules & Alerts page: every rule with its state, the alert log, the channel policy.
  // Book data, so behind the login above and never cached.
  if (String(req.query?.alerts || '') === '1') {
    res.setHeader('Cache-Control', 'private, no-store');
    const proto = req.headers['x-forwarded-proto'] || 'https';
    try { res.status(200).json(await alertsView({ origin: `${proto}://${req.headers.host}` })); }
    catch (e) { console.error('alerts view failed'); res.status(200).json({ ok: false, why: String(e?.message || e).slice(0, 140) }); }
    return;
  }
  if (String(req.query?.deskrules || '') === '1') {
    res.setHeader('Cache-Control', 'private, no-store');
    const proto = req.headers['x-forwarded-proto'] || 'https';
    try { res.status(200).json(await deskRulesCheck({ origin: `${proto}://${req.headers.host}` })); }
    catch (e) { console.error('desk rules check failed'); res.status(200).json({ ok: false, why: String(e?.message || e).slice(0, 140) }); }
    return;
  }
  if (String(req.query?.card || '') === 'wallet') {
    const post = /^(1|true|yes)$/i.test(String(req.query?.post || ''));
    try { res.status(200).json(await refreshWallet({ post })); }
    catch (e) { console.error('walletcard', e); res.status(200).json({ error: String(e?.message || e) }); }
    return;
  }
  const proto = req.headers['x-forwarded-proto'] || 'https';
  const origin = `${proto}://${req.headers.host}`;
  try {
    res.status(200).json(await refresh(origin));
  } catch (e) {
    console.error('tradecard', e);
    res.status(200).json({ error: String(e?.message || e) });   // never fail the cron
  }
}
