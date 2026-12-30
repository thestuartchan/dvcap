// src/ResultsView.jsx — the Book's Results view (Book redesign B5, 27 Dec 2026): how am I doing.
// The book against SPY on top (src/PerformancePanel.jsx, P&L by book), then every closed trade from
// dvcap's journal, the master record: day trades, swings, holds, hedges, with plan, R and Stu's
// lesson, tags and copy ticks, editable here (/api/flex-sync?book2=journal, ?book2=note). Money is
// USD (pnlUsd); a trade's own currency is shown beside it when it is not USD. Private.
import { useEffect, useMemo, useState } from "react";
import { ResponsiveContainer, LineChart, Line, AreaChart, Area, XAxis, YAxis, Tooltip, CartesianGrid, ReferenceLine } from "recharts";
import { C, alpha } from "./theme.js";
import { Card, SLabel, Explainer } from "./ui.jsx";
import { PerformancePanel } from "./PerformancePanel.jsx";
import { CURRENCIES } from "../lib/fxrates.js";
import { RECORD_START, RECORD_LABEL } from "../lib/record.js";
import { dayTradeView } from "../lib/dayTradeView.js";

const LBL = { fontSize: 10.5, fontWeight: 800, color: C.lbl, textTransform: "uppercase", letterSpacing: 0.4 };
const BTN = { fontSize: 12, fontWeight: 700, padding: "5px 10px", borderRadius: 8, cursor: "pointer", border: "1.5px solid " + C.bdr, background: "transparent", color: C.text };
const IN = { fontSize: 13, padding: "5px 8px", borderRadius: 7, border: "1.5px solid " + C.bdr, background: C.surf, color: C.text, width: "100%", boxSizing: "border-box", marginTop: 3 };
const usd = (x) => (x == null ? "—" : `${x < 0 ? "−" : "+"}$${Math.abs(Math.round(x)).toLocaleString("en-US")}`);
const native = (x, ccy) => { if (x == null) return "—"; const sg = CURRENCIES[ccy]?.sign || ccy; const v = Math.abs(Math.round(x)).toLocaleString("en-US"); return `${x < 0 ? "−" : "+"}${/^[A-Z]{2,}$/.test(sg) ? `${sg} ${v}` : `${sg}${v}`}`; };
const tone = (x) => (x == null ? C.muted : x >= 0 ? C.green : C.red);
const KIND_LABEL = { day: "Day", swing: "Swing", hold: "Hold", hedge: "Hedge", family: "Family" };
const PERIODS = [["30", "30 days"], ["90", "90 days"], ["ytd", "Year to date"], ["365", "12 months"], ["record", `Since ${RECORD_LABEL}`]];
const nyToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
// Every period starts at the record's start at the earliest (lib/record.js): the dormant months before it are not counted.
const fromOf = (p, today) => { const f = p === "record" ? RECORD_START : p === "ytd" ? `${today.slice(0, 4)}-01-01` : new Date(Date.parse(`${today}T12:00:00Z`) - Number(p) * 864e5).toISOString().slice(0, 10); return f < RECORD_START ? RECORD_START : f; };

// A calendar month "YYYY-MM" → its first and last day (to today at the latest).
const monthRange = (m, today) => { const [y, mo] = m.split("-").map(Number); const last = new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10); return [`${m}-01` < RECORD_START ? RECORD_START : `${m}-01`, last > today ? today : last]; };
// The months the record covers, newest first.
const recordMonths = (today) => { const out = []; for (let m = today.slice(0, 7); m >= RECORD_START.slice(0, 7);) { out.push(m); const [y, mo] = m.split("-").map(Number); m = mo === 1 ? `${y - 1}-12` : `${y}-${String(mo - 1).padStart(2, "0")}`; } return out; };
const monthName = (m) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });
// The period's from → to: a preset, one calendar month, or a custom range (never before the record).
function rangeOf({ period, month, custom }, today) {
  if (period === "month" && month) return monthRange(month, today);
  if (period === "custom") {
    const f = custom.from && custom.from > RECORD_START ? custom.from : RECORD_START;
    const t = custom.to && custom.to < today ? custom.to : today;
    return f <= t ? [f, t] : [t, f];
  }
  return [fromOf(period, today), today];
}

async function fetchJournal({ range, kind, scope }) {
  const [from, to] = range;
  const q = new URLSearchParams({ book2: "journal", from, to, ...(kind ? { kind } : {}), ...(scope !== "all" ? { scope } : {}) });
  try {
    const r = await fetch(`/api/flex-sync?${q}`, { credentials: "include" });
    const j = await r.json().catch(() => null);
    return j?.ok ? { d: j, err: null } : { d: null, err: j?.why || `the journal did not load (HTTP ${r.status})` };
  } catch (e) { return { d: null, err: String(e.message || e) }; }
}
async function postNote(note) {
  const r = await fetch("/api/flex-sync?book2=note", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify(note) });
  const j = await r.json().catch(() => null);
  if (!j?.ok) throw new Error(j?.why || "the note was not saved");
  return j;
}

function Tile({ label, value, sub, col }) {
  return (
    <div style={{ minWidth: 0 }}>
      <div style={LBL}>{label}</div>
      <div style={{ fontSize: 19, fontWeight: 900, color: col || C.text, fontVariantNumeric: "tabular-nums" }}>{value}</div>
      {sub && <div style={{ fontSize: 11.5, color: C.muted }}>{sub}</div>}
    </div>
  );
}

// Stu's fields on one trade: the lesson, tags, and whether it was a copy (and of whom).
function NoteEditor({ e, onSaved }) {
  const [f, setF] = useState({ lesson: e.lesson || "", tags: (e.noteTags || []).join(", "), copy: !!e.copy, from: e.from || "" });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const save = async () => {
    setBusy(true); setMsg(null);
    try {
      await postNote({ id: e.id, lesson: f.lesson.trim() || null, tags: f.tags.split(",").map(t => t.trim()).filter(Boolean), copy: f.copy, ...(f.copy ? { from: f.from.trim() } : {}) });
      setMsg({ ok: true, text: "Saved" }); onSaved();
    } catch (err) { setMsg({ ok: false, text: String(err.message || err) }); }
    setBusy(false);
  };
  return (
    <div style={{ display: "grid", gap: 8, marginTop: 10, paddingTop: 10, borderTop: "1px solid " + C.bdr }}>
      <label style={LBL}>Lesson<input id="j-lesson" value={f.lesson} maxLength={200} onChange={ev => setF(x => ({ ...x, lesson: ev.target.value }))} placeholder="one line, your own words" style={IN} /></label>
      <label style={LBL}>Tags<input id="j-tags" value={f.tags} onChange={ev => setF(x => ({ ...x, tags: ev.target.value }))} placeholder="e.g. chased, early-exit" style={IN} /></label>
      <div style={{ display: "flex", gap: 10, alignItems: "flex-end", flexWrap: "wrap" }}>
        <label style={{ ...LBL, display: "flex", gap: 6, alignItems: "center", textTransform: "none", letterSpacing: 0, fontSize: 13, color: C.text }}>
          <input id="j-copy" type="checkbox" checked={f.copy} onChange={ev => setF(x => ({ ...x, copy: ev.target.checked }))} /> Copy trade
        </label>
        {f.copy && <label style={{ ...LBL, flex: "1 1 160px" }}>Copied from<input id="j-from" value={f.from} onChange={ev => setF(x => ({ ...x, from: ev.target.value }))} style={IN} /></label>}
        <button id="j-save" style={BTN} disabled={busy} onClick={save}>{busy ? "Saving…" : "Save"}</button>
        {msg && <span style={{ fontSize: 12, fontWeight: 700, color: msg.ok ? C.green : C.red }}>{msg.text}</span>}
      </div>
    </div>
  );
}

function JournalPanel({ lockKind = null }) {
  const [period, setPeriod] = useState("30");
  const [month, setMonth] = useState(null);
  const [custom, setCustom] = useState({ from: RECORD_START, to: nyToday() });
  const [kindPick, setKind] = useState(null);
  const kind = lockKind || kindPick;
  const [scope, setScope] = useState("all");
  const [res, setRes] = useState({ d: null, err: null });
  const [loading, setLoading] = useState(true);
  const [pick, setPick] = useState(null);
  const [n, setN] = useState(0);   // bumps to re-read after a save
  useEffect(() => {
    let off = false;
    fetchJournal({ range: rangeOf({ period, month, custom }, nyToday()), kind, scope }).then(r => { if (!off) { setRes(r); setLoading(false); } });
    return () => { off = true; };
  }, [period, month, custom, kind, scope, n]);
  const today = nyToday();
  const choose = (fn) => (v) => { setLoading(true); fn(v); };

  const d = res.d, s = d?.summary || null;
  const entries = [...(d?.entries || [])].sort((a, b) => String(b.closedAt || b.closeDate || "").localeCompare(String(a.closedAt || a.closeDate || "")));
  const sel = entries.find(e => e.id === pick) || null;
  const pill = (on) => ({ fontSize: 12.5, fontWeight: 700, padding: "6px 11px", borderRadius: 999, cursor: "pointer", border: "1.5px solid " + C.bdr, background: on ? C.text : "transparent", color: on ? C.surf : C.text });
  const th = { ...LBL, textAlign: "left", padding: "4px 8px", whiteSpace: "nowrap" };
  const td = { padding: "6px 8px", fontSize: 13, borderTop: "1px solid " + C.bdr, whiteSpace: "nowrap", verticalAlign: "top" };
  const tdn = { ...td, textAlign: "right", fontVariantNumeric: "tabular-nums" };

  return (
    <div style={{ display: "grid", gap: 12, minWidth: 0 }}>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
        {PERIODS.map(([k, l]) => <button key={k} id={`j-period-${k}`} style={pill(period === k)} onClick={() => choose(setPeriod)(k)}>{l}</button>)}
        <select id="j-month" value={period === "month" ? month || "" : ""} onChange={e => { if (!e.target.value) return; setLoading(true); setMonth(e.target.value); setPeriod("month"); }}
          style={{ ...pill(period === "month"), appearance: "auto" }}>
          <option value="">Month…</option>
          {recordMonths(today).map(m => <option key={m} value={m}>{monthName(m)}</option>)}
        </select>
        <button id="j-period-custom" style={pill(period === "custom")} onClick={() => choose(setPeriod)("custom")}>Custom</button>
        {period === "custom" && (
          <span style={{ display: "flex", gap: 4, alignItems: "center", fontSize: 12.5 }}>
            <input id="j-from" type="date" value={custom.from} min={RECORD_START} max={today} onChange={e => { setLoading(true); setCustom(c => ({ ...c, from: e.target.value })); }} style={{ ...IN, width: "auto", marginTop: 0 }} />
            <span style={{ color: C.muted }}>→</span>
            <input id="j-to" type="date" value={custom.to} min={RECORD_START} max={today} onChange={e => { setLoading(true); setCustom(c => ({ ...c, to: e.target.value })); }} style={{ ...IN, width: "auto", marginTop: 0 }} />
          </span>
        )}
        {!lockKind && <>
          <span style={{ width: 10 }} />
          <button style={pill(!kind)} onClick={() => choose(setKind)(null)}>All kinds</button>
          {Object.entries(KIND_LABEL).map(([k, l]) => <button key={k} id={`j-kind-${k}`} style={pill(kind === k)} onClick={() => choose(setKind)(k)}>{l}</button>)}
        </>}
        <select value={scope} onChange={e => choose(setScope)(e.target.value)} style={{ ...IN, width: "auto", marginTop: 0, marginLeft: "auto" }}>
          <option value="all">Own and copy</option><option value="own">Own only</option><option value="copy">Copy only</option>
        </select>
      </div>

      {res.err && <Card><div style={{ fontSize: 13, color: C.amber }}>{res.err}</div></Card>}
      {!d && !res.err && <Card><div style={{ fontSize: 13, color: C.muted }}>Loading the journal…</div></Card>}
      {d && s && (
        <Card style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))", gap: 14, opacity: loading ? 0.6 : 1 }}>
          <Tile label="Net, USD" value={usd(s.net)} col={tone(s.net)} sub={`${s.n} trade${s.n === 1 ? "" : "s"} · ${d.from} → ${d.to}`} />
          <Tile label="Win rate" value={s.winRate == null ? "—" : `${Math.round(s.winRate * 100)}%`} sub={`${s.wins} won · ${s.losses} lost`} />
          <Tile label="Avg win / loss" value={`${usd(s.avgWin)} / ${usd(s.avgLoss)}`} sub={`profit factor ${s.pf ?? "—"}`} />
          <Tile label="R" value={s.avgR == null ? "—" : `${s.avgR >= 0 ? "+" : "−"}${Math.abs(s.avgR).toFixed(2)}R avg`} col={tone(s.avgR)} sub={s.totalR == null ? "" : `${s.totalR >= 0 ? "+" : "−"}${Math.abs(s.totalR).toFixed(1)}R total`} />
          <Tile label="Max drawdown" value={usd(s.maxDrawdown)} col={s.maxDrawdown ? C.red : undefined} sub={s.ddFrom ? `${s.ddFrom} → ${s.ddTo || "now"}` : "on closed-trade P&L"} />
          <Tile label="Own · copy" value={`${usd(s.own?.net)} · ${usd(s.copy?.net)}`} sub={`${s.own?.n ?? 0} own · ${s.copy?.n ?? 0} copy`} />
        </Card>
      )}
      {d && s && Object.keys(s.byKind || {}).length > 1 && (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", fontSize: 12.5 }}>
          {Object.entries(s.byKind).map(([k, v]) => (
            <span key={k} style={{ padding: "4px 10px", borderRadius: 8, border: "1px solid " + C.bdr, background: C.surf }}>
              <b>{KIND_LABEL[k] || k}</b> <span style={{ color: tone(v.net) }}>{usd(v.net)}</span> <span style={{ color: C.muted }}>· {v.n} · {v.winRate == null ? "—" : `${Math.round(v.winRate * 100)}%`}</span>
            </span>
          ))}
          {s.unconverted > 0 && <span style={{ color: C.amber, alignSelf: "center" }}>{s.unconverted} trade{s.unconverted === 1 ? "" : "s"} with no USD rate, left out of the stats</span>}
        </div>
      )}

      {d && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 420px), 1fr))", gap: 12, alignItems: "start", minWidth: 0 }}>
          <Card style={{ minWidth: 0 }}>
            <div style={{ overflowX: "auto" }}>
              <table style={{ borderCollapse: "collapse", width: "100%" }}>
                <thead><tr><th style={th}>Closed</th><th style={th}>Trade</th><th style={{ ...th, textAlign: "right" }}>P&amp;L, USD</th><th style={{ ...th, textAlign: "right" }}>R</th><th style={th}>Lesson</th></tr></thead>
                <tbody>{entries.map(e => (
                  <tr key={e.id} onClick={() => setPick(e.id)} style={{ cursor: "pointer", background: sel?.id === e.id ? alpha(C.blue, 0x12) : "transparent", boxShadow: sel?.id === e.id ? `inset 3px 0 ${C.blue}` : "none" }}>
                    <td style={{ ...td, color: C.mid }}>{String(e.closeDate || e.closedAt || "").slice(5, 10)}</td>
                    <td style={{ ...td, whiteSpace: "normal" }}><b>{e.contract || e.structure || e.symbol}</b>
                      <div style={{ fontSize: 11.5, color: C.muted }}>{KIND_LABEL[e.kind] || e.kind}{e.copy ? ` · copy${e.from ? ` of ${e.from}` : ""}` : ""}{e.provisional ? " · today, unconfirmed" : ""}</div></td>
                    <td style={{ ...tdn, color: tone(e.pnlUsd ?? e.pnl) }}>{e.pnlUsd != null ? usd(e.pnlUsd) : "—"}{e.ccy && e.ccy !== "USD" && <div style={{ fontSize: 11, color: C.muted }}>{native(e.pnl, e.ccy)}</div>}</td>
                    <td style={{ ...tdn, color: tone(e.r) }}>{e.r == null ? "—" : `${e.r >= 0 ? "+" : "−"}${Math.abs(e.r).toFixed(1)}`}</td>
                    <td style={{ ...td, whiteSpace: "normal", color: e.lesson ? C.text : C.muted, fontSize: 12.5, maxWidth: 260 }}>{e.lesson || "—"}</td>
                  </tr>
                ))}</tbody>
              </table>
              {!entries.length && <div style={{ fontSize: 13, color: C.muted, padding: 8 }}>No closed trades in this period.</div>}
            </div>
          </Card>
          <Card style={{ position: "sticky", top: 12, minWidth: 0 }}>
            {!sel ? <div style={{ fontSize: 13, color: C.muted }}>Pick a trade to see its plan and write its lesson.</div> : (
              <>
                <div style={{ fontSize: 16, fontWeight: 900 }}>{sel.contract || sel.structure || sel.symbol}</div>
                <Explainer rows={[
                  ["Kind", `${KIND_LABEL[sel.kind] || sel.kind}${sel.side ? ` · ${sel.side}` : ""}${sel.qty != null ? ` · ${sel.qty}` : ""}`],
                  ["Held", `${String(sel.openedAt || "").slice(0, 10) || "—"} → ${String(sel.closedAt || sel.closeDate || "").slice(0, 10)}${sel.holdMin != null && sel.holdMin < 1440 ? ` · ${sel.holdMin} min` : ""}`],
                  ["In / out", `${sel.avgIn ?? "—"} → ${sel.avgOut ?? "—"}${sel.ccy && sel.ccy !== "USD" ? ` ${sel.ccy}` : ""}`],
                  ["P&L", `${sel.pnlUsd != null ? usd(sel.pnlUsd) : "no USD rate"}${sel.ccy && sel.ccy !== "USD" ? ` (${native(sel.pnl, sel.ccy)}${sel.fxSource ? `, at ${sel.fxSource}` : ""})` : ""}`, tone(sel.pnlUsd)],
                  ["R", sel.r == null ? "—" : `${sel.r >= 0 ? "+" : "−"}${Math.abs(sel.r).toFixed(2)}R · risk ${sel.rBasis || "1R"}`],
                  ["Plan", sel.plan?.thesis || "no staged plan matched"],
                  ...(sel.plan?.wrongIf ? [["Wrong if", sel.plan.wrongIf]] : []),
                  ...(sel.planMismatch ? [["Plan vs fills", String(sel.planMismatch)]] : []),
                  ...((sel.ruleHits || []).length ? [["Rules fired", sel.ruleHits.map(h => h.text || h.id).join(" · ")]] : []),
                  ...(sel.dayContext?.verdict ? [["Daily Read", sel.dayContext.verdict]] : []),
                ]} />
                <NoteEditor key={sel.id} e={sel} onSaved={() => setN(x => x + 1)} />
              </>
            )}
          </Card>
        </div>
      )}
    </div>
  );
}

// DAY TRADING, ITS OWN VIEW (29 Dec 2026): the journal's day trades since the record start
// (lib/dayTradeView.js), in USD, in R on the sleeve's 1R of each day, and in % on the sleeve's
// capital, chained (lib/daySleeve.js; the dated sleeve is edited here, ?book2=sleeve).
const kTick = (x) => (x === 0 ? "$0" : `${x < 0 ? "−" : ""}$${Math.abs(Math.round(x / 1000))}k`);
const pctOr = (x) => (x == null ? "—" : `${Math.round(x * 100)}%`);
const sPct = (x, d = 1) => (x == null ? "—" : `${x >= 0 ? "+" : "−"}${Math.abs(x * 100).toFixed(d)}%`);
const sR = (x, d = 1) => (x == null ? "—" : `${x >= 0 ? "+" : "−"}${Math.abs(x).toFixed(d)}R`);
const plain = (x) => (x == null ? "—" : `$${Math.round(x).toLocaleString("en-US")}`);
const UNITS = { usd: ["USD", "cum", "dd", kTick, (x) => usd(x)], pct: ["% on the sleeve", "cumPct", "ddPct", (x) => sPct(x, 0), (x) => sPct(x)], r: ["R", "cumR", "ddR", (x) => sR(x, 0), (x) => sR(x)] };

async function fetchSleeve() {
  try { const r = await fetch("/api/flex-sync?book2=sleeve", { credentials: "include" }); const j = await r.json().catch(() => null); return j?.ok ? j.sleeves || [] : null; }
  catch { return null; }
}

// The dated sleeve: from which day day trading ran on how much, and what share of it 1R risked.
function SleeveEditor({ sleeves, onSaved }) {
  const blank = { from: "", capital: "", risk: "" };
  const [rows, setRows] = useState(() => (sleeves.length ? sleeves.map(x => ({ from: x.from, capital: String(x.capital), risk: String(+(x.riskPct * 100).toFixed(3)) })) : [{ ...blank, from: RECORD_START }]));
  const [open, setOpen] = useState(!sleeves.length);
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);
  const set = (i, k, val) => setRows(rs => rs.map((r, j) => (j === i ? { ...r, [k]: val } : r)));
  const save = async () => {
    setBusy(true); setMsg(null);
    try {
      const body = { sleeves: rows.filter(r => r.from || r.capital || r.risk).map(r => ({ from: r.from, capital: Number(String(r.capital).replace(/[$,\s]/g, "")), riskPct: Number(r.risk) / 100 })) };
      const res = await fetch("/api/flex-sync?book2=sleeve", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const j = await res.json().catch(() => null);
      if (!j?.ok) throw new Error(j?.why || "the sleeve was not saved");
      setMsg({ ok: true, text: "Saved" }); setOpen(false); onSaved(j.sleeves);
    } catch (err) { setMsg({ ok: false, text: String(err.message || err) }); }
    setBusy(false);
  };
  return (
    <Card>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
        <SLabel>Day-trading sleeve · notional capital, dated</SLabel>
        {!open && <button id="sleeve-edit" style={BTN} onClick={() => setOpen(true)}>Edit</button>}
      </div>
      {!open ? (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", fontSize: 12.5 }}>
          {sleeves.map(x => <span key={x.from} style={{ padding: "4px 10px", borderRadius: 8, border: "1px solid " + C.bdr, background: C.surf }}><b>from {x.from}</b> · {plain(x.capital)} · 1R {plain(x.capital * x.riskPct)} ({+(x.riskPct * 100).toFixed(2)}%)</span>)}
        </div>
      ) : (
        <div style={{ display: "grid", gap: 8 }}>
          {!sleeves.length && <div style={{ fontSize: 12.5, color: C.muted }}>Add a row for each time the sleeve changed. R and % need it; USD shows without it.</div>}
          {rows.map((r, i) => (
            <div key={i} style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "flex-end" }}>
              <label style={{ ...LBL, flex: "1 1 130px" }}>From<input type="date" value={r.from} min={RECORD_START} onChange={e => set(i, "from", e.target.value)} style={IN} /></label>
              <label style={{ ...LBL, flex: "1 1 120px" }}>Capital, USD<input inputMode="numeric" value={r.capital} onChange={e => set(i, "capital", e.target.value)} placeholder="e.g. 100000" style={IN} /></label>
              <label style={{ ...LBL, flex: "0 1 90px" }}>1R, % of it<input inputMode="decimal" value={r.risk} onChange={e => set(i, "risk", e.target.value)} placeholder="e.g. 1" style={IN} /></label>
              <span style={{ fontSize: 12.5, color: C.mid, flex: "0 1 110px", paddingBottom: 6 }}>1R {Number(r.capital) > 0 && Number(r.risk) > 0 ? plain(Number(String(r.capital).replace(/[$,\s]/g, "")) * Number(r.risk) / 100) : "—"}</span>
              <button style={{ ...BTN, padding: "5px 8px" }} onClick={() => setRows(rs => rs.filter((_, j) => j !== i))} aria-label="Remove row">✕</button>
            </div>
          ))}
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <button style={BTN} onClick={() => setRows(rs => [...rs, { ...blank }])}>Add a row</button>
            <button id="sleeve-save" style={{ ...BTN, background: C.text, color: C.surf }} disabled={busy} onClick={save}>{busy ? "Saving…" : "Save"}</button>
            {sleeves.length > 0 && <button style={BTN} onClick={() => setOpen(false)}>Cancel</button>}
          </div>
        </div>
      )}
      {msg && <div style={{ fontSize: 12, fontWeight: 700, marginTop: 6, color: msg.ok ? C.green : C.red }}>{msg.text}</div>}
    </Card>
  );
}

function DayTradePanel() {
  const [res, setRes] = useState({ d: null, err: null });
  const [sleeves, setSleeves] = useState(null);
  const [unit, setUnit] = useState("usd");
  useEffect(() => {
    let off = false;
    fetchJournal({ range: [RECORD_START, nyToday()], kind: "day", scope: "all" }).then(r => { if (!off) setRes(r); });
    fetchSleeve().then(x => { if (!off) setSleeves(x || []); });
    return () => { off = true; };
  }, []);
  const v = useMemo(() => (res.d && sleeves ? dayTradeView(res.d.entries || [], { from: RECORD_START, today: nyToday(), sleeves }) : null), [res.d, sleeves]);
  const title = `Day trading · since ${RECORD_LABEL}`;
  if (res.err) return <Card><SLabel>{title}</SLabel><div style={{ fontSize: 13, color: C.amber }}>{res.err}</div></Card>;
  if (!v) return <Card><SLabel>{title}</SLabel><div style={{ fontSize: 13, color: C.muted }}>Loading the day trades…</div></Card>;
  const t = v.total, m = v.month, dd = v.drawdown, sn = v.sleeveNow, has = v.hasSleeves;
  const [uLabel, uKey, ddKey, uTick, uFmt] = UNITS[has ? unit : "usd"];
  const th = { ...LBL, textAlign: "right", padding: "4px 10px 4px 0", whiteSpace: "nowrap" };
  const td = { textAlign: "right", fontSize: 12.5, padding: "5px 10px 5px 0", fontVariantNumeric: "tabular-nums", borderTop: "1px solid " + C.bdr, whiteSpace: "nowrap" };
  const upill = (on) => ({ fontSize: 11.5, fontWeight: 700, padding: "3px 9px", borderRadius: 999, cursor: "pointer", border: "1.5px solid " + C.bdr, background: on ? C.text : "transparent", color: on ? C.surf : C.text });
  return (
    <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 14 }}>
      <Card>
        <SLabel>{title}</SLabel>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))", gap: 14, marginBottom: 12 }}>
          <Tile label="Net P&L, USD" value={usd(t.net)} col={tone(t.net)} sub={has ? `${sR(t.rNet)} · ${sPct(t.pct)} on the sleeve` : `${t.n} trades · ${t.days} days`} />
          <Tile label={`This month${m ? ` · ${m.month}` : ""}`} value={m ? usd(m.net) : "—"} col={tone(m?.net)} sub={m ? (has ? `${sPct(m.pct)} · ${sR(m.rNet)} · ${m.n} trades` : `${m.n} trades · ${pctOr(m.winRate)} won`) : "no day trades yet"} />
          {has && <Tile label="Return on the sleeve" value={sPct(t.pct)} col={tone(t.pct)} sub={sn ? `now ${plain(sn.capital)} · 1R ${plain(sn.oneR)} (${+(sn.riskPct * 100).toFixed(2)}%)` : "chained, day by day"} />}
          <Tile label="Win rate" value={pctOr(t.winRate)} sub={`${t.won} won · ${t.lost} lost`} />
          <Tile label="Avg win / loss" value={`${usd(t.avgWin)} / ${usd(t.avgLoss)}`} sub={`profit factor ${t.pf ?? "—"}`} />
          {has && <Tile label="R per trade" value={sR(t.rAvg, 2)} col={tone(t.rAvg)} sub={`${sR(t.rPerDay, 2)} per day`} />}
          <Tile label="Max drawdown" value={usd(dd.max)} col={dd.max ? C.red : undefined} sub={has ? `${sPct(dd.maxPct)} · ${sR(dd.maxR)}` : (dd.from ? `${dd.from} → ${dd.to}` : "none")} />
        </div>
        <Explainer rows={[
          ["Per day", `${usd(t.perDay)} avg · ${t.greenDays} of ${t.days} days green · best ${usd(t.bestDay)} · worst ${usd(t.worstDay)}`],
          ["Now", `${dd.now ? `${usd(dd.now)} below the peak of ${usd(dd.peak)}` : "at the peak"} · ${v.streak ? `${Math.abs(v.streak)} ${v.streak > 0 ? "green" : "red"} day${Math.abs(v.streak) === 1 ? "" : "s"} in a row` : "no streak"}${dd.from ? ` · worst drop ${dd.from} → ${dd.to}` : ""}`],
          ["R", "each trade's P&L ÷ the 1R of the sleeve that day (capital × risk %)"],
          ["%", "each day's P&L ÷ the sleeve's capital that day, chained; a new sleeve is a new base, never a return"],
          ["Counts", "closed day trades in the journal (opened and shut the same day), by New York close date"],
          ["Not in it", "holds, swings, hedges, income, interest and fees outside the trades: those are in Whole account"],
          ...(has && t.noSleeve ? [["No sleeve", `${t.noSleeve} trade${t.noSleeve === 1 ? "" : "s"} before the first sleeve row: in USD only`, C.amber]] : []),
          ...(v.unconverted ? [["Left out", `${v.unconverted} day trade${v.unconverted === 1 ? "" : "s"} with no USD rate`, C.amber]] : []),
        ]} />
      </Card>
      <SleeveEditor key={(sleeves || []).map(x => x.from + x.capital + x.riskPct).join("|")} sleeves={sleeves || []} onSaved={setSleeves} />
      {v.curve.length > 1 && (
        <Card>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
            <SLabel>Cumulative · day trades, {uLabel}</SLabel>
            {has && <span style={{ display: "flex", gap: 4 }}>{Object.entries(UNITS).map(([k, [l]]) => <button key={k} id={`day-unit-${k}`} style={upill(unit === k)} onClick={() => setUnit(k)}>{k === "pct" ? "%" : l}</button>)}</span>}
          </div>
          <div style={{ height: 220 }}>
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={v.curve} margin={{ left: 0, right: 12, top: 6, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke={C.bdr} />
                <XAxis dataKey="date" tick={{ fontSize: 10, fill: C.lbl }} minTickGap={40} />
                <YAxis tick={{ fontSize: 10, fill: C.lbl }} width={56} tickFormatter={uTick} />
                <ReferenceLine y={0} stroke={C.muted} />
                <Tooltip contentStyle={{ fontSize: 12, borderRadius: 8, border: "1px solid " + C.bdr }} formatter={(x) => [uFmt(x), "Cumulative"]} />
                <Line type="monotone" dataKey={uKey} stroke={C.blue} dot={false} strokeWidth={2} />
              </LineChart>
            </ResponsiveContainer>
          </div>
          <div style={{ height: 80, marginTop: 6 }}>
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={v.curve} margin={{ left: 0, right: 12, top: 0, bottom: 0 }}>
                <XAxis dataKey="date" hide />
                <YAxis tick={{ fontSize: 10, fill: C.lbl }} width={56} domain={["auto", 0]} tickFormatter={uTick} />
                <Tooltip contentStyle={{ fontSize: 12, borderRadius: 8, border: "1px solid " + C.bdr }} formatter={(x) => [uFmt(x), "Below the peak"]} />
                <Area type="monotone" dataKey={ddKey} stroke={C.red} fill={alpha(C.red, 0x22)} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </Card>
      )}
      {v.months.length > 0 && (
        <Card>
          <SLabel>By month · day trades</SLabel>
          <div style={{ overflowX: "auto" }}>
            <table style={{ borderCollapse: "collapse", width: "100%" }}>
              <thead><tr><th style={{ ...th, textAlign: "left" }}>Month</th><th style={th}>Net, USD</th>{has && <><th style={th}>%</th><th style={th}>R</th></>}<th style={th}>Trades</th><th style={th}>Won</th><th style={th}>Avg win</th><th style={th}>Avg loss</th><th style={th}>PF</th><th style={th}>Green days</th><th style={th}>Best day</th><th style={th}>Worst day</th>{has && <th style={th}>Sleeve · 1R</th>}</tr></thead>
              <tbody>{[...v.months].reverse().map(r => (
                <tr key={r.month}>
                  <td style={{ ...td, textAlign: "left", fontWeight: 800 }}>{r.month}</td>
                  <td style={{ ...td, color: tone(r.net), fontWeight: 700 }}>{usd(r.net)}</td>
                  {has && <><td style={{ ...td, color: tone(r.pct), fontWeight: 700 }}>{sPct(r.pct)}</td><td style={{ ...td, color: tone(r.rNet) }}>{sR(r.rNet)}</td></>}
                  <td style={td}>{r.n}</td>
                  <td style={td}>{pctOr(r.winRate)}</td>
                  <td style={{ ...td, color: C.green }}>{usd(r.avgWin)}</td>
                  <td style={{ ...td, color: C.red }}>{usd(r.avgLoss)}</td>
                  <td style={td}>{r.pf ?? "—"}</td>
                  <td style={td}>{r.greenDays} / {r.days}</td>
                  <td style={{ ...td, color: tone(r.bestDay) }}>{usd(r.bestDay)}</td>
                  <td style={{ ...td, color: tone(r.worstDay) }}>{usd(r.worstDay)}</td>
                  {has && <td style={{ ...td, color: C.mid }}>{r.sleeve ? `${kTick(r.sleeve)} · ${plain(r.oneR)}` : "—"}</td>}
                </tr>
              ))}</tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}

const VIEWS = [["account", "Whole account"], ["day", "Day trading"]];
export function ResultsView() {
  const [view, setView] = useState(() => { try { return localStorage.getItem("dvcap:results:view") === "day" ? "day" : "account"; } catch { return "account"; } });
  const pick = (k) => { setView(k); try { localStorage.setItem("dvcap:results:view", k); } catch { /* private window */ } };
  const pill = (on) => ({ fontSize: 13, fontWeight: 800, padding: "7px 14px", borderRadius: 999, cursor: "pointer", border: "1.5px solid " + C.bdr, background: on ? C.text : "transparent", color: on ? C.surf : C.text });
  return (
    <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 16 }}>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        {VIEWS.map(([k, l]) => <button key={k} id={`results-${k}`} style={pill(view === k)} onClick={() => pick(k)}>{l}</button>)}
      </div>
      {view === "day" ? <DayTradePanel /> : <PerformancePanel />}
      <div>
        <SLabel style={{ marginBottom: 6 }}>{view === "day" ? "Every closed day trade · dvcap's journal" : "Every closed trade · dvcap's journal, the record"}</SLabel>
        <JournalPanel key={view} lockKind={view === "day" ? "day" : null} />
      </div>
    </div>
  );
}
