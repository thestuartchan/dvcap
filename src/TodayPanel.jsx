// src/TodayPanel.jsx — the top of the Today page (revamp Phase 3, 22 Dec 2026).
// Answers, in order: what needs me, and where the book stands. The market read follows below it
// (the Daily Overview). Reads the console's own private routes: the blotter view (Book v2's rows,
// inbox and rule states) and the performance summary. Signed-in session only.
import { useEffect, useState } from "react";
import { C, alpha } from "./theme.js";
import { Card, SLabel } from "./ui.jsx";

const toneColor = (t) => (t === "alert" ? C.red : t === "warn" ? C.amber : C.mid);
const pct = (x) => (x == null || !Number.isFinite(x) ? "—" : `${x < 0 ? "−" : "+"}${Math.abs(x * 100).toFixed(1)}%`);
const LBL = { fontSize: 11.5, color: C.muted };

function Tile({ value, label, color }) {
  return (
    <div style={{ borderLeft: "3px solid " + C.bdr, padding: "2px 10px" }}>
      <div style={{ fontSize: 22, fontWeight: 800, color: color || C.text, fontVariantNumeric: "tabular-nums" }}>{value}</div>
      <div style={LBL}>{label}</div>
    </div>
  );
}

export function TodayPanel({ onOpenBlotter }) {
  const [book, setBook] = useState(null);
  const [perf, setPerf] = useState(null);
  const [err, setErr] = useState(null);
  useEffect(() => {
    fetch("/api/flex-sync?book2=1", { credentials: "include" }).then(r => r.json()).then(setBook).catch(e => setErr(String(e.message || e)));
    fetch("/api/flex-sync?perf=1", { credentials: "include" }).then(r => r.json()).then(setPerf).catch(() => setPerf(null));
  }, []);
  if (err) return <Card><SLabel>Needs you</SLabel><div style={{ color: C.amber, fontSize: 12.5 }}>Could not load the book: {err}</div></Card>;
  if (!book) return <Card><SLabel>Needs you</SLabel><div style={{ color: C.muted, fontSize: 12.5 }}>Loading…</div></Card>;
  if (!book.ok) return <Card><SLabel>Needs you</SLabel><div style={{ color: C.mid, fontSize: 12.5 }}>{book.why || "the book is not available"}</div></Card>;
  const inbox = book.inbox || [];
  const rows = book.rows || [];
  const hit = rows.reduce((n, r) => n + (r.rules?.hit || 0), 0), due = rows.reduce((n, r) => n + (r.rules?.due || 0), 0);
  const m = perf?.ok ? perf.month : null;
  const live = book.live;
  return (
    <div id="today-panel" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 340px), 1fr))", gap: 14, alignItems: "start", marginBottom: 14 }}>
      <Card>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8 }}>
          <SLabel>Needs you · {inbox.length}</SLabel>
          <button id="today-open-blotter" onClick={onOpenBlotter} style={{ fontSize: 12, fontWeight: 700, padding: "3px 9px", borderRadius: 7, cursor: "pointer", border: "1.5px solid " + C.bdr, background: "transparent", color: C.text }}>Open the blotter</button>
        </div>
        {!inbox.length && <div style={{ color: C.muted, fontSize: 13 }}>Nothing waiting.</div>}
        {inbox.slice(0, 6).map((i, n) => (
          <div key={n} style={{ display: "grid", gridTemplateColumns: "auto minmax(0,1fr)", gap: 10, padding: "6px 0", borderTop: n ? "1px solid " + C.bdr : "none", alignItems: "start" }}>
            <span style={{ fontSize: 11.5, fontWeight: 800, padding: "1px 7px", borderRadius: 6, color: toneColor(i.tone), background: alpha(toneColor(i.tone), 0x18), whiteSpace: "nowrap" }}>{i.tag}</span>
            <span style={{ fontSize: 13, color: C.text }}>{i.text}</span>
          </div>
        ))}
        {inbox.length > 6 && <div style={{ ...LBL, marginTop: 4 }}>+{inbox.length - 6} more in the blotter</div>}
      </Card>
      <Card>
        <SLabel>Book</SLabel>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 120px), 1fr))", gap: 10 }}>
          <Tile value={rows.length} label={`positions · IBKR ${book.asOf || ""}`} />
          <Tile value={pct(m?.book)} label={`month · SPY ${pct(m?.spy)}`} color={m?.excess == null ? null : m.excess >= 0 ? C.green : C.red} />
          <Tile value={`${hit} · ${due}`} label="rules hit · due" color={hit ? C.red : due ? C.amber : null} />
          <Tile value={live ? (live.ok ? "in step" : "differs") : "—"} label="vs IBKR live" color={live ? (live.ok ? C.green : C.amber) : null} />
        </div>
      </Card>
    </div>
  );
}
