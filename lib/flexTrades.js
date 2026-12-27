// lib/flexTrades.js — turn the statement's Trades section into console fills.
//
// The positions reconciliation (lib/flex.js) answers "does the console hold what the broker holds".
// It cannot answer "did you record the exit", because an Open Positions snapshot has no history: a
// position sold yesterday is simply absent, which is indistinguishable from one the console never
// knew about. The Trades section is the history, and this turns it into fills.
//
// THE SAFETY PROPERTY, first, because everything else is subordinate to it. Nothing here writes.
// It produces a PLAN, the plan is applied to a copy, the copy is re-derived, and the result is
// checked against the Open Positions section of the SAME statement. Only if every touched symbol
// then agrees on quantity and average cost does the caller commit — otherwise the whole batch is
// discarded. The two sections would have to be wrong in the same direction for a bad write to get
// through, which is a far stronger guarantee than any amount of care inside this file.
//
// THE WATERMARK. `flexTradesFrom` is the date from which the broker is the record. Everything
// before it is left alone, and that is not laziness: the console's existing rows are bulk averages
// — one fill of 600 METU standing for three orders — and no individual order will ever match one.
// Trying to reconcile them would fail adoption on nearly every historical trade, fail the
// verification gate, and reject every batch for ever. So ingestion starts the day it is switched
// on and the past stays as it was recorded.
//
// ADOPTION. A trade you also entered by hand has no trade id, so it looks new, and applying it
// would double the position. Before adding anything, each trade looks for a hand-entered fill that
// is plainly the same event — same side, same quantity, same date, price within half a percent —
// and stamps the id onto that fill instead. One candidate adopts; two or more is ambiguous and is
// reported rather than guessed at.

import { rootOf, matchKey, instrumentKey, keyRoot, classOf, isoDate, elements, asOfState, COST_TOLERANCE_PCT } from './flex.js';
import { isDerivativeRow } from './instruments.js';
import { sideOf } from './side.js';
import { roundQuote } from './price.js';
import { quoteSymbolFor, canonicalSymbol, uaeExchangeOf } from './listings.js';

const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; };

// ── The Trades section ────────────────────────────────────────────────────────
// A saved query can emit the same trade three times over: once per execution, once per order, and
// once per closed lot. Reading all three triples every position. ORDER is the level this wants —
// one row per order is how a trade is thought about — with EXECUTION as the fallback for a query
// saved without it. CLOSED_LOT is never a trade; it is an accounting view of one.
export const TRADE_LEVELS = ['ORDER', 'EXECUTION'];

// WHICH ELEMENTS THE SECTION ACTUALLY EMITS, AND WHAT THEY CALL THINGS. A saved query with only
// Orders ticked emits <Order> elements, not <Trade levelOfDetail="ORDER"> — and an <Order> row does
// not carry `tradeID` at all. It has `ibOrderID`. The first attempt read the elements and then
// dropped all 177 of them for having no id, which from outside looks identical to the section being
// missing: a working endpoint, an empty result, nothing saying anything is wrong. Twice now the
// failure has been a field name, so this reports WHY rows were dropped rather than only how many
// survived.
const normalise = (raw) => {
  const qty = num(raw.quantity);
  const price = num(raw.tradePrice);
  const mult = num(raw.multiplier) || 1;
  const side = String(raw.buySell || '').toUpperCase().startsWith('S') || (qty != null && qty < 0) ? 'sell' : 'buy';
  const units = qty == null ? null : Math.abs(qty);
  // COMMISSION FOLDED INTO THE PRICE, which is the convention every fill in this console already
  // follows: what the trade actually cost per unit, not the headline print. IBKR reports the
  // commission negative; a buy pays it and a sell nets it out.
  const comm = Math.abs(num(raw.ibCommission) ?? 0);
  const gross = units == null || price == null ? null : units * price * mult;
  const eff = gross == null ? null : (side === 'buy' ? gross + comm : gross - comm) / (units * mult);
  return {
    // Whichever id this shape carries, QUALIFIED BY THE CONTRACT. An order id is unique per order,
    // not per leg, and a futures roll placed as a combo is one order against two contracts — so the
    // bare id would make the Oct sell and the Dec buy the same trade, and deduplication would throw
    // one of them away. The contract id disambiguates and is just as stable, which matters because
    // this value is what stops a trade being recorded twice on the next run.
    tradeId: (() => {
      const base = String(raw.tradeID || raw.ibOrderID || raw.orderID || raw.transactionID || '').trim();
      if (!base) return null;
      const leg = String(raw.conid || raw.symbol || '').trim();
      return leg ? `${base}:${leg}` : base;
    })(),
    // IBKR's own order id, bare — what the IBKR connector's trade feed calls order_id. The
    // day-trading journal reads an option's contract through it (lib/dayTradeJournal.js).
    orderId: String(raw.ibOrderID || raw.orderID || '').trim() || null,
    symbol: String(raw.symbol || '').toUpperCase(),
    root: rootOf(raw),
    assetCategory: String(raw.assetCategory || '').toUpperCase(),
    // Carried so a non-US cash fund (IB01 on LSEETF) is classed as cash, not shares, by classOf.
    listingExchange: raw.listingExchange ? String(raw.listingExchange).toUpperCase() : null,
    conid: raw.conid ? String(raw.conid) : null,
    currency: String(raw.currency || '').toUpperCase() || null,
    // IBKR's own rate from the trade's currency to the account's base (USD), so a currency with no
    // fixed rate in the journal (JPY: N225MC) still converts (currency audit, 27 Dec 2026).
    fxRateToBase: Number.isFinite(+raw.fxRateToBase) && +raw.fxRateToBase > 0 ? +raw.fxRateToBase : null,
    multiplier: mult,
    side,
    qty: units,
    price: roundQuote(eff),   // significant figures — toFixed(6) dropped a 6J premium's commission
    rawPrice: price,
    commission: comm,
    date: isoDate(raw.tradeDate || raw.dateTime || raw.orderTime || raw.settleDateTarget),
    openClose: String(raw.openCloseIndicator || '').toUpperCase() || null,
    levelOfDetail: String(raw.levelOfDetail || '').toUpperCase() || null,
    transactionType: String(raw.transactionType || '').trim() || null,
    // The contract, for an option leg — what lib/journalInbox.js matches a note's legs against. The
    // planner ignores options, so nothing else reads these.
    right: /^[CP]$/i.test(String(raw.putCall || '')) ? String(raw.putCall).toUpperCase() : null,
    strike: num(raw.strike),
    expiry: isoDate(raw.expiry),
    time: String(raw.dateTime || raw.orderTime || '').trim() || null,
  };
};

// A saved query can emit the same trade three times over: once per execution, once per order, and
// once per closed lot. Reading all three triples every position. ORDER is the level this wants —
// one row per order is how a trade is thought about — with EXECUTION as the fallback for a query
// saved without it. CLOSED_LOT is never a trade; it is an accounting view of one.
const wantedLevel = (rows) => {
  const levels = new Set(rows.map(t => t.levelOfDetail).filter(Boolean));
  return TRADE_LEVELS.find(l => levels.has(l)) || null;
};

// null means keep.
function dropReason(t, want) {
  const levelOk = want == null
    ? (!t.levelOfDetail || !['ORDER', 'EXECUTION', 'CLOSED_LOT'].includes(t.levelOfDetail))
    : t.levelOfDetail === want;
  if (!levelOk) return 'otherLevelOfDetail';
  if (!t.tradeId) return 'noId';
  if (!(t.qty > 0)) return 'noQuantity';
  if (t.price == null) return 'noPrice';
  if (!t.date) return 'noDate';
  // Corporate actions, FX conversions and transfers share the section and are not trades. Anything
  // that names its type must name a trade.
  if (t.transactionType && !/trade/i.test(t.transactionType)) return 'notATrade';
  return null;
}

const dedupe = (rows) => { const seen = new Set(); return rows.filter(t => seen.has(t.tradeId) ? false : (seen.add(t.tradeId), true)); };

// <Trade> is preferred whole: mixing the two shapes would put the same order in twice under two
// different ids, since they do not share an id field.
function shapes(xml) {
  return [
    elements(xml, 'Trade').map(normalise),
    elements(xml, 'Order').map(t => normalise({ ...t, levelOfDetail: t.levelOfDetail || 'ORDER' })),
  ];
}

export function parseTrades(xml) {
  for (const rows of shapes(xml)) {
    const want = wantedLevel(rows);
    const kept = dedupe(rows.filter(t => dropReason(t, want) == null));
    if (kept.length) return kept;
  }
  return [];
}

// ── THE SAME-DAY REPORT (a Trade Confirmation Flex Query) ─────────────────────
// The statement is yesterday's; the Trade Confirmation report is today's, minutes after a fill. Its
// rows (<Order> or <TradeConfirm>, by the query's level of detail) name things differently: `price` and `commission` where the statement
// says tradePrice and ibCommission, and `orderID` for IBKR's order id. They are read into exactly
// the shape parseTrades produces, so the journal matcher cannot tell the two sources apart.
//
// THE ID IS THE ORDER, NOT THE EXECUTION. The statement keys a trade `${ibOrderID}:${conid}` (it
// reads <Order> rows, which carry no tradeID), and the next morning adopts a same-day fill by that
// key — so this keys the same way and ignores the per-execution tradeID. At EXECUTION level an
// order filled in pieces arrives as several rows with one key; they are summed into one fill at the
// average price instead of the first piece standing for the whole order.
const tcRow = (raw) => ({
  ...raw,
  tradeID: '',
  ibOrderID: raw.ibOrderID || raw.orderID || raw.tradeID || '',
  tradePrice: raw.tradePrice ?? raw.price,
  ibCommission: raw.ibCommission ?? raw.commission,
});
function sumExecutions(rows) {
  const by = new Map();
  for (const t of rows) {
    const g = by.get(t.tradeId);
    if (!g) { by.set(t.tradeId, { ...t, lastTime: t.time }); continue; }
    const q = g.qty + t.qty;
    const w = (a, b) => (a == null || b == null ? null : (a * g.qty + b * t.qty) / q);
    g.price = roundQuote(w(g.price, t.price));
    g.rawPrice = roundQuote(w(g.rawPrice, t.rawPrice));
    g.commission = +(g.commission + t.commission).toFixed(4);
    if (String(t.time || '') < String(g.time || '')) g.time = t.time;
    if (String(t.time || '') > String(g.lastTime || '')) g.lastTime = t.time;
    g.qty = q;
  }
  return [...by.values()];
}
// WHICH ELEMENT, BY LEVEL (12 Oct, first live run). A query set to "Order" emits <Order> rows; only
// "Execution" emits <TradeConfirm>; "Symbol Summary" emits <SymbolSummary>, which is a total, not a
// fill. The first version read <TradeConfirm> alone and answered "no fills" over a report of orders.
// Orders are preferred whole, executions summed per order when there are no orders.
const tcShapes = (xml) => ({
  orders: elements(xml, 'Order').map(r => normalise(tcRow({ ...r, levelOfDetail: r.levelOfDetail || 'ORDER' }))),
  executions: elements(xml, 'TradeConfirm').map(r => normalise(tcRow({ ...r, levelOfDetail: r.levelOfDetail || 'EXECUTION' }))),
  summaries: elements(xml, 'SymbolSummary').length,
});
const keptOf = (rows) => { const want = wantedLevel(rows); return rows.filter(t => dropReason(t, want) == null); };
export function parseTradeConfirms(xml) {
  const { orders, executions } = tcShapes(xml);
  const o = dedupe(keptOf(orders));
  return o.length ? o : sumExecutions(keptOf(executions));
}
// What the same-day report held and why rows were skipped — counts and reasons only, never a row.
export function tcSections(xml) {
  const { orders, executions, summaries } = tcShapes(xml);
  const dropped = {};
  for (const rows of [orders, executions]) {
    const want = wantedLevel(rows);
    for (const t of rows) { const why = dropReason(t, want); if (why) dropped[why] = (dropped[why] || 0) + 1; }
  }
  return { orders: orders.length, executions: executions.length, summaries, dropped };
}

// What the document held and what happened to it. Only consulted when nothing survived, which is
// exactly when "no trades in the statement" needs to be more specific than it can be on its own.
export function tradeSections(xml) {
  const [tradeRows, orderRows] = shapes(xml);
  const out = { Trade: tradeRows.length, Order: orderRows.length, TradeConfirm: elements(xml, 'TradeConfirm').length, dropped: {} };
  for (const rows of [tradeRows, orderRows]) {
    const want = wantedLevel(rows);
    for (const t of rows) {
      const why = dropReason(t, want);
      if (why) out.dropped[why] = (out.dropped[why] || 0) + 1;
    }
  }
  return out;
}

// ── Planning ──────────────────────────────────────────────────────────────────
const PRICE_TOLERANCE_PCT = 0.5;
const sameish = (a, b) => a != null && b != null && Math.abs(a - b) <= Math.abs(b) * (PRICE_TOLERANCE_PCT / 100) + 1e-9;

const consoleRoot = (r) => matchKey(rootOf({ symbol: r.symbol, assetCategory: r.margined ? 'FUT' : 'STK' }));
// Root AND currency — see instrumentKey in lib/flex.js. ASML on Nasdaq and ASML on Euronext share
// a root and nothing else, and keyed by root alone the second listing overwrote the first.
const consoleKey = (r) => instrumentKey(consoleRoot(r), r.currency);

// `rows` are console rows with `derived`. Returns a PLAN — nothing is mutated.
// Flex writes times as "yyyyMMdd;HHmmss" (or with separators) in the account's time zone. Both ends
// of a round trip are in the same zone, so the gap between them is exact without knowing which.
export function flexTimeMs(t) {
  const m = /^(\d{4})-?(\d{2})-?(\d{2})[;T ,]*(\d{2}):?(\d{2}):?(\d{2})?/.exec(String(t || '').trim());
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)) : null;
}
export const DAY_TRADE_MAX_HOURS = 24;
export function heldUnderADay(trades = []) {
  const ms = trades.map(t => flexTimeMs(t.time)).filter(v => v != null);
  if (ms.length === trades.length && ms.length) return (Math.max(...ms) - Math.min(...ms)) / 3600000 < DAY_TRADE_MAX_HOURS;
  return new Set(trades.map(t => t.date)).size === 1;
}

export function planTrades(rows = [], trades = [], { from = null, today = new Date().toISOString().slice(0, 10), positions = [] } = {}) {
  // THE BROKER'S OWN ANSWER TO "WHICH WAY". A sell in a symbol the console holds nothing open in is
  // genuinely ambiguous from the trade alone: it is either a short being opened or a sale of
  // something the console never knew it held. Guessing either way is wrong half the time.
  //
  // The statement settles it without inference. It reports a short as a NEGATIVE quantity, so if it
  // lists this root short, the sell opened a short; if it lists it long, or does not list it at
  // all, we still cannot tell and it stays a question for a person.
  const posByRoot = new Map();
  for (const p of positions) posByRoot.set(instrumentKey(p.root, p.currency), p);
  const statementSide = (key) => {
    const p = posByRoot.get(key);
    return p == null || !Number.isFinite(Number(p.qty)) ? null : (Number(p.qty) < 0 ? 'short' : 'long');
  };
  const adopt = [], apply = [], creates = [], report = [];
  const skipped = { beforeWatermark: 0, alreadyRecorded: 0, outOfScope: 0, dayTrades: 0 };

  // Every trade id the console already holds, so a 30-day window can be re-read for ever.
  const known = new Set();
  for (const r of rows) for (const f of (r.fills || [])) if (f.tradeId) known.add(String(f.tradeId));

  // An option or spread row's symbol is its UNDERLYING (lib/instruments.js). To the planner that
  // would look like a share row in the same name, and the statement's share trades would be
  // applied to it — or, with a real share row beside it, refused as ambiguous. Options are out of
  // the planner's scope in both directions, so those rows are invisible to it.
  const byRoot = new Map();
  for (const r of rows) {
    if (isDerivativeRow(r)) continue;
    const k = consoleKey(r);
    byRoot.set(k, [...(byRoot.get(k) || []), r]);
  }

  // SAME INSTANT, OPENING SIDE FIRST (1 Nov 2026). An exercise and an assignment settle at one
  // timestamp: a put spread taken to delivery sold 200 shares and bought 200 back at the same second.
  // Read sale-first against the 4 shares already held, the sale was clamped to 4 and the purchase
  // opened 200 — a position the broker never had, so the whole batch failed its check. Fills that
  // share a timestamp in one instrument have no order between them, so the one that opens (a buy
  // for a long, a sell for a short) goes first and the position never crosses zero.
  const opensFirst = (t) => {
    const key = instrumentKey(t.root, t.currency);
    const open = (byRoot.get(key) || []).find(r => r.derived?.status !== 'closed');
    const side = open ? (String(open.side || 'long').toLowerCase() === 'short' ? 'short' : 'long') : (statementSide(key) || 'long');
    return t.side === (side === 'short' ? 'sell' : 'buy') ? 0 : 1;
  };
  const order = (a, b) => String(a.date).localeCompare(String(b.date)) || String(a.time || '').localeCompare(String(b.time || ''))
    || instrumentKey(a.root, a.currency).localeCompare(instrumentKey(b.root, b.currency)) || opensFirst(a) - opensFirst(b);
  const usable = [];
  for (const t of [...trades].sort(order)) {
    if (from && t.date < from) { skipped.beforeWatermark++; continue; }
    if (known.has(t.tradeId)) { skipped.alreadyRecorded++; continue; }
    const kind = classOf(t);
    if (kind === 'option' || kind === 'cash' || kind === 'other') { skipped.outOfScope++; continue; }
    usable.push(t);
  }

  // DAY TRADES STAY IN THE BROKER. The console's scope is spot, swings and long holds; the channel
  // says so on its own front page. A statement window holds every scalp as well, and left alone
  // this would open a row for each one, fill it, close it in the same breath and file it in the
  // archive — burying the swing record under exactly the trades that were deliberately kept out.
  //
  // A round trip in a symbol the console holds nothing in, opened and closed on ONE DAY, is a day
  // trade by definition and is skipped. The same round trip spanning more than one day is a swing
  // that never got recorded, which is worth knowing about, so it is reported rather than dropped —
  // and not applied either, because a completed trade the console never saw is a judgement call.
  //
  // Trades in a symbol that DOES have a console row are always applied, scalp or not: they moved a
  // position the console is tracking, and leaving them out would put its average cost at odds with
  // the broker's.
  const unheld = new Map();
  for (const t of usable) {
    const key = instrumentKey(t.root, t.currency);
    if ((byRoot.get(key) || []).length) continue;
    unheld.set(key, [...(unheld.get(key) || []), t]);
  }
  const skipRoots = new Set();
  for (const [key, ts] of unheld) {
    const net = ts.reduce((a, t) => a + (t.side === 'buy' ? t.qty : -t.qty), 0);
    if (Math.abs(net) > 1e-9) continue;
    const days = [...new Set(ts.map(t => t.date))].sort();
    skipRoots.add(key);
    // UNDER 24 HOURS IS A DAY TRADE (decided 6 Oct): "something opened for less than one full
    // session / 24 hours doesn't make it in". Measured from the first fill to the last on IBKR's
    // own timestamps — an overnight hold of 18 hours is a day trade though it spans two dates;
    // the calendar-day test only where a time is missing.
    if (heldUnderADay(ts)) { skipped.dayTrades += ts.length; continue; }
    report.push({ kind: 'round-trip-not-recorded', root: ts[0].root, dates: days, trades: ts.length,
      note: 'held a day or more in a symbol the console never held — a swing that was not recorded, so it is left for you rather than filed automatically' });
  }

  // Rows created within this plan, so two buys in one unseen symbol land on one row.
  const made = new Map();

  for (const t of usable) {
    const key = instrumentKey(t.root, t.currency);
    if (skipRoots.has(key)) continue;
    const candidates = byRoot.get(key) || [];

    // ADOPT — the same event, entered by hand, before the statement caught up with it.
    const matches = [];
    for (const r of candidates) {
      for (const f of (r.fills || [])) {
        if (f.tradeId || f.side !== t.side || f.date !== t.date) continue;
        if (Math.abs(Number(f.qty) - t.qty) > 1e-9) continue;
        if (!sameish(Number(f.price), t.price)) continue;
        matches.push({ rowId: r.id, fillId: f.id });
      }
    }
    if (matches.length === 1) { adopt.push({ ...matches[0], tradeId: t.tradeId, root: t.root }); known.add(t.tradeId); continue; }
    if (matches.length > 1) {
      report.push({ kind: 'ambiguous-adoption', tradeId: t.tradeId, root: t.root, date: t.date,
        note: 'more than one recorded fill looks like this trade — left alone rather than guessed at' });
      continue;
    }

    // APPLY — onto the one row that is open in this symbol.
    const open = candidates.filter(r => r.derived?.status !== 'closed');
    if (open.length > 1) {
      report.push({ kind: 'ambiguous-row', root: t.root, tradeId: t.tradeId, rowIds: open.map(r => r.id),
        note: 'two open console rows share this symbol — the statement cannot say which this belongs to' });
      continue;
    }
    if (open.length === 1) { apply.push({ rowId: open[0].id, root: t.root, fill: fillFrom(t) }); known.add(t.tradeId); continue; }

    const pending = made.get(key);
    if (pending) { apply.push({ rowId: pending, root: t.root, fill: fillFrom(t) }); known.add(t.tradeId); continue; }

    // A SELL WITH NOTHING OPEN IS HOW A SHORT BEGINS. Read as an error unconditionally, the sync
    // could never open a short from the broker — the one direction it most needed to, since a short
    // is the case a person is least likely to have entered by hand first.
    //
    // It is still not guessed at. The statement is asked, and only an explicitly NEGATIVE position
    // in this root creates the row; anything else stays the question it always was.
    const stmtSide = statementSide(key);
    if (t.side === 'sell') {
      if (stmtSide !== 'short') {
        report.push({ kind: 'sell-with-no-position', root: t.root, tradeId: t.tradeId, date: t.date,
          note: stmtSide === 'long'
            ? 'a sale in a symbol the console holds nothing open in, and the statement lists it LONG — so this is not a short being opened, it is a sale of something never recorded'
            : 'a sale in a symbol the console holds nothing open in, and the statement lists no position either way — recorded nowhere, add the position by hand' });
        continue;
      }
      const row = rowFromTrade(t, today, { side: 'short' });
      creates.push(row); made.set(key, row.id); known.add(t.tradeId);
      apply.push({ rowId: row.id, root: t.root, fill: fillFrom(t) });
      continue;
    }
    // A BUY with nothing open is ordinarily a long being opened — unless the statement says this
    // root is SHORT, in which case it is a cover against a position the console never held. Opening
    // a long row for it would book the buy as an entry and invert the trade completely.
    if (stmtSide === 'short') {
      report.push({ kind: 'cover-with-no-position', root: t.root, tradeId: t.tradeId, date: t.date,
        note: 'a buy in a symbol the statement holds SHORT, with nothing open in the console — this covers a short that was never recorded, so it is left for you rather than opened as a long' });
      continue;
    }
    const row = rowFromTrade(t, today);
    creates.push(row); made.set(key, row.id); known.add(t.tradeId);
    apply.push({ rowId: row.id, root: t.root, fill: fillFrom(t) });
  }
  return { adopt, apply, creates, report, skipped };
}

export const fillFrom = (t) => ({
  id: `fx${String(t.tradeId).slice(-10)}`,
  side: t.side, qty: t.qty, price: t.price, date: t.date,
  note: `IBKR trade ${t.tradeId}, commission included`,
  tradeId: t.tradeId,
});

export function rowFromTrade(t, today, { side = 'long' } = {}) {
  const futures = classOf(t) === 'futures';
  const hk = /^\d{1,5}$/.test(t.root) && t.currency === 'HKD';
  const code = hk ? t.root.padStart(4, '0') : t.root;
  return {
    id: `${code}-flex-${String(t.tradeId).slice(-8)}`,
    // A dirham share is spelt <root>.AE (lib/listings.js canonicalSymbol), with its venue.
    symbol: hk ? `${code}.HK` : (futures ? code : canonicalSymbol(code, { currency: t.currency, exchange: t.listingExchange })),
    ...(uaeExchangeOf(t) ? { exchange: uaeExchangeOf(t) } : {}),
    // Quoted off its own listing from the first day — see lib/listings.js.
    ...(() => { const q = !hk && quoteSymbolFor(t); return q ? { quoteSymbol: q } : {}; })(),
    currency: t.currency || 'USD',
    multiplier: t.multiplier || 1,
    margined: futures,
    trade: '',
    // Set from the STATEMENT's sign, never from the fact that the first trade happened to be a
    // sell — a sale is only a short if the broker says the resulting position is short.
    side: sideOf(side) ?? 'long',
    thesis: `Opened from the IBKR statement — first seen as trade ${t.tradeId} on ${t.date}${sideOf(side) === 'short' ? ', and the statement lists this position SHORT' : ''}. Nothing here is a view; add one, and a stop, if you want the card to show R.`,
    levels: [], tags: ['new', 'flex'], fills: [],
  };
}

// ── ONE ROW PER POSITION, WHICHEVER SECTION SAW IT FIRST ─────────────────────
// The Open Positions reconciliation runs against the console BEFORE the trade plan, so a position
// the console has never seen is proposed twice on the same run: once by the Trades section, as a
// row opened from its first fill (id …-flex-<tradeId>), and once by the Open Positions section, as
// a flat row at the broker's average cost (id …-flex-<conid>). Different ids, so the append-only
// write kept both. Observed on CRCL, 2026-09-22: "opened CRCL … added CRCL", two cards.
//
// The Trades row wins — it carries the fills, and the position row is by construction a summary
// of them. A position add is dropped when a created row holds the same symbol, currency and side.
export function dropCreatedAdds(adds = [], creates = []) {
  const key = (r) => `${r?.symbol}|${r?.currency || 'USD'}|${r?.side || 'long'}`;
  const made = new Set((creates || []).map(key));
  const dropped = [], kept = [];
  for (const a of (adds || [])) (made.has(key(a)) ? dropped : kept).push(a);
  return { adds: kept, dropped };
}

// ── Applying, to a copy ───────────────────────────────────────────────────────
export function applyPlan(rows = [], plan) {
  const adoptions = new Map();
  for (const a of plan.adopt) adoptions.set(`${a.rowId}::${a.fillId}`, a.tradeId);
  const added = new Map();
  for (const a of plan.apply) added.set(a.rowId, [...(added.get(a.rowId) || []), a.fill]);

  const out = rows.map(r => {
    const extra = added.get(r.id) || [];
    const fills = (r.fills || []).map(f => {
      const id = adoptions.get(`${r.id}::${f.id}`);
      return id ? { ...f, tradeId: id } : f;
    });
    return (extra.length || fills !== r.fills) ? { ...r, fills: [...fills, ...extra] } : r;
  });
  for (const c of plan.creates) out.push({ ...c, fills: added.get(c.id) || [] });
  return out;
}

// ── The gate ──────────────────────────────────────────────────────────────────
// Re-derive what the plan produced and hold it against the Open Positions section of the SAME
// statement. A symbol the statement no longer lists must come out flat; one it lists must agree on
// quantity, and on cost basis unless the row has already acknowledged a divergence.
//
// This is the check that makes ingestion safe to run unattended. It is applied to the whole batch
// first; when roots fail, partialBatch (below) holds exactly those roots back and re-verifies the
// rest on its own, so what is written is always a set of roots that each reconcile in full.
export function verify(after = [], positions = [], { derive, roots = null, asOf = null } = {}) {
  const problems = [];
  const byRoot = new Map();
  for (const p of positions) byRoot.set(instrumentKey(p.root, p.currency), p);
  // `roots` are ROOTS (planTouches has no currency to give), so a batch touching ASML verifies both
  // listings — conservative in the right direction: it checks more, never less.
  const touched = roots ? new Set([...roots].map(matchKey)) : null;

  // GROUPED BY ROOT, because the statement has ONE line per lot and the console can have several
  // rows for it — a rolled-out contract and the one that replaced it are two rows and one position.
  // Checking each row against that single line failed the closed leg for holding nothing, which is
  // precisely what a closed leg is supposed to hold, and rejected an otherwise correct batch.
  const rowsByRoot = new Map();
  for (const r of after) {
    const key = consoleKey(r);
    if (touched && !touched.has(keyRoot(key))) continue;
    rowsByRoot.set(key, [...(rowsByRoot.get(key) || []), r]);
  }

  // Every key the console holds, plus every statement key whose root the batch touched — so a
  // listing the statement has and the console lacks is still checked.
  const stmtTouched = [...byRoot.keys()].filter(k => !touched || touched.has(keyRoot(k)));
  for (const key of new Set([...rowsByRoot.keys(), ...stmtTouched])) {
    if (touched && !touched.has(keyRoot(key))) continue;
    const rows = (rowsByRoot.get(key) || []).map(r => ({ r, d: derive(r) }));
    const open = rows.filter(x => x.d.status !== 'closed');
    // ── COMPARED AS OF THE STATEMENT'S OWN DAY ────────────────────────────────
    // The statement's position list describes one past day. The console keeps trading after it is
    // cut, so its LIVE quantity is the wrong side of the comparison — and getting it wrong here is
    // expensive, because this is the gate: a mismatch discards the entire batch and writes nothing.
    //
    // Measured on 2026-09-02: ASTX bought 500 on 09-01, sold 400 by hand on 09-02, 100 left. The
    // 09-01 statement says 500. Both correct, batch discarded. Undoing the fills dated after the
    // statement puts both sides on the same day, which tightens the check rather than loosening it
    // — a row whose rewind does NOT land on the statement's figure still fails, and now says so
    // with the rewound number attached.
    // Each row as the statement's day saw it: fills truncated to asOf and re-derived. Rows that
    // have not moved since return null and contribute their live figures unchanged.
    const asOfRows = open.map(x => ({ ...x, back: asOfState(x.r, asOf, derive) }));
    const qty = asOfRows.reduce((a, x) => a + ((x.back?.qty ?? x.d.qty) || 0), 0);
    const live = open.reduce((a, x) => a + (x.d.qty || 0), 0);
    const p = byRoot.get(key);
    if (!p) {
      if (qty > 0) problems.push({ root: key, ids: open.map(x => x.r.id), why: 'the statement does not list this position, but the fills leave it open', console: qty });
      continue;
    }
    if (!rows.length) { problems.push({ root: key, why: 'the statement lists this position but nothing in the console holds it after applying' }); continue; }
    // DIRECTION IS PART OF THE MATCH. The console keeps quantity as a magnitude with the side in
    // its own field, and the statement signs it — so comparing Math.abs() to Math.abs() said a
    // console LONG of 300 agreed with a broker SHORT of 300. That is the one disagreement this gate
    // exists to catch and the only one it could not see, because both sides had thrown the sign
    // away before they met.
    const stmtSide = Number(p.qty) < 0 ? 'short' : 'long';
    const rowSides = [...new Set(open.map(x => sideOf(x.r) ?? 'long'))];
    if (qty > 0 && !(rowSides.length === 1 && rowSides[0] === stmtSide)) {
      problems.push({ root: key, ids: open.map(x => x.r.id),
        why: rowSides.length > 1
          ? 'the console holds this symbol in both directions at once, so it cannot be matched to the statement\'s single line'
          : `direction does not match the statement — the console holds this ${rowSides[0].toUpperCase()}, the statement reports it ${stmtSide.toUpperCase()}`,
        console: qty, consoleSide: rowSides.length > 1 ? rowSides : rowSides[0],
        ibkr: Math.abs(p.qty), ibkrSide: stmtSide });
      continue;
    }
    if (Math.abs(qty - Math.abs(p.qty)) > 1e-6) {
      problems.push({ root: key, ids: open.map(x => x.r.id),
        why: asOf && qty !== live
          ? `quantity does not match the statement after applying, even rewound to ${asOf}`
          : 'quantity does not match the statement after applying',
        console: qty, ibkr: Math.abs(p.qty), ...(qty === live ? {} : { liveNow: live }) });
      continue;
    }
    // Cost basis is only comparable when ONE row holds the position. Two open rows in a symbol are
    // two trades with two averages, and the statement's single blended figure is not either of them.
    if (open.length !== 1) continue;
    const { r, d, back } = asOfRows[0];
    const acked = Number(r.costBasisAck);
    // THE COST HAD TO MOVE WITH THE QUANTITY. Rewinding one and not the other was the remaining
    // hole: a BUY after the statement leaves the quantity reconciling and the average sitting
    // somewhere the statement never claimed, and the batch is discarded on a figure nobody
    // disagrees about. Measured on a post-statement add: 9.67 against the statement's 9.20.
    const avg = back?.avgCost ?? d.avgCost;
    const ok = avg != null && p.costBasisPrice != null &&
      (Math.abs(avg - p.costBasisPrice) <= Math.abs(p.costBasisPrice) * (COST_TOLERANCE_PCT / 100) + 1e-9 ||
       (Number.isFinite(acked) && Math.abs(acked - p.costBasisPrice) <= Math.abs(p.costBasisPrice) * 0.0001));
    if (!ok) problems.push({ root: key, id: r.id, why: 'cost basis does not match the statement after applying', console: avg, ibkr: p.costBasisPrice });
  }
  return { ok: problems.length === 0, problems };
}

// ── WHAT THE GATE IS ENTITLED TO JUDGE ───────────────────────────────────────
// Roots the plan CHANGES. Adoptions are deliberately absent, and leaving them in was a bug with
// teeth: on 2026-09-03 a batch that opened TQQQ and recorded two of its fills was discarded in
// full because ARM disagreed with the statement — and the plan's only involvement with ARM was
// matching five fills already entered by hand.
//
// An adoption stamps a tradeId onto an existing fill and touches nothing else (see applyPlan:
// `{ ...f, tradeId: id }`). No quantity moves, no price moves, so the position verify derives is
// identical before and after. Including that root can therefore only surface a divergence that
// existed BEFORE the batch and would still exist without it — and ARM's is the known one that
// costBasisAck exists for, where IBKR reports a partly-exited position on the lots it matched and
// the console reports average cost.
//
// The gate is there to catch a batch producing a state that contradicts the statement. A root the
// batch does not alter cannot be made to contradict it by the batch. That divergence still gets
// reported — reconcile lists ARM in `differs`, which is where a human is asked — it just no longer
// throws away unrelated work on its way there.
// ── PARTIAL WRITE (Stu, 12 Nov 2026: "yes, I'd like that change for the book writing") ─────────
// The gate above is whole-batch, and one position that does not reconcile used to hold back every
// fill in the statement (11 Nov: MES and MCL failed, so nothing else was written either). Instead,
// the roots that failed are HELD — their rows stay exactly as stored, adoption and plan both — and
// the rest of the batch is re-applied and re-verified on its own. It is written only if that second
// check passes; otherwise nothing is, as before. Roots never mix: a plan entry belongs to one root.
//   rows         the console rows as stored
//   adoptedRows  the same rows after same-day adoption (may be `rows` itself)
//   plan         planTrades' answer; problems: verify's problems on the full batch
// → null when nothing failed, else { plan, rows, gate, held: [root…], changes }
export function partialBatch({ rows = [], adoptedRows = rows, plan, problems = [], positions = [], derive, asOf = null, adoptionRoots = [] }) {
  const held = new Set((problems || []).map(p => matchKey(keyRoot(p.root))).filter(Boolean));
  if (!held.size || !plan) return null;
  const keep = (root) => root != null && !held.has(matchKey(root));
  const apply = plan.apply.filter(a => keep(a.root));
  const live = new Set(apply.map(a => a.rowId));
  const part = { ...plan, adopt: plan.adopt.filter(a => keep(a.root)), apply, creates: plan.creates.filter(c => live.has(c.id)) };
  // Held roots go back to their stored rows, so a same-day adoption on them waits too.
  const stored = new Map(rows.map(r => [r.id, r]));
  const base = adoptedRows.map(r => (held.has(keyRoot(consoleKey(r))) && stored.has(r.id) ? stored.get(r.id) : r));
  const adoptedKept = base.filter(r => stored.has(r.id) && stored.get(r.id) !== r).length;
  const after = applyPlan(base, part);
  const roots = [...new Set([...planTouches(part), ...adoptionRoots])].filter(keep);
  const gate = verify(after, positions, { derive, roots, asOf });
  return { plan: part, rows: after, gate, held: [...held], changes: part.adopt.length + part.apply.length + part.creates.length + adoptedKept };
}

export const planTouches = (plan) => [...new Set([
  ...plan.apply.map(a => a.root), ...plan.creates.map(c => c.symbol),
].filter(Boolean))];

// `forChannel` drops the adoption count. A fill the statement matched to one you had already
// entered changed nothing you did not already know, and a daily "matched 2 already entered by hand"
// is a notification about the absence of news.
export function summariseTrades(plan, { forChannel = false } = {}) {
  const bits = [];
  const roots = (xs) => [...new Set(xs)].join(', ');
  if (plan.creates.length) bits.push(`opened ${roots(plan.creates.map(c => c.symbol))}`);
  if (plan.apply.length) bits.push(`recorded ${plan.apply.length} fill${plan.apply.length === 1 ? '' : 's'} (${roots(plan.apply.map(a => a.root))})`);
  if (plan.adopt.length && !forChannel) bits.push(`matched ${plan.adopt.length} already entered by hand`);
  if (plan.report.length) bits.push(`${plan.report.length} left for you (${roots(plan.report.map(r => r.root))})`);
  // Day trades are not news — they are the thing the console deliberately does not hold, and saying
  // "skipped 14 scalps" every morning is a daily reminder of a decision already made.
  return bits.join(' · ');
}

// ── EVERYTHING THE CONSOLE NEVER SAW ─────────────────────────────────────────
// READ ONLY. This computes and returns; it writes nothing, stores nothing, and has no card. It
// exists because the console is deliberately a SWING book — day trades, scalps, options and cash
// legs are all filtered out on the way in — and that filtering is lossy by design. `skipped` counts
// them and throws the trades themselves away, so the question "what did all the trading that never
// reached the book actually do" had no answer anywhere in the system.
//
// Deliberately NOT the day-trade filter. Everything absent from the console is in scope: single-day
// round trips, multi-day round trips the planner reports but does not file, options, cash, and
// anything that fell before a watermark. The console's own rows are the only exclusion, matched on
// trade id, so a trade cannot appear both as a console fill and as an unrecorded one.
//
// Round trips are cut by lib/positions.js — the same splitter and the same P&L engine the console
// runs on — rather than a second implementation. Buy 200, sell 200, buy 600 three weeks later is
// two trades that share a ticker, and getting that boundary wrong is how a win rate becomes
// fiction.
export function unrecordedTrades(rows = [], trades = [], { since = null, splitIntoTrades, derivePosition } = {}) {
  // A default parameter does not fire on an explicit null, and both of these arrive from a parsed
  // payload that can legitimately be empty. Normalised rather than trusted.
  const rowList = Array.isArray(rows) ? rows : [];
  const tradeList = Array.isArray(trades) ? trades : [];
  const known = new Set();
  for (const r of rowList) for (const f of (r?.fills || [])) if (f.tradeId) known.add(String(f.tradeId));

  const all = [...tradeList].sort((a, b) => String(a.date).localeCompare(String(b.date)));
  // COVERAGE FIRST. "All-time" means whatever the Flex Query was configured to return, and a
  // summary that silently covers six weeks when the reader believes it covers six months is worse
  // than no summary. The window actually found is reported before any figure computed inside it.
  const dates = all.map(t => t.date).filter(Boolean).sort();
  const coverage = {
    earliest: dates[0] || null, latest: dates[dates.length - 1] || null,
    tradesInStatement: all.length, requestedSince: since || null,
  };

  const mine = all.filter(t => !known.has(t.tradeId) && (!since || t.date >= since));

  // ── ONE CONTRACT, NOT ONE TICKER ──────────────────────────────────────────
  // Grouped by root, this was wrong in the most expensive way available: it reported a number.
  //
  // Measured on the real statement 2026-09-08. Every QQQ option strike, every expiry, AND QQQ the
  // ETF share line collapsed into one "position" keyed "QQQ" — so a 15-lot put bought at 6.82 was
  // closed against a 12-lot sale at 730.55, which is the ETF price. That produced a single
  // +$7,250 "trade" at +7090%, an oversell the average-cost engine had to clamp, and 89% of the
  // reported total. The leftover bucket had the same group at 112 fills across a dozen contracts.
  //
  // parseTrades already solved this one level down: it qualifies every trade id with the contract
  // id, and its own comment explains why — "a futures roll placed as a combo is one order against
  // two contracts, so the bare id would make the Oct sell and the Dec buy the same trade". The
  // same reasoning applies to grouping, and this did not apply it.
  //
  // The contract id is the segment after the colon. Symbol is the fallback: it is the full OSI
  // contract for an option, so it separates strikes and expiries even where no conid was served.
  const contractOf = (t) => {
    const id = String(t.tradeId || '');
    const i = id.indexOf(':');
    const conid = i >= 0 ? id.slice(i + 1) : '';
    return conid || t.symbol || matchKey(t.root) || t.root || 'unknown';
  };
  const byContract = new Map();
  for (const t of mine) {
    const k = contractOf(t);
    byContract.set(k, [...(byContract.get(k) || []), t]);
  }

  const trips = [], leftovers = [];
  for (const [key, ts] of byContract) {
    // Direction from the FIRST fill: a symbol first sold was opened short. Guessing long would
    // invert every P&L on the short side, which is the failure lib/side.js exists to prevent.
    const side = ts[0].side === 'sell' ? 'short' : 'long';
    // THE CONTRACT MULTIPLIER, which was not being passed at all. An option controls 100 shares
    // and a micro gold future ten ounces, so every P&L on this list was reported at x1: the MGC
    // round trip read $170.91 against a true $1,709.08, and it looked exactly as confident as a
    // correct figure. lib/flex.js already names this failure for margined rows with no multiplier;
    // this path simply never asked for one. A contract is one instrument, so the multiplier is the
    // group's, not a per-fill value.
    const multiplier = Number(ts[0].multiplier) > 0 ? Number(ts[0].multiplier) : 1;
    const fills = ts.map(t => ({ side: t.side, qty: t.qty, price: t.price, date: t.date, tradeId: t.tradeId }));
    for (const seg of splitIntoTrades(fills, { side })) {
      const d = derivePosition(seg, { side, multiplier });
      const row = {
        root: ts[0].root, symbol: ts[0].symbol, key, side, kind: classOf(ts[0]), multiplier,
        opened: seg[0].date, closed: seg[seg.length - 1].date,
        days: [...new Set(seg.map(f => f.date))].length,
        sameDay: [...new Set(seg.map(f => f.date))].length === 1,
        qty: d.bought, avgIn: d.avgEntry, avgOut: d.avgExit,
        pnl: d.realized, pnlPct: d.realizedPct,
        commission: +ts.filter(t => seg.some(s => s.tradeId === t.tradeId)).reduce((a, t) => a + (t.commission || 0), 0).toFixed(2),
        fills: seg.length, status: d.status,
        // The average-cost engine CLAMPS a close larger than the open position and warns. A
        // clamped segment is a grouping failure or a missing fill, not a result, and it was
        // producing the largest "profit" on the list — so the warning travels with the row rather
        // than staying inside the deriver where nobody sees it.
        ...(d.warnings?.length ? { warnings: d.warnings } : {}),
        trades: seg.map(f => ({ tradeId: f.tradeId, side: f.side, qty: f.qty, price: f.price, date: f.date })),
      };
      // A segment still open at the end of the window has no realised result to score. It is a
      // position, not a trade, and averaging it into a win rate would be counting a coin still in
      // the air. Reported separately rather than dropped.
      (d.status === 'closed' ? trips : leftovers).push(row);
    }
  }
  trips.sort((a, b) => String(a.closed).localeCompare(String(b.closed)));

  const wins = trips.filter(t => t.pnl > 0), losses = trips.filter(t => t.pnl < 0);
  const sum = (xs, f) => +xs.reduce((a, x) => a + f(x), 0).toFixed(2);
  const byMonth = {};
  for (const t of trips) {
    const m = String(t.closed).slice(0, 7);
    byMonth[m] = byMonth[m] || { trades: 0, pnl: 0, wins: 0 };
    byMonth[m].trades++; byMonth[m].pnl = +(byMonth[m].pnl + t.pnl).toFixed(2);
    if (t.pnl > 0) byMonth[m].wins++;
  }
  const bySymbol = {};
  for (const t of trips) {
    bySymbol[t.root] = bySymbol[t.root] || { trades: 0, pnl: 0, wins: 0 };
    bySymbol[t.root].trades++; bySymbol[t.root].pnl = +(bySymbol[t.root].pnl + t.pnl).toFixed(2);
    if (t.pnl > 0) bySymbol[t.root].wins++;
  }

  return {
    coverage,
    excluded: { alreadyInConsole: all.length - all.filter(t => !known.has(t.tradeId)).length,
                beforeSince: since ? all.filter(t => !known.has(t.tradeId) && t.date < since).length : 0 },
    totals: {
      closedTrades: trips.length, stillOpen: leftovers.length,
      pnl: sum(trips, t => t.pnl),
      commission: sum(trips, t => t.commission),
      wins: wins.length, losses: losses.length,
      // Scratches are neither. Counting them as losses flatters nothing and counting them as wins
      // flatters everything, so the denominator is decided rather than assumed.
      scratches: trips.length - wins.length - losses.length,
      winRate: (wins.length + losses.length) > 0 ? +((wins.length / (wins.length + losses.length)) * 100).toFixed(1) : null,
      avgWin: wins.length ? +(sum(wins, t => t.pnl) / wins.length).toFixed(2) : null,
      avgLoss: losses.length ? +(sum(losses, t => t.pnl) / losses.length).toFixed(2) : null,
      best: trips.length ? trips.reduce((a, b) => (b.pnl > a.pnl ? b : a)) : null,
      worst: trips.length ? trips.reduce((a, b) => (b.pnl < a.pnl ? b : a)) : null,
      sameDayTrips: trips.filter(t => t.sameDay).length,
    },
    byMonth, bySymbol, trips, leftovers,
  };
}
