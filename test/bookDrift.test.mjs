// test/bookDrift.test.mjs — book drift from option spreads (book revamp, PR 1): on one day IBKR closes
// a near-dated call vertical and opens a far-dated put vertical. Before the fix the book kept the
// first and never had the second. Made-up contracts, dates and prices; QQQ only because the
// journal-only rule is about QQQ.
import { parseStatement, reconcile } from '../lib/flex.js';
import { optionPlans, positionsByContract, autoApplies, applyPlans } from '../lib/optionLedger.js';
import { parseTrades } from '../lib/flexTrades.js';
import { orderUnits } from '../lib/journalInbox.js';
import { parseOptionEae } from '../lib/optionExpiry.js';
import { optionContractOf } from '../lib/flex.js';
import { derivePosition } from '../lib/positions.js';
import { journalOnlyOption, JOURNAL_ONLY_MAX_DTE } from '../lib/dayTradeJournal.js';
import { skipOnSameDay } from '../lib/sameDayFills.js';

let pass = 0, fail = 0;
const eq = (n, g, w) => { const a = JSON.stringify(g), b = JSON.stringify(w);
  if (a === b) { pass++; console.log(`✅ ${n}`); } else { fail++; console.log(`❌ ${n}  got ${a} want ${b}`); } };

const DAY = '20261014', ASOF = '2026-10-14';
const openPos = (k, pc, exp, qty, cost) => `<OpenPosition accountId="U0000000" currency="USD" assetCategory="OPT" symbol="QQQ ${exp}${pc}${k}" underlyingSymbol="QQQ" conid="Q${k}${pc}${exp}" multiplier="100" strike="${k}" expiry="${exp}" putCall="${pc}" position="${qty}" costBasisPrice="${cost}" markPrice="${cost}" openDateTime="${DAY};110000" levelOfDetail="SUMMARY" />`;
const ord = (k, pc, exp, side, q, px, oid) => `<Order accountId="U0000000" currency="USD" assetCategory="OPT" symbol="QQQ ${exp}${pc}${k}" conid="Q${k}${pc}${exp}" underlyingSymbol="QQQ" multiplier="100" strike="${k}" expiry="${exp}" putCall="${pc}" tradeDate="${DAY}" dateTime="${DAY};101000" buySell="${side}" quantity="${side === 'SELL' ? -q : q}" tradePrice="${px}" ibCommission="0" ibOrderID="${oid}" levelOfDetail="ORDER" transactionType="ExchTrade" />`;
const stmt = (positions, orders) => `<FlexQueryResponse><FlexStatements count="1"><FlexStatement accountId="U0000000" fromDate="${DAY}" toDate="${DAY}"><OpenPositions>${positions.join('')}</OpenPositions><Trades>${orders.join('')}</Trades><OptionEAE></OptionEAE></FlexStatement></FlexStatements></FlexQueryResponse>`;

// The book that morning: a near-dated call vertical, opened the week before.
const callSpread = { id: 'qc', instrument: 'spread', symbol: 'QQQ', underlying: 'QQQ', side: 'long', multiplier: 100,
  legs: [{ right: 'C', strike: 600, expiry: '2026-10-23', side: 'long', ratio: 1 }, { right: 'C', strike: 610, expiry: '2026-10-23', side: 'short', ratio: 1 }],
  fills: [{ id: 'f1', side: 'buy', qty: 3, price: 4.1, date: '2026-10-07', tradeId: '700:QC' }] };
const rows = [callSpread].map(r => ({ ...r, derived: derivePosition(r.fills, { multiplier: 100, side: r.side }) }));
const derive = (r) => derivePosition(r.fills || [], { multiplier: r.multiplier, side: r.side });

// That day at IBKR: the call vertical sold as one combo order; a far-dated put vertical bought.
const orders = [ord(600, 'C', '20261023', 'SELL', 3, 7.2, 801), ord(610, 'C', '20261023', 'BUY', 3, 3.0, 801),
                ord(550, 'P', '20270319', 'BUY', 2, 25.0, 802), ord(450, 'P', '20270319', 'SELL', 2, 6.0, 802)];
const xml = stmt([openPos(550, 'P', '20270319', 2, 25.0), openPos(450, 'P', '20270319', -2, 6.0)], orders);
const st = parseStatement(xml);

// ── THE OPEN: a far-dated QQQ spread is a position, not the journal's ──
{
  const rec = reconcile(rows, st.positions, { asOf: ASOF, derive });
  const add = rec.adds.find(r => r.instrument === 'spread');
  eq('the far-dated put vertical is added to the book as one spread', [!!add, add?.legs?.length, add?.fills?.[0]?.qty], [true, 2, 2]);
  eq('…and is no longer set aside as a QQQ day trade', rec.report.filter(r => r.kind === 'daytrade-option').length, 0);
  eq('the closed call vertical is flagged as gone at IBKR', rec.report.filter(r => r.kind === 'option-missing-at-broker').map(r => r.ids).flat(), ['qc', 'qc']);
}

// ── THE CLOSE: IBKR's own order closes the card, no click ──
{
  const plans = optionPlans(rows, { positions: positionsByContract(st.positions.filter(p => p.assetCategory === 'OPT'), optionContractOf),
    units: orderUnits(parseTrades(xml)), eae: parseOptionEae(xml), asOf: ASOF, flagged: new Set(['qc']) });
  const p = plans.find(x => x.rowId === 'qc');
  eq('the close is explained by the combo order', [p?.state, p?.fills?.map(f => `${f.kind}:${f.side} ${f.qty}`)], ['plan', ['trade:sell 3']]);
  eq('…and written by the scheduled sync without asking', autoApplies(p), true);
  const after = applyPlans(rows, plans);
  eq('the card is closed in the book', derivePosition(after[0].fills, { multiplier: 100, side: 'long' }).status, 'closed');
}

// ── WHAT STAYS THE JOURNAL'S ──
eq(`a QQQ option within ${JOURNAL_ONLY_MAX_DTE} days of expiry is still the journal's`, !!journalOnlyOption('QQQ', { expiry: '2026-10-16', opened: ASOF }), true);
eq('one six months out is not', journalOnlyOption('QQQ', { expiry: '2027-03-19', opened: ASOF }), null);
eq('no dates: the old answer (the journal\'s)', !!journalOnlyOption('QQQ'), true);
eq(`a SPY option within ${JOURNAL_ONLY_MAX_DTE} days is the journal's too`, !!journalOnlyOption('SPY', { expiry: '2026-10-16', opened: ASOF }), true);
eq('a far-dated SPY option is a position', journalOnlyOption('SPY', { expiry: '2027-03-19', opened: ASOF }), null);
eq('a SPY option with no dates stays with the book', journalOnlyOption('SPY'), null);
eq('another root is never the journal\'s by kind', journalOnlyOption('ZZZ', { expiry: '2026-10-15', opened: ASOF }), null);
eq('same-day drafts: a far-dated QQQ combo is offered, a near-dated one withheld',
  [skipOnSameDay({ type: 'COMBO', root: 'QQQ', date: ASOF, legs: [{ expiry: '2027-03-19' }, { expiry: '2027-03-19' }] }),
   skipOnSameDay({ type: 'OPT', root: 'QQQ', date: ASOF, legs: [{ expiry: '2026-10-16' }] })], [false, true]);

console.log(fail ? `\n❌ ${fail} FAILED (${pass} passed)` : `\n✅ ALL ${pass} PASSED`);
process.exit(fail ? 1 : 0);
