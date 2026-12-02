// test/uwSignals.test.mjs — the Unusual Whales rows on the Signal Board and where they may go
// (lib/uwSignals.js, lib/privateRows.js). Made-up figures; fake webhook ids and tokens.
import { spyPutCall, uwRows, pctOf, addHistoryRow, readUwSignals, snapshotUwSignals, UW_MIN_SESSIONS } from '../lib/uwSignals.js';
import { isPrivateWebhook, stripPrivate, boardForWebhook, webhookId } from '../lib/privateRows.js';
import { signalBoardPayload } from '../lib/signalBoardFeed.js';
import { feedLeaks } from '../lib/gexFeed.js';

let pass = 0, fail = 0;
const eq = (n, g, w) => { const a = JSON.stringify(g), b = JSON.stringify(w);
  if (a === b) { pass++; console.log(`✅ ${n}`); } else { fail++; console.log(`❌ ${n}  got ${a} want ${b}`); } };
const ok = (n, c) => eq(n, !!c, true);

// ── THE MATHS ──
const SECTORS = { data: [
  { ticker: 'XLK', call_volume: 10, put_volume: 30 },
  { ticker: 'SPY', call_volume: 5000000, put_volume: 5150000, avg_30_day_call_volume: '4000000', avg_30_day_put_volume: '4760000',
    avg_7_day_call_volume: '4500000', avg_7_day_put_volume: '4950000', call_premium: '2000000000.00', put_premium: '1200000000.00' },
] };
const s = spyPutCall(SECTORS);
eq('SPY put/call, its 30-day and 7-day, premium P/C', [s.pc, s.pc30, s.pc7, s.premPc], [1.03, 1.19, 1.1, 0.6]);
eq('value = P/C ÷ 30-day − 1, in %', s.value, -13.4);
eq('no SPY row: null', spyPutCall({ data: [{ ticker: 'XLK' }] }), null);
eq('percentile waits for 120 sessions', [pctOf(Array(119).fill(1), 1), pctOf(Array(UW_MIN_SESSIONS).fill(0).map((_, i) => i), 59)], [null, 50]);

// ── THE ROWS ──
const live = { date: '2026-12-01', spy: s, tide: { date: '2026-12-01', net: 272e6, netCall: 161e6, netPut: -111e6 } };
const hist = [1, 2, 3, 4, 5].map(i => ({ date: `2026-11-2${i}`, spyPcVs30: 0, tideNet: 100e6 * i }));
const [pcRow, tideRow] = uwRows(live, hist, { today: '2026-12-01' });
eq('uw_spy_pc: dealers, private, from UW, not voting', [pcRow.id, pcRow.dim, pcRow.audience, pcRow.source, pcRow.vote, pcRow.state], ['uw_spy_pc', 'dealers', 'private', 'uw', false, null]);
eq('its text, as the brief words it', pcRow.text, 'SPY put/call 1.03 vs 30-day 1.19 (−13%); premium P/C 0.60 · Unusual Whales, all exchanges');
eq('value and as_of', [pcRow.value, pcRow.as_of], [-13.4, '2026-12-01']);
eq('uw_tide: calls − puts, and the change from 5 sessions back', [tideRow.id, tideRow.value, tideRow.roc, tideRow.audience, tideRow.vote], ['uw_tide', 272e6, 172e6, 'private', false]);
ok('tide text names both sides', /calls − puts \+\$272M \(net call \+\$161M, net put −\$111M\); \+\$172M vs 5 sessions back/.test(tideRow.text));
eq('under 5 sessions: no change claimed', uwRows(live, hist.slice(0, 3))[1].roc, null);
eq('no reading: rows say so, no value', uwRows(null, []).map(r => [r.value, /^no /.test(r.text)]), [[null, true], [null, true]]);
eq('the rows pass the connector leak filter', feedLeaks(JSON.stringify([pcRow, tideRow])), []);

// ── HISTORY ──
{
  const a = addHistoryRow([], live);
  const b = addHistoryRow(a.rows, { ...live, spy: { ...s, value: -5 } });
  eq('one row per date, replaced on a re-run', [b.rows.length, b.rows[0].spyPcVs30, b.rows[0].tideNet], [1, -5, 272000000]);
  eq('no reading: nothing added', addHistoryRow([], { date: '2026-12-01' }).added, false);
}
{
  // Errors leave as the status only — a message holding a banned word would blank the connector.
  const r = await readUwSignals({ get: async (p) => { if (p.includes('tide')) throw new Error('UW_API_KEY unset'); throw new Error('UW 429'); } });
  eq('errors: the status, or "no answer"', r.error, 'UW 429; no answer');
}
{
  const store = {};
  const kv = { on: () => true, get: async (k) => store[k] ?? null, set: async (k, v) => { store[k] = v; } };
  const prevKey = process.env.UW_API_KEY; process.env.UW_API_KEY = 'test-not-a-real-value';
  const out = await snapshotUwSignals({ read: async () => live, kv });
  if (prevKey === undefined) delete process.env.UW_API_KEY; else process.env.UW_API_KEY = prevKey;
  eq('the close job keeps one row and answers counts only', [out.ok, out.sessions, Object.keys(out).sort()], [true, 1, ['date', 'ok', 'sessions']]);
}

// ── WHERE IT MAY GO ──
const W = (id) => `https://discord.com/api/webhooks/${id}/tok-${id}`;
const ENV = {
  DISCORD_PRIVATE_WEBHOOK: W('100001'), DISCORD_DAYTRADE_WEBHOOK: W('100002'), DISCORD_IDEAS_WEBHOOK: W('100003'), DISCORD_DISCLOSURES_WEBHOOK: W('100004'),
  DISCORD_EVENTS_WEBHOOK: W('200001'), DISCORD_TRADES_WEBHOOK: W('200002'), DISCORD_WALLET_WEBHOOK: W('200003'),
  DISCORD_PRIVATE_WEBHOOKS: '100009, 200001',
};
eq('the id is read, never the token', webhookId(W('100001')), '100001');
eq('private: job-alert, daytrade, ideas, disclosures, and a listed id', [W('100001'), W('100002'), W('100003'), W('100004'), W('100009')].map(u => isPrivateWebhook(u, ENV)), [true, true, true, true, true]);
eq('shared: events (even when listed), trades, wallet, anything unknown, junk', [W('200001'), W('200002'), W('200003'), W('300000'), 'https://example.com/x', null].map(u => isPrivateWebhook(u, ENV)), [false, false, false, false, false, false]);
eq('the daytrade card falling back to the trades channel is shared', isPrivateWebhook(W('200002'), { ...ENV, DISCORD_DAYTRADE_WEBHOOK: W('200002') }), false);

const payload = { ok: true, board: { rows: [{ id: 'vix9d_vix', value: 1.01 }, pcRow, tideRow] }, trade_day: { phase: 'x' } };
{
  const toPrivate = JSON.stringify(boardForWebhook(payload, W('100002'), ENV));
  const toShared = boardForWebhook(payload, W('200001'), ENV);
  const sharedJson = JSON.stringify(toShared);
  ok('a UW value reaches a private webhook', toPrivate.includes('SPY put/call 1.03') && toPrivate.includes('uw_tide'));
  eq('…and never a shared one: no UW row, no UW number', [toShared.board.rows.map(r => r.id), ['1.03', '1.19', '272', 'Unusual Whales', '"uw"'].filter(x => sharedJson.includes(x))], [['vix9d_vix'], []]);
  eq('stripPrivate leaves the rest and does not touch the original', [stripPrivate(payload).board.rows.length, payload.board.rows.length], [1, 3]);
}

// ── THE DAYTRADE CARD ── lib/checkpointPing.js runs the payload through boardForWebhook before reading
// it, so the card's fallback to the trades channel never sees a UW row.
eq('the trades-channel fallback reads no UW row', boardForWebhook(payload, W('200002'), ENV).board.rows.some(r => r.source === 'uw'), false);

// ── THE FEED ── public by default (no UW fetch at all), UW rows only when asked.
{
  const ds = Array.from({ length: 60 }, (_, i) => new Date(Date.UTC(2026, 8, 1) + i * 86400000).toISOString().slice(0, 10));
  const bars = ds.map(d => ({ date: d, open: 600, high: 601, low: 599, close: 600 }));
  const series = { qqqBars: bars, spyBars: bars, vix: ds.map(d => ({ date: d, value: 20 })) };
  let asked = 0;
  const opts = { now: new Date('2026-12-01T22:00:00Z'), inputs: async () => ({ at: 'x', series, errors: [], source: 'test' }), intraday: async () => [], prepost: async () => null,
    history: { rows: [] }, gamma: async () => ({}), uwLive: async () => { asked++; return live; }, uwHist: async () => hist };
  const pub = await signalBoardPayload(opts);
  eq('public payload: no UW fetch, no UW row', [asked, pub.board.rows.some(r => r.source === 'uw')], [0, false]);
  const priv = await signalBoardPayload({ ...opts, uw: true });
  const ids = priv.board.rows.map(r => r.id);
  eq('asked: both rows, before the opex clock, votes unchanged', [asked, ids.includes('uw_spy_pc'), ids.includes('uw_tide'), ids.indexOf('uw_tide') + 1 === ids.indexOf('opex'), JSON.stringify(pub.board.lean) === JSON.stringify(priv.board.lean)], [1, true, true, true, true]);
  const failed = await signalBoardPayload({ ...opts, uw: true, uwLive: async () => null });
  eq('UW down: no rows, an error said in words', [failed.board.rows.some(r => r.source === 'uw'), failed.errors.some(e => /Unusual Whales rows/.test(e.series))], [false, true]);
}

console.log(fail ? `\n❌ ${fail} FAILED (${pass} passed)` : `\n✅ ALL ${pass} PASSED`);
process.exit(fail ? 1 : 0);
