// test/plans.test.mjs — one plan per trade, matched to IBKR's fills (lib/plans.js, lib/planStore.js,
// the Book connector's put_plan). Fake tickers, made-up figures.
import { validatePlan, planContracts, matchPlans, planDeskPositions, sessionsSince, planForPosition, mergePlan } from '../lib/plans.js';
import { storePlan } from '../lib/planStore.js';
import { snapshotDelta, snapshotContracts } from '../lib/ibkrPositions.js';
import { positionKeys } from '../lib/bookRecon.js';
import { normalizeMirror } from '../lib/deskRules.js';
import { bookRpc, positionView } from '../lib/bookMcp.js';
import { derivePosition } from '../lib/positions.js';

let pass = 0, fail = 0;
const eq = (n, g, w) => { const a = JSON.stringify(g), b = JSON.stringify(w);
  if (a === b) { pass++; console.log(`✅ ${n}`); } else { fail++; console.log(`❌ ${n}  got ${a} want ${b}`); } };

const STAGED = '2026-10-12T15:00:00.000Z';
const BODY = { source: 'own', sleeve: 'hedges', thesis: 'made-up thesis', ideaId: 'idea-zzz', qty: 2, limit: 6,
  legs: [{ symbol: 'ZZZ', right: 'P', strike: 100, expiry: '2027-03-19', side: 'long', ratio: 1 }, { symbol: 'ZZZ', right: 'P', strike: 80, expiry: '2027-03-19', side: 'short', ratio: 1 }],
  stop: 3, tp: { level: 15 }, wrongIf: { level: 130, symbol: 'NASDAQ:ZZZ', cond: 'close_above' }, timeStop: '2027-02-01', stagedAt: STAGED };

// ── VALIDATION ──
const v = validatePlan(BODY, { now: STAGED });
eq('a plan is read: legs, size, rules, source', [v.ok, v.plan.legs.length, v.plan.qty, v.plan.stop, v.plan.wrongIf.symbol, v.plan.state], [true, 2, 2, { level: 3 }, 'NASDAQ:ZZZ', 'open']);
eq('no legs: refused in words', validatePlan({ qty: 1 }).error, 'legs: 1 to 4');
eq('an option leg without expiry: refused', validatePlan({ qty: 1, legs: [{ symbol: 'ZZZ', right: 'C', strike: 5, side: 'long' }] }).ok, false);
eq('a share leg on a .HK symbol is in HKD', validatePlan({ qty: 100, legs: [{ symbol: '0123.HK', side: 'buy' }] }).plan.legs[0].currency, 'HKD');
eq('contracts per plan unit, signed', planContracts(v.plan).map(c => [c.key, c.per]), [['O:ZZZ|2027-03-19|P|100', 1], ['O:ZZZ|2027-03-19|P|80', -1]]);

// ── SNAPSHOTS ──
const pos = (key, qty, extra = {}) => ({ key, qty, label: key, kind: key.startsWith('O:') ? 'option' : 'stock', symbol: key.slice(2).split('|')[0], ...extra });
const S0 = { at: '2026-10-12T20:30:00Z', positions: [pos('S:ZZS|USD', 50)] };
const S1 = { at: '2026-10-13T20:30:00Z', positions: [pos('S:ZZS|USD', 50), pos('O:ZZZ|2027-03-19|P|100', 1), pos('O:ZZZ|2027-03-19|P|80', -1)] };
const S2 = { at: '2026-10-14T20:30:00Z', positions: [pos('S:ZZS|USD', 30), pos('O:ZZZ|2027-03-19|P|100', 2), pos('O:ZZZ|2027-03-19|P|80', -2), pos('S:ZZN|USD', 10)] };
const held = (s) => new Map([...snapshotContracts(s)].map(([k, e]) => [k, e.qty]));
const run = (plans, a, b) => matchPlans(plans, { delta: snapshotDelta(a, b), held: held(b), at: b.at });

let plans = { [v.plan.id]: v.plan };
{
  const m = run(plans, S0, S1);
  eq('one unit filled of two: partial, the plan stays open', [m.matched.map(x => [x.units, x.state]), m.exceptions.length], [[[1, 'partial']], 0]);
  eq('the idea card is flipped to taken on the first fill', m.ideaUpdates.map(u => [u.ideaId, u.status, u.confirmed]), [['idea-zzz', 'taken', true]]);
  plans = m.plans;
}
{
  const m = run(plans, S1, S2);
  eq('the second unit fills it', m.matched.map(x => [x.units, x.state]), [[1, 'filled']]);
  eq('…and the card is not flipped twice', m.ideaUpdates.length, 0);
  eq('a share line opened with no plan is an exception; a trim is not', m.exceptions.map(e => [e.type, e.root, e.contracts.map(c => c.change)]), [['filled-no-plan', 'ZZN', [10]]]);
  plans = m.plans;
}
{
  // Closed at IBKR while the plan is filled → closed, said once.
  const S3 = { at: '2026-10-20T20:30:00Z', positions: [pos('S:ZZS|USD', 30), pos('S:ZZN|USD', 10)] };
  const m = run(plans, S2, S3);
  eq('closed in IBKR while the plan was open: plan closed, said', [m.exceptions.map(e => e.type), m.plans[v.plan.id].state], [['closed-plan-open'], 'closed']);
  eq('…and only once', run(m.plans, S3, S3).exceptions.length, 0);
}
{
  // A plan nobody filled.
  const p = validatePlan({ ...BODY, ideaId: null, stagedAt: '2026-10-05T15:00:00Z' }).plan;
  eq('US sessions between two days', sessionsSince('2026-10-05T15:00:00Z', '2026-10-09T20:30:00Z'), 4);
  const m = matchPlans({ [p.id]: p }, { delta: [], held: new Map(), at: '2026-10-09T20:30:00Z' });
  eq('no fill after 3 sessions: lapsed, said', [m.exceptions.map(e => e.type), m.plans[p.id].state], [['plan-no-fill'], 'lapsed']);
  const late = matchPlans({ [p.id]: p }, { delta: snapshotDelta(S0, S1), held: held(S1), at: '2026-10-09T20:30:00Z' });
  eq('…and a fill after that window does not match it', late.matched.length, 0);
}
eq('a fill that does not move every leg alike is not this plan', run({ [v.plan.id]: v.plan }, S0, { at: S1.at, positions: [pos('S:ZZS|USD', 50), pos('O:ZZZ|2027-03-19|P|100', 1)] }).matched.length, 0);

// ── RULES INTO THE CLOSE CHECK ──
{
  const filled = { ...v.plan, state: 'filled', filled: 2 };
  const dp = planDeskPositions({ [filled.id]: filled }, { rowFor: () => 'row-sp' });
  eq('the plan\'s rules in put_desk_rules\' shape', dp[0].rules.map(r => [r.id, r.kind, r.level, r.symbol, r.cond]),
    [['plan-stop', 'stop', 3, null, null], ['plan-tp', 'tp', 15, null, null], ['plan-wrong', 'exit', 130, 'NASDAQ:ZZZ', 'close_above'], ['plan-time', 'exit', null, null, 'date 2027-02-01']]);
  const n = normalizeMirror({ positions: dp });
  eq('…which the Desk mirror accepts as is', [!n.error, n.mirror.positions[0].dvcapId, n.mirror.positions[0].rules.length], [true, 'row-sp', 4]);
}

// ── STAGED PLAN + FILL → A BOOKED POSITION WITH ITS PLAN, NO CLICK ──
{
  const filled = { ...v.plan, state: 'filled', filled: 2, filledAt: S2.at };
  // The row the morning's Flex sync books for the spread (lib/flex.js optionAdds).
  const row = { id: 'row-sp', instrument: 'spread', symbol: 'ZZZ', underlying: 'ZZZ', side: 'long', multiplier: 100,
    legs: [{ right: 'P', strike: 100, expiry: '2027-03-19', side: 'long', ratio: 1 }, { right: 'P', strike: 80, expiry: '2027-03-19', side: 'short', ratio: 1 }], fills: [{ id: 'f0', side: 'buy', qty: 2, price: 6, date: '2026-10-14' }] };
  const rows = [{ ...row, derived: derivePosition(row.fills, { multiplier: 100, side: 'long' }) }];
  const view = JSON.parse((await bookRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_positions', arguments: {} } },
    { snapshot: async () => rows, extras: async () => ({ plans: { [filled.id]: filled } }) })).result.content[0].text);
  eq('the position carries its plan: thesis, stop, source, idea', [view.positions[0].plan?.thesis, view.positions[0].plan?.stop, view.positions[0].plan?.source, view.positions[0].plan?.ideaId], ['made-up thesis', { level: 3 }, 'own', 'idea-zzz']);
  const p0 = positionView(rows[0]);
  eq('a console correction wins: planId null shows no plan', planForPosition({ ...p0, planId: null }, { [filled.id]: filled }, positionKeys), null);
}

// ── THE STORE AND THE CONNECTOR ──
{
  const box = {}; const kv = { on: () => true, get: async (k) => box[k] ?? null, set: async (k, val) => { box[k] = val; return true; } };
  await storePlan(v.plan, { kv, now: STAGED });
  box['dvcap:plans:v1'].plans[v.plan.id] = { ...box['dvcap:plans:v1'].plans[v.plan.id], state: 'partial', filled: 1 };
  const r = await storePlan({ ...v.plan, stop: { level: 2.5 } }, { kv, now: '2026-10-13T10:00:00Z' });
  eq('Stu\'s edit: new terms, state and fills kept, marked manual', [r.plan.stop, r.plan.state, r.plan.filled, r.plan.manual], [{ level: 2.5 }, 'partial', 1, true]);
  eq('an edit can cancel it', mergePlan(r.plan, { ...r.plan, stateOverride: 'cancelled' }).state, 'cancelled');
  let got = null;
  const out = await bookRpc({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'put_plan', arguments: BODY } },
    { snapshot: async () => [], putPlan: async (p) => { got = p; return { ok: true, plan: p, contracts: planContracts(p).map(c => c.label) }; } });
  const ans = JSON.parse(out.result.content[0].text);
  eq('put_plan stores the validated plan and answers its id', [ans.ok, ans.state, got.legs.length, ans.contracts.length], [true, 'open', 2, 2]);
  const bad = await bookRpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'put_plan', arguments: { qty: 1 } } }, { snapshot: async () => [] });
  eq('a bad plan is refused', !!bad.result?.isError || !!bad.error, true);
}

console.log(fail ? `\n❌ ${fail} FAILED (${pass} passed)` : `\n✅ ALL ${pass} PASSED`);
process.exit(fail ? 1 : 0);
