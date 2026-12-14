// lib/deskRules.js — the Position Desk's rules, checked by dvcap at the US close.
//
// WHY (6 Nov 2026). The Desk's rules (stop, take-profit, add, exit, review; a level, a TradingView
// symbol and a condition) were checked once a night by a Claude task reading TradingView. That is a
// model doing arithmetic on a schedule it does not control. Code can do it on the close, every
// day, the same way every day, and say so the moment a rule is hit.
//
// HOW IT FLOWS. The Desk stays where rules are written. Whenever Stu saves one, the Desk page sends
// its rule list to dvcap through the book connector's put_desk_rules (the nightly Desk task sends it
// too, so a missed save heals the same day). dvcap keeps that MIRROR in Redis and, at 16:20 New York
// (the scheduler: after TradingView's 15-minute delay on US closes), prices every rule, records a
// state per rule, and posts newly hit rules to the private Discord channel. The Desk page and the
// nightly task read the states back through get_positions.
//
// WHAT IT DOES NOT DO. It never trades and never edits the Desk. A rule it cannot price (no level,
// no symbol and no dvcap mark, or a condition it does not know) is "unchecked" and left to the
// nightly task, which still runs.
//
// Pure: no I/O and no clock. The route (api/tradecard.js ?deskrules=1) fetches and stores.

export const DESK_RULES_KEY = 'dvcap:desk:rules:v1';      // the mirror the Desk sends
export const DESK_CHECKS_KEY = 'dvcap:desk:checks:v1';    // the last close's states
export const RULE_KINDS = Object.freeze(['add', 'tp', 'stop', 'exit', 'review']);
export const CONDS = Object.freeze(['cross_up', 'cross_down', 'close_above', 'close_below',
  'weekly_close_above', 'weekly_close_below', 'monthly_close_above', 'monthly_close_below']);
export const NEAR_ATR = 0.5;           // the Desk's own definition of "near a level"
export const NEAR_VALUE_PCT = 10;      // a rule on the position's own value (a spread's take-profit)
export const NEAR_NO_ATR_PCT = 1;      // a symbol whose ATR did not come back
const MAX_POSITIONS = 200, MAX_RULES = 20;

const num = (v) => (v == null || v === '' || !Number.isFinite(+v)) ? null : +v;
const str = (v, n) => (v == null ? null : String(v).slice(0, n));
const sig = (v) => (num(v) == null ? null : +(+v).toPrecision(6));
// A TradingView ticker as the Desk writes it: EXCHANGE:SYMBOL, a continuous future's "1!", digits
// for Hong Kong. Anything else is not a symbol dvcap will send to a quote service.
const TV_SYMBOL = /^[A-Z0-9_]{1,20}:[A-Z0-9._!&-]{1,24}$/;
// A ratio of two tickers, as the Desk writes pair rules (9 Nov 2026: "RSP/QQQ" was rejected, so the
// pair's stop fell back to the position's value and could never fire). Each leg may carry its
// exchange; a bare leg is resolved at quote time (ratioLegs / quoteRatio).
const LEG = '(?:[A-Z0-9_]{1,20}:)?[A-Z0-9._!&-]{1,24}';
const RATIO_SYMBOL = new RegExp(`^${LEG}/${LEG}$`);
export const isRatioSymbol = (s) => typeof s === 'string' && RATIO_SYMBOL.test(s);
export const ratioLegs = (s) => (isRatioSymbol(s) ? s.split('/') : null);

// ── THE MIRROR ───────────────────────────────────────────────────────────────
// What put_desk_rules accepts, field by field, so nothing else the Desk holds (thesis, history,
// alert ids, P&L) is stored here. Returns { mirror } or { error }.
export function normalizeMirror(input, { now = new Date().toISOString() } = {}) {
  const list = input?.positions;
  if (!Array.isArray(list)) return { error: 'positions must be an array' };
  if (list.length > MAX_POSITIONS) return { error: `at most ${MAX_POSITIONS} positions` };
  const positions = [];
  for (const p of list) {
    const deskId = str(p?.deskId, 64);
    if (!deskId) return { error: 'every position needs a deskId' };
    const rules = (Array.isArray(p?.rules) ? p.rules : []).slice(0, MAX_RULES).map(r => {
      const cond = typeof r?.cond === 'string' ? r.cond.trim() : '';
      const symbol = typeof r?.symbol === 'string' ? r.symbol.trim().toUpperCase().replace(/\s+/g, '') : '';
      const okSymbol = TV_SYMBOL.test(symbol) || RATIO_SYMBOL.test(symbol);
      return {
        id: str(r?.id, 40) || '',
        kind: RULE_KINDS.includes(r?.kind) ? r.kind : 'review',
        text: str(r?.text, 140) || '',
        level: num(r?.level),
        symbol: okSymbol ? symbol : null,
        // A symbol was given but is not one dvcap can price: say so, never judge the rule on the
        // position's value instead.
        ...(symbol && !okSymbol ? { badSymbol: str(symbol, 40) } : {}),
        cond: CONDS.includes(cond) || /^date \d{4}-\d{2}-\d{2}$/.test(cond) ? cond : null,
        cadence: ['daily', 'weekly', 'monthly', 'quarterly'].includes(r?.cadence) ? r.cadence : 'daily',
        source: r?.source === 'draft' ? 'draft' : 'stu',
      };
    }).filter(r => r.id);
    // An optional ticker for the position itself (not a rule's TradingView symbol): what dvcap links
    // it by when dvcapId is missing (linkDeskPositions). Tickers only.
    const sym = typeof p?.symbol === 'string' ? p.symbol.trim().toUpperCase() : '';
    positions.push({
      deskId, dvcapId: str(p?.dvcapId, 80), name: str(p?.name, 80) || deskId,
      ...(/^[A-Z0-9][A-Z0-9.]{0,14}$/.test(sym) ? { symbol: sym } : {}),
      group: str(p?.group, 16), side: p?.side === 'short' ? 'short' : p?.side === 'long' ? 'long' : null, rules,
    });
  }
  // Watch list (11 Nov 2026): tickers of active Trading Ideas, for the after-close flow check only.
  // Tickers alone, upper-cased, deduplicated; anything that is not a ticker is dropped.
  const watch = [...new Set((Array.isArray(input?.watch) ? input.watch : []).map(t => String(t || '').trim().toUpperCase())
    .filter(t => /^(?:[A-Z_]{1,20}:)?[A-Z][A-Z.]{0,5}$/.test(t)))].slice(0, 60);
  // Closed positions carry no live rules: they are not checked at the close. Their rules are kept
  // apart, for the trade journal to read as that trade's plan (lib/journalBook.js mergeDeskPlans).
  const closed = positions.filter(p => p.group === 'closed' && p.dvcapId && p.rules.length);
  return { mirror: { at: now, positions: positions.filter(p => p.group !== 'closed'), watch, ...(closed.length ? { closed } : {}) } };
}

// ── ONE RULE ─────────────────────────────────────────────────────────────────
// Which way a rule trips. A condition says so; without one, a stop or exit on a long trips below and
// a take-profit above (both flip on a short); anything else is not guessed.
export function directionOf(rule, side = null) {
  const c = rule?.cond || '';
  if (/above|cross_up/.test(c)) return 'above';
  if (/below|cross_down/.test(c)) return 'below';
  if (!side) return null;
  if (rule?.kind === 'stop' || rule?.kind === 'exit') return side === 'short' ? 'above' : 'below';
  if (rule?.kind === 'tp') return side === 'short' ? 'below' : 'above';
  return null;
}
// Weekly and monthly rules are judged only on the last session of the week or month.
export function dueToday(rule, { isWeekEnd = false, isMonthEnd = false } = {}) {
  const c = rule?.cond || '';
  if (/^monthly_/.test(c) || rule?.cadence === 'monthly' || rule?.cadence === 'quarterly') return isMonthEnd;
  if (/^weekly_/.test(c) || rule?.cadence === 'weekly') return isWeekEnd;
  return true;
}

const fmt = (v) => { const s = sig(v); return s == null ? '—' : s.toLocaleString('en-US', { maximumFractionDigits: 6 }); };

// ctx: { today, quote: {close, atr} for rule.symbol, mark: the dvcap position's value, side,
//        isWeekEnd, isMonthEnd }. → { state, price, note } with state hit | near | ok | due | unchecked
// | skip (not judged today: the previous state stands).
export function evaluateRule(rule, ctx = {}) {
  const c = rule?.cond || '';
  if (c.startsWith('date ')) {
    const d = c.slice(5);
    if (!ctx.today) return { state: 'unchecked', price: null, note: 'no date to compare' };
    if (ctx.today >= d) return { state: 'due', price: null, note: `due ${dayWord(d)}` };
    const days = Math.round((Date.parse(`${d}T12:00:00Z`) - Date.parse(`${ctx.today}T12:00:00Z`)) / 86400000);
    return { state: 'ok', price: null, note: `${days} day${days === 1 ? '' : 's'} to ${dayWord(d)}` };
  }
  if (!dueToday(rule, ctx)) return { state: 'skip', price: null, note: null };
  if (rule?.badSymbol) return { state: 'unchecked', price: null, note: `symbol ${rule.badSymbol} not understood: write it as EXCHANGE:TICKER or A/B` };
  const level = num(rule?.level);
  if (level == null) return { state: 'unchecked', price: null, note: 'no level' };
  const dir = directionOf(rule, ctx.side);
  if (!dir) return { state: 'unchecked', price: null, note: 'no condition: left to the nightly check' };
  const onSymbol = !!rule?.symbol;
  const price = onSymbol ? num(ctx.quote?.close) : num(ctx.mark);
  if (price == null) return { state: 'unchecked', price: null, note: onSymbol ? `no close for ${rule.symbol}` : 'no symbol and no dvcap mark' };
  const hit = dir === 'above' ? price > level : price < level;
  const gap = Math.abs(price - level);
  const atr = num(ctx.quote?.atr);
  const nearBy = onSymbol ? (atr ? NEAR_ATR * atr : Math.abs(level) * NEAR_NO_ATR_PCT / 100) : Math.abs(level) * NEAR_VALUE_PCT / 100;
  const state = hit ? 'hit' : gap <= nearBy ? 'near' : 'ok';
  const what = onSymbol ? 'close' : 'value';
  return { state, price: sig(price), note: `${what} ${fmt(price)}, ${fmt(gap)} ${price >= level ? 'above' : 'below'} ${fmt(level)}` };
}

// ── THE CLOSE ────────────────────────────────────────────────────────────────
// Every rule in the mirror, judged. quotes: { [symbol]: {close, atr} }; marks: { [dvcapId]: {mark,
// side} }; prev: the last run's checks (a "skip" keeps its state).
// closedToday: dvcap ids that IBKR's same-day report shows fully closed today (not in the book until
// tomorrow's statement): their rules are not judged, so a position sold today does not alert tonight.
export function runChecks(mirror, { quotes = {}, marks = {}, today, isWeekEnd = false, isMonthEnd = false, prev = null, closedToday = null, now = new Date().toISOString() } = {}) {
  const before = new Map();
  for (const p of (prev?.positions || [])) for (const r of (p.rules || [])) before.set(`${p.deskId}/${r.id}`, r);
  const positions = (mirror?.positions || []).map(p => {
    const m = p.dvcapId ? marks[p.dvcapId] : null;
    const side = p.side || m?.side || null;
    const closed = !!(p.dvcapId && closedToday?.has?.(p.dvcapId));
    const rules = p.rules.map(r => {
      const got = closed ? { state: 'closed', price: null, note: 'closed today (IBKR same-day report)' }
        : evaluateRule(r, { today, quote: r.symbol ? quotes[r.symbol] : null, mark: m?.mark, side, isWeekEnd, isMonthEnd });
      const was = before.get(`${p.deskId}/${r.id}`);
      if (got.state === 'skip') {
        return was ? { ...was, kind: r.kind, source: r.source, text: r.text } : { id: r.id, kind: r.kind, source: r.source, text: r.text, level: r.level, symbol: r.symbol, state: 'ok', price: null, note: 'judged on the period close', checkedAt: null };
      }
      return { id: r.id, kind: r.kind, source: r.source, text: r.text, level: r.level, symbol: r.symbol, ...got, checkedAt: now };
    });
    return { deskId: p.deskId, dvcapId: p.dvcapId, name: p.name, rules };
  });
  const all = positions.flatMap(p => p.rules);
  const count = (s) => all.filter(r => r.state === s).length;
  return { at: now, today, positions, counts: { hit: count('hit'), due: count('due'), near: count('near'), ok: count('ok'), unchecked: count('unchecked'), closed: count('closed') } };
}

// What is worth a message: a rule of Stu's (not a draft) that is hit or due tonight and was not
// last time. Near rules ride along as context, never on their own.
export function newHits(prev, next) {
  const was = new Map();
  for (const p of (prev?.positions || [])) for (const r of (p.rules || [])) was.set(`${p.deskId}/${r.id}`, r.state);
  const fresh = [], near = [];
  for (const p of (next?.positions || [])) for (const r of (p.rules || [])) {
    if (r.source !== 'stu') continue;
    const k = `${p.deskId}/${r.id}`;
    if ((r.state === 'hit' || r.state === 'due') && was.get(k) !== r.state) fresh.push({ name: p.name, deskId: p.deskId, rule: r });
    else if (r.state === 'near') near.push({ name: p.name, deskId: p.deskId, rule: r });
  }
  return { fresh, near };
}

const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayWord = (d) => { const t = new Date(`${d}T12:00:00Z`); return `${DOW.at(t.getUTCDay())} ${t.getUTCDate()} ${MON.at(t.getUTCMonth())}`; };
const KIND_WORD = { add: 'Add', tp: 'Take profit', stop: 'Stop', exit: 'Exit', review: 'Review' };
// The private channel's card (a Discord embed). Book data: this goes ONLY to DISCORD_PRIVATE_WEBHOOK.
// Red when a stop, exit or take-profit is hit; amber when only date rules are due. One field per
// newly hit rule (position as the field name, rule and the number underneath), near rules folded
// into one field at the end. Embed limits: 25 fields, 256-character names, 1,024-character values.
export const CARD_COLOUR = Object.freeze({ red: 0xe74c3c, amber: 0xf1c40f, green: 0x2ecc71 });
// `flowFor(x)` (step 12, optional): the name's UW flow line for the day, or null. Private card only.
export function deskAlertCard({ fresh = [], near = [] }, { today, now = new Date().toISOString(), flowFor = null } = {}) {
  if (!fresh.length) return null;
  const hit = fresh.filter(x => x.rule.state === 'hit').length, due = fresh.length - hit;
  const head = [hit ? `${hit} hit` : '', due ? `${due} due` : '', near.length ? `${near.length} near` : ''].filter(Boolean).join(' · ');
  // The kind word, then the rule's own text, without saying the kind twice ("Take profit · Take profit at…").
  const ruleLine = (r) => {
    const kind = KIND_WORD[r.kind] || r.kind || '';
    const text = String(r.text || '').trim();
    if (!text) return kind;
    return kind && text.toLowerCase().replace(/-/g, ' ').includes(kind.toLowerCase()) ? text : `${kind} · ${text}`;
  };
  // ONE SECTION PER POSITION (Stu, 12 Nov: "each one should feel like its own section"). Discord packs
  // fields tight, so each section ends with a blank line (a zero-width space keeps it from being trimmed).
  const GAP = '\n\u200b';
  const fields = fresh.slice(0, 20).map(x => ({
    name: `${x.rule.state === 'due' ? '⏰' : '🔴'} ${x.name}`.slice(0, 256),
    value: [`${ruleLine(x.rule)}${x.rule.note ? `\n**${x.rule.note}**` : ''}`, flowFor?.(x) || ''].filter(Boolean).join('\n').slice(0, 1024),
    inline: false,
  }));
  if (fresh.length > 20) fields.push({ name: `+${fresh.length - 20} more`, value: 'See the Position Desk', inline: false });
  // Near a level: one section per position, its rules beneath it (rule, then where it closed), so two
  // take-profits on one position read as one block. Discord allows 25 fields; the rest go to one line.
  if (near.length) {
    const groups = new Map();
    for (const x of near) { const k = x.deskId || x.name; if (!groups.has(k)) groups.set(k, { name: x.name, rules: [] }); groups.get(k).rules.push(x.rule); }
    const all = [...groups.values()];
    const room = Math.max(0, 24 - fields.length);
    const shown = all.slice(0, Math.min(10, room));
    for (const g of shown) fields.push({ name: `🟡 ${g.name}`.slice(0, 256),
      value: g.rules.map(r => `${ruleLine(r)}${r.note ? `\n*${r.note}*` : ''}`).join('\n\n').slice(0, 1000), inline: false });
    if (all.length > shown.length) fields.push({ name: `🟡 +${all.length - shown.length} more near a level`, value: 'See the Position Desk', inline: false });
  }
  // The gap after every section but the last.
  for (let i = 0; i < fields.length - 1; i++) fields[i].value = `${fields[i].value}${GAP}`.slice(0, 1024);
  return {
    embeds: [{
      title: `Desk rules at the close${today ? ` · ${dayWord(today)}` : ''}`,
      description: head,
      color: hit ? CARD_COLOUR.red : CARD_COLOUR.amber,
      fields,
      footer: { text: 'dvcap · checked 16:20 New York · private channel' },
      timestamp: now,
    }],
    allowed_mentions: { parse: [] },
  };
}

// What get_positions carries per Desk position: the states, keyed by deskId and dvcapId.
export function checksView(checks) {
  if (!checks?.positions) return null;
  return {
    at: checks.at, today: checks.today, counts: checks.counts,
    positions: checks.positions.map(p => ({ deskId: p.deskId, dvcapId: p.dvcapId,
      rules: p.rules.map(r => ({ id: r.id, state: r.state, price: r.price, note: r.note, checkedAt: r.checkedAt })) })),
  };
}

// Last session of the week and of the month, on the New York calendar (holidays: YYYY-MM-DD).
const addDays = (d, n) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const isSession = (d, holidays) => { const w = new Date(`${d}T12:00:00Z`).getUTCDay(); return w !== 0 && w !== 6 && !holidays.includes(d); };
export function periodEnds(today, holidays = []) {
  let next = addDays(today, 1);
  for (let i = 0; i < 10 && !isSession(next, holidays); i++) next = addDays(next, 1);
  const weekOf = (d) => { const t = new Date(`${d}T12:00:00Z`); const w = (t.getUTCDay() + 6) % 7; return addDays(d, -w); };
  return { isWeekEnd: weekOf(next) !== weekOf(today), isMonthEnd: next.slice(0, 7) !== today.slice(0, 7) };
}

// A ratio's close from its two legs (each EXCHANGE:TICKER, or a bare ticker tried on the usual US
// listings). quote: the one-symbol daily quote (lib/tradingview.js tvDaily). → {close, atr: null} or null.
export const BARE_LEG_EXCHANGES = Object.freeze(['AMEX', 'NASDAQ', 'NYSE', 'CBOE']);
export async function quoteRatio(symbol, quote) {
  const legs = ratioLegs(symbol);
  if (!legs) return null;
  const closes = [];
  for (const leg of legs) {
    let close = null;
    for (const s of leg.includes(':') ? [leg] : BARE_LEG_EXCHANGES.map(x => `${x}:${leg}`)) {
      const q = await quote(s).catch(() => null);
      if (q && Number.isFinite(q.close) && q.close > 0) { close = q.close; break; }
    }
    if (close == null) return null;
    closes.push(close);
  }
  return { close: closes[0] / closes[1], atr: null };
}

// Which book positions today's fills closed: book quantity + today's change (bookMcp attachToday) ≤ 0.
export function closedTodayIds(positions = []) {
  return new Set((positions || []).filter(p => p?.today && Number.isFinite(p.qty) && Number.isFinite(p.today.change) && p.qty + p.today.change <= 1e-9).map(p => p.id));
}

// ── LINKING A DESK POSITION THAT CAME WITHOUT ITS dvcapId (15 Dec 2026) ──────
// A rule judged on the position's own value needs its dvcap mark, which is keyed by dvcapId; a Desk
// position sent with dvcapId null was checked on its TradingView symbol only. When the id is missing,
// it is linked by ticker: the position's `symbol` if sent, else its deskId or the first word of its
// name read as a ticker ("abcd" → ABCD). It links only when exactly one open book position has that
// root (listing suffix ignored: ABCD ≡ ABCD.AE), and says so; two or more is left unlinked, with
// why, rather than guessed. Returns { mirror, linked: [{deskId, dvcapId, by}], unlinked: [{deskId, why}] }.
const rootOfTicker = (s) => { const b = String(s || '').trim().toUpperCase().split('.')[0]; return /^\d+$/.test(b) ? String(Number(b)) : b; };
export function linkDeskPositions(mirror, openPositions = []) {
  const byRoot = new Map();
  for (const p of openPositions) {
    const k = rootOfTicker(p?.symbol);
    if (!k) continue;
    byRoot.set(k, [...(byRoot.get(k) || []), p]);
  }
  const linked = [], unlinked = [];
  const positions = (mirror?.positions || []).map(p => {
    if (p.dvcapId) return p;
    const cands = [p.symbol, p.deskId, String(p.name || '').split(/\s+/)[0]].filter(Boolean).map(rootOfTicker).filter(c => /^[A-Z0-9]{1,15}$/.test(c));
    for (const c of [...new Set(cands)]) {
      const hits = byRoot.get(c) || [];
      if (hits.length === 1) {
        linked.push({ deskId: p.deskId, dvcapId: hits[0].id, by: c });
        return { ...p, dvcapId: hits[0].id, linkedBy: 'symbol' };
      }
      if (hits.length > 1) {
        unlinked.push({ deskId: p.deskId, why: `${hits.length} open positions in ${c}: send its dvcapId` });
        return p;
      }
    }
    unlinked.push({ deskId: p.deskId, why: 'no open position matches its ticker: send its dvcapId or symbol' });
    return p;
  });
  return { mirror: { ...mirror, positions }, linked, unlinked };
}
