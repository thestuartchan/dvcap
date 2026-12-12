// src/SplitLadder.jsx — gamma by strike, puts left and calls right of zero, the net marked on top
// (12 Dec 2026). The shaping is lib/gammaSplit.js, tested there; this only draws.
//
// One scale for both sides and the net, so bar lengths compare across the row and down the ladder.
// The call wall and put wall carry their figure; every row's figures are in its tooltip. Spot is the
// blue line, the flip zone the amber band, as on the rest of the Gamma tab.
import { useMemo, useState } from "react";
import { C } from "./theme.js";
import { splitRows } from "../lib/gammaSplit.js";

const ROW = 15;
const fmt = (v) => {
  if (v == null || !Number.isFinite(v)) return "—";
  const a = Math.abs(v), s = v < 0 ? "−" : "";
  return a >= 1e9 ? `${s}$${(a / 1e9).toFixed(2)}B` : a >= 1e6 ? `${s}$${Math.round(a / 1e6)}M` : `${s}$${Math.round(a / 1e3)}K`;
};
const f2 = (v) => (v == null ? "—" : (+v).toLocaleString("en-US", { maximumFractionDigits: 2 }));

export function SplitLadder({ byStrike, grid, spot, flipLo = null, flipHi = null, flip = null, today = null, date = null }) {
  const [view, setView] = useState("all");
  const all = useMemo(() => splitRows({ byStrike, grid, view: "all", today }), [byStrike, grid, today]);
  const front = useMemo(() => splitRows({ grid, view: "front", today }), [grid, today]);
  const d = view === "front" && front.split ? front : all;
  const rows = d.rows;
  const max = Math.max(1, ...rows.flatMap(r => d.split ? [r.call, r.put, Math.abs(r.net)] : [Math.abs(r.net)]));
  // The longest bar takes 40% of a side, leaving room for the wall figures beside it.
  const pct = (v) => `${Math.min(40, (Math.abs(v) / max) * 40)}%`;
  // y of a price between two listed strikes (rows run highest first).
  const yOf = (p) => {
    if (p == null || !rows.length) return null;
    for (let i = 0; i < rows.length - 1; i++) {
      const a = rows[i].strike, b = rows[i + 1].strike;
      if (p <= a && p >= b) return (i + (a - p) / (a - b || 1)) * ROW + ROW / 2;
    }
    return null;
  };
  const H = rows.length * ROW;
  const ySpot = yOf(spot), yFlipLo = yOf(flipLo), yFlipHi = yOf(flipHi), yFlip = yOf(flip);
  const seg = (k, label, on, disabled, title) => (
    <button key={k} type="button" disabled={disabled} title={title} onClick={() => setView(k)}
      style={{ border: `1px solid ${on ? C.text : C.bdr}`, background: on ? C.text : "transparent", color: on ? C.surf : disabled ? C.lbl : C.mid,
               borderRadius: 999, padding: "2px 9px", fontSize: 11, fontWeight: 700, cursor: disabled ? "default" : "pointer" }}>{label}</button>
  );
  if (!rows.length) return <div style={{ fontSize: 12, color: C.muted, marginTop: 8 }}>No strikes stored for this date — they prune after 30 days.</div>;
  return (
    <div>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", marginTop: 8 }}>
        {seg("all", "All expiries", view !== "front" || !front.split, false)}
        {seg("front", front.frontExpiry ? `Nearest · ${front.frontExpiry.slice(5)}` : "Nearest", view === "front" && front.split, !front.split,
          front.split ? "The nearest expiry alone, as a 0DTE chart shows it" : "This board was stored before calls and puts were kept by expiry")}
        <span style={{ display: "flex", gap: 10, flexWrap: "wrap", fontSize: 10.5, color: C.mid, marginLeft: 4 }}>
          {d.split ? <>
            <span><i style={{ display: "inline-block", width: 14, height: 7, background: C.purple, marginRight: 4, verticalAlign: "middle", borderRadius: 2 }} />Puts</span>
            <span><i style={{ display: "inline-block", width: 14, height: 7, background: C.green, marginRight: 4, verticalAlign: "middle", borderRadius: 2 }} />Calls</span>
            <span><i style={{ display: "inline-block", width: 3, height: 11, background: C.text, marginRight: 4, verticalAlign: "middle" }} />Net (which side wins)</span>
          </> : <span style={{ color: C.amber }}>Net only: this board was stored before calls and puts were kept apart</span>}
        </span>
      </div>
      {d.split && (
        <div style={{ display: "flex", gap: 14, flexWrap: "wrap", fontSize: 11.5, marginTop: 7 }}>
          {d.walls.call && <span><b style={{ color: C.green }}>Call wall {f2(d.walls.call.strike)}</b> <span style={{ color: C.muted }}>{fmt(d.walls.call.v)}</span></span>}
          {d.walls.put && <span><b style={{ color: C.purple }}>Put wall {f2(d.walls.put.strike)}</b> <span style={{ color: C.muted }}>{fmt(-d.walls.put.v)}</span></span>}
          {date && <span style={{ color: C.lbl }}>{view === "front" && front.split ? `expiry ${front.frontExpiry}` : `all expiries · ${date}`}</span>}
        </div>
      )}
      <div style={{ position: "relative", height: H, marginTop: 8 }}>
        {yFlipLo != null && yFlipHi != null && (
          <div style={{ position: "absolute", left: 46, right: 0, top: Math.min(yFlipLo, yFlipHi), height: Math.max(2, Math.abs(yFlipLo - yFlipHi)),
                        background: C.aBg, opacity: 0.7, pointerEvents: "none" }} />
        )}
        {rows.map((r, i) => {
          const isCallWall = d.walls.call?.strike === r.strike, isPutWall = d.walls.put?.strike === r.strike;
          const tip = d.split ? `${r.strike} · calls ${fmt(r.call)} · puts ${fmt(-r.put)} · net ${fmt(r.net)}` : `${r.strike} · net ${fmt(r.net)}`;
          return (
            <div key={r.strike} title={tip} style={{ position: "absolute", top: i * ROW, left: 0, right: 0, height: ROW, display: "flex", alignItems: "center" }}>
              <span style={{ width: 46, textAlign: "right", paddingRight: 6, fontSize: 10, fontWeight: isCallWall || isPutWall ? 900 : 600,
                             color: isCallWall ? C.green : isPutWall ? C.purple : C.lbl, fontVariantNumeric: "tabular-nums", flex: "none" }}>{r.strike}</span>
              <div style={{ position: "relative", flex: 1, height: ROW }}>
                <div style={{ position: "absolute", left: "50%", top: 0, bottom: 0, borderLeft: `1px solid ${C.bdrMd}` }} />
                {d.split ? <>
                  {r.put > 0 && <div style={{ position: "absolute", right: "50%", top: 3, height: ROW - 6, width: pct(r.put), background: C.purple, opacity: 0.75, borderRadius: "2px 0 0 2px" }} />}
                  {r.call > 0 && <div style={{ position: "absolute", left: "50%", top: 3, height: ROW - 6, width: pct(r.call), background: C.green, opacity: 0.75, borderRadius: "0 2px 2px 0" }} />}
                  {r.net !== 0 && <div style={{ position: "absolute", top: 1, height: ROW - 2, width: 3, background: C.text,
                                               left: r.net > 0 ? `calc(50% + ${pct(r.net)} - 1.5px)` : `calc(50% - ${pct(r.net)} - 1.5px)` }} />}
                  {isCallWall && <span style={{ position: "absolute", left: `calc(50% + ${pct(r.call)} + 4px)`, top: 0, fontSize: 9.5, fontWeight: 800, color: C.green, whiteSpace: "nowrap" }}>{fmt(r.call)} call wall</span>}
                  {isPutWall && <span style={{ position: "absolute", right: `calc(50% + ${pct(r.put)} + 4px)`, top: 0, fontSize: 9.5, fontWeight: 800, color: C.purple, whiteSpace: "nowrap" }}>put wall {fmt(-r.put)}</span>}
                </> : (
                  r.net !== 0 && <div style={{ position: "absolute", top: 3, height: ROW - 6, width: pct(r.net), [r.net > 0 ? "left" : "right"]: "50%",
                                               background: r.net > 0 ? C.green : C.purple, borderRadius: 2 }} />
                )}
              </div>
            </div>
          );
        })}
        {yFlip != null && (
          <div style={{ position: "absolute", left: 46, right: 0, top: yFlip, borderTop: `1px dashed ${C.amber}`, pointerEvents: "none" }}>
            <span style={{ position: "absolute", right: 2, top: -13, fontSize: 9.5, fontWeight: 800, color: C.amber, background: C.surf, padding: "0 3px" }}>flip {f2(flip)}</span>
          </div>
        )}
        {ySpot != null && (
          <div style={{ position: "absolute", left: 46, right: 0, top: ySpot, borderTop: `1.5px solid ${C.blue}`, pointerEvents: "none" }}>
            <span style={{ position: "absolute", right: 2, top: 1, fontSize: 9.5, fontWeight: 800, color: C.blue, background: C.surf, padding: "0 3px" }}>spot {f2(spot)}</span>
          </div>
        )}
      </div>
    </div>
  );
}
