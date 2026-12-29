// test/ideas.test.mjs — the Pipeline (lib/ideas.js, Book redesign B6). Made-up tickers only.
import { validateIdeas, pipelineView, IDEAS_PAGE, cardRoots, rowRoots } from '../lib/ideas.js';
let pass = 0, fail = 0;
const eq = (n, g, w) => { const ok = JSON.stringify(g) === JSON.stringify(w); console.log(`${ok ? '✅' : '❌'} ${n}` + (ok ? '' : `  got ${JSON.stringify(g)} want ${JSON.stringify(w)}`)); ok ? pass++ : fail++; };

eq('put_ideas: a list is required', validateIdeas({}).error, 'ideas is a list of Trading Ideas cards');
eq('put_ideas: unknown arguments are refused', validateIdeas({ ideas: [], x: 1 }).error, 'unknown argument: x');
eq('put_ideas: every card needs an id', validateIdeas({ ideas: [{ ticker: 'ZZA' }] }).error, 'every card needs its id');
const v = validateIdeas({ ideas: [{ id: 'zza-1', ticker: 'zza', status: 'Ready', thesis: 'x'.repeat(900), extra: 'dropped' }] });
eq('put_ideas: trimmed, ticker upper, status lower, unknown fields dropped', [v.ideas[0].ticker, v.ideas[0].status, v.ideas[0].thesis.length, 'extra' in v.ideas[0]], ['ZZA', 'ready', 500, false]);

const today = '2026-12-27';
const ideas = [
  { id: 'i-watch', ticker: 'ZZW', status: 'watching' },
  { id: 'i-ready', ticker: 'ZZR', status: 'ready' },
  { id: 'i-planned', ticker: 'ZZP', status: 'ready' },
  { id: 'i-taken', ticker: 'ZZH', status: 'taken', taken: true },
  { id: 'i-taken-notheld', ticker: 'ZZN', status: 'taken', taken: true },
  { id: 'i-passed', ticker: 'ZZX', status: 'passed', closedAt: '2026-12-20' },
  { id: 'i-old', ticker: 'ZZO', status: 'expired', closedAt: '2026-10-01', archived: true },
];
const plans = {
  p1: { id: 'p1', state: 'open', ideaId: 'i-planned', legs: [{ kind: 'stock', symbol: 'ZZP', side: 'long' }], qty: 10, stagedAt: '2026-12-26T10:00:00Z', thesis: 'made-up' },
  p2: { id: 'p2', state: 'partial', legs: [{ kind: 'option', symbol: 'ZZQ', side: 'long', right: 'C', strike: 50, expiry: '2027-03-19' }], qty: 4, filled: 2, stagedAt: '2026-12-22T10:00:00Z' },
  p3: { id: 'p3', state: 'filled', legs: [{ kind: 'stock', symbol: 'ZZF', side: 'long' }], filledAt: '2026-12-15T15:00:00Z' },
  p4: { id: 'p4', state: 'lapsed', legs: [{ kind: 'stock', symbol: 'ZZL', side: 'long' }], stagedAt: '2026-12-18T10:00:00Z' },
};
const held = [{ id: 'ZZF-1', symbol: 'ZZF' }, { id: 'ZZH-1', symbol: 'ZZH' }];
const uae = [{ id: 'ZZU', name: 'Made-up UAE', stage: 'working', working: 2.5, price: 2.7 }, { id: 'ZZV', name: 'Held one', stage: 'held', working: 3 }];
const pv = pipelineView({ ideasDoc: { at: '2026-12-26T21:40:00Z', ideas }, plans, held, uae, today });
const ids = (k) => pv.columns[k].map(c => c.id);
eq('Ideas: ready first, then watching, then UAE working buys; a planned card moves with its plan', ids('ideas'), ['i-ready', 'i-watch', 'uae-ZZU']);
eq('Staged: the open plan, linked to its card', [ids('staged'), pv.columns.staged[0].link], [['p1'], `${IDEAS_PAGE}#i-planned`]);
eq('Entered: only the partly filled plan', ids('entered'), ['p2']);
eq('Live: a filled plan whose position is open, a taken card that is held, and a taken card the book cannot find, tagged', [ids('live'), pv.columns.live.map(c => c.positionId ?? null), pv.columns.live.map(c => !!c.unmatched)], [['p3', 'i-taken', 'i-taken-notheld'], ['ZZF-1', 'ZZH-1', null], [false, false, true]]);
eq('Done in the last 14 days; older is gone', ids('done').sort(), ['i-passed', 'p4']);
eq('a UAE level says how far the price is from it', pv.columns.ideas.find(c => c.type === 'income').gapPct, 8);
eq('no cards copied yet: plans and UAE still show', pipelineView({ plans, held, uae, today }).counts.staged, 1);

// Matching a taken card's ticker to the book (made-up symbols).
eq('card roots: a pair, a basket, a note in brackets, a listed code', [cardRoots('ZZA/ZZB'), cardRoots('ZZC + ZZD, ZZE'), cardRoots('ZZF (ZZG)'), cardRoots('0008.HK (ZZH)')], [['ZZA', 'ZZB'], ['ZZC', 'ZZD', 'ZZE'], ['ZZF', 'ZZG'], ['8', 'ZZH']]);
eq('card roots: an FX pair folds to its futures market; USD alone is noise', cardRoots('USD/JPY'), ['JPY']);
eq('card roots: two names for one futures market fold together', cardRoots('N225MC (NKD)'), ['N225']);
eq('row roots: a futures contract code drops its month and year', [rowRoots({ symbol: 'NKDH7' }), rowRoots({ symbol: 'N225MC' }), rowRoots({ symbol: 'ZZQM27' })], [['NKDH7', 'N225'], ['N225'], ['ZZQM27', 'ZZQ']]);
eq('row roots: an option row matches on its underlying; a listed code drops its exchange and zeros', [rowRoots({ symbol: 'ZZK 250321C', underlying: 'ZZK' }), rowRoots({ symbol: '0008.HK' })], [['ZZK'], ['8']]);
{
  const t = (ticker) => ({ id: `t-${ticker}`, ticker, status: 'taken', taken: true });
  const held2 = [{ id: 'pair-1', symbol: 'ZZB' }, { id: 'fut-1', symbol: 'NKDH7' }, { id: 'fx-1', symbol: 'JPY 270305C', underlying: 'JPY' }, { id: 'hk-1', symbol: '8' }];
  const v2 = pipelineView({ ideasDoc: { ideas: [t('ZZA/ZZB'), t('USD/JPY'), t('N225MC (NKD)'), t('0008.HK'), t('ZZY')] }, held: held2, today });
  const live = Object.fromEntries(v2.columns.live.map(c => [c.title, c.positionId || (c.unmatched ? 'unmatched' : null)]));
  eq('taken cards: a pair on any leg, an FX pair, a futures card, a listed code; the rest tagged', live, { 'ZZA/ZZB': 'pair-1', 'USD/JPY': 'fx-1', 'N225MC (NKD)': 'fut-1', '0008.HK': 'hk-1', ZZY: 'unmatched' });
  eq('a pair with one leg held says so', v2.columns.live.find(c => c.title === 'ZZA/ZZB').note, '1 of 2 legs found in the book');
  eq('nothing taken lands in Entered', v2.counts.entered, 0);
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
