// src/PerformancePanel.jsx — is the book beating just owning SPY? (lib/performance.js)
// The account's time-weighted return from IBKR's daily NAV, deposits and withdrawals taken out, against
// SPY's total return: tiles, the cumulative lines, the drawdown strip, the monthly table and what the
// figures stand on. Private: read through the signed-in /api/flex-sync?perf=1.
import { useEffect, useState } from "react";
import { ResponsiveContainer, LineChart, Line, AreaChart, Area, XAxis, YAxis, Tooltip, CartesianGrid } from "recharts";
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

export function PerformancePanel() {
  const [d, setD] = useState(null);
  const [err, setErr] = useState(null);
  useEffect(() => {
    fetch("/api/flex-sync?perf=1", { credentials: "include" }).then(r => r.json())
      .then(j => (j && "ok" in j ? setD(j) : setErr(j?.why || j?.error || "no answer")))
      .catch(e => setErr(String(e.message || e)));
  }, []);
  const title = "Book vs SPY total return";
  if (err) return <Card><SLabel>{title}</SLabel><div style={{ color: C.amber, fontWeight: 700, fontSize: 12.5 }}>Could not load: {err}</div></Card>;
  if (!d) return <Card><SLabel>{title}</SLabel><div style={{ color: C.muted, fontSize: 12.5 }}>Loading…</div></Card>;
  const q = d.quality || {};
  const qualityGrid = (
    <Explainer rows={[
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
  const m = d.month, y = d.ytd, inc = d.inception, rk = d.risk;
  // Jump days in months IBKR's own figure does not cover yet: the year and since-start cannot be trusted.
  const unchecked = (q.suspectDays || []).filter(x => !(d.months || []).some(r => r.month === x.slice(0, 7) && r.bookSource === "IBKR"));
  const chart = (d.curve || []).map(p => ({ date: p.date, Book: p.book == null ? null : +(p.book * 100).toFixed(2), SPY: p.spy == null ? null : +(p.spy * 100).toFixed(2), DD: p.dd == null ? null : +(p.dd * 100).toFixed(2) }));
  const th = { textAlign: "right", ...LBL, padding: "3px 10px 3px 0" };
  // Sleeve columns once any month has IBKR's per-instrument P&L; dollars, so they add up to the month.
  // BY BOOK (Book redesign B5): the sleeves rolled up into the five books (lib/books.js SLEEVE_BOOK).
  const bk = Object.fromEntries((d.months || []).map(r => [r.month, booksFromSleeves(r.sleeves)]));
  const sl = (d.months || []).some(r => r.sleeves) ? BOOKS.filter(b => Object.values(bk).some(x => x && x[b.id] != null)) : [];
  const td = { textAlign: "right", fontSize: 12, padding: "3px 10px 3px 0", fontVariantNumeric: "tabular-nums", color: C.text };
  // Day trading vs everything else (lib/record.js activitySplit): dollars by month, adding up to P&L.
  const act = d.activity || null, am = Object.fromEntries((act?.months || []).map(r => [r.month, r]));
  const sep = { borderLeft: "2px solid " + C.bdr, paddingLeft: 10 };
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <Card>
        <SLabel>{title}</SLabel>
        {unchecked.length > 0 && <div style={{ color: C.amber, fontWeight: 700, fontSize: 12.5, marginBottom: 8 }}>
          Year and since-start not reliable yet: {unchecked.length} day{unchecked.length === 1 ? "" : "s"} jumped &gt;20% with no recorded deposit, in months IBKR&apos;s own figures don&apos;t cover yet (they fill a month per run).</div>}
        <div style={{ display: "flex", gap: 24, flexWrap: "wrap", marginBottom: 12 }}>
          <Stat label={`Month · ${m?.month || "—"}`} value={pct(m?.book)} color={tone(m?.excess)} sub={`SPY ${pct(m?.spy)} · ${pct(m?.excess)} vs SPY`} />
          <Stat label="Year to date" value={pct(y?.book)} color={tone(y?.spy == null ? null : y.book - y.spy)} sub={`SPY ${pct(y?.spy)}`} />
          <Stat label={`Since ${inc?.from}`} value={pct(inc?.book)} color={tone(inc?.spy == null ? null : inc.book - inc.spy)} sub={`SPY ${pct(inc?.spy)} · IRR ${pct(inc?.irr)}/yr`} />
          <Stat label="Max drawdown" value={pct(rk?.maxDrawdown)} color={C.red} sub={`SPY ${pct(rk?.spyMaxDrawdown)}`} />
          <Stat label="Vol · Sharpe" value={`${pct(rk?.vol, 0).replace("+", "")} · ${rk?.sharpe ?? "—"}`} sub={`SPY ${pct(rk?.spyVol, 0).replace("+", "")} · ${rk?.spySharpe ?? "—"}${d.rfSource ? ` · rf ${d.rfSource}` : ""}`} />
        </div>
        {qualityGrid}
      </Card>
      {chart.length > 1 && (
        <Card>
          <SLabel>Cumulative return, % · book vs SPY total return</SLabel>
          <div style={{ height: 220 }}>
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={chart} margin={{ left: 0, right: 12, top: 6, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke={C.bdr} />
                <XAxis dataKey="date" tick={{ fontSize: 10, fill: C.lbl }} minTickGap={40} />
                <YAxis tick={{ fontSize: 10, fill: C.lbl }} domain={["auto", "auto"]} width={44} />
                <Tooltip contentStyle={{ fontSize: 12, borderRadius: 8, border: "1px solid " + C.bdr }} formatter={(v) => `${v}%`} />
                <Line type="monotone" dataKey="Book" stroke={C.blue} dot={false} strokeWidth={2} />
                <Line type="monotone" dataKey="SPY" stroke={C.muted} dot={false} strokeWidth={1.5} />
              </LineChart>
            </ResponsiveContainer>
          </div>
          <div style={{ height: 80, marginTop: 6 }}>
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={chart} margin={{ left: 0, right: 12, top: 0, bottom: 0 }}>
                <XAxis dataKey="date" hide />
                <YAxis tick={{ fontSize: 10, fill: C.lbl }} width={44} domain={["auto", 0]} />
                <Tooltip contentStyle={{ fontSize: 12, borderRadius: 8, border: "1px solid " + C.bdr }} formatter={(v) => `${v}%`} />
                <Area type="monotone" dataKey="DD" name="Drawdown" stroke={C.red} fill={C.rBg} strokeWidth={1} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </Card>
      )}
      {act && (
        <Card>
          <SLabel>Day trading vs everything else · USD, since {d.recordStart}</SLabel>
          <div style={{ display: "flex", gap: 24, flexWrap: "wrap", marginBottom: 10 }}>
            <Stat label="Day trading" value={usd(act.total.day)} color={tone(act.total.day)} sub={`${act.total.dayTrades} trade${act.total.dayTrades === 1 ? "" : "s"} · ${act.total.dayTrades ? Math.round((act.total.dayWon / act.total.dayTrades) * 100) : 0}% won`} />
            <Stat label="Everything else" value={usd(act.total.rest)} color={tone(act.total.rest)} sub={act.total.restMonths < act.total.of ? `${act.total.restMonths} of ${act.total.of} months have IBKR's P&L` : "holds, swings, hedges, income, cash, FX, fees"} />
            <Stat label="Total P&L" value={usd(act.total.pnl)} color={tone(act.total.pnl)} sub="IBKR's per-instrument P&L" />
          </div>
          <Explainer rows={[
            ["Day trading", "closed day trades in the journal, by close month (open and shut the same day)"],
            ["Everything else", "the month's P&L less the day trades: holds, swings, hedges, income, interest, FX, fees"],
            ["By month", "Day and Rest columns in the table below; they add up to P&L"],
            ...(act.total.unconverted ? [["Left out", `${act.total.unconverted} day trade${act.total.unconverted === 1 ? "" : "s"} with no USD rate`, C.amber]] : []),
          ]} />
        </Card>
      )}
      <Card>
        <SLabel>By month · benchmark: SPY total return{sl.length ? " · P&L by book in USD, IBKR's base currency ( · = month still open)" : ""}</SLabel>
        <div style={{ overflowX: "auto" }}>
          <table style={{ borderCollapse: "collapse", width: "100%" }}>
            <thead><tr><th style={{ ...th, textAlign: "left" }}>Month</th><th style={th}>Book</th><th style={th}>SPY</th><th style={th}>vs SPY</th><th style={th}>Flows</th><th style={th}>End NAV</th>
              {sl.length > 0 && <>{sl.map(x => <th key={x.id} style={th}>{x.label}</th>)}<th style={th}>Other</th>{act && <><th style={{ ...th, ...sep }}>Day</th><th style={th}>Rest</th></>}<th style={{ ...th, ...(act ? sep : {}) }}>P&amp;L</th></>}</tr></thead>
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
                  {act && <>
                    <td style={{ ...td, ...sep, color: am[r.month]?.dayTrades ? tone(am[r.month].day) : C.muted }} title={am[r.month]?.dayTrades ? `${am[r.month].dayTrades} day trade${am[r.month].dayTrades === 1 ? "" : "s"}, ${am[r.month].dayWon} won` : undefined}>{am[r.month]?.dayTrades ? usd(am[r.month].day) : "—"}</td>
                    <td style={{ ...td, color: am[r.month]?.rest != null ? tone(am[r.month].rest) : C.muted }}>{am[r.month]?.rest != null ? usd(am[r.month].rest) : ""}</td>
                  </>}
                  <td style={{ ...td, ...(act ? sep : {}), color: r.sleeves ? tone(r.pnl) : C.muted, fontWeight: 700 }}>{r.sleeves ? usd(r.pnl) : ""}{r.sleeves && !r.sleevesFinal ? " ·" : ""}</td>
                </>}
              </tr>
            ))}</tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
