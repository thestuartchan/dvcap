// src/PipelineView.jsx — the Book's Pipeline (Book redesign B6, 27 Dec 2026): what is coming.
// Ideas → Staged → Entered → Live, one card each, and what finished in the last two weeks
// (/api/flex-sync?book2=pipeline, lib/ideas.js). Trading Ideas cards are copied in by the 16:38 run;
// each links back to its card on the Trading Ideas page. Private: the signed-in session.
import { useEffect, useState } from "react";
import { C, alpha } from "./theme.js";
import { Card, SLabel, Explainer } from "./ui.jsx";

const COLS = [
  ["ideas", "Ideas", "watching or ready, no plan yet"],
  ["staged", "Staged", "a plan written, no fill yet"],
  ["entered", "Entered", "partly filled"],
  ["live", "Live", "filled, the position is open"],
];
const STATE_COLOR = { ready: C.green, watching: C.muted, open: C.blue, partial: C.amber, filled: C.green, lapsed: C.muted, cancelled: C.muted, closed: C.muted, passed: C.muted, expired: C.muted };

async function fetchPipeline() {
  try {
    const r = await fetch("/api/flex-sync?book2=pipeline", { credentials: "include" });
    const j = await r.json().catch(() => null);
    return j?.ok ? { d: j, err: null } : { d: null, err: j?.why || `the pipeline did not load (HTTP ${r.status})` };
  } catch (e) { return { d: null, err: String(e.message || e) }; }
}

function PCard({ c, onPick, picked, onOpenPositions }) {
  const tag = c.type === "plan" ? (c.state === "partial" && c.qty ? `${c.filled ?? 0} of ${c.qty} filled` : c.state) : c.type === "income" ? "income" : c.status;
  return (
    <div onClick={() => onPick(c)} style={{ border: "1.5px solid " + (picked ? C.blue : C.bdr), borderRadius: 10, padding: "8px 10px", background: picked ? alpha(C.blue, 0x10) : C.surf, cursor: "pointer", minWidth: 0 }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 6, alignItems: "baseline" }}>
        <b style={{ fontSize: 13, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{c.title}</b>
        {tag && <span style={{ fontSize: 10.5, fontWeight: 800, color: STATE_COLOR[c.state || c.status] || C.mid, whiteSpace: "nowrap" }}>{tag}</span>}
      </div>
      {c.sub && <div style={{ fontSize: 11.5, color: C.muted, marginTop: 2, overflow: "hidden", display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical" }}>{c.sub}</div>}
      {c.side && <span style={{ fontSize: 10.5, color: /short/i.test(c.side) ? C.red : C.green, fontWeight: 700 }}>{c.side}</span>}
      {c.gapPct != null && <span style={{ fontSize: 11, color: c.gapPct <= 2 ? C.amber : C.muted }}> · {c.gapPct > 0 ? `${c.gapPct}% above the level` : "at or below the level"}</span>}
      {c.unmatched && <div style={{ fontSize: 11, fontWeight: 700, color: C.amber, marginTop: 2 }}>taken · not found in the book</div>}
      {c.positionId && <button onClick={(e) => { e.stopPropagation(); onOpenPositions(); }} style={{ marginTop: 4, fontSize: 11, fontWeight: 700, border: "1px solid " + C.bdr, background: "transparent", color: C.blue, borderRadius: 6, padding: "1px 6px", cursor: "pointer" }}>In Positions ›</button>}
    </div>
  );
}

export function PipelineView({ onGo = () => {} }) {
  const [res, setRes] = useState({ d: null, err: null });
  const [pick, setPick] = useState(null);
  useEffect(() => { let off = false; fetchPipeline().then(r => { if (!off) setRes(r); }); return () => { off = true; }; }, []);
  const d = res.d;
  if (res.err) return <Card><SLabel>Pipeline</SLabel><div style={{ fontSize: 13, color: C.amber }}>{res.err}</div></Card>;
  if (!d) return <Card><SLabel>Pipeline</SLabel><div style={{ fontSize: 13, color: C.muted }}>Loading ideas, plans and fills…</div></Card>;
  const sel = pick;
  const done = d.columns.done || [];
  return (
    <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 12 }}>
      <div style={{ fontSize: 12, color: C.muted, padding: "0 4px" }}>
        {d.at ? `Trading Ideas cards copied ${new Date(d.at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Dubai" })} Dubai, by the 16:38 run` : "No Trading Ideas cards copied yet: the 16:38 run sends them. Plans and UAE levels show already."}
        {" · "}<a href={d.page} target="_blank" rel="noreferrer" style={{ color: C.blue }}>Trading Ideas page</a>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 230px), 1fr))", gap: 10, alignItems: "start" }}>
        {COLS.map(([k, label, what]) => (
          <Card key={k} style={{ padding: "12px 12px", minWidth: 0, background: alpha(C.bdr, 0x18) }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 8 }}>
              <span style={{ fontSize: 14, fontWeight: 900 }}>{label} <span style={{ color: C.muted, fontWeight: 700 }}>{d.columns[k].length}</span></span>
              <span style={{ fontSize: 11, color: C.muted }}>{what}</span>
            </div>
            <div style={{ display: "grid", gap: 7 }}>
              {d.columns[k].length ? d.columns[k].map(c => <PCard key={c.type + c.id} c={c} picked={sel?.id === c.id && sel?.type === c.type} onPick={setPick} onOpenPositions={() => onGo("blotter")} />)
                : <div style={{ fontSize: 12, color: C.muted }}>Nothing here.</div>}
            </div>
          </Card>
        ))}
      </div>
      {sel && (
        <Card>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap", alignItems: "baseline" }}>
            <span style={{ fontSize: 16, fontWeight: 900 }}>{sel.title}</span>
            <span style={{ display: "flex", gap: 8 }}>
              {sel.link && <a href={sel.link} target="_blank" rel="noreferrer" style={{ fontSize: 12.5, fontWeight: 700, color: C.blue }}>Open the card ›</a>}
              <button onClick={() => setPick(null)} style={{ fontSize: 12, border: "1px solid " + C.bdr, background: "transparent", color: C.text, borderRadius: 7, padding: "2px 8px", cursor: "pointer" }}>Close</button>
            </span>
          </div>
          <Explainer rows={[
            ["What", sel.sub || "—"],
            ...(sel.side ? [["Side", sel.side]] : []),
            ...(sel.entry ? [["Entry", sel.entry]] : []),
            ...(sel.invalidation ? [["Wrong if", sel.invalidation]] : sel.wrongIf ? [["Wrong if", sel.wrongIf]] : []),
            ...(sel.exit ? [["Exit", sel.exit]] : []),
            ...(sel.stop != null ? [["Stop", String(sel.stop)]] : []),
            ...(sel.tp != null ? [["Take profit", String(sel.tp)]] : []),
            ...(sel.catalyst ? [["Catalyst", sel.catalyst]] : []),
            ...(sel.qty != null ? [["Size", `${sel.qty}${sel.filled != null ? ` · ${sel.filled} filled` : ""}`]] : []),
            ...(sel.stagedAt ? [["Staged", `${sel.stagedAt}${sel.ibkrInstructionId ? ` · IBKR instruction ${sel.ibkrInstructionId}` : ""}`]] : []),
            ...(sel.validUntil ? [["Valid until", sel.validUntil]] : []),
            ...(sel.note ? [["Note", sel.note]] : []),
          ]} />
        </Card>
      )}
      <Card>
        <SLabel style={{ marginBottom: 6 }}>Finished in the last two weeks · {done.length}</SLabel>
        {done.length ? (
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {done.map(c => <span key={c.type + c.id} onClick={() => setPick(c)} style={{ cursor: "pointer", fontSize: 12.5, padding: "4px 9px", borderRadius: 8, border: "1px solid " + C.bdr, background: C.surf }}>
              <b>{c.title}</b> <span style={{ color: C.muted }}>{c.state || c.status}</span></span>)}
          </div>
        ) : <div style={{ fontSize: 13, color: C.muted }}>Nothing closed, passed or lapsed.</div>}
      </Card>
      <Card>
        <Explainer rows={[
          ["Ideas", "Trading Ideas cards watching or ready with no plan, then UAE working-buy levels"],
          ["Staged", "A plan written (put_plan), waiting for IBKR to fill it; lapses after 3 sessions with no fill"],
          ["Entered", "Part of the plan filled"],
          ["Live", "Filled and still held: open it in Positions for its rules and P&L"],
          ["Matching", "A taken card matches on any leg (pairs, baskets), the futures root (NKD, N225MC) or the FX market (USD/JPY)"],
          ["Not found", "Taken on the card, no open position matches: shown in Live, tagged amber"],
          ["Moves", "A fill moves a card on by itself: the plan matching reads IBKR's positions each close"],
        ]} />
      </Card>
    </div>
  );
}
