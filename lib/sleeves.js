// lib/sleeves.js — the book's monthly P&L split by sleeve (performance phase 2, 2 Dec 2026).
//
// SOURCE. IBKR's own per-instrument P&L for each calendar month: the Flex "Mark-to-Market Performance
// Summary in Base" (MTMPerformanceSummaryUnderlying rows, `total` = mark-to-market on positions held
// in, plus transactions, commissions and other), read by date range one month at a time
// (lib/performanceStore.js). Nothing is estimated from the console's own marks.
//
// SLEEVES, from the console's rows (closed and archived ones too, so last month's trades still find
// their row), in this order:
//   cash     the one cash list (lib/cashEquivalents.js): USFR, IB01, bills
//   uae      DFM / ADX listings (AED, .AE)
//   nikkei   the Nikkei futures family (NKD, N225MC), long or short
//   hedges   rows tagged hedge (the index and credit put spreads, the crash ladder)
//   trading  rows tagged swing or intraday, and every contract no console row holds: the day trades
//            the journal books (lib/dayTradeJournal.js), which never reach the console
//   long     rows tagged position, or untagged
// RESIDUAL. Month NAV change − deposits/withdrawals − the sum of the instrument rows: interest,
// dividends booked as cash, fees not on a trade, FX translation, and anything unmatched. Its own line,
// so the sleeves always add up to the month's P&L.
//
// PRIVATE: P&L by sleeve is account data — the gated routes and the Book connector only.
import { isCashEquivalent } from './cashEquivalents.js';
import { familyOf, parentFamily, FAMILIES } from './futuresContracts.js';
import { rootOf, elements } from './flex.js';
import { isDerivativeRow, legsOf, underlyingOf } from './instruments.js';
import { tagOf } from './factorExposure.js';

export const SLEEVES = Object.freeze([
  { id: 'trading', label: 'Trading' }, { id: 'long', label: 'Long holds' }, { id: 'hedges', label: 'Hedges' },
  { id: 'uae', label: 'UAE income' }, { id: 'nikkei', label: 'Nikkei short' }, { id: 'cash', label: 'Cash' },
]);
const num = (v) => { if (v == null || v === '') return null; const n = typeof v === 'string' ? parseFloat(v.replace(/,/g, '')) : +v; return Number.isFinite(n) ? n : null; };
const r2 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100);
const isoDay = (v) => { const m = /^(\d{4})-?(\d{2})-?(\d{2})/.exec(String(v || '').trim()); return m ? `${m[1]}-${m[2]}-${m[3]}` : null; };
const bare = (s) => { const r = String(s || '').toUpperCase().trim().split(/[\s.]/)[0]; return /^\d+$/.test(r) ? String(Number(r)) : r; };

export const hasMtmSection = (xml) => /<MTMPerformanceSummaryUnderlying\b/.test(String(xml || ''));

// One row per instrument. Summary and per-underlying total rows are skipped (no symbol, or a
// SUMMARY/UNDERLYING level), so nothing is counted twice.
export function parseMtmRows(xml) {
  const out = [];
  for (const e of elements(xml, 'MTMPerformanceSummaryUnderlying')) {
    const lvl = String(e.levelOfDetail || '').toUpperCase();
    if (lvl === 'SUMMARY' || lvl === 'UNDERLYING' || lvl === 'ASSET_SUMMARY') continue;
    const symbol = String(e.symbol || '').trim();
    const total = num(e.total);
    if (!symbol || total == null) continue;
    const cat = String(e.assetCategory || '').toUpperCase();
    const right = /^[CP]$/i.test(String(e.putCall || '')) ? String(e.putCall).toUpperCase() : null;
    out.push({ symbol, cat, root: cat === 'FUT' ? futRoot(symbol) : rootOf({ symbol, assetCategory: cat, underlyingSymbol: e.underlyingSymbol }), total,
               currency: e.currency ? String(e.currency).toUpperCase() : null,
               ...(right ? { right, strike: num(e.strike), expiry: isoDay(e.expiry) } : {}) });
  }
  return out;
}

// A futures symbol's family: the family table's own name, or the symbol with its month code taken off
// (N225MCZ6 → N225MC: six letters, one more than lib/flex.js rootOf's month-code rule allows).
export const futRoot = (sym) => {
  const s = String(sym || '').toUpperCase().trim().split(/[\s.]/)[0];
  if (FAMILIES[s]) return s;
  const m = /^([A-Z0-9]{1,6}?)([FGHJKMNQUVXZ])(\d{1,2})$/.exec(s);
  return m && FAMILIES[m[1]] ? m[1] : (familyOf(s) || s);
};
const isNikkei = (sym) => { const f = futRoot(sym); const p = FAMILIES[f] ? parentFamily(f) : null; return !!(FAMILIES[f]?.rule === 'nikkei' || (p && FAMILIES[p]?.rule === 'nikkei')); };
const isUae = (x) => String(x?.currency || '').toUpperCase() === 'AED' || /\.AE$/i.test(String(x?.symbol || ''));

// The sleeve of a console row (or of an instrument no row holds).
export function sleeveOfRow(r, m = null) {
  const probe = r || { symbol: m?.symbol, currency: m?.currency, assetCategory: m?.cat };
  if (m?.cat === 'CASH') return null;                                     // FX conversion: residual
  if (isCashEquivalent(probe)) return 'cash';
  if (isUae(probe) || (m && isUae(m))) return 'uae';
  if (isNikkei(r ? (r.symbol || '') : (m?.symbol || ''))) return 'nikkei';
  if (!r) return 'trading';                                                // not on the console: a day trade
  const t = tagOf(r);
  if (t === 'hedge') return 'hedges';
  if (t === 'swing' || t === 'intraday') return 'trading';
  return 'long';
}

// Which console row holds this instrument: an option by its contract among a derivative row's legs,
// anything else by its root.
export function rowFor(m, rows = []) {
  if (m.right) {
    return rows.find(r => isDerivativeRow(r) && bare(underlyingOf(r)) === bare(m.root)
      && legsOf(r).some(l => l.right === m.right && Math.abs(+l.strike - m.strike) < 1e-6 && l.expiry === m.expiry)) || null;
  }
  return rows.find(r => !isDerivativeRow(r) && (bare(r.symbol) === bare(m.root) || bare(r.symbol) === bare(m.symbol) || (r.flexRoot && bare(r.flexRoot) === bare(m.root)))) || null;
}

// One month: the instrument rows → P&L by sleeve, and the residual against the NAV change.
// navStart / navEnd: the last NAV before the month and the month's last NAV. flows: the month's sum.
export function attributeMonth({ mtm = [], rows = [], navStart = null, navEnd = null, flows = 0 } = {}) {
  const sleeves = Object.fromEntries(SLEEVES.map(s => [s.id, 0]));
  let fx = 0, matched = 0, unmatched = 0;
  for (const m of mtm) {
    const r = rowFor(m, rows);
    const s = sleeveOfRow(r, m);
    if (s == null) { fx += m.total; continue; }
    sleeves[s] += m.total;
    if (r) matched++; else unmatched++;
  }
  const instruments = Object.values(sleeves).reduce((a, b) => a + b, 0);
  const total = navStart != null && navEnd != null ? navEnd - navStart - (flows || 0) : null;
  const residual = total == null ? null : total - instruments;
  return {
    sleeves: Object.fromEntries(Object.entries(sleeves).map(([k, v]) => [k, r2(v)])),
    residual: r2(residual), fx: r2(fx), total: r2(total), instruments: r2(instruments),
    matched, unmatched, rows: mtm.length,
  };
}
