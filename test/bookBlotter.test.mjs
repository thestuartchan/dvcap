// test/bookBlotter.test.mjs — the Book page's blotter and inbox from Book v2's rows (revamp Phase 2, 19 Dec 2026).
// Made-up tickers and sizes only.
import { buildBook } from '../lib/bookEngine.js';
import { blotterView, blotterRow } from '../lib/bookBlotter.js';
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

eq('rows and groups', [v.ok, v.counts.rows, v.groups], [true, 3, ['Options', 'Shares']]);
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

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
