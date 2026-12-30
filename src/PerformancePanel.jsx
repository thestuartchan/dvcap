// src/PerformancePanel.jsx — is the book beating just owning SPY? (lib/performance.js)
// The account's time-weighted return from IBKR's daily NAV, deposits and withdrawals taken out, against
// SPY's total return: tiles, the cumulative lines, the drawdown strip, the monthly table and what the
// figures stand on. Private: read through the signed-in /api/flex-sync?perf=1.
import { useEffect, useMemo, useState } from "react";
import { ResponsiveContainer, ComposedChart, BarChart, Bar, Cell, Line, XAxis, YAxis, Tooltip, CartesianGrid, ReferenceLine, ReferenceArea } from "recharts";
import { navTrends } from "../lib/dayTradeView.js";
import { C } from "./theme.js";
import { Card, SLabel, Explainer } from "./ui.jsx";
import { BOOKS, booksFromSleeves } from "../lib/books.js";

const pct = (x, d = 1) => (x == null || !Number.isFinite(x) ? "—" : `${x >= 0 ? "+" : "−"}${Math.abs(x * 100).toFixed(d)}%`);
const usd = (x) => (x == null ? "—" : `${x < 0 ? "−" : ""}$${Math.abs(Math.round(x)).toLocaleString("en-US")}`);
const tone = (x) => (x == null ? C.mid : x >= 0 ? C.green : C.red);
const LBL = { fontSize: 10.5, fontWeight: 800, color: C.lbl, textTransform: "uppercase", letterSpacing: 0.4 };

function Stat({ label, value, color, sub }) {
  return (
    <div style={{ minWidth: 120 }}>
      <div style={LBL}>{label}</div>
      <div style={{ fontSize: 18, fontWeight: 800, color: color || C.text, fontVariantNumeric: "tabular-nums" }}>{value}</div>
      {sub && <div style={{ fontSize: 11, color: C.muted }}>{sub}</div>}
    </div>
  );
}

// THE CUMULATIVE CURVE WITH THE JOURNAL'S TREND LINES (30 Dec 2026; lib/dayTradeView.js navTrends):
// the book, its smoothed median, every day at the median day, SPY; rule sets marked where adopted,
// faint month edges, each day's return as bars. Lines switch on and off from the legend.
const NAV_LINES = [
  ["book", null, C.blue, undefined, 2.4],
  ["med", "Smoothed median", C.lineMed, "8 5", 2.2],
  ["mtr", "Every day at median", C.lineMtr, "1 6", 2.8],
  ["spy", "SPY total return", C.muted, undefined, 1.6],
];
const NAV_HELP = {
  med: "The curve smoothed with a rolling median of trading days, then lightly averaged: the trend without one-day spikes and drops. The last few days are provisional.",
  mtr: "The curve re-run as if every day had earned the median day. If the solid line climbs while this lags, a few big days made the result.",
};
const navHidden = () => { try { const a = JSON.parse(localStorage.getItem("dvcap:nav:hide") || "[]"); return new Set(Array.isArray(a) ? a : []); } catch { return new Set(); } };
const dShort = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const pTick = (x) => `${x >= 0 ? "" : "−"}${Math.abs(Math.round(x * 100))}%`;

function NavTip({ active, payload, hidden, label: who }) {
  if (!active || !payload?.length) return null;
  const p = payload[0].payload;
  const row = (k, l, v) => (hidden.has(k) || v == null ? null : <div key={k} style={{ display: "flex", justifyContent: "space-between", gap: 14 }}><span style={{ color: C.mid }}>{l}</span><b style={{ color: tone(v) }}>{pct(v)}</b></div>);
  return (
    <div style={{ background: C.surf, border: "1px solid " + C.bdr, borderRadius: 10, padding: "8px 10px", fontSize: 12, minWidth: 180 }}>
      <div style={{ fontWeight: 800, marginBottom: 4 }}>{dShort(p.date)} {p.date.slice(0, 4)}</div>
      {row("book", who, p.book)}{row("med", "Smoothed", p.med)}{row("mtr", "At median day", p.mtr)}{row("spy", "SPY", p.spy)}
      <div style={{ display: "flex", justifyContent: "space-between", gap: 14 }}><span style={{ color: C.mid }}>That day</span><b style={{ color: tone(p.day) }}>{pct(p.day, 2)}</b></div>
    </div>
  );
}

function NavTrendCard({ curve, ruleSets, who }) {
  const [hidden, setHidden] = useState(navHidden);
  const q = useMemo(() => navTrends(curve, { ruleSets }), [curve, ruleSets]);
  const toggle = (k) => setHidden(h => { const n = new Set(h); if (n.has(k)) n.delete(k); else n.add(k); try { localStorage.setItem("dvcap:nav:hide", JSON.stringify([...n])); } catch { /* private window */ } return n; });
  const lines = NAV_LINES.filter(([k]) => !(k === "med" && !q.medWindow) && !(k === "mtr" && q.medDay == null)).map(([k, l, ...rest]) => [k, l || who, ...rest]);
  const last = q.pts.at(-1)?.date;
  const lg = (on) => ({ border: 0, background: "transparent", padding: "2px 6px", borderRadius: 6, cursor: "pointer", color: C.mid, fontSize: 12, display: "inline-flex", alignItems: "center", gap: 6, opacity: on ? 1 : 0.4, textDecoration: on ? "none" : "line-through" });
  if (q.pts.length < 2) return null;
  return (
    <Card>
      <SLabel>Cumulative return, % · {who} vs SPY total return</SLabel>
      <div role="group" aria-label="Lines shown" style={{ display: "flex", gap: 4, flexWrap: "wrap", alignItems: "center", margin: "2px 0 6px" }}>
        {lines.map(([k, l, col, dash]) => (
          <button key={k} type="button" aria-pressed={!hidden.has(k)} title={NAV_HELP[k] || "Show or hide"} onClick={() => toggle(k)} style={lg(!hidden.has(k))}>
            <svg width="16" height="4" aria-hidden="true"><line x1="0" x2="16" y1="2" y2="2" stroke={col} strokeWidth="3" strokeDasharray={dash ? (k === "mtr" ? "1 4" : "5 3") : undefined} strokeLinecap="round" /></svg>
            {k === "med" ? `${l} (${q.medWindow}-day)` : k === "mtr" ? `${l} (${pct(q.medDay, 2)})` : l}
          </button>
        ))}
        {q.rules.length > 0 && <span style={{ fontSize: 12, color: C.mid, display: "inline-flex", alignItems: "center", gap: 6, padding: "2px 6px" }}><svg width="16" height="4" aria-hidden="true"><line x1="0" x2="16" y1="2" y2="2" stroke={C.amber} strokeWidth="2" strokeDasharray="3 3" /></svg>Rule set adopted</span>}
      </div>
      <div style={{ height: 240 }}>
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={q.pts} syncId={`nav-${who}`} margin={{ left: 0, right: 12, top: q.rules.length ? 34 : 8, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke={C.bdr} vertical={false} />
            {q.rules.map((r, k) => k % 2 === 0 ? <ReferenceArea key={`b${r.n}`} x1={r.at} x2={q.rules[k + 1]?.at || last} fill={C.inset} fillOpacity={0.55} ifOverflow="extendDomain" /> : null)}
            {q.months.map(d => <ReferenceLine key={`m${d}`} x={d} stroke={C.muted} strokeOpacity={0.25} />)}
            <XAxis dataKey="date" tick={{ fontSize: 10, fill: C.lbl }} minTickGap={40} tickFormatter={dShort} />
            <YAxis tick={{ fontSize: 10, fill: C.lbl }} width={48} tickFormatter={pTick} />
            <ReferenceLine y={0} stroke={C.bdrMd} />
            {q.rules.map((r, k) => <ReferenceLine key={`r${r.n}`} x={r.at} stroke={C.amber} strokeDasharray="3 4"
              label={{ value: `${r.n} · ${r.name}`.slice(0, 30), position: "top", fill: C.amber, fontSize: 10, fontWeight: 700, dy: k % 2 ? -14 : 0 }} />)}
            <Tooltip content={<NavTip hidden={hidden} label={who} />} />
            {lines.filter(([k]) => !hidden.has(k)).map(([k, , col, dash, w]) => <Line key={k} type="monotone" dataKey={k} stroke={col} strokeWidth={w} strokeDasharray={dash} strokeLinecap="round" dot={false} isAnimationActive={false} connectNulls />)}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <div style={{ height: 70, marginTop: 4 }}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={q.pts} syncId={`nav-${who}`} margin={{ left: 0, right: 12, top: 0, bottom: 0 }}>
            <XAxis dataKey="date" hide />
            <YAxis tick={{ fontSize: 10, fill: C.lbl }} width={48} tickFormatter={(x) => `${(x * 100).toFixed(0)}%`} tickCount={3} />
            <ReferenceLine y={0} stroke={C.bdrMd} />
            {q.rules.map(r => <ReferenceLine key={`rb${r.n}`} x={r.at} stroke={C.amber} strokeDasharray="3 4" />)}
            <Tooltip content={<NavTip hidden={hidden} label={who} />} />
            <Bar dataKey="day" isAnimationActive={false} radius={[2, 2, 2, 2]}>{q.pts.map(p => <Cell key={p.date} fill={(p.day ?? 0) >= 0 ? C.green : C.red} />)}</Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
      <div style={{ fontSize: 11.5, color: C.muted, marginTop: 4 }}>Bars: each day&apos;s return. Drawdown is in the tiles above. Rule sets are edited in the By rule set card below.</div>
    </Card>
  );
}

// book: "account" (the whole account, IBKR's NAV) or "position" (the Position Book: the account less its
// day trades, lib/positionBook.js; same panel, its figures in place of the account's).
export function PerformancePanel({ book = "account" }) {
  const [raw, setD] = useState(null);
  const [err, setErr] = useState(null);
  useEffect(() => {
    fetch("/api/flex-sync?perf=1", { credentials: "include" }).then(r => r.json())
      .then(j => (j && "ok" in j ? setD(j) : setErr(j?.why || j?.error || "no answer")))
      .catch(e => setErr(String(e.message || e)));
  }, []);
  const pos = book === "position";
  const P = raw?.position;
  const d = pos && raw?.ok && P ? { ...raw, month: P.month, months: P.months, ytd: P.ytd, inception: P.inception, risk: P.risk, curve: P.curve } : raw;
  const title = pos ? "Position Book vs SPY · the account less its day trades" : "Whole account vs SPY total return";
  if (err) return <Card><SLabel>{title}</SLabel><div style={{ color: C.amber, fontWeight: 700, fontSize: 12.5 }}>Could not load: {err}</div></Card>;
  if (!d) return <Card><SLabel>{title}</SLabel><div style={{ color: C.muted, fontSize: 12.5 }}>Loading…</div></Card>;
  const q = d.quality || {};
  const qualityGrid = (
    <Explainer rows={[
        ...(pos ? [["Position Book", "each NAV day: the account's P&L less that day's closed day trades (the journal), over the account's NAV · a contribution to the account's return: the day-trading cash stays in the base"],
          ["Day trades out", P ? `${usd(P.dayTotal)} since ${d?.recordStart || "the start"} · Tactical and P&L in the table below are net of them` : "—"]] : []),
        ["Record", `from ${d.recordStart || "the start"}${d.recordBase ? ` (opening NAV ${d.recordBase})` : ""} · before it the account was a dormant holding account: kept, not counted`],
        ["History", q.first ? `${q.first} → ${q.last} · ${q.days} NAV day${q.days === 1 ? "" : "s"}` : "none yet"],
        ["Gaps", q.missingDays ? `${q.missingDays} business day${q.missingDays === 1 ? "" : "s"} with no NAV row (latest ${q.missingSample?.join(", ")})` : "none"],
        ["Flows", `${q.flows ?? 0} deposit/withdrawal${q.flows === 1 ? "" : "s"} recorded${q.cashSection === false ? " · Cash Transactions section missing" : ""}${q.transfersSection === false ? " · Transfers section missing: money moved between accounts reads as return" : ""}`],
        ["IBKR check", q.ibkrMonths ? `${q.ibkrMonths} month${q.ibkrMonths === 1 ? "" : "s"} use IBKR's own return (Change in NAV)${q.rechained ? ` · ${q.rechained} jump day${q.rechained === 1 ? "" : "s"} re-chained to it` : ""}` : q.changeInNavSection === false ? "the Flex query has no Change in NAV section — tick it so each month is checked against IBKR's own return" : "read month by month after the NAV history is in"],
        ["Check", q.suspectDays?.length ? `${q.suspectDays.length} day${q.suspectDays.length === 1 ? "" : "s"} moved >20% with no flow: ${q.suspectDays.slice(-4).join(", ")}` : "no unexplained jumps"],
        ["Books", q.mtmSection === false ? "the Flex query has no Mark-to-Market Performance Summary section — tick it to split P&L by book" : q.mtmMonths ? `${q.mtmMonths} month${q.mtmMonths === 1 ? "" : "s"} read from IBKR's per-instrument P&L, by book (Tactical = trading + the Nikkei short) · Other = interest, dividends as cash, fees, FX, unmatched` : "read month by month after the NAV history is in"],
        ["Backfill", d.backfill ? `last read ${d.backfill.from} → ${d.backfill.to} (${d.backfill.days} days)` : `history fills back to ${d.start || "the start"} on weekdays (13:40 / 19:40 UTC)`],
        ["Method", "time-weighted, daily, Modified Dietz · deposits and withdrawals taken out · dividends, interest and fees kept in"],
      ].map(([k, v]) => [k, v, (k === "Check" && q.suspectDays?.length) || (k === "Flows" && (q.cashSection === false || q.transfersSection === false)) || (k === "Books" && q.mtmSection === false) ? C.amber : null])} />
  );
  if (!d.ok) return <Card><SLabel>{title}</SLabel><div style={{ color: C.mid, fontSize: 12.5, marginBottom: 10 }}>{d.why}</div>{qualityGrid}</Card>;
  if (pos && !P) return <Card><SLabel>{title}</SLabel><div style={{ color: C.amber, fontWeight: 700, fontSize: 12.5 }}>The Position Book needs the journal&apos;s day trades, and they did not load. Reload in a minute, or see Whole account.</div></Card>;
  const m = d.month, y = d.ytd, inc = d.inception, rk = d.risk;
  // Jump days in months IBKR's own figure does not cover yet: the year and since-start cannot be trusted.
  const unchecked = (q.suspectDays || []).filter(x => !(raw.months || []).some(r => r.month === x.slice(0, 7) && r.bookSource === "IBKR"));
  const th = { textAlign: "right", ...LBL, padding: "3px 10px 3px 0" };
  // Sleeve columns once any month has IBKR's per-instrument P&L; dollars, so they add up to the month.
  // BY BOOK (Book redesign B5): the sleeves rolled up into the five books (lib/books.js SLEEVE_BOOK).
  const bk = Object.fromEntries((d.months || []).map(r => [r.month, booksFromSleeves(r.sleeves)]));
  const sl = (d.months || []).some(r => r.sleeves) ? BOOKS.filter(b => Object.values(bk).some(x => x && x[b.id] != null)) : [];
  const td = { textAlign: "right", fontSize: 12, padding: "3px 10px 3px 0", fontVariantNumeric: "tabular-nums", color: C.text };
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <Card>
        <SLabel>{title}</SLabel>
        {unchecked.length > 0 && <div style={{ color: C.amber, fontWeight: 700, fontSize: 12.5, marginBottom: 8 }}>
          Year and since-start not reliable yet: {unchecked.length} day{unchecked.length === 1 ? "" : "s"} jumped &gt;20% with no recorded deposit, in months IBKR&apos;s own figures don&apos;t cover yet (they fill a month per run).</div>}
        <div style={{ display: "flex", gap: 24, flexWrap: "wrap", marginBottom: 12 }}>
          <Stat label={`Month · ${m?.month || "—"}`} value={pct(m?.book)} color={tone(m?.excess)} sub={`SPY ${pct(m?.spy)} · ${pct(m?.excess)} vs SPY`} />
          <Stat label="Year to date" value={pct(y?.book)} color={tone(y?.spy == null ? null : y.book - y.spy)} sub={`SPY ${pct(y?.spy)}`} />
          <Stat label={`Since ${inc?.from}`} value={pct(inc?.book)} color={tone(inc?.spy == null ? null : inc.book - inc.spy)} sub={`SPY ${pct(inc?.spy)}${inc?.irr != null ? ` · IRR ${pct(inc.irr)}/yr` : ""}`} />
          <Stat label="Max drawdown" value={pct(rk?.maxDrawdown)} color={C.red} sub={`SPY ${pct(rk?.spyMaxDrawdown)}`} />
          <Stat label="Vol · Sharpe" value={`${pct(rk?.vol, 0).replace("+", "")} · ${rk?.sharpe ?? "—"}`} sub={`SPY ${pct(rk?.spyVol, 0).replace("+", "")} · ${rk?.spySharpe ?? "—"}${d.rfSource ? ` · rf ${d.rfSource}` : ""}`} />
        </div>
        {qualityGrid}
      </Card>
      <NavTrendCard curve={d.curve || []} ruleSets={raw.ruleSets || []} who={pos ? "Position Book" : "Whole account"} />
      <Card>
        <SLabel>By month · benchmark: SPY total return{sl.length ? " · P&L by book in USD, IBKR's base currency ( · = month still open)" : ""}</SLabel>
        <div style={{ overflowX: "auto" }}>
          <table style={{ borderCollapse: "collapse", width: "100%" }}>
            <thead><tr><th style={{ ...th, textAlign: "left" }}>Month</th><th style={th}>Book</th><th style={th}>SPY</th><th style={th}>vs SPY</th><th style={th}>Flows</th><th style={th}>End NAV</th>
              {sl.length > 0 && <>{sl.map(x => <th key={x.id} style={th}>{x.label}</th>)}<th style={th}>Other</th><th style={th}>P&amp;L</th></>}</tr></thead>
            <tbody>{[...(d.months || [])].reverse().map(r => (
              <tr key={r.month}>
                <td style={{ ...td, textAlign: "left", fontWeight: 800 }}>{r.month}</td>
                <td style={{ ...td, color: tone(r.book), fontWeight: 700 }} title={r.bookSource === "IBKR" ? `IBKR's own month return${r.chainedAfter ? ` to ${r.ibkrTo}, then ${r.chainedAfter} day${r.chainedAfter === 1 ? "" : "s"} of the daily chain` : ""} (daily chain ${pct(r.dailyBook)})` : "daily chain from the NAV history"}>{pct(r.book)}{r.bookSource === "IBKR" ? " ✓" : ""}</td>
                <td style={{ ...td, color: C.mid }}>{pct(r.spy)}</td>
                <td style={{ ...td, color: tone(r.excess), fontWeight: 700 }}>{pct(r.excess)}</td>
                <td style={{ ...td, color: r.flows ? C.text : C.muted }}>{r.flows ? usd(r.flows) : "—"}</td>
                <td style={{ ...td, color: C.mid }}>{usd(r.endNav)}</td>
                {sl.length > 0 && <>
                  {sl.map(x => <td key={x.id} style={{ ...td, color: bk[r.month] ? tone(bk[r.month][x.id] || 0) : C.muted }}>{bk[r.month] ? (bk[r.month][x.id] ? usd(bk[r.month][x.id]) : "—") : ""}</td>)}
                  <td style={{ ...td, color: C.mid }} title={r.unmatched ? `${r.unmatched} instrument${r.unmatched === 1 ? "" : "s"} on no console row (counted as Tactical)` : undefined}>{r.sleeves ? usd(r.residual) : ""}</td>
                  <td style={{ ...td, color: r.sleeves ? tone(r.pnl) : C.muted, fontWeight: 700 }}>{r.sleeves ? usd(r.pnl) : ""}{r.sleeves && !r.sleevesFinal ? " ·" : ""}</td>
                </>}
              </tr>
            ))}</tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
