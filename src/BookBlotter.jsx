// src/BookBlotter.jsx — the Book page's blotter, preview (revamp Phase 2, 19 Dec 2026).
// One table of positions from Book v2 (lib/bookEngine.js: IBKR's quantities and close marks), the
// short list of what needs Stu, and a drawer per position. Edits (group, ungroup, keep a grouping)
// post to /api/flex-sync?book2=edit (lib/bookEdits.js); quantities are never edited. Private: the
// console's signed-in session.
import { useEffect, useMemo, useState } from "react";
import { C, alpha } from "./theme.js";
import { Card, SLabel } from "./ui.jsx";

const LBL = { fontSize: 10.5, fontWeight: 800, color: C.lbl, textTransform: "uppercase", letterSpacing: 0.4 };
const num = (x, d = 2) => (x == null || !Number.isFinite(x) ? "—" : x.toLocaleString("en-US", { maximumFractionDigits: d }));
const money = (x) => (x == null ? "—" : `${x < 0 ? "−" : "+"}${Math.abs(Math.round(x)).toLocaleString("en-US")}`);
const pct = (x) => (x == null ? "—" : `${x < 0 ? "−" : "+"}${Math.abs(x).toFixed(1)}%`);
const toneColor = (t) => (t === "alert" ? C.red : t === "warn" ? C.amber : C.mid);
const GROUP_BY = [["group", "Type"], ["pair", "Pair"], ["symbol", "Underlying"], ["expiry", "Expiry"]];
const sumLine = (o) => Object.entries(o || {}).map(([c, v]) => `${money(v)} ${c}`).join(" · ") || "—";

const BTN = { fontSize: 12, fontWeight: 700, padding: "4px 10px", borderRadius: 8, cursor: "pointer", border: "1.5px solid " + C.bdr, background: "transparent", color: C.text };
async function postEdit(edit) {
  const r = await fetch("/api/flex-sync?book2=edit", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify(edit) });
  const j = await r.json().catch(() => null);
  if (!j?.ok) throw new Error(j?.why || "the edit was not saved");
  return j;
}

function Inbox({ items, onPick, onEdit, busy }) {
  return (
    <Card>
      <SLabel>Needs you · {items.length}</SLabel>
      {!items.length && <div style={{ color: C.muted, fontSize: 13 }}>Nothing waiting.</div>}
      {items.map((i, n) => (
        <div key={n} style={{ display: "grid", gridTemplateColumns: "auto minmax(0,1fr)", gap: 10, padding: "7px 0", borderTop: n ? "1px solid " + C.bdr : "none", alignItems: "start", cursor: i.id ? "pointer" : "default" }}
          onClick={() => i.id && onPick(i.id)}>
          <span style={{ fontSize: 11.5, fontWeight: 800, padding: "1px 7px", borderRadius: 6, color: toneColor(i.tone), background: alpha(toneColor(i.tone), 0x18), whiteSpace: "nowrap" }}>{i.tag}</span>
          <span style={{ fontSize: 13, color: C.text }}>{i.text}
            {i.suggest && <div style={{ marginTop: 5 }}><button disabled={busy} style={BTN} onClick={(e) => { e.stopPropagation(); onEdit(i.suggest.edit); }}>{i.suggest.label}</button></div>}
          </span>
        </div>
      ))}
    </Card>
  );
}

// Stu's notes on a position, saved as one edit (lib/bookEdits.js op note). A contract not noted
// yet is named by its IBKR contract id, so the note finds it at the next build.
// What a position is FOR: the Discord portfolio card sections the book by it.
const TAG_OPTIONS = [["position", "Position"], ["swing", "Swing"], ["hedge", "Hedge"], ["intraday", "Intraday"]];

function NoteForm({ row, sleeves, onEdit, busy, onDone }) {
  const [f, setF] = useState({ thesis: row.thesis || "", tags: (row.tags || []).join(", "), sleeve: row.sleeve || "", hardDate: row.hardDate || "", tag: row.tag || "" });
  const set = (k) => (e) => setF(x => ({ ...x, [k]: e.target.value }));
  const input = { width: "100%", boxSizing: "border-box", fontSize: 13, padding: "5px 8px", borderRadius: 7, border: "1.5px solid " + C.bdr, background: C.surf, color: C.text };
  const save = async () => {
    const fields = { thesis: f.thesis.trim(), tags: f.tags.split(",").map(t => t.trim()).filter(Boolean), sleeve: f.sleeve, hardDate: f.hardDate, tag: f.tag };
    const conid = row.contracts?.length === 1 ? row.contracts[0].conid : undefined;
    if (await onEdit({ op: "note", id: row.id, ...(conid ? { conid } : {}), fields })) onDone();
  };
  return (
    <div style={{ display: "grid", gap: 6, marginTop: 6 }}>
      <label style={LBL}>Thesis<textarea id="note-thesis" rows={3} value={f.thesis} onChange={set("thesis")} style={{ ...input, resize: "vertical", marginTop: 3, textTransform: "none", fontWeight: 400, letterSpacing: 0 }} /></label>
      <label style={LBL}>Tags (comma-separated)<input id="note-tags" value={f.tags} onChange={set("tags")} style={{ ...input, marginTop: 3, textTransform: "none", fontWeight: 400, letterSpacing: 0 }} /></label>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 8 }}>
        <label style={LBL}>Card section<select id="note-tag" value={f.tag} onChange={set("tag")} style={{ ...input, marginTop: 3, textTransform: "none", fontWeight: 400, letterSpacing: 0 }}>
          <option value="">Untagged</option>{TAG_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select></label>
        <label style={LBL}>Sleeve<select id="note-sleeve" value={f.sleeve} onChange={set("sleeve")} style={{ ...input, marginTop: 3, textTransform: "none", fontWeight: 400, letterSpacing: 0 }}>
          <option value="">By type</option>{(sleeves || []).map(x => <option key={x.id} value={x.id}>{x.label}</option>)}
        </select></label>
        <label style={LBL}>Hard date<input id="note-hard" type="date" value={f.hardDate} onChange={set("hardDate")} style={{ ...input, marginTop: 3, textTransform: "none", fontWeight: 400, letterSpacing: 0 }} /></label>
      </div>
      <div style={{ display: "flex", gap: 6 }}>
        <button id="note-save" disabled={busy} style={{ ...BTN, background: C.text, color: C.surf, borderColor: C.text }} onClick={save}>Save notes</button>
        <button disabled={busy} style={BTN} onClick={onDone}>Cancel</button>
      </div>
    </div>
  );
}

// A relative-value pair (lib/bookEdits.js op pair): the legs stay their own rows; this shows them
// side by side with their P&L and net value added up, the pair's thesis, and links or unlinks.
function PairBox({ row, rows, pairs, onEdit, busy }) {
  const [open, setOpen] = useState(false);
  const [other, setOther] = useState("");
  const [name, setName] = useState("");
  const [thesis, setThesis] = useState(null);
  const input = { fontSize: 13, padding: "5px 8px", borderRadius: 7, border: "1.5px solid " + C.bdr, background: C.surf, color: C.text };
  const p = row.pair ? (pairs || []).find(x => x.id === row.pair.id) : null;
  if (p) return (
    <div style={{ borderTop: "1px solid " + C.bdr, marginTop: 10, paddingTop: 8, fontSize: 13 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <div style={LBL}>Pair · {p.name}</div>
        <button id="pair-unpair" disabled={busy} style={BTN} onClick={() => window.confirm(`Unlink ${p.name}? Both rows stay as they are.`) && onEdit({ op: "unpair", id: p.id })}>Unpair</button>
      </div>
      {p.members.map(m => <div key={m.id} style={{ color: m.id === row.id ? C.text : C.mid }}>{m.label}{m.side === "short" ? " · short" : ""} {num(m.qty, 4)} · {money(m.pnl)} {m.currency}</div>)}
      <div style={{ display: "grid", gridTemplateColumns: "6.5em minmax(0,1fr)", columnGap: 10, rowGap: 3, marginTop: 4 }}>
        <div style={LBL}>P&amp;L</div><div style={{ color: C.text, fontWeight: 700 }}>{sumLine(p.pnl)}</div>
        <div style={LBL}>Net value</div><div style={{ color: C.text }}>{sumLine(p.value)}</div>
        <div style={LBL}>Thesis</div>
        {thesis == null
          ? <div style={{ color: p.thesis ? C.text : C.muted }}>{p.thesis || "none yet"} <button disabled={busy} style={{ ...BTN, marginLeft: 6 }} onClick={() => setThesis(p.thesis || "")}>Edit</button></div>
          : <div><textarea id="pair-thesis" rows={2} value={thesis} onChange={e => setThesis(e.target.value)} style={{ ...input, width: "100%", boxSizing: "border-box" }} />
              <button disabled={busy} style={{ ...BTN, background: C.text, color: C.surf, borderColor: C.text }} onClick={async () => { if (await onEdit({ op: "note", id: p.id, fields: { thesis: thesis.trim() } })) setThesis(null); }}>Save</button>
              <button disabled={busy} style={{ ...BTN, marginLeft: 6 }} onClick={() => setThesis(null)}>Cancel</button></div>}
      </div>
    </div>
  );
  const choices = (rows || []).filter(r => r.id !== row.id && !r.pair);
  return (
    <div style={{ borderTop: "1px solid " + C.bdr, marginTop: 10, paddingTop: 8 }}>
      {!open ? <button id="pair-with" disabled={busy || !choices.length} style={BTN} onClick={() => setOpen(true)}>Pair with…</button> : (
        <div style={{ display: "grid", gap: 6 }}>
          <div style={LBL}>Pair {row.label} with</div>
          <select id="pair-other" value={other} onChange={e => setOther(e.target.value)} style={input}>
            <option value="">Choose a position</option>
            {choices.map(r => <option key={r.id} value={r.id}>{r.label}{r.side === "short" ? " · short" : ""}</option>)}
          </select>
          <input id="pair-name" placeholder={`Name, e.g. ${row.symbol}/…`} value={name} onChange={e => setName(e.target.value)} style={input} />
          <div style={{ display: "flex", gap: 6 }}>
            <button id="pair-save" disabled={busy || !other} style={{ ...BTN, background: C.text, color: C.surf, borderColor: C.text }}
              onClick={async () => { if (await onEdit({ op: "pair", ids: [row.id, other], name: name.trim() || undefined })) setOpen(false); }}>Pair</button>
            <button disabled={busy} style={BTN} onClick={() => setOpen(false)}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
}

function Drawer({ row, allRows, pairs, sleeves, onEdit, busy }) {
  // Keyed by row id where it is used, so picking another position closes the editor.
  const [editing, setEditing] = useState(false);
  if (!row) return null;
  const ed = row.edits || {};
  const sleeveLabel = (sleeves || []).find(x => x.id === row.sleeve)?.label;
  const rows = [
    ["Side", `${row.side} ${num(row.qty, 4)}`],
    ["Entry", `${num(row.avg, 4)} ${row.currency} · IBKR average cost`],
    ["Mark", `${num(row.mark, 4)} · IBKR close ${row.markAsOf || ""}`],
    ["P&L", `${money(row.pnl)} ${row.currency} (${pct(row.pnlPct)})`],
    ["Opened", row.opened || "—"],
    ["Hard date", row.hardDate || "—"],
    ["Source", row.origin === "auto" ? "grouped from one IBKR order" : row.origin === "new" ? "new at IBKR" : "carried from the old book"],
  ];
  return (
    <Card>
      <div style={{ fontSize: 17, fontWeight: 800, color: C.text, marginBottom: 8 }}>{row.label}</div>
      <div style={{ display: "grid", gridTemplateColumns: "6.5em minmax(0,1fr)", columnGap: 10, rowGap: 4, fontSize: 13 }}>
        {rows.map(([k, v]) => [<div key={k} style={LBL}>{k}</div>, <div key={k + "v"} style={{ color: C.text }}>{v}</div>])}
      </div>
      {row.legs.length > 0 && (
        <div style={{ borderTop: "1px solid " + C.bdr, marginTop: 10, paddingTop: 8 }}>
          <div style={LBL}>Legs</div>
          {row.legs.map((l, i) => <div key={i} style={{ fontSize: 13, color: C.mid }}>{l.side} {l.ratio}× {l.expiry} {l.strike}{l.right}</div>)}
        </div>
      )}
      <div style={{ borderTop: "1px solid " + C.bdr, marginTop: 10, paddingTop: 8 }}>
        <div style={LBL}>Rules · {row.rules.total}</div>
        {!row.rules.total && <div style={{ fontSize: 13, color: C.muted }}>None on the Position Desk.</div>}
        {row.rules.list.map(r => {
          const tone = r.state === "hit" ? C.red : r.state === "due" || r.state === "near" ? C.amber : r.state === "ok" ? C.green : C.muted;
          return (
            <div key={r.id} style={{ display: "grid", gridTemplateColumns: "4.5em minmax(0,1fr)", columnGap: 8, fontSize: 13, marginTop: 4 }}>
              <div style={{ ...LBL, color: tone, paddingTop: 2 }}>{r.state || "not checked"}</div>
              <div style={{ minWidth: 0 }}>
                <span style={{ color: r.source === "draft" ? C.muted : C.text }}>{r.kind ? <b style={{ textTransform: "uppercase", fontSize: 11, color: C.lbl, marginRight: 6 }}>{r.kind}</b> : null}{r.text || r.id}</span>
                {r.source === "draft" && <span style={{ fontSize: 11, color: C.muted }}> · draft</span>}
                {r.note && <div style={{ fontSize: 12, color: tone === C.muted ? C.muted : C.mid }}>{r.note}</div>}
              </div>
            </div>
          );
        })}
        {row.rules.total > 0 && <div style={{ fontSize: 11.5, color: C.muted, marginTop: 6 }}>Written on the Position Desk · judged by dvcap at 16:20 New York</div>}
      </div>
      <div style={{ borderTop: "1px solid " + C.bdr, marginTop: 10, paddingTop: 8, fontSize: 13, color: C.mid }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div style={LBL}>Notes</div>
          {!editing && <button id="note-edit" disabled={busy} style={BTN} onClick={() => setEditing(true)}>Edit</button>}
        </div>
        {editing ? <NoteForm row={row} sleeves={sleeves} onEdit={onEdit} busy={busy} onDone={() => setEditing(false)} /> : (
          <div style={{ display: "grid", gridTemplateColumns: "6.5em minmax(0,1fr)", columnGap: 10, rowGap: 3, marginTop: 4 }}>
            <div style={LBL}>Thesis</div><div style={{ color: row.thesis ? C.text : C.muted }}>{row.thesis || "none yet"}</div>
            <div style={LBL}>Tags</div><div style={{ color: row.tags?.length ? C.text : C.muted }}>{row.tags?.length ? row.tags.join(", ") : "none"}</div>
            <div style={LBL}>Card</div><div style={{ color: row.tag ? C.text : C.muted }}>{TAG_OPTIONS.find(([v]) => v === row.tag)?.[1] || "untagged"}</div>
            <div style={LBL}>Sleeve</div><div style={{ color: sleeveLabel ? C.text : C.muted }}>{sleeveLabel || "by type"}</div>
          </div>
        )}
      </div>
      {/* The plan staged for it (matched by contract) and its last closed trades from the journal. */}
      <div style={{ borderTop: "1px solid " + C.bdr, marginTop: 10, paddingTop: 8, fontSize: 13 }}>
        <div style={LBL}>Plan</div>
        {!row.plan ? <div style={{ color: C.muted }}>No staged plan matches it.</div> : (
          <div style={{ display: "grid", gridTemplateColumns: "6.5em minmax(0,1fr)", columnGap: 10, rowGap: 3, marginTop: 4 }}>
            <div style={LBL}>State</div><div style={{ color: C.text }}>{row.plan.state}{row.plan.source ? ` · ${row.plan.source}` : ""}</div>
            {row.plan.thesis && [<div key="t" style={LBL}>Thesis</div>, <div key="tv" style={{ color: C.text }}>{row.plan.thesis}</div>]}
            {row.plan.stop != null && [<div key="s" style={LBL}>Stop</div>, <div key="sv" style={{ color: C.text }}>{num(row.plan.stop, 4)}</div>]}
            {row.plan.tp != null && [<div key="p" style={LBL}>Target</div>, <div key="pv" style={{ color: C.text }}>{num(row.plan.tp, 4)}</div>]}
            {row.plan.wrongIf != null && [<div key="w" style={LBL}>Wrong if</div>, <div key="wv" style={{ color: C.text }}>{typeof row.plan.wrongIf === "object" ? (row.plan.wrongIf.text || `${row.plan.wrongIf.symbol || ""} ${row.plan.wrongIf.level ?? ""}`) : num(row.plan.wrongIf, 4)}</div>]}
            {row.plan.timeStop && [<div key="d" style={LBL}>Time stop</div>, <div key="dv" style={{ color: C.text }}>{row.plan.timeStop}</div>]}
          </div>
        )}
      </div>
      <div style={{ borderTop: "1px solid " + C.bdr, marginTop: 10, paddingTop: 8, fontSize: 13 }}>
        <div style={LBL}>Journal · last 90 days</div>
        {!row.journal?.length ? <div style={{ color: C.muted }}>No closed trades in {row.symbol}.</div>
          : row.journal.map((j, i) => <div key={i} style={{ color: C.mid }}>{j.closedAt} · {j.kind || "trade"} · {j.label} · <span style={{ color: j.pnl == null ? C.muted : j.pnl >= 0 ? C.green : C.red }}>{money(j.pnl)} USD</span>{j.r != null ? ` · ${j.r >= 0 ? "+" : "−"}${Math.abs(j.r).toFixed(1)}R` : ""}</div>)}
      </div>
      <PairBox row={row} rows={allRows} pairs={pairs} onEdit={onEdit} busy={busy} />
      {(ed.confirm || ed.ungroup) && (
        <div style={{ borderTop: "1px solid " + C.bdr, marginTop: 10, paddingTop: 8, display: "flex", gap: 6, flexWrap: "wrap" }}>
          {ed.confirm && <button disabled={busy} style={BTN} onClick={() => onEdit(ed.confirm)}>Keep this grouping</button>}
          {ed.ungroup && <button disabled={busy} style={BTN} onClick={() => window.confirm(`Split ${row.label} into its legs? Its notes are kept for a regroup.`) && onEdit(ed.ungroup)}>Ungroup</button>}
        </div>
      )}
    </Card>
  );
}

export function BookBlotter() {
  const [d, setD] = useState(null);
  const [err, setErr] = useState(null);
  const [by, setBy] = useState("group");
  const [pick, setPick] = useState(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState(null);
  const load = () => fetch("/api/flex-sync?book2=1", { credentials: "include" }).then(r => r.json())
    .then(j => (j && "ok" in j ? setD(j) : setErr(j?.why || j?.error || "no answer")))
    .catch(e => setErr(String(e.message || e)));
  useEffect(() => { load(); }, []);
  const onEdit = async (edit) => {
    setBusy(true); setNote(null);
    let ok = false;
    try {
      const j = await postEdit(edit);
      setNote({ ok: true, text: j.rebuilt ? `Saved: ${(j.rows || []).map(r => r.id).join(", ") || edit.op}` : "Saved: the rows update at the next IBKR sync" });
      if (j.rows?.[0]?.id) setPick(j.rows[0].id);
      await load();
      ok = true;
    } catch (e) { setNote({ ok: false, text: String(e.message || e) }); }
    setBusy(false);
    return ok;
  };
  const grouped = useMemo(() => {
    const m = new Map();
    for (const r of d?.rows || []) {
      const k = (by === "expiry" ? r.expiry || "No expiry" : by === "pair" ? r.pair?.name || "Not paired" : r[by]) || "Other";
      m.set(k, [...(m.get(k) || []), r]);
    }
    return [...m.entries()].sort(([a], [b]) => String(a).localeCompare(String(b)));
  }, [d, by]);
  const title = "Blotter";
  if (err) return <Card><SLabel>{title}</SLabel><div style={{ color: C.amber, fontWeight: 700, fontSize: 12.5 }}>Could not load: {err}</div></Card>;
  if (!d) return <Card><SLabel>{title}</SLabel><div style={{ color: C.muted, fontSize: 12.5 }}>Loading…</div></Card>;
  if (!d.ok) return <Card><SLabel>{title}</SLabel><div style={{ color: C.mid, fontSize: 12.5 }}>{d.why}</div></Card>;
  const row = (d.rows || []).find(r => r.id === pick) || d.rows[0] || null;
  const th = { ...LBL, textAlign: "left", padding: "4px 8px", whiteSpace: "nowrap" };
  const td = { padding: "6px 8px", fontSize: 13, color: C.text, borderTop: "1px solid " + C.bdr, whiteSpace: "nowrap" };
  const tdn = { ...td, textAlign: "right", fontVariantNumeric: "tabular-nums" };
  return (
    <div style={{ display: "grid", gap: 14 }}>
      <Card>
        <SLabel>{title}</SLabel>
        <div style={{ display: "grid", gridTemplateColumns: "auto minmax(0,1fr)", columnGap: 12, rowGap: 3, fontSize: 12.5 }}>
          <div style={LBL}>Positions</div><div style={{ color: C.mid }}>{d.counts.rows} from IBKR's statement of {d.asOf}</div>
          <div style={LBL}>Marks</div><div style={{ color: C.mid }}>IBKR close of {d.asOf}; live marks come with the switch-over</div>
          <div style={LBL}>vs IBKR live</div><div style={{ color: d.live?.ok ? C.green : C.amber }}>{d.live ? (d.live.ok ? "in step" : "differs: see Needs you") : "no live snapshot yet"}{d.live?.cashEquivalents?.length ? ` · ${d.live.cashEquivalents.join(", ")} in cash` : ""}</div>
          <div style={LBL}>Book of record</div><div style={{ color: C.mid }}>{d.bookLive ? "this book: open positions from IBKR each sync" : "the Console, until the switch-over"}</div>
        </div>
      </Card>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 340px), 1fr))", gap: 14, alignItems: "start" }}>
        <div style={{ display: "grid", gap: 8 }}>
          {note && <div style={{ fontSize: 12.5, fontWeight: 700, color: note.ok ? C.green : C.red }}>{note.text}</div>}
          <Inbox items={d.inbox || []} onPick={setPick} onEdit={onEdit} busy={busy} />
        </div>
        <Drawer key={row?.id || "none"} row={row} allRows={d.rows} pairs={d.pairs} sleeves={d.sleeves} onEdit={onEdit} busy={busy} />
      </div>
      <Card>
        <div style={{ display: "flex", gap: 6, marginBottom: 8, flexWrap: "wrap", alignItems: "center" }}>
          <span style={LBL}>Group by</span>
          {GROUP_BY.map(([k, l]) => (
            <button key={k} id={`blotter-by-${k}`} onClick={() => setBy(k)}
              style={{ fontSize: 12.5, fontWeight: 700, padding: "5px 10px", borderRadius: 8, cursor: "pointer", border: "1.5px solid " + C.bdr, background: by === k ? C.text : "transparent", color: by === k ? C.surf : C.text }}>{l}</button>
          ))}
        </div>
        <div style={{ overflowX: "auto" }}>
          <table style={{ borderCollapse: "collapse", width: "100%" }}>
            <thead><tr><th style={th}>Position</th><th style={{ ...th, textAlign: "right" }}>Qty</th><th style={{ ...th, textAlign: "right" }}>Entry</th><th style={{ ...th, textAlign: "right" }}>Mark</th><th style={{ ...th, textAlign: "right" }}>P&amp;L</th><th style={{ ...th, textAlign: "right" }}>%</th><th style={th}>Rules</th></tr></thead>
            <tbody>
              {grouped.map(([g, rs]) => [
                <tr key={"g" + g}><td colSpan={7} style={{ ...td, ...LBL, background: alpha(C.bdr, 0x40) }}>{g} · {rs.length}</td></tr>,
                ...rs.map(r => (
                  <tr key={r.id} onClick={() => setPick(r.id)} style={{ cursor: "pointer", background: row?.id === r.id ? alpha(C.blue, 0x12) : "transparent" }}>
                    <td style={td}>{r.label}{r.side === "short" ? " · short" : ""}{r.pair && by !== "pair" ? <span style={{ color: C.muted, fontSize: 12 }}> · {r.pair.name}</span> : null}</td>
                    <td style={tdn}>{num(r.qty, 4)}</td>
                    <td style={tdn}>{num(r.avg, 4)}</td>
                    <td style={tdn}>{num(r.mark, 4)}</td>
                    <td style={{ ...tdn, color: r.pnl == null ? C.muted : r.pnl >= 0 ? C.green : C.red }}>{money(r.pnl)} {r.currency !== "USD" ? r.currency : ""}</td>
                    <td style={{ ...tdn, color: r.pnlPct == null ? C.muted : r.pnlPct >= 0 ? C.green : C.red }}>{pct(r.pnlPct)}</td>
                    <td style={{ ...td, color: r.rules.hit ? C.red : r.rules.due ? C.amber : C.muted }}>{r.rules.total ? `${r.rules.hit ? r.rules.hit + " hit" : r.rules.due ? r.rules.due + " due" : "ok"} · ${r.rules.total}` : "—"}</td>
                  </tr>
                )),
              ])}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
