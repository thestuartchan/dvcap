// src/UaeIncomePanel.jsx — the UAE dividend basket (lib/uaeIncome.js, lib/uaeAnnouncements.js): per name
// the price, trailing yield, yield on cost, next ex-date (confirmed or estimated), the working buy and
// the last DFM/ADX announcement; the basket's income; and a UAE calendar. Private: read through the
// signed-in /api/flex-sync?uae=income.
import { useEffect, useState } from "react";
import { C } from "./theme.js";
import { Card, SLabel } from "./ui.jsx";

const LBL = { fontSize: 10.5, fontWeight: 800, color: C.lbl, textTransform: "uppercase", letterSpacing: 0.4 };
const pct = (x) => (x == null ? "—" : `${(+x).toFixed(2)}%`);
const aed = (x, d = 0) => (x == null ? "—" : `AED ${(+x).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d })}`);
const px = (x) => (x == null ? "—" : (+x).toFixed(x < 10 ? 3 : 2));

function Stat({ label, value, sub, color }) {
  return (
    <div style={{ minWidth: 130 }}>
      <div style={LBL}>{label}</div>
      <div style={{ fontSize: 18, fontWeight: 800, color: color || C.text, fontVariantNumeric: "tabular-nums" }}>{value}</div>
      {sub && <div style={{ fontSize: 11, color: C.muted }}>{sub}</div>}
    </div>
  );
}

export function UaeIncomePanel() {
  const [d, setD] = useState(null);
  const [err, setErr] = useState(null);
  useEffect(() => {
    fetch("/api/flex-sync?uae=income", { credentials: "include" }).then(r => r.json())
      .then(j => (j?.ok ? setD(j) : setErr(j?.why || j?.error || "no answer")))
      .catch(e => setErr(String(e.message || e)));
  }, []);
  const title = "UAE income — DFM / ADX dividend basket";
  if (err) return <Card><SLabel>{title}</SLabel><div style={{ color: C.amber, fontWeight: 700, fontSize: 12.5 }}>Could not load: {err}</div></Card>;
  if (!d) return <Card><SLabel>{title}</SLabel><div style={{ color: C.muted, fontSize: 12.5 }}>Loading…</div></Card>;
  const bm = d.benchmark?.pct;
  const vsBm = (y) => (y == null || bm == null ? C.text : y >= bm ? C.green : C.red);
  const b = d.basket || {};
  const th = { textAlign: "right", ...LBL, padding: "3px 10px 3px 0", whiteSpace: "nowrap" };
  const td = { textAlign: "right", fontSize: 12, padding: "4px 10px 4px 0", fontVariantNumeric: "tabular-nums", color: C.text, verticalAlign: "top" };
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <Card>
        <SLabel>{title}</SLabel>
        <div style={{ display: "flex", gap: 24, flexWrap: "wrap", marginBottom: 10 }}>
          <Stat label="Held yield" value={pct(b.heldYieldPct)} color={vsBm(b.heldYieldPct)} sub={`on ${aed(b.heldValue)} held`} />
          <Stat label="Income a year" value={aed(b.incomePerYear)} sub="held lots, trailing dividends" />
          <Stat label="Received this year" value={b.receivedCount ? aed(b.receivedYtdAed) : "—"} sub={b.receivedCount ? `${b.receivedCount} payment${b.receivedCount === 1 ? "" : "s"} · IBKR statement` : "none on the statements yet"} />
          <Stat label="Basket yield" value={pct(b.basketYieldPct)} color={vsBm(b.basketYieldPct)} sub="every name, equal weight" />
          <Stat label="Benchmark" value={pct(bm)} sub={d.benchmark?.label} />
        </div>
        <div style={{ fontSize: 11.5, color: C.muted }}>Green / red: yield above / below the benchmark. {d.sources}</div>
      </Card>
      <Card>
        <SLabel>By name</SLabel>
        <div style={{ overflowX: "auto" }}>
          <table style={{ borderCollapse: "collapse", width: "100%" }}>
            <thead><tr>
              <th style={{ ...th, textAlign: "left" }}>Name</th><th style={th}>Price, AED</th><th style={th}>Trailing, AED</th><th style={th}>Yield</th><th style={th}>TV yield</th>
              <th style={th}>3y growth</th><th style={th}>Yield on cost</th><th style={th}>Income / yr</th><th style={{ ...th, textAlign: "left" }}>Next ex-date</th><th style={th}>Working buy, AED</th><th style={{ ...th, textAlign: "left" }}>Last announcement</th>
            </tr></thead>
            <tbody>{(d.rows || []).map(r => (
              <tr key={r.id}>
                <td style={{ ...td, textAlign: "left" }}>
                  <div style={{ fontWeight: 800 }}>{r.name} <span style={{ fontSize: 10.5, color: C.lbl }}>{r.exchange}</span></div>
                  <div style={{ fontSize: 10.5, color: r.stage === "held" ? C.green : C.muted }}>{r.stage}{r.held ? ` · ${r.held.qty.toLocaleString("en-US")} @ AED ${px(r.held.avgCost)}` : ""}</div>
                  {r.manual && <div style={{ fontSize: 10.5, color: C.amber }}>{r.manual}</div>}
                </td>
                <td style={td}>{px(r.price)}</td>
                <td style={td} title={r.historySource ? `from ${r.historySource}` : undefined}>{r.ttm == null ? "—" : (+r.ttm).toFixed(3)}{r.perYear ? <div style={{ fontSize: 10.5, color: C.muted }}>{r.perYear}×/yr</div> : null}{r.extra ? <div style={{ fontSize: 10.5, color: C.amber }} title={r.extraNote || undefined}>+{r.extra.map(x => (+x.amount).toFixed(3)).join(" +")} extra, left out</div> : null}</td>
                <td style={{ ...td, color: vsBm(r.yieldPct), fontWeight: 700 }}>{pct(r.yieldPct)}</td>
                <td style={{ ...td, color: C.mid }}>{pct(r.tvYieldPct)}</td>
                <td style={{ ...td, color: C.mid }}>{r.growth3y == null ? "—" : `${(r.growth3y * 100).toFixed(1)}%`}</td>
                <td style={{ ...td, color: r.held ? vsBm(r.held.yieldOnCost) : C.muted, fontWeight: r.held ? 700 : 400 }}>{r.held ? pct(r.held.yieldOnCost) : "—"}</td>
                <td style={td}>{r.held ? aed(r.held.incomePerYear) : "—"}</td>
                <td style={{ ...td, textAlign: "left" }}>
                  {r.next ? <><div style={{ fontWeight: 700, color: r.next.estimated ? C.mid : C.green }}>{r.next.exDate}</div>
                    <div style={{ fontSize: 10.5, color: C.muted }}>{r.next.estimated ? "estimated" : "confirmed"}{r.next.amount ? ` · ~AED ${(+r.next.amount).toFixed(3)}` : ""}{r.sessionsToEx != null ? ` · ${r.sessionsToEx} sessions` : ""}</div></> : "—"}
                </td>
                <td style={td}>{r.working ? px(r.working) : "—"}{r.exFlag && <div style={{ fontSize: 10.5, color: C.amber, maxWidth: 180, textAlign: "left" }}>{r.exFlag}</div>}</td>
                <td style={{ ...td, textAlign: "left", maxWidth: 260 }}>
                  {r.lastNews ? <><div style={{ fontSize: 11.5 }}>{r.lastNews.link ? <a href={r.lastNews.link} target="_blank" rel="noreferrer" style={{ color: C.blue }}>{r.lastNews.headline}</a> : r.lastNews.headline}</div>
                    <div style={{ fontSize: 10.5, color: C.muted }}>{String(r.lastNews.at || "").slice(0, 10)} · {r.lastNews.kind}</div></> : <span style={{ color: C.muted }}>—</span>}
                </td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      </Card>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))", gap: 14 }}>
        <Card>
          <SLabel>UAE calendar · ex-dates and closures</SLabel>
          <div style={{ display: "grid", gridTemplateColumns: "auto 1fr", columnGap: 12, rowGap: 3, fontSize: 12 }}>
            {(d.calendar || []).map((c, i) => [
              <div key={`d${i}`} style={{ fontVariantNumeric: "tabular-nums", color: C.mid }}>{c.date}</div>,
              <div key={`w${i}`} style={{ color: c.kind === "ex" ? C.text : c.kind === "closed" ? C.red : C.muted }}>{c.what}</div>,
            ])}
          </div>
        </Card>
        <Card>
          <SLabel>Announcements · DFM disclosures, TradingView for ADX</SLabel>
          {(d.news || []).length === 0 ? <div style={{ fontSize: 12, color: C.muted }}>None yet — the hourly check fills this on weekdays.</div> : (
            <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
              {d.news.slice(0, 12).map(n => (
                <div key={n.id} style={{ fontSize: 12 }}>
                  <b>{n.name}</b> <span style={{ color: C.muted }}>{String(n.at || "").slice(0, 10)} · {n.kind}</span><br />
                  {n.link ? <a href={n.link} target="_blank" rel="noreferrer" style={{ color: C.blue }}>{n.headline}</a> : n.headline}
                  {n.exDate ? <span style={{ color: C.green }}> · ex {n.exDate}{n.amount ? `, AED ${n.amount}` : ""}</span> : null}
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
