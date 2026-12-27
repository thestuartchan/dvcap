// src/TradeConsole.jsx — the Console tab.
//
// Lives in its own module because it did not, and that cost three blank tabs in a row. App.jsx
// carries every tab in one ~8,000-line file, so a splice-style edit to one component silently
// damaged another: helpers removed with their region, a prop dropped at one call site, a ctx
// destructure left stale after a hoist. Each built cleanly and failed only in the browser.
// Guards now catch all three, but the structural fix is this — edits here cannot reach the rest
// of the dashboard, and the surface a change can break is a file you can read in one sitting.
//
// The contract with App.jsx is the TradeConsole props below: live regime and its qualifiers, the
// price feed, and the regime history. Everything else is derived here or imported from lib/.

import { isCashEquivalent } from "../lib/cashEquivalents.js";
import { Fragment, useState, useEffect, useMemo, useCallback } from "react";
import { multiplierFor, backfillMultipliers, quoteConvention, looksMisquoted, isUnambiguousFuture } from '../lib/futures.js';
import { cryptoSymbolCheck, cryptoQuoteSymbol, isSpotCrypto, isCryptoAsset, assetClassGroups, priceMaxDp } from '../lib/crypto.js';
import { fundingRead, basisRead, isHlPerp, hlPerpCoin, estimateLiquidation, liquidationVsStop } from '../lib/hyperliquid.js';
import {
  AreaChart, Area, BarChart, Bar, PieChart, Pie, Cell,
  XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, ReferenceLine,
} from "recharts";
import { C, P } from "./theme.js";
import { SLabel, Card, Btn, StaleChip } from "./ui.jsx";
import { navCheck, NAV_DRIFT_PCT, pricesStamp, nlvDate } from "../lib/consoleStamps.js";
import { dubaiEt, dubaiEtStamp } from "../lib/timeFmt.js";
import { ASSETS } from "../lib/assets.js";
import { derivePosition, applyRolls, splitIntoTrades, collapseFills, oversellSplit, positionPnl, levelHit, levelHits, distancePct, POINT_TOLERANCE_PCT, archiveCurve } from "../lib/positions.js";
import { sideOf, isShort, openSideFor, closeSideFor, geometryCheck, levelVocab, fillVerb, SIDES, SIDE_LABEL, DEFAULT_SIDE } from "../lib/side.js";
import { fmtPrice } from "../lib/price.js";
import { markGap, statementMark } from "../lib/listings.js";
import { currentStop, stopChange, setInitialStop, stopStory, entered } from "../lib/stops.js";
import { archivePeriods, hiddenSummary, returnStats, splitReturns, archiveKindOf, archiveSorter, ARCHIVE_KINDS, ARCHIVE_SORTS, GRAINS } from "../lib/archive.js";
import { isOptionTrade } from "../lib/tradecard.js";
import { CURRENCY_CODES, fxSymbolsFor, ratesFrom, convert, fxRisk, fmtCcy, resolveRowCurrency } from "../lib/fxrates.js";
import { addToLoser } from "../lib/discipline.js";
import { decisionEntry, lastClosedWasWin, overrideTrend, guardOutcomes } from "../lib/decisions.js";
import { stopWidth, ATR_STATUS } from "../lib/atr.js";
import { preTradeGuards, guardStates } from "../lib/guards.js";
import { riskCoverage, rowExposure, stopOf } from "../lib/exposure.js";
import { bookExposure, parseOptionSymbol, contractKey, expiredLine } from "../lib/bookExposure.js";
import { sizeTrade, sizeFuture, sizerRun, reconcileRuns, mismatchReview, capReview, futuresReview, leveragedReview, SIZER_LIMITS, SINGLE_NAME_EXEMPT } from "../lib/sizer.js";
import { leverageFor, SWING, roomInWrappers } from "../lib/leverage.js";
import { modelledDelta } from "../lib/blackscholes.js";
import { stateOf, byState, afterFill, thesisOk, thesisHint, THESIS_MIN_WORDS, archivePatch, restorePatch, hoursToArchive, TABS } from "../lib/lifecycle.js";
import { normalizeRows } from "../lib/rowRepairs.js";
import { fitId } from "../lib/rowIds.js";
import { sameTradeCards, sameTradeLine, entrylessCards, entrylessLine } from "../lib/optionLedger.js";
import { parseCommand, resolveCandidates, commandRow, commandSummary, firstFill, priceText } from "../lib/commandBar.js";
import { actionItems } from "../lib/actions.js";
import { applyDraft, pairWaiting, LEVEL_LABEL as JOURNAL_LEVEL_LABEL } from "../lib/journalInbox.js";
import { provisionalBadge } from "../lib/sameDayFills.js";
import JournalDrafts from "./JournalDrafts.jsx";
import FillAudit from "./FillAudit.jsx";
import { undoCarryOver } from "../lib/fillAudit.js";
import { useRef } from "react";
import { isDerivativeRow, underlyingOf, legLabel, optionDerived, exposureLines, optionRow, optionLevelVocab, hardDateCheck, defaultHardDate, staleHardDates,
         markOf, spreadShape, INSTRUMENTS, INSTRUMENT_LABEL, LEG_RIGHTS, LEG_SIDES, MAX_LEGS, expiryLabel, instrumentOf } from "../lib/instruments.js";
// A stable empty object for memo dependencies: a fresh `{}` on every render would recompute the
// whole book each time the feed had nothing to say.
const EMPTY_OBJ = Object.freeze({});
// The book's four state tabs plus Crypto. The crypto card (perps, exchange ledger, one section per
// chain) is read from the venue and the chain, not from rows, so it is not a state of a trade — but
// rendered under every tab it sat above the archive, and on the Archive tab the archive appeared to
// be missing. Its own tab keeps it off the others.
// CLOSED has no tab of its own: a trade flat for under 24 hours is the archive's newest entry that
// is still editable, and it heads the Archive tab. The state itself is unchanged (lib/lifecycle.js);
// only where it is shown moved. Anything that asks for the CLOSED tab lands on Archive.
const BOOK_TABS = Object.freeze([...TABS.filter(t => t.id !== "CLOSED"), { id: "CRYPTO", label: "Crypto" }]);
const tabFor = (t) => (t === "CLOSED" ? "ARCHIVED" : t);
import { REGIME_SIZING, regimeMultiplier, sizeSuggestion, equityFreshness, EQUITY_STALE_DAYS, DEFAULT_BASE_RISK_PCT, DEFAULT_TARGET_PCT, CREDIT_DANGER_CAP } from "../lib/sizing.js";
import { companyName } from "../lib/companyNames.js";
import { tickerHint, resolvedLabel } from "../lib/tickerHints.js";
import { moveGroupOnto } from "../lib/reorder.js";
import { snapshotOf, writeSnapshot } from "../lib/bookSnapshot.js";
import { HOLD_TYPES, HOLD_LABEL, anA, holdSettings, defaultDrawdown, otherTypesLine, leveragedLongHoldNote, ccyOfSymbol, exposureRootOf, correlationTable, effectiveExposure, exposureStrip } from "../lib/holdTypes.js";
import { syncStatus } from "../lib/flexStatus.js";
import { searchBook } from "../lib/positionSearch.js";
import { FACTORS, FACTOR_SYMBOLS, TAGS, tagOf, LIST_GROUPS, listGroupOf, groupCounts, sortByGroup, filterByGroups, holdingsOf, factorExposure, scenarioPnl, overnightFlag } from "../lib/factorExposure.js";
import { lastSettledSession, sessionsBetween } from "../lib/ratios.js";
import { tvFutureSymbol } from "../lib/futuresQuote.js";

// Shown in the sizing note; kept a constant so the copy and the cap cannot drift apart.
const CREDIT_DANGER_CAP_LABEL = `×${CREDIT_DANGER_CAP.toFixed(2)}`;

// Insurance-book tickers, for the "insurance overlap" tag (ASSETS is the insurance universe).
const INSURANCE_TICKERS = (() => {
  const m = {};
  for (const a of ASSETS) for (const t of (a.tickers || [])) if (t?.t) m[t.t.toUpperCase()] = a.name;
  return m;
})();
const reEsc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// How a symbol sits vs the live regime: its tickers appear in the regime's best/worst asset lists.
function regimeFitFor(sym, regime) {
  if (!sym || !regime) return { fit: "neutral", where: null };
  const re = new RegExp(`\\b${reEsc(sym.toUpperCase())}\\b`, "i");
  const hitBest = (regime.best || []).find(x => re.test(x));
  if (hitBest) return { fit: "tailwind", where: hitBest };
  const hitWorst = (regime.worst || []).find(x => re.test(x));
  if (hitWorst) return { fit: "headwind", where: hitWorst };
  return { fit: "neutral", where: null };
}


// A number field that COMMITS ON BLUR OR ENTER, not per keystroke — so a multi-digit quantity can
// be typed. `dk` is the draft key; while a draft exists it wins over the stored value.
const NumCommit = ({ dk, value, onCommit, placeholder, width = 84, title, drafts = {}, setDraft, clearDraft }) => {
  // `drafts` defaults to {} deliberately: this component is rendered from more than one place, and
  // a caller that forgets the draft store should lose the draft behaviour, not crash the tab. The
  // Console went blank once because `drafts[dk]` was read on an undefined store.
  const draft = drafts[dk];
  const shown = draft !== undefined ? draft : (value ?? "");
  const commit = () => {
    if (draft === undefined) return;
    const n = draft === "" ? null : +draft;
    clearDraft(dk);
    if (draft !== "" && !Number.isFinite(n)) return;   // reject junk rather than storing NaN
    onCommit(n);
  };
  return (
    <input
      value={shown} title={title} placeholder={placeholder} inputMode="decimal"
      onChange={e => setDraft(dk, e.target.value)}
      onBlur={commit}
      onKeyDown={e => { if (e.key === "Enter") { e.target.blur(); } if (e.key === "Escape") clearDraft(dk); }}
      style={{
        width, padding: "5px 8px", borderRadius: 7, fontSize: 12.5, background: C.surf, color: C.text,
        border: "1.5px solid " + (draft !== undefined ? C.blue : C.bdr),
      }} />
  );
};


// The fill form, rendered INLINE inside the row it belongs to (see PositionRow). It previously sat
// in its own card near the bottom of the page, so pressing "Record a buy" on a row appeared to do
// nothing — the form it opened was off-screen.
// P1 — one guard, rendered. Colour carries the state and the note carries the reason, because a
// coloured dot with no sentence teaches nothing and gets tuned out inside a week.
const GUARD_TONE = {
  red:     { fg: C.red,   bg: C.rBg, bd: C.rBdr, mark: "●" },
  amber:   { fg: C.amber, bg: C.aBg, bd: C.aBdr, mark: "●" },
  green:   { fg: C.green, bg: C.gBg, bd: C.gBdr, mark: "●" },
  unknown: { fg: C.muted, bg: C.surf, bd: C.bdr, mark: "○" },
};
const GuardRow = ({ g }) => {
  const t = GUARD_TONE[g.state] || GUARD_TONE.unknown;
  return (
    <div style={{ display: "flex", gap: 8, alignItems: "baseline", padding: "4px 8px", borderRadius: 6,
                  background: g.state === "green" ? "transparent" : t.bg,
                  border: "1px solid " + (g.state === "green" ? "transparent" : t.bd) }}>
      <span style={{ color: t.fg, fontSize: 11, lineHeight: 1.4 }}>{t.mark}</span>
      <span style={{ fontSize: 11, fontWeight: 800, color: C.lbl, minWidth: 124 }}>{g.label}</span>
      <span style={{ fontSize: 11.5, color: g.state === "green" ? C.muted : t.fg,
                     fontWeight: g.state === "red" ? 700 : 500, lineHeight: 1.45 }}>{g.note}</span>
    </div>
  );
};

// ── THE ENTRY ROW ─────────────────────────────────────────────────────────────
// The always-present line at the bottom of a card's fills: side · qty · price · date · [Enter].
// It replaces the Bought / Sold buttons and the pop-up Record panel (console rework, Step 3): the
// control that records what happened no longer moves, and recording a fill appends a row above it
// and leaves it where it was, cleared.
//
// One draft at a time, held in the console's `fillFor` — the same object the pre-trade panel, the
// add-to-loser banner, the oversell check and the decision log already read — so typing into the
// row lights the guards for THIS row exactly as the form did, and nothing about what gets logged
// changed. The row of any other card shows blank until it is typed into.
//
// THE THESIS IS REQUIRED. Enter with no thesis (lib/lifecycle.js thesisOk) does not record: the
// draft stays in the boxes and a one-line prompt opens above them. Nothing typed is lost.
const EntryRow = ({ ctx, row }) => {
  const r = row;
  const { fillFor, draftFill, saveFill, declineFill, setFillFor, guardPanel, upd, nInput } = ctx;
  const mine = fillFor?.rowId === r.id ? fillFor : null;
  const d = r.derived;
  const fv = fillVerb(r.side);
  const openSide = openSideFor(r.side);
  const side = mine?.side ?? openSide;
  const isOpening = side === openSide;
  const stop = (r.levels || []).find(l => l.kind === "stop" && l.at != null);
  const adding = mine && isOpening ? addToLoser({ derived: d, pct: r.pnl?.unrealizedPct, side, fillPrice: mine.price }) : null;
  const oversell = mine ? oversellSplit(d, { side, qty: +mine.qty }) : null;
  const onKey = (e) => { if (e.key === "Enter") { e.preventDefault(); saveFill(); } if (e.key === "Escape") setFillFor(null); };
  const IN = { padding: "5px 8px", border: "1.5px solid " + C.bdr, borderRadius: 7, fontSize: 12.5, background: C.surf, color: C.text };
  const needThesis = !!mine?.needThesis && !thesisOk(r.thesis);
  return (
    <div onKeyDown={onKey} style={{ marginTop: 6, padding: "9px 11px", borderRadius: 9, background: mine ? C.bg : "transparent",
                                    border: "1.5px " + (mine ? "solid " + (isOpening ? C.green : C.blue) : "dashed " + C.bdr) }}>
      {needThesis && (
        <div style={{ marginBottom: 8, padding: "8px 10px", borderRadius: 8, background: C.aBg, border: "1.5px solid " + C.amber }}>
          <div style={{ fontSize: 12.5, fontWeight: 800, color: C.amber }}>One line on why, at least {THESIS_MIN_WORDS} words, before this is recorded.</div>
          <div style={{ fontSize: 11.5, color: C.mid, marginTop: 2, lineHeight: 1.5 }}>The monthly review reads the thesis, and a trade with no stated reason cannot be reviewed against anything. Your fill is still in the boxes below.</div>
          <input autoFocus value={r.thesis || ""} onChange={e => upd(r.id, { thesis: e.target.value })} placeholder="e.g. accumulate on a pullback to the 200-day"
            onKeyDown={e => { if (e.key === "Enter" && thesisOk(e.target.value)) { e.preventDefault(); saveFill(); } }}
            style={{ ...IN, width: "100%", boxSizing: "border-box", marginTop: 6, borderColor: thesisOk(r.thesis) ? C.green : C.aBdr }} />
          <div style={{ fontSize: 11.5, fontWeight: 700, marginTop: 4, color: thesisOk(r.thesis) ? C.green : C.amber }}>{thesisHint(r.thesis)}</div>
        </div>
      )}
      {adding && (
        <div style={{ marginBottom: 8, padding: "8px 10px", borderRadius: 8, background: C.aBg, border: "1.5px solid " + C.amber }}>
          <div style={{ fontSize: 12.5, fontWeight: 800, color: C.amber }}>
            ⚠ This is add #{adding.addNumber} to a position that is down {Math.abs(adding.drawdownPct)}%
            {adding.worseThanAverage === true && <span style={{ fontWeight: 700 }}> — {adding.adverseSide} your {adding.avgCost?.toFixed(2)} average</span>}
          </div>
          <div style={{ fontSize: 11.5, color: C.mid, marginTop: 3, lineHeight: 1.5 }}>
            {adding.evidence.line}{" "}
            <span style={{ color: C.lbl }}>From {adding.evidence.window}, reviewed {adding.evidence.asOf}. Nothing here stops you — record the fill if that is the trade.</span>
          </div>
        </div>
      )}
      {mine && guardPanel && (
        <div style={{ marginBottom: 8, padding: "7px 9px", borderRadius: 8, background: C.surf, border: "1px solid " + C.bdr }}>
          <div style={{ display: "flex", alignItems: "baseline", gap: 8, marginBottom: 4, flexWrap: "wrap" }}>
            <span style={{ fontSize: 10, fontWeight: 800, letterSpacing: 0.5, color: C.lbl, textTransform: "uppercase" }}>Before you record this</span>
            <span style={{ fontSize: 10.5, fontWeight: 800, color: guardPanel.worst === "red" ? C.red : guardPanel.worst === "amber" ? C.amber : C.muted }}>
              {guardPanel.red ? `${guardPanel.red} flagged` : guardPanel.amber ? `${guardPanel.amber} worth a look` : "nothing flagged"}
              {guardPanel.unknown ? ` · ${guardPanel.unknown} unknown` : ""}
            </span>
            <span style={{ marginLeft: "auto", fontSize: 10, color: C.muted }}>advisory — none of this blocks the fill</span>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
            {guardPanel.guards.filter(g => g.id !== "addToLoser" || !adding).map(g => <GuardRow key={g.id} g={g} />)}
          </div>
        </div>
      )}
      <div style={{ display: "flex", gap: 8, alignItems: "flex-end", flexWrap: "wrap" }}>
        <label style={{ fontSize: 10.5, color: C.lbl, fontWeight: 700 }}>Side<br />
          <select value={side} onChange={e => draftFill(r, { side: e.target.value, intent: e.target.value === openSide ? "buy" : "sell" })}
            style={{ ...IN, fontWeight: 800, color: isOpening ? C.green : C.blue, width: 96 }}>
            <option value={openSide}>{fv.openShort}</option>
            <option value={closeSideFor(r.side)}>{fv.closeShort}</option>
          </select></label>
        <label data-entry="qty" style={{ fontSize: 10.5, color: C.lbl, fontWeight: 700 }}>Qty<br />{nInput(mine?.qty ?? "", v => draftFill(r, { qty: v }), d.qty > 0 && !isOpening ? String(d.qty) : "qty", 78)}</label>
        <label style={{ fontSize: 10.5, color: C.lbl, fontWeight: 700 }}>{r.opt ? "Combo price" : "Price"}<br />{nInput(mine?.price ?? "", v => draftFill(r, { price: v }), ctx.priceOf(r) != null ? String(ctx.priceOf(r)) : "price", 92)}</label>
        <label style={{ fontSize: 10.5, color: C.lbl, fontWeight: 700 }}>Date<br />
          <input type="date" value={mine?.date ?? ctx.todayISO} onChange={e => draftFill(r, { date: e.target.value })} style={{ ...IN, padding: "4px 7px" }} /></label>
        <label style={{ fontSize: 10.5, color: C.lbl, fontWeight: 700, flex: "1 1 120px", minWidth: 100 }}>Note<br />
          <input value={mine?.note ?? ""} onChange={e => draftFill(r, { note: e.target.value })} placeholder="optional" style={{ ...IN, width: "100%", boxSizing: "border-box" }} /></label>
        {isOpening && mine && (
          <label style={{ fontSize: 10.5, color: C.lbl, fontWeight: 700 }}>Holding as<br />
            <span style={{ display: "flex", gap: 4, marginTop: 2 }}>
              {["swing", "intraday"].map(k => (
                <button key={k} onClick={() => draftFill(r, { hold: mine.hold === k ? null : k })}
                  style={{ cursor: "pointer", padding: "5px 9px", borderRadius: 7, fontSize: 11.5, fontWeight: 700,
                           border: "1.5px solid " + (mine.hold === k ? C.blue : C.bdr), background: mine.hold === k ? C.blBg : C.surf, color: mine.hold === k ? C.blue : C.mid }}>{k}</button>
              ))}
            </span></label>
        )}
        <Btn onClick={saveFill} disabled={!mine} color={C.onFill} bgColor={isOpening ? C.green : C.blue} label={`Enter ↵ ${isOpening ? fv.openShort : fv.closeShort}`} />
        {mine && isOpening && <Btn onClick={declineFill} color={C.amber} bgColor={C.aBg} label="Decided against it" />}
        {mine && <button onClick={() => setFillFor(null)} title="clear (Esc)" style={{ cursor: "pointer", background: "none", border: "none", color: C.muted, fontWeight: 700, fontSize: 12 }}>clear</button>}
        {!mine && stop && d.qty > 0 && (
          <button onClick={() => draftFill(r, { side: closeSideFor(r.side), intent: "stopped", qty: String(d.qty), price: String(stop.at), note: "stopped out", stopAt: stop.at })}
            title="Prefill the whole position at your stop — then correct the price to the real fill"
            style={{ cursor: "pointer", background: "none", border: "1.5px solid " + C.bdr, borderRadius: 7, padding: "4px 9px", color: C.red, fontWeight: 700, fontSize: 11.5 }}>🛑 stopped out</button>
        )}
      </div>
      <div style={{ marginTop: 5, fontSize: 11, color: C.lbl, lineHeight: 1.5 }}>
        {oversell ? (
          <span style={{ fontWeight: 700, color: C.amber }}>⚠ That is more than the {oversell.closeQty} open. Recording it closes this row and opens a {SIDE_LABEL[oversell.side]} row for the other {oversell.excessQty}.</span>
        ) : mine?.intent === "stopped" && mine.stopAt != null && Number.isFinite(+mine.price) && +mine.price !== +mine.stopAt ? (() => {
          const slip = ((+mine.price - +mine.stopAt) / +mine.stopAt) * 100;
          return <span style={{ fontWeight: 800, color: slip < 0 ? C.red : C.green }}>{slip < 0 ? "▼" : "▲"} {Math.abs(slip).toFixed(2)}% {slip < 0 ? "worse than" : "better than"} your {mine.stopAt} stop</span>;
        })() : mine ? (
          <span>Enter records it. {isOpening ? `The first ${fv.openShort.toLowerCase()} moves this card to OPEN by itself.` : "Closing part keeps the card OPEN and books realised P&L at your average; closing all of it moves the card to CLOSED."}</span>
        ) : (
          <span>Type here to record a fill — nothing is prefilled, and nothing is ordered.</span>
        )}
      </div>
    </div>
  );
};

// ── Console row components, at MODULE SCOPE ──────────────────────────────────
// These were originally declared inside TradeConsole. That is a React trap: a component declared
// inside another gets a NEW function identity on every parent render, so React treats it as a
// different component type, unmounts the old tree and mounts a fresh one. Every DOM node is
// replaced — which destroys focus mid-typing. It is why entering a quantity kicked the cursor out
// of the field after each character; holding the draft value in the parent preserved the VALUE but
// could not preserve focus, because the input element itself was being recreated.
// Hoisted here their identity is constant, so React re-renders in place and focus survives. Every
// value they used from the closure is passed through a single `ctx` object.

const LevelPill = ({ lv, price, ctx, side, on = null }) => {
const { kindCol } = ctx;
  const hit = levelHit(lv, price, side);
  const d = distancePct(lv, price);
  return (
    <span title={lv.note || undefined} style={{
      display: "inline-flex", gap: 5, alignItems: "baseline", padding: "2px 8px", borderRadius: 6,
      // Coloured at rest too, at reduced strength. A grey chip made every level look the same until
      // it fired, which is the moment you least need help telling them apart — the read you want at
      // a glance is "where are my stops", not "which one is live right now".
      border: "1.5px solid " + kindCol(lv.kind) + (hit ? "" : "66"),
      background: hit ? (lv.kind === "buy" ? C.gBg : lv.kind === "sell" ? C.blBg : C.rBg) : C.surf,
      fontSize: 11.5, fontWeight: 700, color: hit ? kindCol(lv.kind) : C.mid,
    }}>
      <span style={{ color: kindCol(lv.kind) }}>{hit ? "●" : "○"}</span> {lv.kind}{on ? <span style={{ color: C.lbl, fontWeight: 600 }}> {on === "underlying" ? "under" : "combo"}</span> : null} {lv.at ?? "—"}{lv.to ? `–${lv.to}` : ""}
      {d != null && !hit && <span style={{ color: C.lbl, fontWeight: 600 }}>{d > 0 ? "+" : ""}{d}%</span>}
    </span>
  );
};

// Calendar days between two ISO dates — the archive's own definition of "how long was this held",
// which is what separates a swing from a scalp. Returns null when either end is unknown (a holding
// opened before the broker's trade window has no recorded entry date to measure from).
const daysBetween = (a, b) => {
  if (!a || !b) return null;
  const t0 = Date.parse(a), t1 = Date.parse(b);
  if (!Number.isFinite(t0) || !Number.isFinite(t1)) return null;
  return Math.round((t1 - t0) / 86400000);
};

// A thin vertical rule between the row's three groups. Its own component so the header reads as
// the three groups it is, rather than as a run of spans.
// WHICH TICKER TO QUOTE. A row's symbol is what YOU call it; the quote feed may call it something
// else entirely. Yahoo has no MNQ and its MGC is an unrelated $280 stock, so a futures row asking
// for its own symbol got someone else's price or none at all. `quoteSymbol` overrides it per row,
// and a bare futures root is given the =F suffix the feed expects.
// ONE LIST, NOT TWO. This was a hand-kept set that had drifted to fifteen of the contracts in
// lib/futures.js and had no idea what any of them was worth — which is how MGC ended up quoted
// correctly and valued at a tenth of the truth. Same table now answers both questions.
// THE GUARD EXISTS; THIS IS WHERE IT WAS NOT USED. Membership of the multiplier table is not the
// same question as "is this symbol a futures contract" — ten of those roots are also real equity
// tickers and two are the names of spot crypto assets. Keyed off the table alone, typing MET for
// MetLife created a ×0.1 Micro-Ether row quoting MET=F, and CL for Colgate a ×1000 crude one.
// lib/futures.js says so in a comment above the very set that prevents it; it simply was not asked.
const looksLikeFuture = (sym) => isUnambiguousFuture(String(sym || '').toUpperCase());
const quoteSym = (r) => {
  const explicit = String(r?.quoteSymbol || '').trim();
  if (explicit) return explicit;
  // An option or spread row is quoted as its UNDERLYING. The contract itself is priced off the
  // greeks feed (see priceOf in the console); the underlying is what breakeven, a second trigger
  // and the company name key off, and it is the only thing Yahoo can quote anyway.
  const sym = isDerivativeRow(r) ? underlyingOf(r) : String(r?.symbol || '').trim();
  // A future Yahoo does not list is quoted on its exact TradingView contract (lib/futuresQuote.js).
  const tv = !isDerivativeRow(r) && r?.margined ? tvFutureSymbol(sym, r?.expiry || r?.contractMonth || null) : null;
  if (tv) return tv;
  if (!isDerivativeRow(r) && (r?.margined || looksLikeFuture(sym))) {
    if (!sym.includes('=') && !sym.includes('.')) return `${sym.toUpperCase()}=F`;
    return sym;
  }
  // BTCUSD and BTCUSDT name the coin unambiguously and price NOTHING as typed, so they are
  // resolved to the pair the feed carries. A bare BTC is deliberately left alone — it is a real
  // ticker for a real security, and turning it into BTC-USD would be a guess about intent.
  if (isHlPerp(sym)) return sym.toUpperCase();
  return cryptoQuoteSymbol(sym);
};

const Div = () => <span className="dvcap-divider" style={{ width: 1, alignSelf: "stretch", background: C.bdr, margin: "0 2px", flexShrink: 0 }} />;

// "held 5 weeks" beats "since 2026-07-15" in a row whose whole job is telling a swing from a
// scalp: the number you want is the DURATION, and the exact date is one click away in the editor.
// ── AGE AT THE SCALE THAT MATTERS ────────────────────────────────────────────
// heldFor answers in DAYS, which is right for a position and useless for a read: an on-chain
// balance fetched six hours ago would report "today", and the entire point of the stamp is to say
// whether it is worth pressing refresh. Minutes, then hours, then fall back to days.
const readAgo = (iso) => {
  const t = Date.parse(String(iso || ''));
  if (!Number.isFinite(t)) return null;
  const mins = Math.floor((Date.now() - t) / 60000);
  if (mins < 0) return 'just now';
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
};

const heldFor = (from) => {
  const d = daysBetween(from, new Date().toISOString().slice(0, 10));
  if (d == null || d < 0) return null;
  if (d === 0) return "today";
  if (d === 1) return "1 day";
  if (d < 21) return `${d} days`;
  if (d < 60) return `${Math.round(d / 7)} weeks`;
  return `${Math.round(d / 30)} months`;
};

// Does a free-text trade label already name this date? A row reading "Aug 18 · since 2026-08-18"
// says one thing twice, and the label is the half the user wrote, so the derived half yields.
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const echoesDate = (label, iso) => {
  if (!label || !iso) return false;
  const t = String(label).toLowerCase();
  const [, mm, dd] = String(iso).split('-');
  if (!mm || !dd) return false;
  const day = String(+dd), mon = MONTHS[+mm - 1];
  const hasDay = new RegExp(`\\b0?${day}\\b`).test(t);
  return hasDay && (t.includes(mon) || new RegExp(`\\b0?${+mm}\\b`).test(t));
};

const PositionRow = ({ r, mode, ctx, reorder = false, prevId = null, nextId = null, idx = 0, dragIdx = -1 }) => {
const {
  prices, priceOf, liveRegime, expanded, setExpanded, upd, del, splitRow, collapseRow, addLevel, updLevel, delLevel, updInitialStop,
  delFill, sizeOpen, setSizeOpen, justMoved, drafts, setDraft, clearDraft, chip, ccyChip, fitChip,
  kindCol, money, pnlCol,
  equityBase, baseCcy, fxRates, baseRisk, targetPct, numOrNull,
  livePositions, sameDayMissing, flexMarks, listingFixes, statementMarkOf,
} = ctx;
  const price = priceOf(r);
  const q = prices?.[quoteSym(r)];
  const fit = regimeFitFor(r.symbol, liveRegime);
  const ins = INSURANCE_TICKERS[r.symbol];
  const open = expanded === r.id;
  const d = r.derived, p = r.pnl;
  // The words for THIS row's direction, in one place. A short opens on a sell and closes on a buy,
  // and every label below follows from that rather than from the words "buy" and "sell".
  const fv = fillVerb(r.side);
  // Share of the book this position represents — the number that turns "+$957" into "is this too
  // big?". Computed in the BASE currency, and simply absent when the FX rate or equity is missing
  // rather than shown as a figure that quietly means something else.
  const mvBase = p.marketValue == null ? null : convert(p.marketValue, r.currency || "USD", baseCcy, fxRates);
  // A FUTURES position's market value is NOTIONAL, not capital committed — one MNQ contract controls
  // ~$59k on a few thousand of margin. Counting that as 28% of the book would say the account is
  // half in futures when almost none of its cash is there. Margined rows report their notional,
  // labelled as such, and stay out of every weight and cash figure.
  // SHARE OF ACCOUNT EQUITY, not of the invested book — the same denominator as "risk per trade"
  // and "default allocation", so a suggestion and the position it is about are measured the same
  // way. The donut above answers a different question, share of what is actually deployed, and both
  // used to be called "of book": INTC read 3.5% in the donut and 1.3% here, on one screen, with
  // nothing saying they were different measurements.
  const weightPct = (equityBase > 0 && mvBase != null && !r.margined) ? +((mvBase / equityBase) * 100).toFixed(1) : null;
  const active = (r.levels || []).filter(l => l.at != null);
  const stopLevel = active.find(l => l.kind === "stop");
  // Hoisted out of the panel so the folded tab can state the answer without the panel being open.
  // One computation, so the summary can never disagree with the detail it hides.
  // Computed once in the parent (with the contract multiplier, which this call site used to omit —
  // every MGC and MNQ suggestion was sized as though one contract were one ounce or one index
  // point). Read here so the card and the decision log cannot show different numbers.
  const sizeMode = r.sizeMode || (stopLevel ? "risk" : "allocation");
  const sug = r.sug;
  const sizeHint = sug.roomQty > 0 ? `room for ${sug.roomQty} more on ${sizeMode === "risk" ? "risk" : "allocation"} sizing`
    : sug.fullQty > 0 ? `at or above full size — ${d.qty || 0} held vs ${sug.fullQty} suggested`
    : sizeMode === "risk" && !stopLevel ? "add a stop and this will size the trade for you"
    : "set your account equity to size this";
  // Per LEVEL: an option row's levels watch the combo mark unless one says "underlying".
  const anyHit = active.some(l => levelHit(l, ctx.priceOf(r, l), r.side));
  const o = r.opt || null;
  const urgent = !!(o?.expired || o?.hardDateReached);
  // ── WHAT KIND OF THING THIS IS, AT A GLANCE ──
  // Every row was blue — the OPEN pill, the left edge, the contract chip — so an option read like a
  // share until the chip was actually read. Options and spreads are violet, futures teal: the left
  // edge, a tag before the ticker, and (for options) the contract chip. Shares stay as they were;
  // they are most of the book and an unmarked row is the default. A hit level or an urgent date
  // still takes the edge, because that is what needs doing.
  const overnight = overnightFlag(r, { open: mode === "open" });
  const kind = o ? { tag: o.instrument === "spread" ? "SPREAD" : "OPTION", col: P.violet700, bg: P.violet50, bdr: P.violet300 }
    : r.margined ? { tag: "FUTURE", col: P.teal700, bg: P.teal50, bdr: P.teal300 } : null;
  // DRAG FROM THE GRIP, NOT THE ROW. The row body opens and closes on click, and making the whole
  // thing draggable turns every mis-timed click into a drag — so `draggable` sits on the grip alone
  // and the row only listens for the drop. The grip also stops the click from bubbling, or picking
  // it up would toggle the row open underneath the drag.
  const reorderable = reorder && !!ctx.dropRow;
  const dragging = ctx.dragId === r.id;
  // WHICH EDGE THE BAR SITS ON, matching what moveOnto will actually do. The dragged row takes the
  // target's index, so coming from ABOVE it lands after the target and the bar belongs on the
  // bottom edge; coming from below it lands before, and the bar goes on top. Getting this backwards
  // would be worse than showing nothing — a confident indicator pointing at the wrong gap.
  const isTarget = reorderable && ctx.dragId && ctx.overId === r.id && !dragging;
  const dropBelow = dragIdx > -1 && dragIdx < idx;
  const dropEdge = !isTarget ? null
    : `inset 0 ${dropBelow ? "-3px" : "3px"} 0 0 ${C.blue}`;
  const cls = [justMoved === r.id ? "dvcap-row-in dvcap-flash" : "dvcap-row-in", "dvcap-drag-target",
               dragging ? "dvcap-dragging" : ""].filter(Boolean).join(" ");
  return (
    <div className={cls} data-row={r.id}
      onDragOver={reorderable && ctx.dragId ? (e => { e.preventDefault(); if (ctx.overId !== r.id) ctx.setOverId(r.id); }) : undefined}
      onDrop={reorderable && ctx.dragId ? (e => { e.preventDefault(); ctx.dropRow(ctx.dragId, r.id); ctx.endDrag(); }) : undefined}
      style={{ border: "1.5px solid " + (urgent ? C.red : anyHit ? C.amber : C.bdr), borderLeft: "4px solid " + (urgent ? C.red : anyHit ? C.amber : kind ? kind.col : mode === "open" ? C.blue : C.bdr), borderRadius: 10, overflow: "hidden",
               ...(dropEdge ? { boxShadow: dropEdge } : null) }}>
      {/* The row is TWO blocks, not one wrapping run: an info block that flexes and wraps inside
          itself, and an action block that never leaves the top line. Letting the whole row wrap put
          0981.HK's buttons on a second line purely because its label was two words long. */}
      <div className="dvcap-row-head" onClick={() => setExpanded(open ? null : r.id)} style={{ display: "flex", alignItems: "center", gap: 9, padding: "9px 12px", cursor: "pointer", background: open ? C.bg : C.surf }}>
        <span style={{ display: "flex", alignItems: "center", gap: 9, flexWrap: "wrap", flex: "1 1 auto", minWidth: 0 }}>
        {/* ── THREE GROUPS, IN ONE ORDER, ALWAYS ──
            WHO it is · WHAT it costs on the tape · WHAT it is doing for you. Everything about the
            instrument sits left of the first divider, everything about the quote between the two,
            and everything about your position — when you bought, how much, what it has made —
            right of the second. Previously the entry date sat between the symbol and the price,
            splitting the identity from the quote and putting position data on the wrong side of
            the row. */}
        {/* MOVE BY BUTTON AS WELL AS BY DRAG. Drag is the fast way and the only way that is no way
            at all on a touch screen or a keyboard, so the same reorder is always reachable as two
            buttons. They are the accessible path, not a fallback nobody tested. */}
        {reorderable && (
          <span style={{ display: "inline-flex", alignItems: "center", gap: 1, flex: "0 0 auto" }}
                onClick={e => e.stopPropagation()}>
            {/* The grip darkens and the cursor becomes a fist while you hold it, so "am I actually
                dragging this" is answerable without looking anywhere else on the page. dragEnd
                fires on a cancelled drag too, which is what clears the state when you let go over
                nothing. */}
            <span draggable
                  onDragStart={e => { ctx.setDragId(r.id); e.dataTransfer.effectAllowed = "move"; }}
                  onDragEnd={ctx.endDrag}
                  title="Drag to reorder"
                  className="dvcap-drag-target"
                  style={{ cursor: dragging ? "grabbing" : "grab", color: dragging ? C.blue : C.muted,
                           fontSize: 13, padding: "0 3px", userSelect: "none" }}>⠿</span>
            {/* MOVED PAST THE VISIBLE NEIGHBOUR, not by one index in `rows`. The stored array
                interleaves setups and open positions, so "down one" there could swap a position
                with a setup that this section does not render — the click would land, the state
                would change, and nothing on screen would move. Targeting the neighbour the reader
                can actually see makes the button mean what it looks like it means. */}
            <button onClick={() => prevId && ctx.dropRow(r.id, prevId)} disabled={!prevId} title="Move up"
                    style={{ cursor: prevId ? "pointer" : "default", background: "none", border: "none",
                             color: prevId ? C.muted : C.bdr, fontSize: 10, lineHeight: 1, padding: "1px 2px" }}>▲</button>
            <button onClick={() => nextId && ctx.dropRow(r.id, nextId)} disabled={!nextId} title="Move down"
                    style={{ cursor: nextId ? "pointer" : "default", background: "none", border: "none",
                             color: nextId ? C.muted : C.bdr, fontSize: 10, lineHeight: 1, padding: "1px 2px" }}>▼</button>
          </span>
        )}
        <span style={{ display: "inline-flex", alignItems: "baseline", gap: 7, minWidth: 0 }}>
          {kind && <span title={kind.tag === "FUTURE" ? "a futures contract" : `an ${kind.tag === "SPREAD" ? "options spread" : "option"} on ${r.symbol}`}
            style={{ alignSelf: "center", fontSize: 9.5, fontWeight: 900, letterSpacing: 0.6, color: kind.col, background: kind.bg, border: "1px solid " + kind.bdr, borderRadius: 5, padding: "1px 5px", whiteSpace: "nowrap" }}>{kind.tag}</span>}
          <b style={{ fontSize: 15 }}>{r.symbol}</b>
          {listGroupOf(r) === "cash" && <span title="a cash equivalent — on the one cash list, so delta 0 and out of the 1.2× rule" style={{ alignSelf: "center", fontSize: 9.5, fontWeight: 800, letterSpacing: 0.5, color: C.green, background: C.gBg, border: "1px solid " + C.gBdr, borderRadius: 5, padding: "1px 5px", whiteSpace: "nowrap" }}>CASH</span>}
          {tagOf(r) && <span title="what this line is for — set in the row" style={{ alignSelf: "center", fontSize: 9.5, fontWeight: 800, letterSpacing: 0.5, color: C.mid, background: C.bg, border: "1px solid " + C.bdr, borderRadius: 5, padding: "1px 5px", textTransform: "uppercase", whiteSpace: "nowrap" }}>{tagOf(r)}</span>}
          {overnight && <span title={`${overnight.text} — info only`} style={{ alignSelf: "center", fontSize: 9.5, fontWeight: 800, letterSpacing: 0.5, color: C.amber, background: C.aBg, border: "1px solid " + C.aBdr, borderRadius: 5, padding: "1px 5px", whiteSpace: "nowrap" }}>HELD PAST SESSION</span>}
          {/* A label that just restates the ticker ("AMD" on AMD) is noise, so it is dropped. */}
          {r.trade && r.trade.trim().toUpperCase() !== r.symbol.toUpperCase()
            ? <span style={{ fontSize: 11.5, color: C.mid, fontWeight: 700, background: C.bg, border: "1px solid " + C.bdr, borderRadius: 6, padding: "1px 7px", whiteSpace: "nowrap" }}>{r.trade}</span> : null}
          {/* THE NAME, when nothing else already says it. A ticker is an identifier, not a memory
              aid — six months on, FRFHF and CIBEY are lookups. It comes from lib/companyNames.js,
              the same map the dashboard uses, and it is skipped when `r.trade` is already carrying
              a label so the row never says the same thing twice. No entry means no name and a bare
              ticker, exactly as before: a guessed name would be worse than none. Muted and last in
              the identity group, because the ticker is still what you scan for. */}
          {!r.trade && (companyName(r.symbol) || ctx.atrFor?.(quoteSym(r))?.detail?.name)
            ? <span style={{ fontSize: 11.5, color: C.muted, fontWeight: 500, whiteSpace: "nowrap",
                             overflow: "hidden", textOverflow: "ellipsis", maxWidth: 190 }}
                    title={companyName(r.symbol) || `${ctx.atrFor(quoteSym(r)).detail.name} — what the feed resolves ${quoteSym(r)} to`}>
                {companyName(r.symbol) || ctx.atrFor(quoteSym(r)).detail.name}</span> : null}
          {/* THE CONTRACT, in words, beside the underlying: "Nov20'26 17/20 C · vertical". The
              ×100 chip is folded into it — an option row says it is an option. */}
          {o ? (o.legs.length ? chip(`${o.label} · ${o.shape}`, P.violet700, P.violet50, P.violet300) : chip(`${o.instrument} · legs to fill in`, C.amber, C.aBg, C.aBdr)) : d.multiplier > 1 ? chip(`×${d.multiplier}`, C.amber, C.aBg, C.aBdr) : null}
          {/* SHORT IS MARKED, LONG IS NOT. Every number on a short row is the mirror of the one a
              reader expects — the stop is above, the target below, and a falling price is a gain —
              so the row says which it is rather than leaving the reader to infer it from levels
              that look upside down. Long stays unmarked because it is the overwhelming majority
              and a chip on every row is a chip nobody reads. */}
          {isShort(r.side) ? chip("SHORT", C.blue, C.blBg, C.blBdr) : null}
          {/* ── NOT THE BROKER'S PRICE ──
              16 Oct: a London-listed ETF was quoted off the US fund sharing its ticker, 28% away,
              and nothing on the card said so. Two checks from the last
              statement (lib/listings.js): IBKR named a listing this row is not quoted off — one
              click sets "Quote as" — or the live price is more than 15% from IBKR's close mark,
              which opens the row so the field can be checked. Gone once the price agrees. */}
          {!o && !r.margined && (() => {
            const fix = (listingFixes || []).find(n => n.id === r.id && String(n.quoteAs).toUpperCase() !== String(quoteSym(r)).toUpperCase());
            const fm = flexMarks?.[r.id];
            const gap = fm ? markGap(q?.price, fm.mark) : null;
            if (!fix && gap == null) return null;
            const why = fix
              ? `IBKR holds this on ${fix.listing || "another listing"}; it is priced off ${quoteSym(r)}. Click to quote it as ${fix.quoteAs}.`
              : `Live ${q?.price} is ${gap > 0 ? "+" : ""}${gap}% from IBKR's last close mark ${fm.mark}${fm.listing ? ` (${fm.listing})` : ""} — check "Quote as" in the row.`;
            return (
              <button title={why} onClick={(e) => { e.stopPropagation(); if (fix) upd(r.id, { quoteSymbol: fix.quoteAs }); else setExpanded(r.id); }}
                style={{ alignSelf: "center", cursor: "pointer", fontSize: 9.5, fontWeight: 900, letterSpacing: 0.5, color: C.amber, background: C.aBg, border: "1px solid " + C.aBdr, borderRadius: 5, padding: "1px 6px", whiteSpace: "nowrap" }}>
                {fix ? `QUOTE AS ${fix.quoteAs}` : `PRICE ${gap > 0 ? "+" : ""}${gap}% VS IBKR`}
              </button>
            );
          })()}
          {/* THE STATE, as a pill — where the trade IS in its life, derived from the fills and never
              confirmed. WATCHING → OPEN → CLOSED → ARCHIVED (lib/lifecycle.js). */}
          {(() => {
            const st = r.state || "WATCHING";
            const look = st === "OPEN" ? [C.blue, C.blBg, C.blBdr] : st === "CLOSED" ? [C.green, C.gBg, C.gBdr] : st === "ARCHIVED" ? [C.mid, C.bg, C.bdrMd] : [C.muted, C.bg, C.bdr];
            const hrs = st === "CLOSED" ? hoursToArchive(r) : null;
            return <span title={st === "CLOSED" && hrs != null ? `archives itself in ${hrs}h` : st === "ARCHIVED" ? "read-only — Restore brings it back to CLOSED" : undefined}
              style={{ background: look[1], color: look[0], border: "1.5px solid " + look[2], borderRadius: 6, padding: "1px 8px", fontSize: 10.5, fontWeight: 900, letterSpacing: 0.6, whiteSpace: "nowrap" }}>{st}</span>;
          })()}
          {/* AN FX CONTRACT IS QUOTED THE OTHER WAY UP. A yen future prints 0.00641 while USD/JPY
              — the number anyone says out loud — is 156. Reciprocals, ~24,000x apart, and a fill
              entered in the wrong one is wrong by that factor AND in the wrong direction. The row
              says which number it wants rather than leaving it to be inferred from the leading
              zeros. */}
          {/* A SYMBOL THAT PRICES THE WRONG THING. Typed bare, BTC returns the Grayscale trust at
              ~$35 against spot bitcoin near $80,000, and LINK returns an electronics manufacturer —
              a real price, with a real daily move, for something never bought. This is louder than
              the other chips because the failure does not look like a failure. */}
          {(() => {
            const c = cryptoSymbolCheck(r.symbol);
            if (c.ok) return null;
            const bare = c.kind === 'bare';
            return <span title={c.note}
              style={{ background: bare ? C.rBg : C.aBg, color: bare ? C.red : C.amber,
                       border: "1px solid " + (bare ? C.rBdr : C.aBdr), borderRadius: 6,
                       padding: "1px 7px", fontSize: 11, fontWeight: 800, whiteSpace: "nowrap", cursor: "help" }}>
              {bare ? `⚠ not the coin — use ${c.suggestion}` : `quoting ${c.suggestion}`}</span>;
          })()}
          {/* THE MISLABELLED SHORT. Direction is typed by hand and so are the levels, a moment
              apart — a row marked LONG whose stop is above entry and whose targets are below is a
              short that was never marked, and every figure on it will be inverted while looking
              perfectly ordinary. Reported, never auto-corrected: inferring direction from where a
              stop sits is the exact mistake this whole change removes. */}
          {(() => {
            const g = geometryCheck({
              side: r.side, entry: d.avgCost ?? d.avgEntry,
              stop: (r.levels || []).find(l => l.kind === "stop")?.at,
              targets: (r.levels || []).filter(l => l.kind === "sell").map(l => l.at),
            });
            return g.ok ? null : <span title={g.reason}
              style={{ background: C.rBg, color: C.red, border: "1px solid " + C.rBdr, borderRadius: 6, padding: "1px 7px", fontSize: 11, fontWeight: 800, whiteSpace: "nowrap", cursor: "help" }}>
              ⚠ side/levels disagree</span>;
          })()}
          {(() => {
            const q = quoteConvention(r.symbol);
            return q ? <span title={q.note}
              style={{ fontSize: 10.5, fontWeight: 800, color: C.blue, background: C.blBg,
                       border: "1px solid " + C.blBdr, borderRadius: 6, padding: "1px 7px", whiteSpace: "nowrap" }}>
              {q.unit}
            </span> : null;
          })()}
          {/* And if a recorded fill is already in the wrong units, say so — a factor of ten is not
              a market move in any currency pair. */}
          {(() => {
            const bad = (r.fills || [])
              .map(f => looksMisquoted(r.symbol, f?.price, price))
              .filter(Boolean);
            return bad.length ? <span title={`A recorded fill is about ${bad[0]}x away from the live price. That is not a move — it is the other side of the quotation. Re-enter it in ${quoteConvention(r.symbol)?.unit}.`}
              style={{ fontSize: 10.5, fontWeight: 800, color: C.red, background: C.rBg,
                       border: "1px solid " + C.rBdr, borderRadius: 6, padding: "1px 7px", whiteSpace: "nowrap" }}>
              ⚠ fill {bad[0]}× off quote
            </span> : null;
          })()}
          {ccyChip(r.currency || "USD")}
        </span>

        <Div />
        {/* The tape. Muted, and labelled "today", so it can never be read as your return. */}
        {o ? (
          <span style={{ display: "inline-flex", alignItems: "baseline", gap: 6, flexWrap: "wrap" }}
                title={o.markSource === "live" ? "The combo mark, from the exchange feed's per-leg marks" : o.markSource === "manual" ? "A mark typed on this row — the feed has none for a leg" : "No live mark and none typed: valued at your last fill, so the P&L reads flat"}>
            <span style={{ fontSize: 14, fontWeight: 700, color: o.markSource === "live" ? C.text : C.amber }}>{fmtPrice(price, { maxDp: 2 })}</span>
            <span style={{ fontSize: 10.5, color: o.markSource === "live" ? C.muted : C.amber }}>{o.markSource === "live" ? "combo mark" : o.markSource === "manual" ? "typed mark" : o.markSource === "fill" ? "at your fill" : "no mark"}</span>
            {ctx.underlyingPriceOf(r) != null && (
              <span style={{ fontSize: 11, color: C.lbl, whiteSpace: "nowrap" }}>
                {r.symbol} {fmtPrice(ctx.underlyingPriceOf(r), { maxDp: priceMaxDp(r.symbol) })}
                {q?.changePercent != null && <span style={{ color: q.changePercent >= 0 ? C.green : C.red, fontWeight: 700 }}> {q.changePercent >= 0 ? "▲" : "▼"}{Math.abs(q.changePercent).toFixed(2)}%</span>}
              </span>
            )}
          </span>
        ) : (
        <span style={{ display: "inline-flex", alignItems: "baseline", gap: 6 }} title="Last price and today's move on the tape — not your return">
          <span style={{ fontSize: 14, fontWeight: 700 }}>{fmtPrice(price, { maxDp: priceMaxDp(r.symbol) })}</span>
          {q?.price == null && statementMarkOf?.(r) && (
            <span title="The quote feed has no price for this listing (Yahoo carries no ADX names). Valued at IBKR's close mark from the last statement."
              style={{ fontSize: 10, fontWeight: 800, letterSpacing: 0.4, color: C.amber, background: C.aBg, border: "1px solid " + C.aBdr, borderRadius: 4, padding: "0 5px", whiteSpace: "nowrap" }}>
              IBKR CLOSE{statementMarkOf(r).asOf ? ` ${statementMarkOf(r).asOf}` : ""}
            </span>
          )}
          <span style={{ fontSize: 11.5, fontWeight: 700, color: q?.changePercent == null ? C.muted : q.changePercent >= 0 ? C.green : C.red, whiteSpace: "nowrap" }}>
            {q?.changePercent == null ? "" : `${q.changePercent >= 0 ? "▲" : "▼"}${Math.abs(q.changePercent).toFixed(2)}%`}
          </span>
          <span style={{ fontSize: 10.5, color: C.muted }}>{q?.changePercent == null ? "" : "today"}</span>
          {/* ── WHAT A PERP COSTS TO HOLD ────────────────────────────────────────────────────
              A perp has no expiry, so it is held to spot by an hourly payment between the sides.
              At 11% annualised — measured, not hypothetical — a long showing +3% after a month is
              really +2.1%, and over a quarter the carry stops being a correction and becomes the
              trade. Realised and unrealised P&L cannot see it, so it is stated next to the price
              rather than left to be remembered.
              Public venue data. Nothing here says a position exists, and the row's own quote is
              untouched — a BTC-USD row may be a perp or spot held anywhere, and choosing for the
              reader is the inference this file keeps paying for. */}
          {(() => {
            const hl = q?.hl;
            if (!hl || hl.unavailable) return null;
            const f = fundingRead(hl, r.side);
            const bas = basisRead(price, hl);
            if (!f) return null;
            const col = f.loud ? C.amber : C.muted;
            return (
              <span style={{ fontSize: 10.5, color: col, whiteSpace: "nowrap" }}
                    title={`Hyperliquid perp — mark ${hl.mark}, funding ${f.apr}% annualised (positive means longs pay shorts).`
                         + (bas ? ` Spot is ${bas.pct >= 0 ? "+" : ""}${bas.pct}% vs the mark.` : "")
                         + ` This row is priced off its own quote; the venue's numbers sit beside it, they do not replace it.`}>
                {" · "}perp {f.paying ? "costs" : "pays"} <b>{Math.abs(f.perMonthPct)}%/mo</b>
                {bas && bas.wide ? <span style={{ color: C.amber }}> · basis {bas.pct >= 0 ? "+" : ""}{bas.pct}%</span> : null}
              </span>
            );
          })()}
        </span>
        )}

        {(mode === "closed" || mode === "archived") && (
          <>
            <Div />
            <span style={{ display: "inline-flex", alignItems: "baseline", gap: 8, flexWrap: "wrap", minWidth: 0 }} title="Frozen at the close — nothing here moves with the tape">
              <span style={{ fontSize: 11.5, color: C.lbl, whiteSpace: "nowrap" }}>{d.firstDate || "?"} → {d.lastDate || "?"}{daysBetween(d.firstDate, d.lastDate) != null ? ` · ${daysBetween(d.firstDate, d.lastDate)}d` : ""}</span>
              <span style={{ fontSize: 12, color: C.lbl, whiteSpace: "nowrap" }}>{d.bought} @ {fmtPrice(d.avgEntry, { maxDp: priceMaxDp(r.symbol) })} → {fmtPrice(d.avgExit, { maxDp: priceMaxDp(r.symbol) })}</span>
              <b style={{ fontSize: 13, color: pnlCol(d.realized) }}>{(d.realized > 0 ? "+" : "") + money(d.realized, r.currency)}</b>
              <b style={{ fontSize: 12.5, color: pnlCol(d.realizedPct) }}>{d.realizedPct == null ? "" : (d.realizedPct > 0 ? "+" : "") + d.realizedPct + "%"}</b>
            </span>
          </>
        )}
        {mode === "open" && (
          <>
            <Div />
            <span style={{ display: "inline-flex", alignItems: "baseline", gap: 8, flexWrap: "wrap", minWidth: 0 }}
              title={d.partiallyRealised
                ? `Unrealised ${money(p.unrealized, r.currency)} + realised ${money(d.realized, r.currency)}, against ${money(d.spent, r.currency)} deployed`
                : "Your return on this position since entry"}>
              {/* Held-since is POSITION data, so it belongs here — and it is suppressed when the
                  trade label already names the same date, which is what made rows read
                  "Aug 18 · since 2026-08-18". */}
              {d.firstDate && !echoesDate(r.trade, d.firstDate) && heldFor(d.firstDate)
                ? <span style={{ fontSize: 11.5, color: C.lbl, whiteSpace: "nowrap" }}>held {heldFor(d.firstDate)}</span> : null}
              <span style={{ fontSize: 12, color: C.lbl, whiteSpace: "nowrap" }}>{d.qty} @ {fmtPrice(d.avgCost, { maxDp: priceMaxDp(r.symbol) })}</span>
              {p.marketValue != null && <span style={{ fontSize: 11, color: C.muted, whiteSpace: "nowrap" }} title="Market value at the last price">mkt {money(p.marketValue, r.currency)}</span>}
              <b style={{ fontSize: 13, color: pnlCol(p.total) }}>{p.total == null ? "—" : (p.total > 0 ? "+" : "") + money(p.total, r.currency)}</b>
              <b style={{ fontSize: 12.5, color: pnlCol(p.totalPct) }}>{p.totalPct == null ? "" : (p.totalPct > 0 ? "+" : "") + p.totalPct + "%"}</b>
              {d.partiallyRealised && p.unrealized != null && <span style={{ fontSize: 11, color: C.muted, whiteSpace: "nowrap" }} title="Unrealised on what is still open, and realised on what was sold">unreal {(p.unrealized > 0 ? "+" : "") + money(p.unrealized, r.currency)} · real {(d.realized > 0 ? "+" : "") + money(d.realized, r.currency)}</span>}
              {weightPct != null && <span style={{ fontSize: 11, color: C.muted, whiteSpace: "nowrap" }}>{weightPct}% of equity</span>}
              {(() => {
                // Delta-notional: the option block's for a contract, the exposure book's line for shares.
                const dn = r.opt ? r.opt.deltaNotional : (ctx.bookX?.book?.lines || []).find(l => l.symbol === r.symbol && l.kind !== "option")?.deltaNotional ?? null;
                const pct = r.opt ? r.opt.pctNlv : (dn != null && equityBase > 0 ? +((dn / equityBase) * 100).toFixed(1) : null);
                // The book's line is in the BASE currency (lib/bookExposure.js toBase); an option block's is the row's.
                return dn != null ? <span style={{ fontSize: 11, color: C.muted, whiteSpace: "nowrap" }} title="Delta-notional — what this line is carrying in the underlying">Δ {money(dn, r.opt ? r.currency : baseCcy)}{pct != null ? ` (${pct}% of equity)` : ""}</span> : null;
              })()}
              {r.margined && mvBase != null && <span style={{ fontSize: 11, color: C.amber, whiteSpace: "nowrap" }} title="Notional controlled, not capital committed. A futures position is held on margin, so this is not a share of the book.">{money(mvBase, baseCcy)} notional</span>}
            </span>
            {d.partiallyRealised && chip(`incl. realised ${money(d.realized, r.currency)}`, C.green, C.gBg, P.green200)}
          </>
        )}
        {fitChip(fit.fit)}
        {ins && chip("🛡 " + ins, P.amber700, C.aBg, P.amber200)}
        {anyHit && chip("⚡ level hit", C.amber, C.aBg, C.aBdr)}
        {d.needsQty && chip("⚠ quantity needed", C.amber, C.aBg, C.aBdr)}
        {/* ── THE OPTION ROW'S OWN FLAGS ── expiry passed, the hard exit date reached, a hard date
            missing or past its limit, days to expiry, and a mark that is not live. */}
        {o?.expired && chip("⚠ past expiry", C.red, C.rBg, C.rBdr)}
        {o && !o.expired && o.hardDateReached && chip(`⏰ hard exit ${o.hardDate}`, C.red, C.rBg, C.rBdr)}
        {o && !o.hardDateOk && chip("⚠ hard date needed", C.amber, C.aBg, C.aBdr)}
        {o && !o.expired && o.dte != null && chip(`${o.dte} DTE`, o.dte <= 7 ? C.amber : C.muted, o.dte <= 7 ? C.aBg : C.bg, o.dte <= 7 ? C.aBdr : C.bdr)}
        {o && mode === "open" && o.markSource !== "live" && chip(o.markSource === "manual" ? "typed mark" : "no live mark", C.amber, C.aBg, C.aBdr)}
        </span>
        {/* The actions that answer "how do I record what I did" — on the row, not hidden. */}
        <span className="dvcap-row-actions" style={{ marginLeft: "auto", display: "flex", gap: 6, alignItems: "center", flexShrink: 0, flexWrap: "wrap" }} onClick={e => e.stopPropagation()}>
          {/* NO BOUGHT / SOLD BUTTONS. Recording happens in the card's own entry row, which is
              always there at the bottom of its fills — one control, one place. */}
          {mode === "archived" && <Btn onClick={() => ctx.restoreRow(r.id)} color={C.blue} bgColor={C.surf} label="↩ Restore" />}
          {mode === "closed" && <Btn onClick={() => ctx.archiveRow(r.id)} color={C.mid} bgColor={C.surf} label="Archive now" />}
          <span style={{ color: C.lbl, fontSize: 12, cursor: "pointer" }} onClick={() => setExpanded(open ? null : r.id)}>{open ? "▲ less" : mode === "archived" ? "▼ view" : mode === "setup" ? "▼ record a fill" : "▼ edit"}</span>
        </span>
      </div>

      {/* Levels are the point of the console — a row without any is a holding, not a watched trade,
          and silently showing nothing hides that. One quiet line, only when the row is collapsed. */}
      {active.length === 0 && !open && (
        <div style={{ padding: "0 12px 8px", fontSize: 11.5, color: C.muted }}>
          No levels set — <span style={{ color: C.blue, fontWeight: 700, cursor: "pointer" }} onClick={() => setExpanded(r.id)}>add a buy, sell or stop</span> to get flagged when price reaches it.
        </div>
      )}
      {/* levels always visible — this is the daily read */}
      {active.length > 0 && (
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", padding: "0 12px 9px" }}>
          {active.map(l => <LevelPill key={l.id} lv={l} price={ctx.priceOf(r, l)} ctx={ctx} side={r.side} on={o ? (l.on === "underlying" ? "underlying" : "combo") : null} />)}
        </div>
      )}

      {open && (
        <div className="dvcap-expand" onClick={e => e.stopPropagation()} style={{ padding: 12, borderTop: "1px solid " + C.bdr, background: C.surf }}>
        {/* READ-ONLY when archived: a disabled fieldset switches off every input and button
            inside it at once, so the archive is the same card and not a second, cut-down one.
            Restore sits in the header, outside it. */}
        <fieldset disabled={mode === "archived"} style={{ border: 0, padding: 0, margin: 0, minWidth: 0, opacity: mode === "archived" ? 0.9 : 1 }}>
          {mode === "archived" && (
            <div style={{ marginBottom: 10, fontSize: 11.5, color: C.mid, padding: "6px 10px", background: C.bg, border: "1px solid " + C.bdr, borderRadius: 8 }}>
              Archived — read-only. <b>↩ Restore</b> in the header brings it back to CLOSED, at the top of this tab, where it can be corrected.
            </div>
          )}
          {/* ── 1. THESIS AND LABEL ── first, because it is required before a fill can be recorded. */}
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "flex-end", marginBottom: 10 }}>
            <label style={{ flex: "1 1 280px", fontSize: 11.5, color: thesisOk(r.thesis) ? C.lbl : C.amber, fontWeight: 700 }}>
              Thesis {thesisOk(r.thesis) ? <span style={{ fontWeight: 400, color: C.muted }}>— why you are in, or watching</span> : <span style={{ fontWeight: 700 }}>— required before a fill is recorded (one line, at least {THESIS_MIN_WORDS} words)</span>}<br />
              {/* A textarea, so a dated amend appended on its own line is read, not scrolled past. */}
              <textarea value={r.thesis || ""} onChange={e => upd(r.id, { thesis: e.target.value })} placeholder="e.g. accumulate on a pullback to the 200dma"
                rows={Math.min(5, String(r.thesis || "").split("\n").length + Math.floor(String(r.thesis || "").length / 140))}
                style={{ width: "100%", boxSizing: "border-box", padding: "5px 9px", resize: "vertical", fontFamily: "inherit", lineHeight: 1.4, border: "1.5px solid " + (thesisOk(r.thesis) ? C.bdr : C.aBdr), borderRadius: 7, fontSize: 12.5, background: C.surf, color: C.text }} /></label>
            <label style={{ fontSize: 11.5, color: C.lbl, fontWeight: 700 }}>Trade label<br />
              <input value={r.trade || ""} onChange={e => upd(r.id, { trade: e.target.value })} placeholder="e.g. Aug 18 entry"
                style={{ width: 120, padding: "5px 9px", border: "1.5px solid " + C.bdr, borderRadius: 7, fontSize: 12.5, background: C.surf, color: C.text }} /></label>
            {/* WHAT THE LINE IS FOR. The factor panel's oil-shock coverage is the lines tagged hedge;
                a future or leveraged ETF carried overnight under anything but swing is flagged. */}
            <label style={{ fontSize: 11.5, color: C.lbl, fontWeight: 700 }}>Tag<br />
              <select value={tagOf(r) || ""} onChange={e => upd(r.id, { tag: e.target.value || null })}
                style={{ padding: "5px 8px", border: "1.5px solid " + C.bdr, borderRadius: 7, fontSize: 12.5, background: C.surf, color: C.text }}>
                <option value="">—</option>
                {TAGS.map(t => <option key={t} value={t}>{t}</option>)}
              </select></label>
          </div>
          {/* ── WRITTEN RULES ── what a confirmed journal note or rule change set: exit levels in words
              (not price alerts — those are under Levels) and the rules that go with them. */}
          {(Object.keys(r.journal?.levels || {}).length > 0 || (r.journal?.rules || []).length > 0) && (
            <div style={{ marginBottom: 10, padding: "7px 10px", border: "1px solid " + C.bdr, borderRadius: 8, background: C.bg, fontSize: 12, color: C.mid, display: "grid", gap: 3 }}>
              <div style={{ fontSize: 11, fontWeight: 800, color: C.lbl, textTransform: "uppercase" }}>
                Written rules <span style={{ fontWeight: 400, textTransform: "none", color: C.muted }}>— from the journal{r.journal.at ? `, ${r.journal.at}` : ""}{r.journal.kind === "amend" ? " (rule change)" : ""} · not price alerts</span>
              </div>
              {Object.entries(r.journal.levels || {}).map(([k, x]) => (
                <div key={k}><span style={{ color: C.lbl, fontWeight: 800 }}>{JOURNAL_LEVEL_LABEL[k] || k}</span> {x}</div>
              ))}
              {(r.journal.rules || []).map((x, i) => <div key={i}>↳ {x}</div>)}
            </div>
          )}
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "flex-end", marginBottom: 10 }}>
            {/* DIRECTION, EDITABLE — because a mislabelled row has to be FIXABLE. The geometry
                check on the header only reports; this is the control that acts on it. Changing it
                re-derives the whole row (open/close mapping, P&L sign, which way every level
                breaches), so a row corrected here is corrected everywhere at once. */}
            <label style={{ fontSize: 11.5, color: C.lbl, fontWeight: 700 }}>Direction<br />
              <select value={sideOf(r.side) ?? DEFAULT_SIDE} onChange={e => {
                  const n = (r.fills || []).length;
                  // With fills recorded the flip re-reads every one of them as its opposite leg —
                  // asked as a question, since a red note under a select that has already changed
                  // is a warning read after the fact.
                  if (n && typeof window !== "undefined" && !window.confirm(`Flip this ${SIDE_LABEL[sideOf(r.side) ?? DEFAULT_SIDE]} row to ${SIDE_LABEL[e.target.value]}?\n\n${n} fill${n === 1 ? "" : "s"} recorded — each will be re-read as its opposite leg (a buy becomes a cover, a sell becomes a short). Only do this if the row was labelled the wrong way round.`)) return;
                  upd(r.id, { side: e.target.value });
                }}
                style={{ padding: "5px 8px", border: "1.5px solid " + ((r.fills || []).length && isShort(r.side) ? C.blBdr : C.bdr), borderRadius: 7, fontSize: 12.5, background: C.surf, color: C.text, fontWeight: 800 }}>
                {SIDES.map(sd => <option key={sd} value={sd}>{SIDE_LABEL[sd]}</option>)}
              </select>
            </label>
            {/* LEVERAGE, and only where it means something. On a perp the exchange closes the
                position before any stop does, so the liquidation price is the real invalidation
                level and the stop is only the one you chose. Shown for HL: rows because that is
                where the venue publishes the cap and the tiers to check it against. */}
            {isHlPerp(r.symbol) && (
              <label style={{ fontSize: 11.5, color: C.lbl, fontWeight: 700 }}>Leverage<br />
                <NumCommit dk={`lev:${r.id}`} drafts={drafts} setDraft={setDraft} clearDraft={clearDraft}
                  value={r.leverage} placeholder={q?.hl?.maxLeverage ? `1–${q.hl.maxLeverage}` : "1–40"} width={84}
                  onCommit={v => upd(r.id, { leverage: v })} />
                {q?.hl?.maxLeverage != null && (
                  <div style={{ fontSize: 10.5, color: C.muted, marginTop: 3 }}>
                    venue caps this market at {q.hl.maxLeverage}×
                  </div>
                )}
              </label>
            )}
            {/* `ccySet` records that YOU chose this, which is what stops the exchange's answer
                overwriting a deliberate choice on a row that has no fills yet. */}
            <label style={{ fontSize: 11.5, color: C.lbl, fontWeight: 700 }}>Currency<br />
              <select value={r.currency || "USD"} onChange={e => upd(r.id, { currency: e.target.value, ccySet: true })} style={{ padding: "5px 8px", border: "1.5px solid " + C.bdr, borderRadius: 7, fontSize: 12.5, background: C.surf, color: C.text }}>
                {CURRENCY_CODES.map(c => <option key={c} value={c}>{c}</option>)}
              </select>
              {(() => {
                // Never silently reinterpret fills that are already recorded — say the numbers are
                // wrong and by how much, and leave the correction to a person.
                const chk = resolveRowCurrency({ rowCcy: r.currency, quoteCcy: q?.currency, hasFills: (r.fills || []).length > 0, userSet: !!r.ccySet });
                return chk.action === "warn"
                  ? <span style={{ display: "block", fontWeight: 700, color: C.amber, fontSize: 10.5, marginTop: 3, maxWidth: 260, lineHeight: 1.4 }}>⚠ {chk.note}</span>
                  : null;
              })()}</label>
            {/* Only shown when it can matter. Pinning is what stops a finished trade's dollar result
                drifting with spot for as long as it is in the archive. */}
            {(r.currency || "USD") !== baseCcy && (
              <label style={{ fontSize: 11.5, color: C.lbl, fontWeight: 700 }} title={`Units of ${r.currency} per 1 ${baseCcy}. Leave blank to use the live rate; set it to the rate you actually got, and this row stops moving with spot.`}>
                {r.currency}/{baseCcy} rate<br />
                <NumCommit dk={`fx:${r.id}`} drafts={drafts} setDraft={setDraft} clearDraft={clearDraft}
                  value={r.fxRate} placeholder={fxRates[r.currency] ? `${fxRates[r.currency].toFixed(4)} live` : "live"} width={96}
                  onCommit={v => upd(r.id, { fxRate: v })} />
                <span style={{ display: "block", fontWeight: 500, color: C.muted, fontSize: 10.5, marginTop: 2 }}>
                  {numOrNull(r.fxRate) != null ? "pinned — will not move with spot" : "using the live rate"}
                </span>
              </label>
            )}
            {/* ── QUOTE AS ──
                The row's symbol is what YOU call it; the quote feed may call it something else.
                This field existed on the row and was read by quoteSym() and had no way to be set
                except by editing the JSON export. ASML on Euronext is `ASML.AS` to the feed; a row
                you would rather label ASML can now say so here instead of renaming itself. */}
            <label style={{ fontSize: 11.5, color: C.lbl, fontWeight: 700 }}
                   title="What the price feed calls this — Yahoo's symbol. Leave blank to quote the row's own symbol. e.g. ASML.AS for the Amsterdam listing, 0981.HK for Hong Kong.">
              Quote as<br />
              <input value={r.quoteSymbol || ""} onChange={e => upd(r.id, { quoteSymbol: e.target.value.trim().toUpperCase().slice(0, 24) })}
                placeholder={quoteSym({ ...r, quoteSymbol: "" }) || "feed symbol"}
                style={{ width: 110, padding: "5px 9px", border: "1.5px solid " + (r.quoteSymbol ? C.blue : C.bdr), borderRadius: 7, fontSize: 12.5, background: C.surf, color: C.text, textTransform: "uppercase" }} />
              <span style={{ display: "block", fontWeight: 500, color: C.muted, fontSize: 10.5, marginTop: 2, maxWidth: 160, lineHeight: 1.35 }}>
                {r.quoteSymbol ? `priced off ${r.quoteSymbol}` : "blank = the symbol itself"}
              </span>
            </label>
            {/* ── BROKER COST BASIS ──
                The acknowledged IBKR figure. Set by the banner's one-click, or here by hand when
                the statement is not to hand. Blank = not acknowledged. */}
            <label style={{ fontSize: 11.5, color: C.lbl, fontWeight: 700 }}
                   title="IBKR's cost basis for this position, as the statement reports it. Recording it here says the gap against the console's own average is expected (lots vs average cost) — the reconciliation checks against this exact figure and reports again the day IBKR's number changes.">
              Broker cost basis<br />
              <input value={r.costBasisAck ?? ""} inputMode="decimal" onChange={e => upd(r.id, { costBasisAck: e.target.value === "" ? null : e.target.value })}
                placeholder="not acknowledged"
                style={{ width: 110, padding: "5px 9px", border: "1.5px solid " + (r.costBasisAck ? C.blue : C.bdr), borderRadius: 7, fontSize: 12.5, background: C.surf, color: C.text }} />
            </label>
            {/* ── ROLLED FROM ──
                A futures roll is one continuous trade the broker has to book as two contracts.
                Declared, never inferred: "sold one and bought another the same day" is also what
                closing a trade and opening a different one looks like, and only you know which. */}
            {ctx.rollCandidates(r).length > 0 && (
              <label style={{ fontSize: 11.5, color: C.lbl, fontWeight: 700 }}>Rolled from<br />
                <select value={r.rolledFrom || ""} onChange={e => upd(r.id, { rolledFrom: e.target.value || null })}
                  style={{ width: 168, padding: "5px 9px", border: "1.5px solid " + (r.rolledFrom ? C.blue : C.bdr), borderRadius: 7, fontSize: 12.5, background: C.surf, color: C.text }}>
                  <option value="">— a new position —</option>
                  {ctx.rollCandidates(r).map(c => (
                    <option key={c.id} value={c.id}>{c.trade || c.id} · exited {c.derived.lastDate || "?"}</option>
                  ))}
                </select>
                <span style={{ display: "block", fontWeight: 500, color: C.muted, fontSize: 10.5, marginTop: 2, maxWidth: 168 }}>
                  {r.derived?.rollAdjusted
                    ? `held since ${r.derived.firstDate} · entry back-adjusted from ${(r.derived.unadjustedAvgCost ?? r.derived.unadjustedAvgEntry)?.toFixed(2)} to ${(r.derived.avgCost ?? r.derived.avgEntry)?.toFixed(2)}`
                    : "one continuous trade — the earlier contract's P&L moves into this position"}
                </span>
              </label>
            )}
          </div>

          {o && <ContractPanel r={r} ctx={ctx} />}

          {/* ── LEVELS ──
              These are ALERTS, not orders and not a record of anything. The row said none of that,
              so "how do I flag a future buy without logging that I bought" had no answer visible
              anywhere on screen. It is now the first line of the block, and each level states in
              words what will make it fire. */}
          <div style={{ marginTop: 12, padding: "10px 12px", background: C.bg, border: "1px solid " + C.bdr, borderRadius: 9 }}>
            <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
              <span style={{ fontSize: 11, fontWeight: 800, color: C.muted, textTransform: "uppercase", letterSpacing: 0.5 }}>Levels</span>
              <span style={{ fontSize: 11.5, color: C.lbl }}>
                price alerts — <b>nothing is ordered and nothing is recorded.</b> When price reaches one the row flags and,
                if notifications are on, your browser tells you. Recording an actual trade is the <b>entry row under Fills</b>.
              </span>
            </div>

            {(r.levels || []).length > 0 && (
              <div style={{ display: "flex", gap: 7, marginTop: 9, marginBottom: 3, fontSize: 10, fontWeight: 800, color: C.muted, textTransform: "uppercase", letterSpacing: 0.4 }}>
                <span style={{ width: 190 }}>What kind, and when</span><span style={{ width: 88 }}>Price</span><span style={{ width: 100 }}>…through (opt)</span>
              </div>
            )}
            {(r.levels || []).map(l => {
              const lp = ctx.priceOf(r, l);
              const hit = levelHit(l, lp, r.side);
              const dist = distancePct(l, lp);
              return (
                <div key={l.id} style={{ display: "flex", gap: 7, alignItems: "center", marginBottom: 5, flexWrap: "wrap" }}>
                  {/* Both halves, in one control. Naming only the behaviour ("it falls to") lost the
                      difference between a BUY ZONE and a STOP — both fire on a falling price — and a
                      buy zone promptly got created with "Stop Loss" written in its note. */}
                  <span style={{ width: 9, height: 9, borderRadius: 9, background: kindCol(l.kind), flexShrink: 0 }} />
                  <select value={l.kind} onChange={e => updLevel(r.id, l.id, { kind: e.target.value })}
                    style={{ width: 176, padding: "4px 7px", border: "1.5px solid " + kindCol(l.kind), borderRadius: 6, fontSize: 12, background: C.surf, color: kindCol(l.kind), fontWeight: 800 }}>
                    {/* Wording comes from lib/side.js, beside the levelHit rule it describes.
                        It used to live here, three files from the logic, so a short row offered
                        "STOP · breaks below" over machinery that fires on the way up. */}
                    {["buy", "sell", "stop"].map(k => {
                      const v = o ? optionLevelVocab(k, l.on) : levelVocab(r.side, k);
                      return <option key={k} value={k}>{v.label} · {v.verb}</option>;
                    })}
                  </select>
                  {/* WHAT AN OPTION LEVEL WATCHES. The combo mark by default — that is the price
                      the position is valued at — or the underlying, as a second trigger. */}
                  {o && (
                    <select value={l.on === "underlying" ? "underlying" : "combo"} onChange={e => updLevel(r.id, l.id, { on: e.target.value === "underlying" ? "underlying" : null })}
                      title="Watch the combo mark (the price this row is valued at) or the underlying's price"
                      style={{ width: 104, padding: "4px 6px", border: "1.5px solid " + (l.on === "underlying" ? C.blue : C.bdr), borderRadius: 6, fontSize: 11.5, background: C.surf, color: l.on === "underlying" ? C.blue : C.mid, fontWeight: 700 }}>
                      <option value="combo">combo mark</option><option value="underlying">underlying</option>
                    </select>
                  )}
                  {/* Draft-backed, so a decimal point survives being typed. The old input coerced the
                      raw string to a number on every keystroke, so "16." became 16 and the next two
                      digits made 1685 — and backspacing past a decimal appeared to eat two
                      characters. Same fix the fill inputs already carry. */}
                  <NumCommit dk={`lv:${l.id}`} drafts={drafts} setDraft={setDraft} clearDraft={clearDraft} value={l.at} placeholder="price" width={88}
                    onCommit={v => updLevel(r.id, l.id, { at: v })} />
                  <NumCommit dk={`lt:${l.id}`} drafts={drafts} setDraft={setDraft} clearDraft={clearDraft} value={l.to} placeholder="optional" width={100}
                    onCommit={v => updLevel(r.id, l.id, { to: v })} />
                  <input value={l.note || ""} onChange={e => updLevel(r.id, l.id, { note: e.target.value })} placeholder="why (optional)"
                    style={{ flex: "1 1 120px", minWidth: 90, padding: "4px 8px", border: "1.5px solid " + C.bdr, borderRadius: 6, fontSize: 12, background: C.surf, color: C.text }} />
                  <button onClick={() => delLevel(r.id, l.id)} title="remove this level" style={{ cursor: "pointer", background: "none", border: "none", color: C.red, fontWeight: 800, fontSize: 13 }}>✕</button>
                  {/* What this level will actually do, in words, including the tolerance band that a
                      single price silently carries. */}
                  <div style={{ flexBasis: "100%", fontSize: 11, color: hit ? kindCol(l.kind) : C.muted, fontWeight: hit ? 700 : 500, paddingLeft: 2 }}>
                    {l.at == null ? `Type a price and this ${(o ? optionLevelVocab(l.kind, l.on) : levelVocab(r.side, l.kind)).noun} starts watching${o ? ` the ${l.on === "underlying" ? "underlying" : "combo mark"}` : ""}.`
                      : hit ? `⚡ Live now — ${o ? (l.on === "underlying" ? "underlying " : "combo mark ") : ""}${lp} is ${l.to != null ? `inside ${Math.min(l.at, l.to)}–${Math.max(l.at, l.to)}` : `within ${POINT_TOLERANCE_PCT}% of ${l.at}`}.`
                      : l.to != null ? `Fires anywhere in ${Math.min(l.at, l.to)}–${Math.max(l.at, l.to)} · ${dist == null ? "" : `${Math.abs(dist)}% ${dist > 0 ? "above" : "below"} the last price`}`
                      : `Single price — fires within ±${POINT_TOLERANCE_PCT}% of ${l.at} · ${dist == null ? "" : `${Math.abs(dist)}% ${dist > 0 ? "above" : "below"} the last price`}`}
                    {/* A hit level and the act of recording the trade were on opposite ends of the
                        card, which is what made the two feel like the same thing or unrelated
                        things depending on where you looked. Selling needs something to sell. */}
                    {hit && (l.kind === "buy" || d.qty > 0) && (
                      <button onClick={() => { setExpanded(r.id); ctx.draftFill(r, l.kind === "buy" ? { side: openSideFor(r.side), intent: "buy", price: String(l.at) } : { side: closeSideFor(r.side), intent: l.kind === "stop" ? "stopped" : "sell", price: String(l.at), qty: String(d.qty || ""), stopAt: l.kind === "stop" ? l.at : null }); }}
                        style={{ marginLeft: 8, cursor: "pointer", background: kindCol(l.kind), color: C.onFill, border: "none", borderRadius: 6, padding: "2px 9px", fontSize: 11, fontWeight: 800 }}>
                        record a fill
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
            {/* ── THE STOP R IS MEASURED FROM (lib/stops.js) ── once the trade holds a fill. The
                stop above can be trailed freely; R keeps the stop the trade was entered with, and
                the moves are listed. Typed here, it is a reconstruction and says so on the card. */}
            {entered(r) && (currentStop(r) || r.initialStop || (r.stopHistory || []).length > 0 || d.status === "closed") && (
              <div style={{ display: "flex", gap: 7, alignItems: "center", flexWrap: "wrap", margin: "2px 0 7px", fontSize: 11.5, color: C.muted }}>
                <span style={{ fontWeight: 800, color: C.lbl, letterSpacing: 0.4, textTransform: "uppercase", fontSize: 10.5 }}>Initial stop (for R)</span>
                <NumCommit dk={`is:${r.id}`} drafts={drafts} setDraft={setDraft} clearDraft={clearDraft} value={r.initialStop?.at ?? null}
                  placeholder={currentStop(r)?.at != null ? String(currentStop(r).at) : "price"} width={88}
                  onCommit={v => updInitialStop(r.id, v)} />
                <span>{stopStory(r) || "No stop recorded — no R until one is set."}
                  {!r.initialStop && currentStop(r) && " Moving the stop keeps this one as the initial stop."}</span>
              </div>
            )}
            {/* ── THE STOP THE VENUE ENFORCES ─────────────────────────────────────────────────
                At up to 40x the exchange closes the position before any stop of yours is reached.
                The risk model above assumes the stop is the binding constraint, so when the
                liquidation price sits INSIDE it the stop cannot protect anything and the R on this
                row is overstated. That is the one comparison worth making, so it is made here,
                next to the levels rather than in a panel of its own.
                NEVER ON THE CARD — see lib/tradecard.js. A liquidation price is size and leverage
                restated, which is two of the four quantities that may not be published. */}
            {isHlPerp(r.symbol) && (() => {
              const entry = d.avgCost ?? d.avgEntry ?? price;
              const lev = numOrNull(r.leverage);
              if (entry == null || lev == null || !q?.hl) return null;
              // A REAL position uses the exchange's own number; the estimate is for one that does
              // not exist yet. They are never blended, and which is which is stated.
              const est = estimateLiquidation({
                entry, leverage: lev, side: r.side, maxLeverage: q.hl.maxLeverage,
                tiers: q.hl.marginTiers ?? null, notional: (d.qty || 0) * entry,
              });
              const exch = livePositions?.[q.hl.coin]?.liquidationPx ?? null;
              const liq = exch ?? est?.liq ?? null;
              if (est?.over) return (
                <div style={{ marginTop: 8, padding: "7px 10px", background: C.aBg, border: "1px solid " + C.aBdr, borderRadius: 7, fontSize: 11.5, color: C.amber, fontWeight: 700 }}>
                  {est.note}
                </div>
              );
              if (liq == null) return null;
              const stopAt = (r.levels || []).find(l => l.kind === "stop" && l.at != null)?.at ?? null;
              const cmp = stopAt != null ? liquidationVsStop({ liq, stop: stopAt, side: r.side }) : null;
              const away = price ? +(((liq - price) / price) * 100).toFixed(1) : null;
              const bad = !!cmp?.liqFirst;
              return (
                <div style={{ marginTop: 8, padding: "8px 11px", borderRadius: 8,
                              background: bad ? C.rBg : C.bg, border: "1.5px solid " + (bad ? C.rBdr : C.bdr) }}>
                  <div style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap", fontSize: 12.5 }}>
                    <span style={{ fontWeight: 800, color: bad ? C.red : C.mid }}>
                      Liquidation {fmtPrice(liq, { maxDp: priceMaxDp(r.symbol) })}
                    </span>
                    {away != null && <span style={{ color: C.lbl }}>{away >= 0 ? "+" : ""}{away}% from here</span>}
                    <span style={{ fontSize: 11, color: C.muted }}>
                      {exch != null ? "the exchange's own figure" : `estimated · ${lev}× isolated`}
                    </span>
                  </div>
                  {cmp && (
                    <div style={{ fontSize: 11.5, marginTop: 4, lineHeight: 1.5, fontWeight: bad ? 700 : 400,
                                  color: bad ? C.red : C.mid }}>
                      {bad ? "⚠ " : ""}{cmp.note}
                    </div>
                  )}
                  {exch == null && est && (
                    <div style={{ fontSize: 10.5, color: C.muted, marginTop: 3 }}>
                      maintenance margin {est.maintenanceMarginPct}% at the venue's {est.tierMaxLeverage}× cap. {est.note}.
                    </div>
                  )}
                </div>
              );
            })()}

            <div style={{ display: "flex", gap: 6, marginTop: 8, flexWrap: "wrap", alignItems: "center" }}>
              {["buy", "sell", "stop"].map(k => (
                <button key={k} onClick={() => addLevel(r.id, k)} style={{ cursor: "pointer", background: C.surf, color: kindCol(k), border: "1.5px solid " + C.bdr, borderRadius: 7, padding: "4px 10px", fontSize: 12, fontWeight: 700 }}>＋ {o ? optionLevelVocab(k).noun : levelVocab(r.side, k).add}</button>
              ))}
              <span style={{ fontSize: 11, color: C.lbl }}>
                One price fires within ±{POINT_TOLERANCE_PCT}% of it. Fill the second box to watch a whole zone instead.
              </span>
              {/* "How do I know it saved?" had no answer anywhere near the thing being edited — the
                  only indicator was a toolbar button several screens up. */}
              <span style={{ flexBasis: "100%", fontSize: 11, color: C.muted, marginTop: 2 }}>
                A level is kept the moment you click away or press Enter — a <b>blue border means it is still uncommitted</b>.
                Everything is saved in this browser straight away; <b>Save to cloud</b> is what carries it to your other devices.
              </span>
            </div>
          </div>

          {/* fills */}
          <div style={{ fontSize: 11, fontWeight: 800, color: C.muted, textTransform: "uppercase", letterSpacing: 0.5, margin: "12px 0 5px" }}>
            Fills {d.nFills > 0 && <span style={{ fontWeight: 600, textTransform: "none", letterSpacing: 0, color: C.lbl }}>· {d.bought} {fv.opened} · {d.sold} {fv.closed} · avg {d.avgCost?.toFixed(2) ?? "—"}</span>}
          </div>
          {(d.fills || []).map(f => (
            <div key={f.id} style={{ display: "flex", gap: 7, alignItems: "center", fontSize: 12, color: C.mid, marginBottom: 4, flexWrap: "wrap" }}>
              {/* GREEN OPENS, BLUE CLOSES — the same pairing the two buttons above use. Keyed off
                  buy/sell it was inverted on a short: the sell that opened the position showed in
                  the closing colour under a word ("sell") the rest of the row never uses. */}
              <b style={{ color: f.side === openSideFor(r.side) ? C.green : C.blue, minWidth: 38 }}
                 title={f.side}>{f.side === openSideFor(r.side) ? fv.openShort : fv.closeShort}</b>
              {/* WHERE THIS FILL CAME FROM. A number you typed and a number the broker reported are
                  not the same kind of fact, and once the statement starts writing fills the
                  difference stops being obvious. The id is the broker's own, which is also what
                  stops the same trade being recorded twice. */}
              {f.tradeId && !f.provisional && <span title={`recorded from the IBKR statement — trade ${f.tradeId}`} style={{ fontSize: 10, fontWeight: 800, color: C.blue, border: "1px solid " + C.bdr, borderRadius: 5, padding: "1px 5px", background: C.surf }}>IBKR</span>}
              {(() => { const b = provisionalBadge(f, sameDayMissing); return b && (
                <span title={b.title} style={{ fontSize: 10, fontWeight: 800, color: b.warn ? C.amber : C.blue, border: "1px solid " + (b.warn ? C.aBdr : C.blBdr), borderRadius: 5, padding: "1px 5px", background: b.warn ? C.aBg : C.surf }}>{b.text}</span>
              ); })()}
              <NumCommit dk={`fq:${f.id}`} drafts={drafts} setDraft={setDraft} clearDraft={clearDraft} value={f.qty} placeholder="qty" width={78}
                onCommit={q => { if (q != null && q > 0) upd(r.id, { fills: (r.fills || []).map(x => x.id === f.id ? { ...x, qty: q } : x) }); }} />
              <span style={{ color: C.lbl }}>@</span>
              <NumCommit dk={`fp:${f.id}`} drafts={drafts} setDraft={setDraft} clearDraft={clearDraft} value={f.price} placeholder="price" width={92}
                onCommit={p => { if (p != null && p >= 0) upd(r.id, { fills: (r.fills || []).map(x => x.id === f.id ? { ...x, price: p } : x) }); }} />
              <input type="date" value={f.date || ""} onChange={e => upd(r.id, { fills: (r.fills || []).map(x => x.id === f.id ? { ...x, date: e.target.value } : x) })}
                style={{ padding: "4px 7px", border: "1.5px solid " + C.bdr, borderRadius: 6, fontSize: 11.5, background: C.surf, color: C.text }} />
              {f.note && <span style={{ color: C.muted, fontSize: 11.5 }}>{f.note}</span>}
              <button onClick={() => delFill(r.id, f.id)} title="delete this fill" style={{ cursor: "pointer", background: "none", border: "none", color: C.red, fontWeight: 800 }}>✕</button>
            </div>
          ))}
          {(d.incomplete || []).map(f => (
            <div key={f.id} style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", fontSize: 12, marginTop: 5, padding: "7px 9px", background: C.aBg, border: "1px solid " + C.aBdr, borderRadius: 7 }}>
              <b style={{ color: C.amber }}>⚠ quantity needed</b>
              <span style={{ color: C.mid }}>{f.side === openSideFor(r.side) ? fv.openShort : fv.closeShort} @ {f.price}{f.date ? ` · ${f.date}` : ""}</span>
              <span style={{ color: C.lbl }}>how many?</span>
              <NumCommit dk={`q:${f.id}`} drafts={drafts} setDraft={setDraft} clearDraft={clearDraft} value="" placeholder="qty" width={90}
                title="Type the full quantity, then press Enter or click away."
                onCommit={q => { if (q != null && q > 0) upd(r.id, { fills: (r.fills || []).map(x => x.id === f.id ? { ...x, qty: q } : x) }); }} />
              <span style={{ color: C.muted, fontSize: 11 }}>press Enter or click away to save — the price was imported, the size was not</span>
            </div>
          ))}
          {d.warnings?.map((w, i) => <div key={i} style={{ fontSize: 11.5, color: C.amber, fontWeight: 700, marginTop: 4 }}>⚠ {w}</div>)}

          {/* ── THE ENTRY ROW ── always here, at the bottom of the fills. */}
          {mode !== "archived" && <EntryRow ctx={ctx} row={r} />}

          {/* ── SIZE SUGGESTION, folded away ──
              It is a calculator, not a control: it reads nothing, changes nothing and is never
              applied — it answers "what size would my own rules give this?" and shows its working.
              Open by default it dominated the card and read as a field you were required to fill
              in. Shut, with its one-line answer on the tab, it is there when the question is live
              and out of the way when it is not. */}
          <div style={{ marginTop: 12 }}>
            <button onClick={() => setSizeOpen(o => ({ ...o, [r.id]: !o[r.id] }))}
              style={{ display: "flex", alignItems: "center", gap: 9, width: "100%", textAlign: "left", cursor: "pointer",
                background: C.surf, border: "1.5px solid " + C.bdr, borderRadius: 9, padding: "7px 11px", color: C.text }}>
              <span style={{ fontSize: 11, fontWeight: 800, color: C.muted, textTransform: "uppercase", letterSpacing: 0.5, whiteSpace: "nowrap" }}>Size suggestion</span>
              <span style={{ fontSize: 11.5, color: C.lbl }}>{sizeHint}</span>
              <span style={{ marginLeft: "auto", fontSize: 11.5, color: C.blue, fontWeight: 700, whiteSpace: "nowrap" }}>{sizeOpen[r.id] ? "▲ hide" : "▼ show"}</span>
            </button>
            {sizeOpen[r.id] && (
              <>
                <div style={{ fontSize: 11.5, color: C.lbl, margin: "9px 2px 0", lineHeight: 1.65 }}>
                  Suggestions only — nothing is applied and you never have to use it.
                  <b> Risk-based</b> asks how many shares make a stop-out cost a fixed slice of the book, so it needs a stop.
                  <b> Allocation</b> targets a percentage of the book instead, for holds where the thesis rather than a price
                  is the exit. Both are scaled by the regime multiplier and netted against what you already hold.
                  <br /><b>Buy it in N goes</b> divides the room you have LEFT — not the full size — so it keeps working after
                  you have already scaled in: full size 100 with 40 held is 60 of room, which in 3 goes is 20 a time. It changes
                  nothing about how big the position should end up, only the size of each step towards it.
                </div>
          {(() => {
            const mode = sizeMode;
            return (
              <div style={{ marginTop: 12, padding: "10px 12px", background: liveRegime?.bg || C.bg, border: "1px solid " + (liveRegime?.bdr || C.bdr), borderRadius: 9 }}>
                <div style={{ display: "flex", gap: 9, alignItems: "center", flexWrap: "wrap", marginBottom: 7 }}>
                  <span style={{ fontSize: 11, fontWeight: 800, color: C.muted, textTransform: "uppercase", letterSpacing: 0.5 }}>How much to buy</span>
                  <select value={mode} onChange={e => upd(r.id, { sizeMode: e.target.value })}
                    title="Risk: size so a stop-out costs a fixed % of the book. Allocation: hold a target % of the book — for long holds with no stop."
                    style={{ padding: "3px 7px", border: "1.5px solid " + C.bdr, borderRadius: 6, fontSize: 11.5, background: C.surf, color: C.text, fontWeight: 700 }}>
                    <option value="risk">risk-based (needs a stop)</option>
                    <option value="allocation">allocation (% of equity)</option>
                  </select>
                  {mode === "allocation" && (
                    <label style={{ fontSize: 11.5, color: C.lbl, fontWeight: 700, display: "flex", gap: 5, alignItems: "center" }}>
                      target % <NumCommit dk={`tp:${r.id}`} drafts={drafts} setDraft={setDraft} clearDraft={clearDraft}
                        value={r.targetPct} placeholder={String(targetPct)} width={58}
                        onCommit={v => upd(r.id, { targetPct: v })} />
                    </label>
                  )}
                  <label style={{ fontSize: 11.5, color: C.lbl, fontWeight: 700, display: "flex", gap: 5, alignItems: "center" }}>
                    <span title="How many separate buys you intend to build the position with. The room left to buy is divided by this, so you get a per-buy size instead of one all-at-once number. It changes nothing about the full size — only how you get there.">
                      buy it in <NumCommit dk={`tr:${r.id}`} drafts={drafts} setDraft={setDraft} clearDraft={clearDraft}
                        value={r.tranches} placeholder="1" width={48}
                        onCommit={v => upd(r.id, { tranches: v })} /> goes
                    </span>
                  </label>
                </div>
                {sug.ok ? (
                  <div style={{ fontSize: 12.5, color: C.mid, lineHeight: 1.75 }}>
                    Full size <b style={{ color: C.text }} title={sug.rounded ? `rounded from ${sug.fullExact} — equity is approximate, so the extra digits are not meaningful` : undefined}>~{sug.fullQty}</b>
                    {sug.multiplier > 1 && <span style={{ color: C.lbl }}> {sug.unitName}{sug.fullQty === 1 ? "" : "s"} ×{sug.multiplier}</span>}
                    {/* A MARGINED ROW'S NOTIONAL IS NOT A SHARE OF EQUITY. The portfolio card above
                        excludes futures from every weight for exactly this reason and says so; this
                        line calling the same figure "% of equity" would have the one screen
                        contradicting itself, and now that the multiplier is applied the number is
                        ten times larger than the one that was already wrong. */}
                    {" ("}{money(sug.notional, r.currency)}{r.margined ? " notional" : ` · ${sug.notionalPctOfBook}% of equity`}{")"}
                    {sug.heldQty > 0 && <> · holding <b>{sug.heldQty}</b></>}
                    {" · "}<b style={{ color: sug.roomQty > 0 ? C.green : C.muted }}>room for {sug.roomQty}</b>
                    {sug.tranches > 1 && sug.trancheQty > 0 && <> · <b>{sug.trancheQty}</b> per buy, {sug.tranches} times</>}
                    {/* WHAT IT RISKS, then what you meant to risk. These were one number, and the
                        one printed was the BUDGET — equity × risk % — which is not what a rounded
                        quantity actually puts at stake. On a size that rounds down it overstates
                        the risk; on a contract that rounds to one it can understate it badly. */}
                    {sug.perUnitRisk != null && (
                      <div style={{ color: C.lbl }}>
                        Risks <b style={{ color: C.red }}>{fmtCcy(sug.riskAtSize, r.currency)}</b>
                        {sug.riskAtSizePct != null && <> ({sug.riskAtSizePct}% of equity)</>} at the {stopLevel?.at} stop
                        {" · "}{money(sug.perUnitRisk, r.currency)}/{sug.unitName}
                        {sug.multiplier > 1 && <span style={{ color: C.muted }}> ({sug.pointRisk} pts × {sug.multiplier})</span>}
                        <span style={{ color: C.muted }}> · budget was {fmtCcy(sug.riskAmount, r.currency)} at {sug.effPct}%</span>
                      </div>
                    )}
                    <div style={{ color: C.muted, fontSize: 11.5 }}>
                      {mode === "risk" ? `${baseRisk}%` : `${numOrNull(r.targetPct) ?? targetPct}%`} base × size <b style={{ color: liveRegime?.color }}>×{(+sug.mult).toFixed(2)}</b> — {sug.reasons.filter(x => !/^= ×/.test(x)).slice(-2).join(" · ")}
                      {sug.perTenPctEquity > 0 && <> · a 10% move in your equity shifts this by ~{sug.perTenPctEquity} share{sug.perTenPctEquity === 1 ? "" : "s"}</>}
                    </div>
                    {sug.warnings.map((w, i) => <div key={i} style={{ color: C.amber, fontWeight: 700, fontSize: 11.5 }}>⚠ {w}</div>)}
                  </div>
                ) : (
                  <div style={{ fontSize: 12.5, color: C.muted, fontStyle: "italic" }}>
                    {sug.why}
                    {/^risk sizing needs a stop/.test(sug.why || "") && (
                      <button onClick={() => upd(r.id, { sizeMode: "allocation" })} style={{ marginLeft: 8, cursor: "pointer", background: C.surf, color: C.blue, border: "1.5px solid " + C.bdr, borderRadius: 6, padding: "2px 8px", fontSize: 11.5, fontWeight: 700 }}>
                        use allocation instead
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })()}
              </>
            )}
          </div>


          {/* ── TIDYING ──
              Two things the broker's fill stream gets wrong for a human reader, offered only when
              they actually apply to this row. Splitting is the important one: a symbol exited and
              re-entered is two TRADES, and no amount of averaging inside one row can express that. */}
          {(() => {
            const trips = splitIntoTrades(r.fills || [], { side: r.side });
            const col = collapseFills(r.fills || [], { multiplier: r.multiplier, side: r.side });
            if (trips.length < 2 && col.to >= col.from) return null;
            return (
              <div style={{ marginTop: 9, padding: "9px 11px", background: C.bg, border: "1px solid " + C.bdr, borderRadius: 9 }}>
                <div style={{ fontSize: 11, fontWeight: 800, color: C.muted, textTransform: "uppercase", letterSpacing: 0.5, marginBottom: 6 }}>Tidy up</div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                  {trips.length > 1 && (
                    <Btn onClick={() => splitRow(r, trips)} color={C.onFill} bgColor={C.blue} label={`\u2442 Split into ${trips.length} trades`} />
                  )}
                  {col.to < col.from && (
                    <Btn onClick={() => collapseRow(r, col)} color={C.mid} bgColor={C.surf} label={`\u21e5 Collapse ${col.from} fills to ${col.to}`} />
                  )}
                </div>
                <div style={{ fontSize: 11.5, color: C.lbl, marginTop: 6, lineHeight: 1.6 }}>
                  {trips.length > 1 && <>This row went flat and was re-entered, so it holds <b>{trips.length} separate trades</b>. Splitting gives each its own row — the closed ones move to the archive.<br /></>}
                  {col.to < col.from && (col.exact
                    ? <>Collapsing replaces the partial fills with one size-weighted average each way. Realised P&amp;L is unchanged.</>
                    : <span style={{ color: C.amber, fontWeight: 700 }}>⚠ Collapsing this row would move realised P&amp;L by {col.delta > 0 ? "+" : ""}{col.delta} — it has {fv.closed} part of an open position, so the {fv.closeShort} was measured against a different average. Split it first.</span>)}
                </div>
              </div>
            );
          })()}

          {mode === "open" && (
            <div style={{ marginTop: 10, padding: "9px 12px", background: C.bg, border: "1px solid " + C.bdr, borderRadius: 9, fontSize: 12.5, color: C.mid, lineHeight: 1.7 }}>
              {d.qty} @ avg {fmtPrice(d.avgCost, { maxDp: priceMaxDp(r.symbol) })} · market {money(p.marketValue, r.currency)}
              <br />Unrealised <b style={{ color: pnlCol(p.unrealized) }}>{p.unrealized == null ? "—" : money(p.unrealized, r.currency)}</b>
              {p.unrealizedPct != null && <span style={{ color: C.lbl }}> ({p.unrealizedPct > 0 ? "+" : ""}{p.unrealizedPct}%)</span>}
              {" · "}Realised <b style={{ color: pnlCol(d.realized) }}>{money(d.realized, r.currency)}</b>
              {d.realizedPct != null && <span style={{ color: C.lbl }}> ({d.realizedPct > 0 ? "+" : ""}{d.realizedPct}% on capital taken out)</span>}
              {/* The header's single figure, spelled out — so the two never look like they disagree. */}
              <br /><span style={{ color: C.lbl }}>Total </span><b style={{ color: pnlCol(p.total) }}>{p.total == null ? "—" : (p.total > 0 ? "+" : "") + money(p.total, r.currency)}</b>
              {p.totalPct != null && <b style={{ color: pnlCol(p.totalPct) }}> {p.totalPct > 0 ? "+" : ""}{p.totalPct}%</b>}
              <span style={{ color: C.lbl }}> on {money(d.spent, r.currency)} deployed{q?.changePercent != null ? ` · the quote itself is ${q.changePercent >= 0 ? "up" : "down"} ${Math.abs(q.changePercent).toFixed(2)}% today` : ""}</span>
              {d.partiallyRealised && <div style={{ color: C.green, fontSize: 11.5, marginTop: 3 }}>Scaled out {d.sold} of {d.bought} — still open on {d.qty}. The unrealised percentage is the move from your average cost; the total is measured against everything you put in.</div>}
              {/* ── THE BROKER'S BASIS, ON SCREEN ────────────────────────────────────────
                  A partially exited position has two correct cost bases and only one of them was
                  visible. This engine is average-cost — a sell never moves it, which is what keeps
                  R multiples and scale-out percentages comparable across the position's life. The
                  broker matches the sale to specific lots (FIFO unless the account says otherwise)
                  and reports what the REMAINING lots cost, which is the number on the 1099.
                  Neither is wrong and they cannot be equal, so the reconciliation carries a
                  costBasisAck for the case — but that figure was stored and rendered nowhere, so
                  after acknowledging it the broker's number vanished into a mechanism nobody
                  opens. Both are shown now, each labelled with what it is for. */}
              {d.fifoBasis != null && (
                <div style={{ fontSize: 11.5, marginTop: 4, paddingTop: 4, borderTop: "1px dashed " + C.bdr, lineHeight: 1.6 }}>
                  <span style={{ color: C.lbl }}>Lot basis (FIFO) </span>
                  <b style={{ color: C.mid }}>{fmtPrice(d.fifoBasis, { maxDp: priceMaxDp(r.symbol) })}</b>
                  <span style={{ color: C.lbl }}> — what the broker reports on the {d.qty} still open{d.fifoLots?.length ? `: ${d.fifoLots.map(l => `${l.qty} @ ${fmtPrice(l.price, { maxDp: priceMaxDp(r.symbol) })}`).join(" + ")}` : ""}. Your average cost of {fmtPrice(d.avgCost, { maxDp: priceMaxDp(r.symbol) })} is the whole position's; this one is the tax basis on what remains.</span>
                  {/* The acknowledged broker figure, when there is one. A residual gap against FIFO
                      is almost always commission the console's fill price does not carry — said out
                      loud with the amount, because "close but not equal" is the shape that sends
                      someone hunting for a bug that is not there. */}
                  {Number.isFinite(Number(r.costBasisAck)) && (() => {
                    const ack = Number(r.costBasisAck);
                    const gap = +(ack - d.fifoBasis).toFixed(6);
                    const total = +(gap * d.qty).toFixed(2);
                    return (
                      <div style={{ marginTop: 2, color: C.lbl }}>
                        Broker reports <b style={{ color: C.mid }}>{fmtPrice(ack, { maxDp: priceMaxDp(r.symbol) })}</b>
                        {Math.abs(total) < 0.005 ? " — matches FIFO exactly."
                          : ` — ${money(Math.abs(total), r.currency)} ${gap > 0 ? "above" : "below"} FIFO across ${d.qty}, which is normally commission carried in their basis and not in the fill price here.`}
                      </div>
                    );
                  })()}
                </div>
              )}
            </div>
          )}
          <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
            <Btn onClick={() => del(r.id)} color={C.red} bgColor={C.surf} label="✕ Remove this trade" />
          </div>
        </fieldset>
          {fit.where && <div style={{ marginTop: 8, fontSize: 12, color: C.mid }}><b style={{ color: fit.fit === "tailwind" ? C.green : C.red }}>{fit.fit === "tailwind" ? "Regime tailwind" : "Fights the regime"}:</b> {liveRegime?.label} {fit.fit === "tailwind" ? "favours" : "disfavours"} “{fit.where}”.</div>}
        </div>
      )}
    </div>
  );
};

// ── THE LEG TABLE ─────────────────────────────────────────────────────────────
// One row per leg: right, strike, expiry, long/short, ratio. The chain (when the feed answered)
// fills two datalists — expiries the root trades, and the strikes of the expiry the leg names —
// so a contract can be picked rather than typed. Nothing is forced: a strike the feed does not
// list is still accepted, because the feed is delayed and the list is a convenience.
const blankLeg = () => ({ right: "C", strike: "", expiry: "", side: "long", ratio: 1 });
const LegTable = ({ legs, setLegs, chain = null, max = MAX_LEGS, compact = false }) => {
  const set = (i, patch) => setLegs(legs.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const del = (i) => setLegs(legs.filter((_, j) => j !== i));
  const add = () => { if (legs.length < max) setLegs([...legs, { ...blankLeg(), expiry: legs[legs.length - 1]?.expiry || "", side: legs.length % 2 ? "short" : "long" }]); };
  const IN = { padding: "4px 7px", border: "1.5px solid " + C.bdr, borderRadius: 6, fontSize: 12, background: C.surf, color: C.text };
  const expiries = chain?.ok ? chain.expiries.map(e => e.expiry) : [];
  const strikesFor = (exp) => chain?.ok ? (chain.expiries.find(e => e.expiry === exp)?.strikes || []) : [];
  const shape = spreadShape(legs);
  return (
    <div>
      <div style={{ display: "flex", gap: 7, fontSize: 10, fontWeight: 800, color: C.muted, textTransform: "uppercase", letterSpacing: 0.4, marginBottom: 3 }}>
        <span style={{ width: 62 }}>Right</span><span style={{ width: 92 }}>Strike</span><span style={{ width: 142 }}>Expiry</span><span style={{ width: 80 }}>Side</span><span style={{ width: 52 }}>Ratio</span>
      </div>
      {legs.map((l, i) => (
        <div key={i} style={{ display: "flex", gap: 7, alignItems: "center", marginBottom: 5, flexWrap: "wrap" }}>
          <select value={l.right} onChange={e => set(i, { right: e.target.value })} style={{ ...IN, width: 62, fontWeight: 700 }}>
            {LEG_RIGHTS.map(r => <option key={r} value={r}>{r === "C" ? "Call" : "Put"}</option>)}
          </select>
          <input value={l.strike} inputMode="decimal" list={`strikes-${i}`} onChange={e => set(i, { strike: e.target.value })} placeholder="strike" style={{ ...IN, width: 92 }} />
          <datalist id={`strikes-${i}`}>{strikesFor(l.expiry).map(k => <option key={k} value={k} />)}</datalist>
          <input type="date" value={l.expiry} list="chain-expiries" onChange={e => set(i, { expiry: e.target.value })} style={{ ...IN, width: 142 }} />
          <select value={l.side} onChange={e => set(i, { side: e.target.value })} style={{ ...IN, width: 80, fontWeight: 700, color: l.side === "short" ? C.blue : C.green }}>
            {LEG_SIDES.map(sd => <option key={sd} value={sd}>{sd}</option>)}
          </select>
          <input value={l.ratio} inputMode="numeric" onChange={e => set(i, { ratio: e.target.value })} style={{ ...IN, width: 52 }} />
          {legs.length > 1 && <button onClick={() => del(i)} title="remove this leg" style={{ cursor: "pointer", background: "none", border: "none", color: C.red, fontWeight: 800, fontSize: 13 }}>✕</button>}
        </div>
      ))}
      <datalist id="chain-expiries">{expiries.map(e => <option key={e} value={e} />)}</datalist>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", fontSize: 11.5, color: C.muted }}>
        {legs.length < max && <button onClick={add} style={{ cursor: "pointer", background: C.surf, color: C.blue, border: "1.5px solid " + C.bdr, borderRadius: 7, padding: "3px 9px", fontSize: 11.5, fontWeight: 700 }}>+ add leg</button>}
        {legs.length > 1 && <span>{shape === "other" ? "not a vertical, calendar or diagonal — max loss will not be claimed" : `${shape}: ${legLabel(legs) || "—"}`}</span>}
        {!compact && (chain?.ok
          ? <span>chain from the exchange feed · {chain.expiries.length} expiries{chain.spot != null ? ` · spot ${fmtPrice(chain.spot)}` : ""}{chain.asOf ? ` · ${readAgo(chain.asOf) || chain.asOf}` : ""}</span>
          : chain?.reason ? <span>no chain for {chain.symbol}: {chain.reason} — type the contract</span> : null)}
      </div>
    </div>
  );
};

// One figure of the contract panel: a label, the number, a line under it saying where it came from.
const CStat = ({ label, value, sub, col }) => (
  <div style={{ flex: "1 1 130px", minWidth: 120 }}>
    <div style={{ fontSize: 10, fontWeight: 800, color: C.lbl, textTransform: "uppercase", letterSpacing: 0.4 }}>{label}</div>
    <div style={{ fontSize: 14, fontWeight: 800, color: col || C.text, marginTop: 1 }}>{value}</div>
    {sub && <div style={{ fontSize: 10.5, color: C.muted, lineHeight: 1.4 }}>{sub}</div>}
  </div>
);

// ── THE CONTRACT, ON THE ROW ─────────────────────────────────────────────────
// What an option or spread row shows that a share row does not: the legs (editable), the hard exit
// date (mandatory, validated), a typed mark for when the feed has none, and the derived block —
// combo mark and where it came from, net delta, delta-notional, premium at risk, the defined risk,
// days to expiry — with the underlying's combined line from the exposure book beneath.
const ContractPanel = ({ r, ctx }) => {
  const { upd, money, bookX, underlyingPriceOf } = ctx;
  const o = r.opt;
  if (!o) return null;
  const legs = (r.legs && r.legs.length) ? r.legs : (o.legs.length ? o.legs : [blankLeg()]);
  const setLegs = (L) => upd(r.id, { legs: L, ...(L.length > 1 ? { instrument: "spread" } : { instrument: "option" }) });
  const hd = hardDateCheck(r.hardDate ?? o.hardDate, o.legs);
  const grp = bookX?.book?.byUnderlying?.[o.underlying];
  const src = o.markSource === "live" ? "live, from the exchange feed" : o.markSource === "manual" ? "typed on this row — no live mark" : o.markSource === "fill" ? "your last fill — no live mark and none typed" : "no mark";
  const uPx = underlyingPriceOf(r);
  return (
    <div style={{ marginTop: 12, padding: "10px 12px", background: C.bg, border: "1px solid " + C.bdr, borderRadius: 9 }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
        <span style={{ fontSize: 11, fontWeight: 800, color: C.muted, textTransform: "uppercase", letterSpacing: 0.5 }}>Contract</span>
        <b style={{ fontSize: 12.5, color: C.text }}>{r.symbol} {o.label}</b>
        <span style={{ fontSize: 11.5, color: C.lbl }}>{o.legs.length ? o.shape : "legs to fill in"} · ×{o.multiplier} · fills are at the combo price</span>
      </div>
      <LegTable legs={legs} setLegs={setLegs} compact />
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-end", marginTop: 8 }}>
        <label style={{ fontSize: 11.5, color: C.lbl, fontWeight: 700 }}>Hard exit date<br />
          <input type="date" value={r.hardDate || o.hardDate || ""} max={o.hardDateLimit || undefined} onChange={e => upd(r.id, { hardDate: e.target.value || null, hardDateSet: !!e.target.value })}
            style={{ padding: "5px 8px", border: "1.5px solid " + (hd.ok ? (o.hardDateReached ? C.red : C.bdr) : C.red), borderRadius: 7, fontSize: 12.5, background: C.surf, color: C.text }} />
          <span style={{ display: "block", fontWeight: 500, color: hd.ok ? (o.hardDateReached ? C.red : C.muted) : C.red, fontSize: 10.5, marginTop: 2, maxWidth: 240, lineHeight: 1.4 }}>
            {!hd.ok ? `⚠ ${hd.reason}` : !o.legs.length ? "set once a leg has an expiry — defaults to expiry − 7 days" : o.hardDateReached ? "⏰ reached — decide today" : o.hardDateDefault ? `expiry − 7 days · no later than ${o.hardDateLimit}` : r.hardDateSet ? `set by you · no later than ${o.hardDateLimit} · clear it for expiry − 7` : `saved on the card, not chosen here · clear it for expiry − 7 · no later than ${o.hardDateLimit}`}
          </span>
        </label>
        <label style={{ fontSize: 11.5, color: C.lbl, fontWeight: 700 }}>Mark if no feed <span style={{ fontWeight: 400, color: C.muted }}>(combo)</span><br />
          <input value={r.mark ?? ""} inputMode="decimal" onChange={e => upd(r.id, { mark: e.target.value === "" ? null : e.target.value })} placeholder={o.markSource === "live" ? "live" : "e.g. 0.94"}
            style={{ width: 96, padding: "5px 9px", border: "1.5px solid " + (o.markSource === "manual" ? C.blue : C.bdr), borderRadius: 7, fontSize: 12.5, background: C.surf, color: C.text }} />
          <span style={{ display: "block", fontWeight: 500, color: C.muted, fontSize: 10.5, marginTop: 2, maxWidth: 200, lineHeight: 1.4 }}>
            {o.markSource === "live" ? "the feed has every leg — a typed mark is ignored" : "used only while the feed has no mark for a leg"}
          </span>
        </label>
      </div>
      <div style={{ display: "flex", gap: "8px 14px", flexWrap: "wrap", marginTop: 10 }}>
        <CStat label="Combo mark" value={o.mark == null ? "—" : fmtPrice(o.mark, { maxDp: 2 })} sub={src} col={o.markSource === "live" ? C.text : C.amber} />
        <CStat label="Net delta" value={o.netDelta == null ? "—" : o.netDelta.toFixed(2)} sub={o.deltaSource ? `${o.deltaSource}${uPx != null ? ` · underlying ${fmtPrice(o.spot ?? uPx)}` : ""}` : (o.unpriced.length ? `${o.unpriced.length} leg${o.unpriced.length === 1 ? "" : "s"} without a published delta` : "awaiting greeks")} />
        <CStat label="Delta-notional" value={o.deltaNotional == null ? "—" : money(o.deltaNotional, r.currency)} sub={o.pctNlv != null ? `${o.pctNlv}% of NLV · |Δ| × spot × ${o.multiplier} × ${r.derived.qty}` : "set account equity for % of NLV"} />
        <CStat label="Premium at risk" value={o.premiumAtRisk == null ? "—" : money(o.premiumAtRisk, r.currency)} sub="at the current mark" />
        <CStat label="Max loss" value={o.maxLoss == null ? (o.unlimited === "loss" ? "unlimited" : "—") : money(o.maxLoss, r.currency)} sub={o.riskNote || (o.shape === "vertical" ? "defined by the strikes and your entry" : null)} col={o.unlimited === "loss" ? C.red : undefined} />
        <CStat label="Max profit" value={o.maxProfit == null ? (o.unlimited === "profit" ? "unlimited" : "—") : money(o.maxProfit, r.currency)} col={o.unlimited === "profit" ? C.green : undefined} />
        <CStat label="Breakeven" value={o.breakeven == null ? "—" : fmtPrice(o.breakeven, { maxDp: 3 })} sub={o.breakeven != null && uPx != null ? `underlying ${fmtPrice(uPx)} · ${(((o.breakeven - uPx) / uPx) * 100).toFixed(1)}% away` : "at expiry, per share of underlying"} />
        <CStat label="Expiry" value={o.expired ? "EXPIRED" : o.dte == null ? "—" : `${o.dte} DTE`} sub={o.expiry ? `${expiryLabel(o.expiry)} · ${o.expiry}` : null} col={o.expired ? C.red : o.dte != null && o.dte <= 7 ? C.amber : undefined} />
      </div>
      {grp && (
        <div style={{ marginTop: 9, paddingTop: 7, borderTop: "1px dashed " + C.bdr, fontSize: 12, color: C.mid, lineHeight: 1.6 }}>
          <b style={{ color: C.text }}>{o.underlying}</b> · combined delta-notional <b>{money(grp.deltaNotional, ctx.baseCcy)}</b>
          {grp.pctNlv != null && <> ({grp.pctNlv}% NLV)</>} · shares {money(grp.shares, ctx.baseCcy)} · options {money(grp.options, ctx.baseCcy)}
          {grp.unpriced > 0 && <span style={{ color: C.amber }}> · {grp.unpriced} unpriced line{grp.unpriced === 1 ? "" : "s"}</span>}
          <span style={{ color: C.lbl }}> — display only, from the exposure book</span>
        </div>
      )}
    </div>
  );
};

// Members of one underlying sit together, at the position of the first of them in the given order
// — so a size sort still puts the biggest name first and its option lines beside it.
const groupAdjacent = (list, groupOf) => {
  const out = [], done = new Set();
  for (const r of list) {
    const k = groupOf(r);
    if (done.has(k)) continue;
    done.add(k);
    out.push(...list.filter(x => groupOf(x) === k));
  }
  return out;
};

const Section = ({ title, note, list, mode, ctx, reorder = false, sort = null, groupOf = null, groupLine = null, filter = null }) => (
  <Card>
    <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap", marginBottom: list.length ? 10 : 0 }}>
      <SLabel>{title}</SLabel>
      <span style={{ fontSize: 12, color: C.muted }}>{list.length}</span>
      {note && <span style={{ fontSize: 11.5, color: C.lbl }}>{note}</span>}
      {/* The sort is a CHOICE, shown where the order it controls is. Size stays the default because
          the biggest position is the one most worth a second look; Custom hands the order over and
          turns the drag handles on. */}
      {sort && list.length > 1 && (
        <span style={{ marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: 4 }}>
          <span style={{ fontSize: 11, color: C.muted }}>order</span>
          {(sort.options || [["size", "Size"], ["manual", "Custom"]]).map(([v, lbl]) => (
            <button key={v} onClick={() => sort.set(v)}
              style={{ cursor: "pointer", fontSize: 11, fontWeight: 700, padding: "2px 8px", borderRadius: 6,
                       background: sort.value === v ? C.blBg : "transparent",
                       color: sort.value === v ? C.blue : C.muted,
                       border: "1px solid " + (sort.value === v ? C.blBdr : C.bdr) }}>{lbl}</button>
          ))}
        </span>
      )}
    </div>
    {/* FILTER BY GROUP — the tag, plus Cash (derived from the one cash list) and Untagged. Only
        groups with something in them are offered; none picked shows everything. Several can be on. */}
    {filter && filter.total > 1 && (
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 5, margin: "-2px 0 10px" }}>
        <span style={{ fontSize: 11, color: C.muted }}>show</span>
        {[["", "All", filter.total], ...LIST_GROUPS.filter(g => filter.counts[g] > 0).map(g => [g, g === "untagged" ? "Untagged" : g[0].toUpperCase() + g.slice(1), filter.counts[g]])].map(([g, lbl, n]) => {
          const on = g ? filter.value.includes(g) : filter.value.length === 0;
          return (
            <button key={g || "all"} onClick={() => filter.set(g ? (on ? filter.value.filter(x => x !== g) : [...filter.value, g]) : [])}
              style={{ cursor: "pointer", fontSize: 11, fontWeight: 700, padding: "2px 8px", borderRadius: 6,
                       background: on ? C.blBg : "transparent", color: on ? C.blue : C.muted,
                       border: "1px solid " + (on ? C.blBdr : C.bdr) }}>
              {lbl} <span style={{ fontWeight: 600, opacity: 0.8 }}>{n}</span></button>
          );
        })}
        {filter.value.length > 0 && <span style={{ fontSize: 11, color: C.lbl }}>showing {list.length} of {filter.total}</span>}
      </div>
    )}
    {list.length === 0
      ? <div style={{ fontSize: 12.5, color: C.muted, fontStyle: "italic", marginTop: 8 }}>Nothing here yet.</div>
      : <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>{(() => {
          // ── GROUPED BY UNDERLYING ──
          // SOFI shares and the SOFI vertical are one exposure: when an underlying has more than one
          // row here they share one frame, and the combined figure is its footer — read after the
          // lines it sums, not floating above them. They also move as one (dropRow).
          const row = (r, i) => (
            <PositionRow key={r.id} r={r} mode={mode} ctx={ctx} reorder={reorder}
              prevId={i > 0 ? list[i - 1].id : null} nextId={i < list.length - 1 ? list[i + 1].id : null}
              idx={i} dragIdx={reorder && ctx.dragId ? list.findIndex(x => x.id === ctx.dragId) : -1} />
          );
          const out = [];
          for (let i = 0; i < list.length;) {
            const key = groupOf ? groupOf(list[i]) : null;
            let j = i + 1;
            while (key != null && j < list.length && groupOf(list[j]) === key) j++;
            if (j - i > 1 && groupLine) {
              const members = list.slice(i, j);
              out.push(
                <div key={`g:${key}`} style={{ display: "flex", flexDirection: "column", gap: 6, padding: 6, borderRadius: 12, background: C.bg, border: "1px solid " + C.bdr }}>
                  {members.map((r, k) => row(r, i + k))}
                  {groupLine(key, members)}
                </div>
              );
            } else for (let k = i; k < j; k++) out.push(row(list[k], k));
            i = j;
          }
          return out;
        })()}</div>}
  </Card>
);

// ─── TRADE CONSOLE ───────────────────────────────────────────────────────────
// SCOPE: spot, swing and long holds. Not day trades or scalps — those live in the broker and the
// user's own tracker sheet, and duplicating them here produced a worse second copy of both.
//
// The console answers a PRE-TRADE question the sheet cannot: "what am I waiting for, and has it
// arrived?" Setups carry levels; live prices are checked against them; a hit raises a flag. What it
// keeps beyond that is deliberately thin — enough position state to know what is actually held and
// what it has made, with a brief archive, and nothing that re-implements a P&L tracker.
//
// Positions are FILLS, not a single entry price (lib/positions.js), because these trades scale in
// and scale out: a position is regularly open AND realising P&L at the same time, which the old
// single-entry model could not represent at all.
// ── THREE ANSWERS TO "HOW MUCH HYPE DO I HAVE" ───────────────────────────────────────────────
// A perp position, a balance on Hyperliquid's own ledger, and coins in the wallet on chain. They
// are not interchangeable — moving the third to the second is a bridge transaction, not a transfer
// between accounts — so they are three sections and never one total.
//
// The two BALANCE sets have the same shape and the same hazards, so they share a renderer: value,
// what is on hold, and the thin-market guard that keeps an unsellable airdrop out of the total.
// `bare` drops the Card shell and shrinks the heading, so the same renderer serves a standalone
// card and a section nested inside one. Eight separate cards for one address — a perp book, an
// exchange ledger, a wallet header and five chains — was eight card borders, eight headers and a
// screen of scrolling for what is one question: what is in the wallet. The SEPARATION still
// matters and is kept: balances stay per chain, because they are not fungible across them without
// a bridge and a merged "you have 3.2 ETH" would describe a position you cannot take. One card,
// still one section per chain.
// ── CHAIN IDENTITY ───────────────────────────────────────────────────────────
// Logos live HERE and not in lib/chains.js, deliberately. That file is trusted with balance
// queries and test/wallet.test.mjs pins it to exactly six RPC endpoints and zero images, so an
// image creeping into it has to be an edit to that assertion. A picture is a UI concern.
//
// Each chain carries a tint as well as a mark. Six identical grey section headers made the reader
// count down the list to find one; a colour and a glyph make it findable at a glance, which is the
// same argument the Archive's month bands answer with a tinted ground and a signed left stripe.
//
// The glyphs are the SAME ones the Discord card uses (lib/chains.js CHAIN_MARK), so a chain reads
// identically in both places. Unicode, so nothing has to load and nothing can fail to.
const CHAIN_ICON = (slug) => `https://icons.llamao.fi/icons/chains/rsz_${slug}.jpg`;
const CHAIN_LOOK = {
  "HyperEVM":        { mark: "\u{1F30A}", tint: P.cyan600, slug: "hyperevm" },
  "Hyperliquid":     { mark: "\u{1F30A}", tint: P.cyan600, slug: "hyperliquid" },
  "Ethereum":        { mark: "\u27E0",    tint: P.indigo600, slug: "ethereum" },
  "Arbitrum":        { mark: "\u{1F537}", tint: P.blue600, slug: "arbitrum" },
  "Base":            { mark: "\u{1F535}", tint: P.blue700, slug: "base" },
  "Polygon":         { mark: "\u{1F7E3}", tint: P.violet600, slug: "polygon" },
  "Robinhood Chain": { mark: "\u{1FAB6}", tint: P.green700, slug: "robinhood" },
};
const CHAIN_FALLBACK = { mark: "\u25E6", tint: C.bdrMd, slug: null };
const chainLook = (label) => CHAIN_LOOK[label] || CHAIN_FALLBACK;

// THE GLYPH IS NOT A PLACEHOLDER, IT IS THE FALLBACK. A remote image can 404, be blocked, or fail
// on a flaky connection, and a header that silently loses its identity is worse than one that never
// had a picture. onError swaps the img out for the Unicode mark — the same mark the Discord card
// uses — so the chain is always identifiable and the console degrades to exactly what the card
// shows. No layout shift either: both occupy the same 15px box.
// ── EXPOSURE TILE ────────────────────────────────────────────────────────────
// Delta-notional, not premium. Greeks come from CBOE's published feed through the gated
// /api/flex-sync?greeks= route — the contract identifiers go out, nothing about the position does,
// and the arithmetic that turns a greek into a book total happens here on the console's own rows.
//
// PRIVATE. Positions, quantities and account value. It renders here and nowhere else: not in a
// pre-read, not on a Discord card, not on any public route.
const XPO_ROW = { display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap", marginTop: 3 };
// The date of the NLV a "× NLV" figure divides by (lib/consoleStamps.js nlvDate) — amber once the
// figure is older than the sizing module's stale threshold.
const NlvOf = ({ asOf }) => {
  const d = nlvDate(asOf, new Date().toISOString().slice(0, 10));
  return <span style={{ color: d.stale ? C.amber : C.muted, fontWeight: d.stale ? 700 : 400, fontSize: 11 }}> ({d.text})</span>;
};
const XpoStat = ({ label, value, sub, col, breach }) => (
  <div style={{ flex: "1 1 150px", minWidth: 140 }}>
    <div style={{ fontSize: 10.5, fontWeight: 800, color: C.lbl, textTransform: "uppercase", letterSpacing: 0.4 }}>{label}</div>
    <div style={{ display: "flex", alignItems: "baseline", gap: 7, marginTop: 2 }}>
      <b style={{ fontSize: 18, color: col || C.mid }}>{value}</b>
      {sub && <span style={{ fontSize: 11.5, color: breach ? C.red : C.muted, fontWeight: breach ? 800 : 400 }}>{sub}</span>}
    </div>
  </div>
);

// COMPUTED ONCE, USED IN BOTH. The exposure tile reports the book and the sizer decides what may
// be added to it; if each fetched and totalled its own, the panel could show one delta-notional
// and refuse a trade against a different one.
// quoteSpots: the console's own quote for each option row's underlying. UW's per-contract greeks
// (the feed since Cboe walled its quotes, 19 Nov 2026) carry no underlying price, so without these
// every option leg had no spot and the book counted it unpriced: "QQQ combined Δ $0 · 6 unpriced"
// under a spread showing its own delta (2 Dec 2026). The feed's spot still wins where it has one.
function useBookExposure(rows, nlv, cashBook = null, toBase = null, exempt = null, quoteSpots = null) {
  const [feed, setFeed] = useState(null);
  const [err, setErr] = useState(null);

  // The contracts to ask about, derived from the book. Stable string so the effect does not refire
  // on every render of an unchanged book.
  const spec = useMemo(() => {
    const keys = (rows || [])
      .filter(r => Math.abs(Number(r?.derived?.qty ?? r?.qty) || 0) > 0 && !expiredLine(r))
      .map(r => contractKey(parseOptionSymbol(r?.symbol)))
      .filter(Boolean);
    return [...new Set(keys)].sort().join(",");
  }, [rows]);

  useEffect(() => {
    // No setState on the empty path: an effect that writes state synchronously runs a second
    // render every time, and here the empty case is already handled by deriving `live` below.
    if (!spec) return undefined;
    let cancelled = false;
    fetch(`/api/flex-sync?greeks=${encodeURIComponent(spec)}`, { credentials: "include" })
      .then(r => r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`)))
      .then(j => { if (!cancelled) { setFeed({ ...j, spec }); setErr(j?.ok ? null : (j?.reason || "no greeks came back")); } })
      .catch(e => { if (!cancelled) { setFeed(null); setErr(String(e.message || e)); } });
    return () => { cancelled = true; };
  }, [spec]);

  // A feed from a PREVIOUS book must not price the current one: if the contract list has emptied
  // or changed, the stale greeks are ignored until the new ones land rather than being applied to
  // positions they do not belong to.
  const live = (spec && feed?.spec === spec) ? feed : null;
  const book = useMemo(() => bookExposure({
    rows: (rows || []).map(r => ({ ...r, qty: r?.derived?.qty ?? r?.qty })),
    greeks: live?.greeks || {},
    underlyings: { ...(quoteSpots || {}), ...(live?.spots || {}) },
    nlv, asOf: live?.asOf || null, trend: live?.trend || [], cashBook, toBase,
    ...(Array.isArray(exempt) ? { exempt } : {}),
  }), [rows, live, nlv, cashBook, toBase, exempt, quoteSpots]);

  // ── THE DAILY POINT ────────────────────────────────────────────────────────
  // The 20d series is the most useful row on the tile and it only exists if something writes to
  // it. Posted once per calendar day, from the browser, on the same gated route — the server
  // replaces a same-date row rather than appending, so a day of refreshes is one reading and not
  // two hundred. The local marker keeps it to one request rather than one write.
  const ratio = book.ratio;
  useEffect(() => {
    if (ratio == null || !live) return;
    const day = new Date().toISOString().slice(0, 10);
    const mark = `dvcap_exposure_point_${day}`;
    try { if (localStorage.getItem(mark)) return; } catch (_) { /* private window — post anyway */ }
    fetch(`/api/flex-sync?greeks=${encodeURIComponent(spec)}`, {
      method: "POST", credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ point: { date: day, ratio, deltaNotional: book.deltaNotional } }),
    }).then(() => { try { localStorage.setItem(mark, "1"); } catch (_) { /* nothing depends on it */ } })
      .catch(() => { /* the tile is unaffected; the series simply misses a day */ });
  }, [ratio, live, spec, book.deltaNotional]);

  return { book, live, spec, err };
}

// ── POSITION SIZER ───────────────────────────────────────────────────────────
// The exposure tile reports a problem after it exists; this prevents it. One rule governs
// everything — size so that one ATR of adverse movement costs 1% of NLV — then the concentration
// caps, then the smallest result. See lib/sizer.js for the worked example this was built from: the
// QQQ line where both tests said five contracts and the position was twenty.
function PositionSizer({ book = null, nlv = null, nlvAsOf = null, calendar = null, fills = [], exempt = null, holds = [], head = null, holdCfg = null, toBase = null }) {
  const [tkr, setTkr] = useState("");
  const [kind, setKind] = useState("option");
  // CALL OR PUT. The chain key was hard-coded to the call, so a put at the same strike was priced
  // off the call's delta and mark — for a 714 put with spot at 712 that is 0.38 against a true
  // −0.62 and $1.59 against about $3, and the suggested size was wrong by the ratio.
  const [right, setRight] = useState("C");
  const [strike, setStrike] = useState("");
  const [expiry, setExpiry] = useState("");
  const [px, setPx] = useState(null);          // { price, atr, atrPct } for the underlying
  const [greek, setGreek] = useState(null);    // { delta, mark, asOf, indicative }
  // A MARK YOU TYPE, for when the feed has no row for the contract. With a mark, a strike, an
  // expiry and the spot, a Black-Scholes delta can be modelled from it — and is labelled modelled
  // everywhere it appears, because it is not the exchange's reading.
  const [markIn, setMarkIn] = useState("");
  // ── A FUTURE ─────────────────────────────────────────────────────────────
  // The resolved family from /api/atr?future=: its months with prices and last trading dates, the
  // front month named, the multiplier, the micro sibling. `monthCode` is the month being sized —
  // defaulted to the front and always printed, never silent. `multIn` is the multiplier typed for
  // a family the table does not know; the sizer refuses to assume one.
  const [fut, setFut] = useState(null);
  const [monthCode, setMonthCode] = useState("");
  const [multIn, setMultIn] = useState("");
  // ── A LEVERAGED OR INVERSE ETF ────────────────────────────────────────────
  // The factor from lib/leverage.js, or one typed here for a name the table does not know. The
  // underlying's quote turns exposure into shares of what it tracks and stands in for a missing
  // ATR (derived, labelled). `holdBeyond` moves the trade from the swing bucket to the position
  // book. MNQ's front price is fetched so swing room can be printed in every wrapper traded.
  const [levIn, setLevIn] = useState("");
  const [holdBeyond, setHoldBeyond] = useState(false);
  const [under, setUnder] = useState(null);
  const [mnqPx, setMnqPx] = useState(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState(null);
  const [runs, setRuns] = useState([]);
  // THE CATALYST WINDOW — what happens between now and expiry (+14 days), from the one macro
  // calendar, the earnings feed and the read-across map. Information only: it never changes the
  // size, and amber is its ceiling. Null until "Size it" is pressed; the lookup rides with it.
  const [cat, setCat] = useState(null);
  // The quantity actually intended. Free-form and never required — the panel computes and renders
  // everything with it blank, and it changes what is REPORTED rather than what is allowed.
  const [qty, setQty] = useState("");
  // ── THE HOLD TYPE (lib/holdTypes.js) ── Trade by default. The inputs each test needs are optional;
  // blank takes the default the line beside it names. `react` is the last four earnings moves.
  const [holdType, setHoldType] = useState("trade");
  const [entryIn, setEntryIn] = useState("");
  const [stopIn, setStopIn] = useState("");
  const [atrMultIn, setAtrMultIn] = useState("");
  const [ddIn, setDdIn] = useState("");
  const [gapIn, setGapIn] = useState("");
  const [react, setReact] = useState(null);
  const [corr, setCorr] = useState(null);

  // Recorded runs, read back once so the reconciliation survives a reload. A run is the QUESTION;
  // lib/decisions.js records the answer. Both are wanted — see the note in lib/sizer.js.
  useEffect(() => {
    let cancelled = false;
    fetch("/api/flex-sync?sizer=1", { credentials: "include" })
      .then(r => r.ok ? r.json() : null)
      .then(j => { if (!cancelled && Array.isArray(j?.runs)) setRuns(j.runs); })
      .catch(() => { /* the panel works without the history */ });
    return () => { cancelled = true; };
  }, []);

  // ── INTENDED vs ACTUAL ─────────────────────────────────────────────────────
  // The highest-value output of the whole module. The rules only work if they are followed, and
  // the only way to know whether they are is to measure the gap.
  const recon = useMemo(() => reconcileRuns(runs, fills), [runs, fills]);

  const root = tkr.trim().toUpperCase();
  const ready = !!root && (kind === "stock" || kind === "future" || (Number(strike) > 0 && /^\d{4}-\d{2}-\d{2}$/.test(expiry)));

  const look = async () => {
    if (!ready) return;
    setBusy(true); setNote(null); setCat(null);
    if (kind === "future") {
      // A future has a roll, not earnings: no catalyst lookup. The family, its months and the ATR
      // off the continuous contract come from one call.
      setFut(null); setPx(null); setGreek(null);
      try {
        const f = await fetch(`/api/atr?future=${encodeURIComponent(root)}`, { credentials: "include" }).then(r => r.json());
        setFut(f);
        if (f?.ok) {
          setMonthCode(f.front?.code || f.months?.[0]?.code || "");
          setPx({ atr: f.atr?.atr ?? null, atrPct: f.atr?.atrPct ?? null, price: f.front?.price ?? f.atr?.lastClose ?? null, name: f.name ?? f.atr?.name ?? null, quoteType: "FUTURE" });
          if (f.atr?.atr == null) setNote(`no ATR for ${f.continuous} — the continuous contract did not answer`);
        } else {
          setPx(f?.atr?.atr != null ? { atr: f.atr.atr, atrPct: f.atr.atrPct, price: f.atr.lastClose ?? null, name: f.name ?? null, quoteType: f.quoteType ?? null } : null);
          setNote(`${f?.reason || "the future did not resolve"}${f?.name ? ` (the feed calls ${root} "${f.name}")` : ""}`);
        }
      } catch (e) { setNote(String(e?.message || e)); }
      setBusy(false);
      return;
    }
    // The window is fetched alongside the price, not after it — a slow earnings feed must not hold
    // up the size, and a failed one reads "unavailable — check manually" rather than blanking.
    const catQ = kind === "option"
      ? `catalyst=${encodeURIComponent(root)}&expiry=${encodeURIComponent(expiry)}&kind=option`
      : `catalyst=${encodeURIComponent(root)}&kind=stock`;
    // The last four earnings moves, for the Event test's default gap. Best-effort.
    setReact(null);
    fetch(`/api/atr?reactions=${encodeURIComponent(root)}`).then(r => (r.ok ? r.json() : null)).then(j => setReact(j?.ok ? j : null)).catch(() => {});
    fetch(`/api/flex-sync?${catQ}`, { credentials: "include" })
      .then(r => r.ok ? r.json() : null)
      .then(j => setCat(j?.ok ? j : { ok: false, reason: j?.reason || "the catalyst lookup did not answer" }))
      .catch(e => setCat({ ok: false, reason: String(e?.message || e) }));
    try {
      const a = await fetch(`/api/atr?tickers=${encodeURIComponent(root)}`, { credentials: "include" }).then(r => r.json());
      const hit = a?.[root];
      if (!hit || hit.status !== "ok") { setNote(`no ATR for ${root} — ${hit?.status || "not returned"}${hit?.name ? ` (the feed resolves it to ${hit.name})` : ""}`); setPx(null); }
      // THE PRICE IS THE LAST CLOSE until a live spot arrives with the greeks. The stock sizer
      // had none, so its concentration cap said "no price" on every stock. And THE NAME rides
      // along: the sizer answered 10,298 shares of W&T Offshore for a WTI that meant crude, and
      // nothing on the screen said which WTI it had priced.
      else setPx({ atr: hit.atr, atrPct: hit.atrPct, price: hit.lastClose ?? null, name: hit.name ?? null, quoteType: hit.quoteType ?? null });
      // A leveraged ETF's underlying, for the share-equivalent and a derived ATR; and MNQ's front,
      // so the swing room reads in contracts too. Both best-effort; the size never waits on them.
      setUnder(null);
      if (kind === "stock") {
        const lv = leverageFor(root);
        const uSym = lv.known && lv.underlying && !/\s/.test(lv.underlying) ? lv.underlying : null;
        if (uSym) {
          fetch(`/api/atr?tickers=${encodeURIComponent(uSym)}`, { credentials: "include" }).then(r => r.json())
            .then(u => { const h = u?.[uSym]; if (h?.status === "ok") setUnder({ symbol: uSym, atr: h.atr, price: h.lastClose ?? null }); })
            .catch(() => { /* the share-equivalent is a nicety */ });
        }
        if (lv.known && mnqPx == null) {
          fetch(`/api/atr?future=MNQ`, { credentials: "include" }).then(r => r.json())
            .then(f => { if (f?.ok && f.front?.price) setMnqPx(f.front.price); }).catch(() => { /* wrappers line is a nicety */ });
        }
      }
      if (kind === "option") {
        const key = `${root}|${expiry}|${right}|${Number(strike)}`;
        const g = await fetch(`/api/flex-sync?greeks=${encodeURIComponent(key)}`, { credentials: "include" }).then(r => r.json());
        const row = g?.greeks?.[key];
        const spot = g?.spots?.[root] ?? null;
        if (spot != null) setPx(p => ({ ...(p || {}), price: spot }));
        // FROZEN IS NOT MISSING. Out of hours the feed serves the prior close; the size is still
        // computed and marked INDICATIVE with the stamp, never blanked.
        setGreek(row ? { delta: row.delta, mark: row.mark ?? row.bid, asOf: g.asOf,
                         indicative: isStale(g.asOf) } : null);
        if (!row) setNote(n => n || `no published greeks for ${root} ${expiry} ${strike}${right}`);
      } else setGreek(null);
    } catch (e) { setNote(String(e.message || e)); }
    setBusy(false);
  };

  // THE DELTA, AND WHERE IT CAME FROM. The exchange's published delta when the feed has one;
  // otherwise, with a mark (the feed's or a typed one), a modelled one — never silently.
  const markEff = greek?.mark ?? (Number(markIn) > 0 ? Number(markIn) : null);
  const modelled = useMemo(() => {
    if (kind !== "option" || greek?.delta != null || !(markEff > 0) || !(px?.price > 0) || !(Number(strike) > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(expiry)) return null;
    return modelledDelta({ S: px.price, K: Number(strike), expiry, mark: markEff, right });
  }, [kind, greek, markEff, px, strike, expiry, right]);
  const deltaEff = greek?.delta ?? modelled?.delta ?? null;
  const deltaSource = greek?.delta != null ? "exchange" : modelled ? "modelled" : null;
  // What the book already carries in this root — shares and options summed (lib/bookExposure.js).
  const held = book?.byUnderlying?.[root] ?? null;
  // DERIVED, AND SAID SO. When the ETF's own ATR did not come back but the underlying's did, the
  // range is the underlying's × |factor|, labelled on the test.
  const lvHere = kind === "stock" ? leverageFor(root) : null;
  const pxEff = useMemo(() => {
    const lv = kind === "stock" ? leverageFor(root) : null;
    if (!px || px.atr != null || !under?.atr || !lv?.known) return px;
    return { ...px, atr: +(under.atr * Math.abs(lv.factor)).toFixed(4), atrPct: px.price ? +((under.atr * Math.abs(lv.factor) / px.price) * 100).toFixed(3) : null, derived: true };
  }, [px, under, kind, root]);

  // ── THE HOLD TYPE'S INPUTS ── the settings (one place, the Sizing card), the currency the price
  // is quoted in (1R and the budgets are dollars; a Hong Kong price is not), and what was typed.
  const hs = useMemo(() => holdSettings(holdCfg || {}), [holdCfg]);
  const ccy = kind === "future" ? "USD" : ccyOfSymbol(root);
  const fx = ccy !== "USD" && toBase ? (toBase(1, ccy) || 1) : 1;
  const numOr = (v) => (v === "" || v == null || !Number.isFinite(Number(v)) ? null : Number(v));
  const ddDefault = defaultDrawdown({ atrPct: pxEff?.atrPct, leverage: kind === "stock" ? leverageFor(root).factor : 1 }, hs);
  const holdArg = useMemo(() => ({ type: holdType, entry: numOr(entryIn), stop: numOr(stopIn), atrMult: numOr(atrMultIn), ddPct: numOr(ddIn),
    gapPct: numOr(gapIn) ?? react?.avgAbsPct ?? null, fx, settings: hs }), [holdType, entryIn, stopIn, atrMultIn, ddIn, gapIn, react, fx, hs]);

  // The month being sized, and the future's whole answer (both contracts, the three lines).
  const month = useMemo(() => (fut?.ok ? (fut.months || []).find(m => m.code === monthCode) || fut.front || null : null), [fut, monthCode]);
  const heldFut = fut?.ok ? (book?.byUnderlying?.[fut.parent] ?? null) : null;
  const futRes = useMemo(() => {
    if (kind !== "future" || !ready || !px?.atr) return null;
    const fam = fut?.ok ? fut.family : root;
    const mult = fut?.ok ? fut.multiplier : (Number(multIn) > 0 ? Number(multIn) : null);
    return sizeFuture({
      family: fam, month, front: fut?.ok ? fut.front : null,
      price: month?.price ?? px.price, atr: px.atr, atrPct: px.atrPct, nlv, multiplier: mult,
      entered: Number(qty) > 0 ? Number(qty) : null,
      bookDeltaNotional: book?.deltaNotional ?? 0,
      underlyingShares: heldFut ? heldFut.shares : (book?.available ? 0 : null),
      underlyingOptions: heldFut ? heldFut.options : (book?.available ? 0 : null),
      underlyingUnpriced: heldFut?.unpriced ?? 0,
      exempt: Array.isArray(exempt) ? exempt : SINGLE_NAME_EXEMPT,
      hold: holdArg,
    });
  }, [kind, ready, px, fut, root, multIn, month, nlv, qty, book, heldFut, exempt, holdArg]);

  const result = useMemo(() => kind === "future" ? (futRes?.ok ? futRes.chosen : (futRes ? { ok: false, why: futRes.why } : null)) : (!ready || !pxEff?.atr) ? null : sizeTrade({
    kind, symbol: kind === "option" ? `${root} ${expiry} ${right}${strike}` : root,
    price: pxEff?.price, atr: pxEff?.atr, atrPct: pxEff?.atrPct, atrSource: pxEff?.derived ? "derived" : "own",
    delta: deltaEff, mark: markEff, deltaSource,
    expiry: kind === "option" ? expiry : null,
    nlv, bookDeltaNotional: book?.deltaNotional ?? 0,
    // Two legs, each tested on its own; null when the book is not loaded, zero when it is and
    // holds nothing in the name.
    underlyingShares: held ? held.shares : (book?.available ? 0 : null),
    underlyingOptions: held ? held.options : (book?.available ? 0 : null),
    underlyingUnpriced: held?.unpriced ?? 0,
    exempt: Array.isArray(exempt) ? exempt : SINGLE_NAME_EXEMPT,
    // The lookup's macro list feeds the expiry check; a calendar handed in by the parent is the
    // fallback, and neither being present reads as "not checked", never as "none".
    catalysts: cat?.ok && Array.isArray(cat.macro) ? cat.macro : calendar, indicative: !!greek?.indicative, asOf: greek?.asOf ?? null,
    entered: Number(qty) > 0 ? Number(qty) : null,
    hold: holdArg, fx,
    // The factor: typed if typed, else the table's, else 1. A missing ETF ATR falls back to the
    // underlying's × |factor| and is labelled derived. The bucket follows the hold intent.
    ...(kind === "stock" ? (() => {
      const lv = leverageFor(root);
      const factor = Number(levIn) !== 0 && Number.isFinite(Number(levIn)) && levIn !== "" ? Number(levIn) : lv.factor;
      return { leverage: factor, underlying: lv.underlying, reset: lv.reset, underlyingPrice: under?.price ?? null, name: px?.name ?? null,
               bucket: holdBeyond ? "position" : null, holdBeyond,
               positionBookUsd: book?.buckets?.positionUsd ?? null, swingUsedUsd: book?.buckets?.swingUsd ?? null };
    })() : {}),
  }), [ready, kind, right, root, expiry, strike, px, pxEff, greek, nlv, book, calendar, qty, cat, deltaEff, markEff, deltaSource, held, exempt, futRes, levIn, under, holdBeyond, holdArg, fx]);

  // ── EXPOSURE, CORRELATION-AWARE (lib/holdTypes.js) ──────────────────────────
  // The book's exposure per UNDERLYING (a leveraged ETF summed under what it tracks, at ρ 1.0),
  // with this trade added at the size the panel is reporting — the entered one if typed. ρ is
  // daily returns over 120 sessions, kept in this browser and recomputed weekly.
  const candKey = kind === "future" ? (fut?.parent || root) : exposureRootOf(root);
  // The sizer's delta is in dollars already (lib/sizer.js `fx`), for every currency.
  const candUsd = result?.ok ? Math.abs((result.entered != null ? result.enteredDelta : result.deltaAdded) || 0) : 0;
  const exposures = useMemo(() => {
    if (!result?.ok || !candKey) return null;
    const m = {};
    for (const [r, u] of Object.entries(book?.byUnderlying || {})) { const k = exposureRootOf(r); m[k] = (m[k] || 0) + Math.abs(u.deltaNotional || 0); }
    m[candKey] = (m[candKey] || 0) + candUsd;
    return m;
  }, [book, result, candKey, candUsd]);
  const corrSyms = useMemo(() => (exposures ? Object.entries(exposures).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).slice(0, 40).map(([k]) => k).sort() : []), [exposures]);
  // The table kept in this browser, if it is under a week old and covers every name; else fetched.
  const corrKey = corrSyms.join(",");
  const [mountedAt] = useState(() => Date.now());
  const cachedCorr = useMemo(() => {
    if (!corrKey) return null;
    let c = null;
    try { c = JSON.parse(localStorage.getItem("dvcap_corr_v1") || "null"); } catch { c = null; }
    const fresh = c?.at && (mountedAt - Date.parse(c.at)) / 86400000 < hs.corrMaxAgeDays;
    return fresh && corrKey.split(",").every(x => c.syms?.includes(x)) ? c : null;
  }, [corrKey, hs.corrMaxAgeDays, mountedAt]);
  useEffect(() => {
    if (!corrKey || cachedCorr) return;
    let cancelled = false;
    fetch(`/api/atr?history=1&range=1y&tickers=${encodeURIComponent(corrKey)}`)
      .then(r => (r.ok ? r.json() : null))
      .then(j => {
        if (cancelled || !j?.symbols) return;
        const closes = Object.fromEntries(Object.entries(j.symbols).filter(([, v]) => v?.status === "ok").map(([k, v]) => [k, v.closes]));
        const next = { at: new Date().toISOString(), syms: corrKey.split(","), table: correlationTable(closes, hs.corrSessions) };
        try { localStorage.setItem("dvcap_corr_v1", JSON.stringify(next)); } catch { /* private window */ }
        setCorr(next);
      }).catch(() => {});
    return () => { cancelled = true; };
  }, [corrKey, cachedCorr, hs.corrSessions]);
  const corrUsed = cachedCorr || (corr && corrKey.split(",").every(x => corr.syms?.includes(x)) ? corr : null);
  const strip = useMemo(() => (exposures && corrUsed ? exposureStrip(effectiveExposure(candKey, exposures, corrUsed.table, hs), nlv, hs) : null), [exposures, corrUsed, candKey, hs, nlv]);

  // "4 of 11 option entries were MISMATCH" — the monthly line the window exists for — and
  // "3 of 11 exceeded the single-name cap on delta-notional", the line the cap exists for.
  const review = useMemo(() => mismatchReview(runs), [runs]);
  const capRv = useMemo(() => capReview(runs), [runs]);
  const futRv = useMemo(() => futuresReview(recon), [recon]);
  const levRv = useMemo(() => leveragedReview(runs, holds), [runs, holds]);

  const record = async () => {
    const run = sizerRun(result, { window: cat?.ok ? cat.log : null, future: kind === "future" && futRes?.ok ? futRes : null });
    if (!run) return;
    const next = [...runs, run];
    setRuns(next);
    try {
      await fetch("/api/flex-sync?sizer=1", {
        method: "POST", credentials: "include",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ run }),
      });
    } catch (_) { /* the panel still shows it; only the record is lost */ }
  };

  const money = (v) => v == null ? "—" : (v < 0 ? "−$" : "$") + Math.abs(Math.round(v)).toLocaleString("en-US");

  return (
    <Card>
      {head && <div style={{ marginBottom: 12, paddingBottom: 11, borderBottom: "1px solid " + C.bdr }}>{head}</div>}
      <div style={{ display: "flex", alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
        <SLabel>Position sizer</SLabel>
        <span style={{ fontSize: 11.5, color: C.muted }}>sized by hold type — Trade: a stop-out costs 1R · Long hold: the bad case costs the drawdown budget · Event: the typical gap costs 1R</span>
        <span style={{ marginLeft: "auto", fontSize: 11, color: C.lbl, fontWeight: 700 }}>NLV {money(nlv)}<NlvOf asOf={nlvAsOf} /></span>
      </div>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "flex-end", marginTop: 8 }}>
        <SzFld label="Ticker"><input value={tkr} onChange={e => setTkr(e.target.value)} onKeyDown={e => { if (e.key === "Enter" && ready && !busy) look(); }}
          style={{ ...SZ_IN, textTransform: "uppercase" }} placeholder="QQQ" /></SzFld>
        <SzFld label="Type">
          <select value={kind} onChange={e => setKind(e.target.value)} style={SZ_IN}>
            <option value="stock">Stock</option><option value="option">Option</option><option value="future">Future</option>
          </select>
        </SzFld>
        <SzFld label="Hold type">
          <select value={holdType} onChange={e => setHoldType(e.target.value)} style={SZ_IN}>
            {HOLD_TYPES.map(t => <option key={t} value={t}>{HOLD_LABEL[t]}</option>)}
          </select>
        </SzFld>
        {holdType === "trade" && <SzFld label={kind === "option" ? "Entry (underlying)" : "Entry"}><input value={entryIn} inputMode="decimal" onChange={e => setEntryIn(e.target.value)} style={{ ...SZ_IN, minWidth: 70 }} placeholder={pxEff?.price != null ? String(+pxEff.price.toFixed(2)) : "price"} /></SzFld>}
        {holdType === "trade" && <SzFld label="Stop"><input value={stopIn} inputMode="decimal" onChange={e => setStopIn(e.target.value)} style={{ ...SZ_IN, minWidth: 70 }} placeholder="—" title="Blank uses the ATR multiple" /></SzFld>}
        {holdType === "trade" && !stopIn && <SzFld label="or ATR ×"><input value={atrMultIn} inputMode="decimal" onChange={e => setAtrMultIn(e.target.value)} style={{ ...SZ_IN, minWidth: 50, width: 60 }} placeholder={String(hs.atrMult)} /></SzFld>}
        {holdType === "long" && <SzFld label="Bad-case drawdown %"><input value={ddIn} inputMode="decimal" onChange={e => setDdIn(e.target.value)} style={{ ...SZ_IN, minWidth: 60, width: 70 }} placeholder={String(ddDefault.pct)} title={`Default ${ddDefault.pct}%: ${ddDefault.highBeta ? "high-beta" : "not high-beta"} (${ddDefault.why})`} /></SzFld>}
        {holdType === "event" && <SzFld label="Event gap %"><input value={gapIn} inputMode="decimal" onChange={e => setGapIn(e.target.value)} style={{ ...SZ_IN, minWidth: 60, width: 70 }} placeholder={react?.avgAbsPct != null ? String(react.avgAbsPct) : "—"} title="Default: the average absolute move of the last four earnings reactions" /></SzFld>}
        {kind === "option" && <SzFld label="Right">
          <select value={right} onChange={e => { setRight(e.target.value); setGreek(null); }} style={SZ_IN}>
            <option value="C">Call</option><option value="P">Put</option>
          </select>
        </SzFld>}
        {kind === "option" && <SzFld label="Strike"><input value={strike} inputMode="decimal" onChange={e => setStrike(e.target.value)} style={SZ_IN} placeholder="730" /></SzFld>}
        {/* A REAL DATE INPUT. It was a free-text box wanting an exact YYYY-MM-DD — the same format
            `ready` tests for with a regex — so every other spelling of the date silently left the
            button disabled with nothing on screen saying why. Every other date in this console is
            a picker; this one had no reason not to be. */}
        {kind === "option" && <SzFld label="Expiry"><input type="date" value={expiry} onChange={e => setExpiry(e.target.value)} style={SZ_IN} /></SzFld>}
        {/* THE MONTH, CHOSEN OR AT LEAST PRINTED. Which month is sized changes the notional, the cap
            and the carry — Dec was $3.16 under Nov on 22 Sep. Defaults to the front; never silent. */}
        {kind === "future" && fut?.ok && (fut.months || []).length > 0 && (
          <SzFld label="Contract month">
            <select value={monthCode} onChange={e => setMonthCode(e.target.value)} style={SZ_IN}>
              {fut.months.map(m => (
                <option key={m.code} value={m.code} disabled={(m.days ?? 0) < 1}>
                  {m.label} ({m.code}){m.price != null ? ` · ${m.price.toFixed(2)}` : ""} · stops {m.lastTrade}{(m.days ?? 0) < 1 ? " · last day" : ` · ${m.days}d`}
                </option>
              ))}
            </select>
          </SzFld>
        )}
        {kind === "future" && fut && !fut.ok && (
          <SzFld label="Multiplier (unknown family)"><input value={multIn} inputMode="decimal" onChange={e => setMultIn(e.target.value)}
            style={{ ...SZ_IN, minWidth: 90 }} placeholder="e.g. 1000" title="Units of the underlying per contract. The table does not know this family and the sizer will not assume 1." /></SzFld>
        )}
        {/* OPTIONAL. The feed's mark wins when it has one; this is for the contract it does not
            carry, and a delta modelled from it is labelled as such. */}
        {kind === "option" && <SzFld label="Mark (if no feed)"><input value={markIn} inputMode="decimal" onChange={e => setMarkIn(e.target.value)}
          style={{ ...SZ_IN, minWidth: 74 }} placeholder="—" title="The option's price, for when the feed has no row — a delta is modelled from it" /></SzFld>}
        {/* LABEL, NOT CHILDREN. ui.jsx's Btn renders `{label}` and never touches `children`, so
            this shipped as an unlabelled, colourless pill — a button nobody could see, on the one
            control that makes the panel do anything. scripts/check-required-props.mjs now fails the
            build on a component given children it cannot render. */}
        <Btn onClick={look} disabled={!ready || busy} color={C.onFill} bgColor={C.blue} label={busy ? "…" : "Size it"} />
      </div>
      {/* A DISABLED BUTTON IS NOT AN EXPLANATION. `ready` wants a ticker, and for an option a
          positive strike and a real date — three conditions behind one greyed-out control, with
          nothing on screen naming the one that is missing. */}
      {!ready && (
        <div style={{ fontSize: 11.5, color: C.lbl, marginTop: 5 }}>
          Needs {[!root ? "a ticker" : null,
                  kind === "option" && !(Number(strike) > 0) ? "a strike" : null,
                  kind === "option" && !/^\d{4}-\d{2}-\d{2}$/.test(expiry) ? "an expiry date" : null]
                 .filter(Boolean).join(" · ")}.
        </div>
      )}
      {/* WHICH INSTRUMENT. Before the lookup, the map of tickers people type meaning something
          else; after it, the name the feed actually resolved. Both, because the second is only as
          good as the feed's metadata and the first is only as good as the map. */}
      {tickerHint(root) && (
        <div style={{ fontSize: 11.5, color: C.amber, marginTop: 5, lineHeight: 1.5 }}>⚠ {tickerHint(root).text}</div>
      )}
      {px?.name && (
        <div style={{ fontSize: 11.5, color: C.mid, marginTop: 4 }}>
          <span style={{ fontSize: 10.5, fontWeight: 800, color: C.lbl, textTransform: "uppercase", letterSpacing: 0.4 }}>Resolves to </span>
          {resolvedLabel(px)}
        </div>
      )}
      {kind === "future" && fut?.ok && month && (
        <div style={{ fontSize: 11.5, color: C.text, marginTop: 5, fontWeight: 700 }}>
          {fut.family} · sizing <b>{month.label} ({month.code})</b> · stops {month.lastTrade} · {month.days}d
          <span style={{ color: C.lbl, fontWeight: 500 }}> · {fut.label} · {fut.multiplier?.toLocaleString("en-US")} {fut.unit} per contract{fut.micro ? ` · micro ${fut.micro.family} ${fut.micro.multiplier?.toLocaleString("en-US")}` : ""}{fut.note ? ` · ${fut.note}` : ""}</span>
        </div>
      )}
      {/* THE FACTOR, STATED, WITH THE CONTROLS THAT CHANGE IT: a typed factor for a name the table
          does not know (or reads as leveraged), and the hold intent that moves a swing trade into
          the position book. */}
      {kind === "stock" && result?.leverage && (result.leverage.leveraged || result.leverage.looksLeveraged || levIn !== "") && (
        <div style={{ fontSize: 11.5, color: C.mid, marginTop: 5, display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <b style={{ color: result.leverage.leveraged ? C.amber : C.mid }}>
            {root} · leverage {result.leverage.factor > 0 ? "" : "−"}{Math.abs(result.leverage.factor)}×{result.leverage.underlying ? ` ${result.leverage.underlying}` : ""}{result.leverage.reset === "daily" ? " (daily reset)" : ""}
          </b>
          <label style={{ display: "inline-flex", gap: 5, alignItems: "center", fontSize: 11, color: C.lbl }}>factor
            <input value={levIn} inputMode="decimal" onChange={e => setLevIn(e.target.value)} placeholder={String(lvHere?.factor ?? 1)}
              style={{ ...SZ_IN, minWidth: 54, width: 60, padding: "2px 6px", fontSize: 12 }} title="Signed daily factor: 3 for TQQQ, −3 for SQQQ. Blank uses the table." /></label>
          <label style={{ display: "inline-flex", gap: 5, alignItems: "center", fontSize: 11, color: C.lbl }}>
            <input type="checkbox" checked={holdBeyond} onChange={e => setHoldBeyond(e.target.checked)} /> hold &gt; {SWING.maxSessions} sessions (position book)
          </label>
          {pxEff?.derived && <span style={{ color: C.amber }}>ATR derived from {under?.symbol} × {Math.abs(result.leverage.factor)}</span>}
        </div>
      )}
      {px?.atr != null && (
        <div style={{ fontSize: 11.5, color: C.muted, marginTop: 5 }}>
          ATR(14){kind === "future" ? " realised" : ""} {px.atr.toFixed(2)}{px.atrPct != null ? ` (${px.atrPct.toFixed(2)}%)` : ""}{kind === "future" && px.atr != null && futRes?.ok ? ` · $${Math.round(px.atr * (futRes.chosen.multiplier || 0)).toLocaleString("en-US")} per ${futRes.chosen.symbol?.split(" ")[0]} contract` : ""}
          {px.price != null ? ` · ${root} ${px.price.toFixed(2)}` : ""}
          {greek?.delta != null ? ` · ${strike}${right === "P" ? "P" : "C"} δ ${greek.delta.toFixed(2)} (live) · mark ${Number(greek.mark).toFixed(2)}`
            : modelled ? ` · ${strike}${right === "P" ? "P" : "C"} δ ${modelled.delta.toFixed(2)} (modelled, IV ${(modelled.sigma * 100).toFixed(0)}%) · mark ${Number(markEff).toFixed(2)}${greek?.mark != null ? "" : " typed"}` : ""}
          {result?.dte != null ? ` · ${result.dte} DTE` : ""}
        </div>
      )}
      {note && <div style={{ fontSize: 11.5, color: C.amber, marginTop: 4 }}>⚠ {note}</div>}
      {result && result.ok === false && result.why && <div style={{ fontSize: 11.5, color: C.amber, marginTop: 4 }}>⚠ {result.why}</div>}

      {(review.n > 0 || capRv.n > 0 || futRv.n > 0 || levRv.n > 0) && (
        <div style={{ marginTop: 7, paddingTop: 7, borderTop: "1px solid " + C.bdr, fontSize: 11.5, color: C.muted, lineHeight: 1.55 }}>
          <b style={{ fontSize: 10.5, color: C.lbl, textTransform: "uppercase", letterSpacing: 0.4 }}>Monthly review </b>
          {capRv.n > 0 && <div style={{ color: capRv.past > 0 ? C.amber : C.muted }}>{capRv.note}</div>}
          {futRv.n > 0 && <div style={{ color: futRv.exceeded > 0 ? C.amber : C.muted }}>{futRv.note}</div>}
          {levRv.n > 0 && <div style={{ color: levRv.exceeded > 0 ? C.amber : C.muted }}>{levRv.note}</div>}
          {review.n > 0 && <div style={{ color: review.mismatch > 0 ? C.amber : C.muted }}>{review.note}</div>}
          {review.n > 0 && <div style={{ fontSize: 11, color: C.lbl }}>{review.outcome}</div>}
        </div>
      )}
      {recon.n > 0 && (
        <div style={{ marginTop: 7, paddingTop: 7, borderTop: "1px solid " + C.bdr, fontSize: 11.5,
                      color: recon.exceeded > 0 ? C.amber : C.muted, lineHeight: 1.55 }}>
          <b style={{ fontSize: 10.5, color: C.lbl, textTransform: "uppercase", letterSpacing: 0.4 }}>Intended vs actual </b>
          {recon.note}
          {recon.meanRatio != null && <span> · mean {recon.meanRatio}×</span>}
          {recon.notTaken > 0 && <span style={{ color: C.green }}> · {recon.notTaken} sized and not taken</span>}
          {recon.worst && recon.worst.ratio > 1.05 && (
            <div style={{ color: C.red, fontWeight: 700 }}>
              worst {recon.worst.symbol}: {recon.worst.intended} intended, {recon.worst.actual} taken ({recon.worst.ratio}×)
            </div>
          )}
        </div>
      )}

      {result?.ok && (
        <div style={{ marginTop: 9 }}>
          {result.zeroDte && (
            <div style={{ fontSize: 11.5, fontWeight: 800, color: C.amber, marginBottom: 4 }}>
              ⚡ 0DTE rule set active — premium governs, the ATR test is not used
            </div>
          )}
          {/* BOTH TESTS, ALWAYS, AND WHICH ONE BINDS. For volatile single names the concentration
              cap usually wins; for options they often agree. Hiding the losing one removes the
              only part of this that teaches anything. */}
          {/* A FUTURE THAT FLOORED TO ZERO SHOWS BOTH CONTRACTS. "CL: below one contract" is the
              answer for CL and not the end of the question; the micro's two tests sit beside it. */}
          {result.kind === "future" && futRes?.microUsed && (
            <div style={{ fontSize: 11.5, color: C.mid, marginBottom: 4, lineHeight: 1.6 }}>
              <div style={{ display: "grid", gridTemplateColumns: "150px 1fr 1fr", gap: 6, fontSize: 11 }}>
                <span />
                <b style={{ color: C.lbl }}>{futRes.family} ({futRes.multiplier?.toLocaleString("en-US")} {futRes.unit})</b>
                <b style={{ color: C.text }}>{futRes.micro.symbol?.split(" ")[0]} ({futRes.micro.multiplier?.toLocaleString("en-US")} {futRes.unit})</b>
                {futRes.main.tests.map((t, i) => (
                  <Fragment key={i}>
                    <span style={{ color: C.muted }}>{t.name}</span>
                    <span style={{ color: C.muted }}>{t.size ?? "—"} <span style={{ color: C.lbl }}>({t.detail})</span></span>
                    <span style={{ color: futRes.micro.tests[i]?.binds ? C.text : C.muted, fontWeight: futRes.micro.tests[i]?.binds ? 800 : 500 }}>
                      {futRes.micro.tests[i]?.binds ? "→ " : ""}{futRes.micro.tests[i]?.size ?? "—"} <span style={{ color: C.lbl, fontWeight: 500 }}>({futRes.micro.tests[i]?.detail})</span></span>
                  </Fragment>
                ))}
                <span />
                <b style={{ color: C.amber }}>below one contract</b>
                <b style={{ color: C.green }}>{futRes.micro.size} {futRes.micro.symbol?.split(" ")[0]} · {money(futRes.notional)}{nlv > 0 ? ` (${((futRes.notional / nlv) * 100).toFixed(1)}% NLV)` : ""}</b>
              </div>
            </div>
          )}
          {/* ── THE HOLD TYPE: its suggestion in bold, the other two muted beneath, so a mismatch shows. */}
          {result.hold && (() => {
            const ht = result.hold.tests, t = result.hold.type, unitWord = result.kind === "stock" ? "shares" : "contracts";
            const lev = kind === "stock" ? leveragedLongHoldNote(root, t) : null;
            return (
              <div style={{ fontSize: 12, color: C.mid, marginBottom: 6, paddingBottom: 6, borderBottom: "1px solid " + C.bdr, lineHeight: 1.55 }}>
                <div><span style={{ fontSize: 10.5, fontWeight: 800, color: C.lbl, textTransform: "uppercase", letterSpacing: 0.4 }}>As {anA(HOLD_LABEL[t])} </span>
                  <b style={{ fontSize: 14, color: C.text }}>{ht[t].size == null ? "—" : `${ht[t].size.toLocaleString("en-US")} ${unitWord}`}</b>
                  <span style={{ color: C.lbl }}> · {ht[t].detail}</span></div>
                <div style={{ color: C.muted }}>{otherTypesLine(ht, t, unitWord)}</div>
                {t === "event" && react?.reactions?.length > 0 && <div style={{ color: C.lbl }}>Last {react.reactions.length} earnings moves: {react.reactions.map(r => `${r.movePct > 0 ? "+" : ""}${r.movePct}% (${r.date})`).join(" · ")} · average {react.avgAbsPct}%{gapIn ? " · you typed your own" : ""}</div>}
                {lev && <div style={{ color: C.amber }}>ⓘ {lev}</div>}
                <div style={{ color: C.lbl, fontSize: 11 }}>Uses: 1R {money(hs.oneR)} (trading sleeve) · drawdown budget {hs.ddBudgetPct}% of the family book {hs.familyBook ? money(hs.familyBook) : "(not set)"} · caps on this account's NLV {money(nlv)}{fx !== 1 ? ` · ${ccy} at ${fx.toFixed(4)} USD` : ""}. The suggestion below is the smaller of this test and the caps.</div>
              </div>
            );
          })()}
          {!(result.kind === "future" && futRes?.microUsed) && result.tests.map((t, i) => (
            <div key={i} style={{ display: "flex", gap: 8, alignItems: "baseline", fontSize: 12,
                                  color: t.binds ? C.text : C.muted, fontWeight: t.binds ? 800 : 600 }}>
              <span style={{ minWidth: 190 }}>{t.binds ? "→ " : "   "}{t.name}{t.exempt ? " · exempt" : ""}</span>
              <b style={{ fontVariantNumeric: "tabular-nums" }}>{t.size == null ? "—" : `${t.size}`}</b>
              <span style={{ fontSize: 11, color: C.lbl }}>{t.detail}</span>
            </div>
          ))}
          <div style={{ borderTop: "1px solid " + C.bdr, marginTop: 5, paddingTop: 5,
                        display: "flex", gap: 10, alignItems: "baseline", flexWrap: "wrap" }}>
            {/* SUGGESTED, NOT MAXIMUM. It is the output of a rule the operator set, not a limit
                imposed on them — and this panel used to strike it through and print ⛔ EXCEEDS
                CEILING past 1.5× NLV, refusing to answer its one question at the moment the answer
                was most worth arguing with. Every constraint renders as a fact with its numbers
                attached and takes no action. */}
            <span style={{ fontSize: 11, fontWeight: 800, color: C.lbl, textTransform: "uppercase", letterSpacing: 0.4 }}>→ Suggested</span>
            <b style={{ fontSize: 22, color: result.belowOne ? C.amber : C.green }}>
              {result.size}{result.kind === "option" ? " contracts" : result.kind === "future" ? ` ${result.symbol?.split(" ")[0] || ""} contract${result.size === 1 ? "" : "s"}` : " shares"}
            </b>
            {result.premium != null && <span style={{ fontSize: 12, color: C.muted }}>{money(result.premium)} {result.kind === "option" ? "premium" : "notional"}{result.kind === "option" && nlv > 0 ? ` (${((result.premium / nlv) * 100).toFixed(1)}% NLV)` : ""}</span>}
            {/* WHAT THE SUGGESTION CONTROLS, beside what it costs — the line that translates
                premium into exposure, with the share equivalent. */}
            {result.kind === "option" && result.deltaAdded != null && (
              <span style={{ fontSize: 12, color: C.muted }}>· delta-notional <b style={{ color: C.text }}>{money(result.deltaAdded)}</b>{nlv > 0 ? ` (${((Math.abs(result.deltaAdded) / nlv) * 100).toFixed(1)}% NLV)` : ""}{result.singleName?.addedShareEquivalent != null ? ` ≈ ${Math.abs(result.singleName.addedShareEquivalent).toLocaleString("en-US")} ${root} shares` : ""}</span>
            )}
            {result.indicative && <span style={{ fontSize: 11, fontWeight: 800, color: C.amber }}>INDICATIVE</span>}
            <span style={{ marginLeft: "auto" }}>
              <Btn onClick={record} color={C.mid} bgColor={C.bg} label="Record run" />
            </span>
          </div>
          {/* ── WHAT YOU ENTERED, AGAINST WHAT THE RULE SAID ─────────────────────
              The single most useful line here: it names the gap without arguing about it. The
              field is free — anything can be typed in it and nothing downstream changes behaviour,
              only what is reported. */}
          <div style={{ display: "flex", gap: 9, alignItems: "baseline", flexWrap: "wrap", marginTop: 6 }}>
            <span style={{ fontSize: 11, color: C.lbl, fontWeight: 700 }}>You entered</span>
            <input value={qty} inputMode="numeric" onChange={e => setQty(e.target.value)}
              style={{ ...SZ_IN, minWidth: 74 }} placeholder="—" />
            {result.enteredMultiple != null && (
              <b style={{ fontSize: 12.5, color: result.enteredMultiple > 1.05 ? C.amber : result.enteredMultiple < 0.95 ? C.mid : C.green }}>
                {result.enteredMultiple > 1.05 ? "⚠ " : ""}{result.enteredMultiple}× suggested
              </b>
            )}
            {result.enteredPremium != null && <span style={{ fontSize: 11.5, color: C.muted }}>{money(result.enteredPremium)} {result.kind === "option" ? "premium" : "notional"}</span>}
          </div>

          {/* ── COST IS NOT EXPOSURE. What the shares cost, what they control, and in shares of the
              underlying — the line the 291-share TQQQ suggestion never printed. For an inverse
              product, what size brings the book to target: the question a hedge is for. */}
          {result.kind === "stock" && result.leverage?.leveraged && (
            <div style={{ fontSize: 11.5, color: C.mid, marginTop: 6, lineHeight: 1.6 }}>
              <div>cost <b>{money(result.leverage.cost)}</b> · delta-notional <b style={{ color: result.leverage.factor < 0 ? C.purple : C.text }}>{money(result.leverage.deltaNotional)}</b>
                {nlv > 0 && result.leverage.deltaNotional != null ? <span style={{ color: C.lbl }}> ({((result.leverage.deltaNotional / nlv) * 100).toFixed(1)}% NLV)</span> : null}
                {result.leverage.underlyingShares != null ? <span style={{ color: C.lbl }}> ≈ {Math.abs(result.leverage.underlyingShares).toLocaleString("en-US")} {result.leverage.underlying} shares of delta{result.leverage.factor < 0 ? " (short)" : ""}</span> : null}
              </div>
              {result.leverage.hedgeToTarget && (
                <div style={{ color: C.text }}>to bring book delta from <b>{result.leverage.hedgeToTarget.fromX}×</b> to <b>{result.leverage.hedgeToTarget.toX}×</b>: {money(result.leverage.hedgeToTarget.usd)} of {root} (~{result.leverage.hedgeToTarget.shares.toLocaleString("en-US")} shares)
                  <span style={{ color: C.lbl }}> — info only</span></div>
              )}
            </div>
          )}

          {/* ── ONE UNDERLYING, TWO LEGS ─────────────────────────────────────────
              The premium line says what this costs. These say what it CONTROLS, per leg — the
              shares held in the root, and the options with this trade added — each against the
              single-name cap on its own, because the two are held for different reasons and answer
              a drawdown in opposite ways. A combined figure is shown with no threshold. An exempt
              index ETF is computed and shown, never flagged. Amber is the ceiling; the size stands. */}
          {result.singleName && (result.singleName.shares.total != null || result.singleName.options.total != null) && (() => {
            const sn = result.singleName;
            const prem = result.book.follows === "entered" ? result.enteredPremium : result.premium;
            const premCap = nlv * SIZER_LIMITS.optionPremiumPct / 100;
            const n = result.book.follows === "entered" ? result.entered : result.size;
            const legLine = (label, leg, isTraded) => leg.total == null ? null : (
              <div key={label}>
                <span style={{ display: "inline-block", minWidth: 62 }}>{label}</span>
                <b style={{ color: leg.past ? C.amber : C.text }}>{money(leg.total)}</b>
                <span style={{ color: C.lbl }}> ({leg.pct}% NLV){leg.over && !sn.exempt ? ` / ${money(sn.cap)} cap` : ""}</span>
                <span style={{ color: leg.past ? C.amber : sn.exempt && leg.over ? C.lbl : C.green, fontWeight: 800 }}>
                  {leg.past ? " ⚠ above single-name cap" : sn.exempt && leg.over ? " · exempt, not flagged" : " ✓"}</span>
                {isTraded && leg.held ? <span style={{ color: C.lbl }}> · {money(leg.held)} of it already held</span> : null}
              </div>
            );
            return (
              <div style={{ fontSize: 11.5, color: C.mid, marginTop: 6, lineHeight: 1.6 }}>
                <div style={{ fontSize: 10.5, fontWeight: 800, color: C.lbl, textTransform: "uppercase", letterSpacing: 0.4 }}>
                  {root} exposure · single-name cap {sn.capPct}%
                  {sn.exempt && <span style={{ marginLeft: 6, color: C.blue, background: C.blBg, border: "1px solid " + C.blue, borderRadius: 4, padding: "0 5px" }}>index ETF · exempt</span>}
                </div>
                {result.kind === "option" && prem != null && (
                  <div><span style={{ display: "inline-block", minWidth: 62 }}>premium</span><b>{money(prem)}</b>
                    <span style={{ color: C.lbl }}> / {money(premCap)}</span>
                    <span style={{ color: prem <= premCap ? C.green : C.amber, fontWeight: 800 }}>{prem <= premCap ? " ✓" : " ⚠ above premium cap"}</span>
                  </div>
                )}
                {legLine("options", sn.options, result.kind === "option")}
                {result.kind === "option" && (
                  <div style={{ color: C.lbl }}>
                    └ {n} × {Math.abs(result.delta ?? 0).toFixed(2)} delta ≈ {Math.abs(sn.addedShareEquivalent ?? 0).toLocaleString("en-US")} shares
                    {" · delta "}{sn.deltaSource || "unknown"}
                  </div>
                )}
                {legLine("shares", sn.shares, result.kind !== "option")}
                {sn.combined != null && sn.shares.total != null && sn.options.total != null && sn.shares.total !== 0 && sn.options.total !== 0 && (
                  <div style={{ color: C.lbl }}><span style={{ display: "inline-block", minWidth: 62 }}>combined</span>{money(sn.combined)} ({sn.combinedPct}% NLV) · no threshold</div>
                )}
                {!sn.known && <div style={{ color: C.lbl }}>book not loaded — the held part of each leg is unknown</div>}
                {sn.unpriced > 0 && <div style={{ color: C.lbl }}>{sn.unpriced} line{sn.unpriced === 1 ? "" : "s"} in this name unpriced</div>}
              </div>
            );
          })()}

          {/* ── WHAT A SHARE HAS NO EQUIVALENT OF ─────────────────────────────────
              Term structure against the front month, the gap test at the size, and the roll — none
              with a threshold, none blocking. The roll line stands where the earnings lookup does
              for a single name: a future has an expiry, not a report. */}
          {result.kind === "future" && futRes?.ok && (
            <div style={{ fontSize: 11.5, color: C.mid, marginTop: 6, lineHeight: 1.6 }}>
              {futRes.term && (
                <div><span style={{ fontSize: 10.5, fontWeight: 800, color: C.lbl, textTransform: "uppercase", letterSpacing: 0.4, display: "inline-block", minWidth: 110 }}>Term structure</span>
                  {futRes.term.text}<span style={{ color: C.lbl }}> · {futRes.term.carry}</span></div>
              )}
              {!futRes.term && futRes.front && month && futRes.front.code === month.code && (
                <div><span style={{ fontSize: 10.5, fontWeight: 800, color: C.lbl, textTransform: "uppercase", letterSpacing: 0.4, display: "inline-block", minWidth: 110 }}>Term structure</span>
                  <span style={{ color: C.lbl }}>sizing the front month — pick a later one to see the spread and the carry</span></div>
              )}
              <div><span style={{ fontSize: 10.5, fontWeight: 800, color: C.lbl, textTransform: "uppercase", letterSpacing: 0.4, display: "inline-block", minWidth: 110 }}>Gap test</span>
                at {futRes.contracts} contract{futRes.contracts === 1 ? "" : "s"}: 5% day ±{money(futRes.gap.five.usd)}{futRes.gap.five.pctNlv != null ? ` (${futRes.gap.five.pctNlv}% NLV)` : ""} · 10% day ±{money(futRes.gap.ten.usd)}{futRes.gap.ten.pctNlv != null ? ` (${futRes.gap.ten.pctNlv}% NLV)` : ""}</div>
              {futRes.roll && (
                <div style={{ color: futRes.roll.amber ? C.amber : C.mid }}><span style={{ fontSize: 10.5, fontWeight: 800, color: C.lbl, textTransform: "uppercase", letterSpacing: 0.4, display: "inline-block", minWidth: 110 }}>Roll</span>
                  {futRes.roll.amber ? "⚠ " : ""}{futRes.roll.text}</div>
              )}
              {futRes.notes.map((n, i) => <div key={i} style={{ color: C.lbl }}>· {n}</div>)}
            </div>
          )}

          {/* ── EXPOSURE, CORRELATION-AWARE ── the name alone, its near-duplicate group, and the
              correlation-weighted cluster, each against its own guide. Never blocks. */}
          {strip && (
            <div style={{ fontSize: 11.5, color: C.mid, marginTop: 7, lineHeight: 1.55 }}>
              <div style={{ fontSize: 10.5, fontWeight: 800, color: C.lbl, textTransform: "uppercase", letterSpacing: 0.4 }}>Exposure{candKey !== root ? ` · attributed to ${candKey}` : ""}</div>
              {strip.bars.map(b => {
                const col = { green: C.green, amber: C.amber, red: C.red }[b.tone] || C.muted;
                return (
                  <div key={b.key} style={{ display: "grid", gridTemplateColumns: "minmax(140px, 1.3fr) 2fr auto", gap: 8, alignItems: "center", marginTop: 3 }}>
                    <span>{b.label}</span>
                    <div style={{ position: "relative", height: 8, background: C.inset, border: "1px solid " + C.bdr, borderRadius: 4 }}>
                      <div style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: `${Math.min(100, (b.pct / (b.cap * 1.5)) * 100)}%`, background: col, borderRadius: 4 }} />
                      <div title={b.guide} style={{ position: "absolute", left: `${100 / 1.5}%`, top: -3, bottom: -3, width: 2, background: C.text, opacity: 0.6 }} />
                    </div>
                    <span style={{ whiteSpace: "nowrap" }}><b style={{ color: col }}>{b.pct}%</b> <span style={{ color: C.lbl }}>{money(b.usd)} · vs {b.guide}</span></span>
                  </div>
                );
              })}
              {strip.warnings.map((w, i) => <div key={i} style={{ color: w.level === "cluster" ? C.amber : C.red, marginTop: 3 }}>⚠ {w.text}</div>)}
              <div style={{ color: C.lbl, fontSize: 11, marginTop: 2 }}>ρ: daily returns over {hs.corrSessions} sessions, computed {corrUsed?.at ? corrUsed.at.slice(0, 10) : "—"}, refreshed weekly · near-duplicate ρ ≥ {hs.nearDupRho} summed in full · cluster ρ ≥ {hs.clusterRho} counted at ρ × exposure · information only</div>
            </div>
          )}

          {/* THE BOOK CHECK, WHICH IS WHY THIS BELONGS ON THE PANEL. The calculator knows what is
              already held, so it answers "does this fit alongside it" — and it FOLLOWS THE ENTERED
              SIZE where there is one, because "what will I be holding if I do what I just typed" is
              the question actually being asked at that moment. */}
          {result.book.after != null && (
            <div style={{ fontSize: 11.5, color: C.mid, marginTop: 5, lineHeight: 1.6 }}>
              <div style={{ fontSize: 10.5, fontWeight: 800, color: C.lbl, textTransform: "uppercase", letterSpacing: 0.4 }}>Book delta-notional</div>
              <div>now <b>{result.book.before}×</b> NLV<NlvOf asOf={nlvAsOf} /> → after{" "}
                <b style={{ color: result.pastCeiling ? C.red : result.pastTarget ? C.amber : C.green }}>{result.book.after}×</b>
                <span style={{ color: C.lbl }}> · target {result.book.target}× · ceiling {result.book.ceiling}×</span>
                {result.book.follows === "entered" && result.book.atSuggested != null
                  ? <span style={{ color: C.lbl }}> · {result.book.atSuggested}× at the suggested size</span> : null}
              </div>
              {result.deltaAdded != null && <div style={{ color: C.lbl }}>Adds {money(result.book.follows === "entered" ? result.enteredDelta : result.deltaAdded)} delta-notional</div>}
              {/* ── TWO BUDGETS AGAINST THE ONE CEILING ──
                  The position book to 1.2×, the swing bucket to 0.3×, reserved. A position book
                  over its limit shows the swing room negative and says so; a compliant one prints
                  the room in every wrapper the account trades. */}
              {result.bucket?.room && (
                <div style={{ marginTop: 4, paddingTop: 4, borderTop: "1px solid " + C.bdr }}>
                  <div style={{ fontSize: 10.5, fontWeight: 800, color: C.lbl, textTransform: "uppercase", letterSpacing: 0.4 }}>
                    this trade · {result.bucket.used} bucket{result.bucket.used !== result.bucket.byDefault ? ` (default ${result.bucket.byDefault})` : ""}
                  </div>
                  <div>position book <b style={{ color: result.bucket.room.positionOverUsd > 0 ? C.amber : C.green }}>{result.bucket.room.positionX}× NLV</b><NlvOf asOf={nlvAsOf} />
                    <span style={{ color: C.lbl }}> · limit {result.bucket.room.positionLimit}×</span>
                    {result.bucket.room.positionOverUsd > 0 ? <b style={{ color: C.amber }}> ⚠ over by {money(result.bucket.room.positionOverUsd)}</b> : <b style={{ color: C.green }}> ✓</b>}</div>
                  <div>swing room <b style={{ color: result.bucket.room.negative ? C.amber : C.green }}>{result.bucket.room.negative ? "−" : ""}{money(Math.abs(result.bucket.room.roomUsd))}</b>
                    <span style={{ color: C.lbl }}> ({result.bucket.room.swingLimit}× = {money(result.bucket.room.reservedUsd)} reserved{result.bucket.room.swingUsd > 0 ? `; ${money(result.bucket.room.swingUsd)} in use` : ""}{result.bucket.room.negative ? "; position book is using it" : ""})</span></div>
                  {result.bucket.room.negative && result.bucket.used === "swing" && (
                    <div style={{ color: C.amber }}>→ this trade cannot be sized into swing until the position book is ≤ {result.bucket.room.positionLimit}×</div>
                  )}
                  {!result.bucket.room.negative && roomInWrappers(result.bucket.room.roomUsd, { tqqq: root === "TQQQ" ? pxEff?.price : null, qqq: under?.symbol === "QQQ" ? under.price : null, mnq: mnqPx }).length > 0 && (
                    <div style={{ color: C.lbl }}>≈ {roomInWrappers(result.bucket.room.roomUsd, { tqqq: root === "TQQQ" ? pxEff?.price : null, qqq: under?.symbol === "QQQ" ? under.price : null, mnq: mnqPx })
                      .map(w => w.symbol === "TQQQ" ? `${money(w.usd)} TQQQ (~${w.units} sh)` : `${w.units} ${w.symbol} ${w.unit}`).join(" ≈ ")}</div>
                  )}
                </div>
              )}
            </div>
          )}
          {/* THE CATALYST WINDOW. What is scheduled inside the life of the contract, the name's
              own earnings against the expiry, and the read-across names — with the vendor's
              confirmed/estimated flag on every date and the fetch time when it is a day old. A
              classification (EVENT / TIGHT / MISMATCH / MACRO ONLY) with amber as its ceiling: it
              reports, and the size is whatever it was. Before the lookup answers, or with no
              lookup, the older one-line expiry check stands in. */}
          {result.kind === "future" ? null : cat ? <CatalystBlock cat={cat} kind={result.kind} expiry={expiry} />
            : result.kind === "option" && result.catalysts && (
            <div style={{ fontSize: 11.5, color: C.mid, marginTop: 5 }}>
              <span style={{ fontSize: 10.5, fontWeight: 800, color: C.lbl, textTransform: "uppercase", letterSpacing: 0.4 }}>Catalyst before {expiry} </span>
              {!result.catalysts.checked
                ? <span style={{ color: C.lbl }}>{busy ? "looking up the window…" : "not checked — no calendar loaded"}</span>
                : result.catalysts.none
                  ? <b style={{ color: C.amber }}>none scheduled</b>
                  : <b style={{ color: C.green }}>{result.catalysts.first || `${result.catalysts.n} scheduled`}</b>}
            </div>
          )}
          {/* A STATEMENT OF FACT, NOT A PERMISSION. The glyph was ⛔, which reads as a refusal on a
              panel that no longer refuses anything. */}
          {result.warnings.map((w, i) => <div key={i} style={{ fontSize: 11.5, color: C.amber, fontWeight: 700, marginTop: 3 }}>⚠ {w}</div>)}
          {result.notes.map((w, i) => <div key={i} style={{ fontSize: 11, color: C.lbl, marginTop: 2, lineHeight: 1.45 }}>· {w}</div>)}
        </div>
      )}
    </Card>
  );
}
// The catalyst window's display. `cat` is api/flex-sync ?catalyst=… — lib/catalystFeed.js's answer.
const CAT_COLOUR = { EVENT: C.green, TIGHT: C.amber, MISMATCH: C.amber, "MACRO ONLY": C.lbl, UNKNOWN: C.lbl };
const hoursOld = (iso) => { const t = Date.parse(iso || ""); return Number.isFinite(t) ? (Date.now() - t) / 3600000 : null; };
function CatalystBlock({ cat, kind, expiry }) {
  if (!cat?.ok) {
    return (
      <div style={{ fontSize: 11.5, color: C.mid, marginTop: 5 }}>
        <span style={{ fontSize: 10.5, fontWeight: 800, color: C.lbl, textTransform: "uppercase", letterSpacing: 0.4 }}>Catalyst window </span>
        <span style={{ color: C.amber }}>earnings date unavailable — check manually</span>
        {cat?.reason && <span style={{ color: C.lbl }}> · {cat.reason}</span>}
      </div>
    );
  }
  const age = hoursOld(cat.feed?.fetchedAt);
  const fetched = age != null && age > 24 ? ` · fetched ${dubaiEtStamp(cat.feed.fetchedAt)}` : "";
  const stale = cat.own?.stale ? " · feed error, last answer shown" : "";
  if (kind !== "option" || !cat.window) {
    // A stock: the next date only, no classification.
    return (
      <div style={{ fontSize: 11.5, color: C.mid, marginTop: 5, lineHeight: 1.55 }}>
        <span style={{ fontSize: 10.5, fontWeight: 800, color: C.lbl, textTransform: "uppercase", letterSpacing: 0.4 }}>Next earnings </span>
        <b style={{ color: cat.own?.ok ? C.text : C.lbl }}>{cat.summary}</b>
        <span style={{ color: C.lbl }}>{fetched}{stale}</span>
        {cat.lines.map((l, i) => <div key={i} style={{ color: C.muted }}>{l.text}</div>)}
      </div>
    );
  }
  const inside = cat.lines.filter(l => l.where === "inside");
  const after = cat.lines.filter(l => l.where === "after");
  const line = (l, i) => (
    <div key={i} style={{ display: "flex", gap: 8, color: l.kind === "earnings" ? C.text : l.kind === "read-across" ? C.mid : C.muted, fontWeight: l.kind === "earnings" ? 700 : 500 }}>
      <span style={{ minWidth: 46, fontVariantNumeric: "tabular-nums" }}>{new Date(l.date + "T00:00:00Z").toLocaleString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })}</span>
      <span>{l.title}{l.kind === "read-across" ? " (read-across)" : ""}
        {l.kind !== "macro" && l.status ? <span style={{ color: C.lbl, fontWeight: 500 }}> · {l.status}</span> : null}
        {l.kind === "earnings" && l.where === "after" && cat.gapDays != null ? <span style={{ color: C.amber, fontWeight: 700 }}> +{cat.gapDays} days</span> : null}
      </span>
    </div>
  );
  return (
    <div style={{ fontSize: 11.5, color: C.mid, marginTop: 5, lineHeight: 1.55 }}>
      <div>
        <span style={{ fontSize: 10.5, fontWeight: 800, color: C.lbl, textTransform: "uppercase", letterSpacing: 0.4 }}>Catalyst window · to {expiry} +14d </span>
        <b style={{ color: CAT_COLOUR[cat.class] || C.lbl }}>{cat.class}</b>
        <span style={{ color: C.lbl }}> — {cat.why}{fetched}{stale}</span>
      </div>
      <div style={{ fontSize: 10.5, fontWeight: 800, color: C.lbl, textTransform: "uppercase", letterSpacing: 0.4, marginTop: 3 }}>Inside</div>
      {inside.length ? inside.map(line) : <div style={{ color: C.lbl }}>nothing scheduled</div>}
      {after.length > 0 && <>
        <div style={{ fontSize: 10.5, fontWeight: 800, color: C.lbl, textTransform: "uppercase", letterSpacing: 0.4, marginTop: 3 }}>After expiry</div>
        {after.map(line)}
      </>}
      {cat.feed?.source && <div style={{ fontSize: 10.5, color: C.lbl }}>earnings dates: {cat.feed.source}{cat.readAcrossKeys?.length ? ` · read-across from ${cat.readAcrossKeys.join(", ")}` : ""}</div>}
    </div>
  );
}
const SzFld = ({ label, children }) => (
  <label style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: 10.5, fontWeight: 800, color: C.lbl, textTransform: "uppercase", letterSpacing: 0.4 }}>
    {label}{children}
  </label>
);
const SZ_IN = { background: "transparent", border: "1px solid " + C.bdr, borderRadius: 6,
                padding: "4px 7px", fontSize: 13, fontWeight: 700, color: C.text, minWidth: 96 };
// Greeks older than this are the prior close, not a live quote — the size is still computed and
// marked INDICATIVE rather than blanked, per the same rule the vintage work applies everywhere.
const STALE_MIN = 30;
const isStale = (asOf) => {
  const t = Date.parse(asOf || "");
  return !Number.isFinite(t) || (Date.now() - t) / 60000 > STALE_MIN;
};

// Risk coverage rides in this card as its second half (children): one answers "what am I
// carrying", the other "what does a stop-out cost", and the gap between them is the read. With no
// greeks book, coverage still gets a card of its own.
// ── FACTOR EXPOSURE — WHAT THE BOOK HAS ACTUALLY DONE ────────────────────────
// Read-only. The exposure tile above is what the deltas say the book carries; this is what its
// realised daily P&L says it did, against seven macro factors, over 20 and 60 sessions — and what
// an oil-shock day would cost with the lines tagged hedge set against the rest. The maths, and
// what it cannot see, are in lib/factorExposure.js.
const FACTOR_LOOKBACK_DAYS = 100;
const numOr = (v, d) => (Number.isFinite(+v) && +v > 0 ? +v : d);
// Narrow screens get the two windows stacked rather than side by side (390px phone: the 60-session
// columns were cut off). Read once and on resize; no CSS-in-JS media queries in this file.
function useNarrow(px = 560) {
  const q = typeof window !== "undefined" && window.matchMedia ? window.matchMedia(`(max-width: ${px}px)`) : null;
  const [narrow, setNarrow] = useState(!!q?.matches);
  useEffect(() => {
    if (!q) return undefined;
    const on = () => setNarrow(q.matches);
    q.addEventListener?.("change", on);
    return () => q.removeEventListener?.("change", on);
  }, []);   // eslint-disable-line
  return narrow;
}
// A line's name: the ticker, and for an option or spread the CONTRACT. "SLV" three times was a
// straddle and the two rows it split into; "INTC" with "no delta yet" was an INTC option row, not
// the shares.
const factorLabel = (r) => {
  if (isDerivativeRow(r)) {
    const c = legLabel(r.legs || [], { year: false });
    return `${underlyingOf(r) || r.symbol}${c ? " " + c : ""}`;
  }
  return r.symbol + (r.trade && r.trade.trim().toUpperCase() !== r.symbol.toUpperCase() ? ` · ${r.trade}` : "");
};
const R2_WEAK = 0.10;   // below this a loading is noise, and is drawn that way
function FactorPanel({ rows, toBase, nlv, baseCcy, today, nlvAsOf = null, positionsAsOf = null }) {
  const [mode, setMode] = useState("held");
  const narrow = useNarrow();
  const [open, setOpen] = useState(null);
  const [hist, setHist] = useState({ state: "idle", symbols: {}, key: "" });
  const since = new Date(Date.parse(today + "T00:00:00Z") - FACTOR_LOOKBACK_DAYS * 86400000).toISOString().slice(0, 10);
  // A line is any row held at some close inside the window: open now, or closed recently enough
  // that its days are still in the 60. Watching rows hold nothing.
  const specs = useMemo(() => rows.filter(r => (r.fills || []).length && (r.state === "OPEN" ||
      String(r.derived?.lastDate || "").slice(0, 10) >= since)).map(r => {
    const holdings = holdingsOf(r);
    const base = { id: r.id, label: factorLabel(r), open: r.state === "OPEN",
                   tag: tagOf(r), symbol: quoteSym(r), holdings, qtyNow: r.state === "OPEN" ? (holdings.at(-1)?.[1] ?? 0) : 0 };
    if (isHlPerp(r.symbol)) return { ...base, skip: "no daily history (Hyperliquid)" };
    const fx = toBase(1, r);
    if (fx == null) return { ...base, skip: `no ${r.currency} rate` };
    if (isDerivativeRow(r)) {
      const d = r.opt?.netDelta;
      if (d == null) return { ...base, skip: "no delta yet" };
      // The holdings carry the direction; the combo delta must not carry it twice.
      return { ...base, perUnit: d * (isShort(r.side) ? -1 : 1) * (r.opt?.multiplier || numOr(r.multiplier, 100)), fx, option: true };
    }
    return { ...base, perUnit: numOr(r.multiplier, 1), fx };
  }), [rows, toBase, since]);
  const wanted = [...new Set([...FACTOR_SYMBOLS, ...specs.filter(l => !l.skip).map(l => l.symbol)])].sort();
  const key = wanted.join(",");
  useEffect(() => {
    if (!wanted.length || hist.key === key) return;
    let dead = false;
    (async () => {
      try {
        const got = {};
        for (let i = 0; i < wanted.length; i += 40) {
          const r = await fetch(`/api/atr?history=1&range=6mo&tickers=${encodeURIComponent(wanted.slice(i, i + 40).join(","))}`);
          const j = await r.json();
          Object.assign(got, j?.symbols || {});
        }
        if (!dead) setHist({ state: "ok", symbols: got, key });
      } catch (e) {
        if (!dead) setHist({ state: "error", symbols: {}, key, err: String(e?.message || e) });
      }
    })();
    return () => { dead = true; };
  }, [key]);   // eslint-disable-line

  // Loading is derived, not set: the answer on hand is for a different set of symbols.
  const loading = !!wanted.length && hist.key !== key;
  const factorCloses = useMemo(() => Object.fromEntries(FACTORS.map(f => [f.id, hist.symbols[f.symbol]?.closes || []])), [hist]);
  const lines = useMemo(() => specs.map(l => ({ ...l, closes: l.skip ? [] : (hist.symbols[l.symbol]?.closes || []) })), [specs, hist]);
  const fx = useMemo(() => hist.state === "ok" ? factorExposure({ factorCloses, lines, nlv, mode }) : null, [factorCloses, lines, nlv, mode, hist.state]);
  const sc = useMemo(() => hist.state === "ok" ? scenarioPnl({ factorCloses, lines }) : null, [factorCloses, lines, hist.state]);
  const flags = rows.map(r => ({ r, f: overnightFlag(r, { today, open: r.state === "OPEN" }) })).filter(x => x.f);
  if (!specs.length && !flags.length) return null;

  const usd = (v) => v == null ? "—" : fmtCcy(v, baseCcy);
  const signed = (v) => v == null ? "—" : (v > 0 ? "+" : v < 0 ? "−" : "") + fmtCcy(Math.abs(v), baseCcy);
  const col = (v) => v == null || Math.abs(v) < 0.5 ? C.mid : v > 0 ? C.green : C.red;
  const w20 = fx?.ok ? Object.fromEntries(fx.windows[20].map(x => [x.factor, x])) : {};
  const w60 = fx?.ok ? Object.fromEntries(fx.windows[60].map(x => [x.factor, x])) : {};
  const th = { fontSize: 10, fontWeight: 800, color: C.lbl, textTransform: "uppercase", letterSpacing: 0.4, textAlign: "right", padding: "4px 6px", whiteSpace: "nowrap" };
  const td = { fontSize: 12, textAlign: "right", padding: "5px 6px", whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" };
  // A WEAK FIT IS DRAWN AS ONE. Below R² 0.10 the factor explains under a tenth of the book's daily
  // moves and its β is mostly noise, but it was printed in the same weight and colour as a 0.55.
  // Those cells are muted and say why on hover; nothing is hidden.
  const weak = (x) => x?.r2 != null && x.r2 < R2_WEAK;
  const weakTip = (x) => weak(x) ? `loading not reliable — R² ${x.r2.toFixed(2)} is below ${R2_WEAK.toFixed(2)}: this factor explains little of the book's daily moves in this window` : undefined;
  const cells = (x, edge = false) => { const t0 = edge ? { ...td, borderLeft: "1px solid " + C.bdr } : td; const w = weak(x); const dim = w ? { opacity: 0.45 } : {}; return x?.usdPerUnit == null ? [<td key="b" style={t0} title="no fit in this window">—</td>, <td key="r" style={td}>—</td>, <td key="u" style={td}>—</td>] : [
    <td key="b" title={weakTip(x)} style={{ ...t0, ...dim, fontWeight: w ? 500 : 800, color: w ? C.muted : undefined }}>{x.beta == null ? "—" : x.beta.toFixed(2)}</td>,
    <td key="r" title={weakTip(x)} style={{ ...td, ...dim, color: w ? C.muted : C.mid }}>{x.r2.toFixed(2)}</td>,
    <td key="u" title={weakTip(x)} style={{ ...td, ...dim, color: w ? C.muted : col(x.usdPerUnit), fontWeight: w ? 500 : 700 }}>{signed(x.usdPerUnit)}</td>,
  ]; };
  // ── WHAT IS NOT IN IT, AND AS OF WHEN ──
  // "Not in it" named every row held at some point in the window that could not be priced —
  // contracts closed weeks ago among them, the same underlying listed once per row. It names what
  // is HELD NOW and left out, once per contract; closed lines the window could not price are
  // counted, because their missing days still shape the "as held" history.
  const skippedOpen = fx?.ok ? [...new Map(fx.skipped.filter(s => specs.find(l => l.id === s.id)?.open).map(s => [`${s.label}|${s.why}`, s])).values()] : [];
  const skippedClosed = fx?.ok ? fx.skipped.filter(s => !specs.find(l => l.id === s.id)?.open).length : 0;
  const settled = lastSettledSession();
  const behind = (d) => d ? sessionsBetween(d, settled) : null;
  const closesBehind = fx?.ok ? behind(fx.last) : null;
  const posBehind = behind(positionsAsOf);
  const nlvAge = nlvAsOf ? equityFreshness(nlvAsOf, today) : null;
  const shockText = sc?.ok ? Object.entries(sc.shocks).map(([k, v]) => {
    const f = FACTORS.find(x => x.id === k);
    return `${f.label.replace(" front", "")} ${v > 0 ? "+" : "−"}${Math.abs(v)}${f.kind === "bp" ? "bp" : "%"}`;
  }).join(" · ") : "";
  return (
    <Card>
      <div style={{ display: "flex", alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
        <SLabel>Factor exposure</SLabel>
        <span style={{ fontSize: 11.5, color: C.muted }}>realised — daily book P&amp;L from the fills × closes, regressed on each factor</span>
        <span style={{ marginLeft: "auto", display: "inline-flex", gap: 4 }}>
          {[["held", "as held"], ["current", "today's book"]].map(([k, t]) => (
            <button key={k} onClick={() => setMode(k)} title={k === "held" ? "each day's P&L on the position held at the previous close" : "today's quantities, back through the window"}
              style={{ cursor: "pointer", fontSize: 11, fontWeight: 800, padding: "2px 8px", borderRadius: 6,
                       border: "1.5px solid " + (mode === k ? C.blue : C.bdr), background: mode === k ? C.blBg : C.surf, color: mode === k ? C.blue : C.mid }}>{t}</button>
          ))}
        </span>
      </div>
      {loading && <div style={{ fontSize: 12, color: C.muted, marginTop: 8 }}>pulling six months of daily closes…</div>}
      {hist.state === "error" && <div style={{ fontSize: 12, color: C.amber, marginTop: 8 }}>⚠ price history unavailable — {hist.err}</div>}
      {fx && !fx.ok && <div style={{ fontSize: 12, color: C.amber, marginTop: 8 }}>⚠ {fx.reason}</div>}
      {fx?.ok && (<>
        {/* AS OF, BOTH HALVES. The positions come from the last IBKR statement; the closes from the
            price feed. Either one a full session behind the last settled close is amber. */}
        <div style={{ fontSize: 11.5, color: C.mid, marginTop: 6, display: "flex", gap: 12, flexWrap: "wrap" }}>
          <span title="the rows' fills, last reconciled against this IBKR statement; fills recorded since (Sync now, or by hand) are in too">positions reconciled to IBKR <b style={{ color: posBehind > 0 ? C.amber : C.text }}>{positionsAsOf || "— no statement synced yet"}</b>{posBehind > 0 ? ` · ${posBehind} session${posBehind === 1 ? "" : "s"} behind` : ""}</span>
          <span>closes to <b style={{ color: closesBehind > 0 ? C.amber : C.text }}>{fx.last}</b>{closesBehind > 0 ? ` · ${closesBehind} session${closesBehind === 1 ? "" : "s"} behind ${settled}` : ""}</span>
        </div>
        {narrow ? (
          // Stacked on a phone: one block per window, each fits 390px.
          [[20, w20], [60, w60]].map(([w, W]) => (
            <div key={w} style={{ marginTop: 10 }}>
              <div style={{ ...th, textAlign: "left", padding: "0 0 3px" }}>{w} sessions</div>
              <table style={{ borderCollapse: "collapse", width: "100%" }}>
                <thead><tr>
                  <th style={{ ...th, textAlign: "left" }}>Factor</th>
                  <th style={{ ...th, textTransform: "none" }} title="book % per unit move">β</th><th style={th}>R²</th><th style={th}>$ / unit</th>
                </tr></thead>
                <tbody>
                  {FACTORS.map(f => (
                    <tr key={f.id} onClick={() => setOpen(open === f.id ? null : f.id)} style={{ cursor: "pointer", borderTop: "1px solid " + C.bdr }}>
                      <td style={{ ...td, textAlign: "left", fontWeight: 800, whiteSpace: "normal", opacity: weak(W[f.id]) ? 0.6 : 1 }} title={weakTip(W[f.id])}>{f.label} <span style={{ fontWeight: 500, color: C.muted, fontSize: 11 }}>/{f.unit}</span></td>
                      {cells(W[f.id])}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))
        ) : (
        <div style={{ overflowX: "auto", marginTop: 8, maxWidth: "100%" }}>
          <table style={{ borderCollapse: "collapse", width: "100%", minWidth: 560 }}>
            <thead>
              <tr>
                <th style={{ ...th, textAlign: "left" }}>Factor</th>
                <th style={th} colSpan={3}>20 sessions</th>
                <th style={{ ...th, borderLeft: "1px solid " + C.bdr }} colSpan={3}>60 sessions</th>
                <th style={{ ...th, textAlign: "left" }}>Driven by (60d)</th>
              </tr>
              <tr>
                <th style={th} />
                <th style={{ ...th, textTransform: "none" }} title="book % per unit move">β</th><th style={th}>R²</th><th style={th}>$ / unit</th>
                <th style={{ ...th, textTransform: "none", borderLeft: "1px solid " + C.bdr }} title="book % per unit move">β</th><th style={th}>R²</th><th style={th}>$ / unit</th>
                <th style={th} />
              </tr>
            </thead>
            <tbody>
              {FACTORS.map(f => {
                const a = w20[f.id], b = w60[f.id], isOpen = open === f.id;
                return (
                  <Fragment key={f.id}>
                    <tr onClick={() => setOpen(isOpen ? null : f.id)} style={{ cursor: "pointer", borderTop: "1px solid " + C.bdr, background: isOpen ? C.bg : "transparent" }}>
                      <td title={weak(a) && weak(b) ? "loading not reliable in either window (R² below 0.10)" : undefined} style={{ ...td, textAlign: "left", fontWeight: 800, opacity: weak(a) && weak(b) ? 0.6 : 1 }}>{isOpen ? "▾" : "▸"} {f.label} <span style={{ fontWeight: 500, color: C.muted, fontSize: 11 }}>per {f.unit}</span></td>
                      {cells(a)}
                      {cells(b, true)}
                      <td style={{ ...td, textAlign: "left", color: C.mid, fontSize: 11.5 }}>{(b?.top || []).length ? b.top.slice(0, 2).map((t, i) => <span key={t.id}>{i ? ", " : ""}{t.label.split(" · ")[0]} <span style={{ color: col(t.usd) }}>{signed(t.usd)}</span></span>) : "—"}</td>
                    </tr>
                    {isOpen && (
                      <tr style={{ background: C.bg }}>
                        <td colSpan={8} style={{ padding: "4px 10px 10px 22px" }}>
                          <div style={{ display: "flex", gap: 28, flexWrap: "wrap" }}>
                            {[[20, a], [60, b]].map(([w, x]) => (
                              <div key={w} style={{ minWidth: 220 }}>
                                <div style={{ fontSize: 10.5, fontWeight: 800, color: C.lbl, textTransform: "uppercase", letterSpacing: 0.4 }}>top 5 · {w} sessions · $ per {f.unit}</div>
                                {(x?.top || []).length ? x.top.map(t => (
                                  <div key={t.id} style={{ display: "flex", gap: 8, fontSize: 12, marginTop: 3 }}>
                                    <span style={{ flex: 1 }}>{t.label}{t.tag ? <span style={{ color: C.muted, fontSize: 10.5 }}> · {t.tag}</span> : null}</span>
                                    <b style={{ color: col(t.usd), fontVariantNumeric: "tabular-nums" }}>{signed(t.usd)}</b>
                                  </div>
                                )) : <div style={{ fontSize: 12, color: C.muted, marginTop: 3 }}>no line moved with it</div>}
                              </div>
                            ))}
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
        )}
        {sc?.ok && (
          <div style={{ marginTop: 10, paddingTop: 9, borderTop: "1px solid " + C.bdr }}>
            <div style={{ display: "flex", alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
              <b style={{ fontSize: 12.5 }}>{sc.scenario}</b>
              <span style={{ fontSize: 11.5, color: C.muted }}>{shockText} · today's book, 60-session loadings</span>
            </div>
            <div style={{ display: "flex", gap: 22, flexWrap: "wrap", marginTop: 6, alignItems: "baseline" }}>
              <span style={{ fontSize: 12 }}>Book <b style={{ fontSize: 16, color: col(sc.book) }}>{signed(sc.book)}</b></span>
              <span style={{ fontSize: 12 }}>Hedges <b style={{ fontSize: 16, color: col(sc.hedge) }}>{signed(sc.hedge)}</b></span>
              <span style={{ fontSize: 12 }}>Coverage <b style={{ fontSize: 16, color: sc.coverage == null ? C.mid : sc.coverage >= 50 ? C.green : C.amber }}>
                {sc.coverage == null ? "—" : `${sc.coverage}%`}</b>
                <span style={{ color: C.muted, fontSize: 11 }}> {sc.coverage == null ? (sc.hedges.length ? "the rest of the book does not lose on this day" : "no line tagged hedge") : `hedges ÷ the ${usd(-sc.exposed)} the rest loses`}</span></span>
            </div>
            {sc.hedges.length > 0 && (
              <div style={{ fontSize: 11.5, color: C.mid, marginTop: 5 }}>
                hedge lines: {sc.hedges.map((h, i) => <span key={h.id}>{i ? " · " : ""}{h.label} <b style={{ color: col(h.usd) }}>{signed(h.usd)}</b></span>)}
              </div>
            )}
          </div>
        )}
        <div style={{ fontSize: 10.5, color: C.muted, marginTop: 9, lineHeight: 1.5 }}>
          β is book % per unit move on {nlv ? usd(nlv) : "NLV (set account equity for β)"}{nlv ? <> (<span style={{ color: nlvAge?.stale ? C.amber : undefined }}>{nlvAsOf ? `account equity as of ${nlvAsOf}${nlvAge?.days ? `, ${nlvAge.days}d ago` : ""}` : "account equity — no date recorded"}</span>, set in Settings)</> : null}; {baseCcy} / unit is the slope itself. {fx.first} → {fx.last}, {fx.sessions} sessions{fx.short ? " — fewer than 60, so the 60 is what there is" : ""}.
          Close to close, so intraday trades do not count. Shares, ETFs and futures at delta 1 per unit; options at today's delta on the underlying; futures on the continuous front month, roll days included. Faded rows: R² below {R2_WEAK.toFixed(2)}, loading not reliable.
          {skippedOpen.length > 0 && <> Held and not in it: {skippedOpen.map(s => `${s.label} (${s.why})`).join(", ")}.</>}
          {skippedClosed > 0 && <> {skippedClosed} closed line{skippedClosed === 1 ? "" : "s"} in the window could not be priced (no delta recorded) — their days are missing from "as held", and they are not in today's book.</>}
        </div>
      </>)}
      {flags.length > 0 && (
        <div style={{ marginTop: 9, paddingTop: 8, borderTop: "1px solid " + C.bdr, fontSize: 11.5, color: C.amber }}>
          {flags.map(({ r, f }) => <div key={r.id}>● {r.symbol} — {f.text}</div>)}
          <div style={{ color: C.muted, fontSize: 10.5, marginTop: 2 }}>info only — tag it swing if that is what it is</div>
        </div>
      )}
    </Card>
  );
}

function ExposureTile({ book, err, nlvAsOf = null, children = null }) {
  // A book whose only option lines have expired is still worth one line saying so.
  const expiredNote = book?.expired?.length > 0 && (
    <div style={{ marginTop: 5, fontSize: 11, color: C.mid, fontWeight: 700 }}>
      {book.expired.length} expired contract{book.expired.length === 1 ? "" : "s"} left out of every figure — past 16:00 New York on the expiry date, still open here until the IBKR statement books the expiry:{" "}
      {book.expired.map(x => `${String(x.symbol || "").trim()}${x.expiry ? ` (${x.expiry})` : ""}`).join(", ")}
    </div>
  );
  if (!book?.available) return (children || expiredNote) ? <Card>{expiredNote}{children}</Card> : null;
  const L = book.limits;
  const money = (v) => v == null ? "—" : (v < 0 ? "−$" : "$") + Math.abs(Math.round(v)).toLocaleString("en-US");
  const stateCol = book.state === "OVER CEILING" ? C.red
    : book.state === "ELEVATED" ? C.amber : book.state === "TARGET" ? C.green : C.mid;
  const over = book.state === "OVER CEILING";
  const volOver = book.bookVol != null && book.bookVol > L.volTargetHi;
  const thetaOver = book.thetaPct != null && book.thetaPct > L.thetaPctPerDay;

  return (
    <Card style={over ? { border: "1.5px solid " + C.rBdr, borderTop: "5px solid " + C.red } : undefined}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
        <SLabel>Exposure</SLabel>
        <span style={{ fontSize: 11.5, color: C.muted }}>delta-notional, not premium</span>
        {/* AS-OF ON EVERY READING. These are 15-minute delayed exchange greeks, and a risk number
            without its timestamp is one nobody can check against their own screen. */}
        <span style={{ marginLeft: "auto", fontSize: 11, color: C.lbl, fontWeight: 700 }}>
          {book.asOf ? `greeks pulled ${String(book.asOf).slice(0, 10)} ${String(book.asOf).slice(11, 16)}Z` : book.optionLines > 0 ? "awaiting greeks" : "no options open"}
          <NlvOf asOf={nlvAsOf} />
        </span>
      </div>
      <div style={{ display: "flex", gap: 22, flexWrap: "wrap", marginTop: 9 }}>
        <XpoStat label="Delta-notional" value={money(book.deltaNotional)} col={stateCol}
          sub={book.ratio == null ? null : <>{book.ratio}× NLV<NlvOf asOf={nlvAsOf} /></>} breach={over} />
        <XpoStat label="Premium at risk" value={money(book.premium)}
          sub={book.premiumPct == null ? null : `${book.premiumPct}% NLV`} />
        {/* AWAITING IS NOT ZERO. With an option open and no greek in yet, "$0" reads as no decay.
            The number is unknown until the exchange's theta lands, and the tile says so. */}
        <XpoStat label="Theta/day" value={book.greeksPending ? "awaiting" : money(book.theta)} col={thetaOver ? C.amber : C.mid}
          sub={book.greeksPending ? `${book.optionLines} option line${book.optionLines === 1 ? "" : "s"} unpriced` : book.thetaPct == null ? null : `${book.thetaPct}% NLV`} breach={thetaOver} />
        {/* COLOURED OFF THE VOL ESTIMATE, not the delta multiple — the same delta-notional is twice
            as risky when underlying vol doubles, so a fixed multiple is wrong across regimes. */}
        <XpoStat label="Est. book vol" value={book.bookVol == null ? "—" : `~${Math.round(book.bookVol * 100)}%`}
          col={volOver ? C.red : C.green} breach={volOver}
          sub={book.oneSd == null ? `target ${Math.round(L.volTargetLo * 100)}–${Math.round(L.volTargetHi * 100)}%` : `1sd ±${money(book.oneSd)}`} />
        <XpoStat label="Vega" value={book.greeksPending ? "awaiting" : money(book.vega)} sub="per vol point" />
      </div>
      {/* TWO LEVERAGE NUMBERS, NAMED. IBKR's screen (gross ÷ NLV, cash funds included) and the
          book's (delta-notional ÷ NLV, cash at zero) are different questions; reading IBKR's 1.44×
          as the 1.2× rule's number is what this row exists to stop. */}
      {book.leverage && (
        <div style={{ display: "flex", gap: 18, flexWrap: "wrap", marginTop: 8, fontSize: 12 }}>
          <span title={book.leverage.book.basis}>
            <span style={{ color: C.lbl, fontWeight: 800 }} title="target 1.0× · position book ≤ 1.2× + swing ≤ 0.3× · ceiling 1.5× — the same limits the sizer uses">Book (1.2× + 0.3× swing · 1.5× ceiling) </span>
            <b style={{ color: stateCol, fontSize: 14 }}>{book.leverage.book.ratio == null ? "—" : `${book.leverage.book.ratio}×`}</b>
            <span style={{ color: C.muted }}> delta-notional ÷ NLV, cash equivalents excluded</span><NlvOf asOf={nlvAsOf} />
          </span>
          <span title={book.leverage.ibkr.basis}>
            <span style={{ color: C.lbl, fontWeight: 800 }}>IBKR leverage </span>
            <b style={{ fontSize: 14 }}>{book.leverage.ibkr.ratio == null ? "—" : `${book.leverage.ibkr.ratio}×`}</b>
            <span style={{ color: C.muted }}> gross ÷ NLV, cash equivalents included — what IBKR shows</span><NlvOf asOf={nlvAsOf} />
          </span>
        </div>
      )}
      {/* ONE CASH LINE. USD cash, T-bill funds, IB01 and bills together, broken down on expand —
          none of it in delta-notional, the buckets or the 1.2× ceiling, and none of it on the card. */}
      {book.cashEquivalents && (book.cashEquivalents.total > 0 || book.cashEquivalents.lines.length > 0) && (
        <details style={{ fontSize: 11.5, color: C.muted, marginTop: 6 }}>
          <summary style={{ cursor: "pointer" }}>
            <b style={{ color: C.mid }}>Cash &amp; equivalents {money(book.cashEquivalents.total)}</b>
            {book.cashEquivalents.pctNlv != null ? ` (${book.cashEquivalents.pctNlv}% of NLV)` : ""} — held out of delta-notional and the 1.2× ceiling{book.cashEquivalents.asOf ? ` · statement ${book.cashEquivalents.asOf}` : ""}
          </summary>
          <div style={{ display: "grid", gap: 2, marginTop: 4, paddingLeft: 12 }}>
            <div>USD cash {book.cashEquivalents.usdCash == null ? <i>— {book.cashEquivalents.usdCashNote}</i> : money(book.cashEquivalents.usdCash)}</div>
            {(book.cashEquivalents.otherCash || []).map(c => (
              <div key={c.currency}>{c.currency} cash {fmtCcy(c.amount, c.currency)} {c.usd == null ? <i>— no {c.currency} rate yet, left out of the total</i> : <span style={{ color: C.lbl }}>≈ {money(c.usd)}</span>}</div>
            ))}
            {book.cashEquivalents.lines.map(l => (
              <div key={l.symbol}>{l.kind === "bill" ? `T-bill ${l.symbol}${l.expiry ? ` (matures ${l.expiry})` : ""}` : l.symbol} {money(l.value)}
                <span style={{ color: C.lbl }}> · {l.source === "statement" ? "IBKR statement, at market" : "console row"}</span></div>
            ))}
          </div>
        </details>
      )}

      {/* ── POSITION BOOK AND SWING BUCKET ──
          Two budgets against the one ceiling: views to 1.2×, one-to-three-session trades to 0.3×,
          reserved. Over is said in dollars; a swing trade past its third session is named as moved. */}
      {book.buckets && (
        <div style={XPO_ROW}>
          <span style={{ fontSize: 11, fontWeight: 800, color: C.lbl, textTransform: "uppercase", letterSpacing: 0.4 }}>Position book</span>
          <b style={{ fontSize: 12.5, color: book.buckets.positionOverUsd > 0 ? C.amber : C.green }}>{book.buckets.positionX}× NLV</b><NlvOf asOf={nlvAsOf} />
          <span style={{ fontSize: 11.5, color: C.muted }}>limit {book.buckets.positionLimit}×{book.buckets.positionOverUsd > 0 ? ` · ⚠ over by ${money(book.buckets.positionOverUsd)}` : " · ✓"}</span>
          <span style={{ fontSize: 11, fontWeight: 800, color: C.lbl, textTransform: "uppercase", letterSpacing: 0.4, marginLeft: 8 }}>Swing room</span>
          <b style={{ fontSize: 12.5, color: book.buckets.negative ? C.amber : C.green }}>{book.buckets.negative ? "−" : ""}{money(Math.abs(book.buckets.roomUsd))}</b>
          <span style={{ fontSize: 11.5, color: C.muted }}>
            {book.buckets.negative ? "position book is using it" : `${money(book.buckets.reservedUsd)} reserved${book.buckets.swingUsd > 0 ? ` · ${money(book.buckets.swingUsd)} in use (${book.buckets.swingLines.map(l => l.symbol.trim()).join(", ")})` : ""}`}
          </span>
          {book.buckets.reclassified.length > 0 && (
            <span style={{ fontSize: 11.5, color: C.amber, fontWeight: 700 }}>
              {book.buckets.reclassified.map(r => `${r.symbol.trim()} · session ${r.sessionsHeld} · moved to the position book`).join(" · ")}
            </span>
          )}
        </div>
      )}
      <div style={XPO_ROW}>
        <span style={{ fontSize: 11, fontWeight: 800, color: C.lbl, textTransform: "uppercase", letterSpacing: 0.4 }}>State</span>
        {/* ⚠ AND NOT ⛔, EVERYWHERE A LIMIT IS EVALUATED. This tile takes no action and never did —
            it reports what the book is. But ⛔ reads as a refusal, and a glyph that says "stopped"
            on a panel that stops nothing teaches the reader to discount it. Warn, never block, is
            the rule for the whole stack; this is the half of it that is only wording. */}
        <b style={{ fontSize: 13, color: stateCol }}>{over ? "⚠ " : ""}{book.state}</b>
        {book.largest && (
          <span style={{ fontSize: 11.5, color: book.largest.overCap ? C.red : C.muted, fontWeight: 700 }}>
            largest {book.largest.symbol.trim()} {money(book.largest.deltaNotional)}
            {book.largest.ratio == null ? "" : <> · {book.largest.ratio}× NLV<NlvOf asOf={nlvAsOf} /></>}
            {book.largest.overCap ? ` ⚠ over the ${L.singleNamePct}% single-name cap` : ""}
          </span>
        )}
      </div>

      {/* THE MOST IMPORTANT ROW. One reading says where the book is; the series says it arrived
          there gradually without anyone deciding to. Exposure creep is the failure mode, and a
          point-in-time number cannot show it. */}
      <div style={XPO_ROW}>
        <span style={{ fontSize: 11, fontWeight: 800, color: C.lbl, textTransform: "uppercase", letterSpacing: 0.4 }}>20d trend</span>
        {book.trend.available
          ? <b style={{ fontSize: 12.5, color: book.trend.dir === "rising" ? C.amber : book.trend.dir === "falling" ? C.green : C.mid }}>
              {book.trend.arrow} {book.trend.note}
            </b>
          : <span style={{ fontSize: 11.5, color: C.lbl }}>{book.trend.note}</span>}
      </div>

      {book.breaches.length > 0 && (
        <div style={{ marginTop: 7, padding: "7px 10px", borderRadius: 7, background: C.rBg, border: "1px solid " + C.rBdr }}>
          {book.breaches.map((b, i) => (
            <div key={i} style={{ fontSize: 11.5, color: C.red, fontWeight: 700, marginTop: i ? 2 : 0 }}>⚠ {b}</div>
          ))}
        </div>
      )}

      {/* A LINE THE FEED DID NOT CARRY IS NAMED, NEVER DROPPED. A book total that quietly omits
          its largest position is the failure this tile exists to fix. */}
      {book.unpriced.length > 0 && (
        <div style={{ marginTop: 5, fontSize: 11, color: C.amber, fontWeight: 700 }}>
          ⚠ {book.unpriced.length} line{book.unpriced.length === 1 ? "" : "s"} with no published greek — counted at premium only, not in delta:{" "}
          {book.unpriced.map(u => u.symbol?.trim()).join(", ")}
        </div>
      )}
      {expiredNote}
      {err && <div style={{ marginTop: 5, fontSize: 11, color: C.amber }}>⚠ greeks feed — {err}</div>}
      <div style={{ marginTop: 5, fontSize: 10.5, color: C.lbl, lineHeight: 1.5 }}>
        {book.note}. Greeks are CBOE's published values, not modelled — no assumed rate or dividend.
        Book vol assumes {Math.round(L.underlyingVol * 100)}% underlying and {L.correlation} correlation, so diversification does close to nothing.
      </div>
      {children && <div style={{ marginTop: 12, paddingTop: 11, borderTop: "1px solid " + C.bdr }}>{children}</div>}
    </Card>
  );
}

function ChainIcon({ look, size = 15 }) {
  const [failed, setFailed] = useState(false);
  const box = { width: size, height: size, display: "inline-flex", alignItems: "center", justifyContent: "center", flex: "0 0 auto" };
  if (!look?.slug || failed) {
    return <span style={{ ...box, fontSize: size - 2, lineHeight: 1 }} aria-hidden>{look?.mark || CHAIN_FALLBACK.mark}</span>;
  }
  return (
    <img src={CHAIN_ICON(look.slug)} alt="" aria-hidden loading="lazy" onError={() => setFailed(true)}
         style={{ ...box, borderRadius: "50%", objectFit: "cover",
                  background: C.bg, border: "1px solid " + C.bdr }} />
  );
}

function Holdings({ data, title, note, open, onToggle, money, bare = false, look = null }) {
  if (!data || !data.rows?.length) return null;
  const Shell = bare ? "div" : Card;
  // A BAND, NOT A ROW — the Archive's month headers, at a smaller scale. Tinted ground, a left
  // stripe in the chain's own colour, and the whole strip clickable rather than just the button:
  // six identical grey headers had to be read to be told apart, and a header you can only open by
  // hitting a 40-pixel target is a header you open by accident somewhere else.
  const shellProps = bare ? { style: { marginTop: 8 } } : {};
  const head = bare
    ? { padding: "8px 11px", background: open ? C.bg : C.surf, borderRadius: 8,
        border: "1px solid " + C.bdr, borderLeft: "4px solid " + (look?.tint || C.bdrMd),
        cursor: "pointer" }
    : {};
  return (
    <Shell {...shellProps}>
      <div style={{ display: "flex", alignItems: "center", gap: 9, flexWrap: "wrap", ...head }}
           onClick={bare ? onToggle : undefined}
           title={bare ? (open ? "Collapse" : "Expand") : undefined}>
        {bare
          ? <>
              <span style={{ fontSize: 10, color: C.lbl, width: 9 }}>{open ? "\u25BE" : "\u25B8"}</span>
              {look && <ChainIcon look={look} />}
              <b style={{ fontSize: 12.5, fontWeight: 800, color: C.text, letterSpacing: -0.1 }}>{title}</b>
            </>
          : <SLabel>{title}</SLabel>}
        <span style={{ fontSize: 11, color: C.muted }}>{note}</span>
        <div style={{ marginLeft: "auto", display: "flex", gap: 12, alignItems: "baseline", fontSize: 13 }}>
          <span><span style={{ color: C.lbl, fontSize: 11, fontWeight: 700 }}>VALUE </span><b>{money(data.total, "USD")}</b></span>
          {!bare && <button onClick={onToggle} style={{ cursor: "pointer", background: C.surf, color: C.mid, border: "1.5px solid " + C.bdr, borderRadius: 7, padding: "4px 10px", fontSize: 12, fontWeight: 700 }}>{open ? "Hide" : "Show"}</button>}
        </div>
      </div>
      {/* WHAT THE TOTAL LEAVES OUT, said plainly. A mid price on a pair nobody trades is a number,
          not a valuation — run against a burn address this read $6.2 TRILLION, on an airdrop quoted
          at 62,227 with $40.90 of daily volume. Listed and excluded, never quietly folded in. */}
      {(data.thin?.count > 0 || data.unpriced > 0) && (
        <div style={{ marginTop: 6, fontSize: 11.5, color: C.muted }}>
          Excludes{data.thin?.count ? ` ${data.thin.count} token${data.thin.count === 1 ? "" : "s"} with too little volume to price` : ""}
          {data.thin?.count && data.unpriced ? " and" : ""}
          {data.unpriced ? ` ${data.unpriced} no market could be found for` : ""} — listed below, unvalued.
        </div>
      )}
      {open && (
        <div style={{ marginTop: 10 }}>
          {data.rows.map(h => (
            <div key={h.coin} style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap",
                 padding: "6px 0", borderBottom: "1px solid " + C.bdr, fontSize: 12.5, opacity: h.priced && !h.thin ? 1 : 0.62 }}>
              <b style={{ minWidth: 68 }}>{h.coin}</b>
              <span style={{ color: C.mid }}>{h.total}</span>
              {h.locked && <span style={{ fontSize: 11, color: C.amber, fontWeight: 700 }} title={`${h.hold} resting in open orders`}>{h.free} free</span>}
              {h.priced && !h.thin && (
                <span style={{ color: C.lbl, fontSize: 11.5 }}>
                  @ {fmtPrice(h.price, { maxDp: 4 })}
                  {/* An assumed dollar par is not a measured price, and a depeg is exactly when
                      that distinction matters. Said on the row rather than in a footnote. */}
                  {h.assumedPar && <span style={{ color: C.amber, fontWeight: 700 }} title="No venue quotes this token — assumed at par, not measured"> assumed par</span>}
                  {/* A pool ratio that cleared the depth and volume floors is a price. It is not a
                      venue mid, and the row says which one it is looking at. */}
                  {h.viaPool && <span style={{ color: C.lbl }} title={`From a liquidity pool quoted against ${h.viaPool} — depth and volume floors passed, but this is a pool ratio, not a venue mid`}> · pool vs {h.viaPool}</span>}
                </span>
              )}
              {/* Only the UNSOLICITED are held back. A token the wallet swapped for is a position
                  its owner took, whatever the contract looks like, and excluding it would be the
                  dashboard second-guessing a decision already made. */}
              {h.viaPool && !h.verified && !h.acquired && <span style={{ fontSize: 11, color: C.amber, fontWeight: 700 }} title="Arrived unsolicited and priced only by a pool nobody vouches for — shown, and kept out of the total">arrived unsolicited · not counted</span>}
              {h.acquired && <span style={{ fontSize: 11, color: C.muted }} title="The chain shows this wallet gave something up in the same transaction that received it — a swap, not an airdrop">swapped for</span>}
              {h.thin && <span style={{ fontSize: 11, color: C.amber, fontWeight: 700 }} title={`24h volume ${money(h.volume ?? 0, "USD")} — too thin to value`}>no real market</span>}
              {/* "no USDC pair" was Hyperliquid's phrasing and it is wrong on the five chains that
                  have no USDC pairs to speak of. What is true everywhere: nothing quotes it. */}
              {!h.priced && <span style={{ fontSize: 11, color: C.muted, fontWeight: 700 }}>no market found</span>}
              <span style={{ marginLeft: "auto", display: "inline-flex", gap: 9, alignItems: "baseline" }}>
                {h.priced && !h.thin && <b>{money(h.value, "USD")}</b>}
                {h.pnlPct != null && !h.thin && <b style={{ fontSize: 12, color: h.pnl >= 0 ? C.green : C.red }}>{(h.pnlPct > 0 ? "+" : "") + h.pnlPct}%</b>}
              </span>
              {/* WHY it is not counted, in the token's own terms. Absence of flags is never shown
                  as a clean bill — only findings appear. */}
              {h.safety?.reasons?.length > 0 && (
                <div style={{ flexBasis: "100%", fontSize: 11, color: C.amber, marginTop: 2 }}>
                  ⚠ {h.safety.reasons.join(" · ")}
                </div>
              )}
            </div>
          ))}
          {data.dust?.count > 0 && (
            <div style={{ marginTop: 8, fontSize: 11.5, color: C.muted }}>
              {data.dust.count} dust balance{data.dust.count === 1 ? "" : "s"} under {money(1, "USD")} · {money(data.dust.value, "USD")} in total — counted, not listed.
            </div>
          )}
        </div>
      )}
    </Shell>
  );
}


// The contract-size card's acknowledgement, per finding (symbols, sizes and the review list), kept
// in this browser. A new finding has a new signature and shows again.
const MULT_SEEN_LS = "console_multnote_seen_v1";
const multNoteSig = (back) => JSON.stringify([
  (back?.fixed || []).map(f => `${f.symbol}:${f.from ?? 1}>${f.to}`).sort(),
  (back?.review || []).map(r => r.symbol).sort(),
]);
const readMultSeen = () => { try { return localStorage.getItem(MULT_SEEN_LS); } catch { return null; } };
const writeMultSeen = (sig) => { try { if (sig) localStorage.setItem(MULT_SEEN_LS, sig); } catch { /* private window: the card may show again */ } };

export function TradeConsole({ liveRegime, consensusRegime = null, creditDanger, contested, regimeDiverged, regimeVintage = null, marketState = null, prices, fetchPrices, pricesLoading }) {
  const LS = "dvcap_console_v2";
  // Dismissal is by TIMESTAMP, not a flag: the next run's news must reappear rather than being
  // permanently silenced by one click on the last one.
  const FLEX_SEEN_LS = "dvcap:flexnote:seen";
  const [rows, setRows]         = useState([]);     // unified: setups + positions
  const [settings, setSettings] = useState({ baseCurrency: "USD", alertsEnabled: false, equity: null, baseRiskPct: DEFAULT_BASE_RISK_PCT, targetPct: DEFAULT_TARGET_PCT, sizing: {} });
  const [loaded, setLoaded]     = useState(false);
  const [dirty, setDirty]       = useState(false);
  const [saving, setSaving]     = useState(false);
  const [saveMsg, setSaveMsg]   = useState(null);
  const [kvOn, setKvOn]         = useState(null);
  // ── THE REVISION THIS TAB'S COPY WAS MADE FROM (lib/consoleRev.js) ──
  // Sent with every save; a save from an older copy is refused and `conflict` says so, rather
  // than the server taking this tab's book over a newer one. Null until the server copy is read.
  const [serverRev, setServerRev] = useState(null);
  const [conflict, setConflict] = useState(null);
  const [expanded, setExpanded] = useState(null);
  // ── THE COMMAND BAR ── one line: TICKER · direction · instrument · [qty @ price]. Parsed as it is
  // typed (lib/commandBar.js); the pills beside it rewrite the same line.
  const [cmd, setCmd]           = useState("");
  const parsed = useMemo(() => parseCommand(cmd), [cmd]);
  const addSym = parsed.symbol || "";
  const addKind = parsed.instrument || "shares";
  const addSide = parsed.side || DEFAULT_SIDE;
  const [symHint, setSymHint]   = useState(false);   // the ticker-spelling pointer beside the add field
  const [addLegs, setAddLegs]   = useState([blankLeg()]);
  const [addDate, setAddDate]   = useState(() => new Date().toISOString().slice(0, 10));
  // The first fill, as two visible fields beside the fill date (4a amendment). They are the source
  // of truth; "qty @ price" typed in the line fills them, and deleting it from the line clears
  // them only while they still hold what the line put there.
  const [fillQty, setFillQty]   = useState("");
  const [fillPrice, setFillPrice] = useState("");
  const fillFromBar = useRef(false);
  const addFill = firstFill({ qty: fillQty, price: fillPrice, side: addSide, instrument: addKind });
  const addBlocked = addFill.state === "incomplete" || addFill.state === "invalid";
  const onCmd = (v) => {
    setCmd(v); setAddErr(null);
    const p = parseCommand(v);
    if (p.qty != null || p.price != null) {
      setFillQty(p.qty != null ? String(p.qty) : ""); setFillPrice(p.price != null ? priceText(p.price) : ""); fillFromBar.current = true;
    } else if (fillFromBar.current) { setFillQty(""); setFillPrice(""); fillFromBar.current = false; }
  };
  const [addErr, setAddErr]     = useState(null);
  // What the feed resolved the typed ticker to — name, and the feed symbol (7709 → 7709.HK).
  const [resolved, setResolved] = useState(null);
  const cmdRef = useRef(null);
  // The chain the underlying trades — expiries and their strikes — for the leg table's pre-fill.
  // From the exchange feed (lib/cboe.js pickCboeIndex): IBKR is read through Flex here, which is
  // a statement and carries no chain.
  const [chain, setChain]       = useState(null);
  const [fillFor, setFillFor]   = useState(null);   // open "record a fill" form
  const [sizeOpen, setSizeOpen] = useState({});     // per-row: is the size suggestion unfolded
  const [moved, setMoved]       = useState(null);   // a row that just changed section, for the toast
  // ── THE PAGE IS LONG AND GETTING LONGER ──────────────────────────────────────────────────────
  // Every section added is one more screen between the top of the tab and the book, and the book
  // is the thing you came for. The fix is not a jump nav — that is a workaround for a long page.
  // It is that the page should not BE long: the reference and history blocks fold away, and each
  // one remembers whether you left it open.
  //
  // Per browser rather than in the console object: this is a view preference, not a book. Syncing
  // it would mean a phone and a desktop fighting over which sections are open, and a save conflict
  // over something nobody would call a change. It also must survive a private window refusing to
  // store anything at all, which is why every access is wrapped.
  const SECTIONS_LS = "dvcap_sections_v1";
  const readSections = () => { try { return JSON.parse(localStorage.getItem(SECTIONS_LS) || "{}"); } catch { return {}; } };
  const useRemembered = (key, initial) => {
    const [v, setV] = useState(() => {
      const s = readSections()[key];
      // Booleans for a single section, an object for the per-chain map — anything else is a value
      // written by an older build and is ignored rather than trusted.
      return (typeof s === typeof initial && s !== null) ? s : initial;
    });
    useEffect(() => {
      try { localStorage.setItem(SECTIONS_LS, JSON.stringify({ ...readSections(), [key]: v })); } catch { /* private window */ }
    }, [key, v]);
    return [v, setV];
  };

  // ── THE FOUR TABS ── which state of the book is on screen. Remembered per browser.
  const [bookTabStored, setBookTabRaw] = useRemembered("bookTab", "OPEN");
  const bookTab = tabFor(bookTabStored);
  const setBookTab = (t) => setBookTabRaw(BOOK_TABS.some(x => x.id === tabFor(t)) ? tabFor(t) : "OPEN");
  // A deleted fill, held for undo. One at a time — the toast is the whole of the mechanism.
  const [undo, setUndo] = useState(null);
  const [showPortfolio, setShowPortfolio] = useRemembered("portfolio", true);
  const [showSizing, setShowSizing] = useRemembered("sizing", false);
  // ── AN EXPLAINER IS FOR THE FIRST WEEK, NOT THE HUNDREDTH ─────────────────────────
  // Two paragraphs of "how it works" sat above every load, permanently, pushing the live
  // regime and the level hits — the two things the tab exists to show — further down the
  // screen every single time. It is worth keeping, because the fill model genuinely needs
  // explaining once, and worth folding away, because nobody needs it explained daily.
  // Collapsed by default and remembered, so it is one click away and never in the way.
  // ── THE ARCHIVE GROWS FOREVER AND THE SCREEN DOES NOT ────────────────────────────────────────
  // Grain, and which periods are expanded. `periodOpen` holds only what the reader has TOGGLED, so
  // the default (the most recent few) keeps applying to periods that did not exist when the page
  // loaded — a map seeded with every key would freeze the archive as it was at load.
  const [grain, setGrain] = useState("month");
  // The archive's filter and order, remembered per browser like the sections are.
  const [archKind, setArchKind] = useRemembered("archiveKind", "all");
  const [archSort, setArchSort] = useRemembered("archiveSort", "newest");
  const [hlSpot, setHlSpot] = useState(null);
  const [showSpot, setShowSpot] = useRemembered("hlspot", false);
  const [wallet, setWallet] = useState(null);
  // When the on-chain half was last read, so the page can say rather than imply it is current.
  const [chainAt, setChainAt] = useState(null);
  // ONE TOGGLE PER CHAIN, not one for all of them. Every per-chain card was handed the same
  // open/onToggle pair, so hiding Ethereum hid Arbitrum and Robinhood with it — the state was
  // shared because the component was reused, which is the reuse bug you get for free when a
  // "which one" is missing from the key.
  const [openChains, setOpenChains] = useRemembered("walletChains", {});
  const chainOpen = (k) => openChains?.[k] ?? false;
  const toggleChain = (k) => setOpenChains(o => ({ ...(o || {}), [k]: !(o?.[k] ?? false) }));
  const [periodOpen, setPeriodOpen] = useState({});
  // Served by api/manual-entry, which is authenticated and never cached. Positions do not belong
  // on the shared, edge-cached price route — see lib/apiauth.js.
  const [livePositions, setLivePositions] = useState(null);
  // What the scheduled IBKR reconciliation last did. Server-owned: it arrives beside the console
  // rather than inside it, because a save replaces the console object wholesale.
  const [flexNote, setFlexNote] = useState(null);
  // Book v2 writes the open rows from IBKR (api/flex-sync.js goLive): the console keeps the analytics and the notes.
  const bookLive = !!flexNote?.live?.ok;
  // The IBKR statement's cash and cash equivalents at market (lib/flex.js cashBookOf).
  const [cashBook, setCashBook] = useState(null);
  // Named rollback points of the console (lib/routes/manual-entry.js consoleSnapshot) — names and times only.
  const [snapshots, setSnapshots] = useState([]);
  // Journal drafts: notes from chat matched to IBKR fills by the daily run (lib/journalInbox.js).
  const [journal, setJournal] = useState(null);
  const [journalBusy, setJournalBusy] = useState(false);
  const [journalMsg, setJournalMsg] = useState(null);
  const [syncBusy, setSyncBusy] = useState(false);
  const [syncMsg, setSyncMsg] = useState(null);
  const [ackBusy, setAckBusy] = useState(null);
  const [ackMsg, setAckMsg] = useState(null);
  const [recheckBusy, setRecheckBusy] = useState(false);
  // What the backfill did, shown once. A number changing under the reader without a word is how
  // the original error survived a month.
  const [multNote, setMultNote] = useState(null);
  // Whether each regional brief actually reached the channel today. Three Asia pre-reads went
  // missing and every one was found by a person noticing an absence in Discord; nothing in the
  // system said anything because nothing was asked.
  const [preread, setPreread] = useState(null);
  const [noteSeen, setNoteSeen] = useState(() => { try { return localStorage.getItem("dvcap:flexnote:seen") || ""; } catch { return ""; } });
  const [portOpen, setPortOpen] = useState(false);
  const [importTxt, setImportTxt] = useState("");
  const [importMsg, setImportMsg] = useState(null);
  // Draft values for numeric fields, keyed by fill id. These are held HERE rather than inside the
  // row component because RowCard is declared inside this function: its identity changes on every
  // render, so React remounts the subtree and any local state in it is lost on each keystroke.
  // That is what made the quantity field commit "1" while typing "1058" — it had no value of its
  // own, so the first character was written straight to the fill and the input reset.
  const [drafts, setDrafts] = useState({});
  const setDraft = (k, v) => setDrafts(d => ({ ...d, [k]: v }));
  const clearDraft = (k) => setDrafts(d => { const n = { ...d }; delete n[k]; return n; });
  const notifiedRef = useMemo(() => ({ current: new Set() }), []);

  // ── load / persist ──
  // ── THE ON-CHAIN HALF, RE-READABLE ON DEMAND ─────────────────────────────────────────────────
  // The perp book, the spot ledger and the wallet were fetched ONCE, on mount, and the 🔄 Prices
  // button refreshes Yahoo quotes only — so every on-chain figure on this page was frozen at page
  // load and the only way to move it was a reload. Nothing said so, which is the worse half.
  //
  // Deliberately NOT the whole payload. Re-reading the console rows on a refresh would overwrite
  // unsaved edits with whatever was last synced, which is a data-loss bug wearing a refresh
  // button. Only the read-only, server-owned fields are re-read here.
  // A REFUSED OR FAILED READ IS NOT DATA. Neither path checked r.ok: a 401 or 500 body
  // ({ error }) was read as an answer — the live blocks blanked, and the chain stamp read "just
  // now" over a failed fetch. Now it is an error, said in the console, and nothing is replaced.
  const [loadErr, setLoadErr] = useState(null);
  const readLive = () => fetch("/api/manual-entry?live=1").then(r => r.ok ? r.json() : r.json().catch(() => ({})).then(b => Promise.reject(new Error(`${r.status}${b?.error ? ` — ${b.error}` : ""}`))));
  const refreshLive = useCallback(() => readLive()
    .then(j => {
      setLoadErr(null);
      const hl = j?.hyperliquid;
      setLivePositions(hl?.ok && Array.isArray(hl.positions)
        ? Object.fromEntries(hl.positions.map(p => [p.coin, p])) : null);
      setHlSpot(j?.hyperliquidSpot?.ok ? j.hyperliquidSpot : null);
      setWallet(j?.wallet?.chains ? j.wallet : null);
      setPreread(Array.isArray(j?.preread) ? j.preread : null);
      setFlexNote(j?.flexSync || null);
      setCashBook(j?.cashBook || null);
      if (Array.isArray(j?.consoleSnapshots)) setSnapshots(j.consoleSnapshots);
      setJournal(j?.journal || null);
      setChainAt(new Date().toISOString());
    })
    .catch((e) => { setLoadErr(String(e?.message || e)); /* the last good read stays on screen, and the banner says it is old */ }), []);

  useEffect(() => {
    try {
      const c = JSON.parse(localStorage.getItem(LS) || "null");
      // eslint-disable-next-line react-hooks/set-state-in-effect -- deliberate sync from storage, the network or a prop change; kept as is so behaviour does not change
      if (c) { setRows(normalizeRows(backfillMultipliers(c.rows || []).rows).rows); setSettings(s => ({ ...s, ...(c.settings || {}) })); }
    } catch { /* no cache */ }
    readLive().then(j => {
      setLoadErr(null);
      // Real perp positions, keyed by coin, when HYPERLIQUID_ADDRESS is configured. Keyed rather
      // than listed because every consumer looks one up by coin and none of them iterates.
      const hl = j?.hyperliquid;
      setLivePositions(hl?.ok && Array.isArray(hl.positions)
        ? Object.fromEntries(hl.positions.map(p => [p.coin, p]))
        : null);
      // Spot balances are a different animal from perp positions and get their own section.
      setHlSpot(j?.hyperliquidSpot?.ok ? j.hyperliquidSpot : null);
      setWallet(j?.wallet?.chains ? j.wallet : null);
      const c = j?.console;
      if (c && typeof c === "object") {
        // ONE-TIME BACKFILL of contract multipliers — see lib/futures.js. A margined row that never
        // had one computed every money figure at ×1; MGC published −$242.00 against a true
        // −$2,420.00. Applied on load and saved by the normal persist effect, so it needs no
        // separate write path. Idempotent: a row that already carries a multiplier is untouched.
        if (Array.isArray(c.rows)) {
          const back = backfillMultipliers(c.rows);
          // ONE CARD, ONE ID (lib/rowIds.js): two cards sharing an id were edited together. Renamed
          // the way the sync renames them, and saved so the fix sticks.
          // CREDIT COMBOS stored long at a negative price are turned into the short cards they are
          // (lib/rowRepairs.js), the same way the sync and the Discord card read them.
          const uniq = normalizeRows(back.rows);
          setRows(uniq.rows);
          // THE BACKFILL MUST BE SAVED TO STICK (20 Nov 2026). It ran on every load and fixed the rows
          // in memory only — nothing marked the page dirty, so Save never offered itself, the stored
          // rows stayed at ×1, and the next load found them wrong again and showed the card again,
          // every time. Marked dirty like the id repair above, so one Save ends it.
          if (uniq.renamed.length || uniq.fixed.length || back.changed) touch();
          // The card once per finding: "Got it" remembers what it acknowledged, so a review list
          // that only a human can settle does not reappear on every load.
          const sig = multNoteSig(back);
          if ((back.changed || back.review.length) && sig !== readMultSeen()) setMultNote({ fixed: back.fixed, review: back.review, sig });
        }
        else if (Array.isArray(c.watchlist)) setRows(migrateV1(c.watchlist));   // one-time v1 → v2
        if (c.settings) setSettings(s => ({ ...s, ...c.settings }));
        setServerRev(Number.isInteger(c.rev) ? c.rev : 0);
      }
      setKvOn(j?.kv?.configured ?? null);
      setFlexNote(j?.flexSync || null);
      // ── AN EMPTY EQUITY FIELD TAKES THE STATEMENT'S NLV ──
      // Only an empty one, on load: a typed figure is never replaced without asking (Settings
      // offers the statement's beside it and flags drift). Dated the statement's day, not today,
      // so every "× NLV" on the page says how old its denominator is. Saved like any other edit.
      const pre = navCheck({ equity: c?.settings?.equity ?? null, nav: j?.flexSync?.nav ?? null, baseCcy: c?.settings?.baseCurrency || "USD" });
      if (pre.state === "prefill") {
        setSettings(x => (x.equity == null ? { ...x, equity: pre.value, equityAsOf: pre.asOf, equitySource: "ibkr" } : x));
        setDirty(true);
      }
      setCashBook(j?.cashBook || null);
      if (Array.isArray(j?.consoleSnapshots)) setSnapshots(j.consoleSnapshots);
      setJournal(j?.journal || null);
      setPreread(Array.isArray(j?.preread) ? j.preread : null);
      setChainAt(new Date().toISOString());
      setLoaded(true);
    }).catch((e) => { setLoadErr(String(e?.message || e)); setLoaded(true); });
  }, []);
  useEffect(() => {
    if (!loaded) return;
    try { localStorage.setItem(LS, JSON.stringify({ rows, settings })); } catch { /* quota */ }
  }, [rows, settings, loaded]);


  // v1 stored a single `entry` per row. Convert it to an opening BUY fill so nothing is lost, and
  // mark the quantity unknown rather than inventing one.
  function migrateV1(watchlist) {
    return (watchlist || []).map(w => ({
      id: w.id || `${w.symbol}-${Math.random().toString(36).slice(2, 8)}`,
      symbol: w.symbol, currency: w.currency || "USD", thesis: w.note || "",
      levels: [
        ...(w.stop != null ? [{ id: "s", kind: "stop", at: w.stop, note: "" }] : []),
        ...((w.targets || []).map((t, i) => ({ id: "t" + i, kind: "sell", at: t, note: "" }))),
      ],
      fills: (w.entry != null && w.status === "in-trade")
        ? [{ id: "f0", date: w.entryDate || "", side: "buy", qty: null, price: w.entry, note: "migrated from v1 — quantity unknown, please set" }]
        : [],
      tags: [],
    }));
  }

  const touch = () => setDirty(true);

  const baseCcy = settings.baseCurrency || "USD";

  // ── prices + fx ──
  // Only LIVE rows are quoted. A closed archive row needs no price — its P&L is already realised —
  // and quoting one is actively wrong for a symbol that is not a plain equity ticker (an option
  // trade archived under "SPCX" would come back priced as the SPCX stock). Derived here from
  // `rows` alone rather than from `derivedRows`, which depends on `prices` and would make the
  // fetch feed its own input.
  const symbols = useMemo(() => [...new Set(
    rows.filter(r => derivePosition(r.fills || [], { multiplier: r.multiplier, side: r.side }).status !== "closed").map(quoteSym).filter(Boolean)
  )], [rows]);
  const usedCcys = useMemo(() => [...new Set([baseCcy, ...rows.map(r => r.currency || "USD")])], [rows, baseCcy]);
  const fxSyms = useMemo(() => fxSymbolsFor(usedCcys), [usedCcys]);
  const fetchKey = [...symbols, ...fxSyms].join(",");
  useEffect(() => { const all = [...symbols, ...fxSyms]; if (all.length) fetchPrices(all); }, [fetchKey]);   // eslint-disable-line

  // ── ATR, on its own cadence ──
  // Price is a two-minute number; ATR is a daily one computed from a year of bars, so it rides a
  // separate route with a six-hour edge cache rather than pulling 250 bars per symbol every time
  // the price refreshes. A symbol the feed cannot serve is simply ABSENT from the map, which the
  // panel renders as unknown — never as a stop that passed.
  const [atrBySym, setAtrBySym] = useState({});
  // The decision log, read back. Fetched once per mount — it is an audit view, not a live number,
  // and re-pulling a thousand entries on every price tick would be absurd.
  const [decisionLog, setDecisionLog] = useState(null);
  const [logOpen, setLogOpen] = useRemembered("decisions", false);
  useEffect(() => {
    if (!logOpen || decisionLog != null) return;
    fetch("/api/manual-entry?decisions=full", { credentials: "include" })
      .then(r => r.ok ? r.json() : null)
      .then(j => setDecisionLog(Array.isArray(j?.decisionLog) ? j.decisionLog : []))
      .catch(() => setDecisionLog([]));
  }, [logOpen, decisionLog]);
  // `atrFetch` is the state of the REQUEST; `atrBySym` is the state of each SYMBOL. They are not
  // the same thing and conflating them is what made four different problems render as one sentence.
  const [atrFetch, setAtrFetch] = useState({ status: "idle", asked: [] });
  useEffect(() => {
    // EVERY OPEN ROW, not only those with fills or levels. The old filter excluded any row with
    // neither — which is precisely a setup you have just added and are about to size. The stop
    // guard was therefore guaranteed to be blank on the one trade it exists to inform.
    const syms = [...new Set(rows
      .filter(r => derivePosition(r.fills || [], { multiplier: r.multiplier, side: r.side }).status !== "closed")
      .map(quoteSym).filter(Boolean))];
    // eslint-disable-next-line react-hooks/set-state-in-effect -- deliberate sync from storage, the network or a prop change; kept as is so behaviour does not change
    if (!syms.length) { setAtrFetch({ status: "idle", asked: [] }); return; }
    let cancelled = false;
    setAtrFetch({ status: "loading", asked: syms });
    fetch(`/api/atr?tickers=${encodeURIComponent(syms.join(","))}`, { credentials: "include" })
      .then(async r => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then(j => {
        if (cancelled) return;
        setAtrBySym(j && typeof j === "object" ? j : {});
        setAtrFetch({ status: "ok", asked: syms });
      })
      .catch(e => {
        // Swallowing this was the bug. A failed request is a DIFFERENT fact from a symbol with no
        // history, and the panel now says which — and says it is worth retrying.
        if (!cancelled) setAtrFetch({ status: "failed", asked: syms, error: String(e.message || e) });
      });
    return () => { cancelled = true; };
  }, [fetchKey]);   // eslint-disable-line

  // The chain for the underlying being added, fetched once the ticker settles. Best-effort: the
  // leg table works without it, the datalists are simply empty.
  // ── RESOLVE THE TICKER, THE WAY THE SIZER DOES ── through the quote feed, which reports the name
  // it settled on; a bare exchange code is tried with its suffixes (lib/commandBar.js
  // resolveCandidates) and the first that answers wins. Best-effort and never blocking: Add works
  // on the typed symbol if the feed says nothing.
  useEffect(() => {
    const sym = addSym.trim().toUpperCase();
    if (!sym || parsed.instrument === "option" || parsed.instrument === "spread") return undefined;
    let cancelled = false;
    const t = setTimeout(async () => {
      const cands = resolveCandidates(sym);
      const tried = [];
      for (const c of cands) {
        try {
          if (c.future) {
            const f = await fetch(`/api/atr?future=${encodeURIComponent(c.symbol)}`, { credentials: "include" }).then(r => r.json());
            if (cancelled) return;
            if (f?.ok) { setResolved({ for: sym, symbol: c.symbol, name: f.name || f.atr?.name || null, quoteType: "FUTURE", why: c.why, front: f.front?.code || null }); return; }
            tried.push(c.symbol);
            continue;
          }
          const a = await fetch(`/api/atr?tickers=${encodeURIComponent(c.symbol)}`, { credentials: "include" }).then(r => r.json());
          if (cancelled) return;
          const hit = a?.[c.symbol];
          if (hit && (hit.status === "ok" || hit.name)) { setResolved({ for: sym, symbol: c.symbol, name: hit.name || null, quoteType: hit.quoteType || null, why: c.why, price: hit.lastClose ?? null }); return; }
          tried.push(c.symbol);
        } catch { tried.push(c.symbol); }
      }
      if (!cancelled) setResolved({ for: sym, symbol: sym, unresolved: true, tried });
    }, 500);
    return () => { cancelled = true; clearTimeout(t); };
  }, [addSym, parsed.instrument]);
  useEffect(() => {
    if (addKind !== "option" && addKind !== "spread") return undefined;
    const sym = addSym.trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9.]{0,7}$/.test(sym)) return undefined;
    let cancelled = false;
    const t = setTimeout(() => {
      fetch(`/api/flex-sync?chain=${encodeURIComponent(sym)}`, { credentials: "include" })
        .then(r => r.ok ? r.json() : null)
        .then(j => { if (!cancelled) setChain(j?.ok ? { ...j, symbol: sym } : { ok: false, symbol: sym, reason: j?.reason || "no chain came back" }); })
        .catch(() => { if (!cancelled) setChain({ ok: false, symbol: sym, reason: "the chain lookup did not answer" }); });
    }, 500);
    return () => { cancelled = true; clearTimeout(t); };
  }, [addKind, addSym]);

  // Resolve one symbol to {atr, status, detail} — the request state and the per-symbol state
  // combined, in that order of precedence.
  const atrFor = (sym) => {
    if (atrFetch.status === "failed") return { atr: null, status: ATR_STATUS.FETCH_FAILED, detail: { symbol: sym, error: atrFetch.error } };
    if (!atrFetch.asked.includes(sym)) return { atr: null, status: ATR_STATUS.NOT_REQUESTED, detail: { symbol: sym } };
    const hit = atrBySym[sym];
    if (!hit) return { atr: null, status: atrFetch.status === "loading" ? ATR_STATUS.LOADING : ATR_STATUS.NOT_REQUESTED, detail: { symbol: sym } };
    if (hit.status === "ok") return { atr: hit.atr, status: ATR_STATUS.OK, detail: hit, summary: hit };
    return { atr: null, status: hit.status, detail: { symbol: sym, ...hit } };
  };
  const { rates: fxRates } = useMemo(() => ratesFrom(prices), [prices]);
  // WHICH RATE. Live spot from /api/prices, refreshed whenever prices are, EXCEPT where a row pins
  // one. Realised P&L is a historical fact: a HK trade closed in July booked a specific number of
  // dollars, and re-converting it at today's spot makes a finished result drift for as long as it
  // sits in the archive. So a row may carry `fxRate` — units of its own currency per 1 USD, the
  // same convention as the Yahoo quotes — and that wins for that row. Unrealised P&L is a live
  // number by nature and always uses spot.
  const rateForRow = (r) => numOrNull(r?.fxRate);
  const toBase = (v, r) => {
    const ccy = (typeof r === "string" ? r : r?.currency) || "USD";
    const pinned = typeof r === "string" ? null : rateForRow(r);
    return convert(v, ccy, baseCcy, pinned != null ? { ...fxRates, [ccy]: pinned } : fxRates);
  };
  // ── IBKR'S CLOSE, WHEN THE FEED HAS NOTHING (21 Oct) ──────────────────────
  // Yahoo prices the Dubai (DFM) listings and none of the Abu Dhabi (ADX) ones, so an ADX share
  // would sit unpriced: no value, no P&L, nothing in the book. The last IBKR statement carries a
  // close mark for every line it holds (the Flex note's `marks`, by row). A share row the feed
  // returns nothing for is valued at that mark, and the row says it is IBKR's close of that date —
  // a day old at best, never shown as live. A row with a live price never uses it.
  const statementMarkOf = (r) => statementMark(r, flexNote, { derivative: isDerivativeRow(r) });
  const underlyingPriceOf = (r) => prices?.[quoteSym(r)]?.price ?? statementMarkOf(r)?.price ?? null;

  // ── sizing context ──
  const numOrNull = (v) => (v == null || v === "" || !Number.isFinite(+v)) ? null : +v;
  const equityBase = numOrNull(settings.equity);
  const baseRisk = numOrNull(settings.baseRiskPct) ?? DEFAULT_BASE_RISK_PCT;
  const targetPct = numOrNull(settings.targetPct) ?? DEFAULT_TARGET_PCT;
  const mergedSizing = useMemo(() => {
    const out = {};
    for (const k of Object.keys(REGIME_SIZING)) {
      const ov = numOrNull(settings?.sizing?.[k]);
      out[k] = ov != null ? { ...REGIME_SIZING[k], mult: ov } : REGIME_SIZING[k];
    }
    return out;
  }, [settings?.sizing]);
  // `state` is the measured market state ({ probs, band }); with it the multiplier is the regime mix ×
  // conditions (lib/sizing.js regimeMultiplier). The CONSENSUS regime is only the fallback for when
  // the measured state has not loaded. Everything else on the console reads liveRegime.
  const regimeCtx = { regimeId: (consensusRegime || liveRegime)?.id, creditDanger, contested, pinnedDiverged: regimeDiverged, vintage: regimeVintage, sizing: mergedSizing, state: marketState };
  const rm = regimeMultiplier(regimeCtx);

  // ── derive everything from fills ──
  // TWO STAGES. The fills give quantity and cost (stage one). An option or spread row is then
  // VALUED at its combo mark, which comes from the greeks feed — and the feed is asked for exactly
  // the contracts the book holds, which stage one is what tells it. So the exposure book is read
  // between the two stages, and stage two prices every row: shares off the quote, options off the
  // feed's marks (lib/instruments.js markOf, which says when it fell back to a typed mark or the
  // last fill).
  // applyRolls runs BETWEEN the derive and the P&L: a rolled contract's entry is back-adjusted
  // through the legs behind it, so a percentage computed first would describe the contract rather
  // than the trade.
  const baseRows = useMemo(() => applyRolls(
    rows.map(r => ({ ...r, derived: derivePosition(r.fills || [], { multiplier: r.multiplier, side: r.side }) })),
  ), [rows]);
  // ── P4 — the three numbers, computed once and read by both the header and the panel ──
  // A spread hands the book one line per leg (lib/instruments.js exposureLines); a share row
  // passes through with its quote.
  const exposureRows = useMemo(
    () => baseRows.flatMap(r => exposureLines({ ...r, livePrice: isDerivativeRow(r) ? null : underlyingPriceOf(r) })),
    [baseRows, prices, flexNote]);   // eslint-disable-line
  // COMPUTED ONCE, USED IN BOTH — the tile reports the book, the sizer decides what may be added
  // to it, and two separate totals on one panel would let it refuse a trade against a number it
  // is not showing.
  // Every exposure figure in the base currency, at the live rate (unrealised P&L uses spot too).
  const exposureToBase = useCallback((v, ccy) => convert(v, ccy || "USD", baseCcy, fxRates), [baseCcy, fxRates]);
  const quoteSpots = useMemo(() => {
    const m = {};
    for (const r of baseRows) {
      if (!isDerivativeRow(r)) continue;
      const k = underlyingOf(r), px = underlyingPriceOf(r);
      if (k && px != null && m[k] == null) m[k] = px;
    }
    return m;
  }, [baseRows, prices, flexNote]);   // eslint-disable-line
  const bookX = useBookExposure(exposureRows, equityBase, cashBook, exposureToBase, settings.sizerExempt ?? null, quoteSpots);
  // THE BOOK, SUMMARISED FOR THE READ-ONLY SCREENS (lib/bookSnapshot.js): the Market State
  // playbooks and the stance card measure their stage against it. This browser's storage only.
  useEffect(() => { const snap = snapshotOf(bookX.book, baseRows); if (snap) writeSnapshot(snap); }, [bookX.book, baseRows]);
  const feedGreeks = bookX.live?.greeks || EMPTY_OBJ;
  const feedSpots = bookX.live?.spots || EMPTY_OBJ;
  const todayISO = new Date().toISOString().slice(0, 10);
  // THE PRICE A ROW IS VALUED AT. An option row's is its combo mark, unless the level asking
  // watches the underlying — lib/positions.js levelHits passes the level for exactly this.
  const priceOf = (r, lv) => {
    if (isDerivativeRow(r) && lv?.on !== "underlying") return markOf(r, { greeks: feedGreeks }).value;
    return underlyingPriceOf(r);
  };
  const nowMs = Date.now();
  const derivedRows = useMemo(() => baseRows.map(r => {
    const pnl = positionPnl(r.derived, priceOf(r));
    // ONE SUGGESTION, computed here rather than inside the row. The row renders it and the decision
    // log records it, and if each computed its own they could disagree — which would make the log
    // a record of a number that was never on screen.
    const price = priceOf(r);
    // The row's quote, for the venue's published size step — see `divisible` below.
    const q = prices?.[quoteSym(r)];
    const stopLevel = (r.levels || []).filter(l => l.at != null).find(l => l.kind === "stop");
    const mode = r.sizeMode || (stopLevel ? "risk" : "allocation");
    const equityInPos = equityBase == null ? null : convert(equityBase, baseCcy, r.currency || "USD", ratesFrom(prices).rates);
    const sug = sizeSuggestion({
      mode, equityInPos, price, stop: stopLevel?.at,
      multiplier: numOrNull(r.multiplier) || 1,
      baseRiskPct: baseRisk, targetPct: numOrNull(r.targetPct) ?? targetPct,
      regime: regimeCtx, heldQty: r.derived.qty || 0, tranches: numOrNull(r.tranches) || 1,
      sizing: mergedSizing,
      // Spot crypto is DIVISIBLE. Sized as whole units it returned 0 for BTC — a 1% budget on a
      // $200k book buys 0.25 of a coin, and flooring that to an integer is a sizer that cannot
      // size the position while looking like one that says the budget is too small.
      // The venue's own granularity when it has told us, a spot pair's fine step otherwise. 133 of
      // Hyperliquid's 233 markets are whole units only, so "crypto is divisible" is wrong for most
      // of them and a suggestion of 1,304.7 is not an order that can be placed.
      divisible: q?.sizeStep != null ? q.sizeStep < 1 : isSpotCrypto(r.symbol),
      ...(q?.sizeStep != null ? { step: q.sizeStep } : {}),
    });
    // The option block: legs, combo mark and its source, net delta, delta-notional, defined risk,
    // the hard exit date. Null on a share or futures row. The underlying's spot is the feed's,
    // else the quote's — stated in the block as which.
    const root = underlyingOf(r);
    const opt = isDerivativeRow(r)
      // NLV in the ROW's currency: deltaNotional is in it, so an HK option's % of NLV was ~7.8× too big.
      ? optionDerived(r, { greeks: feedGreeks, nlv: equityInPos, today: todayISO,
          spots: feedSpots[root] != null ? feedSpots : { ...feedSpots, [root]: underlyingPriceOf(r) } })
      : null;
    // WATCHING → OPEN → CLOSED → ARCHIVED, from the fills and the close stamp (lib/lifecycle.js).
    const state = stateOf(r, { now: nowMs });
    return { ...r, pnl, sug, sizeMode: mode, stopLevel: stopLevel || null, opt, state };
  }), [baseRows, prices, flexNote, feedGreeks, feedSpots, equityBase, baseRisk, targetPct, baseCcy, mergedSizing, liveRegime?.id, consensusRegime?.id, creditDanger, contested, regimeDiverged, todayISO]);   // eslint-disable-line

  const tabs     = useMemo(() => byState(derivedRows, { now: nowMs }), [derivedRows]);   // eslint-disable-line
  const setups   = tabs.WATCHING;
  // ── SEARCH ── one box across Watching, Open, Closed and the Archive; crypto has its own tab and
  // is not searched (lib/positionSearch.js). While a query is in the box the results replace the
  // tab's list; picking a tab clears it.
  const [bookQuery, setBookQuery] = useState("");
  const searching = bookQuery.trim() !== "";
  const found = useMemo(() => searchBook(tabs, bookQuery), [tabs, bookQuery]);
  const shownTab = searching ? null : bookTab;
  // "/" jumps to the box from anywhere on the console, as on GitHub or YouTube — unless the key is
  // being typed into a field, where it is just a slash.
  const searchRef = useRef(null);
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target;
      if (t?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t?.tagName || "")) return;
      const el = searchRef.current;
      if (!el) return;
      e.preventDefault();
      el.focus({ preventScroll: true });
      el.scrollIntoView({ block: "center", behavior: "smooth" });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const openPos  = tabs.OPEN;
  // A rolled-out contract is not a closed trade — it was replaced, and its P&L now sits inside the
  // position that replaced it. Listing it in the archive would count the same gain twice.
  const archivedAll = derivedRows.filter(r => r.derived.status === "closed" && !r.derived.rolledInto);
  // ── WHICH KIND, AND IN WHAT ORDER ──
  // The filter narrows EVERYTHING the archive shows — header figures, curve, periods and their
  // subtotals — so "Options" reads as an options record rather than a list beside book-wide numbers.
  // A kind that has no trades is never offered, and a remembered one that has since gone is ignored.
  const kindOfRow = (r) => archiveKindOf(r, { isOption: isOptionTrade, isCrypto: (x) => isCryptoAsset(x.symbol),
    isFuture: (x) => instrumentOf(x) === "future" });
  const kindCounts = archivedAll.reduce((m, r) => { const k = kindOfRow(r); m[k] = (m[k] || 0) + 1; return m; }, {});
  const kindNow = archKind !== "all" && kindCounts[archKind] ? archKind : "all";
  const archived = kindNow === "all" ? archivedAll : archivedAll.filter(r => kindOfRow(r) === kindNow);
  // ── THE ARCHIVE IS TWO RECORDS ───────────────────────────────────────────────────────────────
  // A crypto trade and an equity trade do not share a session, a settlement or a volatility
  // regime, so a single list sorted by close date invites a comparison between them that means
  // nothing. Grouped ONCE here and consumed by both the wide table and the narrow list, which
  // otherwise had every chance to disagree about what belonged where.
  //
  // Split only when both are present — the same rule the Discord card follows. A heading over an
  // all-equity archive is a label that never varies.
  // What a row may declare it was rolled out of: a FINISHED contract in the same symbol that no
  // other row has already claimed. Restricting it to the same symbol is not pedantry — a roll is
  // the same instrument in a later month, and offering the whole archive would make the commonest
  // mistake (picking an unrelated closed trade) the easiest one to make.
  const rollCandidates = useMemo(() => {
    const claimed = new Set(derivedRows.map(r => r.rolledFrom).filter(Boolean));
    const by = new Map();
    for (const r of derivedRows) {
      if (r.derived.status !== "closed") continue;
      const k = String(r.symbol || "").toUpperCase();
      by.set(k, [...(by.get(k) || []), r]);
    }
    return (row) => (by.get(String(row.symbol || "").toUpperCase()) || [])
      .filter(c => c.id !== row.id && (!claimed.has(c.id) || row.rolledFrom === c.id));
  }, [derivedRows]);
  // The archive's OWN numbers. It previously borrowed the book-wide summary, which is how a list of
  // closed trades came to report an unrealised figure — that was the open positions' mark-to-market
  // leaking in. Its realised total was book-wide too, and only matched by luck: the moment an OPEN
  // position books a partial exit, book realised and archive realised diverge.
  const archiveStats = useMemo(() => {
    const conv = archived.map(r => ({ r, v: toBase(r.derived.realized, r) }));
    const ok = conv.filter(c => c.v != null);
    const pcts = archived.map(r => r.derived.realizedPct).filter(v => v != null);
    return {
      realized: +ok.reduce((a, c) => a + c.v, 0).toFixed(2),
      wins: ok.filter(c => c.v > 0).length,
      losses: ok.filter(c => c.v < 0).length,
      winRate: ok.length ? Math.round((ok.filter(c => c.v > 0).length / ok.length) * 100) : null,
      avgPct: pcts.length ? +(pcts.reduce((a, b) => a + b, 0) / pcts.length).toFixed(2) : null,
      // The same returns three ways — equal-weighted, median, and on the money (lib/archive.js).
      ret: returnStats(archived, { toBase, labelOf: (r) => r.symbol }),
      // Options apart: a premium sized to be lost is not a share trade that went badly (lib/archive.js).
      split: splitReturns(archived, { toBase, labelOf: (r) => r.symbol, isOption: isOptionTrade }),
      counted: ok.length, unconverted: conv.length - ok.length,
      // Every non-base currency in the archive and the rate each one was converted at.
      ccys: [...new Set(archived.map(r => r.currency || "USD"))].filter(c => c !== baseCcy).map(code => {
        const pinned = archived.some(r => (r.currency || "USD") === code && numOrNull(r.fxRate) != null);
        const one = archived.find(r => (r.currency || "USD") === code && numOrNull(r.fxRate) != null);
        return { code, rate: pinned ? numOrNull(one.fxRate) : fxRates[code] ?? null, pinned };
      }),
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- deps deliberately narrowed: the omitted values derive from the listed ones, or adding them would re-fire the effect
  }, [archived, fxRates, baseCcy]);
  // ── PERIODS, EACH CARRYING ITS OWN SUBTOTAL ──────────────────────────────────────────────────
  // Every period is listed whether or not its rows are shown, so five years reads as sixty header
  // lines with a number on each rather than as a thousand rows. Subtotals go through toBase for the
  // same reason the archive total does: a HKD figure summed into a USD total is a different number,
  // so a row with no rate is counted apart rather than added at face value.
  const periods = useMemo(
    () => archivePeriods(archived, { grain, realisedOf: (r) => toBase(r.derived.realized, r) }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- deps deliberately narrowed: the omitted values derive from the listed ones, or adding them would re-fire the effect
    [archived, grain, fxRates, baseCcy]);
  // ── THE PERPS THE VENUE SAYS ARE OPEN ────────────────────────────────────────────────────────
  // livePositions is keyed by coin because every consumer looks one up; the section below wants
  // the list. `trackedPerps` is which of them the BOOK knows about, so a position held on the
  // exchange and absent from the console can say so rather than being invisible.
  const livePerps = useMemo(() => Object.values(livePositions || {}), [livePositions]);
  const trackedPerps = useMemo(
    () => new Set(rows.map(r => hlPerpCoin(r.symbol)).filter(Boolean)),
    [rows]);

  const isOpen = (p) => periodOpen[p.key] ?? p.open;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- deps deliberately narrowed: the omitted values derive from the listed ones, or adding them would re-fire the effect
  const shownPeriods = useMemo(() => periods.map(p => ({ ...p, shown: isOpen(p) })), [periods, periodOpen]);
  const hidden = useMemo(
    () => hiddenSummary(shownPeriods.map(p => ({ ...p, open: p.shown })), (r) => toBase(r.derived.realized, r)),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- deps deliberately narrowed: the omitted values derive from the listed ones, or adding them would re-fire the effect
    [shownPeriods, fxRates, baseCcy]);

  // eslint-disable-next-line react-hooks/exhaustive-deps -- deps deliberately narrowed: the omitted values derive from the listed ones, or adding them would re-fire the effect
  const curve    = useMemo(() => archiveCurve(archived, derivedRows, toBase), [derivedRows, fxRates, baseCcy, kindNow]);

  // ── currency, taken from the exchange rather than assumed ──
  // Every new row was seeded USD, so a non-US listing was valued in the wrong unit until someone
  // caught it by hand. Only rows with NOTHING recorded against them are adopted — once fills exist
  // or the picker has been touched, the row is left alone and the row itself warns instead.
  useEffect(() => {
    const fixes = rows.filter(r => resolveRowCurrency({
      rowCcy: r.currency, quoteCcy: prices?.[quoteSym(r)]?.currency,
      hasFills: (r.fills || []).length > 0, userSet: !!r.ccySet,
    }).action === "adopt");
    if (!fixes.length) return;
    const patch = new Map(fixes.map(r => [r.id, prices[quoteSym(r)].currency]));
    // eslint-disable-next-line react-hooks/set-state-in-effect -- deliberate sync from storage, the network or a prop change; kept as is so behaviour does not change
    setRows(p => p.map(r => patch.has(r.id) ? { ...r, currency: patch.get(r.id) } : r));
    touch();
  }, [rows, prices]);

  // ── level alerts (poll cadence — checked whenever prices refresh) ──
  const hits = useMemo(() => levelHits(derivedRows.filter(r => r.derived.status !== "closed"), priceOf), [derivedRows, prices, feedGreeks]);   // eslint-disable-line
  useEffect(() => {
    if (!settings.alertsEnabled || typeof Notification === "undefined" || Notification.permission !== "granted") return;
    for (const h of hits) {
      const key = `${h.position.id}:${h.level.kind}:${h.level.at}`;
      if (notifiedRef.current.has(key)) continue;
      notifiedRef.current.add(key);
      const what = h.level.on === "underlying" ? "underlying" : isDerivativeRow(h.position) ? "combo mark" : "live";
      const name = h.position.opt ? `${h.position.symbol} ${h.position.opt.label}` : h.position.symbol;
      try { new Notification(`${name} — ${h.level.kind} level`, { body: `${h.level.kind} ${h.level.at}${h.level.to ? "–" + h.level.to : ""} · ${what} ${h.price}` }); } catch { /* ignore */ }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- deps deliberately narrowed: the omitted values derive from the listed ones, or adding them would re-fire the effect
  }, [hits, settings.alertsEnabled]);

  // ── KEYBOARD ──
  // n · new trade (the command bar) — f · the selected card's entry row — ← → · the tabs —
  // Esc · clear the draft and fold the card. Enter is the entry row's own. Nothing fires while
  // typing in a field, except Esc, which is what you press to stop typing.
  const expandedRef = useRef(expanded); expandedRef.current = expanded;
  const tabRef = useRef(bookTab); tabRef.current = bookTab;
  useEffect(() => {
    const onKey = (e) => {
      const t = e.target;
      const typing = t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);
      if (e.key === "Escape") { setFillFor(null); if (typing) t.blur(); else setExpanded(null); return; }
      if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "n") { e.preventDefault(); cmdRef.current?.focus(); cmdRef.current?.scrollIntoView({ block: "center" }); return; }
      if (e.key === "f") {
        const id = expandedRef.current; if (!id) return;
        const el = document.querySelector(`[data-row="${String(id).replace(/"/g, '\\"')}"] label[data-entry="qty"] input`);
        if (el) { e.preventDefault(); el.focus(); el.scrollIntoView({ block: "center" }); }
        return;
      }
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        const i = BOOK_TABS.findIndex(x => x.id === tabRef.current);
        const n = (i + (e.key === "ArrowRight" ? 1 : BOOK_TABS.length - 1)) % BOOK_TABS.length;
        setBookTab(BOOK_TABS[n].id);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);   // eslint-disable-line

  // ── mutations ──
  // ── ADD, FROM THE COMMAND LINE ──
  // With a fill the card is created OPEN; without, WATCHING. An option or spread takes its legs
  // from the table; typed with none, it is created WATCHING with the empty table open on the card,
  // which is the brief's "SOFI long spread" case.
  const addRow = () => {
    setAddErr(null);
    if (parsed.baseError || !parsed.symbol) { setAddErr(parsed.baseError || parsed.error); return; }
    if (addFill.state === "incomplete" || addFill.state === "invalid") return;   // the prompt is on screen
    const fq = addFill.state === "open" ? addFill.qty : null, fp = addFill.state === "open" ? addFill.price : null;
    // BOOK V2 LIVE: a position is IBKR's to book. A fill typed here would be closed again by the next
    // statement, so only a watch setup (no fill) can be added.
    if (bookLive && fq != null) { setAddErr("Positions come from IBKR now: trade it and the next statement books it. Add it here without a fill to watch it."); return; }
    const sym = (resolved?.for === addSym && !resolved.unresolved ? resolved.symbol : addSym).toUpperCase();
    let made;
    if (addKind === "option" || addKind === "spread") {
      const typed = addLegs.filter(l => l.strike !== "" || l.expiry !== "");
      if (!typed.length) {
        const id = `${sym}-${Math.random().toString(36).slice(2, 8)}`;
        made = { row: { id, symbol: sym, underlying: sym, instrument: addKind, legs: [], side: sideOf(addSide) ?? DEFAULT_SIDE, currency: "USD", thesis: "", levels: [], fills: [], tags: [], multiplier: 100 }, opensAs: "WATCHING" };
      } else {
        made = optionRow({ underlying: sym, legs: addLegs, side: addSide, qty: fq, price: fp, date: addDate });
        if (!made.error) made.opensAs = made.row.fills.length ? "OPEN" : "WATCHING";
      }
    } else {
      made = commandRow({ ...parsed, qty: fq, price: fp, error: null }, { resolved: resolved?.for === addSym && !resolved.unresolved ? resolved : null, date: addDate });
    }
    if (made.error) { setAddErr(made.error); return; }
    setRows(p => [...p, made.row]);
    setCmd(""); setFillQty(""); setFillPrice(""); fillFromBar.current = false;
    setAddLegs([blankLeg()]); setExpanded(made.row.id); touch();
    setBookTab(made.opensAs === "OPEN" ? "OPEN" : "WATCHING");
  };
  const upd = (id, patch) => { setRows(p => p.map(r => r.id === id ? { ...r, ...patch } : r)); touch(); };
  // Accept the broker's cost basis on one row. The server does the recording (it holds the
  // statement); the row here takes the same figure so the editor shows it without a reload that
  // would clobber unsaved edits, and the banner is re-read.
  const acknowledge = async (id) => {
    setAckBusy(id); setAckMsg(null);
    try {
      const j = await fetch(`/api/flex-sync?apply=1&ack=${encodeURIComponent(id)}`, { credentials: "include" }).then(r => r.json());
      const done = (j?.acknowledged || []).find(a => a.id === id);
      const refused = (j?.refused || []).find(a => a.id === id);
      if (done) { upd(id, { costBasisAck: done.to }); setAckMsg({ ok: true, text: `Recorded IBKR's ${done.to} on the row — the console keeps ${done.from} as its own average` }); refreshLive(); }
      else setAckMsg({ ok: false, text: refused?.reason || j?.error || "nothing acknowledged" });
    } catch (e) { setAckMsg({ ok: false, text: String(e.message || e) }); }
    setAckBusy(null);
  };

  // ── REORDERING ────────────────────────────────────────────────────────────
  // The order lives in `rows` itself rather than in a separate list of ids, so it persists with
  // everything else and cannot drift out of step with the positions it describes. lib/reorder.js
  // holds the arithmetic; these only decide when to save.
  // Open lines on one underlying are drawn as one group, so they move as one (lib/reorder.js
  // moveGroupOnto); every other row — setups, closed rows — is its own group of one.
  const dropRow = (dragId, overId) => {
    const openIds = new Set(openPos.map(r => r.id));
    const groupKey = (r) => (openIds.has(r.id) ? `U:${underlyingOf(r)}` : `R:${r.id}`);
    setRows(p => { const n = moveGroupOnto(p, dragId, overId, groupKey); if (n !== p) touch(); return n; });
  };
  const [dragId, setDragId] = useState(null);
  // Which row the pointer is currently over, so the card can show WHERE the drop lands
  // rather than only that something is being dragged.
  const [overId, setOverId] = useState(null);
  const endDrag = () => { setDragId(null); setOverId(null); };

  // Open positions sort biggest-first by default and that rule earns its keep — the position
  // carrying most of the book is the one that most deserves a second look. So manual order is an
  // opt-in per section rather than a replacement: switching to Custom stops the sort and hands the
  // order over. Setups have no such rule and are always in your order.
  const openSort = ['manual', 'tag'].includes(settings.openSort) ? settings.openSort : 'size';
  const setOpenSort = (v) => { setSettings(s => ({ ...s, openSort: v })); touch(); };
  // Which groups the open list shows (tag, Cash, Untagged); empty = all.
  const openFilter = (Array.isArray(settings.openFilter) ? settings.openFilter : []).filter(g => LIST_GROUPS.includes(g));
  const setOpenFilter = (v) => { setSettings(s => ({ ...s, openFilter: v })); touch(); };
  // ── TAKE ME TO THAT CARD (2 Nov 2026) ──
  // The banner's "Record it" expanded the card and scrolled to it — when the card was on screen.
  // On another tab, behind a tag filter or a search, the form opened where nobody could see it and
  // the button seemed to do nothing. Now it switches to the card's tab, lifts a filter or search
  // that hides it, scrolls once the card has rendered, and always says what it did.
  const goToRow = (id, done) => {
    const dr = derivedRows.find(x => x.id === id);
    if (!dr) { setAckMsg({ ok: false, text: "that card is no longer in the console — Re-check" }); return; }
    const st = stateOf(dr, { now: Date.now() });
    if (bookQuery) setBookQuery("");
    if (bookTab !== tabFor(st)) setBookTab(st);
    if (st === "OPEN" && openFilter.length && filterByGroups([dr], openFilter).length === 0) setSettings(x => ({ ...x, openFilter: [] }));
    setExpanded(id);
    const sel = `[data-row="${String(id).replace(/["\\]/g, "\\$&")}"]`;
    let tries = 0;
    const seek = () => {
      const el = typeof document !== "undefined" ? document.querySelector(sel) : null;
      if (el) { el.scrollIntoView({ behavior: "smooth", block: "center" }); setAckMsg({ ok: true, text: done }); return; }
      if (++tries < 20) setTimeout(seek, 50);
      else setAckMsg({ ok: false, text: "couldn't bring that card on screen — find it under its tab and record the exit there" });
    };
    setTimeout(seek, 30);
  };
  // ── RE-CHECK AGAINST IBKR ── the banner's button and the sync chip both call this, so a sync is
  // always one click away — the banner itself only shows when the last run left something to do.
  const recheckIbkr = async () => {
    setRecheckBusy(true); setAckMsg(null);
    // STILL BUILDING IS NOT A FAILURE. IBKR builds the statement on request and a slow day
    // outlasts one call's ~45s; the server keeps the statement it asked for, so asking
    // again a little later collects it rather than starting over. Three tries, said plainly.
    try {
      for (let attempt = 1; attempt <= 3; attempt++) {
        const j = await fetch("/api/flex-sync?apply=1&trades=1", { credentials: "include" }).then(r => r.json());
        if (j?.retryable && attempt < 3) {
          setAckMsg({ ok: true, text: `IBKR is still building the statement — asking again in 30s (try ${attempt + 1} of 3)…` });
          await new Promise(r => setTimeout(r, 30000));
          continue;
        }
        setAckMsg({ ok: !j?.error, text: j?.error ? (j.retryable ? `IBKR is still building the statement after three tries — the morning run will pick it up, or try again in a few minutes (${j.error})` : j.error) : `re-checked against the ${j?.asOf || "latest"} statement` });
        break;
      }
      refreshLive();
    } catch (e) { setAckMsg({ ok: false, text: String(e.message || e) }); }
    setRecheckBusy(false);
  };
  // ── BOOK CHECK (lib/optionLedger.js) ── computed here from the cards themselves, so it shows the
  // moment there is something to fix — not only after a sync wrote a banner, which a quiet sync never
  // does (2 Nov 2026: the MSFT duplicates had nowhere to appear).
  const bookCheck = useMemo(() => ({
    same: sameTradeCards(rows, { asOf: new Date().toISOString().slice(0, 10) }),
    noEntry: entrylessCards(rows),
    staleHard: staleHardDates(derivedRows),
  }), [rows, derivedRows]);
  const keepCard = (group, keepId) => {
    const others = group.cards.map(x => x.id).filter(id => id !== keepId);
    const kept = group.cards.find(c => c.id === keepId);
    if (typeof window !== "undefined" && !window.confirm(`Keep ${group.root} ${kept?.label || ""} and delete the other ${others.length} card${others.length === 1 ? "" : "s"} for this trade?`)) return;
    setRows(p => p.filter(r => !others.includes(r.id))); touch();
    setAckMsg({ ok: true, text: `kept ${group.root} ${kept?.label || ""}; deleted ${others.length} duplicate card${others.length === 1 ? "" : "s"} — Save to cloud` });
  };
  const markSeparate = (group) => {
    const ids = group.cards.map(x => x.id);
    setRows(p => p.map(r => ids.includes(r.id) ? { ...r, notSameTradeAs: [...new Set([...(r.notSameTradeAs || []), ...ids.filter(x => x !== r.id)])] } : r)); touch();
    setAckMsg({ ok: true, text: `${group.root}: marked as separate trades — Save to cloud` });
  };
  // ── WHAT IBKR DID, RECORDED (lib/optionLedger.js) ──
  // Several fills from the statement — a sale then a buy-back, a spread closed and re-opened — are
  // facts, not decisions, so they go onto the card together: appended once (by id), with IBKR's
  // order ids, and the card's lifecycle follows what they did. A hand-typed entry the sync matched
  // to its order is stamped with that order's id on the way.
  const stampTradeIds = (rowId, adopt = []) => {
    const by = new Map((adopt || []).map(a => [a.fillId, String(a.tradeId)]));
    if (!by.size) return;
    setRows(p => p.map(r => r.id !== rowId ? r : { ...r, fills: (r.fills || []).map(f => (by.has(f.id) && !f.tradeId ? { ...f, tradeId: by.get(f.id) } : f)) }));
    touch();
  };
  const recordStatementFills = (rowId, fix, label) => {
    const r = rows.find(x => x.id === rowId); if (!r) return;
    const adopt = new Map((fix.adopt || []).map(a => [a.fillId, String(a.tradeId)]));
    const have = new Set((r.fills || []).map(f => f.id));
    const kept = (r.fills || []).map(f => (adopt.has(f.id) && !f.tradeId ? { ...f, tradeId: adopt.get(f.id) } : f));
    const add = (fix.fills || []).filter(f => !f.id || !have.has(f.id)).map(f => ({
      id: f.id || Math.random().toString(36).slice(2, 8), date: f.date, side: f.side, qty: f.qty, price: f.price,
      note: f.note || "from the IBKR statement", ...(f.tradeId ? { tradeId: String(f.tradeId) } : {}), ...(f.transfer ? { transfer: true } : {}) }));
    const fills = [...kept, ...add];
    const before = derivePosition(r.fills || [], { multiplier: r.multiplier, side: r.side });
    const after = derivePosition(fills, { multiplier: r.multiplier, side: r.side });
    // A LEG-OUT makes one card per leg; a ROLL makes the new card, or links the one the statement
    // already added (lib/optionLedger.js). Made once: a card whose id is already there is left alone.
    const ids = new Set(rows.map(x => x.id));
    const made = (fix.newRows || []).filter(n => n?.id && !ids.has(n.id)).map(n => ({ ...n,
      fills: (n.fills || []).map(f => ({ id: f.id, date: f.date, side: f.side, qty: f.qty, price: f.price, note: f.note || "",
        ...(f.tradeId ? { tradeId: String(f.tradeId) } : {}), ...(f.transfer ? { transfer: true } : {}) })) }));
    const link = fix.link && ids.has(fix.link.rowId) ? fix.link : null;
    setRows(p => [...p.map(x => x.id === rowId ? { ...x, fills, ...afterFill(before, after) }
      : link && x.id === link.rowId && !x.rolledFrom ? { ...x, rolledFrom: link.rolledFrom } : x), ...made]);
    touch();
    const extra = made.length ? ` — ${made.length} new card${made.length === 1 ? "" : "s"} (${made.map(n => n.id).join(", ")})` : link ? ` — linked ${link.rowId} as the roll` : "";
    setAckMsg({ ok: true, text: `recorded ${add.length} fill${add.length === 1 ? "" : "s"} from the statement on ${label}${after.status !== before.status ? ` — the card is now ${after.status}` : ""}${extra} — Save to cloud` });
    if (after.status !== before.status && !made.length) { setBookTab(after.status === "closed" ? "CLOSED" : after.status === "open" ? "OPEN" : "WATCHING"); }
    setExpanded(made[0]?.id || rowId);
  };

  // Replace one row with one row PER TRADE, in place so the order of the book is preserved. Each
  // new row inherits the thesis and levels but gets its own id and a date-range label, because from
  // here on they have separate lifecycles — one may be closed and archived while another runs. The
  // fills of each trade are collapsed at the same time: a closed trade collapses exactly, and an
  // open one is left alone if it would not, which collapseFills reports.
  const splitRow = (r, trips) => {
    const made = trips.map((fills, i) => {
      const c = collapseFills(fills, { multiplier: r.multiplier, side: r.side });
      const use = c.exact ? c.fills : fills;
      const d0 = use[0]?.date || "", d1 = use[use.length - 1]?.date || "";
      const closed = derivePosition(use, { multiplier: r.multiplier, side: r.side }).status === "closed";
      return {
        ...r,
        // An option card's symbol is its underlying: the contract goes in the id too, or two legs
        // opened the same day are split onto one id (lib/rowIds.js).
        id: fitId(`${r.symbol}-${(r.legs || []).map(l => `${l.right || ""}${l.strike ?? ""}`).join("")}${(r.legs || []).length ? "-" : ""}${(d0 || d1 || i).toString().replace(/-/g, "")}`, String(i)),
        trade: r.trade || (closed && d1 && d1 !== d0 ? `${d0.slice(5)} → ${d1.slice(5)}` : d0 ? `from ${d0.slice(5)}` : `trade ${i + 1}`),
        fills: use,
      };
    });
    setRows(p => p.flatMap(x => x.id === r.id ? made : [x]));
    setExpanded(null); touch();
  };

  // Collapse in place. Refused outright when it would move realised P&L — the button is already
  // hidden in that case, but a stale render must not be able to rewrite a trade's history.
  const collapseRow = (r, col) => {
    if (!col?.exact || !col.fills?.length) return;
    upd(r.id, { fills: col.fills });
  };
  const del = (id) => { setRows(p => p.filter(r => r.id !== id)); touch(); };
  const addLevel = (id, kind) => {
    const r = rows.find(x => x.id === id); if (!r) return;
    // ── A LEVEL ADDED AFTER THE EXIT IS A RECONSTRUCTION ──────────────────────
    // The archive is editable so a stop that was never typed in can be put back — without one
    // there is no risk unit, so a closed trade prints no R anywhere, and the console was the only
    // place that could supply it and the one place that would not let you.
    //
    // But a stop recorded now is not the same evidence as a stop recorded before the entry. One is
    // what you committed to; the other is what you remember committing to, written knowing how it
    // turned out. Both are worth having and they are not interchangeable, so the row carries which
    // it is rather than letting the R that follows look like it was always there.
    const closed = derivePosition(r.fills || [], { multiplier: r.multiplier, side: r.side }).status === "closed";
    // BLANK, not seeded at the live price. Seeding looked helpful and was actively wrong: a buy or
    // sell level AT the current price is hit the instant it is created, so every new level arrived
    // already flashing "⚡ level hit" and the row's alert state became meaningless. A level with no
    // price is inert by construction — `active` filters on `at != null` — and the row says so.
    upd(id, { levels: [...(r.levels || []), { id: Math.random().toString(36).slice(2, 8), kind, at: null, to: null, note: "",
      ...(closed ? { backfilled: new Date().toISOString().slice(0, 10) } : {}) }] });
  };
  // ── THE STOP'S HISTORY (lib/stops.js) ── once a row holds a fill, any change to the stop in
  // force — a new price, deleting it, turning it into another kind — records the stop the trade was
  // entered with (the first time) and logs the move, so R keeps measuring the risk actually taken.
  const stopPatch = (r, levels) => {
    const before = currentStop(r), after = currentStop({ levels });
    return stopChange(r, before?.at ?? null, after?.at ?? null, { today: new Date().toISOString().slice(0, 10), on: before?.on || null });
  };
  const updLevel = (id, lid, patch) => {
    const r = rows.find(x => x.id === id); if (!r) return;
    const levels = (r.levels || []).map(l => l.id === lid ? { ...l, ...patch } : l);
    upd(id, { levels, ...stopPatch(r, levels) });
  };
  const delLevel = (id, lid) => {
    const r = rows.find(x => x.id === id); if (!r) return;
    const levels = (r.levels || []).filter(l => l.id !== lid);
    upd(id, { levels, ...stopPatch(r, levels) });
  };
  // Typed by hand: a trade whose entry stop was never recorded (marked reconstructed).
  const updInitialStop = (id, at) => {
    const r = rows.find(x => x.id === id); if (!r) return;
    upd(id, setInitialStop(r, at, { today: new Date().toISOString().slice(0, 10), on: currentStop(r)?.on || null }));
  };
  // One entry point for every "record what I did" action. "stopped" is a SELL of the whole
  // position prefilled at the stop price — it is the most common exit and had no obvious path.
  // The entry row's draft. Typing into a card's row makes it THE draft — the pre-trade panel and
  // the decision log read the same object the form used to write.
  const draftFill = (r, patch) => setFillFor(f => (f?.rowId === r.id
    ? { ...f, ...patch }
    : { rowId: r.id, side: openSideFor(r.side), intent: "buy", qty: "", price: "", date: new Date().toISOString().slice(0, 10), note: "", hold: null, stopAt: null, ...patch }));
  const saveFill = () => {
    const f = fillFor; if (!f) return;
    const qty = +f.qty, price = +f.price;
    if (!Number.isFinite(qty) || qty <= 0 || !Number.isFinite(price)) { setSaveMsg("A fill needs a positive quantity and a price."); setTimeout(() => setSaveMsg(null), 4000); return; }
    const r = rows.find(x => x.id === f.rowId); if (!r) return;
    // ── THE THESIS FIRST ── held, not lost: the draft stays in the boxes and the prompt opens.
    if (!thesisOk(r.thesis)) { setFillFor(x => ({ ...x, needThesis: true })); setExpanded(r.id); return; }
    // ── CLOSING MORE THAN IS OPEN OPENS THE OTHER WAY ─────────────────────────
    // The fill engine clamps an oversell and warns, which is right for a typo and wrong for what
    // actually happened on AAPU 2026-09-11: a 300-share exit went out as 400 and was bought back
    // the same minute. Entered on one row, the clamp swallowed the extra 100 and then read the
    // buy-back as a new opening buy — a phantom long nobody held at a basis nobody paid.
    //
    // Split instead: this row closes at the size it held, and the excess opens a row in the other
    // direction. Two trades, because that is two trades — and it is the shape the broker's own
    // statement reconciles against, since both legs keep the prices that were actually traded.
    const held = derivePosition(r.fills || [], { multiplier: r.multiplier, side: r.side });
    const split = oversellSplit(held, { side: f.side, qty });
    // A fill opened from the statement keeps IBKR's order id, so the next sync knows it by id.
    const mkFill = (q) => ({ id: Math.random().toString(36).slice(2, 8), date: f.date, side: f.side, qty: q, price, note: f.note || "", ...(f.tradeId && !split ? { tradeId: String(f.tradeId) } : {}) });
    const fills = [...(r.fills || []), mkFill(split ? split.closeQty : qty)];
    // A LIFECYCLE CHANGE needs saying out loud. Selling the last unit moves the row out of Open
    // positions and into a section that is collapsed by default, so with no announcement the row
    // simply disappeared — indistinguishable from having deleted it, on the one action in the tab
    // that is hardest to undo.
    const before = derivePosition(r.fills || [], { multiplier: r.multiplier, side: r.side });
    const after = derivePosition(fills, { multiplier: r.multiplier, side: r.side });

    // ── THE DECISION, CAPTURED WITH NO TYPING ────────────────────────────────
    // Everything it records is already on screen at this moment: the suggestion, the fill, the
    // row's stop, the regime, how the last closed trade went. Written here rather than on the
    // cloud save, because a fill recorded and never synced is still a decision that was taken.
    // Fire-and-forget: the log must never be able to block recording a fill.
    try {
      const derivedRow = derivedRows.find(x => x.id === f.rowId);
      const entry = decisionEntry({
        row: r, derived: before, pnl: derivedRow?.pnl,
        fill: { side: f.side, qty, price },
        suggestion: derivedRow?.sug ?? null,
        regime: regimeCtx, intent: f.hold || null,
        prevClosedWasWin: lastClosedWasWin(derivedRows),
        reason: f.note || null,
        // P1 → P3. What was lit at the moment of the decision, recorded beside what was done
        // about it. Neither number means anything alone: a red guard on a trade that worked and a
        // red guard on one that did not are the same record until there are enough of both.
        guards: guardPanel ? guardStates(guardPanel) : null,
        guardWorst: guardPanel?.worst ?? null,
        guardBreached: guardPanel?.breached ?? null,
      });
      fetch("/api/manual-entry", {
        method: "POST", headers: { "Content-Type": "application/json" }, credentials: "include",
        body: JSON.stringify({ decision: entry }),
      }).catch(() => { /* the fill is recorded either way */ });
    } catch { /* never let logging break the thing being logged */ }

    // The close stamp (24h to the archive) and any hand decision, from what the fill did.
    upd(f.rowId, { fills, ...afterFill(before, after) });
    if (split) {
      // A NEW ROW, NOT A NEGATIVE QUANTITY. The excess is its own trade with its own direction, and
      // it inherits nothing from this one but the ticker and the contract size — no thesis, no
      // levels, no tags. Its opening fill is the same price and date, because it is the same fill.
      const id = `${r.symbol}-${Math.random().toString(36).slice(2, 8)}`;
      setRows(p => [...p, {
        id, symbol: r.symbol, side: split.side, currency: r.currency || "USD",
        thesis: "", levels: [], tags: [], label: `${fillVerb(split.side).open} from an oversell on ${f.date}`,
        ...(r.multiplier ? { multiplier: r.multiplier, margined: !!r.margined } : {}),
        fills: [{ id: Math.random().toString(36).slice(2, 8), date: f.date, side: split.fillSide,
                  qty: split.excessQty, price, note: `the ${qty} closed only ${split.closeQty} — this is the excess` }],
      }]);
      setExpanded(id);
      setSaveMsg(`${qty} closed the ${split.closeQty} held — the other ${split.excessQty} opened a ${SIDE_LABEL[split.side]} row at ${price}.`);
      setTimeout(() => setSaveMsg(null), 9000);
    }
    setFillFor(null);
    if (after.status !== before.status) {
      setMoved({
        id: f.rowId, symbol: r.symbol, to: after.status, currency: r.currency,
        realized: after.realized, realizedPct: after.realizedPct,
      });
      // Follow the card to its new tab, so it does not simply vanish from the one you were on.
      setBookTab(after.status === "closed" ? "CLOSED" : after.status === "open" ? "OPEN" : "WATCHING");
      setExpanded(f.rowId);
    }
  };
  // Archive by hand, or bring an archived card back — to CLOSED, never to OPEN.
  const archiveRow = (id) => { upd(id, archivePatch()); setBookTab("ARCHIVED"); };
  const restoreRow = (id) => { upd(id, restorePatch()); setBookTab("CLOSED"); setExpanded(id); };
  // ── THE TRADE NOT TAKEN ──
  // A log of executions can measure how often a guard was ignored but never how often one worked,
  // because the trade you talked yourself out of leaves no trace anywhere else in this system.
  // This is that trace: same panel state, same book conditions, action 'declined'.
  const declineFill = () => {
    const f = fillFor; if (!f) return;
    const r = rows.find(x => x.id === f.rowId);
    try {
      const dr = derivedRows.find(x => x.id === f.rowId);
      const entry = decisionEntry({
        row: r, derived: dr?.derived, pnl: dr?.pnl,
        fill: { side: f.side, qty: numOrNull(f.qty), price: numOrNull(f.price) },
        suggestion: dr?.sug ?? null, regime: regimeCtx, intent: f.hold || null,
        prevClosedWasWin: lastClosedWasWin(derivedRows),
        reason: f.note || null, action: "declined",
        guards: guardPanel ? guardStates(guardPanel) : null,
        guardWorst: guardPanel?.worst ?? null, guardBreached: guardPanel?.breached ?? null,
      });
      fetch("/api/manual-entry", {
        method: "POST", headers: { "Content-Type": "application/json" }, credentials: "include",
        body: JSON.stringify({ decision: entry }),
      }).catch(() => { /* the decision still stands whether or not it synced */ });
    } catch { /* never let logging break anything */ }
    setFillFor(null);
    setSaveMsg("Logged as declined — no fill recorded.");
    setTimeout(() => setSaveMsg(null), 5000);
  };

  // Delete a fill, with undo. The fill is kept in the toast for twelve seconds; putting it back is
  // one click, and the row's state follows the fills either way (deleting the closing fill reopens
  // the card, undoing that closes it again).
  const delFill = (rowId, fid) => {
    const r = rows.find(x => x.id === rowId); if (!r) return;
    const fill = (r.fills || []).find(f => f.id === fid); if (!fill) return;
    const before = derivePosition(r.fills || [], { multiplier: r.multiplier, side: r.side });
    const fills = (r.fills || []).filter(f => f.id !== fid);
    const after = derivePosition(fills, { multiplier: r.multiplier, side: r.side });
    upd(rowId, { fills, ...afterFill(before, after) });
    setUndo({ rowId, fill, symbol: r.symbol, at: Date.now() });
    // Follow the card: deleting the closing fill reopens it, and a card that moves tabs without
    // you is a card that looks deleted.
    if (after.status !== before.status) { setBookTab(after.status === "closed" ? "CLOSED" : after.status === "open" ? "OPEN" : "WATCHING"); setExpanded(rowId); }
  };
  // A fill the broker had and the console did not (src/FillAudit.jsx). History, not a decision, so
  // no decision-log entry — only the fill, and the lifecycle change it causes.
  const addBrokerFill = (rowId, fill) => {
    const r = rows.find(x => x.id === rowId); if (!r) return;
    if ((r.fills || []).some(f => f.tradeId && f.tradeId === fill.tradeId)) return;
    const before = derivePosition(r.fills || [], { multiplier: r.multiplier, side: r.side });
    const fills = [...(r.fills || []), fill];
    const after = derivePosition(fills, { multiplier: r.multiplier, side: r.side });
    upd(rowId, { fills, ...afterFill(before, after) });
  };
  const addBrokerRow = (row) => {
    if (rows.some(x => x.id === row.id)) return;
    setRows(p => [...p, { ...row, ...archivePatch() }]); touch();
  };
  // ── ROLLBACK ── a named copy of the console as this browser holds it, kept beside the live one.
  const takeSnapshot = async (label) => {
    try {
      const r = await fetch("/api/manual-entry", { method: "POST", headers: { "Content-Type": "application/json" }, credentials: "include",
        body: JSON.stringify({ consoleSnapshot: { label, console: { rows, settings } } }) });
      const j = await r.json().catch(() => ({}));
      if (r.ok && j?.snapshot?.stored === "kv") { if (Array.isArray(j.snapshots)) setSnapshots(j.snapshots); return { ok: true, snapshot: j.snapshot }; }
      return { ok: false, error: j?.error || (j?.snapshot?.stored === "none" ? "cloud storage is not configured" : `HTTP ${r.status}`) };
    } catch (e) { return { ok: false, error: e.message || String(e) }; }
  };
  const restoreSnapshot = async (label) => {
    try {
      const r = await fetch(`/api/manual-entry?snapshot=${encodeURIComponent(label)}`, { credentials: "include", cache: "no-store" });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j?.snapshot) return { ok: false, error: j?.error || `HTTP ${r.status}` };
      setRows(normalizeRows(backfillMultipliers(j.snapshot.rows || []).rows).rows);
      setSettings(s => ({ ...s, ...(j.snapshot.settings || {}) }));
      touch();
      return { ok: true, rows: (j.snapshot.rows || []).length };
    } catch (e) { return { ok: false, error: e.message || String(e) }; }
  };
  // Removes exactly what the carry-over wrote (lib/fillAudit.js undoCarryOver), re-deriving the
  // lifecycle of each row it touched.
  const undoCarry = () => {
    const u = undoCarryOver(rows);
    if (!u.removedRows && !u.removedFills) return u;
    const was = new Map(rows.map(r => [r.id, r]));
    setRows(u.rows.map(r => {
      if (!u.touched.includes(r.id)) return r;
      const prev = was.get(r.id);
      const before = derivePosition(prev.fills || [], { multiplier: r.multiplier, side: r.side });
      const after = derivePosition(r.fills || [], { multiplier: r.multiplier, side: r.side });
      return { ...r, ...afterFill(before, after) };
    }));
    touch();
    return u;
  };
  const undoDel = () => {
    const u = undo; if (!u) return;
    const r = rows.find(x => x.id === u.rowId); if (!r) { setUndo(null); return; }
    const fills = [...(r.fills || []), u.fill];
    const before = derivePosition(r.fills || [], { multiplier: r.multiplier, side: r.side });
    const after = derivePosition(fills, { multiplier: r.multiplier, side: r.side });
    upd(u.rowId, { fills, ...afterFill(before, after) });
    setUndo(null);
    if (after.status !== before.status) { setBookTab(after.status === "closed" ? "CLOSED" : after.status === "open" ? "OPEN" : "WATCHING"); setExpanded(u.rowId); }
  };
  useEffect(() => {
    if (!undo) return undefined;
    const t = setTimeout(() => setUndo(null), 12000);
    return () => clearTimeout(t);
  }, [undo]);

  // EVERY CONSOLE SAVE GOES THROUGH HERE, so every one names the revision it was made from and
  // picks up the one it wrote. `force` is the conflict banner's "overwrite": the same save, made
  // deliberately against the revision the server now holds.
  const postConsole = async (rowsOut, { force = false } = {}) => {
    const baseRev = force && conflict ? conflict.current : serverRev;
    const res = await fetch("/api/manual-entry", {
      method: "POST", headers: { "Content-Type": "application/json" }, credentials: "include",
      body: JSON.stringify({ console: { rows: rowsOut, settings, ...(baseRev != null ? { baseRev } : {}) } }),
    });
    const j = await res.json().catch(() => null);
    if (res.ok) {
      if (Number.isInteger(j?.console?.rev)) setServerRev(j.console.rev);
      setConflict(null);
    } else if (res.status === 409) {
      setDirty(true);   // the banner that carries the conflict is the unsaved one
      // Never read the server copy (the load failed): say that, not "an older version".
      const neverRead = serverRev == null && j?.console?.reason === "no-revision";
      setConflict({ current: j?.console?.rev ?? null, updatedAt: j?.console?.updatedAt || null, reason: j?.console?.reason || null,
        text: neverRead ? "Not saved — this tab never read the server's copy (the load failed), so saving could overwrite a newer one. Reload the page, then save again; your edits are kept in this browser."
                        : (j?.error || "Not saved — the console changed since this page loaded it.") });
    }
    return { res, j };
  };
  const saveCloud = async (opts) => {
    const force = opts?.force === true;
    setSaving(true); setSaveMsg(null);
    try {
      const { res, j } = await postConsole(rows, { force });
      if (res.ok) {
        const stored = j?.console?.stored;
        setDirty(false);
        setSaveMsg(stored === "kv" ? (force ? "Overwrote the newer copy ✓" : "Synced across devices ✓") : stored === "none" ? "Saved in this browser only — sync not configured." : "Saved ✓");
        if (stored) setKvOn(stored === "kv");
      } else if (res.status === 409) setSaveMsg("Not saved — see the banner (kept locally).");
      else if (res.status === 401) setSaveMsg("Log in to sync (kept locally).");
      else setSaveMsg(`Save failed (${res.status}) — kept locally.`);
    } catch { setSaveMsg("Save failed — kept locally."); }
    setSaving(false); setTimeout(() => setSaveMsg(null), 6000);
  };

  // ── JOURNAL DRAFTS ──
  // Confirm writes the row the ordinary way — into the console state, then the same wholesale save
  // every edit uses — and only once that save lands is the draft taken off the list. A failed save
  // leaves the draft where it was, so nothing is lost between the two.
  const resolveJournal = async (body) => {
    const res = await fetch("/api/manual-entry", { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ journalDraft: body }) });
    const j = await res.json().catch(() => null);
    if (res.ok && j?.journal?.drafts) setJournal(x => ({ ...(x || {}), drafts: j.journal.drafts }));
    return { ok: res.ok, error: j?.journal?.error };
  };
  const confirmDraft = async (draft, edits) => {
    // Two legs closed together whose row now holds enough to pair them: a sync makes them one close
    // (lib/journalInbox.js pairWaiting) — confirming one alone would split the trade instead.
    const w = pairWaiting(draft, journal?.drafts || [], rows);
    if (w) { setJournalMsg({ err: true, text: `Press Sync now first — this leg and its partner become one close of ${w.qty} on ${w.rowId}.` }); return; }
    const r = applyDraft(rows, draft, edits, { today: new Date().toISOString().slice(0, 10) });
    if (r.error) { setJournalMsg({ err: true, text: r.error }); return; }
    setJournalBusy(true); setJournalMsg(null);
    try {
      setRows(r.rows);
      const { res } = await postConsole(r.rows);
      if (!res.ok) { touch(); setJournalMsg({ err: true, text: res.status === 409 ? "Row kept locally, not synced — the console changed since this page loaded it (see the banner). The draft stays until it is." : `Row kept locally, not synced (${res.status}) — the draft stays until it is.` }); return; }
      setDirty(false);
      const done = await resolveJournal({ id: draft.id, action: "confirm" });
      setJournalMsg(done.ok ? r.message ? { text: r.message } : { text: `${r.how === "amended" ? "Rule change applied to" : r.how === "annotated" ? "Note attached to" : r.how === "adopted" ? "Matched your hand entry on" : r.how === "added" ? "Fill added to" : "Opened"} ${r.rowId} ✓` } : { err: true, text: done.error || "Saved; the draft could not be cleared." });
      const target = r.rows.find(x => x.id === r.rowId);
      if (target) { setBookTab(derivePosition(target.fills || [], { multiplier: target.multiplier, side: target.side }).status === "closed" ? "CLOSED" : "OPEN"); setExpanded(r.rowId); }
    } finally { setJournalBusy(false); }
  };
  // CONFIRM ALL EXACT MATCHES. Every row written the ordinary way — each draft applied in turn to the
  // console's rows, ONE save — and only once that save lands are the drafts taken off the list, in
  // one write that logs each confirmation with `bulk: true`. A draft that cannot be applied is left
  // as it was and named; the rest go through.
  const confirmMany = async (list) => {
    let next = rows; const done = [], skipped = [];
    for (const d of list) {
      if (pairWaiting(d, journal?.drafts || [], next)) { skipped.push(`${d.fill?.label || d.id}: press Sync now first — it pairs with its other leg`); continue; }
      const r = applyDraft(next, d, {}, { today: new Date().toISOString().slice(0, 10) });
      if (r.error) { skipped.push(`${d.fill?.label || d.id}: ${r.error}`); continue; }
      next = r.rows; done.push(d.id);
    }
    if (!done.length) { setJournalMsg({ err: true, text: `Nothing confirmed — ${skipped.join("; ")}` }); return; }
    setJournalBusy(true); setJournalMsg(null);
    try {
      setRows(next);
      const { res } = await postConsole(next);
      if (!res.ok) { touch(); setJournalMsg({ err: true, text: res.status === 409 ? "Rows kept locally, not synced — the console changed since this page loaded it (see the banner). The drafts stay until they are." : `Rows kept locally, not synced (${res.status}) — the drafts stay until they are.` }); return; }
      setDirty(false);
      const r2 = await fetch("/api/manual-entry", { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ journalDraft: { action: "confirm-many", ids: done } }) });
      const j = await r2.json().catch(() => null);
      if (r2.ok && j?.journal?.drafts) setJournal(x => ({ ...(x || {}), drafts: j.journal.drafts }));
      setJournalMsg(r2.ok
        ? { text: `${done.length} confirmed ✓${skipped.length ? ` · ${skipped.length} left one by one (${skipped.join("; ")})` : ""}` }
        : { err: true, text: j?.journal?.error || "Saved; the drafts could not be cleared." });
    } finally { setJournalBusy(false); }
  };
  // SYNC NOW — IBKR's same-day report, matched to the notes. Drafts only; the answer is one line.
  const syncNow = async () => {
    setSyncBusy(true); setSyncMsg(null);
    try {
      const res = await fetch("/api/flex-sync?tc=1", { method: "POST", credentials: "include" });
      const j = await res.json().catch(() => null);
      if (j?.journal) setJournal(j.journal);
      setSyncMsg({ err: !(res.ok && j?.ok), text: j?.line || `Sync now failed (${res.status}) — nothing changed.`, lag: j?.lag || null });
    } catch { setSyncMsg({ err: true, text: "Sync now could not reach the server — nothing changed." }); }
    setSyncBusy(false);
  };
  const dismissDraft = async (draft) => {
    setJournalBusy(true);
    const done = await resolveJournal({ id: draft.id, action: "dismiss" }).catch(() => ({ ok: false }));
    setJournalMsg(done.ok ? { text: "Dismissed ✓" } : { err: true, text: done.error || "Dismiss failed." });
    setJournalBusy(false);
  };
  const dropNote = async (note) => {
    setJournalBusy(true);
    try {
      const res = await fetch("/api/manual-entry", { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ journalDraft: { id: note.id, action: "drop-note" } }) });
      const j = await res.json().catch(() => null);
      if (res.ok && j?.journal) { setJournal(j.journal); setJournalMsg({ text: `Removed ${note.id} ✓` }); }
      else setJournalMsg({ err: true, text: j?.journal?.error || "Could not remove that note." });
    } catch { setJournalMsg({ err: true, text: "Could not remove that note." }); }
    setJournalBusy(false);
  };
  // A waiting note that describes a trade already held, turned into a rule change on that trade.
  const noteToAmend = async (note, rowId) => {
    setJournalBusy(true);
    try {
      const res = await fetch("/api/manual-entry", { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ journalDraft: { id: note.id, rowId, action: "note-to-amend" } }) });
      const j = await res.json().catch(() => null);
      if (res.ok && j?.journal) { setJournal(j.journal); setJournalMsg({ text: `Now a rule change on ${rowId} — confirm it under "Rule changes to confirm" ✓` }); }
      else setJournalMsg({ err: true, text: j?.journal?.error || "Could not turn that note into a rule change." });
    } catch { setJournalMsg({ err: true, text: "Could not turn that note into a rule change." }); }
    setJournalBusy(false);
  };
  const chooseDraft = async (draft, orderId) => {
    setJournalBusy(true);
    const done = await resolveJournal({ id: draft.id, action: "choose", orderId }).catch(() => ({ ok: false }));
    setJournalMsg(done.ok ? { text: "Fill chosen — now a draft to confirm." } : { err: true, text: done.error || "Could not choose that fill." });
    setJournalBusy(false);
  };

  // ── import / export ──
  const exportJson = () => JSON.stringify({ rows, settings }, null, 2);
  const doImport = (mode) => {
    setImportMsg(null);
    let p; try { p = JSON.parse(importTxt); } catch { setImportMsg({ err: "That is not valid JSON." }); return; }
    const incoming = Array.isArray(p?.rows) ? p.rows : Array.isArray(p?.watchlist) ? migrateV1(p.watchlist) : null;
    if (!incoming && !p?.settings) { setImportMsg({ err: "No rows or settings found in that payload." }); return; }
    if (incoming) {
      const clean = incoming.map(r => ({
        id: r.id || `${String(r.symbol || "").toUpperCase()}-${Math.random().toString(36).slice(2, 8)}`,
        _hadId: !!r.id,
        symbol: String(r.symbol || "").toUpperCase(), currency: (r.currency || "USD").toUpperCase(),
        thesis: r.thesis || "", trade: r.trade ? String(r.trade).slice(0, 40) : "",
        // A margined row with no multiplier is filled from the table rather than coerced to 1 —
        // `|| 1` on a futures contract is not a default, it is a specific wrong answer.
        multiplier: Number.isFinite(+r.multiplier) && +r.multiplier > 0 ? +r.multiplier
          : (multiplierFor(r.symbol, { margined: !!r.margined }).multiplier ?? 1),
        fxRate: Number.isFinite(+r.fxRate) && +r.fxRate > 0 ? +r.fxRate : null,
        margined: !!r.margined,
        quoteSymbol: r.quoteSymbol ? String(r.quoteSymbol).slice(0, 24) : "",
        rolledFrom: r.rolledFrom ? String(r.rolledFrom).slice(0, 48) : null,
        costBasisAck: Number.isFinite(+r.costBasisAck) && +r.costBasisAck > 0 ? +r.costBasisAck : null,
        levels: Array.isArray(r.levels) ? r.levels : [],
        fills: Array.isArray(r.fills) ? r.fills.map(f => (f && f.tradeId) ? { ...f, tradeId: String(f.tradeId).slice(0, 24) } : f) : [],
        tags: Array.isArray(r.tags) ? r.tags : [],
        tag: tagOf(r),
      })).filter(r => r.symbol);
      if (mode === "replace") setRows(clean.map(({ _hadId, ...r }) => r));
      else {
        // Merge on ROW ID, not on symbol. One symbol can legitimately hold several rows — two
        // separate METU trades, one archived and one open, are two trades and not one position —
        // so keying by symbol silently collapsed them into whichever arrived last. A payload
        // without ids (or with unrecognised ones) falls back to a symbol match ONLY when that
        // symbol is unambiguous; otherwise the row is added rather than overwriting a guess.
        const next = [...rows];
        const byId = new Map(next.map((r, i) => [r.id, i]));
        const symCount = new Map();
        for (const r of next) symCount.set(r.symbol, (symCount.get(r.symbol) || 0) + 1);
        // A row that brings its OWN id is that row: unknown here, it is added, never laid over another
        // row that happens to share its symbol (12 Nov: two MCL trades imported with ids both landed
        // on the one MCL row left on the console, and the second overwrote the first).
        for (const { _hadId, ...r } of clean) {
          let i = byId.has(r.id) ? byId.get(r.id) : -1;
          if (i < 0 && !_hadId && symCount.get(r.symbol) === 1) i = next.findIndex(x => x.symbol === r.symbol);
          if (i >= 0) next[i] = { ...next[i], ...r, id: next[i].id };
          else { byId.set(r.id, next.length); symCount.set(r.symbol, (symCount.get(r.symbol) || 0) + 1); next.push(r); }
        }
        setRows(next);
      }
      setImportMsg({ ok: `Loaded ${clean.length} row${clean.length === 1 ? "" : "s"}. Press “Save to cloud” to sync.` });
    }
    if (p.settings) setSettings(s => ({ ...s, ...p.settings }));
    touch(); setImportTxt("");
  };

  // ── presentation helpers ──
  const chip = (t, col, bg, bd) => <span style={{ background: bg, color: col, border: "1px solid " + bd, borderRadius: 6, padding: "1px 7px", fontSize: 11, fontWeight: 800, whiteSpace: "nowrap" }}>{t}</span>;
  const ccyChip = (ccy) => { if (ccy === baseCcy) return null; const r = fxRisk(ccy, baseCcy); return chip(ccy + (r.real ? "" : " 🔒"), r.real ? C.amber : C.mid, r.real ? C.aBg : C.bg, r.real ? C.aBdr : C.bdr); };
  const fitChip = (f) => f === "tailwind" ? chip("regime tailwind", C.green, C.gBg, P.green200) : f === "headwind" ? chip("fights regime", C.red, C.rBg, P.red200) : null;

  const nInput = (v, on, ph, w = 84) => <input value={v ?? ""} onChange={e => on(e.target.value)} placeholder={ph} inputMode="decimal" style={{ width: w, padding: "5px 8px", border: "1.5px solid " + C.bdr, borderRadius: 7, fontSize: 12.5, background: C.surf, color: C.text }} />;
  const kindCol = (k) => k === "buy" ? C.green : k === "sell" ? C.blue : C.red;
  const money = (v, ccy) => v == null ? "—" : fmtCcy(v, ccy);
  const pnlCol = (v) => v == null ? C.muted : v > 0 ? C.green : v < 0 ? C.red : C.mid;

  // A period's record as a SHAPE. "6↑ 1↓ · 86%" is three things to read and compare across months;
  // the bar is one, and the eye picks a bad month out of a stack of good ones without reading any
  // of them. The numbers stay beside it — the bar is a cue, not a replacement, and 86% of seven is
  // not 86% of seventy.
  const winBar = (wins, losses, w = 44) => {
    const n = (wins || 0) + (losses || 0);
    if (!n) return null;
    return (
      <span title={`${wins} up, ${losses} down`} aria-hidden="true"
            style={{ display: "inline-flex", width: w, height: 5, borderRadius: 3, overflow: "hidden",
                     background: C.bdr, verticalAlign: "middle", flex: "0 0 auto" }}>
        <span style={{ width: `${(wins / n) * 100}%`, background: C.green }} />
        <span style={{ width: `${(losses / n) * 100}%`, background: C.red }} />
      </span>
    );
  };

  // The caret, as something that looks pressable. It was a bare glyph in the text flow, which is
  // the only thing on the row that DOES anything and did not look like it.
  const caret = (open) => (
    <span style={{ display: "inline-flex", alignItems: "center", justifyContent: "center",
                   width: 16, height: 16, borderRadius: 5, background: C.surf,
                   border: "1px solid " + C.bdr, color: C.muted, fontSize: 9, flex: "0 0 auto" }}>
      {open ? "▾" : "▸"}
    </span>
  );

  // A level's live state: how far away, and whether it is currently hit.  // Everything the hoisted row components need from this closure, in one object. Recreated each
  // render, which is fine: the COMPONENT identities are stable, so React re-renders rather than
  // remounting, and focus is preserved.
  // The exposure book (bookX) is computed ABOVE, between the two derive stages — the option rows'
  // marks come out of it, so it cannot be read after them.
  // ── A SWING TRADE ON ITS FOURTH SESSION IS MOVED, AND THE LOG SAYS SO ──
  // Applied first (lib/bookExposure.js re-classifies it), told after: one note per symbol per
  // day into the decision log, fire-and-forget, remembered in settings so a reload does not
  // write it twice.
  const reclassified = bookX.book?.buckets?.reclassified;
  useEffect(() => {
    if (!Array.isArray(reclassified) || !reclassified.length) return;
    const today = new Date().toISOString().slice(0, 10);
    const noted = settings.swingNotes || {};
    const fresh = reclassified.filter(r => noted[r.symbol] !== today);
    if (!fresh.length) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- deliberate sync from storage, the network or a prop change; kept as is so behaviour does not change
    setSettings(x => ({ ...x, swingNotes: { ...(x.swingNotes || {}), ...Object.fromEntries(fresh.map(r => [r.symbol, today])) } }));
    touch();
    for (const r of fresh) {
      fetch("/api/manual-entry", { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision: { at: new Date().toISOString(), symbol: r.symbol, action: "reclassified", intent: `swing → position book (session ${r.sessionsHeld})` } }) })
        .catch(() => { /* the panel already says it */ });
    }
  }, [reclassified]);   // eslint-disable-line
  // OPENING fills only, flattened, for the sizer's intended-vs-actual reconciliation. A closing
  // fill has no suggested size to have overridden — the same filter lib/decisions.js applies, and
  // for the same reason: a sell is an open on a short and an exit on a long.
  const openingFills = useMemo(() => derivedRows.flatMap(r => {
    const opens = openSideFor(r?.derived?.side ?? r?.side);
    return (r?.derived?.fills || [])
      .filter(f => f?.side === opens && Number(f.qty) > 0 && (f.at || f.date))
      .map(f => ({ symbol: r.symbol, qty: Number(f.qty), at: f.at || `${f.date}T00:00:00Z` }));
  }), [derivedRows]);
  // How long each position was held, for the leveraged-ETF monthly line.
  const holds = useMemo(() => derivedRows.map(r => ({ symbol: r.symbol, firstDate: r.derived?.firstDate ?? null,
    lastDate: r.derived?.status === "closed" ? (r.derived?.lastDate ?? null) : null })), [derivedRows]);
  const coverage = useMemo(
    () => riskCoverage(exposureRows, { equityBase, rates: fxRates, base: baseCcy }),
    [exposureRows, equityBase, fxRates, baseCcy]);

  // ── P1 — everything the pre-trade panel needs, assembled where the state lives ──
  // Built here rather than inside the form because the form knows one row and half of these
  // questions are about the whole book. Recomputed as the quantity is typed, so the panel is a
  // live read on the trade being entered rather than on the one that was opened.
  const guardPanel = useMemo(() => {
    const r = fillFor ? rows.find(x => x.id === fillFor.rowId) : null;
    const dr = fillFor ? derivedRows.find(x => x.id === fillFor.rowId) : null;
    if (!fillFor || !r || !dr) return null;
    // ── AN ENTRY PANEL, AND ONLY FOR AN ENTRY ─────────────────────────────────
    // This read `fillFor.side !== "buy"`, which is the opening side of a LONG and the CLOSING side
    // of a short — so on a short row the panel was exactly inverted: silent on the sell that opens
    // or adds to the position, and lit on the buy that closes it. Observed on AAPU 2026-09-11,
    // covering a 100-share short: "Size vs suggested — 100 against a suggested 40" and "Add to a
    // loser — add #2 to a position 1.68% underwater", both printed over a fill that FLATTENED the
    // book. addToLoser() itself was already side-aware and correctly returned null; the panel
    // reached past it and asked the hypothetical-add question anyway.
    //
    // Nothing here has anything to say about a close. There is no sizing question when you are
    // getting out, and adding to a loser is the one thing a close cannot be.
    if (fillFor.side !== openSideFor(dr.derived?.side ?? r.side)) return null;
    const qty = numOrNull(fillFor.qty), price = numOrNull(fillFor.price) ?? priceOf(dr);

    // Notional AFTER this fill — the question is what you will be holding, not what you hold.
    const afterQty = (dr.derived?.qty || 0) + (qty || 0);
    const after = rowExposure({ ...r, livePrice: price }, { rates: fxRates, base: baseCcy, qty: afterQty, price });
    const addBase = rowExposure({ ...r, livePrice: price }, { rates: fxRates, base: baseCcy, qty: qty || 0, price }).notionalBase;

    const a = atrFor(quoteSym(r));
    const width = stopWidth({ price, stop: stopOf(r), atr: a.atr, status: a.status, detail: a.detail });

    // The most recent close of THIS instrument, wherever the row now lives.
    const closes = derivedRows
      .filter(x => x.symbol === r.symbol && x.derived?.status === "closed" && x.derived?.lastDate)
      .sort((a, b) => String(a.derived.lastDate).localeCompare(String(b.derived.lastDate)));
    const lastRow = closes[closes.length - 1];
    // The CLOSING fill, which on a short is the buy-back. (avgExit was already right for both, so
    // this only affected which single fill's price was used when several closed the trade.)
    const lastSell = lastRow ? [...(lastRow.derived.fills || [])].reverse().find(f => f.side === closeSideFor(lastRow.side)) : null;
    const lastClose = lastRow ? {
      at: `${lastRow.derived.lastDate}T23:59:59Z`, price: lastSell?.price ?? lastRow.derived.avgExit ?? null,
      realized: lastRow.derived.realized ?? null,
    } : null;

    // The previous closed trade anywhere in the account, and how big it was.
    const prevAll = derivedRows
      .filter(x => x.derived?.status === "closed" && !x.derived.rolledInto && x.derived.lastDate)
      .sort((a, b) => String(a.derived.lastDate).localeCompare(String(b.derived.lastDate)));
    const prev = prevAll[prevAll.length - 1];
    const prevClosed = prev ? {
      win: prev.derived.realized == null || prev.derived.realized === 0 ? null : prev.derived.realized > 0,
      size: prev.derived.bought ?? null, realized: prev.derived.realized ?? null, symbol: prev.symbol,
    } : null;

    return preTradeGuards({
      takenQty: qty, suggestedQty: dr.sug?.roomQty ?? dr.sug?.fullQty ?? null,
      notionalBase: after.notionalBase, equityBase,
      // Gross already counts this row at its CURRENT size, so only the increment is added.
      bookNotionalBase: coverage.gross.amount == null ? null : coverage.gross.amount + (addBase || 0),
      futuresNotionalBase: coverage.futures.amount, rows: coverage.futures.rows,
      width, lastClose, prevClosed,
      // The prospective fill is the one that ADDS to this position — a buy on a long, a sell on a
      // short. Hardcoded "buy", the panel could never light for a short being added to, and would
      // have lit for a cover, which reduces risk rather than compounding it.
      add: addToLoser({ derived: dr.derived, pct: dr.pnl?.unrealizedPct,
                        side: openSideFor(dr.derived?.side), fillPrice: price }),
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps -- deps deliberately narrowed: the omitted values derive from the listed ones, or adding them would re-fire the effect
  }, [fillFor, rows, derivedRows, atrBySym, atrFetch, equityBase, fxRates, baseCcy, coverage, prices]);

  const ctx = {
    prices, priceOf, liveRegime, expanded, setExpanded, upd, del, splitRow, collapseRow, addLevel, updLevel, delLevel, updInitialStop,
    delFill, draftFill, fillFor, setFillFor, saveFill, declineFill, archiveRow, restoreRow, sizeOpen, setSizeOpen, justMoved: moved?.id ?? null, drafts, setDraft, clearDraft, nInput, chip, ccyChip, fitChip, kindCol, money, pnlCol,
    equityBase, baseCcy, fxRates, regimeCtx, mergedSizing, baseRisk, targetPct, numOrNull,
    // Same-day fills the last statement did not contain, flagged on their fill (lib/sameDayFills.js).
    sameDayMissing: flexNote?.sameDay?.missing || [],
    // The last statement's close mark per row, and rows it found quoted off the wrong listing
    // (lib/listings.js) — for the row's WRONG-PRICE chip.
    flexMarks: flexNote?.marks || null, statementMarkOf,
    listingFixes: (flexNote?.needsYou || []).filter(n => n.quoteAs && n.id),
    // So a row can show the name the feed resolved its symbol to when the static map has none.
    atrFor,
    rollCandidates, guardPanel, coverage,
    // Real Hyperliquid positions, keyed by coin, when HYPERLIQUID_ADDRESS is configured. Null
    // otherwise, which is the ordinary case — the liquidation read falls back to its estimate and
    // says which it is showing.
    livePositions,
    dropRow, dragId, setDragId, overId, setOverId, endDrag,
    // The exposure book, for the per-underlying combined line; the underlying's own quote, for an
    // option row's second price.
    bookX, underlyingPriceOf, todayISO,
  };

  // ── THE BASE BAR, INSIDE CURRENT PORTFOLIO ──
  // Base currency, alerts, sync state and the price refresh used to be a card of their own
  // between the notices and the book. They are the portfolio's controls, so they live in its
  // card; Save is the sticky "Unsaved changes" banner's job, which showed the same button twice.
  const baseBar = (
      <div style={{ display: "flex", gap: 9, alignItems: "center", flexWrap: "wrap", margin: "2px 0 8px" }}>
        <label style={{ fontSize: 12, color: C.lbl, fontWeight: 700, display: "flex", gap: 6, alignItems: "center" }}>
          Base
          <select value={baseCcy} onChange={e => { setSettings(s => ({ ...s, baseCurrency: e.target.value })); touch(); }} style={{ padding: "5px 8px", border: "1.5px solid " + C.bdr, borderRadius: 7, fontSize: 12.5, background: C.surf, color: C.text }}>
            {CURRENCY_CODES.map(c => <option key={c} value={c}>{c}</option>)}
          </select>
        </label>
        <button onClick={async () => { if (typeof Notification !== "undefined" && Notification.permission !== "granted") { try { await Notification.requestPermission(); } catch { /* ignore */ } } setSettings(s => ({ ...s, alertsEnabled: !s.alertsEnabled })); touch(); }}
          style={{ cursor: "pointer", background: settings.alertsEnabled ? C.green : C.surf, color: settings.alertsEnabled ? C.onFill : C.mid, border: "1.5px solid " + (settings.alertsEnabled ? C.green : C.bdr), borderRadius: 8, padding: "6px 11px", fontSize: 12.5, fontWeight: 800 }}>
          {settings.alertsEnabled ? "🔔 Alerts on" : "🔕 Alerts off"}
        </button>
        <div style={{ marginLeft: "auto", display: "flex", gap: 9, alignItems: "center" }}>
          {kvOn === false && <span style={{ fontSize: 11.5, color: C.amber, fontWeight: 700 }}>⚠ this browser only</span>}
          {kvOn === true && <span style={{ fontSize: 11.5, color: C.green, fontWeight: 700 }}>☁ syncing</span>}
          {/* ── DID THE DAILY IBKR SYNC RUN ──
              It used to show only when something needed you, so a healthy quiet morning and a sync
              that had stopped running looked identical. Now it always says when it last ran, what
              it read and whether it agreed — and turns amber when a weekday run is missing. */}
          {kvOn !== false && (() => {
            const st = syncStatus(flexNote);
            return (
              <button disabled={recheckBusy} onClick={recheckIbkr} title={`${st.title || ""}\nClick to re-check against IBKR now.`.trim()} style={{ cursor: "pointer", fontSize: 11.5, fontWeight: 700, padding: "2px 8px", borderRadius: 999,
                color: st.tone === "ok" ? C.green : C.amber, background: st.tone === "ok" ? C.gBg : C.aBg,
                border: "1px solid " + (st.tone === "ok" ? C.gBdr : C.aBdr), opacity: recheckBusy ? 0.6 : 1 }}>
                {recheckBusy ? "re-checking…" : <>{st.tone === "ok" ? "✓ " : ""}{st.text} · ↻</>}
              </button>
            );
          })()}
          {ackMsg && !(bookCheck.same.length || bookCheck.noEntry.length || bookCheck.staleHard.length) && !(flexNote && flexNote.at !== noteSeen && (flexNote.applied || flexNote.needsYou?.length || flexNote.discarded)) && (
            <span style={{ fontSize: 11.5, fontWeight: 700, color: ackMsg.ok ? C.green : C.amber }}>{ackMsg.text}</span>
          )}
          {saveMsg && <span style={{ fontSize: 12, color: C.mid }}>{saveMsg}</span>}
          {/* ── PRICES AS OF ── the oldest quote from an open market the book is valued at, in this
              device's clock; stale by the quote module's own test (lib/consoleStamps.js). */}
          {(() => {
            const st = pricesStamp(symbols, prices, Date.now());
            if (!st || st.asOfMs == null) return null;
            const detail = [
              st.closed ? `${st.closed} of ${st.total} at a closed market's prior close` : null,
              st.missing.length ? `no quote: ${st.missing.join(", ")}` : null,
            ].filter(Boolean).join(" · ");
            return (
              <span title={detail || undefined} style={{ fontSize: 11.5, color: C.lbl, fontWeight: 700 }}>
                prices as of {dubaiEt(st.asOfMs)}{st.basis === "closed" ? " (markets shut)" : ""}
                {st.stale.length > 0 && <StaleChip title="market open, quote older than the feed's cadence — press 🔄 Prices">{st.stale.map(x => x.symbol).join(", ")}</StaleChip>}
              </span>
            );
          })()}
          {/* Both halves. Quotes come from Yahoo and the chain data from our own route; a
              button labelled "refresh" that moved only one of them was the bug. */}
          <Btn onClick={() => { fetchPrices([...symbols, ...fxSyms]); refreshLive(); }} disabled={pricesLoading || !symbols.length} color={C.mid} bgColor={C.bg} label={pricesLoading ? "…" : "🔄 Prices"} />
        </div>
      </div>
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      {/* ── STICKY SAVE STATE ──
          The only answer to "did that save?" used to be a toolbar button at the top of the tab,
          which is off screen the moment you open a row to edit it. This follows you down the page
          and is the same control, so the question is answerable wherever the editing happens. */}
      {dirty && (
        <div style={{ position: "sticky", top: 8, zIndex: 20, display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap",
          padding: "8px 13px", borderRadius: 10, background: C.aBg, border: "1.5px solid " + C.aBdr, boxShadow: "0 2px 8px rgba(0,0,0,0.06)" }}>
          <b style={{ fontSize: 12.5, color: C.amber }}>Unsaved changes</b>
          <span style={{ fontSize: 11.5, color: C.mid }}>Kept in this browser already — syncing carries them to your other devices.</span>
          <span style={{ marginLeft: "auto", display: "flex", gap: 8, alignItems: "center" }}>
            {saveMsg && <span style={{ fontSize: 11.5, color: C.mid }}>{saveMsg}</span>}
            <Btn onClick={saveCloud} disabled={saving} color={C.onFill} bgColor={C.blue} label={saving ? "Saving…" : "☁ Save to cloud"} />
          </span>
          {/* ── A SAVE FROM AN OLDER COPY, REFUSED ──
              Another device or the IBKR sync wrote the console after this tab read it. Saving anyway
              would put that write back the way it was, so the server refused and this says what the
              two ways out are. Nothing is lost until one of them is chosen. Inside the sticky banner
              (a refused save leaves the tab unsaved), so it follows the editing down the page. */}
          {conflict && (
            <div role="alert" style={{ flexBasis: "100%", display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap",
              padding: "8px 11px", borderRadius: 8, background: C.rBg, border: "1.5px solid " + C.rBdr }}>
              <b style={{ fontSize: 12.5, color: C.red }}>Not saved</b>
              <span style={{ fontSize: 12, color: C.mid, flex: "1 1 260px", minWidth: 0 }}>{conflict.text} Reloading drops this tab's unsaved edits; overwriting drops the newer copy's.</span>
              <span style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                <Btn onClick={() => window.location.reload()} color={C.onFill} bgColor={C.blue} label="Reload the newer copy" />
                {conflict.reason === "stale" && conflict.current != null && (
                  <Btn onClick={() => saveCloud({ force: true })} disabled={saving} color={C.red} bgColor={C.surf} label="Overwrite with this tab's" />
                )}
              </span>
            </div>
          )}
        </div>
      )}

      {/* ── SECTION CHANGE ──
          Says where the row went, and what it booked on the way. */}
      {undo && (
        <div className="dvcap-toast" style={{ position: "sticky", top: 8, zIndex: 22, display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", padding: "9px 13px", borderRadius: 10,
          boxShadow: "0 2px 10px rgba(0,0,0,0.08)", background: C.aBg, border: "1.5px solid " + C.aBdr }}>
          <b style={{ fontSize: 13, color: C.amber }}>Fill deleted</b>
          <span style={{ fontSize: 12.5, color: C.mid }}>{undo.symbol} · {undo.fill.side} {undo.fill.qty} @ {undo.fill.price}{undo.fill.date ? ` · ${undo.fill.date}` : ""}</span>
          <Btn onClick={undoDel} color={C.onFill} bgColor={C.amber} label="Undo" />
          <button onClick={() => setUndo(null)} title="dismiss" style={{ marginLeft: "auto", cursor: "pointer", background: C.surf, border: "1.5px solid " + C.bdr, borderRadius: 7, padding: "2px 9px", color: C.mid, fontWeight: 800, fontSize: 12 }}>✕</button>
        </div>
      )}
      {moved && (
        // STICKY, and it stays until dismissed. Rendered as an ordinary block at the top of the tab
        // it appeared above wherever you were standing — you record a fill from the row, which is
        // most of a page down, so the notice was off screen the entire time it existed. It also
        // used to time out after nine seconds, which is not long enough to walk down to the archive
        // and back, and a notice about the least reversible action in the tab should be dismissed
        // deliberately rather than on a clock.
        <div className="dvcap-toast" style={{ position: "sticky", top: 8, zIndex: 21, display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", padding: "9px 13px", borderRadius: 10, boxShadow: "0 2px 10px rgba(0,0,0,0.08)",
          background: moved.to === "closed" ? C.gBg : C.blBg, border: "1.5px solid " + (moved.to === "closed" ? P.green200 : C.blBdr) }}>
          <b style={{ fontSize: 13, color: moved.to === "closed" ? C.green : C.blue }}>
            {moved.symbol} {moved.to === "closed" ? "→ CLOSED" : moved.to === "open" ? "→ OPEN" : "→ WATCHING"}
          </b>
          {moved.to === "closed" && (
            <span style={{ fontSize: 12.5, color: C.mid }}>
              Realised <b style={{ color: pnlCol(moved.realized) }}>{(moved.realized > 0 ? "+" : "") + fmtCcy(moved.realized, moved.currency)}</b>
              {moved.realizedPct != null && <b style={{ color: pnlCol(moved.realizedPct) }}> {(moved.realizedPct > 0 ? "+" : "") + moved.realizedPct}%</b>}
              {" — at the top of the Archive tab, still editable for 24 hours. Nothing was deleted."}
            </span>
          )}
          <button onClick={() => setMoved(null)} title="dismiss"
            style={{ marginLeft: "auto", cursor: "pointer", background: C.surf, border: "1.5px solid " + C.bdr, borderRadius: 7, padding: "2px 9px", color: C.mid, fontWeight: 800, fontSize: 12 }}>✕ Got it</button>
        </div>
      )}

      {/* ── WHAT THE OVERNIGHT RECONCILIATION DID ──
          The channel already gets a message, but the channel is somewhere else. This is the same
          news where the work happens. */}
      {/* A BRIEF THAT DID NOT ARRIVE. Only 'missed' is shown — a region still inside its window is
          'due', not late, and saying otherwise trains the reader to ignore the line. */}
      {preread?.some(r => r.state === "missed") && (
        <Card style={{ borderColor: C.rBdr, background: C.rBg, marginBottom: 12 }}>
          <b style={{ fontSize: 12.5, color: C.red }}>Pre-read not delivered</b>
          <div style={{ fontSize: 12, color: C.text, marginTop: 5, lineHeight: 1.6 }}>
            {preread.filter(r => r.state === "missed").map(r => (
              <div key={r.region}>
                <b>{r.label}</b> — nothing posted for {r.today}
                {r.minsPastDeadline != null && `, ${r.minsPastDeadline < 120 ? `${r.minsPastDeadline} min` : `${Math.round(r.minsPastDeadline / 60)}h`} past the deadline`}
                {r.lastAt ? ` · last delivered ${String(r.lastAt).slice(0, 16).replace("T", " ")}Z` : " · never delivered"}
              </div>
            ))}
          </div>
          <div style={{ fontSize: 11, color: C.mid, marginTop: 6, lineHeight: 1.5 }}>
            The brief is still assembled on demand — this says the scheduled delivery did not land,
            not that the data is missing.
          </div>
        </Card>
      )}
      {/* WHAT THE BACKFILL DID. Contract sizes were filled in on load; saying so is the point —
          MGC read −$242.00 for a month against a true −$2,420.00, and the archive total moves with
          it. `review` is the list a table must not touch: symbols that are both a futures root and
          a real equity ticker (MET is MetLife, PL is Planet Labs), where only a human knows which. */}
      {multNote && (multNote.fixed.length > 0 || multNote.review.length > 0) && (
        <Card style={{ borderColor: C.aBdr, background: C.aBg, marginBottom: 12 }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "baseline", flexWrap: "wrap" }}>
            <b style={{ fontSize: 12.5, color: C.amber }}>Contract sizes</b>
            <button onClick={() => { writeMultSeen(multNote.sig); setMultNote(null); }}
              style={{ cursor: "pointer", fontSize: 11, fontWeight: 800, border: "1px solid " + C.aBdr,
                       background: "transparent", color: C.amber, borderRadius: 6, padding: "2px 8px" }}>✕ Got it</button>
          </div>
          {multNote.fixed.length > 0 && (
            <div style={{ fontSize: 12, color: C.text, marginTop: 6, lineHeight: 1.6 }}>
              Set on {multNote.fixed.length} row{multNote.fixed.length === 1 ? "" : "s"}:{" "}
              {multNote.fixed.map(f => `${f.symbol} ×${Number(f.to).toLocaleString("en-US")} (was ×${f.from ?? 1}${f.by === "option on a future" ? ", an option on a future" : ""})${f.alsoMargined ? " (also marked margined)" : ""}`).join(", ")}. Every money figure on
              {multNote.fixed.length === 1 ? " it was" : " them was"} previously computed at the old size, so
              realised P&L and the archive total have changed — the percentages have not, because a
              percentage is multiplier-free. <b>Save to cloud</b> to keep the new sizes.
            </div>
          )}
          {multNote.review.length > 0 && (
            <div style={{ fontSize: 12, color: C.mid, marginTop: 6, lineHeight: 1.6 }}>
              Not touched, because only you know which they are:{" "}
              <b>{multNote.review.map(r => r.symbol).join(", ")}</b>. These are named like futures
              contracts but are not marked margined, and each is also a real share ticker. If one is
              a contract, tick margined on it; if it is stock, it is already right at ×1.
            </div>
          )}
        </Card>
      )}
      {loadErr && (
        <div style={{ padding: "9px 13px", borderRadius: 10, border: "1.5px solid " + C.aBdr, background: C.aBg, color: C.amber, fontSize: 12.5, fontWeight: 700 }}>
          ⚠ The server did not answer ({loadErr}). Showing this browser's saved copy — the IBKR sync note, cash book and journal may be old, and Save will not reach other devices until it does.
        </div>
      )}
      {(bookCheck.same.length > 0 || bookCheck.noEntry.length > 0 || bookCheck.staleHard.length > 0) && (
        <div style={{ marginBottom: 12, padding: "10px 14px", borderRadius: 12, background: C.aBg, border: "1.5px solid " + C.aBdr }}>
          <div style={{ fontSize: 11, fontWeight: 800, color: C.amber, letterSpacing: 0.6, textTransform: "uppercase", marginBottom: 6 }}>Book check · {bookCheck.same.length + bookCheck.noEntry.length + bookCheck.staleHard.length}</div>
          <div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 12, color: C.mid }}>
            {bookCheck.same.map((g, i) => (
              <div key={`s${i}`} style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                <span><b style={{ color: C.text }}>{g.root}</b> · {sameTradeLine(g)}:</span>
                {g.cards.map(c => (
                  <button key={c.id} onClick={() => keepCard(g, c.id)}
                    style={{ cursor: "pointer", background: C.surf, color: C.blue, border: "1.5px solid " + C.blue, borderRadius: 6, padding: "2px 8px", fontSize: 11, fontWeight: 800 }}>Keep {c.label}{c.status === "closed" ? " (closed)" : ""}</button>
                ))}
                <button onClick={() => markSeparate(g)}
                  style={{ cursor: "pointer", background: "none", color: C.lbl, border: "1px solid " + C.bdr, borderRadius: 6, padding: "2px 8px", fontSize: 11, fontWeight: 700 }}>Separate trades</button>
              </div>
            ))}
            {bookCheck.noEntry.map(c => (
              <div key={`e${c.id}`} style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                <span><b style={{ color: C.text }}>{c.root}</b> · {entrylessLine(c)}</span>
                <button onClick={() => goToRow(c.id, `${c.root} ${c.label} is open below — ↩ Restore it if it is archived, then ✕ Remove this trade (or enter the entry), and Save to cloud`)}
                  style={{ cursor: "pointer", background: C.surf, color: C.blue, border: "1.5px solid " + C.blue, borderRadius: 6, padding: "2px 8px", fontSize: 11, fontWeight: 800 }}>Open card</button>
                <button onClick={() => { if (typeof window !== "undefined" && !window.confirm(`Delete the ${c.root} ${c.label} card? It has no entry, so it has no P&L to keep.`)) return; setRows(p => p.filter(r => r.id !== c.id)); touch(); setAckMsg({ ok: true, text: `deleted ${c.root} ${c.label} — Save to cloud` }); }}
                  style={{ cursor: "pointer", background: "none", color: C.red, border: "1px solid " + C.bdr, borderRadius: 6, padding: "2px 8px", fontSize: 11, fontWeight: 800 }}>Delete card</button>
              </div>
            ))}
            {bookCheck.staleHard.map(c => (
              <div key={`h${c.id}`} style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                <span><b style={{ color: C.text }}>{c.root}</b> · {c.label}: hard exit {c.stored} is earlier than expiry − 7 ({c.default}) — likely carried over from another contract</span>
                <button onClick={() => { upd(c.id, { hardDate: null, hardDateSet: false }); setAckMsg({ ok: true, text: `${c.root} ${c.label}: hard exit now ${c.default} (expiry − 7) — Save to cloud` }); }}
                  style={{ cursor: "pointer", background: C.surf, color: C.blue, border: "1.5px solid " + C.blue, borderRadius: 6, padding: "2px 8px", fontSize: 11, fontWeight: 800 }}>Use {c.default}</button>
                <button onClick={() => { upd(c.id, { hardDateSet: true }); setAckMsg({ ok: true, text: `${c.root} ${c.label}: hard exit kept at ${c.stored} — Save to cloud` }); }}
                  style={{ cursor: "pointer", background: "none", color: C.lbl, border: "1px solid " + C.bdr, borderRadius: 6, padding: "2px 8px", fontSize: 11, fontWeight: 700 }}>Keep {c.stored}</button>
              </div>
            ))}
            {ackMsg && <div style={{ fontSize: 11.5, color: ackMsg.ok ? C.green : C.amber, fontWeight: 700 }}>{ackMsg.text}</div>}
          </div>
        </div>
      )}
      {/* BOOK V2 LIVE (revamp switch-over, 21 Dec 2026): open positions now come from IBKR each
          sync. Notes typed here (thesis, levels, hard date, tags) are kept; quantities and fills
          typed here are rewritten by the next statement. */}
      {flexNote?.live?.ok && (
        <div id="book2-live-note" style={{ fontSize: 12.5, color: C.mid, border: "1.5px solid " + C.bdr, borderRadius: 8, padding: "6px 10px", marginBottom: 8 }}>
          <b style={{ color: C.text }}>Open positions come from IBKR</b> (statement {flexNote.asOf || ""}) · this page keeps the risk, sizing and history views · notes and levels you edit here are kept · positions, grouping and notes: Book › Blotter
        </div>
      )}
      {!bookLive && flexNote && flexNote.at !== noteSeen && (flexNote.applied || flexNote.needsYou?.length || flexNote.discarded || flexNote.held) && (
        <div style={{ padding: "10px 13px", borderRadius: 10, border: "1.5px solid " + (flexNote.needsYou?.length || flexNote.discarded ? C.aBdr : C.bdr), background: flexNote.needsYou?.length || flexNote.discarded ? C.aBg : C.surf }}>
          <div style={{ display: "flex", gap: 10, alignItems: "baseline", flexWrap: "wrap" }}>
            <b style={{ fontSize: 12.5, color: flexNote.needsYou?.length || flexNote.discarded ? C.amber : C.blue }}>
              🧾 IBKR statement{flexNote.asOf ? ` · ${flexNote.asOf}` : ""}
            </b>
            <span style={{ fontSize: 12.5, color: C.mid }}>{flexNote.summary}</span>
            {/* ── THE WATERMARK, ON THE BANNER ──
                It lived in the Sizing card behind a Show button, which is where nobody looks when
                the statement banner is telling them to set it. The same setting, here. */}
            <label style={{ fontSize: 11, color: C.lbl, fontWeight: 700, display: "inline-flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}
                   title="Fills in the IBKR statement dated on or after this day are taken from the statement; earlier ones are yours as entered. Save to cloud, then Re-check.">
              IBKR is the record from
              <input type="date" value={settings.flexTradesFrom || ""} onChange={e => { setSettings(x => ({ ...x, flexTradesFrom: e.target.value || null })); touch(); }}
                style={{ padding: "3px 6px", border: "1.5px solid " + (settings.flexTradesFrom ? C.blue : C.aBdr), borderRadius: 6, fontSize: 11.5, background: C.surf, color: C.text }} />
              {!settings.flexTradesFrom && <span style={{ color: C.amber }}>unset</span>}
            </label>
            {/* ── RE-CHECK NOW ──
                The note is written by the scheduled run (weekdays 12:00Z). A change made here —
                a fill recorded, a cost basis accepted — is not reflected until the next run unless
                this asks for one. Same call the schedule makes; it writes only what reconciles. */}
            <button disabled={recheckBusy} onClick={recheckIbkr} style={{ marginLeft: "auto", cursor: "pointer", background: C.surf, color: C.mid, border: "1.5px solid " + C.bdr, borderRadius: 999, padding: "3px 10px", fontSize: 11, fontWeight: 700, opacity: recheckBusy ? 0.5 : 1 }}>
              {recheckBusy ? "checking…" : "↻ Re-check now"}
            </button>
            <button onClick={() => { setNoteSeen(flexNote.at); try { localStorage.setItem(FLEX_SEEN_LS, flexNote.at); } catch { /* quota */ } }}
              style={{ cursor: "pointer", background: "none", border: "none", color: C.lbl, fontSize: 12, fontWeight: 700 }}>✕ Got it</button>
          </div>
          {flexNote.discarded && (
            <div style={{ marginTop: 6, fontSize: 11.5, color: C.amber, fontWeight: 700, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <span>Nothing was written — {flexNote.discarded}</span>
              {flexNote.suggestedFrom && settings.flexTradesFrom !== flexNote.suggestedFrom && (
                <button onClick={() => { setSettings(x => ({ ...x, flexTradesFrom: flexNote.suggestedFrom })); touch(); setAckMsg({ ok: true, text: `watermark set to ${flexNote.suggestedFrom} — Save to cloud, then Re-check` }); }}
                  style={{ cursor: "pointer", background: C.surf, color: C.blue, border: "1.5px solid " + C.blue, borderRadius: 6, padding: "2px 8px", fontSize: 11, fontWeight: 800 }}>
                  Set "IBKR is the record from" to {flexNote.suggestedFrom}
                </button>
              )}
            </div>
          )}
          {flexNote.held && (
            <div style={{ marginTop: 6, fontSize: 11.5, color: C.amber, fontWeight: 700 }}>
              Held back — {flexNote.held}
            </div>
          )}
          {ackMsg && <div style={{ marginTop: 6, fontSize: 11.5, color: ackMsg.ok ? C.green : C.amber, fontWeight: 700 }}>{ackMsg.text}</div>}
          {flexNote.needsYou?.length > 0 && (
            <div style={{ marginTop: 6, fontSize: 11.5, color: C.mid, display: "flex", gap: 7, flexWrap: "wrap" }}>
              {flexNote.needsYou.filter(n => !n.sameTrade && !bookCheck.noEntry.some(c => c.id === n.id && /has no entry/.test(n.what || ""))).map((n, i) => (
                <span key={i} style={{ background: C.surf, border: "1px solid " + C.bdr, borderRadius: 7, padding: "2px 8px", display: "inline-flex", gap: 8, alignItems: "center" }}>
                  <span><b>{n.root}</b> · {n.what}{n.fix ? <> — <i>{n.fix.text}</i></> : null}</span>
                  {/* ── RECORD IT ──
                      IBKR is the record. The reconciliation has computed the fill that closes the
                      gap; this opens the fill form on that row with it filled in, so the operator
                      confirms a proposal rather than reverse-engineers one. A reduction's price is
                      the operator's to type — the form opens with it blank. */}
                  {n.fix && n.id && (() => {
                    const row = rows.find(x => x.id === n.id);
                    if (!row) return null;
                    // Several fills, a leg-out or a roll: recorded together, in one click.
                    const many = (n.fix.fills?.length || 0) > 1 || (n.fix.newRows?.length || 0) > 0 || !!n.fix.link;
                    const f0 = n.fix.fills?.[0];
                    return (
                      <button onClick={() => {
                        // SEVERAL FILLS (lib/optionLedger.js): what IBKR did, recorded together.
                        if (many) { recordStatementFills(row.id, n.fix, `${n.root} ${(n.what || "").split(":")[0]}`); return; }
                        // A hand-typed entry the sync matched to its IBKR order gets that order's id.
                        if (n.fix.adopt?.length) stampTradeIds(row.id, n.fix.adopt);
                        goToRow(row.id, `the form is open on ${n.root} ${(n.what || "").split(":")[0]} — check it and press Enter to record`);
                        setFillFor({
                        rowId: row.id,
                        side: n.fix.side === "add" ? openSideFor(row.side) : closeSideFor(row.side),
                        intent: n.fix.side === "add" ? "buy" : "sell",
                        // From the statement's own trade line when it has one — exact price, day and trade id.
                        qty: f0 ? f0.qty : n.fix.qty, price: f0 ? f0.price : (n.fix.price ?? ""),
                        date: f0?.date || n.fix.date || flexNote.asOf || new Date().toISOString().slice(0, 10),
                        tradeId: f0?.tradeId || null,
                        note: f0?.note || (f0?.tradeId ? `IBKR trade ${f0.tradeId}, commission included` : `reconciling fill — IBKR statement ${flexNote.asOf || ""}`.trim()),
                      }); }}
                        style={{ cursor: "pointer", background: C.surf, color: C.blue, border: "1.5px solid " + C.blue, borderRadius: 6, padding: "2px 8px", fontSize: 11, fontWeight: 800 }}>
                        {n.fix.newRows?.length || n.fix.link ? "Record it" : many ? `Record all ${n.fix.fills.length}` : "Record it"}
                      </button>
                    );
                  })()}
                  {/* ── THE ONE-CLICK ACKNOWLEDGEMENT ──
                      The mechanism existed — /api/flex-sync?ack=<row> records the broker's cost
                      basis on the row so the two accountings stop disagreeing — but nothing on
                      screen called it, so the banner named a problem and offered no way through.
                      Offered only where it applies: a cost-only gap. A quantity gap is a missing
                      fill and the server refuses to acknowledge it. */}
                  {/* The listing fix: sets "Quote as" on the row, the same edit as typing it. */}
                  {n.quoteAs && n.id && (() => {
                    const row = rows.find(x => x.id === n.id);
                    if (!row || String(quoteSym(row)).toUpperCase() === String(n.quoteAs).toUpperCase()) return null;
                    return (
                      <button onClick={() => upd(row.id, { quoteSymbol: n.quoteAs })}
                        style={{ cursor: "pointer", background: C.blue, color: C.onFill, border: "none", borderRadius: 6, padding: "2px 8px", fontSize: 11, fontWeight: 800 }}>
                        Quote as {n.quoteAs}
                      </button>
                    );
                  })()}
                  {n.ackable && n.id && (
                    <button disabled={ackBusy === n.id} onClick={() => acknowledge(n.id)}
                      style={{ cursor: "pointer", background: C.blue, color: C.onFill, border: "none", borderRadius: 6, padding: "2px 8px", fontSize: 11, fontWeight: 800, opacity: ackBusy === n.id ? 0.5 : 1 }}>
                      {ackBusy === n.id ? "…" : "Accept IBKR's cost basis"}
                    </button>
                  )}
                  {/* A card whose round trip was a day trade (lib/dayTradeCards.js): the trade lives
                      in the day-trading journal, so the card goes — removed, not closed at 0. */}
                  {n.dayTrade && n.id && rows.some(x => x.id === n.id) && (
                    <button onClick={() => {
                      const row = rows.find(x => x.id === n.id);
                      if (!window.confirm(`Remove the ${row?.symbol || n.root} card? The round trip is in the day-trading journal; this takes it out of the console.`)) return;
                      del(n.id);
                      setAckMsg({ ok: true, text: `${n.root} card removed — Save to cloud` });
                    }}
                      style={{ cursor: "pointer", background: C.surf, color: C.red, border: "1.5px solid " + C.red, borderRadius: 6, padding: "2px 8px", fontSize: 11, fontWeight: 800 }}>
                      Remove card
                    </button>
                  )}
                </span>
              ))}

            </div>
          )}
        </div>
      )}

      {/* ── ACTION REQUIRED ──
          One line per item that needs a decision today, sorted by urgency (lib/actions.js): a
          contract past expiry, a hard exit date reached, a level hit, a stop inside an ATR, an
          option under seven days, a swing trade past its window. Absent when there is nothing —
          never "nothing to do". At the top, under the notices, so it is the first thing read;
          click a line to open its card on its tab. It absorbed the separate "Levels hit" strip,
          which listed a subset of these same lines — a hit's note rides on its line instead. */}
      {(() => {
        const items = actionItems({
          rows: derivedRows, hits, today: todayISO,
          swingLines: bookX.book?.buckets?.swingLines || [],
          atrOf: (r) => atrFor(quoteSym(r)).atr,
          priceOf,
        });
        if (!items.length) return null;
        const worst = items[0].tone;
        const col = (t) => (t === "danger" ? C.red : C.amber);
        return (
          <div style={{ padding: "9px 13px", borderRadius: 10, background: worst === "danger" ? C.rBg : C.aBg, border: "1.5px solid " + (worst === "danger" ? C.rBdr : C.aBdr) }}>
            <div style={{ fontSize: 11, fontWeight: 800, color: col(worst), textTransform: "uppercase", letterSpacing: 0.5, marginBottom: 4 }}>
              Action required · {items.length}
            </div>
            {items.map((it, i) => (
              <div key={i} onClick={() => { setBookTab(derivedRows.find(r => r.id === it.id)?.state || bookTab); setExpanded(it.id); }}
                   style={{ fontSize: 12.5, color: col(it.tone), fontWeight: 700, cursor: "pointer", lineHeight: 1.6 }}>
                {it.kind === "alert" ? "⚡" : it.kind === "stop-near" ? "▲" : it.kind === "swing" ? "↻" : "⏰"} {it.text}
              </div>
            ))}
          </div>
        );
      })()}

      {/* ── JOURNAL DRAFTS ──
          Notes written from chat, matched to IBKR's fills by the daily run: drafts to confirm,
          fills that arrived with no note, and notes whose fill never came. Absent when empty. */}
      <JournalDrafts journal={journal} rows={rows} onConfirm={confirmDraft} onDismiss={dismissDraft} onChoose={chooseDraft} onDrop={dropNote} onToAmend={noteToAmend}
        onConfirmMany={confirmMany} onSyncNow={kvOn ? syncNow : null} syncBusy={syncBusy} syncMsg={syncMsg} busy={journalBusy} msg={journalMsg} />

      {/* ── ONE-TIME CARRY-OVER ── the old trade sheet's fills, before it is retired. Gone entirely once
          marked done (21 Oct: the rollback strip it left behind is not needed; snapshots stay in the store). */}
      {!bookLive && !settings.sheetReconciledAt && <FillAudit rows={rows} sheet={settings.brokerSheet || ""} setSheet={(v) => { setSettings(s => ({ ...s, brokerSheet: v })); touch(); }}
        onAddFill={addBrokerFill} onAddRow={addBrokerRow}
        snapshots={snapshots} onSnapshot={takeSnapshot} onRestore={restoreSnapshot} onUndo={undoCarry}
        retired={!!settings.sheetReconciledAt}
        onRetire={() => { setSettings(s => ({ ...s, brokerSheet: null, sheetReconciledAt: new Date().toISOString() })); touch(); }} />}

      {/* ── CURRENT PORTFOLIO ──
          Same visual idiom as the Smart Money tab (donut for weight, horizontal bars for the
          per-name read) so the two tabs are read the same way. Everything is converted into the
          base currency; a position whose FX rate is missing is EXCLUDED and counted, never added
          at face value in the wrong currency. */}
      {(() => {
        if (!openPos.length) return (
          <Card>
            <div style={{ display: "flex", alignItems: "baseline", gap: 10, flexWrap: "wrap", marginBottom: 4 }}>
              <SLabel>Current portfolio</SLabel>
              <span style={{ fontSize: 12, color: C.muted }}>no open positions · {baseCcy}</span>
            </div>
            {baseBar}
          </Card>
        );
        const held = openPos.map(r => {
          // Live figures at SPOT (the row's currency as a string skips its pin); the pinned rate is
          // for realised P&L only — the rule written at rateForRow, which these two had not followed.
          const mv = r.pnl.marketValue == null ? null : toBase(r.pnl.marketValue, r.currency || "USD");
          const un = r.pnl.unrealized == null ? null : toBase(r.pnl.unrealized, r.currency || "USD");
          const re = toBase(r.derived.realized, r);
          // A row whose P&L exists but has no rate to the base is LEFT OUT and named below, never
          // added in as zero (currency audit, 27 Dec 2026).
          const noRate = (r.pnl.unrealized != null && un == null) || (!!r.derived.realized && re == null);
          return { ...r, mvBase: mv, unBase: un, reBase: re, totalBase: (un ?? 0) + (re ?? 0), noRate };
        });
        // Margined rows are out of invested/cash/weight for the same reason, but their P&L is
        // entirely real and stays in the bars below.
        const priced = held.filter(h => h.mvBase != null && h.mvBase > 0 && !h.margined);
        const margined = held.filter(h => h.margined && h.mvBase != null);
        const notional = margined.reduce((a, h) => a + h.mvBase, 0);
        // A margined row is EXCLUDED ON PURPOSE, not missing. Counting the two together made the
        // card warn "2 positions not shown — no live price" about MGC and MNQ, which had prices and
        // were deliberately kept out of these totals. Two different facts, two different lines.
        // A SHORT IS A POSITION, NOT A MISSING PRICE. Its market value is negative, so it failed the
        // "> 0" test above and was counted as "not shown — no live price" (QQQ, 25 Oct), though it
        // was priced. It is shown in the donut at its absolute value, labelled short, and stays out
        // of Invested, which is the long book's capital.
        const shorts = held.filter(h => !h.margined && h.mvBase != null && h.mvBase < 0);
        const shortMv = shorts.reduce((a, h) => a + h.mvBase, 0);
        const missing = held.filter(h => !h.margined && !(h.mvBase != null && h.mvBase !== 0)).length;
        const totalMv = priced.reduce((a, h) => a + h.mvBase, 0) - shortMv;
        const pie = [...priced.map(h => ({ name: h.symbol, value: +h.mvBase.toFixed(2) })),
          ...shorts.map(h => ({ name: `${h.symbol} short`, value: +(-h.mvBase).toFixed(2), signed: +h.mvBase.toFixed(2) }))]
          .map(e => ({ ...e, pct: totalMv ? +((e.value / totalMv) * 100).toFixed(1) : 0 }))
          .sort((a, b) => b.value - a.value);
        // Cash equivalents are out of the trading book's P&L: an accumulating fund's (IB01's) price
        // drift is its yield, and USFR's is noise around its distribution — neither is a trade.
        const noRateRows = held.filter(h => h.noRate);
        const bars = held.filter(h => (h.unBase != null || h.reBase) && !isCashEquivalent(h) && !h.noRate)
          .map(h => ({ name: h.symbol, unrealised: +(h.unBase ?? 0).toFixed(2), realised: +(h.reBase ?? 0).toFixed(2), total: +h.totalBase.toFixed(2) }))
          .sort((a, b) => b.total - a.total);
        const PAL = [C.blue, P.teal700, P.amber700, P.violet700, P.pink700, P.emerald700, C.orange, P.indigo700, P.cyan700, P.orange900];
        // INVESTED is the trading book; cash equivalents (USFR, IB01, bills) are cash, so CASH counts
        // them — the same split as the exposure tile's "Cash & equivalents". The pie still shows them.
        const investedMv = priced.filter(h => !isCashEquivalent(h)).reduce((a, h) => a + h.mvBase, 0);
        const cashPct = equityBase && totalMv ? Math.max(0, +(100 - (investedMv / equityBase) * 100).toFixed(1)) : null;
        const openUn = bars.reduce((a, b) => a + b.unrealised, 0), openRe = bars.reduce((a, b) => a + b.realised, 0);
        return (
          <Card>
            <div style={{ display: "flex", alignItems: "baseline", gap: 10, flexWrap: "wrap", marginBottom: 4 }}>
              <SLabel>Current portfolio</SLabel>
              <span style={{ fontSize: 12, color: C.muted }}>{priced.length + shorts.length} priced position{priced.length + shorts.length === 1 ? "" : "s"}{shorts.length ? ` (${shorts.length} short)` : ""} · {baseCcy}</span>
              <div style={{ marginLeft: "auto", display: "flex", gap: 16, alignItems: "baseline", fontSize: 13 }}>
                <span title="market value of the trading book — cash equivalents are counted as cash"><span style={{ color: C.lbl, fontSize: 10.5, fontWeight: 800 }}>INVESTED </span><b>{fmtCcy(investedMv, baseCcy)}</b></span>
                {shorts.length > 0 && <span title={`market value of the short position${shorts.length === 1 ? "" : "s"} (${shorts.map(h => h.symbol).join(", ")}) — not in Invested`}><span style={{ color: C.lbl, fontSize: 10.5, fontWeight: 800 }}>SHORT </span><b>{fmtCcy(shortMv, baseCcy)}</b></span>}
                {cashPct != null && <span title="100% less invested ÷ equity — USD cash and cash equivalents"><span style={{ color: C.lbl, fontSize: 10.5, fontWeight: 800 }}>CASH &amp; EQUIV. </span><b>{cashPct}%</b></span>}
                <span title={`unrealised ${fmtCcy(openUn, baseCcy)} + realised on partial exits ${fmtCcy(openRe, baseCcy)}`}><span style={{ color: C.lbl, fontSize: 10.5, fontWeight: 800 }}>P&amp;L ON OPEN NAMES </span>
                  <b style={{ color: pnlCol(bars.reduce((a, b) => a + b.total, 0)) }}>{fmtCcy(bars.reduce((a, b) => a + b.total, 0), baseCcy)}</b></span>
                {/* The three figures above stay whatever this is set to — folding a section must
                    never fold away the number that says whether you need to look at it. */}
                <button onClick={() => setShowPortfolio(v => !v)} style={{ cursor: "pointer", background: C.surf, color: C.mid, border: "1.5px solid " + C.bdr, borderRadius: 7, padding: "4px 10px", fontSize: 12, fontWeight: 700 }}>{showPortfolio ? "Hide" : "Show"}</button>
              </div>
            </div>
            {baseBar}
            {/* A warning is not detail and is never folded away. */}
            {missing > 0 && (
              <div style={{ fontSize: 11.5, color: C.amber, fontWeight: 700, marginBottom: 6 }}>
                ⚠ {missing} position{missing === 1 ? "" : "s"} not shown — no live price or no {baseCcy} rate yet. Refresh prices.
              </div>
            )}
            {noRateRows.length > 0 && (
              <div style={{ fontSize: 11.5, color: C.amber, fontWeight: 700, marginBottom: 6 }}>
                ⚠ P&amp;L on open names leaves out {noRateRows.map(h => `${h.symbol} (${h.currency || "USD"})`).join(", ")}: no {baseCcy} rate yet.
              </div>
            )}
            {showPortfolio && (<>
            <div style={{ display: "flex", gap: 14, flexWrap: "wrap" }}>
              {/* weight */}
              <div style={{ flex: "1 1 280px", minWidth: 260 }}>
                <div style={{ fontSize: 10.5, fontWeight: 800, color: C.muted, textTransform: "uppercase", letterSpacing: 0.5, marginBottom: 2 }}>Weight by market value</div>
                <div style={{ height: 230 }}>
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie data={pie} cx="50%" cy="48%" innerRadius={44} outerRadius={72} dataKey="value" stroke={C.surf} strokeWidth={2}
                      /* Only label slices with room for one. With nine positions where a cash leg is
                         ~60%, the remaining labels stack on top of each other and become unreadable;
                         the tooltip still names every slice on hover. */
                      label={(e) => (e.pct >= 5 ? `${e.name} ${e.pct}%` : "")} labelLine={false} fontSize={10}>
                      {pie.map((e, i) => <Cell key={e.name} fill={PAL[i % PAL.length]} />)}
                    </Pie>
                    <Tooltip formatter={(v, n, p) => [`${fmtCcy(p?.payload?.signed ?? v, baseCcy)} (${p?.payload?.pct}%)`, n]}
                      contentStyle={{ fontSize: 12, borderRadius: 8, border: "1px solid " + C.bdr }} />
                  </PieChart>
                </ResponsiveContainer>
                </div>
              </div>
              {/* per-name P&L, split realised vs unrealised — the scale-out case made visible */}
              <div style={{ flex: "1 1 320px", minWidth: 280 }}>
                <div style={{ fontSize: 10.5, fontWeight: 800, color: C.muted, textTransform: "uppercase", letterSpacing: 0.5, marginBottom: 2 }}>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <span>P&amp;L by position</span>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 4, fontWeight: 600, textTransform: "none", letterSpacing: 0, color: C.lbl }}>
                      <span style={{ width: 9, height: 9, borderRadius: 2, background: C.green, display: "inline-block" }} />realised
                      <span style={{ width: 9, height: 9, borderRadius: 2, background: C.blue, display: "inline-block", marginLeft: 6 }} />unrealised
                    </span>
                  </span>
                </div>
                <div style={{ height: 230 }}>
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={bars} layout="vertical" margin={{ left: 6, right: 18, top: 4, bottom: 6 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke={C.bdr} horizontal={false} />
                    <XAxis type="number" tick={{ fontSize: 10, fill: C.lbl }} tickLine={false} axisLine={{ stroke: C.bdr }} />
                    <YAxis type="category" dataKey="name" width={62} tick={{ fontSize: 11, fill: C.mid }} tickLine={false} axisLine={false} />
                    <Tooltip formatter={(v, n) => [fmtCcy(v, baseCcy), n]} contentStyle={{ fontSize: 12, borderRadius: 8, border: "1px solid " + C.bdr }} />
                    <ReferenceLine x={0} stroke={C.bdrMd} />
                    <Bar dataKey="realised" stackId="p" fill={C.green} radius={[0, 0, 0, 0]} />
                    <Bar dataKey="unrealised" stackId="p" radius={[0, 4, 4, 0]}>
                      {bars.map(b => <Cell key={b.name} fill={b.unrealised >= 0 ? C.blue : C.red} />)}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
                </div>
              </div>
            </div>
            {pie.filter(p => p.pct < 5).length > 0 && (
              <div style={{ fontSize: 11, color: C.lbl, marginTop: 8, lineHeight: 1.5 }}>
                <b style={{ color: C.muted }}>Under 5% by market value:</b> {pie.filter(p => p.pct < 5).map(p => `${p.name} ${p.pct}%`).join(" · ")}
              </div>
            )}
            {margined.length > 0 && (
              <div style={{ fontSize: 11.5, color: C.amber, fontWeight: 700, marginTop: 8 }}>
                Plus {margined.length} margined position{margined.length === 1 ? "" : "s"} controlling {money(notional, baseCcy)} of notional
                <span style={{ fontWeight: 500, color: C.lbl }}> — futures are excluded from the weights and the cash figure above, because the notional is not capital you have committed. Their P&amp;L is in the bars.</span>
              </div>
            )}
            <div style={{ fontSize: 11, color: C.lbl, marginTop: 8, paddingTop: 8, borderTop: "1px solid " + C.bdr, lineHeight: 1.5 }}>
              Realised bars are profit already taken on scale-outs, so a position can show both at once. A short is sized by its absolute value in the donut and is not in Invested. Cash % assumes your account equity above is the whole book.
            </div>
            </>)}
          </Card>
        );
      })()}

      {/* ── EXPOSURE — WHAT THE BOOK IS CARRYING, IN DELTA ──
          The broker's leverage line counts long options at PREMIUM. Measured 2026-09-10 that read
          0.74x against a delta-notional of roughly 3.5x NLV — an understatement of about five
          times, with one QQQ line carrying 2.37x on its own. Risk coverage below answers "what
          does a stop-out cost"; this answers "what am I carrying right now", and on this book the
          two differ by a factor of twelve. */}
      <ExposureTile book={bookX.book} err={bookX.err} nlvAsOf={settings.equityAsOf || null}>
        {(coverage.gross.rows > 0 || coverage.undefined.rows > 0) && (
        <div>
          <div style={{ display: "flex", alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
            <SLabel>Risk coverage</SLabel>
            <span style={{ fontSize: 11.5, color: C.muted }}>three measures, not one — they do not add up</span>
            {coverage.unpriced > 0 && (
              <span style={{ fontSize: 11, color: C.amber, fontWeight: 700 }}>
                ⚠ {coverage.unpriced} row{coverage.unpriced === 1 ? "" : "s"} unpriced and out of every figure below
              </span>
            )}
          </div>
          <div style={{ marginTop: 9, display: "flex", gap: 22, flexWrap: "wrap" }}>
            {[
              { k: "defined", label: "Defined risk", c: coverage.defined, col: C.green,
                note: "what a stop-out costs, across rows that have one" },
              { k: "undefined", label: "Undefined exposure", c: coverage.undefined,
                col: coverage.undefined.pctOfEquity != null && coverage.undefined.pctOfEquity > 20 ? C.red : C.amber,
                note: "market value riding with no stop at all" },
              { k: "gross", label: "Gross notional", c: coverage.gross, col: C.mid,
                note: "every row at full contract value, futures included" },
            ].map(x => (
              <div key={x.k} style={{ flex: "1 1 190px", minWidth: 170 }}>
                <div style={{ fontSize: 10.5, fontWeight: 800, color: C.lbl, textTransform: "uppercase", letterSpacing: 0.4 }}>{x.label}</div>
                <div style={{ display: "flex", alignItems: "baseline", gap: 7, marginTop: 2 }}>
                  <b style={{ fontSize: 18, color: x.col }}>
                    {x.c.pctOfEquity == null ? "—" : `${x.c.pctOfEquity}%`}
                  </b>
                  <span style={{ fontSize: 12, color: C.mid }}>{x.c.amount == null ? "—" : fmtCcy(x.c.amount, baseCcy)}</span>
                  <span style={{ fontSize: 11, color: C.muted }}>· {x.c.rows} row{x.c.rows === 1 ? "" : "s"}</span>
                </div>
                <div style={{ fontSize: 10.5, color: C.muted, marginTop: 2, lineHeight: 1.45 }}>{x.note}</div>
              </div>
            ))}
          </div>
          {coverage.futures.rows > 0 && (
            <div style={{ fontSize: 11.5, color: C.mid, marginTop: 9, paddingTop: 8, borderTop: "1px solid " + C.bdr }}>
              <b style={{ color: C.amber }}>{coverage.futures.pctOfEquity == null ? "—" : `${coverage.futures.pctOfEquity}%`}</b>
              {" of that gross figure is "}{coverage.futures.rows} margined row{coverage.futures.rows === 1 ? "" : "s"}
              {" — "}{fmtCcy(coverage.futures.amount, baseCcy)} of notional.
              <span style={{ color: C.lbl }}> Excluded from the weights, cash and donut in Current portfolio on purpose, because the notional is not capital you have committed — and included here on purpose, because it is what the book controls.</span>
            </div>
          )}
        </div>
        )}
      </ExposureTile>

      {/* ── FACTOR EXPOSURE ── realised betas and the oil-shock day, beside the delta view above. */}
      <FactorPanel rows={derivedRows} toBase={toBase} nlv={equityBase} baseCcy={baseCcy} today={todayISO} nlvAsOf={settings.equityAsOf || null} positionsAsOf={flexNote?.asOf || null} />

      {/* ── P4 — RISK COVERAGE ──
          Three numbers, same units, never summed, and never collapsed into one. A single
          portfolio-heat figure would report the first of these and name itself after all three:
          on this book two of nine non-cash rows carry a stop, so risk-to-stop describes a fifth of
          the exposure. The gap between the first and second number IS the finding. */}


      {/* ── SIZING, ONE CARD ── The master settings (equity, risk, allocation, regime multipliers)
          head the calculator that uses them; they were two cards reading the same inputs. */}
      <PositionSizer book={bookX.book} nlv={equityBase} nlvAsOf={settings.equityAsOf || null} fills={openingFills} exempt={settings.sizerExempt ?? null} holds={holds} holdCfg={settings.hold ?? null} toBase={exposureToBase}
        head={<>
        <div style={{ display: "flex", alignItems: "baseline", gap: 9, flexWrap: "wrap" }}>
          <SLabel>Sizing</SLabel>
          <span style={{ fontSize: 11.5, color: C.muted }}>suggestions only — shown beside your own number, never applied</span>
          {/* The regime card that used to head the tab repeated the header strip; the two flags it
              carried are kept here, beside the multiplier they cut by ×0.7. */}
          {rm.source !== "measured" && contested && chip("⚖ CONTESTED", C.amber, C.aBg, C.aBdr)}
          {rm.source !== "measured" && regimeDiverged && chip("📌 PINNED≠LIVE", C.amber, C.aBg, C.aBdr)}
          <span style={{ marginLeft: "auto", fontSize: 12.5 }} title={rm.reasons.join(' · ')}>
            {rm.source === "measured" ? (<>
              <span style={{ color: C.lbl, fontWeight: 700 }}>size ×</span> <b style={{ color: C.text }}>{rm.mult.toFixed(2)}</b>
              <span style={{ color: C.muted, fontSize: 11.5 }}> = regime mix ×{rm.base.toFixed(2)} × conditions ×{rm.condMult} ({rm.band}){rm.creditCapped ? ` · credit cap ×${CREDIT_DANGER_CAP_LABEL.replace(/^×/, "")}` : ""}</span>
            </>) : (<>
              <span style={{ color: C.lbl, fontWeight: 700 }}>regime ×</span> <b style={{ color: liveRegime?.color }}>{rm.mult.toFixed(2)}</b>
              <span style={{ color: C.muted, fontSize: 11.5 }}> ({rm.reasons[rm.reasons.length - 1]} · consensus — the measured state has not loaded)</span>
            </>)}
          </span>
          {/* The live multiplier stays on the header — it is the one number here you read without
              intending to change anything, and it is the reason to open the rest. */}
          <button onClick={() => setShowSizing(v => !v)} style={{ cursor: "pointer", background: C.surf, color: C.mid, border: "1.5px solid " + C.bdr, borderRadius: 7, padding: "4px 10px", fontSize: 12, fontWeight: 700 }}>{showSizing ? "Hide" : "Show"}</button>
        </div>
        {showSizing && (<>
        <div style={{ marginTop: 9, display: "flex", gap: 16, flexWrap: "wrap", alignItems: "flex-end" }}>
          <label style={{ fontSize: 12, color: C.lbl, fontWeight: 700 }}>Account equity ({baseCcy})<br />
            <NumCommit dk="equity" drafts={drafts} setDraft={setDraft} clearDraft={clearDraft} value={settings.equity} placeholder="e.g. 250000" width={124}
              title="A rough figure is fine — sizing is linear in equity, so being 5% out moves a suggestion by 5%."
              onCommit={v => { setSettings(({ equitySource: _src, ...x }) => ({ ...x, equity: v, equityAsOf: new Date().toISOString().slice(0, 10) })); touch(); }} />
            {(() => {
              const f = equityFreshness(settings.equityAsOf);
              if (settings.equity == null) return null;
              return (
                <div style={{ fontSize: 10.5, fontWeight: 600, color: f.stale ? C.amber : C.lbl, marginTop: 2 }}
                  title={`Sizing scales linearly with equity, so it is refreshed on your schedule rather than synced — a figure within ~${EQUITY_STALE_DAYS} days is plenty.`}>
                  {f.days == null ? "no date recorded" : f.days === 0 ? "as of today" : `as of ${settings.equityAsOf} · ${f.days}d ago`}
                  {settings.equitySource === "ibkr" ? " · from the IBKR statement" : " · typed"}
                  {f.stale ? <StaleChip /> : null}
                </div>
              );
            })()}
            {/* ── THE STATEMENT'S NLV BESIDE THE TYPED ONE ──
                From the IBKR sync (lib/flex.js navOf). Filled in when the field is empty, flagged
                when the two are more than NAV_DRIFT_PCT apart, and — when the saved Flex query has
                no NAV section — said plainly, with nothing changed. */}
            {(() => {
              const n = navCheck({ equity: settings.equity, equityAsOf: settings.equityAsOf, nav: flexNote?.nav ?? null, baseCcy });
              const use = () => { setSettings(x => ({ ...x, equity: n.value, equityAsOf: n.asOf, equitySource: "ibkr" })); touch(); };
              const line = { fontSize: 10.5, fontWeight: 600, marginTop: 2, maxWidth: 300, lineHeight: 1.4 };
              if (n.state === "missing") return <div style={{ ...line, color: C.muted }}>IBKR NLV: {n.reason}</div>;
              if (n.state === "currency") return <div style={{ ...line, color: C.muted }}>IBKR NLV {fmtCcy(n.value, n.currency)} ({n.asOf}) — {n.reason}</div>;
              const link = (t) => <button onClick={use} style={{ cursor: "pointer", background: "none", border: "none", padding: 0, color: C.blue, fontWeight: 800, fontSize: 10.5 }}>{t}</button>;
              if (n.state === "prefill") return <div style={{ ...line, color: C.lbl }}>IBKR NLV {fmtCcy(n.value, baseCcy)} ({n.asOf}) · {link("use it")}</div>;
              if (n.state === "agrees") return <div style={{ ...line, color: C.green }}>✓ within {NAV_DRIFT_PCT}% of IBKR NLV {fmtCcy(n.value, baseCcy)} ({n.asOf}){n.newer && settings.equitySource !== "ibkr" ? <> · {link("take the statement's")}</> : null}</div>;
              return (
                <div style={{ ...line, color: C.amber }}>
                  ⚠ {n.driftPct > 0 ? "+" : "−"}{Math.abs(n.driftPct)}% from IBKR NLV {fmtCcy(n.value, baseCcy)} ({n.asOf}) · {link("take the statement's")}
                </div>
              );
            })()}
          </label>
          <label style={{ fontSize: 12, color: C.lbl, fontWeight: 700 }}>Risk / trade (%)<br />
            {nInput(settings.baseRiskPct, v => { setSettings(x => ({ ...x, baseRiskPct: v === "" ? null : v })); touch(); }, "1", 64)}</label>
          {/* ── THE TRADES WATERMARK ──
              The date from which the IBKR statement is the record of fills. Before it, the console's
              hand-entered history stands (bulk averages that no per-trade statement line will ever
              match 1:1); from it, statement fills are adopted and applied. It existed only as
              settings.flexTradesFrom, settable by typing ?from= into the sync URL. A replay that
              reaches back over hand-kept history creates phantom rows and fails the gate. */}
          <label style={{ fontSize: 12, color: C.lbl, fontWeight: 700 }}
                 title="Fills in the IBKR statement dated on or after this day are taken from the statement; earlier ones are yours as entered. Set it to the first day the statement, not your hand entry, should be the record — a batch that reaches back over hand-entered bulk history will not reconcile.">
            IBKR is the record from<br />
            <input type="date" value={settings.flexTradesFrom || ""} onChange={e => { setSettings(x => ({ ...x, flexTradesFrom: e.target.value || null })); touch(); }}
              style={{ padding: "5px 8px", border: "1.5px solid " + (settings.flexTradesFrom ? C.blue : C.aBdr), borderRadius: 7, fontSize: 12, background: C.surf, color: C.text }} />
            <div style={{ fontSize: 10.5, fontWeight: 600, color: settings.flexTradesFrom ? C.lbl : C.amber, marginTop: 2 }}>
              {settings.flexTradesFrom ? "statement fills adopted from this day" : "unset — statement fills are not ingested"}
            </div>
          </label>
          {/* ── INDEX ETFs EXEMPT FROM THE SINGLE-NAME CAP ──
              QQQ Oct16 730C ×3 carries ~42% of NLV in delta-notional on $2,268 of premium. Flagging
              that on every index trade makes the flag noise; the portfolio delta target governs
              those. Sector, thematic and single-country ETFs stay in — that is real concentration. */}
          <label style={{ fontSize: 12, color: C.lbl, fontWeight: 700 }}
                 title="Roots the sizer's single-name cap does not flag. Their delta-notional is still computed and shown; the 1.0× portfolio delta target governs them. Comma-separated.">
            Index ETFs exempt from the single-name cap<br />
            <input value={Array.isArray(settings.sizerExempt) ? settings.sizerExempt.join(", ") : SINGLE_NAME_EXEMPT.join(", ")}
              onChange={e => { const list = e.target.value.split(",").map(x => x.trim().toUpperCase()).filter(Boolean); setSettings(x => ({ ...x, sizerExempt: list })); touch(); }}
              style={{ padding: "5px 8px", border: "1.5px solid " + C.bdr, borderRadius: 7, fontSize: 12, background: C.surf, color: C.text, minWidth: 160, textTransform: "uppercase" }} />
            <div style={{ fontSize: 10.5, fontWeight: 600, color: C.lbl, marginTop: 2 }}>
              shown, never flagged · sector and single-country ETFs keep the cap
            </div>
          </label>
          <label style={{ fontSize: 12, color: C.lbl, fontWeight: 700 }}>Default allocation (%)<br />
            {nInput(settings.targetPct, v => { setSettings(x => ({ ...x, targetPct: v === "" ? null : v })); touch(); }, "5", 64)}</label>
          {/* ── THE HOLD-TYPE SETTINGS, IN ONE PLACE (lib/holdTypes.js) ──
              1R is the trading sleeve's unit of risk (Trade and Event tests); the drawdown budget is a
              % of the FAMILY book, not this account (Long hold test); the caps are on this account's
              NLV. Each number says which base it uses. */}
          {[["oneR", "1R ($, trading sleeve)", "2000", 80], ["familyBook", "Family book ($)", "e.g. 550000", 100], ["ddBudgetPct", "Drawdown budget (% of family book)", "2.5", 64],
            ["singleNamePct", "Single-name cap (% NLV)", "10", 64], ["clusterPct", "Cluster guide (% NLV)", "15", 64]].map(([k, label, ph, w]) => (
            <label key={k} style={{ fontSize: 12, color: C.lbl, fontWeight: 700 }}>{label}<br />
              {nInput(settings.hold?.[k], v => { setSettings(x => ({ ...x, hold: { ...(x.hold || {}), [k]: v === "" ? null : v } })); touch(); }, ph, w)}</label>
          ))}
          <div style={{ fontSize: 11.5, color: C.muted, flex: "1 1 240px", lineHeight: 1.55 }}>
            <b style={{ color: C.mid }}>Equity is meant to be approximate.</b> Sizing is linear in it, so a figure 5% out moves a
            suggestion by 5% — which never changes a swing decision. Refresh it when the book has moved materially, not daily;
            sizes are rounded to match that precision.<br />
            <b>Risk</b> sizes so a stop-out costs a fixed % of the book — for swings with an invalidation level.
            <b> Allocation</b> targets a % of the book — for long holds where the thesis, not a price, is the exit.
            Each position picks its own; both are scaled by the regime multiplier and netted against what you already hold.
          </div>
        </div>
        <div style={{ marginTop: 11 }}>
          <div style={{ fontSize: 11, fontWeight: 800, color: C.muted, textTransform: "uppercase", letterSpacing: 0.5, marginBottom: 6 }}>Regime multipliers</div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 9 }}>
            {Object.keys(REGIME_SIZING).map(k => {
              const isLive = liveRegime?.id === k;
              return (
                <label key={k} style={{ fontSize: 11.5, color: isLive ? C.text : C.lbl, fontWeight: isLive ? 800 : 600, border: "1.5px solid " + (isLive ? (liveRegime?.color || C.blue) : C.bdr), borderRadius: 8, padding: "5px 9px", background: isLive ? (liveRegime?.bg || C.surf) : C.surf }}>
                  {/* The measured regime (as the header), and each regime's weight in the mix the size uses. */}
                  {REGIME_SIZING[k].label}{isLive ? (marketState?.probs ? " ● measured" : " ● consensus") : ""}{marketState?.probs?.[k] != null ? <span style={{ fontWeight: 600, color: C.muted }}> · {marketState.probs[k]}%</span> : null}<br />
                  {nInput(settings?.sizing?.[k] ?? REGIME_SIZING[k].mult, v => { setSettings(x => ({ ...x, sizing: { ...(x.sizing || {}), [k]: v === "" ? null : v } })); touch(); }, String(REGIME_SIZING[k].mult), 60)}
                </label>
              );
            })}
          </div>
          <div style={{ fontSize: 11, color: C.lbl, marginTop: 6 }}>{rm.source === "measured"
            ? <>Each box is that regime's own multiplier; the highlighted one is the most likely regime, not the size. The size blends all four by their measured odds, then applies the conditions band (calm ×1 · caution ×0.8 · stress ×0.6 · crisis ×0.4). Credit-DANGER caps it at {CREDIT_DANGER_CAP_LABEL}.
              {rm.mix && <div style={{ marginTop: 4, color: C.mid, fontWeight: 700, fontVariantNumeric: "tabular-nums" }}>
                Today: {rm.mix.map(t => `${t.prob}% × ${+t.mult.toFixed(2)}`).join(" + ")} = ×{rm.base.toFixed(2)} · × {rm.condMult} ({rm.band}) = <span style={{ color: C.text }}>×{(rm.base * rm.condMult).toFixed(2)}</span>{rm.creditCapped ? ` → capped at ${CREDIT_DANGER_CAP_LABEL} (credit danger)` : ""}
              </div>}</>
            : <>The measured state has not loaded, so the size uses the consensus regime alone. Credit-DANGER caps the multiplier at {CREDIT_DANGER_CAP_LABEL}; a contested, pinned≠live or stale consensus takes a further haircut (×0.7 at most).</>}</div>
        </div>
        </>)}
        </>} />

      {/* ── THE COMMAND BAR ──
          Under the sizer, so a size is worked out before the trade is typed: TICKER · direction ·
          instrument · [qty @ price] · Add.
          Typed as one line or set from the pills, which rewrite the same line. With a fill the card
          is created OPEN, in one action; without, WATCHING. Press n anywhere to get here. */}
      <Card>
        <div style={{ display: "flex", gap: 9, alignItems: "center", flexWrap: "wrap" }}>
          <SLabel>Add a trade</SLabel>
          <input ref={cmdRef} value={cmd} onChange={e => onCmd(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter") addRow(); if (e.key === "Escape") { onCmd(""); e.target.blur(); } }}
            placeholder="TICKER · long/short · shares/option/spread/future · qty @ price"
            style={{ flex: "1 1 340px", minWidth: 220, padding: "7px 11px", border: "1.5px solid " + (parsed.baseError && cmd ? C.aBdr : C.bdr), borderRadius: 8, fontSize: 13.5, background: C.surf, color: C.text }} />
          <button onClick={() => setSymHint(h => !h)} aria-label="How to write the ticker"
            title="US: QQQ · Hong Kong: 0981.HK or just 981 · Korea: 005930 · Europe: ASML.AS, SHEL.L · crypto: BTC-USD · futures: MNQ, MGC, COIL · a contract: QQQ Oct16'26 730C"
            style={{ cursor: "pointer", width: 22, height: 22, borderRadius: 999, border: "1.5px solid " + (symHint ? C.blue : C.bdr), background: C.surf, color: symHint ? C.blue : C.muted, fontSize: 12, fontWeight: 800 }}>?</button>
          <Btn onClick={addRow} disabled={addBlocked} color={C.onFill} bgColor={C.blue} label="+ Add" />
        </div>
        {/* The pills: what the line says, and a way to change it without retyping. */}
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginTop: 8, fontSize: 12 }}>
          {(() => {
            const rewrite = ({ side = addSide, kind = addKind }) => {
              const fill = addFill.state === "open" ? ` ${addFill.qty} @ ${priceText(addFill.price)}` : "";
              setCmd(`${addSym || ""} ${side} ${kind}${fill}`.trim());
            };
            return (<>
              <span style={{ display: "inline-flex", border: "1.5px solid " + C.bdr, borderRadius: 8, overflow: "hidden" }}>
                {SIDES.map(sd => (
                  <button key={sd} onClick={() => rewrite({ side: sd })} disabled={!addSym}
                    style={{ cursor: addSym ? "pointer" : "default", padding: "4px 10px", fontSize: 11.5, fontWeight: 800, border: "none",
                             background: addSide === sd ? (sd === "short" ? C.blue : C.green) : C.surf, color: addSide === sd ? C.onFill : C.mid }}>
                    {SIDE_LABEL[sd]}
                  </button>
                ))}
              </span>
              <span style={{ display: "inline-flex", border: "1.5px solid " + C.bdr, borderRadius: 8, overflow: "hidden" }}>
                {INSTRUMENTS.map(k => (
                  <button key={k} onClick={() => rewrite({ kind: k })} disabled={!addSym}
                    style={{ cursor: addSym ? "pointer" : "default", padding: "4px 10px", fontSize: 11.5, fontWeight: 700, border: "none",
                             background: addKind === k ? C.blBg : C.surf, color: addKind === k ? C.blue : C.mid }}>
                    {INSTRUMENT_LABEL[k]}
                  </button>
                ))}
              </span>
              <label style={{ fontSize: 11, color: C.lbl, fontWeight: 700, display: "inline-flex", gap: 5, alignItems: "center" }}>fill date
                <input type="date" value={addDate} onChange={e => setAddDate(e.target.value)} style={{ padding: "3px 6px", border: "1.5px solid " + C.bdr, borderRadius: 6, fontSize: 11.5, background: C.surf, color: C.text }} />
              </label>
              {[
                { k: "qty", label: "qty", value: fillQty, set: setFillQty, ph: "e.g. 15", w: 70 },
                { k: "price", label: addKind === "spread" ? "combo price" : "price", value: fillPrice, set: setFillPrice,
                  ph: addKind === "spread" && addSide === "short" ? "0.85 or 0.85cr" : "e.g. 0.85", w: 96,
                  title: addKind === "spread" ? "Net debit or credit per spread. A short spread may take a credit: -0.85 or 0.85cr." : undefined },
              ].map(f => {
                const miss = addFill.prompt?.field === f.k;
                return (
                  <label key={f.k} title={f.title} style={{ fontSize: 11, color: C.lbl, fontWeight: 700, display: "inline-flex", flexDirection: "column", gap: 2, position: "relative" }}>
                    <span style={{ display: "inline-flex", gap: 5, alignItems: "center" }}>{f.label}
                      <input value={f.value} placeholder={f.ph} inputMode="decimal"
                        onChange={e => { f.set(e.target.value); fillFromBar.current = false; setAddErr(null); }}
                        onKeyDown={e => { if (e.key === "Enter") addRow(); }}
                        style={{ width: f.w, padding: "3px 6px", border: "1.5px solid " + (miss ? C.aBdr : C.bdr), borderRadius: 6, fontSize: 11.5, background: C.surf, color: C.text }} />
                    </span>
                    {miss && <span style={{ fontSize: 11, color: C.amber, fontWeight: 700 }}>{addFill.prompt.text}</span>}
                  </label>
                );
              })}
            </>);
          })()}
          <span style={{ color: parsed.baseError && cmd ? C.amber : C.muted, fontWeight: parsed.baseError && cmd ? 700 : 500 }}>
            {!cmd ? "e.g. SOFI long shares 500 @ 16.675 — with a fill the card opens as OPEN; without, as WATCHING"
              : parsed.baseError || !parsed.symbol ? `⚠ ${parsed.baseError || parsed.error}`
              : commandSummary(parsed, addFill)}
          </span>
        </div>
        {/* What the feed resolved the ticker to — the name, so a number computed on the wrong
            instrument cannot look like one computed on the right one. */}
        {addSym && addKind !== "option" && addKind !== "spread" && resolved?.for === addSym && (
          <div style={{ marginTop: 5, fontSize: 11.5, color: resolved.unresolved ? C.amber : C.mid, lineHeight: 1.5 }}>
            {resolved.unresolved
              ? <>⚠ the feed has no quote for <b>{resolved.for}</b>{resolved.tried?.length ? ` (tried ${resolved.tried.join(", ")})` : ""} — it will be added as typed; set <i>Quote as</i> on the card if the feed calls it something else</>
              : <>resolves to <b>{resolved.symbol}</b>{resolved.name ? ` · ${resolvedLabel(resolved)}` : ""}{resolved.symbol !== resolved.for ? <span style={{ color: C.lbl }}> · {resolved.why}</span> : null}{resolved.front ? <span style={{ color: C.lbl }}> · front {resolved.front}</span> : null}</>}
          </div>
        )}
        {tickerHint(addSym) && (
          <div style={{ fontSize: 11.5, color: C.amber, marginTop: 5, lineHeight: 1.5 }}>⚠ {tickerHint(addSym).text} Type the one you mean, or add the row and set <i>Quote as</i>.</div>
        )}
        {symHint && (
          <div style={{ fontSize: 11.5, color: C.muted, marginTop: 6, lineHeight: 1.5 }}>
            How the feed spells it — <b>US</b> QQQ · <b>Hong Kong</b> 0981.HK, or just 981 · <b>Korea</b> 005930 · <b>Europe</b> ASML.AS, SHEL.L, MC.PA, SAP.DE · <b>crypto</b> BTC-USD, ETH-USD · <b>futures</b> MNQ, MGC, COIL · <b>a contract</b> QQQ Oct16'26 730C. Words after the ticker: long/short · shares/option/spread/future · qty @ price.
          </div>
        )}
        {(addKind === "option" || addKind === "spread") && (
          <div style={{ marginTop: 10 }}>
            <LegTable legs={addLegs} setLegs={setAddLegs} chain={chain?.symbol === addSym.trim().toUpperCase() ? chain : null} max={addKind === "option" ? 1 : MAX_LEGS} />
            <div style={{ fontSize: 11.5, color: C.muted, marginTop: 6, lineHeight: 1.5 }}>
              {addLegs.some(l => l.expiry) ? <>Hard exit date defaults to <b>{defaultHardDate(addLegs) || "—"}</b> (expiry − 7 days), editable on the card.</> : "Leave the table empty and the card opens WATCHING with it, to fill in there."}
              {" "}A first fill is <b>qty</b> and <b>combo price</b> (net debit, or a credit on a short spread: −0.85 or 0.85cr); the card is valued at the live combo mark.
            </div>
          </div>
        )}
        {addErr && <div style={{ fontSize: 12, color: C.red, fontWeight: 700, marginTop: 6 }}>⚠ {addErr}</div>}
      </Card>

      {/* ── THE TABS ── Watching · Open · Archive · Crypto. One state on screen at a time, each
          card carrying its pill; a card that changes state moves tabs and the toast says where.
          Crypto carries no count: it is balances by venue and chain, not rows. */}
      {/* PROMINENT ON PURPOSE. This used to be a row of underlined words that read as a sub-heading,
          and a reader scrolling down from the sizer went straight past it. Now a segmented control on
          its own panel: the active state is a filled block, every count is a badge, and the row is
          as wide as the cards it switches between. */}
      {/* And PINNED: it sticks just under the app's own sticky nav (--nav-h, measured in App.jsx),
          so the state you are reading is always on screen and one click away from the others. */}
      <div className="mwd-tabrow" role="tablist" aria-label="Book" style={{ display: "flex", gap: 6, overflowX: "auto", margin: "14px 0 12px",
        padding: 6, background: C.inset, border: "1.5px solid " + C.bdrMd, borderRadius: 12,
        position: "sticky", top: "calc(var(--nav-h, 0px) + 6px)", zIndex: 60, boxShadow: "0 4px 12px rgba(0,0,0,0.12)" }}>
        {BOOK_TABS.map(t => {
          const on = !searching && bookTab === t.id;
          const n = t.id === "ARCHIVED" ? tabs.ARCHIVED.length + tabs.CLOSED.length : tabs[t.id]?.length ?? "";
          return (
            <button key={t.id} className="mwd-booktab" role="tab" aria-selected={on} onClick={() => { setBookTab(t.id); setBookQuery(""); }} style={{
              flex: "1 1 0", minWidth: 110, display: "flex", alignItems: "center", justifyContent: "center", gap: 8,
              background: on ? C.blue : "transparent", border: "1.5px solid " + (on ? C.blue : "transparent"), borderRadius: 9,
              color: on ? C.onFill : C.text, padding: "10px 16px", fontSize: 15.5, fontWeight: 800, cursor: "pointer", whiteSpace: "nowrap",
              boxShadow: on ? "0 1px 4px rgba(0,0,0,0.18)" : "none" }}>
              {t.label}
              {n !== "" && <span className="mwd-booktab-n" style={{ fontSize: 12, fontWeight: 800, minWidth: 22, padding: "1px 7px", borderRadius: 999,
                background: on ? C.surf : C.bdr, color: on ? C.blue : C.mid }}>{n}</span>}
            </button>
          );
        })}
      </div>
      {/* ── SEARCH ── by ticker, company, tag, an option's contract or the thesis. Every word has
          to match, so "nvda put" narrows rather than widens. / jumps here; Esc clears. */}
      <div style={{ display: "flex", alignItems: "center", gap: 8, margin: "-4px 0 12px" }}>
        <input ref={searchRef} type="search" value={bookQuery} onChange={e => setBookQuery(e.target.value)}
          onKeyDown={e => { if (e.key === "Escape") { setBookQuery(""); e.currentTarget.blur(); } }}
          placeholder="Search positions — ticker, company, tag, contract, thesis (not crypto) · press / to jump here" aria-label="Search positions"
          style={{ flex: "1 1 auto", minWidth: 0, fontSize: 14, padding: "8px 11px", borderRadius: 9, background: C.surf, color: C.text,
                   border: "1.5px solid " + (searching ? C.blue : C.bdrMd), outline: "none" }} />
        {searching && <button onClick={() => setBookQuery("")} style={{ cursor: "pointer", fontSize: 12, fontWeight: 700, padding: "7px 11px",
          borderRadius: 8, background: "transparent", color: C.muted, border: "1px solid " + C.bdr, whiteSpace: "nowrap" }}>Clear</button>}
      </div>
      {searching && (
        <>
          <div style={{ fontSize: 12, color: C.lbl, margin: "0 2px 10px" }}>
            {found.total ? `${found.total} match${found.total === 1 ? "" : "es"} for “${bookQuery.trim()}” across Watching, Open and the Archive` : `Nothing in Watching, Open or the Archive matches “${bookQuery.trim()}”.`}
            {found.cryptoSkipped > 0 && <> · {found.cryptoSkipped} crypto row{found.cryptoSkipped === 1 ? " also matches" : "s also match"} — crypto isn't searched; it's on the Crypto tab.</>}
          </div>
          {found.groups.map(g => (
            <Section key={g.state} title={g.label} list={g.rows} ctx={ctx}
              mode={{ WATCHING: "setup", OPEN: "open", CLOSED: "closed", ARCHIVED: "archived" }[g.state]} />
          ))}
        </>
      )}
      {/* Setups have no size to sort by and no rule worth keeping, so they are simply in your
          order, always. */}
      {shownTab === "WATCHING" && <Section title="Watching" note="no position yet; levels are being watched · record the first fill inside the card" list={setups} mode="setup" ctx={ctx} reorder />}
      {/* Biggest first. Import order is meaningless, and the position that most deserves a second
          look each morning is the one carrying the most of the book. Rows whose market value cannot
          be converted sort last rather than to the top as a zero. */}
      {shownTab === "OPEN" && <Section title="Open" note="spot / swing holds, scaled in and out · options and spreads under their underlying"
        list={(() => {
          // Size order first; Tag then groups it (stable, so each group stays biggest-first).
          const bySize = [...openPos].sort((a, b) => (convert(b.pnl.marketValue, b.currency || "USD", baseCcy, fxRates) ?? -1) - (convert(a.pnl.marketValue, a.currency || "USD", baseCcy, fxRates) ?? -1));
          const ordered = openSort === "manual" ? openPos : openSort === "tag" ? sortByGroup(bySize) : bySize;
          return groupAdjacent(filterByGroups(ordered, openFilter), underlyingOf);
        })()}
        filter={{ value: openFilter, set: setOpenFilter, counts: groupCounts(openPos), total: openPos.length }}
        mode="open" ctx={ctx} reorder={openSort === "manual" && openFilter.length === 0}
        sort={{ value: openSort, set: setOpenSort, options: [["size", "Size"], ["tag", "Tag"], ["manual", "Custom"]] }}
        groupOf={underlyingOf}
        groupLine={(root) => {
          const g = bookX.book?.byUnderlying?.[root];
          // byUnderlying is in the BASE currency (lib/bookExposure.js converts every line first):
          // labelling it with the row's currency printed a dollar figure as HK$ (audit, 27 Dec).
          const ccy = ctx.baseCcy || "USD";
          return (
            <div style={{ display: "flex", gap: "4px 14px", flexWrap: "wrap", alignItems: "baseline", padding: "3px 8px 2px", fontSize: 12, color: C.mid }}>
              <span style={{ fontSize: 10.5, fontWeight: 800, color: C.lbl, textTransform: "uppercase", letterSpacing: 0.5 }}>{root} combined</span>
              {g ? <>
                <span>Δ <b style={{ color: C.text }}>{money(g.deltaNotional, ccy)}</b>{g.pctNlv != null && <span style={{ color: C.lbl }}> ({g.pctNlv}% NLV)</span>}</span>
                <span style={{ color: C.lbl }}>shares {money(g.shares, ccy)} · options {money(g.options, ccy)}{g.unpriced > 0 ? ` · ${g.unpriced} unpriced` : ""}</span>
              </> : <span style={{ color: C.lbl }}>delta-notional awaits the greeks feed</span>}
            </div>
          );
        }} />}

      {/* ── THE PERP BOOK, AS THE VENUE HAS IT ─────────────────────────────────────────────────
          The address was configured and nothing appeared, because live positions only rendered
          onto a row somebody had already typed `HL:BTC` into. The data was being fetched and
          discarded. It shows here whether or not a row exists, and says which ones the book is
          not tracking — that is the whole point of having handed over an address. */}
      {/* ── ONE CARD ────────────────────────────────────────────────────────────────────────
          Perps, the exchange ledger, the wallet header and one card per chain came to eight card
          borders and eight headers for a single address, and the answer to "what is in the wallet"
          was a screen of scrolling. They are one card now.
          What is NOT merged is the balances. Chains are not fungible without a bridge and the
          exchange ledger is not the wallet, so there is still no grand total and still one section
          per chain — the header carries the two figures that are separately meaningful rather than
          a sum that would describe a position you cannot take. */}
      {shownTab === "CRYPTO" && !(livePerps.length > 0 || hlSpot?.rows?.length > 0 || wallet?.chains?.some(c => c.ok && c.rows.length > 0)) && (
        <Card><div style={{ fontSize: 12.5, color: C.muted }}>Nothing read yet — no perps, exchange balances or on-chain holdings for the configured address. Refresh prices to read again.</div></Card>
      )}
      {shownTab === "CRYPTO" && (livePerps.length > 0 || hlSpot?.rows?.length > 0 || wallet?.chains?.some(c => c.ok && c.rows.length > 0)) && (
      <Card>
        <div style={{ display: "flex", alignItems: "baseline", gap: 9, flexWrap: "wrap",
                      paddingBottom: 9, borderBottom: "1.5px solid " + C.bdrMd }}>
          <SLabel>🪙 Crypto</SLabel>
          <span style={{ fontSize: 11.5, color: C.muted }}>one address · read-only</span>
          <div style={{ marginLeft: "auto", display: "flex", gap: 12, alignItems: "baseline", fontSize: 13 }}>
            {chainAt && <span style={{ fontSize: 11, color: C.muted }} title={`On-chain balances last read ${chainAt}`}>read {readAgo(chainAt)}</span>}
            {hlSpot?.total != null && <span><span style={{ color: C.lbl, fontSize: 11, fontWeight: 700 }}>EXCHANGE </span><b>{fmtCcy(hlSpot.total, "USD")}</b></span>}
            {wallet?.total != null && <span><span style={{ color: C.lbl, fontSize: 11, fontWeight: 700 }}>ON CHAIN </span><b>{fmtCcy(wallet.total, "USD")}</b></span>}
          </div>
        </div>

      {livePerps.length > 0 && (
        <div style={{ marginTop: 10 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 9, flexWrap: "wrap",
                        padding: "8px 11px", background: C.surf, borderRadius: 8,
                        border: "1px solid " + C.bdr, borderLeft: "4px solid " + chainLook("Hyperliquid").tint }}>
            <ChainIcon look={chainLook("Hyperliquid")} />
            <b style={{ fontSize: 12.5, fontWeight: 800, color: C.text, letterSpacing: -0.1 }}>Hyperliquid — open perps</b>
            <span style={{ fontSize: 11, color: C.muted }}>live from the venue</span>
            <span style={{ marginLeft: "auto", fontSize: 11.5, color: C.lbl }}>{livePerps.length} position{livePerps.length === 1 ? "" : "s"}</span>
          </div>
          <div style={{ marginTop: 10 }}>
            {livePerps.map(p => (
              <div key={p.coin} style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap",
                   padding: "7px 0", borderBottom: "1px solid " + C.bdr, fontSize: 12.5 }}>
                <b style={{ minWidth: 64 }}>{p.coin}</b>
                <span style={{ fontSize: 11, fontWeight: 800, color: p.side === "short" ? C.red : C.green }}>
                  {p.side === "short" ? "SHORT" : "LONG"}
                </span>
                <span style={{ color: C.mid }}>{p.qty}</span>
                {p.entry != null && <span style={{ color: C.lbl, fontSize: 11.5 }}>@ {fmtPrice(p.entry, { maxDp: 4 })}</span>}
                {p.leverage != null && <span style={{ fontSize: 11, color: C.lbl }}>{p.leverage}× {p.leverageType || ""}</span>}
                {/* THE VENUE'S OWN LIQUIDATION PRICE, never an estimate wearing its name. Console
                    only — it is size and leverage restated, and never reaches the card. */}
                {p.liquidationPx != null && (
                  <span style={{ fontSize: 11.5, fontWeight: 700, color: C.amber }}>liq {fmtPrice(p.liquidationPx, { maxDp: 4 })}</span>
                )}
                {!trackedPerps.has(p.coin) && (
                  <span style={{ fontSize: 11, color: C.blue, fontWeight: 700 }} title={`Add a setup with the ticker HL:${p.coin} to track this in the book`}>
                    not in your book — add HL:{p.coin}
                  </span>
                )}
                <span style={{ marginLeft: "auto", display: "inline-flex", gap: 9, alignItems: "baseline" }}>
                  {p.unrealizedPnl != null && (
                    <b style={{ color: p.unrealizedPnl >= 0 ? C.green : C.red }}>{fmtCcy(p.unrealizedPnl, "USD")}</b>
                  )}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Two BALANCE sets, deliberately not one. Hyperliquid's ledger is what the exchange holds
          for the address; the wallet is what the address holds itself, on chain. */}
      <Holdings data={hlSpot} title="Hyperliquid — spot ledger" note="balances on the exchange"
                open={showSpot} onToggle={() => setShowSpot(v => !v)} money={fmtCcy} bare
                look={chainLook("Hyperliquid")} />
      {/* ── THE WALLET, ONE CARD PER CHAIN ─────────────────────────────────────────────────────
          Deliberately not one merged list. The same address holds different things on six chains
          and the balances are not fungible across them without a bridge, so a combined "you have
          3.2 ETH" would describe a position you cannot take. The header carries the sum for the
          one question that IS cross-chain — how much is out there — and every row underneath
          stays attached to the chain it is actually on. */}
      {wallet?.chains?.some(c => c.ok && c.rows.length > 0) && (
        <>
          <div style={{ marginTop: 13, paddingTop: 10, borderTop: "1px solid " + C.bdr }}>
            {/* The diagnostics belong ABOVE the chains and outside any one of them — what discovery
                could and could not see is a statement about the read, not about a chain. */}
            <div style={{ display: "flex", alignItems: "baseline", gap: 9, flexWrap: "wrap" }}>
              <b style={{ fontSize: 11, fontWeight: 800, color: C.lbl, letterSpacing: 0.5, textTransform: "uppercase" }}>Wallet — on chain</b>
              <span style={{ fontSize: 11, color: C.muted }}>
                {wallet.chains.filter(c => c.ok && c.rows.length).length} chains · priced by Hyperliquid
              </span>
            </div>
            {/* A chain that did not answer is NAMED. A total silently missing one is worse than a
                smaller total with a reason beside it. */}
            {wallet.unreachable?.length > 0 && (
              <div style={{ marginTop: 6, fontSize: 11.5, color: C.amber, fontWeight: 700 }}>
                ⚠ Not counted: {wallet.unreachable.map(u => `${u.chain} (${u.error})`).join(" · ")}
              </div>
            )}
            {/* WHICH QUESTION WAS ACTUALLY ANSWERED. "You hold nothing else" and "I cannot see
                anything else" are different claims and must not render the same. Without an
                indexer key the wallet can only check a fixed list of contracts — because an ERC-20
                balance lives inside each token's own contract and no chain indexes the reverse. */}
            {(() => {
              const live = wallet.chains.filter(c => c.ok);
              const discovered = live.filter(c => c.discovery?.used);
              const cut = live.filter(c => c.discovery?.truncated);
              if (!wallet.discoveryConfigured) return (
                <div style={{ marginTop: 6, fontSize: 11.5, color: C.amber }}>
                  Listed balances only — {live.reduce((a, c) => a + (c.discovery?.seen || 0), 0)} known token contracts are
                  checked per load. Anything else you hold is <b>not visible</b>, rather than absent: no chain indexes
                  which tokens an address owns. Set {"ALCHEMY_API_KEY"} to read the full set.
                </div>
              );
              // A LOWER COUNT WITHOUT A REASON IS NOT A DIAGNOSIS. The likeliest cause is a
              // network not enabled on the Alchemy app — the key is per-account but each network
              // is switched on per app — and that failure is silent by design: discovery falls
              // back to the fixed list and the chain still reports a total. So the chain names
              // itself and quotes what the indexer actually said.
              const fellBack = live.filter(c => c.discovery?.configured && !c.discovery.used && c.discovery.error);
              return (
                <>
                  <div style={{ marginTop: 6, fontSize: 11.5, color: C.muted }}>
                    Full discovery on {discovered.length} of {live.length} chains — every token held, not a fixed list.
                    {cut.length > 0 && <b style={{ color: C.amber }}> {cut.length} chain{cut.length === 1 ? "" : "s"} had more tokens than one read returns; the rest are not counted.</b>}
                  </div>
                  {(() => {
                    // Priced from a pool that nothing vouches for: shown on their rows, held out of
                    // the total. A pool's depth says a pool exists, not that you can sell into it,
                    // and an airdrop is built to look valuable.
                    const un = live.reduce((a, c) => a + (c.unverified?.count || 0), 0);
                    const val = live.reduce((a, c) => a + (c.unverified?.value || 0), 0);
                    if (!un) return null;
                    return (
                      <div style={{ marginTop: 5, fontSize: 11.5, color: C.amber }}>
                        {un} unsolicited token{un === 1 ? "" : "s"} worth a nominal {fmtCcy(val, "USD")} shown but <b>not counted</b>
                        <span style={{ color: C.muted, fontWeight: 400 }}> — arrived without anything going out of the wallet, and priced only by a pool nobody vouches for. Anything swapped for counts.</span>
                      </div>
                    );
                  })()}
                  {fellBack.length > 0 && (
                    <div style={{ marginTop: 5, fontSize: 11.5, color: C.amber }}>
                      Fell back to the fixed list on {fellBack.map(c => `${c.chain} (${c.discovery.error})`).join(" · ")}
                      <span style={{ color: C.muted, fontWeight: 400 }}> — usually that network is not enabled on the Alchemy app.</span>
                    </div>
                  )}
                </>
              );
            })()}
            {wallet.chains.filter(c => c.ok && c.tokensUnlisted && !c.discovery?.used).map(c => (
              <div key={c.chain} style={{ marginTop: 6, fontSize: 11.5, color: C.muted }}>
                {c.chain}: native balance only — its token contracts are not published anywhere this can read
                without an indexer key, so anything else held there is not shown rather than counted as nothing.
              </div>
            ))}
          </div>
          {wallet.chains.filter(c => c.ok && c.rows.length > 0).map(c => (
            <Holdings key={c.key} data={c} title={c.chain}
                      note={`chain ${c.chainId}`}
                      open={chainOpen(c.key)} onToggle={() => toggleChain(c.key)} money={fmtCcy} bare
                      look={chainLook(c.chain)} />
          ))}
        </>
      )}
      </Card>
      )}

      {/* ── THE ARCHIVE TAB ── the record, with its performance summary and period subtotals.
          The rows are THE SAME CARD, read-only, inside the period bands — no table, no second
          layout for a phone. */}
      {/* Closed within the last 24 hours: still editable (a mistyped fill, a wrong exit), so it
          heads the archive rather than hiding in a tab that was empty most days. */}
      {shownTab === "ARCHIVED" && tabs.CLOSED.length > 0 && <Section title="Closed in the last 24h" note="still editable · realised P&L frozen · moves into the archive below after a day, or now" list={tabs.CLOSED} mode="closed" ctx={ctx} />}
      {shownTab === "ARCHIVED" && <Card>
        <div style={{ display: "flex", alignItems: "baseline", gap: 9, flexWrap: "wrap" }}>
          <SLabel>Archive — closed</SLabel>
          <span style={{ fontSize: 12, color: C.muted }}>{archived.length}{kindNow !== "all" ? ` of ${archivedAll.length}` : ""}</span>
          <div style={{ marginLeft: "auto", display: "flex", gap: 14, alignItems: "baseline", fontSize: 13, flexWrap: "wrap", rowGap: 4 }}>
            {/* Closed trades have no unrealised P&L by definition — every one of them is flat.
                Average return replaces it: the figure that says whether the trades were any good,
                which a total cannot, since it is dominated by whichever was largest. */}
            <span><span style={{ color: C.lbl, fontSize: 11, fontWeight: 700 }}>REALISED </span><b style={{ color: pnlCol(archiveStats.realized) }}>{fmtCcy(archiveStats.realized, baseCcy)}</b></span>
            {/* TWO RETURNS, AND WHY THEY DIFFER, ON HOVER. The average counts every trade the same, so
                one small option that lost 86% moves it two points; dollar-weighted is the return on
                the money actually put to work, every currency converted first. */}
            {(() => {
              const rt = archiveStats.ret;
              const pc = (v) => v == null ? "—" : (v > 0 ? "+" : "") + v + "%";
              const tip = [
                `Average return ${pc(rt.avgPct)}: each closed trade's % return, every trade counted equally (${rt.n} trades).`,
                `Median ${pc(rt.medianPct)}: the middle trade.`,
                `Dollar-weighted ${pc(rt.weightedPct)}: ${fmtCcy(rt.weightedRealised, baseCcy)} realised on ${fmtCcy(rt.capital, baseCcy)} of capital, every currency converted to ${baseCcy} first${rt.unconverted ? ` (${rt.unconverted} trade${rt.unconverted === 1 ? "" : "s"} with no FX rate left out)` : ""}.`,
                rt.worst && rt.best ? `Pulling hardest: ${rt.worst.label} ${pc(rt.worst.pct)} · ${rt.best.label} ${pc(rt.best.pct)}.` : null,
              ].filter(Boolean).join("\n");
              const lbl = { color: C.lbl, fontSize: 11, fontWeight: 700 };
              const won = (w) => w == null ? "" : ` · ${w}% won`;
              const pf = (v) => v == null ? "—" : v === Infinity ? "∞" : v.toFixed(2);
              const weighted = <span title={tip} style={{ cursor: "help" }}><span style={lbl}>$-WEIGHTED </span><b style={{ color: pnlCol(rt.weightedPct) }}>{pc(rt.weightedPct)}</b></span>;
              // PROFIT FACTOR, NOT A BLENDED WIN RATE. A win rate mixing shares (meant to win often)
              // with options (meant to win rarely, and big) describes neither; dollars won over dollars
              // lost is weighted by the money, like $-weighted beside it. Win rates live per kind.
              const pfTip = [
                `Profit factor ${pf(rt.profitFactor)}: ${fmtCcy(rt.grossWon, baseCcy)} won ÷ ${fmtCcy(rt.grossLost, baseCcy)} lost, every currency converted first.`,
                "Above 1 the trades made money; 1.5 is good, 2 is very good.",
                `Win rate across every trade: ${rt.winRate == null ? "—" : rt.winRate + "%"} (${rt.wins} won, ${rt.losses} lost).`,
              ].join("\n");
              const factor = <span title={pfTip} style={{ cursor: "help" }}><span style={lbl}>PROFIT FACTOR </span><b style={{ color: rt.profitFactor == null ? C.text : rt.profitFactor >= 1 ? C.green : C.red }}>{pf(rt.profitFactor)}</b></span>;
              // OPTIONS APART. With both kinds in view, shares and futures get their own average and
              // win rate, and options are read by their payoff — how often they win, how big a win
              // is against a loss — on the premium. With only one kind, one average says it all.
              const { other: sh, options: op } = archiveStats.split;
              if (!(op.n > 0 && sh.n > 0)) return (<>
                <span title={tip} style={{ cursor: "help" }}><span style={lbl}>AVG RETURN </span><b style={{ color: pnlCol(rt.avgPct) }}>{pc(rt.avgPct)}</b><span style={{ color: C.mid }}>{won(rt.winRate)}</span></span>
                {weighted}{factor}
              </>);
              const shTip = [
                `Shares & futures, ${sh.n} trades — return on the money put in.`,
                `Average ${pc(sh.avgPct)} · median ${pc(sh.medianPct)} · dollar-weighted ${pc(sh.weightedPct)} (${fmtCcy(sh.weightedRealised, baseCcy)} on ${fmtCcy(sh.capital, baseCcy)}).`,
                `Won ${sh.wins}, lost ${sh.losses} · profit factor ${pf(sh.profitFactor)}.`,
                sh.worst && sh.best ? `Pulling hardest: ${sh.worst.label} ${pc(sh.worst.pct)} · ${sh.best.label} ${pc(sh.best.pct)}.` : null,
              ].filter(Boolean).join("\n");
              const opTip = [
                `Options, ${op.n} trades — every figure is a % of the premium paid.`,
                `Won ${op.wins}, lost ${op.losses}${op.n - op.wins - op.losses ? `, ${op.n - op.wins - op.losses} flat` : ""}: ${op.winRate == null ? "—" : op.winRate + "%"} won · profit factor ${pf(op.profitFactor)}.`,
                `Average win ${pc(op.avgWinPct)} · average loss ${pc(op.avgLossPct)}. A premium sized to be lost reads −100% when it expires; what matters is that the wins pay for the losses.`,
                `On all premium: ${pc(op.weightedPct)} (${fmtCcy(op.weightedRealised, baseCcy)} on ${fmtCcy(op.capital, baseCcy)}).`,
              ].join("\n");
              return (<>
                <span title={shTip} style={{ cursor: "help" }}><span style={lbl}>SHARES &amp; FUT </span><b style={{ color: pnlCol(sh.avgPct) }}>{pc(sh.avgPct)}</b><span style={{ color: C.mid }}>{won(sh.winRate)}</span></span>
                <span title={opTip} style={{ cursor: "help" }}><span style={lbl}>OPTIONS </span><b style={{ color: C.text }}>{op.winRate == null ? "—" : op.winRate + "% won"}</b>
                  <span style={{ color: C.muted }}> · </span><b style={{ color: pnlCol(op.avgWinPct) }}>{pc(op.avgWinPct)}</b><span style={{ color: C.muted }}> / </span><b style={{ color: pnlCol(op.avgLossPct) }}>{pc(op.avgLossPct)}</b></span>
                {weighted}{factor}
              </>);
            })()}

          </div>
        </div>
        {/* GRAIN AND WINDOW. Sixty monthly headers is itself a long list once the book is five
            years old, so the grain coarsens on request. The window is counted in PERIODS rather
            than trades: "the last 20" lands mid-month, and a header reading "August · 9 trades ·
            +$1,240" above four rows is a subtotal contradicting what sits under it. */}
        {periods.length > 0 && (
          <div style={{ marginTop: 9, display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap", fontSize: 11.5 }}>
            <span style={{ color: C.lbl, fontWeight: 700, letterSpacing: 0.5 }}>GROUP BY</span>
            {GRAINS.map(g => (
              <button key={g} onClick={() => { setGrain(g); setPeriodOpen({}); }}
                style={{ cursor: "pointer", textTransform: "capitalize", background: grain === g ? C.blBg : C.surf,
                         color: grain === g ? C.blue : C.mid, border: "1.5px solid " + (grain === g ? C.blBdr : C.bdr),
                         borderRadius: 7, padding: "3px 9px", fontSize: 11.5, fontWeight: 700 }}>{g}</button>
            ))}
            <span style={{ color: C.muted }}>{periods.length} period{periods.length === 1 ? "" : "s"}</span>
            {/* TYPE: only the kinds the archive actually holds, and only when there is a choice. */}
            {Object.keys(kindCounts).length > 1 && <>
              <span style={{ color: C.lbl, fontWeight: 700, letterSpacing: 0.5, marginLeft: 6 }}>TYPE</span>
              {ARCHIVE_KINDS.filter(([k]) => k === "all" || kindCounts[k]).map(([k, label]) => (
                <button key={k} onClick={() => { setArchKind(k); setPeriodOpen({}); }}
                  style={{ cursor: "pointer", background: kindNow === k ? C.blBg : C.surf,
                           color: kindNow === k ? C.blue : C.mid, border: "1.5px solid " + (kindNow === k ? C.blBdr : C.bdr),
                           borderRadius: 7, padding: "3px 9px", fontSize: 11.5, fontWeight: 700 }}>
                  {label} <span style={{ fontWeight: 600, opacity: 0.75 }}>{k === "all" ? archivedAll.length : kindCounts[k]}</span>
                </button>
              ))}
            </>}
            <label style={{ display: "flex", alignItems: "center", gap: 5, color: C.lbl, fontWeight: 700, letterSpacing: 0.5, marginLeft: 6 }}
                   title="Order within each period">
              SORT
              <select value={archSort} onChange={e => setArchSort(e.target.value)}
                style={{ background: C.surf, color: C.mid, border: "1.5px solid " + C.bdr, borderRadius: 7, padding: "3px 6px", fontSize: 11.5, fontWeight: 700 }}>
                {ARCHIVE_SORTS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
              </select>
            </label>
            <button onClick={() => setPeriodOpen(Object.fromEntries(periods.map(pp => [pp.key, hidden.periods > 0])))}
              style={{ marginLeft: "auto", cursor: "pointer", background: C.surf, color: C.mid, border: "1.5px solid " + C.bdr,
                       borderRadius: 7, padding: "3px 10px", fontSize: 11.5, fontWeight: 700 }}>
              {hidden.periods > 0 ? "Expand all" : "Collapse all"}
            </button>
          </div>
        )}
        {/* Which rate produced these numbers. A total in USD built from HKD rows is only as good as
            the rate behind it, and that rate was invisible. */}
        {archiveStats.ccys.length > 0 && (
          <div style={{ marginTop: 6, fontSize: 11, color: C.muted }}>
            Converted into {baseCcy} at {archiveStats.ccys.map(c => (
              <span key={c.code} style={{ color: c.pinned ? C.mid : C.muted, fontWeight: c.pinned ? 700 : 500 }}>
                {c.code} {c.rate ? c.rate.toFixed(4) : "—"}{c.pinned ? " (pinned)" : ""}{" "}
              </span>
            ))}
            · live rates come from the same quote refresh as prices; a row can pin its own in the editor.
          </div>
        )}
        {archiveStats.unconverted > 0 && (
          <div style={{ marginTop: 7, fontSize: 11.5, color: C.amber, fontWeight: 700 }}>
            ⚠ {archiveStats.unconverted} closed trade{archiveStats.unconverted === 1 ? "" : "s"} excluded from these totals — no FX rate available to convert into {baseCcy}. Refresh prices.
          </div>
        )}
        {/* Realised curve — when profit was actually taken.
            The chart box is fixed-height and the ResponsiveContainer fills 100% of it, so anything
            else inside overflows it: the caption was landing on top of the table header underneath,
            which is what the mobile screenshot showed. Caption is a sibling now, not a child. The
            two portfolio charts had the same shape, with their headings eating into the plot. */}
        {curve.length > 1 && (
          <div style={{ marginTop: 12 }}>
          <div style={{ height: 190 }}>
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={curve} margin={{ top: 5, right: 8, left: 0, bottom: 0 }}>
                <defs><linearGradient id="rc" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={C.green} stopOpacity={0.35} /><stop offset="100%" stopColor={C.green} stopOpacity={0.03} />
                </linearGradient></defs>
                <CartesianGrid strokeDasharray="3 3" stroke={C.bdr} vertical={false} />
                <XAxis dataKey="date" tick={{ fontSize: 10, fill: C.lbl }} tickLine={false} axisLine={{ stroke: C.bdr }} />
                <YAxis tick={{ fontSize: 10, fill: C.lbl }} tickLine={false} axisLine={false} width={54} />
                <Tooltip contentStyle={{ fontSize: 12, borderRadius: 8, border: "1px solid " + C.bdr }}
                  formatter={(v, n) => [fmtCcy(v, baseCcy), n === "cumulative" ? "cumulative realised" : n]}
                  labelFormatter={(l, pl) => `${l}${pl?.[0]?.payload?.symbol ? " · " + pl[0].payload.symbol : ""}`} />
                <Area type="monotone" dataKey="cumulative" stroke={C.green} strokeWidth={2} fill="url(#rc)" />
              </AreaChart>
            </ResponsiveContainer>
          </div>
            <div style={{ fontSize: 11, color: C.lbl, textAlign: "center", marginTop: 6 }}>Cumulative realised P&amp;L on these closed trades in {baseCcy}, before fees — one step per sell fill, so the curve marks when profit was actually taken and ends on the realised total.</div>
          </div>
        )}

        {tabs.ARCHIVED.length > 0 && (
          <div style={{ marginTop: 12 }}>
            {shownPeriods.flatMap(p => {
              const st = p.stats;
              const rowsHere = p.rows.filter(r => r.state === "ARCHIVED");
              const head = (
                <div key={`p-${p.key}`} onClick={() => setPeriodOpen(o => ({ ...o, [p.key]: !p.shown }))}
                     style={{ cursor: "pointer", display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap",
                              background: C.bg, border: "1px solid " + C.bdr,
                              borderLeft: "4px solid " + (st.realised >= 0 ? C.green : C.red),
                              borderRadius: 9, padding: "9px 11px", margin: "16px 0 8px" }}>
                  {caret(p.shown)}
                  <b style={{ fontSize: 13, color: C.text }}>{p.label}</b>
                  <span style={{ fontSize: 11.5, color: C.muted }}>{st.count} trade{st.count === 1 ? "" : "s"}{rowsHere.length < p.rows.length ? ` · ${p.rows.length - rowsHere.length} closed in the last 24h, above` : ""}</span>
                  {st.winRate != null && <>
                    {winBar(st.wins, st.losses, 34)}
                    <span style={{ fontSize: 11.5, color: C.lbl, fontVariantNumeric: "tabular-nums" }}>{st.wins}↑ {st.losses}↓ · {st.winRate}%</span>
                  </>}
                  <b style={{ marginLeft: "auto", fontSize: 13.5, fontVariantNumeric: "tabular-nums", color: pnlCol(st.realised) }}>
                    {(st.realised > 0 ? "+" : "") + money(st.realised, baseCcy)}
                    {st.unconverted ? <span style={{ fontWeight: 600, fontSize: 11.5, color: C.amber, marginLeft: 6 }}> · {st.unconverted} unconverted</span> : null}
                  </b>
                </div>
              );
              if (!p.shown) return [head];
              return [head, ...assetClassGroups(rowsHere, { sort: archiveSorter(archSort, (r) => toBase(r.derived.realized, r)) }).flatMap(g => [
                ...(g.label ? [(
                  <div key={`h-${p.key}-${g.label}`} style={{ fontSize: 11, fontWeight: 800, letterSpacing: 0.5, textTransform: "uppercase", color: C.muted, margin: "12px 0 6px" }}>
                    {g.label} · {g.rows.length}
                  </div>)] : []),
                <div key={`l-${p.key}-${g.label || "all"}`} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {g.rows.map(r => <PositionRow key={r.id} r={r} mode="archived" ctx={ctx} />)}
                </div>])];
            })}
            <div style={{ fontSize: 12, fontWeight: 700, color: C.mid, marginTop: 10 }}>
              {archiveStats.counted} closed trade{archiveStats.counted === 1 ? "" : "s"} in {baseCcy} · {archiveStats.wins} up / {archiveStats.losses} down
              {archiveStats.unconverted ? ` · ${archiveStats.unconverted} excluded (no FX rate)` : ""}
              <b style={{ color: pnlCol(archiveStats.realized), marginLeft: 8 }}>{(archiveStats.realized > 0 ? "+" : "") + money(archiveStats.realized, baseCcy)}</b>
            </div>
          </div>
        )}
        {tabs.ARCHIVED.length === 0 && <div style={{ fontSize: 12.5, color: C.muted, fontStyle: "italic", marginTop: 8 }}>Nothing archived yet — a closed card lands here a day after it goes flat.</div>}
      </Card>}


      {/* ── UNDER THE ARCHIVE, NOT ABOVE THE BOOK ──
          Both of these are the record of what already happened, and the log is read in the same
          sitting as the closed trades it explains — it sat above "Add a setup", which put a history
          panel between the sizing inputs and the list a new ticker joins. */}
      {/* ── P3 — DID THE GUARDS MEAN ANYTHING ──
          The log's whole purpose is to be read back, and it cannot answer its own question yet:
          an entry records a decision and the outcome arrives weeks later. So this shows what IS
          knowable — how often the suggestion is exceeded, whether that is changing, and, once
          positions have closed, what the trades entered under a red guard actually did. */}
      <Card>
        <div style={{ display: "flex", alignItems: "baseline", gap: 9, flexWrap: "wrap" }}>
          <SLabel>Decision log</SLabel>
          <span style={{ fontSize: 11.5, color: C.muted }}>what was flagged, what was done, what it came to</span>
          <button onClick={() => setLogOpen(o => !o)} style={{ marginLeft: "auto", cursor: "pointer", background: C.surf, color: C.mid, border: "1.5px solid " + C.bdr, borderRadius: 7, padding: "4px 10px", fontSize: 12, fontWeight: 700 }}>{logOpen ? "Hide" : "Show"}</button>
        </div>
        {logOpen && (decisionLog == null ? (
          <div style={{ fontSize: 12, color: C.muted, marginTop: 8 }}>Loading…</div>
        ) : decisionLog.length === 0 ? (
          <div style={{ fontSize: 12, color: C.muted, marginTop: 8, lineHeight: 1.55 }}>
            Nothing logged yet. Entries are written when you record a fill or decline one — there is nothing to type.
          </div>
        ) : (() => {
          const trend = overrideTrend(decisionLog);
          const out = guardOutcomes(decisionLog, derivedRows);
          const declined = decisionLog.filter(d => d.action === "declined").length;
          return (
            <div style={{ marginTop: 10, display: "flex", flexDirection: "column", gap: 12 }}>
              <div style={{ fontSize: 12, color: C.mid }}>
                <b>{decisionLog.length}</b> decisions logged · <b>{declined}</b> declined
                <span style={{ color: C.lbl }}>{declined === 0 ? " — a log with no declines can measure when a guard was ignored, never when one worked." : ""}</span>
              </div>

              <div>
                <div style={{ fontSize: 10.5, fontWeight: 800, color: C.lbl, textTransform: "uppercase", letterSpacing: 0.4, marginBottom: 4 }}>Override frequency</div>
                {trend.length === 0 ? <div style={{ fontSize: 11.5, color: C.muted }}>No sized buys logged yet.</div> : (
                  <div style={{ display: "flex", gap: 14, flexWrap: "wrap" }}>
                    {trend.map(t => (
                      <div key={t.period} style={{ fontSize: 11.5 }}>
                        <span style={{ color: C.lbl, fontWeight: 700 }}>{t.period}</span>{" "}
                        <b style={{ color: t.overPct >= 50 ? C.amber : C.mid }}>{t.overPct}%</b>
                        <span style={{ color: C.muted }}> over ({t.over}/{t.n}) · mean ×{t.meanRatio}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div>
                <div style={{ fontSize: 10.5, fontWeight: 800, color: C.lbl, textTransform: "uppercase", letterSpacing: 0.4, marginBottom: 4 }}>Realised P&amp;L by guard state at entry</div>
                {out.guards.length === 0 ? (
                  <div style={{ fontSize: 11.5, color: C.muted }}>No logged entry has closed yet — this fills in as positions are exited.</div>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                    {out.guards.map(g => (
                      <div key={g.id} style={{ display: "flex", gap: 10, alignItems: "baseline", fontSize: 11.5, flexWrap: "wrap" }}>
                        <span style={{ fontWeight: 800, color: C.mid, minWidth: 110 }}>{g.id}</span>
                        {["green", "amber", "red", "unknown"].filter(k => g[k]).map(k => (
                          <span key={k} style={{ color: k === "red" ? C.red : k === "amber" ? C.amber : k === "green" ? C.green : C.muted }}>
                            {k} <b>{fmtCcy(g[k].pnl, baseCcy)}</b> <span style={{ color: C.muted }}>({g[k].n}, avg {fmtCcy(g[k].avg, baseCcy)})</span>
                          </span>
                        ))}
                        {/* Only claim a difference when both sides have enough entries to be a
                            comparison rather than an anecdote. */}
                        {g.comparable && g.spread != null && (
                          <span style={{ fontWeight: 800, color: g.spread > 0 ? C.green : C.red }}>
                            green − red = {fmtCcy(g.spread, baseCcy)}/trade
                          </span>
                        )}
                        {!g.comparable && <span style={{ color: C.muted }}>too few either side to compare</span>}
                      </div>
                    ))}
                  </div>
                )}
                <div style={{ fontSize: 10.5, color: C.lbl, marginTop: 6, lineHeight: 1.5 }}>{out.note}</div>
              </div>
            </div>
          );
        })())}
      </Card>

      {/* import / export */}
      <Card>
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <SLabel>Import / export</SLabel>
          <span style={{ fontSize: 11.5, color: C.muted }}>seed, back up, or move between devices</span>
          {/* Second save, at the far end of the tab. Editing happens down among the rows, and
              scrolling back to the toolbar to commit it is where an unsaved book gets abandoned.
              It sits in the HEADER, not in the panel below, because the panel collapses — a save
              button you have to open something to reach is not a save button. Same handler and
              same dirty state as the top one, so the two always read alike. */}
          <div style={{ marginLeft: "auto", display: "flex", gap: 9, alignItems: "center" }}>
            {kvOn === false && <span style={{ fontSize: 11.5, color: C.amber, fontWeight: 700 }}>⚠ this browser only</span>}
            {saveMsg && <span style={{ fontSize: 12, color: C.mid }}>{saveMsg}</span>}
            <Btn onClick={saveCloud} disabled={saving} color={dirty ? C.onFill : C.text} bgColor={dirty ? C.blue : C.bdrMd} label={saving ? "Saving…" : dirty ? "☁ Save to cloud" : "☁ Synced"} />
            <button onClick={() => setPortOpen(o => !o)} style={{ cursor: "pointer", background: C.surf, color: C.mid, border: "1.5px solid " + C.bdr, borderRadius: 8, padding: "5px 12px", fontSize: 12, fontWeight: 700 }}>{portOpen ? "Hide" : "Open"}</button>
          </div>
        </div>
        {portOpen && (
          <div style={{ marginTop: 10 }}>
            <textarea value={importTxt} onChange={e => setImportTxt(e.target.value)} placeholder='{"rows":[{"symbol":"GLD","currency":"USD","thesis":"...","levels":[{"kind":"buy","at":300,"to":310}],"fills":[]}]}'
              style={{ width: "100%", boxSizing: "border-box", minHeight: 100, padding: "9px 11px", border: "1.5px solid " + C.bdr, borderRadius: 8, fontSize: 12, fontFamily: "ui-monospace, Menlo, monospace", background: C.surf, color: C.text }} />
            <div style={{ marginTop: 8, display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              <Btn onClick={() => doImport("merge")} disabled={!importTxt.trim()} color={C.onFill} bgColor={C.blue} label="Merge in" />
              <Btn onClick={() => doImport("replace")} disabled={!importTxt.trim()} color={C.red} bgColor={C.surf} label="Replace all" />
              <Btn onClick={() => { setImportTxt(exportJson()); setImportMsg({ ok: "Exported below — copy it somewhere safe." }); }} color={C.mid} bgColor={C.bg} label="⬇ Export" />
              {importMsg && <span style={{ fontSize: 12, fontWeight: 600, color: importMsg.err ? C.red : C.green }}>{importMsg.err || importMsg.ok}</span>}
            </div>
          </div>
        )}
      </Card>

      <div style={{ color: C.lbl, fontSize: 11.5, textAlign: "center", lineHeight: 1.55 }}>
        Prices: /api/prices (Yahoo, poll-cadence — levels are checked when this loads or you refresh, not continuously).
        Positions are derived from fills at average cost, so a scaled position reports realised and unrealised side by side.
        Not investment advice; no orders are placed.
      </div>
    </div>
  );
}


