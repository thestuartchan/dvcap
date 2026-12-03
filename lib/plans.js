// lib/plans.js — one plan per trade, matched to IBKR's fills without a console click (book revamp,
// 3 Dec 2026).
//
// THE PLAN. Written by Claude when a trade is staged (the Book connector's put_plan, or the journal
// inbox's ?kind=plan): the thesis, the legs, the size, the limit, stop, take-profit, "wrong if" and
// time stop, where it came from (own or crown) and the Trading Ideas card it answers.
//
// THE MATCH. IBKR's live positions arrive as snapshots (lib/ibkrPositions.js); what moved between two
// snapshots is what IBKR filled. A plan matches when every one of its contracts moved by the same
// whole number of plan units, in the plan's direction, within 3 US sessions of staging. Fewer units
// than planned is a partial fill and the plan stays open for the rest.
//
// ON A MATCH: the plan's rules join the close check (deskPositions, in put_desk_rules' shape), the
// position shows its plan on get_positions, and the Trading Ideas card is flipped to taken (an
// ideaUpdate, written by the routine: the card lives in a Claude artifact dvcap cannot reach).
//
// EXCEPTIONS, for the Relay Inbox: a fill no plan explains, a plan with no fill after 3 sessions, and
// a planned position IBKR has closed while its plan is still open.
//
// Pure. Stu can edit any plan (put_plan with its id): an edited plan is marked manual and only an
// IBKR change on its contracts moves it again. Tools inform, never restrict.
import { contractKeyOf, contractLabel } from './ibkrPositions.js';
import { journalOnlyOption } from './dayTradeJournal.js';
import { isTradingDay } from './journalInbox.js';

export const PLANS_KEY = 'dvcap:plans:v1';
export const MATCH_SESSIONS = 3;
export const MAX_LEGS = 4;
export const PLAN_STATES = Object.freeze(['open', 'partial', 'filled', 'lapsed', 'closed', 'cancelled']);
const LIVE = new Set(['open', 'partial']);
const EPS = 1e-6;

const num = (v) => (v == null || v === '' || !Number.isFinite(+v)) ? null : +v;
const str = (v, n) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null);
const isoDay = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v.trim()) ? v.trim() : null);
const isoAt = (v) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null);
const currencyOf = (symbol, fallback) => (/\.HK$/i.test(symbol) ? 'HKD' : /\.AE$/i.test(symbol) ? 'AED' : /\.T$/i.test(symbol) ? 'JPY' : String(fallback || 'USD').toUpperCase());

// ── THE PLAN, VALIDATED ──
export function validatePlan(body, { now = new Date().toISOString(), id = null } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, error: 'a plan is an object' };
  const legsIn = Array.isArray(body.legs) ? body.legs : null;
  if (!legsIn || !legsIn.length || legsIn.length > MAX_LEGS) return { ok: false, error: `legs: 1 to ${MAX_LEGS}` };
  const currency = str(body.currency, 3);
  const legs = [];
  for (const l of legsIn) {
    const symbol = str(l?.symbol, 16)?.toUpperCase();
    if (!symbol) return { ok: false, error: 'every leg needs a symbol' };
    const side = /^(long|buy)$/i.test(String(l?.side || '')) ? 'long' : /^(short|sell)$/i.test(String(l?.side || '')) ? 'short' : null;
    if (!side) return { ok: false, error: 'every leg needs a side: long or short' };
    const ratio = num(l?.ratio) ?? 1;
    if (!(ratio > 0 && ratio <= 20)) return { ok: false, error: 'ratio: 1 to 20' };
    const right = /^[CP]$/i.test(String(l?.right || '')) ? String(l.right).toUpperCase() : /^(call|put)$/i.test(String(l?.right || '')) ? String(l.right)[0].toUpperCase() : null;
    const kind = right ? 'option' : l?.kind === 'future' ? 'future' : 'stock';
    const leg = { kind, symbol, side, ratio, ...(l?.conid != null ? { conid: String(l.conid).slice(0, 20) } : {}) };
    if (kind === 'option') {
      const strike = num(l?.strike), expiry = isoDay(l?.expiry);
      if (!(strike > 0) || !expiry) return { ok: false, error: 'an option leg needs strike and expiry (YYYY-MM-DD)' };
      Object.assign(leg, { right, strike, expiry });
    } else leg.currency = currencyOf(symbol, l?.currency || currency);
    legs.push(leg);
  }
  const qty = num(body.qty);
  if (!(qty > 0)) return { ok: false, error: 'qty must be above 0 (contracts of the combo, or shares)' };
  const source = body.source === 'crown' ? 'crown' : 'own';
  const rule = (v) => (v == null ? null : typeof v === 'object' ? { level: num(v.level), symbol: str(v.symbol, 40), cond: str(v.cond, 20), text: str(v.text, 140) } : num(v) != null ? { level: num(v) } : { text: str(String(v), 140) });
  const plan = {
    id: str(body.id, 40) || id || `pl${Date.parse(now).toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    ideaId: str(body.ideaId, 80), source, sleeve: str(body.sleeve, 24), thesis: str(body.thesis, 600),
    legs, qty, limit: num(body.limit), stop: rule(body.stop), tp: rule(body.tp), wrongIf: rule(body.wrongIf),
    timeStop: isoDay(body.timeStop), symbol: str(body.symbol, 40),           // TradingView ticker the levels are on, if not the position's value
    stagedAt: isoAt(body.stagedAt) || now, ibkrInstructionId: str(body.ibkrInstructionId, 40),
    state: 'open', filled: 0, history: [],
  };
  return { ok: true, plan };
}

// The plan's contracts, each with its signed quantity per plan unit.
export function planContracts(plan) {
  return (plan?.legs || []).map(l => ({ key: contractKeyOf(l), label: contractLabel(l), per: (l.side === 'short' ? -1 : 1) * (l.ratio || 1), leg: l }));
}

// Stu's edit (same id): keeps state and fills, takes the new terms, marks it manual.
export function mergePlan(existing, incoming, { now = new Date().toISOString() } = {}) {
  if (!existing) return incoming;
  const keep = { state: existing.state, filled: existing.filled, history: existing.history || [], stagedAt: existing.stagedAt, filledAt: existing.filledAt, closedAt: existing.closedAt };
  const state = PLAN_STATES.includes(incoming?.stateOverride) ? incoming.stateOverride : keep.state;
  return { ...incoming, ...keep, state, manual: true, editedAt: now };
}

// ── US SESSIONS BETWEEN TWO INSTANTS (New York dates) ──
const nyDay = (iso) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(iso));
export function sessionsSince(fromIso, toIso, holidays = []) {
  let d = nyDay(fromIso), n = 0;
  const end = nyDay(toIso);
  for (let g = 0; g < 400 && d < end; g++) {
    const t = new Date(`${d}T12:00:00Z`); t.setUTCDate(t.getUTCDate() + 1); d = t.toISOString().slice(0, 10);
    if (isTradingDay(d, holidays)) n++;
  }
  return n;
}

// ── THE MATCH ──
// plans: { id: plan }. delta: lib/ibkrPositions.js snapshotDelta(prev, next). held: Map(key → qty) of
// the new snapshot. Returns the updated plans and what to tell.
export function matchPlans(plans = {}, { delta = [], held = new Map(), at = new Date().toISOString(), holidays = [] } = {}) {
  const out = Object.fromEntries(Object.entries(plans).map(([k, p]) => [k, { ...p, history: [...(p.history || [])] }]));
  const left = new Map(delta.map(d => [d.key, { ...d }]));
  const matched = [], exceptions = [], ideaUpdates = [];
  const live = Object.values(out).filter(p => LIVE.has(p.state)).sort((a, b) => String(a.stagedAt).localeCompare(String(b.stagedAt)));
  for (const p of live) {
    if (Date.parse(p.stagedAt) > Date.parse(at)) continue;
    if (p.state === 'open' && sessionsSince(p.stagedAt, at, holidays) > MATCH_SESSIONS) continue;   // lapses below
    const cs = planContracts(p);
    const units = cs.map(c => (left.get(c.key)?.change ?? 0) / c.per);
    const n = units[0];
    if (!(n > EPS) || units.some(u => Math.abs(u - n) > EPS) || Math.abs(n - Math.round(n)) > EPS) continue;
    const take = Math.min(Math.round(n), +(p.qty - p.filled).toFixed(6));
    if (!(take > 0)) continue;
    for (const c of cs) { const e = left.get(c.key); e.change = +(e.change - take * c.per).toFixed(6); }
    p.filled = +(p.filled + take).toFixed(6);
    p.state = p.filled >= p.qty - EPS ? 'filled' : 'partial';
    p.filledAt = p.filledAt || at;
    p.history.push({ at, event: 'fill', units: take });
    matched.push({ planId: p.id, units: take, state: p.state, contracts: cs.map(c => c.label) });
    if (p.ideaId && p.history.filter(h => h.event === 'fill').length === 1) ideaUpdates.push({ ideaId: p.ideaId, taken: true, status: 'taken', confirmed: true, confirmedAt: at });
  }
  // A fill no plan explains: a position opened or grown. Closes and trims need no plan; near-dated QQQ
  // options are the day-trading journal's.
  const unplanned = [...left.values()].filter(d => Math.abs(d.change) > EPS && Math.abs(d.now) > Math.abs(d.now - d.change) + EPS)
    .filter(d => !(d.kind === 'option' && journalOnlyOption(d.key.slice(2).split('|')[0], { expiry: d.key.split('|')[1], opened: at.slice(0, 10) })));
  const byRoot = new Map();
  for (const d of unplanned) { const r = d.key.slice(2).split('|')[0]; byRoot.set(r, [...(byRoot.get(r) || []), d]); }
  for (const [root, ds] of byRoot) exceptions.push({ type: 'filled-no-plan', root, at, contracts: ds.map(d => ({ contract: d.label, change: d.change, now: d.now })),
    note: 'IBKR filled this and no staged plan explains it: stage a plan (put_plan) or say it is a day trade' });
  // A plan with no fill after 3 sessions.
  for (const p of Object.values(out)) {
    if (p.state !== 'open' || sessionsSince(p.stagedAt, at, holidays) <= MATCH_SESSIONS) continue;
    p.state = 'lapsed'; p.history.push({ at, event: 'lapsed' });
    exceptions.push({ type: 'plan-no-fill', planId: p.id, ideaId: p.ideaId || null, at, contracts: planContracts(p).map(c => c.label),
      note: `staged ${p.stagedAt.slice(0, 10)}, no fill in ${MATCH_SESSIONS} sessions: lapsed (re-stage it to keep it live)` });
  }
  // A planned position IBKR has closed.
  for (const p of Object.values(out)) {
    if (!(p.state === 'filled' || p.state === 'partial')) continue;
    const cs = planContracts(p);
    if (cs.some(c => Math.abs(held.get(c.key) ?? 0) > EPS)) continue;
    p.state = 'closed'; p.closedAt = at; p.history.push({ at, event: 'closed at IBKR' });
    exceptions.push({ type: 'closed-plan-open', planId: p.id, ideaId: p.ideaId || null, at, contracts: cs.map(c => c.label),
      note: 'closed in IBKR while its plan was still open: plan closed, its rules leave the close check' });
  }
  return { plans: out, matched, exceptions, ideaUpdates };
}

// ── THE PLAN'S RULES, AS THE DESK WRITES THEM ──
// put_desk_rules' position shape, for the close check (api/tradecard.js deskRulesCheck). dvcapId is
// the console row that holds the plan's contracts, when there is one: rules without a symbol are
// judged on that row's value.
export function planDeskPositions(plans = {}, { rowFor = () => null } = {}) {
  const out = [];
  for (const p of Object.values(plans)) {
    if (!(p.state === 'filled' || p.state === 'partial')) continue;
    const rules = [];
    const add = (id, kind, r, cond = null) => {
      if (!r) return;
      rules.push({ id, kind, text: r.text || `${kind} ${r.level ?? ''}`.trim(), level: r.level ?? null, symbol: r.symbol || p.symbol || null, cond: r.cond || cond, cadence: 'daily', source: 'stu' });
    };
    add('plan-stop', 'stop', p.stop);
    add('plan-tp', 'tp', p.tp);
    add('plan-wrong', 'exit', p.wrongIf);
    if (p.timeStop) rules.push({ id: 'plan-time', kind: 'exit', text: `time stop ${p.timeStop}`, level: null, symbol: null, cond: `date ${p.timeStop}`, cadence: 'daily', source: 'stu' });
    if (!rules.length) continue;
    const first = p.legs[0];
    out.push({ deskId: `plan-${p.id}`, dvcapId: rowFor(p) || null, name: `${first.symbol} plan`, group: null, side: first.side === 'short' && p.legs.length === 1 ? 'short' : 'long', rules });
  }
  return out;
}

// What get_positions shows of a plan on a position.
export const planView = (p) => p ? ({ id: p.id, thesis: p.thesis, stop: p.stop, tp: p.tp, wrongIf: p.wrongIf, timeStop: p.timeStop, source: p.source, sleeve: p.sleeve, ideaId: p.ideaId, state: p.state, filled: p.filled, qty: p.qty }) : null;

// Which plan a position carries: the console's own choice first (row.planId: a plan id, or null for
// none — a correction in the console wins), else the live or filled plan whose contracts it holds.
export function planForPosition(position, plans = {}, keysOf) {
  if (position.planId === null) return null;
  if (typeof position.planId === 'string') return plans[position.planId] || null;
  const mine = new Set(keysOf(position));
  const cands = Object.values(plans).filter(p => p.state === 'filled' || p.state === 'partial')
    .filter(p => { const ks = planContracts(p).map(c => c.key); return ks.length && ks.every(k => mine.has(k)); });
  return cands.sort((a, b) => String(b.filledAt || '').localeCompare(String(a.filledAt || '')))[0] || null;
}
