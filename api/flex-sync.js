// api/flex-sync.js — reconcile the trade console against IBKR's own statement, once a day.
//
// THE PROBLEM THIS SOLVES. The console is hand-maintained, and the failure mode is not a wrong
// number — it is a position that is simply not there. Six were missing when the account was last
// checked against the broker, two of them QQQ calls down five figures, invisible for weeks because
// nothing ever compared the two lists. A number that is wrong gets noticed; a row that does not
// exist does not.
//
// WHAT IT DOES, and the line it will not cross:
//   • ADDS shares and futures the statement has and the console lacks, tagged `new` + `flex`.
//   • REPORTS everything else — options and cash legs (deliberately outside the card's scope, so
//     auto-adding them would re-create a row the card then hides, every day), quantity and cost
//     disagreements, and rows open here that the broker does not have.
//   • NEVER deletes, and never edits an existing row. "IBKR does not have this" is ambiguous — it
//     may be closed, held elsewhere, or outside the saved query's scope — and a sync that resolves
//     that ambiguity by deleting is one bad report away from erasing the book.
//
// DRY BY DEFAULT. A GET reports; ?apply=1 writes. The cron passes apply=1; a human poking the URL
// gets an answer, not a mutation.
//
// The statement's own numbers are in the RESPONSE, which goes to the caller. The only thing that
// reaches Discord is lib/flex.js's summary, which carries symbols and counts and no sizes.

import { kvGetJson, kvSetJson, kvSetJsonEx, kvConfigured, WALLET_SNAPSHOT_KEY, CONSOLE_KEY, FLEX_NOTE_KEY, CASHBOOK_KEY, OPTION_MARKS_KEY, CONSOLE_SNAP_PREFIX, CONSOLE_SNAPS_KEY } from '../lib/kv.js';
import { restoreNotes, pickSnapshot, restoreRows, dropPhantomCloses } from '../lib/bookRestore.js';
import { editRule } from '../lib/deskRuleEdits.js';
import { nextRev } from '../lib/consoleRev.js';

// What the channel was last told. Only the SIGNATURE, so this can never become a second copy of
// the book.
const SEEN_KEY = 'dvcap:flex:seen:v1';
// The statement IBKR is still building, so the next call (the workflow's retry, or Re-check) polls
// it instead of asking for a new one and restarting the wait (lib/flex.js fetchStatement). Only the
// reference and the URL — never the token, never in a response — and it expires on its own: IBKR
// keeps a reference for minutes, not hours.
const PENDING_KEY = 'dvcap:flex:pending:v1';

// ── A REFUSED RUN, ON THE CONSOLE (lib/flexStatus.js) ── the last good note stays, with `failure`
// beside it, so the line can say "failing since …" and what to do. Cleared by the next good run,
// whose note is written fresh.
async function recordFailure(error) {
  const note = (await kvGetJson(FLEX_NOTE_KEY).catch(() => null)) || {};
  const kind = flexFailureKind(error);
  const since = note.failure?.kind === kind ? (note.failure.since || note.failure.at) : new Date().toISOString();
  await kvSetJson(FLEX_NOTE_KEY, { ...note, failure: { at: new Date().toISOString(), since, kind, error: String(error || '').slice(0, 160) } });
}

// ── BOOK V2 IN SHADOW (lib/bookEngine.js) ──
// The first run migrates the old book's open rows onto contract ids (ids and notes kept); after
// that the saved groups are the notes. Proposed groups are saved as soon as they are seen, so a
// spread keeps its shape when a leg is later rolled. Writes its own two keys and nothing else.
async function shadowBook({ rows, statement, xml, asOf, write }) {
  let notes = await kvGetJson(BOOK2_NOTES_KEY).catch(() => null);
  let migrated = null;
  // Migrated again only while nothing in the notes is Stu's own (no edits yet).
  const stale = notes?.groups && notes.v !== NOTES_VERSION && !(notes.edits || []).length;
  if (!notes?.groups || stale) { const m = migrateRows(rows, statement.positions); notes = m.notes; migrated = m.counts; }
  let trades = [];
  try { trades = parseTrades(xml); } catch { /* grouping falls back to day and size */ }
  const b = buildBook({ positions: statement.positions, notes, trades, asOf });
  for (const p of b.proposals) if (!notes.groups[p.id]) notes.groups[p.id] = { legs: p.legs, auto: true, how: p.how, proposedAt: asOf };
  const cmp = compareBooks(rows, b.rows, bookContracts);
  const kinds = {};
  for (const f of b.findings) kinds[f.kind] = (kinds[f.kind] || 0) + 1;
  const summary = { asOf, rows: b.counts.rows, saved: b.counts.saved, proposed: b.counts.proposed, findings: kinds,
    oldBookDiffers: cmp.differ, ...(migrated ? { migrated } : {}) };
  if (write) {
    await kvSetJson(BOOK2_NOTES_KEY, notes);
    // The statement's lines ride along so an edit (lib/bookEdits.js) can rebuild the rows at once.
    await kvSetJson(BOOK2_SHADOW_KEY, { at: new Date().toISOString(), asOf, summary, rows: b.rows, findings: b.findings, oldBook: cmp.diffs, positions: statement.positions, pairs: notes.pairs || {} });
  }
  return { summary };
}
// ── BOOK V2 LIVE ──
const BOOK2_LIVE_FROM = '2026-12-21';
// The first live sync wrote the console at 12:00 UTC on 22 Dec: a rollback copy older than that holds the old rows.
const BOOK2_SWITCH_AT = '2026-12-22T12:00:00Z';
const book2Live = (asOf) => String(process.env.BOOK2_LIVE || '').trim().toLowerCase() !== 'off' && !!asOf && asOf >= BOOK2_LIVE_FROM;
// The console's rows rewritten from Book v2: open rows from IBKR and the notes, closed rows kept,
// note fields changed on the console pulled in first. Counts and ids only in the answer.
async function goLive({ stored, rows, statement, xml, asOf }) {
  const [notes0, pubDoc, shadow] = await Promise.all([kvGetJson(BOOK2_NOTES_KEY), kvGetJson(BOOK2_PUBLISH_KEY).catch(() => null), kvGetJson(BOOK2_SHADOW_KEY).catch(() => null)]);
  if (!notes0?.groups) return { ok: false, why: 'no v2 notes yet' };
  // ONCE: the tags and share opening dates the switch-over dropped (lib/bookRestore.js), from the
  // newest console rollback copy taken before the first live sync, the Desk's books where it has none.
  let notes = notes0, restored = pubDoc?.restored || null, rowsIn = rows;
  const firstRestore = !restored;
  if (firstRestore) {
    try {
      const label = pickSnapshot((await kvGetJson(CONSOLE_SNAPS_KEY).catch(() => null)) || [], BOOK2_SWITCH_AT);
      const copy = label ? await kvGetJson(CONSOLE_SNAP_PREFIX + label).catch(() => null) : null;
      const desk = await kvGetJson(DESK_RULES_KEY).catch(() => null);
      const r = restoreNotes(notes0, { snapshotRows: copy?.rows || [], desk, liveFrom: BOOK2_LIVE_FROM });
      // The console rows too, closed ones included: a trade closed since 22 Dec kept the redated fill.
      const rr = restoreRows(rows, { snapshotRows: copy?.rows || [], liveFrom: BOOK2_LIVE_FROM });
      notes = r.notes; rowsIn = rr.rows;
      restored = { at: new Date().toISOString(), snapshot: label ? { label, at: copy?.takenAt || null } : null, counts: { ...r.counts, rowTags: rr.counts.tag, rowDates: rr.counts.opened } };
      console.log(`book2 restore: copy ${label ? 'found' : 'none'} · tags ${r.counts.tag} · from Desk ${r.counts.tagFromDesk} · opening dates ${r.counts.opened} · console rows: tags ${rr.counts.tag}, dates ${rr.counts.opened}`);
    } catch { console.error('book2 restore failed'); }
  }
  let trades = [];
  try { trades = parseTrades(xml); } catch { /* closes fall back to expiry or the last mark */ }
  const withD = rowsIn.map(r => ({ ...r, derived: derivePosition(r.fills || [], { multiplier: r.multiplier, side: r.side }) }));
  const pub = publishBook({ consoleRows: withD, notes, baseline: pubDoc?.baseline || null, positions: statement.positions, trades, asOf });
  const at = new Date().toISOString();
  // ONCE, with the restore: the 0R "closes at cost" of old rows that were folded into a grouping
  // (lib/bookRestore.js dropPhantomCloses); publishBook no longer makes them.
  let keep = pub.rows;
  if (firstRestore && restored) {
    const ph = dropPhantomCloses(pub.rows);
    keep = ph.rows; restored.counts.phantomCloses = ph.ids.length;
    console.log(`book2 restore: phantom closes removed ${ph.ids.length}`);
  }
  const rowsOut = keep.map(({ derived: _d, ...r }) => r);
  const ok = await kvSetJson(CONSOLE_KEY, { ...stored, rows: rowsOut, updatedAt: at, rev: nextRev(stored), book2Live: { at, asOf } });
  if (!ok) return { ok: false, why: 'Redis write failed: the old rows stand' };
  await kvSetJson(BOOK2_NOTES_KEY, pub.notes);
  await kvSetJson(BOOK2_PUBLISH_KEY, { at, asOf, baseline: pub.baseline, pulled: pub.pulled, closes: pub.closes, ...(restored ? { restored } : {}) });
  if (shadow) await kvSetJson(BOOK2_SHADOW_KEY, { ...shadow, at, rows: pub.rows.filter(r => r.derived?.status === 'open'), findings: pub.findings, live: true, pairs: pub.notes.pairs || {} });
  return { ok: true, counts: pub.counts, pulled: pub.pulled.map(p => p.id), closed: pub.closes.map(c => `${c.id} (${c.why})`), ...(restored && !pubDoc?.restored ? { restored: restored.counts } : {}) };
}
const PENDING_TTL_S = 15 * 60;
// The function has 60 seconds (vercel.json). The ranged exit read gets what the day's statement
// left of this, so the call returns — and says "still reading" — instead of being cut off.
const SYNC_BUDGET_MS = 50000;
import { derivePosition, splitIntoTrades } from '../lib/positions.js';
import { parseOptionEae, eaeSectionPresent } from '../lib/optionExpiry.js';
import { optionPlans, positionsByContract, costsByContract, planLine, planFix, autoApplies, onlyExpiries, applyPlans, ledgerWindow, sameTradeCards, sameTradeLine, rolledContracts, coveredBy, entrylessCards, entrylessLine } from '../lib/optionLedger.js';
import { buildBook, migrateRows, compareBooks, BOOK2_NOTES_KEY, BOOK2_SHADOW_KEY, BOOK2_PUBLISH_KEY, NOTES_VERSION } from '../lib/bookEngine.js';
import { bookRiskPayload } from '../lib/bookRiskFeed.js';
import { IDEAS_KEY, pipelineView } from '../lib/ideas.js';
import { cryptoView, walletSummary, setCryptoBook, setCryptoCost, setWalletShow, CRYPTO_VIEW_KEY, CRYPTO_NOTES_KEY, CRYPTO_TTL_S } from '../lib/cryptoBook.js';
import { hiddenSymbols } from '../lib/walletcard.js';
import { fetchHlAccount, fetchHlSpot, fetchSpotContext, fetchHyperliquid } from '../lib/hyperliquid.js';
import { BOOK2_RISK_PX_KEY, fxSymbolsOf, ratesFrom } from '../lib/bookRisk.js';
import { yahooDailyMap } from '../lib/yahoo.js';
import { bookContracts, IBKR_POSITIONS_KEY } from '../lib/ibkrPositions.js';
import { blotterView } from '../lib/bookBlotter.js';
import { editBook2 } from '../lib/bookEdits.js';
import { PLANS_KEY } from '../lib/plans.js';
import { publishBook } from '../lib/bookPublish.js';
import { book2View } from '../lib/bookMcp.js';
import { DESK_CHECKS_KEY, DESK_RULES_KEY, checksView } from '../lib/deskRules.js';
import { flexTokenExpires, flexFailureKind } from '../lib/flexStatus.js';
import { parseTrades, tradeSections, planTrades, applyPlan, verify, planTouches, summariseTrades, unrecordedTrades, dropCreatedAdds, partialBatch } from '../lib/flexTrades.js';
import { fetchStatement, reconcile, summarise, summariseActionable, signatureOf, planAck, reconcilingFill, flexEnv, perfQueryId, perfFallbackQueryId, flexConfigured, isoDate, optionFindings, addLabel, cashBookOf, optionMarksOf, classOf, optionContractOf } from '../lib/flex.js';
import { post, privateWebhookFromEnv } from '../lib/discord.js';
import { sendAlert } from '../lib/alerts.js';
import { refresh } from './tradecard.js';
import { authorised as gate, refusalReason } from '../lib/apiauth.js';
import { fetchCboeGreeks, CBOE_WALLED } from '../lib/cboe.js';
import { uwConfigured, uwGet, uwContractGreeks } from '../lib/uw.js';
import { fetchYahooIndex } from '../lib/optionsChain.js';
import { parseOptionSymbol, contractKey, TREND_WINDOW } from '../lib/bookExposure.js';
import { appendRun, SIZER_RUNS_KEY, MAX_RUNS } from '../lib/sizer.js';
import { catalystLookup } from '../lib/catalystFeed.js';
import { runJournal } from '../lib/journalStore.js';
import { runAnnouncements, uaeIncomePayload } from '../lib/uaeAnnouncements.js';
import { recordStatement, performancePayload, backfillStep, mtmStep, readPerf, nextBackfill } from '../lib/performanceStore.js';
import { journalLine, orderUnits } from '../lib/journalInbox.js';
import { journaledDayTrades, dayTradeLine } from '../lib/dayTradeCards.js';
import { readExitWindow, lookbackLine } from '../lib/exitLookback.js';
import { normalizeRows } from '../lib/rowRepairs.js';
import { parseTradeConfirms, tcSections } from '../lib/flexTrades.js';
import { adoptProvisional, tcQueryId, TC_QUERY_ENV, TC_WAITS_MS, SYNC_NOW_MIN_INTERVAL_S, skipOnSameDay, syncNowLine, recordLag, lagText, todayNet, TC_TODAY_KEY, TC_TODAY_TTL_S, SAME_DAY_PEEK_MIN_INTERVAL_S } from '../lib/sameDayFills.js';
import { isCashEquivalent } from '../lib/cashEquivalents.js';
import { hasSessionCookie, hasJournalReadKey } from '../lib/apiauth.js';
import { pcceRoute } from '../lib/putCallTv.js';
import { saveIsmCalendar } from '../lib/ismCalendar.js';
import { privatePostRoute } from '../lib/privatePost.js';
import { etfFlowsRoute } from '../lib/etfFlows.js';
import { uwHistoryRoute } from '../lib/uwHistory.js';
import { headlinesRoute } from '../lib/weekendHeadlines.js';
import { journalOrdersFromFlex } from '../lib/dayTradeJournal.js';
import { buildFromStatement, keepTodayOrders, readTradeJournal, putNote, putRuleSet } from '../lib/journalBook.js';
import { DAY_SLEEVE_KEY, validateSleeves } from '../lib/daySleeve.js';
import { RECORD_START } from '../lib/record.js';
import { positionBook } from '../lib/positionBook.js';
import { readJournal } from '../lib/journalStore.js';
import { kvSetNxEx } from '../lib/kv.js';
import HOLIDAYS from '../data/holidays.json' with { type: 'json' };
import { canonicalRows } from '../lib/listings.js';

// The same optional secret the card endpoint uses, so the scheduler carries one key rather than
// two. Unset leaves both open, which is the state the project starts in.
// Same fail-open shape as api/tradecard.js, and the same consequence: with TRADECARD_SECRET unset
// this returned the IBKR account, its positions and their summary to anyone who asked. Closed.
const authorised = (req) => gate(req);   // async — the caller must await it

async function tell(rec, asOf, tradePlan = null, journal = null) {
  // A recorded trade is a real event and is announced whether or not anything else is wrong — but
  // it carries SYMBOLS and counts only. Quantities and prices never leave the console.
  const traded = tradePlan ? summariseTrades(tradePlan, { forChannel: true }) : '';
  // The journal's line is built from counts and symbols alone (lib/journalInbox.js journalLine):
  // never a note's rationale, levels, quantity or price.
  const journaled = journal?.applied ? journalLine(journal) : '';
  const sig = [signatureOf(rec), traded, journaled].filter(Boolean).join(' || ');
  const seen = await kvGetJson(SEEN_KEY);
  if (seen?.sig === sig) return { posted: false, reason: 'unchanged since the last run' };
  await kvSetJson(SEEN_KEY, { sig, at: new Date().toISOString() });
  // THE TRADES THEMSELVES ARE NOT REPEATED HERE (Stu, 29 Dec 2026: alert noise review). The trade
  // card's opened / closed alerts announce the same trades minutes later in the same channel, so
  // this note carries only what needs acting on and the journal's line.
  const line = [journaled, summariseActionable(rec, { forChannel: true })].filter(Boolean).join(' · ');
  if (!line) return { posted: false, reason: 'nothing needs acting on' };
  // STU'S PRIVATE CHANNEL (Stu, 29 Dec 2026): the statement note is about his own book, so it no
  // longer goes to the trades channel friends read.
  const hook = privateWebhookFromEnv();
  if (!hook) return { posted: false, reason: 'DISCORD_PRIVATE_WEBHOOK unset' };
  // Through the one alert module (lib/alerts.js). The log line carries counts and symbols only, as the post does.
  const sent = await sendAlert({ source: 'statement', payload: { content: `🧾 IBKR statement ${asOf || ''} — ${line}`.trim(), allowed_mentions: { parse: [] } },
    items: [{ ruleId: `statement:${asOf || 'latest'}`, title: line, state: 'notice' }] }, { deliver: post, kv: { get: kvGetJson, set: kvSetJson }, webhook: hook });
  return { posted: sent.ok };
}

export async function sync(origin, { apply = false, ack = [], trades = false, from: from0 = null, peek = false, unrecorded = false, since = null } = {}) {
  if (!flexConfigured()) return { ok: false, error: 'IBKR_FLEX_TOKEN / IBKR_FLEX_QUERY_ID not set in the environment' };
  if (!kvConfigured()) return { ok: false, error: 'Redis not configured — there is nowhere to read the console from' };

  const { token, queryId } = flexEnv();
  const startedAt = Date.now();
  let pending = null;
  try { pending = await kvGetJson(PENDING_KEY); } catch { /* start fresh */ }
  const got = await fetchStatement({ token, queryId, pending });
  // Kept while IBKR is still building it; cleared once a statement arrives or IBKR has forgotten it.
  try {
    if (got.pending) await kvSetJsonEx(PENDING_KEY, got.pending, PENDING_TTL_S);
    else if (pending) await kvSetJsonEx(PENDING_KEY, null, 1);
  } catch { /* the next call simply starts fresh */ }
  // `retryable` tells the workflow (and the console's Re-check) to try again in a minute rather than
  // give up for the day. `pending` itself never leaves the server.
  if (!got.ok) {
    // A scheduled run that IBKR refused says so on the console (lib/flexStatus.js) instead of
    // leaving the last good note up. A retryable wait (statement still building) is not a failure.
    if (apply && !got.retryable) await recordFailure(got.error).catch(() => {});
    return { ok: false, error: got.error, retryable: !!got.retryable };
  }

  const stored = await kvGetJson(CONSOLE_KEY);
  // One card, one id — renamed exactly as the console renames them on load (lib/rowIds.js), so the
  // banner's "Record it" opens the card it names.
  // One spelling for a dirham share (lib/listings.js canonicalRows): a book stored before it is
  // rewritten on this sync, so the bare spellings the Flex import used to write go away.
  const canon = canonicalRows(normalizeRows(Array.isArray(stored?.rows) ? stored.rows : []).rows);
  const rows = canon.rows;
  // NOTE: no applyRolls. A rolled position's entry is back-adjusted for the card; the broker reports
  // the contract, not the trade, so reconciling against the adjusted figure would disagree with
  // every statement for ever. And CLOSED rows are passed in as well as open ones — the statement is
  // a report about a past day, and reconcile needs to know what the console has finished since.
  const withDerived = rows.map(r => ({ ...r, derived: derivePosition(r.fills || [], { multiplier: r.multiplier, side: r.side }) }));

  const asOf = isoDate(got.statement.toDate);
  // ── BOOK V2 LIVE (lib/bookPublish.js, 21 Dec 2026) ── from the statement of BOOK2_LIVE_FROM, a
  // scheduled run writes the book's open rows from Book v2 (IBKR's quantities, Stu's notes) and the
  // old fill-guessing steps stand down: no trade planner, no auto-adds, no acks, no expiry closes,
  // no reconcile alerts. BOOK2_LIVE=off in the environment puts the old book back.
  const live = !!apply && book2Live(asOf);
  // ── BOOK V2, IN SHADOW (lib/bookEngine.js) ── the book rebuilt from IBKR's positions and the saved
  // groups, beside the old one. Writes only its own keys, and only on a scheduled run; the console
  // is untouched. Counts in this answer, never a position.
  let book2 = null;
  try { book2 = await shadowBook({ rows: withDerived, statement: got.statement, xml: got.xml, asOf, write: apply }); }
  catch { book2 = { summary: { why: 'the shadow book could not be built' } }; }
  // ── THE BOOK'S NAV HISTORY (lib/performanceStore.js) ── every statement read adds its days and its
  // deposits/withdrawals. Private: counts only in this answer, never a figure.
  let perfStored;
  try {
    const pr = await recordStatement(got.xml, { period: { from: isoDate(got.statement.fromDate), to: asOf } });
    perfStored = pr.ok ? { days: pr.days, flows: pr.flows, stored: pr.stored } : { why: pr.why };
  } catch { perfStored = { why: 'could not store the NAV history' }; }
  // ── THE TRADE JOURNAL (lib/journalBook.js) ── every order of the statement is kept, and the round
  // trips the console never held are rebuilt from them. Counts only in this answer.
  let journalBuilt = null;
  if (apply) {
    try {
      const jb = await buildFromStatement({ orders: parseTrades(got.xml), positions: got.statement.positions, asOf });
      journalBuilt = jb.ok ? { fillsAdded: jb.fillsAdded, entries: jb.entries } : { why: jb.why };
    } catch { journalBuilt = { why: 'could not build the trade journal' }; }
  }
  // ── SAME-DAY FILLS, TAKEN OVER BY THE STATEMENT ───────────────────────────
  // A fill confirmed from the same-day report (?tc=1) is provisional. Here the statement adopts it
  // by IBKR's order id — clearing the mark, correcting quantity or price to the statement's — so
  // the planner below sees it as already recorded and never applies it a second time. The adoption
  // is part of the batch: written only with it, and a share or futures root it CORRECTED is held to
  // the same Open Positions check as everything the batch changes. A provisional fill the statement
  // does not contain is flagged, never deleted.
  const statementUnits = orderUnits(parseTrades(got.xml));
  const adoption = adoptProvisional(rows, statementUnits, { asOf, from: isoDate(got.statement.fromDate) });
  const adoptedDerived = adoption.changed
    ? adoption.rows.map(r => ({ ...r, derived: derivePosition(r.fills || [], { multiplier: r.multiplier, side: r.side }) }))
    : withDerived;
  // THE CASH BOOK — values only, to a private key the console reads on its signed-in load. Never in
  // this response (the workflow log is public) and never rows.
  if (apply) { try { await kvSetJson(CASHBOOK_KEY, { ...cashBookOf(got.statement), fetchedAt: new Date().toISOString() }); } catch { /* the console keeps the last one */ } }
  // IBKR's close mark per option contract — the price of record for anything CBOE does not list
  // (an option on a future). Contract → mark only, private key, never in this response.
  if (apply) { try { await kvSetJson(OPTION_MARKS_KEY, { ...optionMarksOf(got.statement), fetchedAt: new Date().toISOString() }); } catch { /* the card falls back to no mark */ } }
  // The deriver goes in so reconcile can ask what a row looked like on the statement's own day —
  // the same function that produced `derived` above, so the two can never drift apart.
  const deriveRow = (r) => derivePosition(r.fills || [], { multiplier: r.multiplier, side: r.side });
  // ── THE READ-ONLY BRANCH ──────────────────────────────────────────────────
  // Returns before any of the reconciliation, planning or writing below. The console is a swing
  // book by design and everything else — scalps, options, cash legs — is filtered out on the way
  // in and counted rather than kept. This answers what all of it did, and changes nothing.
  if (unrecorded) {
    const parsed = parseTrades(got.xml);
    const out = unrecordedTrades(withDerived, parsed, { since, splitIntoTrades, derivePosition });
    return { ok: true, mode: 'unrecorded', readOnly: true, account: got.statement.accountId, asOf,
      sections: parsed.length ? undefined : tradeSections(got.xml), ...out };
  }

  const rec = reconcile(withDerived, got.statement.positions, { asOf, derive: deriveRow });
  const result = {
    ok: true,
    account: got.statement.accountId,
    asOf,
    applied: false,
    positions: got.statement.positions.length,
    book2: book2?.summary ?? null,
    summary: summarise(rec),
    agree: rec.agree,
    differs: rec.differs,
    ambiguous: rec.ambiguous,
    report: rec.report,
    // The rows it WOULD add, always — so a dry run shows exactly what an apply would do.
    adds: rec.adds,
    // Rows quoted off a different listing from the one IBKR holds (lib/listings.js). Symbols only.
    listings: rec.listings.map(l => ({ id: l.id, root: l.root, quoteAs: l.quoteAs, current: l.current, explicit: l.explicit })),
  };
  result.perf = perfStored;
  if (journalBuilt) result.tradeJournal = journalBuilt;

  // ── A CARD THAT TURNED OUT TO BE A DAY TRADE (lib/dayTradeCards.js) ──────────
  // Opened on the console, taken flat at IBKR inside 24 hours: the closing orders went to the
  // day-trading journal. Said as what it is, and left out of the option ledger below, whose fills
  // would count the trade twice.
  const dayTradeCards = journaledDayTrades(withDerived, statementUnits);
  const dayTradeIds = new Set(dayTradeCards.map(d => d.rowId));
  // ── EVERY OPTION CARD IBKR DISAGREES WITH (lib/optionLedger.js) ────────────────
  // One engine for all of it — a close before expiry (whole or part), an add, an expiry, an
  // exercise, an assignment, a card whose entry was typed by hand: IBKR's orders and its
  // exercises/assignments/expirations since the card's last recorded fill, read back to the
  // shortest run that explains the gap. The reconciliation decides WHICH cards disagree (and owns
  // what is left out: day trades, journal-only roots); the ledger says why and what to record.
  // The day's statement holds one session, so a card that drifted earlier needs the days since its
  // last fill — read by date range, resumed across Re-checks, kept once read (lib/exitLookback.js).
  const OPT_DRIFT = new Set(['option-differs', 'option-missing-at-broker']);
  const flagged = new Set(rec.report.filter(r => OPT_DRIFT.has(r.kind)).flatMap(r => r.ids || []));
  const dayEae = parseOptionEae(got.xml);
  let ledgerUnits = statementUnits, ledgerEae = dayEae;
  const back = ledgerWindow(withDerived, flagged, { skip: dayTradeIds, statementFrom: isoDate(got.statement.fromDate), asOf });
  let lookback = null;
  if (back) {
    const kv = { get: kvGetJson, set: (k, v, ttl) => kvSetJsonEx(k, v, ttl) };
    lookback = await readExitWindow(back, { token, queryId, kv, budgetMs: Math.max(3000, SYNC_BUDGET_MS - (Date.now() - startedAt)) });
    if (lookback.units) {
      ledgerUnits = lookback.units;
      const seenEae = new Set();
      ledgerEae = [...(lookback.eae || []), ...dayEae].filter(e => { const k = `${e.root}|${e.expiry}|${e.right}|${e.strike}|${e.type}|${e.date}`; return seenEae.has(k) ? false : (seenEae.add(k), true); });
    }
  }
  const historyShort = !!(lookback && !lookback.units);
  const optLines = (got.statement.positions || []).filter(p => classOf(p) === 'option');
  const optPositions = positionsByContract(optLines, optionContractOf);
  const plans = optionPlans(withDerived, { positions: optPositions, costs: costsByContract(optLines, optionContractOf), units: ledgerUnits, eae: ledgerEae, asOf, flagged, skip: dayTradeIds, eaePresent: eaeSectionPresent(got.xml) });
  // A ROLL makes (or links) the card for the contracts it opened — so the statement does not also add
  // them as a card of their own, which would hold the new position twice.
  const rolled = rolledContracts(plans);
  if (rolled.size) {
    const covered = coveredBy(rolled);
    rec.adds = rec.adds.filter(r => !covered(r));
    result.adds = rec.adds;
  }
  // IBKR's orders and expirations are written without asking on scheduled runs (lib/optionLedger.js
  // autoApplies); rolls, splits and exercises are offered with the fills filled in.
  const autoPlans = plans.filter(autoApplies);
  const plannedIds = new Set(plans.filter(p => p.state === 'plan' || !historyShort).map(p => p.rowId));
  result.expiries = { closes: autoPlans.map(p => ({ id: p.rowId, root: p.root, contract: p.contract, date: p.fills.at(-1)?.date || null })), waiting: [] };
  // ONE TRADE ON SEVERAL CARDS: named, never resolved here — the console asks which card to keep.
  const sameTrades = sameTradeCards(rows, { asOf });
  const entryless = entrylessCards(rows);
  // Counts only: this response can reach a public workflow log.
  result.options = { sameTrade: sameTrades.length, entryless: entryless.length, flagged: flagged.size, explained: plans.filter(p => p.state === 'plan').length, unexplained: plans.filter(p => p.state !== 'plan').length,
    history: lookback ? lookback.state : (back ? 'none' : 'day') };
  // ── TRADES ────────────────────────────────────────────────────────────────
  // The Open Positions section cannot say whether an exit was recorded — a sold position is simply
  // absent, which looks identical to one the console never knew about. The Trades section can.
  //
  // Nothing below writes on the strength of the trade list alone: the plan is applied to a COPY,
  // re-derived, and held against the Open Positions section of the same statement. Only a batch
  // that reconciles is committed; when some roots do not, only those are held back (partialBatch).
  let tradePlan = null, fullPlan = null, gate, tradeRows = null;
  if (trades && !live) {
    const parsed = parseTrades(got.xml);
    // The watermark is set once. Passing ?from=YYYY-MM-DD writes it into the console's settings so
    // it survives, rather than being a flag that has to be remembered on every call.
    const from = from0 || String(stored?.settings?.flexTradesFrom || '').slice(0, 10) || null;
    result.trades = { inStatement: parsed.length, from };
    if (!parsed.length) {
      // Say what the document DID contain, so "nothing came back" is diagnosable without guessing.
      result.trades.sections = tradeSections(got.xml);
      result.trades.note = 'no trades in the statement — check the Flex query has the Trades section with Orders ticked, and that its period covers the days you traded';
    } else if (!from) {
      // Refusing to guess the watermark. Ingesting a 30-day window against bulk-averaged history
      // would fail adoption on nearly every trade and reject the batch anyway; worse, it might not.
      result.trades.note = 'settings.flexTradesFrom is unset, so there is no date from which the broker is the record — set it in the console (or pass ?from=YYYY-MM-DD once) before trades are ingested';
    } else {
      // ?peek=1 returns the in-scope trades as parsed. Three times now a shape assumption has been
      // wrong in a way that only real data could show, and each cost a round trip to find.
      if (peek) result.trades.sample = parsed.filter(t => t.date >= from).slice(0, 25);
      tradePlan = planTrades(adoptedDerived, parsed, { from, positions: got.statement.positions });
      fullPlan = tradePlan;
      const after = applyPlan(adoption.rows, tradePlan);
      gate = verify(after, got.statement.positions, {
        derive: deriveRow,
        roots: [...new Set([...planTouches(tradePlan), ...adoption.roots])],
        asOf,
      });
      result.trades = { ...result.trades, plan: tradePlan, verified: gate.ok, problems: gate.problems, summary: summariseTrades(tradePlan) };
      const changes = tradePlan.adopt.length + tradePlan.apply.length + tradePlan.creates.length + adoption.adopted.length;
      if (changes && gate.ok) tradeRows = after;
      else if (changes) {
        // NAME THE ROOTS. "The batch did not reconcile" sent the reader to every position; the gate
        // knows exactly which ones failed and why, and the banner is where that belongs.
        const who = (gate.problems || []).map(p => `${p.root}${p.console != null ? ` (console ${p.console}${p.consoleSide ? ` ${String(p.consoleSide).toUpperCase()}` : ''}, statement ${p.ibkr != null ? `${p.ibkr}${p.ibkrSide ? ` ${String(p.ibkrSide).toUpperCase()}` : ''}` : 'not held'})` : ''}`);
        // THE WATERMARK, SUGGESTED. A root the statement does not hold, left open by fills the planner
        // put in a row it CREATED, is the batch reaching back over hand-kept history: the fills that
        // built the phantom are dated before the hand entries they should have matched. The day after
        // the latest of them is the earliest watermark that excludes them.
        const failedRoots = new Set((gate.problems || []).map(p => String(p.root).split('|')[0]));
        const createdIds = new Set((tradePlan.creates || []).map(r => r.id));
        const phantomDates = (tradePlan.apply || [])
          .filter(a => createdIds.has(a.rowId) && failedRoots.has(String(a.root)))
          .map(a => a.fill?.date).filter(Boolean).sort();
        let suggest = '';
        if (phantomDates.length) {
          const last = new Date(phantomDates[phantomDates.length - 1] + 'T00:00:00Z'); last.setUTCDate(last.getUTCDate() + 1);
          const day = last.toISOString().slice(0, 10);
          result.trades.suggestedFrom = day;
          suggest = ` — the fills that built it are dated ${phantomDates[0]}${phantomDates.length > 1 ? ` to ${phantomDates[phantomDates.length - 1]}` : ''}, before the hand entries they should have matched; set "IBKR is the record from" to ${day} to take the statement from there`;
        }
        // ── HOLD BACK ONLY WHAT FAILED (12 Nov 2026) ── the roots that did not reconcile keep their
        // stored rows; the rest is re-applied and re-verified alone (lib/flexTrades.js partialBatch).
        // From here `tradePlan` is what is WRITTEN, so the note, the channel and the console all say
        // what actually changed; `fullPlan` keeps the whole statement for the journal's matching.
        const part = partialBatch({ rows, adoptedRows: adoption.rows, plan: tradePlan, problems: gate.problems,
          positions: got.statement.positions, derive: deriveRow, asOf, adoptionRoots: adoption.roots });
        if (part && part.changes && part.gate.ok) {
          tradeRows = part.rows;
          tradePlan = part.plan;
          result.trades.summary = summariseTrades(tradePlan);
          result.trades.partial = { held: part.held, written: part.changes };
          result.trades.held = `${part.held.join(', ')} held back: ${who.length ? who.join('; ') : 'did not reconcile'} against the statement’s own position list. Everything else was written${suggest}`;
        } else {
          result.trades.discarded = `the batch did not reconcile against the statement’s own position list${who.length ? ` — ${who.join('; ')}` : ''} — so none of it was applied${suggest}`;
        }
      }
    }
  }

  // ── THE JOURNAL INBOX ─────────────────────────────────────────────────────
  // Notes written from chat, matched to the statement's orders (lib/journalInbox.js). After the
  // plan, so a fill the planner adopted from a hand entry counts as journaled; before the channel
  // is told, so the line can say how many drafts are waiting. Drafts only — nothing here touches a
  // console row; Stu confirms each one on the console.
  let journal = null;
  try {
    const parsedAll = parseTrades(got.xml);
    const known = new Set();
    for (const r of adoption.rows) for (const f of (r.fills || [])) { if (f.tradeId) known.add(String(f.tradeId)); for (const t of f.tradeIds || []) known.add(String(t)); }
    for (const a of (fullPlan?.adopt || [])) known.add(String(a.tradeId));
    journal = await runJournal({ trades: parsedAll, known, today: new Date().toISOString().slice(0, 10),
      holidays: HOLIDAYS?.US?.closed || [], apply, asOf });
    result.journal = { ok: journal.ok, applied: !!journal.applied, inbox: journal.inbox ?? null, counts: journal.counts || null, reason: journal.reason || null };
    // Counts only: which fills were adopted, corrected or are missing is the console's to show.
    result.sameDay = { adopted: adoption.adopted.length, corrected: adoption.corrected.length, missing: adoption.missing.length, ambiguous: adoption.ambiguous.length };
  } catch (e) {
    console.error('journal inbox', e?.message || e);
    result.journal = { ok: false, reason: String(e?.message || e) };
  }

  // ── ONE ROW PER POSITION ──────────────────────────────────────────────────
  // The reconciliation above ran against the console before the trade plan existed, so a position
  // the console had never seen is in BOTH rec.adds (flat, at average cost) and tradePlan.creates
  // (opened from its first fill). CRCL, 2026-09-22: two cards. The Trades row wins when the batch
  // is being written; the position add is dropped and named.
  let rec2 = rec;
  if (tradeRows && tradePlan?.creates?.length) {
    const { adds, dropped } = dropCreatedAdds(rec.adds, tradePlan.creates);
    if (dropped.length) {
      rec2 = { ...rec, adds };
      result.adds = adds;
      result.trades.openedNotAdded = dropped.map(r => r.symbol);
    }
  }

  // An ack is an explicit instruction naming the row and, implicitly, the number — so it writes on
  // its own rather than waiting for apply=1, which is about adding rows the request did not name.
  const plan = planAck(rec2, live ? [] : ack);
  if (plan.ack.length || plan.refused.length) { result.acknowledged = plan.ack; result.refused = plan.refused; }

  // Append only. An id collision would overwrite an existing row, so a clash is skipped and said.
  const have = new Set(rows.map(r => r.id));
  const fresh = apply && !live ? rec2.adds.filter(r => !have.has(r.id)) : [];
  if (apply) result.skipped = rec2.adds.length - fresh.length;
  // WHAT THE CONSOLE SHOWS. The channel gets a message; the console gets the same thing as state,
  // so opening the tab answers "did the sync do anything" without going to Discord for it. Written
  // on scheduled runs only — a dry run someone typed into a browser is not news to anybody.
  const noteOf = () => ({
    at: new Date().toISOString(),
    asOf,
    // The token's expiry, when Stu has written it down (lib/flexStatus.js warns 14 days ahead).
    tokenExpires: flexTokenExpires(),
    // Book v2 in shadow (lib/bookEngine.js): counts only.
    book2: book2 ? book2.summary : null,
    // The broker's NLV and its date, or why there is none (lib/flex.js navOf). This note is read
    // only by the signed-in console, which offers it for Settings › Account equity; it never goes
    // to the channel.
    nav: got.statement.nav || null,
    applied: !!(fresh.length || plan.ack.length || (apply && tradeRows) || closingExpiries),
    expired: closingExpiries ? autoPlans.filter(onlyExpiries).map(p => p.contract) : [],
    // Option cards closed, reduced or added to from IBKR's orders, written without a click.
    optionsRecorded: closingExpiries ? autoPlans.filter(p => !onlyExpiries(p)).map(p => p.contract) : [],
    // Counts for the console's status line (lib/flexStatus.js) — how many of the statement's
    // positions the console agrees with, so a quiet run reads as checked rather than as absent.
    agree: rec.agree.length,
    positions: got.statement.positions.length,
    added: fresh.map(addLabel),
    recorded: tradePlan ? tradePlan.apply.length : 0,
    opened: tradePlan ? tradePlan.creates.map(c => c.symbol) : [],
    discarded: result.trades?.discarded || null,
    held: result.trades?.held || null,
    suggestedFrom: result.trades?.suggestedFrom || null,
    // Same-day fills the statement took over, and the ones it did not contain — the card flags
    // those by fill id (lib/sameDayFills.js provisionalBadge). Ids and dates, no sizes.
    sameDay: { adopted: adoption.adopted.length, corrected: adoption.corrected.length,
      written: !!(apply && tradeRows && adoption.changed),
      missing: [...adoption.missing, ...adoption.ambiguous.map(a => ({ ...a, asOf, ambiguous: true }))] },
    // Everything that a human has to decide, flattened into one list the banner can render.
    needsYou: [
      // WHICH kind of disagreement, so the banner can offer the one-click acknowledgement only where
      // it applies: a cost-basis gap on a partly exited position is an accounting convention; a
      // quantity gap is a fill the console never recorded and must not be papered over.
      // WITH THE NUMBERS. "Quantity disagrees" sent the reader to the statement to find out by how
      // much; the reconciliation already knows both figures.
      ...rec.differs.map(d => ({
        what: d.qty ? `quantity disagrees — console ${d.qty.console}, statement ${d.qty.ibkr}: a fill is missing here`
                    : `cost basis disagrees — console ${d.avg?.console}, statement ${d.avg?.ibkr}`,
        root: d.root, id: d.id, qty: d.qty || null, avg: d.avg || null,
        qtyDiffers: !!d.qty, costDiffers: !!d.avg, ackable: !d.qty && !!(d.avg && d.avg.ibkr != null),
        // What to record so the console matches the statement — IBKR is the record.
        fix: reconcilingFill(d, { asOf, statementFills: (tradePlan?.apply || []).filter(a => a.root === d.root && (a.rowId === d.id || !rows.some(r => r.id === a.rowId))).map(a => a.fill) }) })),
      // QUOTED OFF THE WRONG LISTING. A London ETF priced as the US fund of the same ticker. The
      // banner offers the one-click "Quote as" — the console sets the field, as a person would; this
      // sync still never edits a row. A quoteSymbol set by hand is named, and the button says so.
      ...rec.listings.map(l => ({ what: `priced off ${l.current}, but IBKR holds it on ${l.listing} — quote it as ${l.quoteAs}${l.explicit ? ' (Quote as was set by hand)' : ''}`,
        root: l.root, id: l.id, quoteAs: l.quoteAs, listing: l.listing })),
      ...rec.ambiguous.map(a => ({ what: 'ambiguous — two rows share this symbol', root: a.root })),
      ...rec.report.filter(r => r.kind === 'missing-at-broker').map(r => ({ what: 'open here, not at the broker', root: r.root, id: r.id })),
      // Option contracts, by contract rather than by underlying (lib/flex.js optionFindings).
      ...dayTradeCards.map(d => ({ what: dayTradeLine(d), root: d.root, id: d.rowId, dayTrade: true })),
      // First, because it inflates every P&L figure until it is resolved.
      ...sameTrades.map(g => ({ what: sameTradeLine(g), root: g.root, sameTrade: g.cards })),
      ...entryless.map(c => ({ what: entrylessLine(c), root: c.root, id: c.id })),
      // The option ledger: one line per card, with "Record it" carrying the fills. A plan the
      // scheduled run writes by itself (expirations at 0) is listed only on a dry run.
      ...plans.filter(p => p.state === 'plan' ? (!apply || !autoApplies(p)) : !historyShort)
        .map(p => ({ what: planLine(p), root: p.root, id: p.rowId, ...(p.state === 'plan' ? { fix: planFix(p) } : {}) })),
      ...(historyShort ? [{ what: lookbackLine(back, lookback), root: 'IBKR', lookback: lookback.state }] : []),
      ...optionFindings(rec).filter(o => !(o.ids || []).some(id => dayTradeIds.has(id) || plannedIds.has(id))).map(o => ({ what: o.kind === 'option-differs' ? `${o.contract}: console ${o.qty.console}, statement ${o.qty.ibkr}`
                                            : o.kind === 'option-not-in-console' ? `${o.contract}: held at IBKR, not in the console`
                                            : `${o.contract}: in the console, not at IBKR`, root: o.root, id: o.ids?.[0] || null })),
      ...((tradePlan?.report) || []).map(r => ({ what: r.kind.replace(/-/g, ' '), root: r.root })),
      ...adoption.missing.map(m => ({ what: m.before
        ? `same-day fill of ${m.date} is older than this statement (it starts ${m.before}), so it cannot be checked here — kept, provisional; check it against IBKR`
        : `same-day fill of ${m.date} is not in this statement — kept, provisional; check it against IBKR`, root: m.symbol, id: m.rowId })),
      ...adoption.ambiguous.map(m => ({ what: `same-day fill of ${m.date} matches more than one statement order — kept, provisional`, root: m.symbol, id: m.rowId })),
    ].slice(0, 12),
    summary: [tradePlan ? summariseTrades(tradePlan) : '', summariseActionable(rec)].filter(Boolean).join(' · ') || 'everything reconciles',
    // The statement's close mark per matched row — prices, no sizes; this note is read only by the
    // signed-in console. It flags a row whose live price is far from the broker's (lib/listings.js
    // markGap): the net under the listing check, for a wrong ticker IBKR's listing cannot name.
    marks: rec.marks,
  });

  // TELL SOMEONE. A reconciliation nobody reads is a reconciliation that does not exist, and until
  // now only an ADD reached the channel — a quantity that disagreed, or a position open here and
  // gone at the broker, sat in a JSON response nobody had a reason to open. Scheduled runs now
  // announce anything actionable, once, and again only if what is wrong changes.
  if (apply && !live) result.told = await tell(rec2, asOf, apply && tradeRows ? tradePlan : null, journal);
  const writingTrades = apply && !!tradeRows;
  const closingExpiries = apply && !live && autoPlans.length > 0;
  if (live) {
    try { result.live = await goLive({ stored, rows: adoption.changed ? adoption.rows : rows, statement: got.statement, xml: got.xml, asOf }); }
    catch (e) { console.error('book2 live failed'); result.live = { ok: false, why: 'the new book could not be written: the old rows stand' }; }
    if (result.live?.ok) { result.applied = true; try { result.card = await refresh(origin); } catch (e) { result.card = { error: String(e?.message || e) }; } }
    await kvSetJson(FLEX_NOTE_KEY, { ...noteOf(), live: result.live ? { ok: !!result.live.ok, counts: result.live.counts || null, why: result.live.why || null } : null });
    return result;
  }
  if (!fresh.length && !plan.ack.length && !writingTrades && !closingExpiries && !from0 && !(apply && canon.changed)) {
    if (apply) await kvSetJson(FLEX_NOTE_KEY, noteOf());
    return result;
  }

  const acked = new Map(plan.ack.map(a => [a.id, a.to]));
  const base = writingTrades ? tradeRows : rows;
  const merged = applyPlans(base.map(r => acked.has(r.id) ? { ...r, costBasisAck: acked.get(r.id) } : r), closingExpiries ? autoPlans : []);
  const settings = from0 ? { ...(stored?.settings || {}), flexTradesFrom: from0 } : (stored?.settings || {});
  // A new revision (lib/consoleRev.js): a browser holding the copy from before this write is
  // refused on its next save rather than putting these fills back the way they were.
  const next = { ...stored, rows: [...merged, ...fresh], settings, updatedAt: new Date().toISOString(), rev: nextRev(stored) };
  const wrote = await kvSetJson(CONSOLE_KEY, next);
  if (!wrote) return { ...result, ok: false, error: 'Redis write failed — nothing was changed' };
  // `applied` means ROWS CHANGED. Writing only the watermark is a settings change and used to set
  // this true, which read as "the trades were ingested" on a run that ingested nothing.
  result.applied = !!(fresh.length || plan.ack.length || writingTrades || closingExpiries);
  if (closingExpiries) result.expiries.applied = true;
  if (from0) result.watermarkSet = from0;
  if (canon.changed) result.symbolsCanonical = canon.changed;   // rows re-spelt <root>.AE (count only)
  if (fresh.length) result.added = fresh.map(r => r.id);
  if (writingTrades) result.trades.applied = true;

  // The card is a notification about the console, so it follows the write rather than replacing it:
  // a failed refresh does not undo a good save.
  try { result.card = await refresh(origin); } catch (e) { result.card = { error: String(e?.message || e) }; }
  if (apply) await kvSetJson(FLEX_NOTE_KEY, noteOf());
  return result;
}

// ── SYNC NOW: TODAY'S FILLS, MINUTES AFTER THEY TRADE ─────────────────────────
// The console's button. Reads the Trade Confirmation query (IBKR_FLEX_TC_QUERY_ID, the same Flex
// token) and runs the journal matcher over it — DRAFTS ONLY. No planner, no auto-add, no console
// row: a same-day report has no Open Positions section to reconcile a write against, so it never
// writes one. What Stu confirms from it is provisional until tomorrow's statement adopts it.
//
// The answer is one line for the console and nothing more. The fills themselves are already in the
// drafts Stu is looking at; nothing here is logged, and the lag record keeps timings and order ids.
const TC_PENDING_KEY = 'dvcap:flex:tc:pending:v1';
const TC_LOCK_KEY = 'dvcap:flex:tc:lock:v1';
export const TC_LAG_KEY = 'dvcap:flex:tc:lag:v1';
const nyToday = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(d);

export async function syncNow({ now = new Date(), fetchImpl = fetch, sleep } = {}) {
  const token = flexEnv().token, queryId = tcQueryId();
  if (!token || !queryId) return { ok: false, setup: true, line: `Same-day fills are not set up — ${!token ? 'IBKR_FLEX_TOKEN' : TC_QUERY_ENV} is not set in the deployment (the PR describes the IBKR steps).` };
  if (!kvConfigured()) return { ok: false, line: 'Redis is not configured — there is nowhere to put the drafts.' };
  let pending = null;
  try { pending = await kvGetJson(TC_PENDING_KEY); } catch { /* start fresh */ }
  const got = await fetchStatement({ token, queryId, pending, fetchImpl, waits: TC_WAITS_MS, attempts: TC_WAITS_MS.length + 1, ...(sleep ? { sleep } : {}) });
  try {
    if (got.pending) await kvSetJsonEx(TC_PENDING_KEY, got.pending, PENDING_TTL_S);
    else if (pending) await kvSetJsonEx(TC_PENDING_KEY, null, 1);
  } catch { /* the next click starts fresh */ }
  if (!got.ok) {
    return { ok: false, retryable: !!got.retryable,
      line: got.retryable ? 'IBKR is still building the same-day report — click Sync now again in a minute.' : `IBKR's same-day report could not be read: ${got.error}` };
  }
  const trades = parseTradeConfirms(got.xml);
  const at = now.toISOString(), today = nyToday(now);
  const stored = await kvGetJson(CONSOLE_KEY);
  const known = new Set();
  for (const r of (Array.isArray(stored?.rows) ? stored.rows : [])) for (const f of (r.fills || [])) if (f.tradeId) known.add(String(f.tradeId));
  const holidays = HOLIDAYS?.US?.closed || [];
  const journal = await runJournal({ trades, known, today, holidays, apply: true, provisional: true,
    skipUnjournaled: (u) => skipOnSameDay(u, { holidays }) });
  if (!journal.ok) return { ok: false, line: `The fills were read but the drafts could not be written: ${journal.reason}` };
  // How far behind IBKR's report runs, measured on this account rather than assumed.
  let lag = null;
  try {
    const { store, lags } = recordLag((await kvGetJson(TC_LAG_KEY)) || {}, { trades, at });
    await kvSetJson(TC_LAG_KEY, store);
    if (lags.length) lag = lagText(lags.sort((a, b) => b.upToMin - a.upToMin)[0]);
  } catch { /* the lag is a measurement, never a reason to fail the sync */ }
  await keepToday(trades, stored, today, at);
  const line = syncNowLine({ fate: journal.fate, units: journal.units, waitingToday: journal.waitingToday, sections: trades.length ? null : tcSections(got.xml) })
    + (!trades.length && got.xml && !/<TradeConfirms?\b/.test(got.xml) && !/<Order\b/.test(got.xml) ? ' (the report has no Trade Confirmations section — check the query)' : '');
  return { ok: true, at, line, lag, journal: await readJournal() };
}

// Today's fills the book does not hold yet, per contract (lib/sameDayFills.js todayNet), for the
// book connector. Written by Sync now and by the scheduler's peek; never a console row.
async function keepToday(trades, stored, today, at) {
  try {
    const known = new Set();
    for (const r of (Array.isArray(stored?.rows) ? stored.rows : [])) for (const f of (r.fills || [])) if (f.tradeId) known.add(String(f.tradeId));
    const items = todayNet(trades, { known, today, isCash: isCashEquivalent });
    await kvSetJsonEx(TC_TODAY_KEY, { date: today, at, items }, TC_TODAY_TTL_S);
    // Today's orders themselves, for the trade journal's provisional round trips (private key).
    await keepTodayOrders(trades, { today, at }).catch(() => null);
    return items.length;
  } catch { return null; }   // a summary that fails must not fail the sync
}

// ?tcpeek=1 — the scheduler's half-hourly read of the same-day report (lib/cronRouter.js
// same-day-book). It only refreshes the summary above: no journal, no drafts, no console write,
// which is why it may run on the service key when Sync now may not. It shares Sync now's lock, so a
// click and a peek never ask IBKR at the same moment. Counts only in the answer.
export async function sameDayPeek({ now = new Date(), fetchImpl = fetch, sleep } = {}) {
  const token = flexEnv().token, queryId = tcQueryId();
  if (!token || !queryId) return { ok: false, why: `${!token ? 'IBKR_FLEX_TOKEN' : TC_QUERY_ENV} is not set` };
  if (!kvConfigured()) return { ok: false, why: 'Redis is not configured' };
  if (!(await kvSetNxEx(TC_LOCK_KEY, Date.now(), SAME_DAY_PEEK_MIN_INTERVAL_S))) return { ok: true, skipped: 'a same-day read ran in the last minute' };
  let pending = null;
  try { pending = await kvGetJson(TC_PENDING_KEY); } catch { /* start fresh */ }
  const got = await fetchStatement({ token, queryId, pending, fetchImpl, waits: TC_WAITS_MS, attempts: TC_WAITS_MS.length + 1, ...(sleep ? { sleep } : {}) });
  try {
    if (got.pending) await kvSetJsonEx(TC_PENDING_KEY, got.pending, PENDING_TTL_S);
    else if (pending) await kvSetJsonEx(TC_PENDING_KEY, null, 1);
  } catch { /* the next run starts fresh */ }
  if (!got.ok) return { ok: !!got.retryable, why: got.retryable ? 'IBKR is still building the report; the next run reads it' : `the same-day report could not be read: ${String(got.error).slice(0, 100)}` };
  const trades = parseTradeConfirms(got.xml);
  const contracts = await keepToday(trades, await kvGetJson(CONSOLE_KEY), nyToday(now), now.toISOString());
  if (contracts == null) return { ok: false, why: 'the summary could not be written' };
  return { ok: true, fills: trades.length, contracts };
}

// ── EXPOSURE: PUBLISHED GREEKS FOR CONTRACTS THE BOOK HOLDS ──────────────────
// GATED, and it lives on this route rather than the public /api/gex for one reason: the LIST of
// contracts asked about is itself a statement about the book. /api/gex is declared public because
// it carries "no account state", and a request that names the exact strikes someone holds would
// quietly stop being true.
//
// Nothing about the position goes out. The caller sends contract identifiers; the response is the
// exchange's published delta, gamma, theta and vega plus the underlying spot. Quantities, cost and
// account value never leave the console — the arithmetic that turns greeks into a book total
// happens in the browser, on the console's own rows.
export const EXPOSURE_TREND_KEY = 'dvcap:exposure:trend:v1';
const MAX_CONTRACTS = 60;

// ── WHEN THE EXCHANGE FEED IS SHUT ───────────────────────────────────────────
// 20 Nov 2026: CBOE moved its delayed quotes behind a Cloudflare bot wall (cdn.cboe.com → cdn-api,
// "Attention Required"), so every root answered 403 and every option line read "no delta yet". A
// wall is not something this project gets round. The contracts the book holds are on IBKR's own
// statement with a mark each (lib/flex.js optionMarksOf, kept at every sync), so a contract the feed
// could not price takes that mark; the console then models its delta from the mark and the live
// underlying (lib/instruments.js comboGreeks → modelledDelta) and labels the reading modelled.
// A worthless leg (mark 0) has no solvable vol and no delta to speak of: it is given delta 0.
export function fillFromStatementMarks(greeks = {}, missing = [], store = null) {
  const marks = store?.marks || {};
  let filled = 0;
  const out = { ...greeks };
  for (const k of missing) {
    const m = Number(marks[k]);
    if (!Number.isFinite(m) || m < 0) continue;
    out[k] = { mark: m, bid: m, ask: m, ...(m === 0 ? { delta: 0, theta: 0 } : {}), source: 'ibkr-close' };
    filled++;
  }
  return { greeks: out, filled, asOf: store?.asOf || null };
}

export async function exposureGreeks(spec = '', { marksStore = undefined } = {}) {
  // "QQQ|2026-10-16|C|730,AVGO|2026-10-16|C|390" — or bare symbols, which parse to the same key.
  const keys = [...new Set(String(spec || '').split(',').map(x => x.trim()).filter(Boolean))].slice(0, MAX_CONTRACTS);
  const parsed = keys.map(k => {
    const parts = k.split('|');
    if (parts.length === 4) {
      const strike = Number(parts[3]);
      if (!Number.isFinite(strike)) return null;
      return { root: parts[0].toUpperCase(), expiry: parts[1],
               type: parts[2].toUpperCase() === 'C' ? 'call' : 'put', strike };
    }
    return parseOptionSymbol(k);
  }).filter(Boolean);
  if (!parsed.length) return { ok: false, reason: 'no parseable contracts requested' };

  // One CBOE request per ROOT, not per contract: the delayed-quote payload is the whole chain.
  const byRoot = new Map();
  for (const c of parsed) {
    if (!byRoot.has(c.root)) byRoot.set(c.root, []);
    byRoot.get(c.root).push(contractKey(c));
  }
  // CBOE first while it served automated clients; since 19 Nov 2026 it does not (lib/cboe.js
  // CBOE_WALLED), so the console's greeks are UW's (gated route, private), then IBKR's statement marks.
  const useUw = CBOE_WALLED && uwConfigured();
  const results = await Promise.all([...byRoot.entries()].map(([root, want]) => (useUw
    ? uwContractGreeks({ root, keys: want, get: (path, o = {}) => uwGet(path, o) })
    : fetchCboeGreeks(root, want))));
  const greeks = {}, spots = {}, failed = [];
  let asOf = null;
  for (const r of results) {
    if (!r.ok) { failed.push({ symbol: r.symbol, reason: r.reason }); continue; }
    Object.assign(greeks, r.greeks);
    if (r.spot != null) spots[r.symbol] = r.spot;
    // The OLDEST stamp across the roots wins — a tile cannot be fresher than the stalest leg in it.
    if (r.asOf && (asOf == null || r.asOf < asOf)) asOf = r.asOf;
  }
  let missing = parsed.map(contractKey).filter(k => !greeks[k]);
  let fallback = null;
  if (missing.length) {
    const store = marksStore !== undefined ? marksStore : (kvConfigured() ? await kvGetJson(OPTION_MARKS_KEY).catch(() => null) : null);
    const f = fillFromStatementMarks(greeks, missing, store);
    if (f.filled) {
      Object.assign(greeks, f.greeks);
      missing = parsed.map(contractKey).filter(k => !greeks[k]);
      fallback = { source: 'IBKR statement marks — delta modelled in the console from the mark and the live underlying', asOf: f.asOf, filled: f.filled };
    }
  }
  return {
    ok: true, greeks, spots, asOf, failed, missing, fallback,
    requested: parsed.length, matched: Object.keys(greeks).length,
    source: fallback && !Object.values(greeks).some(g => g.source !== 'ibkr-close')
      ? 'IBKR statement marks (live greeks unavailable) — deltas modelled'
      : useUw ? `Unusual Whales live NBBO and greeks${fallback ? ', IBKR statement marks where UW had none' : ''}`
      : 'CBOE delayed quotes — published greeks, not modelled',
  };
}

// The 20d series. One row per date, and a re-post on the same date REPLACES rather than appends —
// the panel recomputes on every refresh and a day would otherwise carry twenty readings.
export async function exposureTrend(point = null) {
  if (!kvConfigured()) return { ok: false, reason: 'Redis not configured' };
  const stored = (await kvGetJson(EXPOSURE_TREND_KEY)) || { rows: [] };
  const rows = Array.isArray(stored.rows) ? stored.rows : [];
  if (point && point.date && Number.isFinite(Number(point.ratio))) {
    const keep = rows.filter(r => r?.date !== point.date);
    keep.push({ date: point.date, ratio: +Number(point.ratio).toFixed(2),
                deltaNotional: Number.isFinite(Number(point.deltaNotional)) ? Math.round(Number(point.deltaNotional)) : null,
                at: new Date().toISOString() });
    keep.sort((a, b) => String(a.date).localeCompare(String(b.date)));
    const trimmed = keep.slice(-(TREND_WINDOW * 3));
    await kvSetJson(EXPOSURE_TREND_KEY, { rows: trimmed });
    return { ok: true, rows: trimmed, wrote: true };
  }
  return { ok: true, rows, wrote: false };
}

// ── SIZER RUNS ───────────────────────────────────────────────────────────────
// Every time a size is asked for, whether or not the trade is taken. That last part is the point:
// lib/decisions.js begins at a FILL, so a trade that was sized and then declined leaves no trace
// in it — and "sized and not taken" is the outcome the whole exercise exists to produce more of.
// Gated, on the account route, for the same reason the greeks are: this is the book.
export async function sizerRuns(run = null) {
  if (!kvConfigured()) return { ok: false, reason: 'Redis not configured' };
  const stored = (await kvGetJson(SIZER_RUNS_KEY)) || { runs: [] };
  const runs = Array.isArray(stored.runs) ? stored.runs : [];
  if (run && run.at && run.symbol) {
    const next = appendRun(runs, run, MAX_RUNS);
    await kvSetJson(SIZER_RUNS_KEY, { runs: next });
    return { ok: true, runs: next, wrote: true };
  }
  return { ok: true, runs, wrote: false };
}

// ?journal=1&from=YYYY-MM-DD&to=YYYY-MM-DD — the day-trading journal's weekly sync. Each option
// order's contract for the window, read from the statement with IBKR's documented date override,
// so the journal can cut option round trips per contract (lib/dayTradeJournal.js). READ ONLY:
// nothing is stored, nothing is posted. Its own key (lib/apiauth.js hasJournalReadKey) or the
// dashboard session; the service key does not open it and its key opens nothing else.
export const JOURNAL_MAX_DAYS = 92;
export function journalRange(q = {}) {
  const from = String(q.from ?? '').trim(), to = String(q.to ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) return { error: 'from and to are required, as YYYY-MM-DD' };
  const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000;
  if (!(days >= 0)) return { error: 'from must be on or before to' };
  if (days > JOURNAL_MAX_DAYS) return { error: `at most ${JOURNAL_MAX_DAYS} days per request` };
  return { from, to };
}
async function journalOrders(range) {
  if (!flexConfigured()) return { ok: false, error: 'IBKR_FLEX_TOKEN / IBKR_FLEX_QUERY_ID not set in the environment' };
  const { token, queryId } = flexEnv();
  // No pending-statement memory here: the daily sync owns PENDING_KEY, and a weekly read that has
  // to wait simply asks again.
  const got = await fetchStatement({ token, queryId, range });
  if (!got.ok) return { ok: false, error: got.error, retryable: !!got.retryable };
  const orders = journalOrdersFromFlex(parseTrades(got.xml));
  return { ok: true, from: range.from, to: range.to, asOf: isoDate(got.statement?.toDate) || null, count: orders.length, orders };
}

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') { res.status(405).json({ error: 'method not allowed' }); return; }
  // ── ?ism=calendar — the month's ISM PMIs from the economic calendar (lib/ismCalendar.js) ──
  // Here rather than on /api/indicators because the scheduled tasks' environment sends the journal
  // read key to this path only. Its own validated write, behind that key; nothing below is reachable.
  if (String(req.query?.ism ?? '') === 'calendar') return saveIsmCalendar(req, res);
  // ── ?post=private — a finished recap (and its PNG) to the private channel (lib/privatePost.js) ──
  if (String(req.query?.post ?? '') === 'private') return privatePostRoute(req, res);
  // ── ?uw=etf-flows — daily ETF inflows/outflows for the recap, keyed, private (lib/etfFlows.js) ──
  if (String(req.query?.uw ?? '') === 'etf-flows') return etfFlowsRoute(req, res);
  // ── ?uw=hist — SPY/QQQ 1-minute history for the research backtest, keyed, private (lib/uwHistory.js) ──
  if (String(req.query?.uw ?? '') === 'hist') return uwHistoryRoute(req, res);
  // ── ?headlines=weekend — the Global Macro weekend edition's headlines, from the Sunday task (lib/weekendHeadlines.js) ──
  if (String(req.query?.headlines ?? '') === 'weekend') return headlinesRoute(req, res);
  // ── ?pcce=tv — Cboe's equity put/call via TradingView (USI:PCCE), pushed by a scheduled task (lib/putCallTv.js) ──
  if (String(req.query?.pcce ?? '') === 'tv') return pcceRoute(req, res);
  if (String(req.query?.journal ?? '') === '1') {
    res.setHeader('Cache-Control', 'private, no-store');
    if (!(hasJournalReadKey(req) || await hasSessionCookie(req))) { res.status(401).json({ ok: false, error: 'unauthorised' }); return; }
    const range = journalRange(req.query);
    if (range.error) { res.status(400).json({ ok: false, error: range.error }); return; }
    try { res.status(200).json(await journalOrders(range)); }
    catch { console.error('journal read failed'); res.status(200).json({ ok: false, error: 'the statement could not be read' }); }
    return;
  }
  if (!(await authorised(req))) { res.status(401).json({ error: 'unauthorised', why: refusalReason(req) }); return; }
  // ?uae=income — the UAE income panel (lib/uaeAnnouncements.js). ?uae=announce — the scheduler's
  // hourly DFM/ADX check; new items go to Stu's PRIVATE channel only; the answer is counts only.
  const uaeQ = String(req.query?.uae ?? '');
  if (uaeQ === 'income' || uaeQ === 'announce') {
    res.setHeader('Cache-Control', 'private, no-store');
    try {
      if (uaeQ === 'income') return res.status(200).json(await uaeIncomePayload());
      const hook = privateWebhookFromEnv();
      const deliver = hook ? async (lines) => { for (let i = 0; i < lines.length; i += 8) { const ok = await post(hook, { content: lines.slice(i, i + 8).join('\n').slice(0, 1990), allowed_mentions: { parse: [] } }); if (!ok) return false; } return true; } : null;
      return res.status(200).json(await runAnnouncements({ post: deliver }));
    } catch { console.error('uae route failed'); return res.status(200).json({ ok: false, why: 'UAE income unavailable' }); }
  }
  // ?perf=1 — the book's performance vs SPY (the console's Performance tab, lib/performanceStore.js).
  // ?perf=backfill — the scheduler's job: one date-range read further back; counts and dates only.
  const perfQ = String(req.query?.perf ?? '');
  if (perfQ === '1' || perfQ === 'backfill') {
    res.setHeader('Cache-Control', 'private, no-store');
    try {
      if (perfQ === '1') {
        // The Position Book (lib/positionBook.js): the account less the journal's day trades since the record start.
        const [p, j] = await Promise.all([performancePayload(), readTradeJournal({ from: RECORD_START, kind: 'day' }).catch(() => null)]);
        return res.status(200).json(p?.ok ? { ...p, position: j?.ok ? positionBook(p, j.entries, { today: new Date().toISOString().slice(0, 10) }) : null } : p);
      }
      if (!flexConfigured()) return res.status(200).json({ ok: false, why: 'IBKR_FLEX_TOKEN / IBKR_FLEX_QUERY_ID not set' });
      const { token } = flexEnv(), queryId = perfQueryId();
      // One IBKR request a run (the function's time limit): the NAV history first, then the sleeves'
      // month-by-month P&L (lib/sleeves.js).
      const navDue = nextBackfill(await readPerf(), { today: new Date().toISOString().slice(0, 10) });
      let b = navDue ? await backfillStep({ token, queryId }) : await mtmStep({ token, queryId });
      // The performance query answered 1003: the NAV history keeps filling from the daily query.
      // Only the NAV step falls back; the month figures (Change in NAV, MTM) wait for the new query,
      // because the daily query does not carry them and a read without them pauses that step a day.
      let fellBack = false;
      const alt = navDue && !b.ok ? perfFallbackQueryId(b.why) : null;
      if (alt) { b = await backfillStep({ token, queryId: alt }); fellBack = true; }
      return res.status(200).json({ ok: b.ok, step: navDue ? 'nav' : 'sleeves', ...(fellBack ? { query: 'daily (performance query: 1003)' } : {}), state: b.state ?? null, from: b.from ?? null, to: b.to ?? null, month: b.month ?? null,
        days: b.days ?? null, instruments: b.instruments ?? null, why: b.why ?? null, retryable: b.state === 'pending' });
    } catch { console.error('performance route failed'); return res.status(200).json({ ok: false, why: 'performance unavailable' }); }
  }
  // ?book2=1 — the Book page's blotter and inbox from Book v2's rows (lib/bookBlotter.js). The
  // console's own session (or the service key); private: positions, never cached.
  // ?book2=edit (POST {op, ...}) — Stu's edits to the new book: group, ungroup, note, confirm
  // (lib/bookEdits.js). The rows are rebuilt at once from the last statement.
  if (String(req.query?.book2 ?? '') === 'edit') {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method !== 'POST') return res.status(405).json({ ok: false, why: 'an edit is a POST' });
    try {
      const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
      return res.status(200).json(await editBook2(body, { kv: { get: kvGetJson, set: kvSetJson }, by: 'console' }));
    } catch { console.error('book2 edit failed'); return res.status(200).json({ ok: false, why: 'the edit could not be saved' }); }
  }
  // ?book2=rule (POST {op: set | delete, dvcapId, rule | ruleId, name, side, group}) — a Desk rule
  // written in the position drawer (Book redesign B3: dvcap is the rules' home; lib/deskRuleEdits.js).
  if (String(req.query?.book2 ?? '') === 'rule') {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method !== 'POST') return res.status(405).json({ ok: false, why: 'an edit is a POST' });
    try {
      const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
      const r = editRule(await kvGetJson(DESK_RULES_KEY).catch(() => null), body);
      if (r.error) return res.status(200).json({ ok: false, why: r.error });
      if (!(await kvSetJson(DESK_RULES_KEY, r.mirror))) return res.status(200).json({ ok: false, why: 'the rule could not be saved' });
      return res.status(200).json({ ok: true, ...(r.rule ? { rule: r.rule } : {}), ...(r.removed ? { removed: r.removed } : {}), note: 'checked at the next 16:20 New York close' });
    } catch { console.error('book2 rule failed'); return res.status(200).json({ ok: false, why: 'the rule could not be saved' }); }
  }
  // ?book2=crypto — crypto as its own account in Positions (lib/cryptoBook.js): Hyperliquid perps and
  // spot read live (kept a minute; &fresh=1 rereads), the on-chain wallet from the weekly card's
  // snapshot. ?book2=crypto-book (POST {id, book}) — a crypto row's book. Private, never cached.
  if (String(req.query?.book2 ?? '') === 'crypto') {
    res.setHeader('Cache-Control', 'private, no-store');
    try {
      if (String(req.query?.fresh ?? '') !== '1') {
        const c = await kvGetJson(CRYPTO_VIEW_KEY).catch(() => null);
        if (c?.at && Date.parse(c.at) > Date.now() - CRYPTO_TTL_S * 1000) {
          const notes = (await kvGetJson(CRYPTO_NOTES_KEY).catch(() => null)) || {};
          return res.status(200).json({ ...cryptoView({ ...c.raw, notes, at: c.at }), cached: true });
        }
      }
      const [account, spotCtx, mk, snap, notes] = await Promise.all([fetchHlAccount(), fetchSpotContext(), fetchHyperliquid(),
        kvGetJson(WALLET_SNAPSHOT_KEY).catch(() => null), kvGetJson(CRYPTO_NOTES_KEY).catch(() => null)]);
      const spot = await fetchHlSpot({ context: spotCtx });
      const at = new Date().toISOString();
      const raw = { account, markets: mk?.markets || {}, spot, wallet: walletSummary(snap, { hide: hiddenSymbols() }) };
      await kvSetJsonEx(CRYPTO_VIEW_KEY, { at, raw }, CRYPTO_TTL_S * 5).catch(() => {});
      return res.status(200).json(cryptoView({ ...raw, notes: notes || {}, at }));
    } catch { console.error('book2 crypto failed'); return res.status(200).json({ ok: false, why: 'crypto could not be read' }); }
  }
  // ?book2=crypto-show (POST {id, show: true | false | null}) — list a left-out wallet token anyway, or
  // hide a listed one (lib/cryptoBook.js setWalletShow). Private, never cached.
  if (String(req.query?.book2 ?? '') === 'crypto-show') {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method !== 'POST') return res.status(405).json({ ok: false, why: 'POST {id, show}' });
    try {
      const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
      const r = setWalletShow((await kvGetJson(CRYPTO_NOTES_KEY).catch(() => null)) || {}, { id: body.id, show: body.show ?? null });
      if (r.error) return res.status(200).json({ ok: false, why: r.error });
      if (!(await kvSetJson(CRYPTO_NOTES_KEY, r.notes))) return res.status(200).json({ ok: false, why: 'not saved' });
      return res.status(200).json({ ok: true });
    } catch { console.error('book2 crypto-show failed'); return res.status(200).json({ ok: false, why: 'not saved' }); }
  }
  // ?book2=crypto-cost (POST {id, avg} | {id, total, qty} | {id, avg: null}) — a wallet token's cost
  // basis (lib/cryptoBook.js setCryptoCost). Private, never cached.
  if (String(req.query?.book2 ?? '') === 'crypto-cost') {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method !== 'POST') return res.status(405).json({ ok: false, why: 'POST {id, avg}' });
    try {
      const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
      const r = setCryptoCost((await kvGetJson(CRYPTO_NOTES_KEY).catch(() => null)) || {}, { id: body.id, avg: body.avg ?? null, total: body.total ?? null, qty: body.qty ?? null });
      if (r.error) return res.status(200).json({ ok: false, why: r.error });
      if (!(await kvSetJson(CRYPTO_NOTES_KEY, r.notes))) return res.status(200).json({ ok: false, why: 'the cost could not be saved' });
      return res.status(200).json({ ok: true, id: body.id, cost: r.notes[body.id]?.cost || null });
    } catch { console.error('book2 crypto-cost failed'); return res.status(200).json({ ok: false, why: 'the cost could not be saved' }); }
  }
  if (String(req.query?.book2 ?? '') === 'crypto-book') {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method !== 'POST') return res.status(405).json({ ok: false, why: 'POST {id, book}' });
    try {
      const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
      const r = setCryptoBook((await kvGetJson(CRYPTO_NOTES_KEY).catch(() => null)) || {}, { id: body.id, book: body.book ?? null });
      if (r.error) return res.status(200).json({ ok: false, why: r.error });
      if (!(await kvSetJson(CRYPTO_NOTES_KEY, r.notes))) return res.status(200).json({ ok: false, why: 'the book could not be saved' });
      return res.status(200).json({ ok: true });
    } catch { console.error('book2 crypto-book failed'); return res.status(200).json({ ok: false, why: 'the book could not be saved' }); }
  }
  // ?book2=pipeline — the Pipeline (lib/ideas.js, Book redesign B6): Trading Ideas cards (copied by the
  // 16:38 run's put_ideas), staged plans and how far each has filled, the positions they became, and
  // the UAE basket's working buys. Private, never cached.
  if (String(req.query?.book2 ?? '') === 'pipeline') {
    res.setHeader('Cache-Control', 'private, no-store');
    try {
      const within = (p, ms) => Promise.race([p, new Promise(r => setTimeout(() => r(null), ms))]);
      const [ideasDoc, plansDoc, shadow, uae] = await Promise.all([kvGetJson(IDEAS_KEY).catch(() => null), kvGetJson(PLANS_KEY).catch(() => null),
        kvGetJson(BOOK2_SHADOW_KEY).catch(() => null), within(uaeIncomePayload().catch(() => null), 6000)]);
      const held = (shadow?.rows || []).filter(r => r?.derived?.status === 'open').map(r => ({ id: r.id, symbol: r.symbol, underlying: r.underlying || null, quoteSymbol: r.quoteSymbol || null }));
      const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
      return res.status(200).json(pipelineView({ ideasDoc, plans: plansDoc?.plans || {}, held, uae: uae?.rows || [], today }));
    } catch { console.error('book2 pipeline failed'); return res.status(200).json({ ok: false, why: 'the pipeline could not be read' }); }
  }
  // ?book2=journal (GET from, to, kind, scope) — Results (Book redesign B5): every closed trade with its
  // plan, R and Stu's notes, and the summary stats (lib/journalBook.js readTradeJournal, the same read
  // as the Book connector's get_journal). ?book2=note (POST {id, lesson, tags, copy, from, notCopy}) —
  // Stu's fields on one entry (putNote). Private, never cached.
  if (String(req.query?.book2 ?? '') === 'journal') {
    res.setHeader('Cache-Control', 'private, no-store');
    try {
      const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : null);
      // kind: one kind; kinds: a comma list (the Results page's multi-select), unknown ones dropped.
      const KINDS_OK = /^(day|swing|hold|hedge|family)$/;
      const list = String(req.query?.kinds || '').split(',').filter(k => KINDS_OK.test(k));
      const kind = list.length ? [...new Set(list)] : KINDS_OK.test(String(req.query?.kind || '')) ? String(req.query.kind) : null;
      const scope = /^(own|copy)$/.test(String(req.query?.scope || '')) ? String(req.query.scope) : 'all';
      // types, markets, sides: comma lists (the Results page's other multi-selects), unknown values dropped.
      const listOf = (k, ok) => { const l = [...new Set(String(req.query?.[k] || '').split(',').filter(v => ok.test(v)))]; return l.length ? l : null; };
      const instrument = listOf('types', /^(option|stock|future)$/), market = listOf('markets', /^(US|HK|UAE|Japan|China|Other)$/), side = listOf('sides', /^(long|short)$/);
      return res.status(200).json(await readTradeJournal({ from: day(req.query?.from), to: day(req.query?.to), kind, scope, instrument, market, side }));
    } catch { console.error('book2 journal failed'); return res.status(200).json({ ok: false, why: 'the journal could not be read' }); }
  }
  if (String(req.query?.book2 ?? '') === 'note') {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method !== 'POST') return res.status(405).json({ ok: false, why: 'POST a note' });
    try {
      const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
      return res.status(200).json(await putNote(body));
    } catch { console.error('book2 note failed'); return res.status(200).json({ ok: false, why: 'the note could not be saved' }); }
  }
  // ?book2=ruleset (POST {id?, date, name, note} | {id, delete: true}) — add, edit or delete a rule set
  // on the Results page (lib/journalBook.js putRuleSet, as the Book connector's put_rule_set). dvcap is
  // where rule sets are kept and edited. Private, never cached.
  if (String(req.query?.book2 ?? '') === 'ruleset') {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method !== 'POST') return res.status(405).json({ ok: false, why: 'POST a rule set' });
    try {
      const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
      return res.status(200).json(await putRuleSet(body));
    } catch { console.error('book2 ruleset failed'); return res.status(200).json({ ok: false, why: 'the rule set could not be saved' }); }
  }
  // ?book2=sleeve — the day-trading sleeve (lib/daySleeve.js): GET the dated rows, POST {sleeves} to
  // replace them. Stu's notional capital; private, never cached.
  if (String(req.query?.book2 ?? '') === 'sleeve') {
    res.setHeader('Cache-Control', 'private, no-store');
    try {
      if (req.method === 'POST') {
        const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
        const v = validateSleeves(body);
        if (v.error) return res.status(200).json({ ok: false, why: v.error });
        const doc = { sleeves: v.sleeves, at: new Date().toISOString() };
        if (!(await kvSetJson(DAY_SLEEVE_KEY, doc))) return res.status(200).json({ ok: false, why: 'the sleeve could not be saved' });
        return res.status(200).json({ ok: true, ...doc });
      }
      const doc = await kvGetJson(DAY_SLEEVE_KEY).catch(() => null);
      return res.status(200).json({ ok: true, sleeves: Array.isArray(doc?.sleeves) ? doc.sleeves : [], at: doc?.at || null });
    } catch { console.error('book2 sleeve failed'); return res.status(200).json({ ok: false, why: 'the sleeve could not be read' }); }
  }
  // ?book2=risk — the Book's Risk view (lib/bookRisk.js, lib/bookRiskFeed.js): allocation against
  // the regime's targets, exposure, and what the hedges pay in a drop. Private, never cached by the
  // browser; the server keeps the view a few minutes (&fresh=1 rebuilds it).
  if (String(req.query?.book2 ?? '') === 'risk') {
    res.setHeader('Cache-Control', 'private, no-store');
    try {
      return res.status(200).json(await bookRiskPayload({
        get: (k) => kvGetJson(k), set: (k, v, ttl) => (ttl ? kvSetJsonEx(k, v, ttl) : kvSetJson(k, v)),
        greeksFor: (spec) => exposureGreeks(spec), closesFor: (sym) => yahooDailyMap(sym, '6mo'),
        shadowKey: BOOK2_SHADOW_KEY, noteKey: FLEX_NOTE_KEY, fresh: String(req.query?.fresh ?? '') === '1' }));
    } catch { console.error('book2 risk failed'); return res.status(200).json({ ok: false, why: 'the risk view could not be built' }); }
  }
  if (String(req.query?.book2 ?? '') === '1') {
    res.setHeader('Cache-Control', 'private, no-store');
    try {
      const [shadow, checks, ibkr, plansDoc, jr, desk] = await Promise.all([kvGetJson(BOOK2_SHADOW_KEY).catch(() => null), kvGetJson(DESK_CHECKS_KEY).catch(() => null), kvGetJson(IBKR_POSITIONS_KEY).catch(() => null),
        kvGetJson(PLANS_KEY).catch(() => null), readTradeJournal({ from: new Date(Date.now() - 90 * 864e5).toISOString().slice(0, 10) }).catch(() => null), kvGetJson(DESK_RULES_KEY).catch(() => null)]);
      const live = shadow ? book2View(shadow, ibkr, new Date().toISOString())?.recon || null : null;
      // USD for every row: the Risk view's day of FX closes, a fresh close for a currency it lacks,
      // a hard peg's parity as the last resort (lib/bookRisk.js ratesFrom).
      const pxDoc = await kvGetJson(BOOK2_RISK_PX_KEY).catch(() => null);
      const series = { ...(pxDoc?.series || {}) };
      for (const sym of fxSymbolsOf((shadow?.rows || []).filter(r => r?.derived?.status === 'open'))) {
        if (series[sym]?.last > 0) continue;
        const m = await yahooDailyMap(sym, '5d').catch(() => ({}));
        const last = Object.keys(m).sort().pop();
        if (last) series[sym] = { last: m[last], lastDate: last };
      }
      const { rates, sources } = ratesFrom(series);
      return res.status(200).json({ ...blotterView(shadow, { checks: checksView(checks), recon: live, plans: plansDoc?.plans || null, journal: jr?.ok ? (jr.entries || []) : [], desk, rates, rateSources: sources }), live: live ? { at: live.at, ok: live.ok, cashEquivalents: live.cashEquivalents || [] } : null });
    } catch { console.error('book2 view failed'); return res.status(200).json({ ok: false, why: 'the new book could not be read' }); }
  }
  if (String(req.query?.tcpeek ?? '') === '1') {
    res.setHeader('Cache-Control', 'private, no-store');
    try { res.status(200).json(await sameDayPeek()); }
    catch { console.error('same-day peek failed'); res.status(200).json({ ok: false, why: 'same-day peek failed' }); }
    return;
  }
  // ?tc=1 — Sync now. THE CONSOLE'S OWN SESSION ONLY: not the cron's service key, and never the
  // journal token (which passes nothing anywhere — lib/apiauth.js). About one a minute: a click
  // inside the window is answered with how long to wait, not queued.
  if (String(req.query?.tc ?? '') === '1') {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method !== 'POST') { res.status(405).json({ ok: false, line: 'Sync now is a POST from the console.' }); return; }
    if (!(await hasSessionCookie(req))) { res.status(401).json({ ok: false, line: 'Sync now needs the console\'s signed-in session.' }); return; }
    try {
      if (kvConfigured() && !(await kvSetNxEx(TC_LOCK_KEY, Date.now(), SYNC_NOW_MIN_INTERVAL_S))) {
        res.status(429).json({ ok: false, line: 'Sync now ran under a minute ago — try again in a minute.' }); return;
      }
      res.status(200).json(await syncNow());
    } catch (e) {
      console.error('sync-now failed');   // no detail: the error text could carry report content
      res.status(200).json({ ok: false, line: `Sync now failed: ${String(e?.message || e).slice(0, 160)}` });
    }
    return;
  }
  const proto = req.headers['x-forwarded-proto'] || 'https';
  const origin = `${proto}://${req.headers.host}`;
  const apply = String(req.query?.apply ?? '') === '1';
  // ?ack=ARM-open,FOO-open — record the broker's cost basis on rows where the two accountings
  // legitimately differ, so the daily run stops reporting a difference that is expected.
  const ack = String(req.query?.ack ?? '').split(',').map(x => x.trim()).filter(Boolean).slice(0, 20);
  // ?trades=1 — read the Trades section too. Off by default while it proves itself; a dry run
  // shows the whole plan and the verification result without writing anything.
  const trades = String(req.query?.trades ?? '') === '1';
  const peek = String(req.query?.peek ?? '') === '1';
  // ?unrecorded=1[&since=YYYY-MM-DD] — READ ONLY, and separate from ?from= on purpose: `from`
  // writes the trade watermark into the console's settings, and a diagnostic must not change what
  // the next scheduled run will do.
  const unrecorded = String(req.query?.unrecorded ?? '') === '1';
  const sinceQ = String(req.query?.since ?? '').trim();
  const since = /^\d{4}-\d{2}-\d{2}$/.test(sinceQ) ? sinceQ : null;
  const fromQ = String(req.query?.from ?? '').trim();
  const from = /^\d{4}-\d{2}-\d{2}$/.test(fromQ) ? fromQ : null;
  // ?greeks=QQQ|2026-10-16|C|730,... — published greeks for contracts the book holds, plus the
  // 20d exposure series. Read-only unless a point is posted. See exposureGreeks above for why it
  // is here and not on the public chain route.
  // ?sizer=1 — GET reads the recorded runs, POST appends one. See sizerRuns above.
  if (String(req.query?.sizer ?? '') === '1') {
    try {
      let body = req.body;
      if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = null; } }
      const run = req.method === 'POST' && body && typeof body === 'object' ? body.run : null;
      res.status(200).json(await sizerRuns(run || null));
    } catch (e) {
      console.error('sizer-runs', e);
      res.status(200).json({ ok: false, reason: String(e?.message || e) });
    }
    return;
  }
  // ?catalyst=INTC&expiry=2026-10-02&kind=option — the position sizer's catalyst window: the macro
  // calendar inside the contract's life, the name's own earnings date (confirmed/estimated, cached
  // a day), and the read-across names. Information only; lib/catalyst.js. Here because the
  // function count is at the cap, and gated because what is being sized is the book.
  const catQ = String(req.query?.catalyst ?? '').trim().toUpperCase();
  if (catQ) {
    try {
      if (!/^[A-Z0-9.^=-]{1,14}$/.test(catQ)) { res.status(200).json({ ok: false, reason: 'not a symbol' }); return; }
      const expQ = String(req.query?.expiry ?? '').trim();
      const kind = String(req.query?.kind ?? '') === 'stock' ? 'stock' : 'option';
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json(await catalystLookup({ symbol: catQ, expiry: /^\d{4}-\d{2}-\d{2}$/.test(expQ) ? expQ : null, kind }));
    } catch (e) {
      console.error('catalyst', e);
      res.status(200).json({ ok: false, reason: String(e?.message || e) });
    }
    return;
  }
  // ?chain=SOFI — the expiries and strikes the root trades, for the entry form's leg table. Read
  // from the same exchange feed as the greeks; carries nothing about the book, and sits on the
  // gated route because the form that asks is the book's.
  const chainQ = String(req.query?.chain ?? '').trim().toUpperCase();
  if (chainQ) {
    try {
      if (!/^[A-Z][A-Z0-9.]{0,7}$/.test(chainQ)) { res.status(200).json({ ok: false, reason: 'not an underlying symbol' }); return; }
      res.setHeader('Cache-Control', 'no-store');
      // The entry form's expiries and strikes: Yahoo's chain since CBOE closed its delayed quotes.
      res.status(200).json(await fetchYahooIndex(chainQ));
    } catch (e) {
      console.error('chain-index', e);
      res.status(200).json({ ok: false, reason: String(e?.message || e) });
    }
    return;
  }
  const greeksQ = String(req.query?.greeks ?? '').trim();
  if (greeksQ) {
    try {
      // Vercel parses a JSON body into an object; a client that sends a different content-type
      // leaves it a string, and a silently ignored point is a series that never populates.
      let body = req.body;
      if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = null; } }
      const point = req.method === 'POST' && body && typeof body === 'object' ? body.point : null;
      const [g, t] = await Promise.all([exposureGreeks(greeksQ), exposureTrend(point || null)]);
      res.status(200).json({ ...g, trend: t.ok ? t.rows : [], trendWrote: !!t.wrote });
    } catch (e) {
      console.error('exposure-greeks', e);
      res.status(200).json({ ok: false, reason: String(e?.message || e) });
    }
    return;
  }
  try {
    res.status(200).json(await sync(origin, { apply, ack, trades, from, peek, unrecorded, since }));
  } catch (e) {
    console.error('flex-sync', e);
    res.status(200).json({ ok: false, error: String(e?.message || e) });   // never fail the cron
  }
}
