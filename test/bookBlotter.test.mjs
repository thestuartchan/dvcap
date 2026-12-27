// test/bookBlotter.test.mjs — the Book page's blotter and inbox from Book v2's rows (revamp Phase 2, 19 Dec 2026).
// Made-up tickers and sizes only.
import { buildBook } from '../lib/bookEngine.js';
import { blotterView, blotterRow, deskRuleList } from '../lib/bookBlotter.js';
let pass = 0, fail = 0;
const eq = (n, g, w) => { const ok = JSON.stringify(g) === JSON.stringify(w); console.log(`${ok ? '✅' : '❌'} ${n}` + (ok ? '' : `  got ${JSON.stringify(g)} want ${JSON.stringify(w)}`)); ok ? pass++ : fail++; };

const opt = (conid, putCall, strike, qty, cost, mark, openDate = '2026-12-01') => ({ conid, symbol: `ZZT ${strike}${putCall}`, root: 'ZZT', assetCategory: 'OPT', currency: 'USD', qty, multiplier: 100,
  costBasisPrice: cost, markPrice: mark, openDate, expiry: '20270319', strike, putCall });
const stk = (conid, root, qty, cost, mark) => ({ conid, symbol: root, root, assetCategory: 'STK', currency: 'USD', qty, multiplier: 1, costBasisPrice: cost, markPrice: mark, openDate: '2026-11-02' });

const b = buildBook({ positions: [opt('1', 'P', 100, 2, 6, 9), opt('2', 'P', 90, -2, 2, 3), stk('3', 'ZZS', 10, 50, 45), opt('4', 'C', 50, 1, 3, 4, '2026-12-05')], asOf: '2026-12-18' });
const shadow = { at: '2026-12-19T00:00:00Z', asOf: '2026-12-18', summary: b.counts, rows: b.rows, findings: b.findings };
const spreadId = b.rows.find(r => r.legs?.length === 2).id;
const checks = { positions: [{ deskId: 'd1', dvcapId: spreadId, rules: [{ id: 'tp', state: 'hit', note: 'value above target' }, { id: 'time', state: 'due', note: 'due Thu' }, { id: 'stop', state: 'ok', note: 'fine' }] }] };
const v = blotterView(shadow, { checks, recon: { diffs: [{ contract: 'ZZF', ibkr: -15, dvcap: -8, ids: ['ZZF-x'] }, { contract: 'ZZT 1C', ibkr: 1, dvcap: 0, today: true }] } });
const sp = v.rows.find(r => r.id === spreadId), sh = v.rows.find(r => r.symbol === 'ZZS');

eq('rows and groups: by book, Unlabelled until one is set or derived', [v.ok, v.counts.rows, v.groups, v.rows.map(r => r.type).sort()], [true, 3, ['Unlabelled'], ['Options', 'Options', 'Shares']]);
eq('a debit spread: 2 at 4.00, marked 6.00, +$400 (+50%)', [sp.qty, sp.avg, sp.mark, sp.pnl, sp.pnlPct, sp.label], [2, 4, 6, 400, 50, 'ZZT Mar19\'27 90/100 P']);
eq('shares: 10 at 50, marked 45, −$50 (−10%)', [sh.pnl, sh.pnlPct, sh.markAsOf], [-50, -10, '2026-12-18']);
eq('the Desk\'s rules are counted on the row', sp.rules.hit + '/' + sp.rules.due + '/' + sp.rules.total, '1/1/3');
eq('inbox: recon and hits first, then due and grouping; today\'s fills are not news', v.inbox.map(i => i.tag), ['Recon', 'Rule hit', 'Group?', 'Due']);
eq('the lone option asks to be grouped, by its label', v.inbox.find(i => i.tag === 'Group?').text.startsWith('ZZT Mar19\'27 50C'), true);
eq('no shadow yet says why', blotterView(null).ok, false);
eq('a row without a mark has no P&L, not a zero', blotterRow({ id: 'a', symbol: 'ZZ', side: 'long', fills: [{ price: 1 }], derived: { qty: 1 } }).pnl, null);

// ── a lone leg's partner, offered as one click (21 Dec 2026) ──
{
  const { emptyNotes } = await import('../lib/bookEngine.js');
  const notes = { ...emptyNotes(), groups: { 'ZZT-flex-opt-12': { legs: [{ conid: '12', ratio: 1, sign: -1 }], thesis: 'made-up' } } };
  const bb = buildBook({ positions: [opt('11', 'P', 120, 2, 18, 11, '2026-12-18'), opt('12', 'P', 110, -2, 8, 5, '2026-12-18')], notes, asOf: '2026-12-18' });
  const v = blotterView({ rows: bb.rows, findings: bb.findings, asOf: '2026-12-18' });
  const item = v.inbox.find(i => i.kind === 'ungrouped');
  eq('the lone long leg is offered its short partner, long leg first, the saved notes kept', item?.suggest,
    { label: 'Group with ZZT Mar19\'27 110P', edit: { op: 'group', root: 'ZZT', legs: [{ conid: '11', ratio: 1, sign: 1 }, { conid: '12', ratio: 1, sign: -1 }], keep: 'ZZT-flex-opt-12' } });
  const spread = v.rows.find(r => r.legs.length === 2) || blotterView({ rows: b.rows, findings: [], asOf: '2026-12-18' }).rows.find(r => r.legs.length === 2);
  eq('a grouped spread can be kept or ungrouped; its contracts carry their signs', [Object.keys(spread.edits), spread.contracts.map(c => c.sign)], [['confirm', 'ungroup'], [1, -1]]);
}

{
  const v = blotterView({ rows: b.rows, findings: [], asOf: '2026-12-18', live: true });
  eq('the view carries the sleeve list and whether the book is live', [v.sleeves.map(x => x.id), v.bookLive], [['trading', 'long', 'hedges', 'uae', 'nikkei', 'cash'], true]);
  eq('a row says its sleeve (none: by type)', v.rows[0].sleeve, null);
}

{
  // A staged plan whose contracts the spread holds, and two closed trades in the same name.
  const plans = { p1: { id: 'p1', state: 'filled', filledAt: '2026-12-01', thesis: 'made-up', stop: 3, legs: [{ kind: 'option', symbol: 'ZZT', right: 'P', strike: 100, expiry: '2027-03-19', side: 'long', ratio: 1 }, { kind: 'option', symbol: 'ZZT', right: 'P', strike: 90, expiry: '2027-03-19', side: 'short', ratio: 1 }], qty: 2 } };
  const journal = [{ symbol: 'ZZT', closedAt: '2026-11-02T20:00:00Z', kind: 'swing', pnlUsd: 120, r: 0.6 }, { symbol: 'ZZT', closedAt: '2026-12-02T20:00:00Z', kind: 'day', pnlUsd: -40, r: -0.2 }, { symbol: 'ZZX', closedAt: '2026-12-03', pnlUsd: 5 }];
  const v = blotterView({ rows: b.rows, findings: [], asOf: '2026-12-18' }, { plans, journal });
  const sp = v.rows.find(r => r.legs.length === 2);
  eq('the drawer gets the plan its contracts match', [sp.plan?.id, sp.plan?.thesis], ['p1', 'made-up']);
  eq('…and its name\'s last closed trades, newest first', sp.journal.map(j => [j.closedAt, j.pnl]), [['2026-12-02', -40], ['2026-11-02', 120]]);
}

// ── each rule in its own words in the drawer (p3-3, 26 Dec 2026) ──
{
  const desk = { positions: [{ deskId: 'd1', dvcapId: spreadId, rules: [
    { id: 'tp', kind: 'tp', text: 'Take profit at spread 9.00', level: 9, cond: 'cross_up', source: 'stu' },
    { id: 'stop', kind: 'stop', text: 'Weekly close above 120', level: 120, cond: 'weekly_close_above', source: 'stu' },
    { id: 'new', kind: 'review', text: 'Review before expiry', level: null, cond: 'date 2027-03-01', source: 'draft' }] }] };
  const w = blotterView(shadow, { checks, desk }), r = w.rows.find(x => x.id === spreadId);
  eq('a judged rule carries its words and its state', r.rules.list.find(x => x.id === 'tp'), { id: 'tp', kind: 'tp', text: 'Take profit at spread 9.00', level: 9, symbol: null, cond: 'cross_up', cadence: null, source: 'stu', state: 'hit', note: 'value above target' });
  eq('a rule written but not judged yet shows with no state; one judged but not in the mirror keeps its id',
    [r.rules.list.find(x => x.id === 'new').state, r.rules.list.find(x => x.id === 'time').text, r.rules.total], [null, '', 4]);
  eq('the inbox names the rule by its words', w.inbox.find(i => i.tag === 'Rule hit').text.includes('Take profit at spread 9.00'), true);
  eq('counts stay the judged states', [r.rules.hit, r.rules.due], [1, 1]);
  eq('no mirror: the judged rules as before', deskRuleList([{ id: 'a', state: 'ok', note: 'n' }]).map(x => [x.id, x.state, x.text]), [['a', 'ok', '']]);
}


// ── USD beside every row, at a named rate (currency audit, 27 Dec 2026) ──
{
  const hk = { conid: '71', symbol: 'ZZH', root: 'ZZH', assetCategory: 'STK', currency: 'HKD', qty: 100, multiplier: 1, costBasisPrice: 10, markPrice: 17.8, openDate: '2026-11-02' };
  const jp = { conid: '72', symbol: 'ZZJ', root: 'ZZJ', assetCategory: 'STK', currency: 'JPY', qty: 1, multiplier: 1, costBasisPrice: 100, markPrice: 200, openDate: '2026-11-02' };
  const bb = buildBook({ positions: [hk, jp], asOf: '2026-12-18' });
  const v = blotterView({ rows: bb.rows, findings: [], asOf: '2026-12-18' }, { rates: { USD: 1, HKD: 7.8 }, rateSources: { HKD: 'HKD=X close 2026-12-24' } });
  const h = v.rows.find(r => r.currency === 'HKD'), j = v.rows.find(r => r.currency === 'JPY');
  eq('an HK row: HK$780 of P&L is $100 at 7.8', [h.pnl, h.pnlUsd], [780, 100]);
  eq('a currency with no rate: no USD figure, and named', [j.pnlUsd, v.fx.map(f => [f.currency, f.rate, f.source])], [null, [['HKD', 7.8, 'HKD=X close 2026-12-24'], ['JPY', null, null]]]);
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
