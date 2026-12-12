// test/gammaSplit.test.mjs — gamma by strike, calls and puts either side of the net.
import { splitRows, frontExpiryOf } from '../lib/gammaSplit.js';

let pass = 0, fail = 0;
const eq = (n, g, w) => { const a = JSON.stringify(g), b = JSON.stringify(w);
  if (a === b) { pass++; console.log(`✅ ${n}`); } else { fail++; console.log(`❌ ${n}  got ${a} want ${b}`); } };

const grid = { expiries: [{ expiry: '2026-12-11' }, { expiry: '2026-12-14' }, { expiry: '2026-12-18' }], cells: [
  { expiry: '2026-12-11', strike: 700, netGexUsd: 999, callGexUsd: 999 },          // past: left out
  { expiry: '2026-12-14', strike: 700, netGexUsd: -100, callGexUsd: 500 },
  { expiry: '2026-12-14', strike: 705, netGexUsd: 30, callGexUsd: 30 },
  { expiry: '2026-12-18', strike: 700, netGexUsd: 40, callGexUsd: 200 },
] };
{
  const a = splitRows({ grid, view: 'all', today: '2026-12-14' });
  eq('all expiries from the grid: highest strike first, call − put = net', a.rows, [
    { strike: 705, net: 30, call: 30, put: 0 }, { strike: 700, net: -60, call: 700, put: 760 }]);
  eq('the walls: the biggest call and the biggest put', [a.walls.call, a.walls.put], [{ strike: 700, v: 700 }, { strike: 700, v: 760 }]);
  const f = splitRows({ grid, view: 'front', today: '2026-12-14' });
  eq('the nearest expiry not yet past', [f.frontExpiry, f.rows.map(r => [r.strike, r.call, r.put])], ['2026-12-14', [[705, 30, 0], [700, 500, 600]]]);
  eq('front expiry helper', frontExpiryOf(grid, '2026-12-15'), '2026-12-18');
}
{
  const byStrike = [{ strike: 700, netGexUsd: -5, callGexUsd: 10, putGexUsd: 15 }, { strike: 710, netGexUsd: 8, callGexUsd: 9, putGexUsd: -1 }];
  eq('the per-strike rows when they carry both sides (put sign either way, kept as a size)',
    splitRows({ byStrike, grid, view: 'all' }).rows, [{ strike: 710, net: 8, call: 9, put: 1 }, { strike: 700, net: -5, call: 10, put: 15 }]);
}
{
  const old = { expiries: grid.expiries, cells: grid.cells.map(({ callGexUsd: _call, ...c }) => c) };
  const a = splitRows({ byStrike: [{ strike: 700, netGexUsd: -60 }], grid: old, view: 'all', today: '2026-12-14' });
  eq('a board stored before the split: net alone, no sides, no walls', [a.split, a.rows[0].call, a.walls.call], [false, null, null]);
  eq('…and no front view to draw', splitRows({ grid: old, view: 'front', today: '2026-12-14' }).split, false);
}
console.log(fail ? `\n❌ ${fail} FAILED (${pass} passed)` : `\n✅ ALL ${pass} PASSED`);
process.exit(fail ? 1 : 0);
