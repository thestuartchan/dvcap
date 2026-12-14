// lib/bookRecon.js — IBKR live vs dvcap's book, contract by contract (book revamp, 3 Dec 2026).
//
// IBKR is the truth for what is held (lib/ibkrPositions.js). Each option leg is compared as its own
// contract with its sign; shares and futures by signed quantity. A difference is named with both
// quantities and the likely cause; no difference means nothing to say. Near-dated QQQ options are the
// day-trading journal's (lib/dayTradeJournal.js journalOnlyOption): held at IBKR and not in the book,
// they are left out; a card the book holds is compared like any other.
//
// Pure: snapshot and rows in, findings out. The store and the routes are in api/tradecard.js.
import { snapshotContracts, bookContracts, contractKeyOf } from './ibkrPositions.js';
import { journalOnlyOption } from './dayTradeJournal.js';

export const IBKR_RECON_KEY = 'dvcap:ibkr:recon:v1';
export const SNAPSHOT_STALE_HOURS = 30;
const EPS = 1e-6;

const journals = (e, today) => e.kind === 'option' && !!journalOnlyOption(String(e.key.slice(2)).split('|')[0], { expiry: String(e.key).split('|')[1], opened: today });
export function likelyCause(ibkr, dvcap) {
  if (Math.abs(dvcap) < EPS) return 'held at IBKR, not in the book: opened and not booked';
  if (Math.abs(ibkr) < EPS) return 'in the book, not at IBKR: closed, expired or assigned and not booked';
  if (Math.sign(ibkr) !== Math.sign(dvcap)) return 'opposite sides: a leg entered the wrong way round';
  return Math.abs(ibkr) > Math.abs(dvcap) ? 'IBKR holds more: an add not booked' : 'IBKR holds less: a partial close not booked';
}

// todayNets: Map(contract key → today's signed net) from IBKR's same-day report (lib/bookMcp.js
// todayNets), or null. A difference those fills account for exactly is labelled "today's fill, not
// booked yet" (today: true) instead of a mismatch, and does not make the book read out of step:
// tomorrow's statement books it.
export const TODAY_NOTE = 'today\'s fill, not booked yet (IBKR same-day report; tomorrow\'s statement books it)';
export function reconcileBook({ snapshot, rows = [], now = new Date(), todayNets = null } = {}) {
  const today = now.toISOString().slice(0, 10);
  if (!snapshot?.positions) return { ok: null, at: null, why: 'no IBKR snapshot yet', diffs: [] };
  const ib = snapshotContracts(snapshot), bk = bookContracts(rows);
  const keys = [...new Set([...ib.keys(), ...bk.keys()])].sort();
  const diffs = [];
  let compared = 0, left = 0;
  for (const k of keys) {
    const a = ib.get(k), b = bk.get(k);
    const e = a || b;
    // Only what the book does NOT hold: a near-dated QQQ card the book has is compared like any other.
    if (!b && journals(e, today)) { left++; continue; }
    compared++;
    const ibkr = a?.qty ?? 0, dvcap = b?.qty ?? 0;
    if (Math.abs(ibkr - dvcap) < EPS) continue;
    const t = todayNets?.get?.(k);
    const fromToday = t != null && Math.abs(t) > EPS && Math.abs((ibkr - dvcap) - t) < EPS;
    diffs.push({ contract: e.label, key: k, kind: e.kind, ibkr, dvcap, note: fromToday ? TODAY_NOTE : likelyCause(ibkr, dvcap), ...(fromToday ? { today: true } : {}), ids: b?.ids || [], conids: a?.conids || [] });
  }
  const ageH = (now - Date.parse(snapshot.at)) / 36e5;
  const pendingToday = diffs.filter(d => d.today).length;
  return { ok: diffs.length === pendingToday, at: snapshot.at, checkedAt: now.toISOString(), stale: !(ageH <= SNAPSHOT_STALE_HOURS),
    compared, leftToJournal: left, ...(pendingToday ? { pendingToday } : {}), diffs };
}

// Per position, what IBKR holds of it: { qty, matched }. A position matches when none of its
// contracts differs. qty is in the position's own terms (contracts of the spread, shares), read from
// its first leg — only when no other open position shares that contract, else null.
export function ibkrForPositions(positions = [], recon, snapshot) {
  if (!recon || recon.ok == null) return positions;
  const ib = snapshotContracts(snapshot);
  const bad = new Set(recon.diffs.filter(d => !d.today).map(d => d.key));
  const owners = new Map();
  const keysOf = positionKeySigns;
  for (const p of positions) for (const { key } of keysOf(p)) owners.set(key, (owners.get(key) || 0) + 1);
  return positions.map(p => {
    const ks = keysOf(p);
    const matched = ks.every(k => !bad.has(k.key));
    const lead = ks[0];
    const qty = owners.get(lead.key) === 1 ? +(((ib.get(lead.key)?.qty) ?? 0) / lead.sign).toFixed(4) : null;
    return { ...p, ibkr: { qty, matched } };
  });
}

// What IBKR holds that the book does not, as a list the Position Desk can show beside the book.
export function ibkrOnly(recon, snapshot) {
  if (!recon?.diffs) return [];
  const byKey = new Map((snapshot?.positions || []).map(p => [p.key, p]));
  return recon.diffs.filter(d => Math.abs(d.dvcap) < EPS).map(d => {
    const p = byKey.get(d.key) || {};
    return { contract: d.contract, kind: d.kind, symbol: p.symbol ?? null, qty: d.ibkr, avgPrice: p.avgPrice ?? null, mark: p.mark ?? null, currency: p.currency ?? null, ...(d.today ? { today: true, note: TODAY_NOTE } : {}) };
  });
}

// A get_positions position's contracts with their signs per unit of the position.
export function positionKeySigns(p) {
  const dir = p.side === 'short' ? -1 : 1;
  return p.legs?.length
    ? p.legs.map(l => ({ key: contractKeyOf({ kind: 'option', symbol: p.symbol, right: l.right, strike: l.strike, expiry: l.expiry }), sign: (l.side === 'short' ? -1 : 1) * dir * (l.ratio || 1) }))
    : [{ key: contractKeyOf({ kind: p.instrument === 'future' ? 'future' : 'stock', symbol: p.symbol, currency: p.currency }), sign: dir }];
}
export const positionKeys = (p) => positionKeySigns(p).map(k => k.key);
