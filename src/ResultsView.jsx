// src/ResultsView.jsx — the Book's Results view (Book redesign B5, 27 Dec 2026): how am I doing.
// The book against SPY on top (src/PerformancePanel.jsx, P&L by book), then every closed trade from
// dvcap's journal, the master record: day trades, swings, holds, hedges, with plan, R and Stu's
// lesson, tags and copy ticks, editable here (/api/flex-sync?book2=journal, ?book2=note). Money is
// USD (pnlUsd); a trade's own currency is shown beside it when it is not USD. Private.
import { useEffect, useMemo, useState } from "react";
import { ResponsiveContainer, ComposedChart, BarChart, Bar, Cell, Line, XAxis, YAxis, Tooltip, CartesianGrid, ReferenceLine, ReferenceArea } from "recharts";
import { C, alpha } from "./theme.js";
import { Card, SLabel, Explainer } from "./ui.jsx";
import { PerformancePanel } from "./PerformancePanel.jsx";
import { CURRENCIES } from "../lib/fxrates.js";
import { RECORD_START, RECORD_LABEL } from "../lib/record.js";
import { dayTradeView, equitySeries } from "../lib/dayTradeView.js";
import { groupTrades } from "../lib/journalGroups.js";

const LBL = { fontSize: 10.5, fontWeight: 800, color: C.lbl, textTransform: "uppercase", letterSpacing: 0.4 };
const BTN = { fontSize: 12, fontWeight: 700, padding: "5px 10px", borderRadius: 8, cursor: "pointer", border: "1.5px solid " + C.bdr, background: "transparent", color: C.text };
const IN = { fontSize: 13, padding: "5px 8px", borderRadius: 7, border: "1.5px solid " + C.bdr, background: C.surf, color: C.text, width: "100%", boxSizing: "border-box", marginTop: 3 };
const usd = (x) => (x == null ? "—" : `${x < 0 ? "−" : "+"}$${Math.abs(Math.round(x)).toLocaleString("en-US")}`);
const native = (x, ccy) => { if (x == null) return "—"; const sg = CURRENCIES[ccy]?.sign || ccy; const v = Math.abs(Math.round(x)).toLocaleString("en-US"); return `${x < 0 ? "−" : "+"}${/^[A-Z]{2,}$/.test(sg) ? `${sg} ${v}` : `${sg}${v}`}`; };
const tone = (x) => (x == null ? C.muted : x >= 0 ? C.green : C.red);
const TYPE_LABEL = { option: "Options", stock: "Stocks", future: "Futures" };
const MARKET_LABEL = { US: "US", HK: "HK", UAE: "UAE", Japan: "Japan", China: "China", Other: "Other" };
const SIDE_LABEL = { long: "Long", short: "Short" };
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

async function fetchJournal({ range, kind, scope, types = null, markets = null, sides = null }) {
  const [from, to] = range;
  // kind: one kind, or a list (the multi-select): sent as kinds=a,b; none or all five means every kind.
  const list = Array.isArray(kind) ? kind : kind ? [kind] : [];
  const q = new URLSearchParams({ book2: "journal", from, to, ...(list.length && list.length < Object.keys(KIND_LABEL).length ? { kinds: list.join(",") } : {}), ...(scope !== "all" ? { scope } : {}),
    ...(types?.length ? { types: types.join(",") } : {}), ...(markets?.length ? { markets: markets.join(",") } : {}), ...(sides?.length ? { sides: sides.join(",") } : {}) });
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

const weekLabel = (w) => { const f = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }); return w.from === w.to ? f(w.from) : `${f(w.from)} – ${f(w.to)}`; };
// One week: a header row that folds and unfolds, then its trades.
function WeekRows({ w, open, onFlip, sel, onPick, td, tdn }) {
  return (
    <>
      <tr onClick={onFlip} style={{ cursor: "pointer" }} aria-expanded={open}>
        <td colSpan={5} style={{ ...td, padding: "8px 8px 8px 14px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <span style={{ display: "inline-block", width: 12, color: C.muted, transform: open ? "rotate(90deg)" : "none", transition: "transform .2s" }}>›</span>
            <b style={{ fontSize: 12.5 }}>{weekLabel(w)}</b>
            <span style={{ fontSize: 12, color: C.muted }}>{w.n} trade{w.n === 1 ? "" : "s"} · {w.won} won</span>
            <b style={{ marginLeft: "auto", fontSize: 12.5, color: tone(w.net), fontVariantNumeric: "tabular-nums" }}>{usd(w.net)}</b>
          </div>
        </td>
      </tr>
      {open && w.trades.map(e => (
        <tr key={e.id} onClick={() => onPick(e.id)} style={{ cursor: "pointer", background: sel?.id === e.id ? alpha(C.blue, 0x12) : "transparent", boxShadow: sel?.id === e.id ? `inset 3px 0 ${C.blue}` : "none" }}>
          <td style={{ ...td, color: C.mid, paddingLeft: 26 }}>{String(e.closeDate || e.closedAt || "").slice(5, 10)}</td>
          <td style={{ ...td, whiteSpace: "normal" }}><b>{e.contract || e.structure || e.symbol}</b>
            <div style={{ fontSize: 11.5, color: C.muted }}>{KIND_LABEL[e.kind] || e.kind}{e.copy ? ` · copy${e.from ? ` of ${e.from}` : ""}` : ""}{e.provisional ? " · today, unconfirmed" : ""}</div></td>
          <td style={{ ...tdn, color: tone(e.pnlUsd ?? e.pnl) }}>{e.pnlUsd != null ? usd(e.pnlUsd) : "—"}{e.ccy && e.ccy !== "USD" && <div style={{ fontSize: 11, color: C.muted }}>{native(e.pnl, e.ccy)}</div>}</td>
          <td style={{ ...tdn, color: tone(e.r) }}>{e.r == null ? "—" : `${e.r >= 0 ? "+" : "−"}${Math.abs(e.r).toFixed(1)}`}</td>
          <td style={{ ...td, whiteSpace: "normal", color: e.lesson ? C.text : C.muted, fontSize: 12.5, maxWidth: 260 }}>{e.lesson || "—"}</td>
        </tr>
      ))}
    </>
  );
}

// A multi-select row: every option on until one is tapped off; "All" resets. sel is a Set (empty = all).
function Multi({ label, options, sel, onChange, hide = [] }) {
  const keys = Object.keys(options).filter(k => !hide.includes(k));
  const on = (k) => !sel.size || sel.has(k);
  const flip = (k) => { const x = new Set(sel.size ? sel : keys); if (x.has(k)) x.delete(k); else x.add(k); onChange(x.size === keys.length || !x.size ? new Set() : x); };
  const pill = (active, off) => ({ fontSize: 12, fontWeight: 700, padding: "5px 10px", borderRadius: 999, cursor: "pointer", border: "1.5px solid " + C.bdr, background: active ? C.text : "transparent", color: active ? C.surf : C.text, ...(off ? { opacity: 0.5, textDecoration: "line-through" } : {}) });
  return (
    <span style={{ display: "inline-flex", gap: 4, alignItems: "center", flexWrap: "wrap" }}>
      <span style={{ ...LBL, marginRight: 2 }}>{label}</span>
      <button style={pill(!sel.size, false)} onClick={() => onChange(new Set())}>All</button>
      {keys.map(k => <button key={k} aria-pressed={on(k)} style={pill(!!sel.size && sel.has(k), !!sel.size && !sel.has(k))} onClick={() => flip(k)}>{options[k]}</button>)}
    </span>
  );
}

function JournalPanel({ lockKind = null, noKinds = [] }) {
  const [period, setPeriod] = useState("30");
  const [month, setMonth] = useState(null);
  const [custom, setCustom] = useState({ from: RECORD_START, to: nyToday() });
  // KINDS, MULTI-SELECT (30 Dec 2026): each kind toggles, so "everything but day trades" is one tap off.
  const [kindSet, setKindSet] = useState(() => (noKinds.length ? new Set(Object.keys(KIND_LABEL).filter(k => !noKinds.includes(k))) : new Set()));
  const [types, setTypes] = useState(() => new Set());
  const [markets, setMarkets] = useState(() => new Set());
  const [sides, setSides] = useState(() => new Set());
  const keyOf = (x) => [...x].sort().join(",");
  const multi = (fn) => (x) => { setLoading(true); setOpen(null); fn(x); };
  const kindKey = [...kindSet].sort().join(",");
  const tKey = keyOf(types), mKey = keyOf(markets), sKey = keyOf(sides);
  const [scope, setScope] = useState("all");
  const [res, setRes] = useState({ d: null, err: null });
  const [loading, setLoading] = useState(true);
  const [pick, setPick] = useState(null);
  const [n, setN] = useState(0);   // bumps to re-read after a save
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(null);   // week keys unfolded; null = the default (the newest week, or all when short)
  useEffect(() => {
    let off = false;
    fetchJournal({ range: rangeOf({ period, month, custom }, nyToday()), kind: lockKind || (kindKey ? kindKey.split(",") : null), scope,
      types: tKey ? tKey.split(",") : null, markets: mKey ? mKey.split(",") : null, sides: sKey ? sKey.split(",") : null }).then(r => { if (!off) { setRes(r); setLoading(false); } });
    return () => { off = true; };
  }, [period, month, custom, lockKind, kindKey, tKey, mKey, sKey, scope, n]);
  const today = nyToday();
  const choose = (fn) => (v) => { setLoading(true); setOpen(null); fn(v); };

  const d = res.d, s = d?.summary || null;
  const entries = [...(d?.entries || [])].sort((a, b) => String(b.closedAt || b.closeDate || "").localeCompare(String(a.closedAt || a.closeDate || "")));
  const sel = entries.find(e => e.id === pick) || null;
  // BY MONTH AND WEEK (30 Dec 2026, as the Trade Journal page lists them): weeks fold, so a long period stays short.
  const groups = groupTrades(entries, { q });
  const allWeeks = groups.flatMap(g => g.weeks.map(w => w.key));
  // Months fold too (30 Dec 2026): a month's key is "M:YYYY-MM". By default the newest month and its newest week are open.
  const allMonths = groups.map(g => `M:${g.month}`), allKeys = [...allMonths, ...allWeeks];
  const openSet = open || new Set(q ? allKeys : [...allMonths.slice(0, 1), ...allWeeks.slice(0, 1)]);
  const isOpen = (k) => openSet.has(k);
  const flip = (k) => setOpen(() => { const x = new Set(openSet); if (x.has(k)) x.delete(k); else x.add(k); return x; });
  const allOpen = allKeys.length > 0 && allKeys.every(isOpen);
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

        <select value={scope} onChange={e => choose(setScope)(e.target.value)} style={{ ...IN, width: "auto", marginTop: 0, marginLeft: "auto" }}>
          <option value="all">Own and copy</option><option value="own">Own only</option><option value="copy">Copy only</option>
        </select>
      </div>

      <div style={{ display: "flex", gap: "6px 16px", flexWrap: "wrap", alignItems: "center" }}>
        {!lockKind && <Multi label="Kind" options={KIND_LABEL} hide={noKinds} sel={noKinds.length && keyOf(kindSet) === keyOf(Object.keys(KIND_LABEL).filter(k => !noKinds.includes(k))) ? new Set() : kindSet}
          onChange={multi(x => setKindSet(x.size ? x : new Set(noKinds.length ? Object.keys(KIND_LABEL).filter(k => !noKinds.includes(k)) : [])))} />}
        <Multi label="Type" options={TYPE_LABEL} sel={types} onChange={multi(setTypes)} />
        <Multi label="Market" options={MARKET_LABEL} sel={markets} onChange={multi(setMarkets)} />
        <Multi label="Side" options={SIDE_LABEL} sel={sides} onChange={multi(setSides)} />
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
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 8 }}>
              <input id="j-search" value={q} onChange={e => { setQ(e.target.value); setOpen(null); }} placeholder="Search symbol, trader, lesson, tag" autoComplete="off" style={{ ...IN, marginTop: 0, flex: "1 1 200px", width: "auto" }} />
              {allKeys.length > 2 && <button id="j-expand" style={BTN} onClick={() => setOpen(allOpen ? new Set() : new Set(allKeys))}>{allOpen ? "Fold all" : "Expand all"}</button>}
            </div>
            <div style={{ overflowX: "auto" }}>
              <table style={{ borderCollapse: "collapse", width: "100%" }}>
                <thead><tr><th style={th}>Closed</th><th style={th}>Trade</th><th style={{ ...th, textAlign: "right" }}>P&amp;L, USD</th><th style={{ ...th, textAlign: "right" }}>R</th><th style={th}>Lesson</th></tr></thead>
                {groups.map(g => (
                  <tbody key={g.month}>
                    <tr onClick={() => flip(`M:${g.month}`)} style={{ cursor: "pointer" }} aria-expanded={isOpen(`M:${g.month}`)}><td colSpan={5} style={{ padding: "12px 8px 8px", background: C.inset, borderTop: "1px solid " + C.bdr }}>
                      <div style={{ display: "flex", alignItems: "baseline", gap: 10 }}>
                        <span style={{ display: "inline-block", width: 12, color: C.muted, transform: isOpen(`M:${g.month}`) ? "rotate(90deg)" : "none", transition: "transform .2s" }}>›</span>
                        <b style={{ fontSize: 13.5 }}>{monthName(g.month)}</b>
                        <span style={{ fontSize: 12, color: C.muted }}>{g.n} trade{g.n === 1 ? "" : "s"} · {pctOr(g.winRate)} won</span>
                        <b style={{ marginLeft: "auto", fontSize: 13.5, color: tone(g.net), fontVariantNumeric: "tabular-nums" }}>{usd(g.net)}</b>
                      </div>
                    </td></tr>
                    {isOpen(`M:${g.month}`) && g.weeks.map(w => (
                      <WeekRows key={w.key} w={w} open={isOpen(w.key)} onFlip={() => flip(w.key)} sel={sel} onPick={setPick} td={td} tdn={tdn} />
                    ))}
                  </tbody>
                ))}
              </table>
              {!entries.length && <div style={{ fontSize: 13, color: C.muted, padding: 8 }}>No closed trades in this period.</div>}
              {entries.length > 0 && !groups.length && <div style={{ fontSize: 13, color: C.muted, padding: 8 }}>No trade matches “{q}”.</div>}
            </div>
          </Card>
          <Card style={{ position: "sticky", top: "calc(var(--nav-h, 0px) + 12px)", maxHeight: "calc(100vh - var(--nav-h, 0px) - 24px)", overflowY: "auto", minWidth: 0 }}>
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

// BY RULE SET (30 Dec 2026, as the Trade Journal page shows it): each period runs from the day a rule
// set was adopted to the day before the next; per trade is compared with the period before. From the
// journal's own summary (lib/tradeJournal.js byRuleSet), so it follows the view's filters.
// RULE SETS ARE EDITED HERE (30 Dec 2026): dvcap keeps them (?book2=ruleset, the same store the Book
// connector's put_rule_set writes). Each marks the curve from its date and starts a period below.
async function postRuleSet(body) {
  const r = await fetch("/api/flex-sync?book2=ruleset", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => null);
  if (!j?.ok) throw new Error(j?.why || "the rule set was not saved");
  return j;
}
function RuleSetEditor({ ruleSets = [], onChanged }) {
  const blank = { id: null, date: nyToday(), name: "", note: "" };
  const [f, setF] = useState(blank);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const list = [...ruleSets].sort((a, b) => String(b.date).localeCompare(String(a.date)));
  const run = async (body, done) => {
    setBusy(true); setMsg(null);
    try { await postRuleSet(body); setMsg({ ok: true, text: done }); setF(blank); setConfirm(null); onChanged(); }
    catch (err) { setMsg({ ok: false, text: String(err.message || err) }); }
    setBusy(false);
  };
  return (
    <div style={{ display: "grid", gap: 10, marginTop: 12, paddingTop: 12, borderTop: "1px solid " + C.bdr }}>
      <div style={{ display: "grid", gap: 6 }}>
        {list.map(r => (
          <div key={r.id} style={{ display: "flex", gap: 10, alignItems: "flex-start", padding: "8px 10px", border: "1px solid " + C.bdr, borderRadius: 9, background: f.id === r.id ? alpha(C.blue, 0x10) : C.surf }}>
            <span style={{ fontSize: 12.5, fontWeight: 700, color: C.amber, minWidth: 82 }}>{r.date}</span>
            <span style={{ flex: 1, minWidth: 0 }}><b style={{ fontSize: 13 }}>{r.name}</b>{r.note && <div style={{ fontSize: 12.5, color: C.mid, whiteSpace: "pre-wrap" }}>{r.note}</div>}</span>
            <span style={{ display: "flex", gap: 4, flex: "none" }}>
              <button style={{ ...BTN, padding: "3px 8px" }} onClick={() => { setF({ id: r.id, date: r.date, name: r.name, note: r.note || "" }); setConfirm(null); setMsg(null); }}>Edit</button>
              {confirm === r.id
                ? <button style={{ ...BTN, padding: "3px 8px", color: C.red, borderColor: C.red }} disabled={busy} onClick={() => run({ id: r.id, delete: true }, "Deleted")}>Delete it</button>
                : <button style={{ ...BTN, padding: "3px 8px", color: C.red }} onClick={() => setConfirm(r.id)}>Delete</button>}
            </span>
          </div>
        ))}
        {!list.length && <div style={{ fontSize: 12.5, color: C.muted }}>No rule sets yet. Add one on the day you adopt it.</div>}
      </div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "flex-end" }}>
        <label style={{ ...LBL, flex: "0 1 150px" }}>Adopted<input id="rs-date" type="date" value={f.date} onChange={e => setF(x => ({ ...x, date: e.target.value }))} style={IN} /></label>
        <label style={{ ...LBL, flex: "1 1 200px" }}>Name<input id="rs-name" value={f.name} maxLength={80} onChange={e => setF(x => ({ ...x, name: e.target.value }))} placeholder="e.g. no averaging down" style={IN} /></label>
        <label style={{ ...LBL, flex: "1 1 100%" }}>What changed<textarea id="rs-note" value={f.note} maxLength={600} rows={2} onChange={e => setF(x => ({ ...x, note: e.target.value }))} style={{ ...IN, resize: "vertical" }} /></label>
        <button id="rs-save" style={{ ...BTN, background: C.text, color: C.surf }} disabled={busy || !f.date || !f.name.trim()}
          onClick={() => run({ ...(f.id ? { id: f.id } : {}), date: f.date, name: f.name.trim(), note: f.note.trim() }, f.id ? "Saved" : "Added")}>{busy ? "Saving…" : f.id ? "Save changes" : "Add rule set"}</button>
        {f.id && <button style={BTN} onClick={() => { setF(blank); setMsg(null); }}>Cancel</button>}
        {msg && <span style={{ fontSize: 12, fontWeight: 700, color: msg.ok ? C.green : C.red }}>{msg.text}</span>}
      </div>
    </div>
  );
}

function RuleSetTable({ rows, ruleSets = [], onChanged = () => {} }) {
  const [manage, setManage] = useState(false);
  const th = { ...LBL, textAlign: "right", padding: "4px 10px 4px 0", whiteSpace: "nowrap" };
  const td = { textAlign: "right", fontSize: 12.5, padding: "7px 10px 7px 0", fontVariantNumeric: "tabular-nums", borderTop: "1px solid " + C.bdr, whiteSpace: "nowrap" };
  const day = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
  return (
    <Card>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
        <SLabel>By rule set · each period runs from the day a set was adopted</SLabel>
        <button id="rs-manage" style={BTN} onClick={() => setManage(x => !x)}>{manage ? "Done" : "Edit rule sets"}</button>
      </div>
      {rows?.length > 0 && <div style={{ overflowX: "auto" }}>
        <table style={{ borderCollapse: "collapse", width: "100%" }}>
          <thead><tr><th style={{ ...th, textAlign: "left" }}>Period</th><th style={th}>Trades</th><th style={th}>Won</th><th style={th}>Per trade</th><th style={th}>Per day</th><th style={th}>Net</th></tr></thead>
          <tbody>{[...rows].reverse().map(r => (
            <tr key={`${r.from}-${r.name}`}>
              <td style={{ ...td, textAlign: "left", whiteSpace: "normal" }}>
                <div style={{ display: "flex", alignItems: "baseline", gap: 7 }}>
                  {r.n != null && <span style={{ display: "inline-grid", placeItems: "center", minWidth: 18, height: 18, padding: "0 5px", borderRadius: 9, background: C.aBg, border: "1px solid " + C.aBdr, color: C.amber, fontSize: 10.5, fontWeight: 800 }}>{r.n}</span>}
                  <b>{r.name}</b>
                </div>
                <div style={{ fontSize: 11.5, color: C.muted, marginTop: 2 }}>{day(r.from)} – {r.open ? "now" : day(r.to)}</div>
              </td>
              <td style={td}>{r.trades}</td>
              <td style={td}>{pctOr(r.winRate)}</td>
              <td style={{ ...td, color: tone(r.perTrade) }}>{usd(r.perTrade)}{r.perTradeChange != null && <span style={{ fontSize: 11.5, marginLeft: 6, color: tone(r.perTradeChange) }}>{r.perTradeChange >= 0 ? "▲" : "▼"} {usd(Math.abs(r.perTradeChange)).replace("+", "")}</span>}</td>
              <td style={{ ...td, color: tone(r.perDay) }}>{usd(r.perDay)}</td>
              <td style={{ ...td, color: tone(r.net), fontWeight: 700 }}>{usd(r.net)}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>}
      {rows?.length > 0 && <div style={{ fontSize: 11.5, color: C.muted, marginTop: 6 }}>▲▼ per trade against the period before</div>}
      {manage && <RuleSetEditor ruleSets={ruleSets} onChanged={onChanged} />}
    </Card>
  );
}

// THE EQUITY CURVE, as the Trade Journal page draws it (lib/dayTradeView.js equitySeries): own,
// all, the smoothed median, every trade at the median, rule sets marked where they were adopted,
// faint month edges, and each day's result in bars below. Lines switch on and off from the legend.
const LINES = [
  ["own", "Own (copy trades left out)", C.blue, undefined, 2.4],
  ["med", "Own, smoothed median", C.lineMed, "8 5", 2.2],
  ["mtr", "Own, every trade at median", C.lineMtr, "1 6", 2.8],
  ["all", "All trades", C.muted, undefined, 1.6],
];
const LINE_HELP = {
  med: "Own P&L smoothed with a rolling median of trading days, then lightly averaged: the trend without one-day spikes and drops. The last few days are provisional.",
  mtr: "Your own trades re-run as if every one had earned your median own trade. Flat or falling while the solid line climbs means the result rests on a few outsized winners.",
};
// A rule marker's label: centred on its line, but anchored left of it near the right edge and right of
// it near the left edge, so a long name is not cut off (30 Dec 2026). Two rows alternate.
const ruleLabel = (r, k, frac) => function RuleLabel({ viewBox }) {
  if (!viewBox) return null;
  const anchor = frac > 0.8 ? "end" : frac < 0.12 ? "start" : "middle";
  return <text x={viewBox.x + (anchor === "end" ? -4 : anchor === "start" ? 4 : 0)} y={viewBox.y - 6 - (k % 2 ? 14 : 0)} textAnchor={anchor} fill={C.amber} fontSize={10} fontWeight={700}>{`${r.n} · ${r.name}`.slice(0, 52)}</text>;
};
const readHidden = () => { try { const a = JSON.parse(localStorage.getItem("dvcap:day:hide") || "[]"); return new Set(Array.isArray(a) ? a : []); } catch { return new Set(); } };
const shortDay = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

function EquityTip({ active, payload, fmt, hidden }) {
  if (!active || !payload?.length) return null;
  const p = payload[0].payload, row = (k, l, val) => (hidden.has(k) || val == null ? null : <div key={k} style={{ display: "flex", justifyContent: "space-between", gap: 14 }}><span style={{ color: C.mid }}>{l}</span><b style={{ color: tone(val) }}>{fmt(val)}</b></div>);
  return (
    <div style={{ background: C.surf, border: "1px solid " + C.bdr, borderRadius: 10, padding: "8px 10px", fontSize: 12, minWidth: 180 }}>
      <div style={{ fontWeight: 800, marginBottom: 4 }}>{shortDay(p.date)} {p.date.slice(0, 4)}</div>
      {row("own", "Own, cumulative", p.own)}{row("med", "Own, smoothed", p.med)}{row("mtr", "At median trade", p.mtr)}{row("all", "All, cumulative", p.all)}
      {p.day != null && <div style={{ display: "flex", justifyContent: "space-between", gap: 14 }}><span style={{ color: C.mid }}>That day</span><b style={{ color: tone(p.day) }}>{fmt(p.day)}</b></div>}
      <div style={{ marginTop: 5, paddingTop: 5, borderTop: "1px solid " + C.bdr, color: C.muted, fontSize: 11.5, maxWidth: 240 }}>{p.trades} trade{p.trades === 1 ? "" : "s"}{p.names.length ? ` · ${p.names.join(", ")}` : ""}{p.copy ? " · includes copy" : ""}</div>
    </div>
  );
}

function EquityCard({ entries, ruleSets, sleeves, has, unit, setUnit }) {
  const [hidden, setHidden] = useState(readHidden);
  const u = has ? unit : "usd";
  const q = useMemo(() => equitySeries(entries, { from: RECORD_START, today: nyToday(), sleeves, unit: u, ruleSets }), [entries, sleeves, u, ruleSets]);
  const [uLabel, , , uTick, uFmt] = UNITS[u];
  const toggle = (k) => setHidden(h => { const n = new Set(h); if (n.has(k)) n.delete(k); else n.add(k); try { localStorage.setItem("dvcap:day:hide", JSON.stringify([...n])); } catch { /* private window */ } return n; });
  const lines = LINES.filter(([k]) => !(k === "med" && !q.medWindow) && !(k === "mtr" && q.medTrade == null) && !(k === "all" && !q.hasCopy));
  const last = q.pts.at(-1)?.date;
  const upill = (on) => ({ fontSize: 11.5, fontWeight: 700, padding: "3px 9px", borderRadius: 999, cursor: "pointer", border: "1.5px solid " + C.bdr, background: on ? C.text : "transparent", color: on ? C.surf : C.text });
  const lg = (on) => ({ border: 0, background: "transparent", padding: "2px 6px", borderRadius: 6, cursor: "pointer", color: C.mid, fontSize: 12, display: "inline-flex", alignItems: "center", gap: 6, opacity: on ? 1 : 0.4, textDecoration: on ? "none" : "line-through" });
  return (
    <Card>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
        <SLabel>Equity curve · day trades, {uLabel}</SLabel>
        {has && <span style={{ display: "flex", gap: 4 }}>{Object.entries(UNITS).map(([k, [l]]) => <button key={k} id={`day-unit-${k}`} style={upill(unit === k)} onClick={() => setUnit(k)}>{k === "pct" ? "%" : l}</button>)}</span>}
      </div>
      <div role="group" aria-label="Lines shown" style={{ display: "flex", gap: 4, flexWrap: "wrap", alignItems: "center", margin: "2px 0 6px" }}>
        {lines.map(([k, l, col, dash]) => (
          <button key={k} type="button" aria-pressed={!hidden.has(k)} title={LINE_HELP[k] || "Show or hide"} onClick={() => toggle(k)} style={lg(!hidden.has(k))}>
            <svg width="16" height="4" aria-hidden="true"><line x1="0" x2="16" y1="2" y2="2" stroke={col} strokeWidth="3" strokeDasharray={dash ? (k === "mtr" ? "1 4" : "5 3") : undefined} strokeLinecap="round" /></svg>
            {k === "med" ? `${l} (${q.medWindow}-day)` : k === "mtr" ? `${l} (${uFmt(q.medTrade)})` : l}
          </button>
        ))}
        {q.rules.length > 0 && <span style={{ fontSize: 12, color: C.mid, display: "inline-flex", alignItems: "center", gap: 6, padding: "2px 6px" }}><svg width="16" height="4" aria-hidden="true"><line x1="0" x2="16" y1="2" y2="2" stroke={C.amber} strokeWidth="2" strokeDasharray="3 3" /></svg>Rule set adopted</span>}
      </div>
      <div style={{ height: 260 }}>
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={q.pts} syncId="day-eq" margin={{ left: 0, right: 12, top: q.rules.length ? 34 : 8, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke={C.bdr} vertical={false} />
            {q.rules.map((r, k) => k % 2 === 0 ? <ReferenceArea key={`b${r.n}`} x1={r.at} x2={q.rules[k + 1]?.at || last} fill={C.inset} fillOpacity={0.55} ifOverflow="extendDomain" /> : null)}
            {q.months.map(d => <ReferenceLine key={`m${d}`} x={d} stroke={C.muted} strokeOpacity={0.25} />)}
            <XAxis dataKey="date" tick={{ fontSize: 10, fill: C.lbl }} minTickGap={40} tickFormatter={shortDay} />
            <YAxis tick={{ fontSize: 10, fill: C.lbl }} width={56} tickFormatter={uTick} />
            <ReferenceLine y={0} stroke={C.bdrMd} />
            {q.rules.map((r, k) => <ReferenceLine key={`r${r.n}`} x={r.at} stroke={C.amber} strokeDasharray="3 4"
              label={ruleLabel(r, k, q.pts.findIndex(p => p.date === r.at) / Math.max(1, q.pts.length - 1))} />)}
            <Tooltip content={<EquityTip fmt={uFmt} hidden={hidden} />} />
            {lines.filter(([k]) => !hidden.has(k)).map(([k, , col, dash, w]) => <Line key={k} type="monotone" dataKey={k} stroke={col} strokeWidth={w} strokeDasharray={dash} strokeLinecap="round" dot={false} isAnimationActive={false} connectNulls />)}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <div style={{ height: 70, marginTop: 4 }}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={q.pts} syncId="day-eq" margin={{ left: 0, right: 12, top: 0, bottom: 0 }}>
            <XAxis dataKey="date" hide />
            <YAxis tick={{ fontSize: 10, fill: C.lbl }} width={56} tickFormatter={uTick} tickCount={3} />
            <ReferenceLine y={0} stroke={C.bdrMd} />
            {q.rules.map(r => <ReferenceLine key={`rb${r.n}`} x={r.at} stroke={C.amber} strokeDasharray="3 4" />)}
            <Tooltip content={<EquityTip fmt={uFmt} hidden={hidden} />} />
            <Bar dataKey="day" isAnimationActive={false} radius={[2, 2, 2, 2]}>{q.pts.map(p => <Cell key={p.date} fill={(p.day ?? 0) >= 0 ? C.green : C.red} />)}</Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
      <div style={{ fontSize: 11.5, color: C.muted, marginTop: 4 }}>Bars: each day&apos;s own result. Rule sets are day trading&apos;s: edit them in the By rule set card below.</div>
    </Card>
  );
}

function DayTradePanel() {
  const [res, setRes] = useState({ d: null, err: null });
  const [reload, setReload] = useState(0);   // bumps after a rule set is saved
  const [sleeves, setSleeves] = useState(null);
  const [unit, setUnit] = useState("usd");
  useEffect(() => {
    let off = false;
    fetchJournal({ range: [RECORD_START, nyToday()], kind: "day", scope: "all" }).then(r => { if (!off) setRes(r); });
    if (!reload) fetchSleeve().then(x => { if (!off) setSleeves(x || []); });
    return () => { off = true; };
  }, [reload]);
  const v = useMemo(() => (res.d && sleeves ? dayTradeView(res.d.entries || [], { from: RECORD_START, today: nyToday(), sleeves }) : null), [res.d, sleeves]);
  const title = `Day trading · since ${RECORD_LABEL}`;
  if (res.err) return <Card><SLabel>{title}</SLabel><div style={{ fontSize: 13, color: C.amber }}>{res.err}</div></Card>;
  if (!v) return <Card><SLabel>{title}</SLabel><div style={{ fontSize: 13, color: C.muted }}>Loading the day trades…</div></Card>;
  const t = v.total, m = v.month, dd = v.drawdown, sn = v.sleeveNow, has = v.hasSleeves;
  const th = { ...LBL, textAlign: "right", padding: "4px 10px 4px 0", whiteSpace: "nowrap" };
  const td = { textAlign: "right", fontSize: 12.5, padding: "5px 10px 5px 0", fontVariantNumeric: "tabular-nums", borderTop: "1px solid " + C.bdr, whiteSpace: "nowrap" };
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
      {v.curve.length > 1 && <EquityCard entries={res.d.entries || []} ruleSets={res.d.ruleSets || []} sleeves={sleeves || []} has={has} unit={unit} setUnit={setUnit} />}
      <RuleSetTable rows={res.d.summary?.byRuleSet} ruleSets={res.d.ruleSets} onChanged={() => setReload(x => x + 1)} />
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

// THREE BOOKS (30 Dec 2026, Stu): the Position Book (the account less its day trades), the Day Book
// (day trading on its own sleeve) and the whole account as the reference.
const VIEWS = [["position", "Position Book"], ["day", "Day Book"], ["account", "Whole account"]];
const JOURNAL_TITLE = { position: "Every closed position trade · swings, holds, hedges, family", day: "Every closed day trade · dvcap's journal", account: "Every closed trade · dvcap's journal, the record" };
export function ResultsView() {
  const [view, setView] = useState(() => { try { const v = localStorage.getItem("dvcap:results:view"); return VIEWS.some(([k]) => k === v) ? v : "position"; } catch { return "position"; } });
  const pick = (k) => { setView(k); try { localStorage.setItem("dvcap:results:view", k); } catch { /* private window */ } };
  const pill = (on) => ({ fontSize: 13, fontWeight: 800, padding: "7px 14px", borderRadius: 999, cursor: "pointer", border: "1.5px solid " + C.bdr, background: on ? C.text : "transparent", color: on ? C.surf : C.text });
  return (
    <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 16 }}>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        {VIEWS.map(([k, l]) => <button key={k} id={`results-${k}`} style={pill(view === k)} onClick={() => pick(k)}>{l}</button>)}
      </div>
      {view === "day" ? <DayTradePanel /> : <PerformancePanel key={view} book={view} />}
      <div>
        <SLabel style={{ marginBottom: 6 }}>{JOURNAL_TITLE[view]}</SLabel>
        <JournalPanel key={view} lockKind={view === "day" ? "day" : null} noKinds={view === "position" ? ["day"] : []} />
      </div>
    </div>
  );
}
