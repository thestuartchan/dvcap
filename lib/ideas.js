// lib/ideas.js — the Pipeline (Book redesign B6, 27 Dec 2026): what is coming, on one board.
//
// FOUR COLUMNS, one card each, left to right as a trade moves:
//   Ideas    Trading Ideas cards watching or ready, not taken; UAE working-buy levels
//   Staged   a plan written (lib/plans.js put_plan), no fill yet
//   Entered  a plan partly filled
//   Live     a plan filled whose position is still open, or a taken card whose position is held
//            (a taken card the book can't find sits here too, tagged "not found in the book")
// and below them what finished in the last 14 days (closed, passed, expired, lapsed, cancelled).
//
// THE CARDS live in the Trading Ideas page's own store, which dvcap cannot read; the 16:38 run
// copies them in with the Book connector's put_ideas (IDEAS_KEY). Plans are dvcap's own. Pure: the
// route (api/flex-sync.js ?book2=pipeline) reads the stores and hands them in.
// PRIVATE: Stu's ideas, plans and positions. The signed-in Book page only.

export const IDEAS_KEY = 'dvcap:ideas:v1';
export const IDEAS_PAGE = 'https://claude.ai/artifact/TBGYyXqd33rR8LmzMmXwGE';
export const MAX_IDEAS = 120;
export const RECENT_DAYS = 14;
const ACTIVE = new Set(['watching', 'ready']);
const DONE = new Set(['closed', 'passed', 'expired']);
const LIVE_PLAN = new Set(['open', 'partial']);

const str = (v, n) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null);
const day = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);

// put_ideas: the board's cards, trimmed to what the Pipeline shows. Replaces the whole copy.
export function validateIdeas(args = {}) {
  const extra = Object.keys(args || {}).filter(k => k !== 'ideas');
  if (extra.length) return { error: `unknown argument: ${extra[0]}` };
  if (!Array.isArray(args.ideas)) return { error: 'ideas is a list of Trading Ideas cards' };
  if (args.ideas.length > MAX_IDEAS) return { error: `at most ${MAX_IDEAS} cards` };
  const out = [];
  for (const c of args.ideas) {
    const id = str(c?.id, 80);
    if (!id) return { error: 'every card needs its id' };
    out.push({
      id, ticker: str(c.ticker, 24)?.toUpperCase() || null, side: str(c.side, 12), play: str(c.play, 24), status: str(c.status, 16)?.toLowerCase() || null,
      taken: !!c.taken, structure: str(c.structure, 200), thesisTag: str(c.thesisTag, 80), thesis: str(c.thesis, 500),
      entry: str(c.entry, 240), invalidation: str(c.invalidation, 200), exit: str(c.exit, 200), catalyst: str(c.catalyst, 160),
      sector: str(c.sector, 40), expiry: day(c.expiry), validUntil: day(c.validUntil), updated: str(c.updated, 30), closedAt: day(c.closedAt),
      archived: !!c.archived, triggered: !!c.triggered,
    });
  }
  return { ideas: out };
}

// MATCHING a taken card to the book (29 Dec 2026). A card's ticker can be a pair (LQD/IEF), a basket
// (CIBR + PANW), a name with a note (N225MC (NKD)), an FX pair (USD/JPY) or a listed code (0008.HK);
// a held row can be a futures contract (a root plus a month code) or an option on an underlying. Both
// sides are cut into roots, futures aliases fold the venues' names for one market together, and a
// card matches when any of its legs is held.
const FUT_ALIAS = { NKD: 'N225', N225M: 'N225', N225MC: 'N225', NIY: 'N225', MNK: 'N225', '6J': 'JPY', J: 'JPY', USDJPY: 'JPY', JPYUSD: 'JPY', '6E': 'EUR', EURUSD: 'EUR', MES: 'ES', MNQ: 'NQ', MYM: 'YM' };
const NOISE = new Set(['USD', 'AND', 'VS', 'PAIR', 'BASKET', 'LONG', 'SHORT', 'ETF']);
const rootOf = (t) => {
  const u = String(t || '').toUpperCase().trim();
  if (!u) return null;
  const r = u.replace(/\.(HK|AE|DU|AD|L|T|SS|SZ)$/, '').replace(/^0+(?=\d)/, '');
  return FUT_ALIAS[r] || r;
};
// A futures contract's own code: the root, a month letter, a one- or two-digit year (NKDH7, N225MCH27).
const futRoot = (s) => { const m = String(s || '').toUpperCase().match(/^([A-Z0-9]{1,8}?)([FGHJKMNQUVXZ])(\d{1,2})$/); return m ? m[1] : null; };
export function cardRoots(ticker) {
  const u = String(ticker || '').toUpperCase();
  const toks = u.replace(/[()[\],+&|/]/g, ' ').split(/\s+/).filter(Boolean);
  const out = new Set();
  for (const t of toks) { if (NOISE.has(t) || !/[A-Z0-9]/.test(t)) continue; const r = rootOf(t); if (r) out.add(r); }
  const fx = u.match(/\b([A-Z]{3})\s*\/\s*([A-Z]{3})\b/);   // a known FX pair: its futures market (USD/JPY → JPY)
  if (fx && FUT_ALIAS[fx[1] + fx[2]]) out.add(FUT_ALIAS[fx[1] + fx[2]]);
  return [...out];
}
export function rowRoots(r = {}) {
  const out = new Set();
  for (const v of [r.symbol, r.underlying, r.quoteSymbol]) {
    const s = String(v || '').toUpperCase().split(/\s/)[0];
    if (!s) continue;
    out.add(rootOf(s));
    const f = futRoot(s.replace(/\..*$/, '')); if (f) out.add(rootOf(f));
  }
  out.delete(null);
  return [...out];
}

const planLabel = (p) => (p.legs || []).map(l => (l.kind === 'option' ? `${l.symbol} ${l.expiry?.slice(5) || ''} ${l.strike}${l.right}` : l.symbol) + (l.side === 'short' ? ' short' : '')).join(' / ');
const daysAgo = (iso, today) => (iso ? Math.round((Date.parse(`${today}T12:00:00Z`) - Date.parse(`${String(iso).slice(0, 10)}T12:00:00Z`)) / 864e5) : null);

// ideasDoc: {at, ideas}; plans: PLANS_KEY .plans; held: book2 open rows (symbol, id, label);
// uae: the UAE income rows (name, id, working, price, stage). today: New York date.
export function pipelineView({ ideasDoc = null, plans = {}, held = [], uae = [], today } = {}) {
  const ideas = Array.isArray(ideasDoc?.ideas) ? ideasDoc.ideas : [];
  const heldSyms = new Map();
  for (const r of held) for (const s of rowRoots(r)) if (!heldSyms.has(s)) heldSyms.set(s, r);
  const heldFor = (roots) => { const hit = roots.filter(s => heldSyms.has(s)); return { row: hit.length ? heldSyms.get(hit[0]) : null, hit: hit.length, of: roots.length }; };
  const planList = Object.values(plans || {});
  const cols = { ideas: [], staged: [], entered: [], live: [], done: [] };
  const ideaCard = (c, extra = {}) => ({ type: 'idea', id: c.id, title: c.ticker || c.id, sub: c.structure || c.thesisTag || '', side: c.side, status: c.status,
    entry: c.entry, invalidation: c.invalidation, exit: c.exit, catalyst: c.catalyst, validUntil: c.validUntil, expiry: c.expiry, link: `${IDEAS_PAGE}#${c.id}`, ...extra });

  // Plans first: a plan carries the card it answers.
  const usedIdeas = new Set();
  for (const p of planList) {
    const idea = p.ideaId ? ideas.find(i => i.id === p.ideaId) : null;
    if (idea) usedIdeas.add(idea.id);
    const card = { type: 'plan', id: p.id, title: planLabel(p) || p.id, sub: p.thesis || idea?.thesisTag || '', state: p.state, qty: p.qty ?? null, filled: p.filled ?? null,
      stop: p.stop ?? null, tp: p.tp ?? null, wrongIf: p.wrongIf || null, stagedAt: day(p.stagedAt), ideaId: p.ideaId || null, source: p.source || null, ibkrInstructionId: p.ibkrInstructionId || null,
      ...(idea ? { link: `${IDEAS_PAGE}#${idea.id}` } : {}) };
    if (p.state === 'open') cols.staged.push(card);
    else if (p.state === 'partial') cols.entered.push(card);
    else if (p.state === 'filled') {
      const { row } = heldFor([...new Set((p.legs || []).flatMap(l => rowRoots({ symbol: l.symbol })))]);
      if (row) cols.live.push({ ...card, positionId: row.id });
      else if ((daysAgo(p.closedAt || p.filledAt, today) ?? 99) <= RECENT_DAYS) cols.done.push({ ...card, state: 'closed' });
    } else if ((daysAgo(p.closedAt || p.editedAt || p.stagedAt, today) ?? 99) <= RECENT_DAYS) cols.done.push(card);
  }
  // Cards with no plan.
  for (const c of ideas) {
    if (usedIdeas.has(c.id) || c.archived && !(c.closedAt && daysAgo(c.closedAt, today) <= RECENT_DAYS)) continue;
    if (c.taken && c.status !== 'closed') {
      const m = heldFor(cardRoots(c.ticker));
      cols.live.push(ideaCard(c, m.row ? { positionId: m.row.id, ...(m.of > 1 && m.hit < m.of ? { note: `${m.hit} of ${m.of} legs found in the book` } : {}) }
        : { unmatched: true, note: 'marked taken on the card, but no open position in the book matches its ticker: the order may still be working, or the ticker names the trade differently' }));
      continue;
    }
    if (ACTIVE.has(c.status)) { cols.ideas.push(ideaCard(c)); continue; }
    if (DONE.has(c.status) && (daysAgo(c.closedAt || c.updated, today) ?? 99) <= RECENT_DAYS) cols.done.push(ideaCard(c));
  }
  // UAE working buys: an income idea is a level the basket waits for.
  for (const u of uae || []) {
    if (u.working == null || u.stage === 'held') continue;
    cols.ideas.push({ type: 'income', id: `uae-${u.id}`, title: u.name || u.id, sub: `UAE income · buy at AED ${u.working}${u.price != null ? `, now AED ${u.price}` : ''}`,
      gapPct: u.price ? Math.round(((u.price - u.working) / u.working) * 1000) / 10 : null });
  }
  const rank = (c) => (c.type === 'income' ? 2 : c.status === 'ready' ? 0 : 1);
  cols.ideas.sort((a, b) => rank(a) - rank(b) || String(a.title).localeCompare(String(b.title)));
  return { ok: true, at: ideasDoc?.at || null, today, columns: cols, counts: Object.fromEntries(Object.entries(cols).map(([k, v]) => [k, v.length])), page: IDEAS_PAGE,
    livePlans: planList.filter(p => LIVE_PLAN.has(p.state)).length };
}
