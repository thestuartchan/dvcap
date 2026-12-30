// lib/tradeJournal.js — dvcap is the trade journal (Stu, 10 Dec 2026: "streamline journaling so
// there's no disconnect. dvcap is the record; every page reads from it").
//
// ONE ENTRY PER CLOSED TRADE, every instrument and holding period, from data dvcap already holds:
//   • a console row that closed (lib/positions.js derivePosition status 'closed') is one entry: the
//     swing, the hold, the hedge, the spread with its partial exits. The console is reconciled from
//     the Flex statement, so IBKR is right; a rolled leg is not a trade of its own (applyRolls folds
//     it into the row that replaced it, and that row is the entry).
//   • a round trip the console never held (a scalp, a 0DTE, a journal-only QQQ/SPY option) is one
//     entry, cut flat to flat per contract from the Flex statement's orders (roundTripsFromFlex). The
//     same day rule as before (lib/dayTradeJournal.js journalReason) says which are day trades.
//   • history before CUTOVER is the Day Trading Journal artifact's own record, imported once
//     (lib/journalBook.js importArtifact), so the months already reviewed keep their exact numbers.
//
// WHAT STU WRITES: a lesson (≤ 200 characters) and tags, plus the copy marks. Everything else is
// filled in: the plan the trade was staged with (lib/plans.js), R against the plan's risk, the Desk
// rules that fired while it was open, and for an option held under a session the Daily Read call of
// that morning (the Signal Board snapshot row).
//
// Pure. Private: entries hold P&L, sizes and Stu's words. Never posted to Discord or anywhere public.
import { journalReason, withSessionDates, nyDate, contractKey, contractLabel, USD_PER, REVIEW_REASON, FEED_FROM, journalOnlyOption } from './dayTradeJournal.js';
import { planContracts } from './plans.js';
import { contractKeyOf } from './ibkrPositions.js';
import { nyEpochMs } from './sameDayFills.js';
import { legsOf, underlyingOf } from './instruments.js';
import { sleeveOfRow } from './sleeves.js';
import { HOLD_DEFAULTS } from './holdTypes.js';
import { sleeveOn } from './daySleeve.js';

export const JOURNAL_FROM = FEED_FROM;
export const ONE_R_USD = HOLD_DEFAULTS.oneR;          // Stu's 1R when no plan says otherwise
export const KINDS = Object.freeze(['day', 'swing', 'hold', 'hedge', 'family']);
export const LESSON_MAX = 200;
export const TAGS_MAX = 8;
export const TAG_MAX = 24;
export const FROM_MAX = 60;
// A swing becomes a hold when it was held this long (and no sleeve said otherwise).
export const HOLD_MIN_DAYS = 30;

const num = (v) => (v == null || v === '' || !Number.isFinite(+v)) ? null : +v;
const r2 = (v) => (v == null || !Number.isFinite(+v) ? null : Math.round(+v * 100) / 100);
const sig = (v) => (v == null || !Number.isFinite(+v) ? null : +(+v).toPrecision(8));
const idSafe = (s) => String(s || '').replace(/[^A-Za-z0-9_.~:@+-]/g, '').slice(0, 120) || 'x';
const isoDay = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);
const daysBetween = (a, b) => (a && b ? Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 864e5) : null);
export const usdOf = (amount, ccy, fx = USD_PER) => {
  const rate = fx[String(ccy || 'USD').toUpperCase()];
  return amount == null || rate == null ? null : r2(amount * rate);
};

// ── 1. ROUND TRIPS THE CONSOLE NEVER HELD, FROM THE FLEX STATEMENT ─────────────────────────────
// `fills`: lib/flexTrades.js parseTrades rows (normalised Flex orders; the price has the commission
// folded in). `positions`: the statement's open positions at the END of the window the fills cover,
// so each contract's walk starts from the position the window began with (now less what the window
// did) and a round trip is cut flat to flat in IBKR's real position — never a scalp on top of a
// held position, which moved a tracked position the console has.
const KIND_OF = { STK: 'stock', OPT: 'option', FOP: 'option', FUT: 'future' };
const signed = (f) => (f.side === 'buy' ? f.qty : -f.qty);
export const fillTimeIso = (f) => {
  const ms = nyEpochMs(f?.time);
  return ms != null ? new Date(ms).toISOString() : (isoDay(f?.date) ? `${f.date}T16:00:00.000Z` : null);
};
const contractOf = (f) => (f.right ? { root: String(f.root || '').split(/\s+/)[0], expiry: f.expiry, right: f.right, strike: f.strike } : null);

// startFlat: the same-day report has no positions beside it, so today's walk starts flat and only
// a run that opens and comes back flat inside today's fills is a (provisional) round trip.
export function roundTripsFromFlex(fills = [], positions = [], { since = JOURNAL_FROM, fx = USD_PER, startFlat = false } = {}) {
  // A multi-contract order is a spread (or a combo roll): the console's, never one of these.
  const conidsByOrder = new Map();
  for (const f of fills) if (f.orderId) conidsByOrder.set(f.orderId, (conidsByOrder.get(f.orderId) || new Set()).add(f.conid || f.symbol));
  // An exercise or assignment books the option leaving at 0 and the delivery under book trades the
  // same day: its value went into the delivery, so neither is a round trip with a P&L of its own.
  const deliveries = new Set(fills.filter(f => /BookTrade/i.test(f.transactionType || '') && /^(STK|FUT)$/.test(f.assetCategory)).map(f => `${f.root}|${f.date}`));
  const kept = fills.filter(f => KIND_OF[f.assetCategory] && f.conid && num(f.qty) > 0 && num(f.price) != null
    && (conidsByOrder.get(f.orderId)?.size || 0) <= 1);
  const byConid = new Map();
  for (const f of kept) byConid.set(f.conid, [...(byConid.get(f.conid) || []), f]);
  const held = new Map();
  for (const p of positions) if (p?.conid) held.set(String(p.conid), (held.get(String(p.conid)) || 0) + (num(p.qty) || 0));
  const out = [];
  for (const [conid, fs] of byConid) {
    fs.sort((a, b) => String(fillTimeIso(a)).localeCompare(String(fillTimeIso(b))) || String(a.tradeId).localeCompare(String(b.tradeId)));
    const windowNet = fs.reduce((a, f) => a + signed(f), 0);
    let net = startFlat ? 0 : (held.get(String(conid)) || 0) - windowNet, cur = null;
    for (const f of fs) {
      if (Math.abs(net) < 1e-9) cur = [];
      if (cur) cur.push(f);
      net += signed(f);
      if (Math.abs(net) > 1e-9) continue;
      // A walk that began on a fill marked closing was closing something held from before the window.
      const opener = cur?.[0];
      const bad = !cur?.length || /^C/.test(String(opener.openClose || '')) || cur.every(x => num(x.rawPrice) === 0)
        || cur.some(x => /BookTrade/i.test(x.transactionType || '') && num(x.rawPrice) === 0 && deliveries.has(`${x.root}|${x.date}`));
      if (!bad) {
        const rt = flexRoundTrip(cur, fx);
        if (!since || rt.date >= since) out.push(rt);
      }
      cur = null;
    }
  }
  return out.sort((a, b) => String(a.openedAt).localeCompare(String(b.openedAt)));
}

function flexRoundTrip(fs, fx) {
  const first = fs[0], last = fs.at(-1);
  const side = first.side === 'buy' ? 'long' : 'short';
  const opening = side === 'long' ? 'buy' : 'sell';
  const ins = fs.filter(f => f.side === opening), outs = fs.filter(f => f.side !== opening);
  const mult = num(first.multiplier) || 1;
  const vwap = (xs, k) => { const q = xs.reduce((a, f) => a + f.qty, 0); return q > 0 ? sig(xs.reduce((a, f) => a + f.qty * (num(f[k]) ?? num(f.price)), 0) / q) : null; };
  // The price carries the commission (lib/flexTrades.js normalise), so cash in less cash out is the
  // round trip's P&L after costs — the figure IBKR realises.
  const cash = (xs) => xs.reduce((a, f) => a + f.qty * f.price * mult, 0);
  const pnl = side === 'long' ? cash(outs) - cash(ins) : cash(ins) - cash(outs);
  const fees = fs.reduce((a, f) => a + (num(f.commission) || 0), 0);
  const c = contractOf(first);
  const label = c && contractKey(c) ? contractLabel(c) : null;
  const openedAt = fillTimeIso(first), closedAt = fillTimeIso(last);
  const date0 = nyDate(openedAt) || first.date;
  const kind = KIND_OF[first.assetCategory];
  const ccy = String(first.currency || 'USD').toUpperCase();
  // A currency with no fixed rate (USD_PER) converts at IBKR's own rate on the closing fill.
  const ibFx = num(last.fxRateToBase) > 0 ? num(last.fxRateToBase) : null;
  const rt = {
    id: idSafe(`fx-${first.tradeId}`), venue: 'IBKR', source: 'flex', kind, instrument: kind,
    symbol: label || first.root || first.symbol, underlying: first.root || first.symbol, contract: label,
    dte: c?.expiry && date0 ? daysBetween(date0, c.expiry) : null,
    side, openedAt, closedAt, date: date0, closeDate: nyDate(closedAt) || last.date,
    holdMin: openedAt && closedAt ? Math.round((Date.parse(closedAt) - Date.parse(openedAt)) / 60000) : null,
    fills: fs.length, qty: +ins.reduce((a, f) => a + f.qty, 0).toFixed(8), multiplier: mult,
    avgIn: vwap(ins, 'rawPrice'), avgOut: vwap(outs, 'rawPrice'),
    pnl: r2(pnl), ccy, pnlUsd: usdOf(pnl, ccy, fx) ?? (ibFx ? r2(pnl * ibFx) : null), ...(usdOf(pnl, ccy, fx) == null && ibFx ? { fxUsd: ibFx, fxSource: 'IBKR fxRateToBase' } : {}), fees: r2(fees),
    tradeIds: fs.map(f => f.tradeId), orderIds: [...new Set(fs.map(f => f.orderId).filter(Boolean))],
    ...(outs.some(f => num(f.rawPrice) === 0) ? { expired: true } : {}),
  };
  const dated = withSessionDates(rt);
  // journalReason reads the instrument as `kind`; the entry's kind is the trade kind (kindOf).
  return { ...dated, reason: journalReason(dated), kind: null };
}

// Which round trips are entries: the day trades, plus a held-back option on a journal-only root
// (QQQ/SPY within a week) — the console never takes those, so nothing else would record them.
// Every other held-overnight round trip is on a console row, and that row is the entry.
export function dayEntriesOf(roundTrips = []) {
  return roundTrips.filter(rt => rt.reason && (rt.reason !== REVIEW_REASON
    || (rt.instrument === 'option' && journalOnlyOption(rt.underlying, { expiry: rt.contract?.split(' ')[1], opened: rt.date }))));
}

// ── 2. A CLOSED CONSOLE ROW ────────────────────────────────────────────────────────────────────
// `row`: a console row with `derived` (applyRolls already applied). The entry's dates are the
// fills' dates (the console keeps no times), so holdMin counts whole days.
export function entryFromRow(row, { fx = USD_PER } = {}) {
  const d = row?.derived;
  if (!d || d.status !== 'closed' || d.rolledInto) return null;
  const fills = (Array.isArray(row.fills) ? row.fills : []).filter(f => f && (f.side === 'buy' || f.side === 'sell'));
  if (!fills.length) return null;
  const dates = fills.map(f => isoDay(f.date)).filter(Boolean).sort();
  const opened = isoDay(d.firstDate) || dates[0], closed = dates.at(-1);
  const legs = legsOf(row);
  const option = legs.length > 0;
  const side = d.side === 'short' ? 'short' : 'long';
  const openSide = side === 'long' ? 'buy' : 'sell';
  const vw = (xs) => { const q = xs.reduce((a, f) => a + (num(f.qty) || 0), 0); return q > 0 ? sig(xs.reduce((a, f) => a + (num(f.qty) || 0) * (num(f.price) || 0), 0) / q) : null; };
  const ccy = String(row.currency || 'USD').toUpperCase();
  const mult = num(d.multiplier) ?? num(row.multiplier) ?? 1;
  const symbol = String(option ? (underlyingOf(row) || row.symbol) : row.symbol || '').toUpperCase();
  return {
    id: idSafe(`cr-${row.id}`), venue: 'IBKR', source: 'console', rowId: String(row.id),
    kind: null,                                  // set by kindOf
    instrument: option ? (legs.length > 1 ? 'option spread' : 'option') : row.margined ? 'future' : 'stock',
    symbol, underlying: symbol,
    structure: option ? legs.map(l => `${l.side === 'short' ? '-' : '+'}${num(l.ratio) ?? 1} ${isoDay(l.expiry) || ''} ${num(l.strike)}${l.right || ''}`.trim()).join(' / ') : null,
    legs: option ? legs.map(l => ({ right: l.right, strike: num(l.strike), expiry: isoDay(l.expiry), side: l.side, ratio: num(l.ratio) ?? 1 })) : [],
    side, openedAt: opened ? `${opened}T00:00:00.000Z` : null, closedAt: closed ? `${closed}T00:00:00.000Z` : null,
    date: opened, closeDate: closed, holdMin: opened && closed ? daysBetween(opened, closed) * 1440 : null,
    fills: fills.length, qty: num(d.bought), multiplier: mult,
    avgIn: vw(fills.filter(f => f.side === openSide)), avgOut: vw(fills.filter(f => f.side !== openSide)),
    // Commission is in each fill's price (the console's convention), and a roll chain's legs are in.
    pnl: r2(d.realized), ccy, pnlUsd: usdOf(d.realized, ccy, fx),
    scaleOuts: Array.isArray(d.scaleOuts) ? d.scaleOuts.slice(0, 12) : [],
    exits: fills.filter(f => f.side !== openSide).map(f => ({ date: isoDay(f.date), qty: num(f.qty), price: sig(f.price) })),
    tradeIds: fills.map(f => f.tradeId).filter(Boolean),
    ...(d.rollLegs?.length ? { rollLegs: d.rollLegs } : {}),
    planId: row.planId === null ? null : typeof row.planId === 'string' ? row.planId : undefined,
    tags: [...(row.tag ? [String(row.tag)] : []), ...(Array.isArray(row.tags) ? row.tags.map(String) : [])].slice(0, 8),
    sleeve: sleeveOfRow(row),
  };
}

// ── 3. THE KIND ────────────────────────────────────────────────────────────────────────────────
// day: the day rule (same session, or an option opened at 0–1 DTE carried a night); for a console
// row, opened and closed the same day. family: the plan's sleeve or the row's tag says so. hedge:
// the hedge and Nikkei-short sleeves. hold: the long, UAE and cash sleeves, or a swing kept
// HOLD_MIN_DAYS or more. swing: the rest.
export function kindOf(entry, plan = null) {
  if (entry.source !== 'console' && entry.reason) return 'day';
  const fam = /family/i;
  if (fam.test(plan?.sleeve || '') || (entry.tags || []).some(t => fam.test(t))) return 'family';
  // A card opened and closed the same day is a day trade, unless the console calls it a swing: a
  // split-off part of a swing carries the split's date as its open date.
  if (entry.source === 'console' && entry.date && entry.date === entry.closeDate && !(entry.tags || []).includes('swing')) return 'day';
  if (/hedge/i.test(plan?.sleeve || '') || entry.sleeve === 'hedges' || entry.sleeve === 'nikkei') return 'hedge';
  if (['long', 'uae', 'cash'].includes(entry.sleeve) || /hold|income/i.test(plan?.sleeve || '')) return 'hold';
  const days = daysBetween(entry.date, entry.closeDate);
  if (days != null && days >= HOLD_MIN_DAYS) return 'hold';
  return 'swing';
}

// ── 4. THE PLAN ────────────────────────────────────────────────────────────────────────────────
// The console's own choice first (row.planId: an id, or null for none — a correction wins). Else the
// plan whose every contract the entry traded, filled at least in part, staged no later than the day
// the entry opened (one session of grace for a fill booked before the stage), the most recent first.
// A plan that filled part of its size (3,340 of 10,000) carries filledPct.
// In lib/ibkrPositions.js contractKeyOf's spelling, the one the plans are keyed by.
const entryKeys = (e) => {
  if (e.legs?.length) return e.legs.map(l => contractKeyOf({ kind: 'option', symbol: e.underlying, right: l.right, strike: l.strike, expiry: l.expiry }));
  if (e.contract) { const [root, expiry, sk] = e.contract.split(' '); return [contractKeyOf({ kind: 'option', symbol: root, right: sk?.slice(-1), strike: num(sk?.slice(0, -1)), expiry })]; }
  const kind = e.instrument === 'future' ? 'future' : 'stock';
  return [contractKeyOf({ kind, symbol: e.underlying || e.symbol, currency: e.ccy })];
};
export function planFor(entry, plans = {}) {
  if (entry.planId === null) return null;
  if (typeof entry.planId === 'string' && plans[entry.planId]) return plans[entry.planId];
  const mine = new Set(entryKeys(entry));
  const opened = entry.date || '';
  const cands = Object.values(plans || {}).filter(p => (num(p.filled) || 0) > 0 && p.state !== 'cancelled')
    .filter(p => { const ks = planContracts(p).map(c => c.key); return ks.length && ks.every(k => mine.has(k)); })
    .filter(p => !opened || String(p.stagedAt || '').slice(0, 10) <= addDay(opened, 1));
  return cands.sort((a, b) => String(b.stagedAt || '').localeCompare(String(a.stagedAt || '')))[0] || null;
}
const addDay = (d, n) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
// A Position Desk card's rules as a plan, for an entry no staged plan matched: the first stop and
// take-profit (level, the symbol it is judged on, Stu's wording) and the stop or exit text as the
// "wrong if". A card with no rules is no plan.
export function deskPlanOf(pos, at = null) {
  const rules = Array.isArray(pos?.rules) ? pos.rules : [];
  if (!pos?.deskId || !rules.length) return null;
  const pick = (k) => { const r = rules.find(x => x.kind === k); return r ? { level: num(r.level), symbol: r.symbol || null, text: r.text || null } : null; };
  const wrong = rules.filter(r => r.kind === 'stop' || r.kind === 'exit').map(r => r.text).filter(Boolean);
  return { id: `desk:${pos.deskId}`, deskId: pos.deskId, source: 'desk', stagedAt: at, thesis: null,
    wrongIf: wrong.length ? wrong.join('; ').slice(0, 280) : null, stop: pick('stop'), tp: pick('tp') };
}
export const planSummary = (p) => p ? ({
  planId: p.id, deskId: p.deskId || null, thesis: p.thesis || null, wrongIf: p.wrongIf || null, stop: p.stop || null, tp: p.tp || null,
  sleeve: p.sleeve || null, source: p.source || null, stagedAt: p.stagedAt || null, ideaId: p.ideaId || null,
  qty: num(p.qty), filled: num(p.filled), filledPct: num(p.qty) > 0 ? Math.round((num(p.filled) || 0) / p.qty * 100) : null,
}) : null;

// IBKR IS RIGHT: the entry shows the fills, and says where the plan disagrees with them.
export function planMismatch(entry, plan) {
  if (!plan) return null;
  const notes = [];
  const planSide = plan.legs?.length === 1 ? plan.legs[0].side : null;
  if (planSide && entry.side && planSide !== entry.side && !(entry.legs?.length > 1)) notes.push(`plan was ${planSide}, IBKR filled ${entry.side}`);
  if (num(plan.qty) > 0 && num(entry.qty) > 0 && entry.qty > plan.qty + 1e-6) notes.push(`IBKR filled ${entry.qty}, the plan was ${plan.qty}`);
  return notes.length ? notes.join('; ') : null;
}

// ── 5. R ───────────────────────────────────────────────────────────────────────────────────────
// pnlUsd ÷ the risk the plan took: (entry − stop) × size on a share or future whose stop is on its
// own price; the debit paid on a long option or debit spread; the width less the credit on a credit
// spread. With no plan, or a plan whose risk cannot be read, Stu's 1R ($2,000) — except a day trade
// closed while a day-trading sleeve row was in force (lib/daySleeve.js, 29 Dec 2026): that row's 1R
// (its capital × risk %), so a June trade at the small sleeve is measured on the 1R of the time.
export function plannedRisk(entry, plan, { sleeves = [] } = {}) {
  const qty = num(entry.qty), mult = num(entry.multiplier) || 1, avg = num(entry.avgIn);
  const rate = USD_PER[String(entry.ccy || 'USD').toUpperCase()] ?? (num(entry.fxUsd) > 0 ? num(entry.fxUsd) : null);
  if (plan && qty > 0 && avg != null && rate != null) {
    const stop = num(plan.stop?.level);
    const option = String(entry.instrument || '').startsWith('option') || entry.legs?.length || entry.contract;
    if (!option && stop != null && !plan.stop?.symbol && !plan.symbol) {
      const per = Math.abs(avg - stop);
      if (per > 0) return { usd: r2(per * qty * mult * rate), basis: 'plan stop' };
    }
    if (option) {
      const legs = entry.legs || [];
      const strikes = legs.map(l => num(l.strike)).filter(v => v != null);
      const width = legs.length === 2 && strikes.length === 2 ? Math.abs(strikes[0] - strikes[1]) : null;
      if (entry.side === 'long' && avg > 0) return { usd: r2(avg * qty * mult * rate), basis: 'debit paid' };
      if (entry.side === 'short' && width != null && width > avg) return { usd: r2((width - avg) * qty * mult * rate), basis: 'spread width less credit' };
    }
  }
  const why = plan ? 'the plan\'s risk could not be read' : 'no plan';
  const s = entry.kind === 'day' && entry.closeDate ? sleeveOn(sleeves, entry.closeDate) : null;
  if (s?.oneR > 0) return { usd: s.oneR, basis: `1R: the day-trading sleeve from ${s.from} (${why})` };
  return { usd: ONE_R_USD, basis: `1R: ${why}` };
}
export const rOf = (pnlUsd, risk) => (pnlUsd == null || !(risk?.usd > 0) ? null : +(pnlUsd / risk.usd).toFixed(2));

// ── 6. CONTEXT ─────────────────────────────────────────────────────────────────────────────────
// That morning's Daily Read call, for an option held under one session: the Signal Board snapshot
// row whose trade day (target) is the day the trade opened.
export function dayContext(entry, snapshotRows = []) {
  if (entry.kind !== 'day' || !(String(entry.instrument || '').startsWith('option') || entry.contract)) return null;
  const row = snapshotRows.find(r => r?.target === entry.date) || snapshotRows.find(r => r?.date === entry.date && !r?.target);
  if (!row) return null;
  const call = (t) => (row.call?.[t] ? { medianR: row.call[t].median_r ?? null, p1: row.call[t].p1 ?? null, zone: row.call[t].zone ?? null } : null);
  return { date: row.date, target: row.target ?? null, plans: row.plans?.verdict ?? null, plansP: row.plans?.p ?? null,
           QQQ: call('QQQ'), SPY: call('SPY'), cushionPct: num(row.rows?.cushion?.v), lean: row.lean ?? null };
}
// The Desk rules that fired while the position was open: hits recorded at the 16:20 close check
// (lib/journalBook.js recordRuleHits) for the entry's console row, between its open and close.
export function ruleHitsFor(entry, hits = {}) {
  if (!entry.rowId) return [];
  return (hits[entry.rowId] || []).filter(h => (!entry.date || h.date >= entry.date) && (!entry.closeDate || h.date <= entry.closeDate))
    .map(h => ({ date: h.date, rule: h.ruleId, kind: h.kind, state: h.state, text: h.text || null }));
}
// The rule set in force on the day the trade closed: the latest adopted on or before it.
export function ruleSetFor(entry, ruleSets = []) {
  const on = [...ruleSets].filter(r => r.date && r.date <= (entry.closeDate || '')).sort((a, b) => a.date.localeCompare(b.date)).at(-1);
  return on ? { id: on.id, name: on.name, date: on.date } : null;
}

// ── 7. STU'S FIELDS ────────────────────────────────────────────────────────────────────────────
export function validateNote(args = {}) {
  const id = typeof args.id === 'string' ? args.id.trim().slice(0, 120) : '';
  if (!id) return { error: 'id is required (the journal entry id)' };
  const allowed = new Set(['id', 'lesson', 'tags', 'copy', 'from', 'notCopy']);
  const extra = Object.keys(args).filter(k => !allowed.has(k));
  if (extra.length) return { error: `unknown argument: ${extra[0]}` };
  const out = { id };
  if (args.lesson !== undefined) {
    if (args.lesson !== null && typeof args.lesson !== 'string') return { error: 'lesson is text' };
    const l = String(args.lesson ?? '').trim();
    if (l.length > LESSON_MAX) return { error: `lesson: at most ${LESSON_MAX} characters (${l.length} sent)` };
    out.lesson = l || null;
  }
  if (args.tags !== undefined) {
    if (!Array.isArray(args.tags)) return { error: 'tags is a list of words' };
    const tags = [...new Set(args.tags.map(t => String(t || '').trim().toLowerCase().replace(/\s+/g, '-').slice(0, TAG_MAX)).filter(Boolean))];
    if (tags.length > TAGS_MAX) return { error: `at most ${TAGS_MAX} tags` };
    out.tags = tags;
  }
  if (args.copy !== undefined) out.copy = !!args.copy;
  if (args.notCopy !== undefined) out.notCopy = !!args.notCopy;
  if (args.from !== undefined) out.from = String(args.from || '').trim().slice(0, FROM_MAX);
  if (out.copy) out.notCopy = false;                       // a copy tick wins
  return { note: out };
}
export function validateRuleSet(args = {}) {
  const allowed = new Set(['id', 'date', 'name', 'note', 'delete']);
  const extra = Object.keys(args || {}).filter(k => !allowed.has(k));
  if (extra.length) return { error: `unknown argument: ${extra[0]}` };
  const id = typeof args.id === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(args.id) ? args.id : null;
  if (args.delete) return id ? { del: id } : { error: 'delete needs the rule set\'s id' };
  const date = isoDay(args.date);
  const name = typeof args.name === 'string' ? args.name.trim().slice(0, 80) : '';
  if (!date || !name) return { error: 'a rule set needs date (YYYY-MM-DD) and name' };
  return { ruleSet: { id: id || `rs${date.replace(/-/g, '')}${Math.random().toString(36).slice(2, 6)}`, date, name, note: typeof args.note === 'string' ? args.note.trim().slice(0, 600) : '' } };
}

// ── 8. THE STATS (the Day Trading Journal page's maths, kept here so there is one copy) ─────────
// stats: the tiles. riskStats: Sortino and max drawdown from each trading day's P&L (days with no
// closed trade are left out; there is no account size, so both are in dollars of P&L).
export function stats(all = []) {
  // A trade with no USD figure (no rate) is left out of every stat, not counted as $0; the summary
  // reports how many (`unconverted`).
  const ts = all.filter(t => t.pnlUsd != null);
  const n = ts.length, pnl = ts.map(t => t.pnlUsd || 0), wins = pnl.filter(v => v > 0), losses = pnl.filter(v => v < 0);
  const gw = wins.reduce((a, v) => a + v, 0), gl = losses.reduce((a, v) => a + v, 0), net = gw + gl;
  const days = new Set(ts.map(t => t.closeDate)).size;
  const rs = ts.map(t => t.r).filter(v => v != null);
  return { n, net: r2(net), wins: wins.length, losses: losses.length, winRate: n ? +(wins.length / n).toFixed(4) : null,
    pf: gl < 0 ? +(gw / -gl).toFixed(3) : (gw > 0 ? 'inf' : null),
    avgWin: wins.length ? r2(gw / wins.length) : null, avgLoss: losses.length ? r2(gl / losses.length) : null,
    perTrade: n ? r2(net / n) : null, days, perDay: days ? r2(net / days) : null,
    best: n ? r2(Math.max(...pnl)) : null, worst: n ? r2(Math.min(...pnl)) : null,
    avgR: rs.length ? +(rs.reduce((a, v) => a + v, 0) / rs.length).toFixed(2) : null, totalR: rs.length ? +rs.reduce((a, v) => a + v, 0).toFixed(2) : null };
}
export function riskStats(ts = []) {
  const byDay = new Map();
  for (const t of ts.filter(x => x.pnlUsd != null)) byDay.set(t.closeDate, (byDay.get(t.closeDate) || 0) + (t.pnlUsd || 0));
  const days = [...byDay.keys()].sort(), r = days.map(d => byDay.get(d)), n = r.length;
  let sortino = null;
  if (n >= 2) {
    const mean = r.reduce((a, v) => a + v, 0) / n, down = Math.sqrt(r.reduce((a, v) => a + Math.min(0, v) ** 2, 0) / n);
    sortino = down > 0 ? +(mean / down * Math.sqrt(252)).toFixed(2) : mean > 0 ? 'inf' : null;
  }
  let eq = 0, peak = 0, peakD = null, mdd = 0, from = null, to = -1, ddPeak = 0; const cum = [];
  r.forEach((v, i) => { eq += v; cum.push(eq); if (eq > peak) { peak = eq; peakD = days[i]; } if (eq - peak < mdd) { mdd = eq - peak; from = peakD; to = i; ddPeak = peak; } });
  const recovered = to >= 0 && cum.slice(to + 1).some(v => v >= ddPeak);
  return { days: n, sortino, maxDrawdown: r2(mdd), ddFrom: from, ddTo: to >= 0 ? days[to] : null, recovered };
}
// By rule set: each period from the day a set was adopted (sets adopted the same day are one), each
// compared with the one before on per-trade P&L.
export function byRuleSet(ts = [], ruleSets = [], { today = new Date().toISOString().slice(0, 10) } = {}) {
  if (!ts.length) return [];
  const g = new Map();
  for (const r of [...ruleSets].filter(r => r.date).sort((a, b) => a.date.localeCompare(b.date))) g.set(r.date, [...(g.get(r.date) || []), r.name]);
  const sets = [...g.entries()].map(([date, names], i) => ({ date, name: names.join(' + '), n: i + 1 }));
  const sorted = [...ts].sort((a, b) => String(a.closeDate).localeCompare(String(b.closeDate)));
  const first = sorted[0].closeDate, lastT = sorted.at(-1).closeDate, last = lastT > today ? lastT : today;
  const starts = sets.filter(r => r.date > first), lead = [...sets].reverse().find(r => r.date <= first);
  const per = [{ name: lead ? lead.name : 'Before any rule set', n: lead?.n ?? null, from: first, to: starts.length ? addDay(starts[0].date, -1) : last }];
  starts.forEach((r, k) => per.push({ name: r.name, n: r.n, from: r.date, to: k + 1 < starts.length ? addDay(starts[k + 1].date, -1) : last }));
  let prev = null;
  return per.map(p => {
    const st = stats(ts.filter(t => t.closeDate >= p.from && t.closeDate <= p.to));
    const delta = prev && st.n && prev.n ? r2(st.perTrade - prev.perTrade) : null;
    prev = st.n ? st : prev;
    return { ...p, open: p.to === last, trades: st.n, winRate: st.winRate, perTrade: st.perTrade, perDay: st.perDay, net: st.net, perTradeChange: delta };
  });
}
export function byTrader(ts = []) {
  const g = new Map();
  for (const t of ts.filter(t => t.copy)) { const k = t.from || 'Not named'; g.set(k, [...(g.get(k) || []), t]); }
  return [...g.entries()].map(([trader, xs]) => { const st = stats(xs); return { trader, trades: st.n, winRate: st.winRate, net: st.net }; })
    .sort((a, b) => b.net - a.net);
}
export function summaryOf(ts = [], ruleSets = [], { today } = {}) {
  const own = ts.filter(t => !t.copy);
  const st = stats(ts);
  return { ...st, ...riskStats(ts), own: { n: own.length, net: stats(own).net }, copy: { n: ts.length - own.length, net: r2((st.net || 0) - (stats(own).net || 0)) },
    byKind: Object.fromEntries(KINDS.map(k => [k, stats(ts.filter(t => t.kind === k))]).filter(([, s]) => s.n).map(([k, s]) => [k, { n: s.n, net: s.net, winRate: s.winRate }])),
    byRuleSet: byRuleSet(ts, ruleSets, { today }), byTrader: byTrader(ts),
    unconverted: ts.filter(t => t.pnlUsd == null && t.pnl != null).length };
}

// ── 9. ASSEMBLY ────────────────────────────────────────────────────────────────────────────────
// Stored entries (Flex round trips, the imported history) and the console's closed rows, joined
// with the plans, Stu's notes, rule sets, rule hits and the Signal Board rows. A note on an id with
// notCopy on a held-back option (REVIEW_REASON) takes it out, as the page did.
// The id as a page anchor: the shared nav's deep-link handler takes [A-Za-z0-9-] only, and entry ids
// carry ':' and '.' (Position Desk links #<anchor>).
export const anchorOf = (id) => `j-${String(id || '').replace(/[^A-Za-z0-9-]/g, '-')}`.slice(0, 130);
export const REVIEW_DAYS_LEFT = 14;
export function assemble({ stored = [], rows = [], provisional = [], plans = {}, notes = {}, ruleSets = [], hits = {}, snapshots = [], fx = USD_PER, today = null, cutover = null, deskPlans = {}, sleeves = [] } = {}) {
  // A held-back overnight option nobody ticked leaves REVIEW_DAYS_LEFT days after it closed, as the
  // weekly sync did; a copy tick keeps it.
  const reviewCutoff = today ? new Date(Date.parse(`${today}T12:00:00Z`) - REVIEW_DAYS_LEFT * 864e5).toISOString().slice(0, 10) : null;
  const byId = new Map();
  const consoleEntries = rows.map(r => entryFromRow(r, { fx })).filter(Boolean);
  // A console row whose every fill is inside a stored round trip is the same trade twice (a card
  // opened and taken flat the same day): the round trip, with its times, is kept.
  const inTrips = new Set(stored.flatMap(e => e.tradeIds || []));
  // Up to the cutover the imported Day Trading Journal is the record of same-day trades: it was built
  // from every IBKR round trip, so a console card opened and closed the same day, on a day the import
  // already holds a trade in that underlying, is one of those trades again (its ids differ, so the
  // check above can't see it). Kept only where the import has nothing for that underlying that day.
  const imported = new Set(stored.filter(e => e.source === 'artifact').map(e => `${e.closeDate}|${rootOf(e)}`));
  const coveredByImport = (e) => !!cutover && e.closeDate <= cutover && e.date === e.closeDate && imported.has(`${e.closeDate}|${rootOf(e)}`);
  for (const e of stored) byId.set(e.id, e);
  for (const e of consoleEntries) {
    if (e.tradeIds.length && e.tradeIds.every(t => inTrips.has(t))) continue;
    if (coveredByImport(e)) continue;
    byId.set(e.id, e);
  }
  for (const e of provisional) if (!byId.has(e.id)) byId.set(e.id, { ...e, provisional: true });
  const out = [];
  for (const e0 of byId.values()) {
    const n = notes[e0.id] || {};
    if (n.notCopy && !n.copy && e0.reason === REVIEW_REASON) continue;
    if (reviewCutoff && e0.reason === REVIEW_REASON && !n.copy && (e0.closeDate || '') < reviewCutoff) continue;
    // A staged plan first; else the Desk card the entry's console row was tracked under.
    const plan = planFor(e0, plans) || (e0.planId === null ? null : (e0.rowId && deskPlans[e0.rowId]) || null);
    const e = { ...e0, kind: KINDS.includes(e0.kind) ? e0.kind : kindOf(e0, plan) };
    const risk = plannedRisk(e, plan, { sleeves });
    const entry = {
      ...e, anchor: anchorOf(e.id),
      plan: planSummary(plan), planMismatch: planMismatch(e, plan),
      risk: risk.usd, rBasis: risk.basis, r: rOf(e.pnlUsd, risk),
      ruleHits: ruleHitsFor(e, hits), dayContext: dayContext(e, snapshots), ruleSet: ruleSetFor(e, ruleSets),
      copy: !!n.copy, from: n.from || '', notCopy: !!n.notCopy, lesson: n.lesson || null, noteTags: n.tags || [],
    };
    delete entry.planId;
    out.push(entry);
  }
  return out.sort((a, b) => String(a.closedAt || a.closeDate).localeCompare(String(b.closedAt || b.closeDate)));
}
// The underlying's root: "QQQ 2026-12-08 651C" → QQQ, "MCLZ6" stays as the card names it.
function rootOf(e) { return String(e.underlying || e.symbol || '').trim().split(/\s+/)[0].toUpperCase(); }
// The filter get_journal takes: close date in [from, to], kind, scope own|copy|all.
// kind, instrument, market, side: one value or a list (the Results page's multi-selects: everything
// but day trades, options only, the US and HK, shorts...). An empty list means all.
// Market is read from the trade's currency (marketOf).
const MARKET_OF = { USD: 'US', HKD: 'HK', AED: 'UAE', JPY: 'Japan', CNH: 'China', CNY: 'China' };
export const marketOf = (e) => MARKET_OF[String(e?.ccy || 'USD').toUpperCase()] || 'Other';
export const instrumentOf = (e) => (String(e?.instrument || '').startsWith('option') ? 'option' : e?.instrument === 'future' ? 'future' : 'stock');
const setOf = (v) => (Array.isArray(v) ? (v.length ? new Set(v) : null) : v ? new Set([v]) : null);
export function filterEntries(entries = [], { from = null, to = null, kind = null, scope = 'all', instrument = null, market = null, side = null } = {}) {
  const kinds = setOf(kind), insts = setOf(instrument), mkts = setOf(market), sides = setOf(side);
  return entries.filter(e => (!from || e.closeDate >= from) && (!to || e.closeDate <= to) && (!kinds || kinds.has(e.kind)) && (!insts || insts.has(instrumentOf(e)))
    && (!mkts || mkts.has(marketOf(e))) && (!sides || sides.has(e.side === 'short' ? 'short' : 'long'))
    && (scope === 'own' ? !e.copy : scope === 'copy' ? e.copy : true));
}
// Months a date range touches (YYYY-MM), for reading the month documents.
export function monthsBetween(from, to) {
  const out = [];
  let [y, m] = from.slice(0, 7).split('-').map(Number);
  const end = to.slice(0, 7);
  for (let g = 0; g < 240; g++) {
    const k = `${y}-${String(m).padStart(2, '0')}`;
    out.push(k);
    if (k >= end) break;
    m++; if (m > 12) { m = 1; y++; }
  }
  return out;
}

// ── 10. THE ARTIFACT'S RECORD, AS ENTRIES ──────────────────────────────────────────────────────
// weeks: [{week, trades:[…]}] as the artifact stored them; each trade becomes an entry as it was,
// source 'artifact' (its id is kept, so copy marks still point at it). Kind: day, as the artifact
// only kept day trades and ticked copy calls.
export function entriesFromArtifact(weeks = [], { until = null } = {}) {
  const out = [];
  for (const w of weeks) for (const t of (w?.trades || [])) {
    if (!t?.id || t.venue !== 'IBKR') continue;
    if (until && (t.closeDate || t.date) > until) continue;
    out.push({ ...t, source: 'artifact', importedFrom: 'day-trading-journal', instrument: t.kind, kind: 'day',
      underlying: t.underlying || t.symbol, symbol: t.symbol });
  }
  return out;
}
// Marks: {id: {copy, from, notCopy, at}} → notes. Rules: {id: {date, name, note}} → rule sets.
export function notesFromMarks(marks = {}) {
  const out = {};
  for (const [id, m] of Object.entries(marks || {})) {
    if (!m || typeof m !== 'object') continue;
    out[id] = { copy: !!m.copy, from: String(m.from || '').slice(0, FROM_MAX), notCopy: !!m.notCopy && !m.copy, at: m.at || null };
  }
  return out;
}
