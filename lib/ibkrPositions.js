// lib/ibkrPositions.js — IBKR's live positions, the truth for what is held (book revamp, 3 Dec 2026).
//
// WHERE THEY COME FROM. dvcap's server cannot reach IBKR's live account: the Client Portal gateway
// needs a browser login it cannot keep alive, and Web API OAuth is not set up (Stu, 3 Dec 2026:
// revisit in about six weeks). The IBKR connector in Claude sessions can, so a scheduled Claude
// routine reads get_account_positions and hands the list to dvcap through the Book connector's
// put_ibkr_positions (lib/bookMcp.js). This module only reads that list. A direct API later
// produces the same snapshot and nothing downstream changes.
//
// WHAT IT KEEPS. One snapshot: per contract the conid, a display symbol normalised the way the
// Position Desk writes it (SEHK numbers → 4 digits + .HK, DFM/ADX → .AE, the CME yen option → 6J),
// the signed quantity, average price and IBKR's mark. FX cash lines (asset class CASH) are skipped.
// Flex statements stay the record of history, cost and performance (lib/flex.js).
//
// ONE KEY FOR BOTH SIDES. contractKeyOf gives the same key for an IBKR line and for a leg of a
// console row, so the two books can be compared contract by contract (lib/bookRecon.js).
import { productRoot } from './journalInbox.js';
import { legsOf, isDerivativeRow, underlyingOf } from './instruments.js';

export const IBKR_POSITIONS_KEY = 'dvcap:ibkr:positions:v1';   // the latest snapshot
export const IBKR_PREV_KEY = 'dvcap:ibkr:positions:prev:v1';    // the one before it (fills between)
export const MAX_POSITIONS = 400;

const num = (v) => (v == null || v === '' || !Number.isFinite(+v)) ? null : +v;
const MON = { Jan: '01', Feb: '02', Mar: '03', Apr: '04', May: '05', Jun: '06', Jul: '07', Aug: '08', Sep: '09', Oct: '10', Nov: '11', Dec: '12' };

// Shapes (fake names): "ZZZ Jun18'27 90 PUT @AMEX", "JPY FOP Mar05'27 0.0071 CALL (JPU) @CME",
// "FAKEM Sep'27 @OSE.JPN", "123 @SEHK", "ABCD @DFM", "ZZS".
const OPT_RE = /^(\S+)(?:\s+FOP)?\s+([A-Z][a-z]{2})(\d{2})'(\d{2})\s+([\d.]+)\s+(PUT|CALL)(?:\s+\(([A-Z0-9]+)\))?(?:\s+@(\S+))?$/;
const FUT_RE = /^(\S+)\s+([A-Z][a-z]{2})'(\d{2})(?:\s+@(\S+))?$/;
const STK_RE = /^(\S+)(?:\s+@(\S+))?$/;
export function parseDescription(desc, assetClass) {
  const s = String(desc || '').trim();
  const cls = String(assetClass || '').toUpperCase();
  if (cls === 'OPT' || cls === 'FOP') {
    const m = OPT_RE.exec(s);
    if (!m || !MON[m[2]]) return null;
    return { root: m[1].toUpperCase(), expiry: `20${m[4]}-${MON[m[2]]}-${m[3]}`, strike: +m[5], right: m[6] === 'PUT' ? 'P' : 'C', exchange: m[8] || null };
  }
  if (cls === 'FUT') {
    const m = FUT_RE.exec(s);
    return m && MON[m[2]] ? { root: m[1].toUpperCase(), month: `20${m[3]}-${MON[m[2]]}`, exchange: m[4] || null } : null;
  }
  const m = STK_RE.exec(s);
  return m ? { root: m[1].toUpperCase(), exchange: m[2] || null } : null;
}

// The Position Desk's spelling of a symbol.
export function displaySymbol({ root, exchange, assetClass }) {
  const ex = String(exchange || '').toUpperCase();
  const r = String(root || '').toUpperCase();
  if (ex === 'SEHK' && /^\d{1,5}$/.test(r)) return `${r.padStart(4, '0')}.HK`;
  if (ex === 'DFM' || ex === 'ADX') return `${r}.AE`;
  if (String(assetClass).toUpperCase() === 'FOP') return productRoot(r);   // JPY → 6J
  return r;
}

// The shared key. Options: product root | expiry | right | strike. Futures: product root (the console
// keeps one row per product, not per contract month). Shares: product root and currency.
export function contractKeyOf({ kind, symbol, currency, right, strike, expiry }) {
  const root = productRoot(symbol);
  if (kind === 'option') return `O:${root}|${expiry}|${right}|${+strike}`;
  if (kind === 'future') return `F:${root}`;
  return `S:${root}|${String(currency || 'USD').toUpperCase()}`;
}
export function contractLabel({ kind, symbol, right, strike, expiry }) {
  if (kind !== 'option') return symbol;
  const [y, m, d] = String(expiry).split('-');
  const mon = Object.keys(MON).find(k => MON[k] === m) || m;
  return `${symbol} ${mon}${+d}'${String(y).slice(2)} ${strike}${right}`;
}

// The connector's answer ({ positions: [...] }, or the array itself) → a snapshot.
export function normaliseSnapshot(input, { at = new Date().toISOString(), source = 'connector' } = {}) {
  const list = Array.isArray(input) ? input : Array.isArray(input?.positions) ? input.positions : null;
  if (!list) return { ok: false, error: 'positions must be an array (the IBKR connector\'s get_account_positions answer)' };
  if (list.length > MAX_POSITIONS) return { ok: false, error: `at most ${MAX_POSITIONS} positions` };
  const positions = [], skipped = { cash: 0, unread: 0, flat: 0 };
  for (const p of list) {
    const cls = String(p?.asset_class ?? p?.assetClass ?? '').toUpperCase();
    if (cls === 'CASH') { skipped.cash++; continue; }
    const qty = num(p?.position ?? p?.qty);
    if (!qty) { skipped.flat++; continue; }
    const d = parseDescription(p?.contract_description ?? p?.description, cls);
    if (!d) { skipped.unread++; continue; }
    const kind = cls === 'OPT' || cls === 'FOP' ? 'option' : cls === 'FUT' ? 'future' : 'stock';
    const symbol = displaySymbol({ root: d.root, exchange: d.exchange, assetClass: cls });
    const currency = String(p?.currency || 'USD').toUpperCase();
    const c = { kind, symbol, currency, ...(kind === 'option' ? { right: d.right, strike: d.strike, expiry: d.expiry } : {}), ...(d.month ? { month: d.month } : {}) };
    positions.push({ ...c, key: contractKeyOf(c), label: contractLabel(c), conid: p?.contract_id != null ? String(p.contract_id) : null,
      assetClass: cls, exchange: d.exchange, qty, avgPrice: num(p?.average_price), mark: num(p?.market_price) });
  }
  return { ok: true, snapshot: { at, source, positions, skipped } };
}

// Signed quantity per contract in one snapshot. Two lines on one key (a future in two months) add up.
export function snapshotContracts(snapshot) {
  const out = new Map();
  for (const p of snapshot?.positions || []) {
    const e = out.get(p.key) || { key: p.key, label: p.label, kind: p.kind, symbol: p.symbol, qty: 0, conids: [] };
    e.qty = +(e.qty + p.qty).toFixed(6);
    if (p.conid && !e.conids.includes(p.conid)) e.conids.push(p.conid);
    out.set(p.key, e);
  }
  return out;
}

// The console's book, the same way: each open row's legs, signed by leg side and row direction.
export function bookContracts(rows = []) {
  const out = new Map();
  const add = (c, qty, id) => {
    const key = contractKeyOf(c);
    const e = out.get(key) || { key, label: contractLabel(c), kind: c.kind, symbol: c.symbol, qty: 0, ids: [] };
    e.qty = +(e.qty + qty).toFixed(6);
    if (!e.ids.includes(id)) e.ids.push(id);
    out.set(key, e);
  };
  for (const r of rows) {
    const d = r?.derived;
    if (d?.status !== 'open' || !(num(d.qty) > 0)) continue;
    const dir = String(r.side || d.side || 'long').toLowerCase() === 'short' ? -1 : 1;
    if (isDerivativeRow(r)) {
      const root = String(underlyingOf(r) || r.symbol || '').toUpperCase();
      for (const l of legsOf(r)) add({ kind: 'option', symbol: root, right: l.right, strike: l.strike, expiry: l.expiry }, d.qty * (num(l.ratio) ?? 1) * (l.side === 'short' ? -1 : 1) * dir, r.id);
    } else {
      add({ kind: r.margined ? 'future' : 'stock', symbol: String(r.symbol || '').toUpperCase(), currency: r.currency }, d.qty * dir, r.id);
    }
  }
  return out;
}

// What moved between two snapshots, per contract: the fills IBKR made in between.
export function snapshotDelta(prev, next) {
  const a = snapshotContracts(prev), b = snapshotContracts(next);
  const keys = new Set([...a.keys(), ...b.keys()]);
  const out = [];
  for (const k of keys) {
    const was = a.get(k)?.qty ?? 0, now = b.get(k)?.qty ?? 0;
    if (Math.abs(now - was) < 1e-9) continue;
    const e = b.get(k) || a.get(k);
    out.push({ key: k, label: e.label, kind: e.kind, symbol: e.symbol, was, now, change: +(now - was).toFixed(6) });
  }
  return out.sort((x, y) => x.key.localeCompare(y.key));
}
