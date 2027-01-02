// src/BookBlotter.jsx — the Book page's blotter, preview (revamp Phase 2, 19 Dec 2026).
// One table of positions from Book v2 (lib/bookEngine.js: IBKR's quantities and close marks), the
// short list of what needs Stu, and a drawer per position. Edits (group, ungroup, keep a grouping)
// post to /api/flex-sync?book2=edit (lib/bookEdits.js); quantities are never edited. Private: the
// console's signed-in session.
import { useEffect, useState } from "react";
import { C, alpha } from "./theme.js";
import { Card, SLabel } from "./ui.jsx";
import { CURRENCIES } from "../lib/fxrates.js";

const LBL = { fontSize: 10.5, fontWeight: 800, color: C.lbl, textTransform: "uppercase", letterSpacing: 0.4 };
const num = (x, d = 2) => (x == null || !Number.isFinite(x) ? "—" : x.toLocaleString("en-US", { maximumFractionDigits: d }));
const pct = (x) => (x == null ? "—" : `${x < 0 ? "−" : "+"}${Math.abs(x).toFixed(1)}%`);
const toneColor = (t) => (t === "alert" ? C.red : t === "warn" ? C.amber : C.mid);
const GROUP_BY = [["group", "Book"], ["type", "Type"], ["pair", "Pair"], ["symbol", "Underlying"], ["expiry", "Expiry"]];
// EVERY FIGURE SAYS ITS CURRENCY (currency audit, 27 Dec 2026): $ for USD, HK$, AED, ¥ for the rest,
// so a column mixing listings never reads a Hong Kong number as dollars.
const signOf = (ccy) => CURRENCIES[String(ccy || "USD").toUpperCase()]?.sign || String(ccy || "USD").toUpperCase();
const withSign = (sg, v) => (/^[A-Z]{2,}$/.test(sg) ? `${sg} ${v}` : `${sg}${v}`);
const cm = (x, ccy = "USD") => (x == null ? "—" : `${x < 0 ? "−" : "+"}${withSign(signOf(ccy), Math.abs(Math.round(x)).toLocaleString("en-US"))}`);
const cp = (x, ccy = "USD", d = 4) => (x == null || !Number.isFinite(x) ? "—" : withSign(signOf(ccy), x.toLocaleString("en-US", { maximumFractionDigits: d })));
const sumLine = (o) => Object.entries(o || {}).map(([c, v]) => cm(v, c)).join(" · ") || "—";

const BTN = { fontSize: 12, fontWeight: 700, padding: "4px 10px", borderRadius: 8, cursor: "pointer", border: "1.5px solid " + C.bdr, background: "transparent", color: C.text };
async function postEdit(edit) {
  const r = await fetch("/api/flex-sync?book2=edit", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify(edit) });
  const j = await r.json().catch(() => null);
  if (!j?.ok) throw new Error(j?.why || "the edit was not saved");
  return j;
}

async function postRule(edit) {
  const r = await fetch("/api/flex-sync?book2=rule", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify(edit) });
  const j = await r.json().catch(() => null);
  if (!j?.ok) throw new Error(j?.why || "the rule was not saved");
  return j;
}

// A Desk rule, written here (Book redesign B3: dvcap is the rules' home; the Position Desk page reads
// them back). The words are the rule; level, symbol and condition are what dvcap checks at the close.
const KINDS = [["tp", "Take profit"], ["stop", "Stop"], ["exit", "Exit"], ["add", "Add"], ["review", "Review"]];
const CONDS = [["", "On the position's value"], ["close_below", "Daily close below"], ["close_above", "Daily close above"], ["weekly_close_below", "Weekly close below"], ["weekly_close_above", "Weekly close above"],
  ["cross_down", "Trades below"], ["cross_up", "Trades above"], ["monthly_close_above", "Monthly close above"], ["date", "On a date"]];
function RuleForm({ row, rule, onSave, busy, onDone }) {
  const dateOf = /^date (\d{4}-\d{2}-\d{2})$/.exec(rule?.cond || "");
  const [f, setF] = useState({ kind: rule?.kind || "tp", text: rule?.text || "", level: rule?.level ?? "", symbol: rule?.symbol || "", cond: dateOf ? "date" : (rule?.cond || ""), date: dateOf?.[1] || "", cadence: rule?.cadence || "daily" });
  const set = (k) => (e) => setF(x => ({ ...x, [k]: e.target.value }));
  const input = { width: "100%", boxSizing: "border-box", fontSize: 13, padding: "5px 8px", borderRadius: 7, border: "1.5px solid " + C.bdr, background: C.surf, color: C.text, marginTop: 3, textTransform: "none", fontWeight: 400, letterSpacing: 0 };
  const save = async () => {
    const cond = f.cond === "date" ? (f.date ? `date ${f.date}` : "") : f.cond;
    const ok = await onSave({ op: "set", dvcapId: row.id, name: row.label, side: row.side, group: row.book || null,
      rule: { ...(rule?.id ? { id: rule.id } : {}), kind: f.kind, text: f.text.trim(), level: f.level === "" ? null : Number(f.level), symbol: f.symbol.trim() || null, cond: cond || null, cadence: f.cadence } });
    if (ok) onDone();
  };
  return (
    <div style={{ display: "grid", gap: 6, marginTop: 6, padding: 8, border: "1px dashed " + C.bdr, borderRadius: 8 }}>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 2fr", gap: 8 }}>
        <label style={LBL}>Kind<select id="rule-kind" value={f.kind} onChange={set("kind")} style={input}>{KINDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
        <label style={LBL}>Rule<input id="rule-text" value={f.text} onChange={set("text")} placeholder="e.g. Take profit at spread 9.00" style={input} /></label>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(110px, 1fr))", gap: 8 }}>
        <label style={LBL}>When<select id="rule-cond" value={f.cond} onChange={set("cond")} style={input}>{CONDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
        {f.cond === "date"
          ? <label style={LBL}>Date<input id="rule-date" type="date" value={f.date} onChange={set("date")} style={input} /></label>
          : <label style={LBL}>Level<input id="rule-level" inputMode="decimal" value={f.level} onChange={set("level")} style={input} /></label>}
        {f.cond !== "date" && f.cond !== "" && <label style={LBL}>Symbol<input id="rule-symbol" value={f.symbol} onChange={set("symbol")} placeholder="NASDAQ:XYZ or A/B" style={input} /></label>}
      </div>
      <div style={{ display: "flex", gap: 6 }}>
        <button id="rule-save" disabled={busy || !f.text.trim()} style={{ ...BTN, background: C.text, color: C.surf, borderColor: C.text }} onClick={save}>{rule ? "Save rule" : "Add rule"}</button>
        <button id="rule-cancel" disabled={busy} style={BTN} onClick={onDone}>Cancel</button>
      </div>
      <div style={{ fontSize: 11.5, color: C.muted }}>Checked at the next 16:20 New York close. Blank symbol: judged on the position's own value.</div>
    </div>
  );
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
// What a position is FOR (lib/books.js): the one label the Blotter, the Discord cards and the
// performance read. Set here; until set, derived from the listing or the old tag, and said so.
function NoteForm({ row, books, onEdit, busy, onDone }) {
  const [f, setF] = useState({ thesis: row.thesis || "", tags: (row.tags || []).join(", "), book: row.bookSet ? row.book : "", hardDate: row.hardDate || "" });
  const set = (k) => (e) => setF(x => ({ ...x, [k]: e.target.value }));
  const input = { width: "100%", boxSizing: "border-box", fontSize: 13, padding: "5px 8px", borderRadius: 7, border: "1.5px solid " + C.bdr, background: C.surf, color: C.text };
  const save = async () => {
    const fields = { thesis: f.thesis.trim(), tags: f.tags.split(",").map(t => t.trim()).filter(Boolean), hardDate: f.hardDate, ...(f.book ? { book: f.book } : {}) };
    const conid = row.contracts?.length === 1 ? row.contracts[0].conid : undefined;
    if (await onEdit({ op: "note", id: row.id, ...(conid ? { conid } : {}), fields })) onDone();
  };
  return (
    <div style={{ display: "grid", gap: 6, marginTop: 6 }}>
      <label style={LBL}>Thesis<textarea id="note-thesis" rows={3} value={f.thesis} onChange={set("thesis")} style={{ ...input, resize: "vertical", marginTop: 3, textTransform: "none", fontWeight: 400, letterSpacing: 0 }} /></label>
      <label style={LBL}>Tags (comma-separated)<input id="note-tags" value={f.tags} onChange={set("tags")} style={{ ...input, marginTop: 3, textTransform: "none", fontWeight: 400, letterSpacing: 0 }} /></label>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
        <label style={LBL}>Book<select id="note-book" value={f.book} onChange={set("book")} style={{ ...input, marginTop: 3, textTransform: "none", fontWeight: 400, letterSpacing: 0 }}>
          <option value="">{row.book ? `${(books || []).find(b => b.id === row.book)?.label} (derived)` : "Unlabelled"}</option>{(books || []).map(b => <option key={b.id} value={b.id}>{b.label}</option>)}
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
      {p.members.map(m => <div key={m.id} style={{ color: m.id === row.id ? C.text : C.mid }}>{m.label}{m.side === "short" ? " · short" : ""} {num(m.qty, 4)} · {cm(m.pnl, m.currency)}</div>)}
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

const LIQ_NEAR_PCT = 15;
// A crypto row's drawer (lib/cryptoBook.js): the venue's own numbers, and the book Stu files it under.
const VERDICT = { native: "the chain's own coin", bought: "bought: arrived in a transaction the wallet paid in", known: "a verified contract; how it arrived was not read", airdrop: "airdropped: arrived with nothing paid", unchecked: "not verified, and how it arrived was not read" };
// A wallet token's cost basis: the average paid per token, or the total paid (divided by the holding).
function CostEditor({ row, onCost, busy }) {
  const [avg, setAvg] = useState(row.avg != null ? String(row.avg) : "");
  const [total, setTotal] = useState("");
  const n = (v) => { const x = parseFloat(String(v).replace(/[$,\s]/g, "")); return Number.isFinite(x) ? x : null; };
  const IN = { fontSize: 12.5, padding: "4px 8px", borderRadius: 8, border: "1.5px solid " + C.bdr, background: C.surf, color: C.text, width: 120 };
  const save = () => onCost(row.id, n(total) != null ? { total: n(total), qty: row.qty } : { avg: n(avg) });
  return (
    <div style={{ borderTop: "1px solid " + C.bdr, marginTop: 10, paddingTop: 8, display: "flex", gap: 8, alignItems: "flex-end", flexWrap: "wrap" }}>
      <label style={{ ...LBL, display: "grid", gap: 3 }}>Avg cost a token, USD<input id="wallet-avg" inputMode="decimal" value={avg} onChange={e => { setAvg(e.target.value); setTotal(""); }} style={IN} /></label>
      <span style={{ fontSize: 12, color: C.muted, paddingBottom: 6 }}>or</span>
      <label style={{ ...LBL, display: "grid", gap: 3 }}>Total paid, USD<input id="wallet-total" inputMode="decimal" value={total} onChange={e => { setTotal(e.target.value); setAvg(""); }} placeholder={row.cost != null ? String(Math.round(row.cost)) : ""} style={IN} /></label>
      <button id="wallet-cost-save" style={BTN} disabled={busy || (n(avg) == null && n(total) == null)} onClick={save}>Save cost</button>
      {row.avg != null && <button style={{ ...BTN, color: C.red }} disabled={busy} onClick={() => onCost(row.id, { avg: null })}>Clear</button>}
      <span style={{ fontSize: 11.5, color: C.muted, flexBasis: "100%" }}>Total paid is divided by the holding now ({num(row.qty, 4)}). Update it when you add or sell some.</span>
    </div>
  );
}

function CryptoDrawer({ row, books, onBook, onCost, onShow, onRefresh, busy, at }) {
  const perp = row.kind === "perp";
  // An on-chain wallet token (lib/cryptoBook.js walletRow): the weekly snapshot's balance and price; no cost basis.
  const rows = row.kind === "wallet" ? [
    ["Venue", `${row.venue} · the weekly wallet snapshot${row.markAsOf ? `, ${String(row.markAsOf).slice(0, 10)}` : ""}`],
    ["Holding", num(row.qty, 6)],
    ["Price", row.mark != null ? `${cp(row.mark, "USD")}${row.thin ? " · thin market" : ""}` : "no price found"],
    ["Value", row.value != null ? `${cp(row.value, "USD", 0)}${row.thin ? " · thin market: kept out of the total" : ""}` : "—"],
    ["How it arrived", `${VERDICT[row.verdict] || "—"}${row.shownByYou ? " · listed by you" : ""}`],
    ["Cost", row.avg != null ? `${cp(row.avg, "USD")} a token · ${cp(row.cost, "USD", 0)} in all${row.costAt ? ` · typed ${String(row.costAt).slice(0, 10)}` : ""}` : "not entered yet: type it below"],
    ["P&L", row.pnl != null ? `${cm(row.pnl)} (${pct(row.pnlPct)})${row.thin ? " · on a thin market's price" : ""}` : row.avg != null ? "no price to mark it" : "—"],
  ] : [
    ["Venue", `Hyperliquid ${perp ? "perp" : "spot"} · read live${at ? ` ${new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}` : ""}`],
    ["Side", `${row.side} ${num(row.qty, 6)}${perp && row.leverage ? ` · ${row.leverage}× ${row.leverageType || ""}` : ""}`],
    ["Entry", row.avg != null ? cp(row.avg, "USD") : "—"],
    ["Mark", row.mark != null ? cp(row.mark, "USD") : "no price"],
    ["P&L", `${cm(row.pnl)} (${pct(row.pnlPct)})`],
    ...(perp ? [
      ["Exposure", `${cm(row.deltaUsd)} notional · margin ${cp(row.margin, "USD", 0)}`],
      ["Liquidation", row.liqPx != null ? `${cp(row.liqPx, "USD")} · ${(+row.liqDistPct).toFixed(1)}% away (the venue's own price)` : "the venue gives none"],
      ["Funding", row.fundingNote || "—"],
    ] : [["Value", row.value != null ? `${cp(row.value, "USD", 0)}${row.thin ? " · thin market: kept out of the total" : ""}${row.locked ? " · some in resting orders" : ""}` : "no price"]]),
  ];
  return (
    <Card style={{ minWidth: 0 }}>
      <div style={{ fontSize: 16, fontWeight: 900, color: C.text }}>{row.label}</div>
      <div style={{ display: "grid", gridTemplateColumns: "auto minmax(0, 1fr)", gap: "4px 12px", marginTop: 8, fontSize: 13 }}>
        {rows.map(([k, v]) => [<span key={k} style={LBL}>{k}</span>, <span key={k + "v"} style={{ color: k === "P&L" ? (row.pnl >= 0 ? C.green : C.red) : k === "Liquidation" && row.liqDistPct != null && row.liqDistPct < LIQ_NEAR_PCT ? C.amber : C.text }}>{v}</span>])}
      </div>
      <div style={{ borderTop: "1px solid " + C.bdr, marginTop: 10, paddingTop: 8, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <span style={LBL}>Book</span>
        <select id="crypto-book" value={row.book || ""} disabled={busy} onChange={e => onBook(row.id, e.target.value || null)} style={{ fontSize: 12.5, padding: "4px 8px", borderRadius: 8, border: "1.5px solid " + C.bdr, background: C.surf, color: C.text }}>
          {(books || []).map(b => <option key={b.id} value={b.id}>{b.label}</option>)}
        </select>
        <span style={{ fontSize: 11.5, color: C.muted }}>{row.bookSet ? "set by you" : "default: change it here"}</span>
        <button onClick={onRefresh} style={{ ...BTN, marginLeft: "auto" }}>Re-read</button>
      </div>
      {row.kind === "wallet" && <CostEditor key={row.id + (row.avg ?? "")} row={row} onCost={onCost} busy={busy} />}
      {row.kind === "wallet" && (
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginTop: 8 }}>
          <button id="wallet-hide" style={{ ...BTN, color: C.red }} disabled={busy} onClick={() => onShow(row.id, row.shownByYou ? null : false)}>{row.shownByYou ? "Back to automatic" : "Hide from the Book"}</button>
          <span style={{ fontSize: 11.5, color: C.muted }}>{row.shownByYou ? "you listed it; automatic would leave it out" : "a token you never acted on can be hidden for good"}</span>
        </div>
      )}
      <div style={{ fontSize: 11.5, color: C.muted, marginTop: 8 }}>Its own account: never in IBKR&apos;s totals or its check. Read-only from the address in the environment.</div>
    </Card>
  );
}

function Drawer({ row, allRows, pairs, books, onEdit, onRule, busy }) {
  // Keyed by row id where it is used, so picking another position closes the editor.
  const [editing, setEditing] = useState(false);
  const [ruleEdit, setRuleEdit] = useState(null);
  if (!row) return null;
  const ed = row.edits || {};
  const bookName = (books || []).find(b => b.id === row.book)?.label;
  const rows = [
    ["Side", `${row.side} ${num(row.qty, 4)}`],
    ["Entry", `${cp(row.avg, row.currency)} · IBKR average cost`],
    ["Mark", `${cp(row.mark, row.currency)} · IBKR close ${row.markAsOf || ""}`],
    ["P&L", `${cm(row.pnl, row.currency)} (${pct(row.pnlPct)})${row.currency !== "USD" ? (row.pnlUsd != null ? ` ≈ ${cm(row.pnlUsd)}` : " · no rate to USD") : ""}`],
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
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div style={LBL}>Rules · {row.rules.total}</div>
          {ruleEdit == null && <button id="rule-add" disabled={busy} style={BTN} onClick={() => setRuleEdit("new")}>Add rule</button>}
        </div>
        {ruleEdit === "new" && <RuleForm row={row} rule={null} onSave={onRule} busy={busy} onDone={() => setRuleEdit(null)} />}
        {!row.rules.total && ruleEdit == null && <div style={{ fontSize: 13, color: C.muted }}>No rules yet.</div>}
        {row.rules.list.map(r => {
          const tone = r.state === "hit" ? C.red : r.state === "due" || r.state === "near" ? C.amber : r.state === "ok" ? C.green : C.muted;
          if (ruleEdit === r.id) return <RuleForm key={r.id} row={row} rule={r} onSave={onRule} busy={busy} onDone={() => setRuleEdit(null)} />;
          return (
            <div key={r.id} style={{ display: "grid", gridTemplateColumns: "4.5em minmax(0,1fr)", columnGap: 8, fontSize: 13, marginTop: 4 }}>
              <div style={{ ...LBL, color: tone, paddingTop: 2 }}>{r.state || "not checked"}</div>
              <div style={{ minWidth: 0 }}>
                <span style={{ color: r.source === "draft" ? C.muted : C.text }}>{r.kind ? <b style={{ textTransform: "uppercase", fontSize: 11, color: C.lbl, marginRight: 6 }}>{r.kind}</b> : null}{r.text || r.id}</span>
                {r.source === "draft" && <span style={{ fontSize: 11, color: C.muted }}> · draft</span>}
                {r.note && <div style={{ fontSize: 12, color: tone === C.muted ? C.muted : C.mid }}>{r.note}</div>}
                {r.text && ruleEdit == null && <div style={{ marginTop: 2 }}>
                  <button id={`rule-edit-${r.id}`} disabled={busy} style={{ ...BTN, padding: "1px 7px", fontSize: 11.5 }} onClick={() => setRuleEdit(r.id)}>Edit</button>
                  <button id={`rule-del-${r.id}`} disabled={busy} style={{ ...BTN, padding: "1px 7px", fontSize: 11.5, marginLeft: 4 }} onClick={() => onRule({ op: "delete", dvcapId: row.id, ruleId: r.id })}>Delete</button>
                </div>}
              </div>
            </div>
          );
        })}
        {row.rules.total > 0 && <div style={{ fontSize: 11.5, color: C.muted, marginTop: 6 }}>Kept in dvcap and judged at 16:20 New York · the Position Desk page shows the same rules</div>}
      </div>
      <div style={{ borderTop: "1px solid " + C.bdr, marginTop: 10, paddingTop: 8, fontSize: 13, color: C.mid }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div style={LBL}>Notes</div>
          {!editing && <button id="note-edit" disabled={busy} style={BTN} onClick={() => setEditing(true)}>Edit</button>}
        </div>
        {editing ? <NoteForm row={row} books={books} onEdit={onEdit} busy={busy} onDone={() => setEditing(false)} /> : (
          <div style={{ display: "grid", gridTemplateColumns: "6.5em minmax(0,1fr)", columnGap: 10, rowGap: 3, marginTop: 4 }}>
            <div style={LBL}>Thesis</div><div style={{ color: row.thesis ? C.text : C.muted }}>{row.thesis || "none yet"}</div>
            <div style={LBL}>Tags</div><div style={{ color: row.tags?.length ? C.text : C.muted }}>{row.tags?.length ? row.tags.join(", ") : "none"}</div>
            <div style={LBL}>Book</div><div style={{ color: bookName ? C.text : C.amber }}>{bookName ? `${bookName}${row.bookSet ? "" : " · derived, set it to confirm"}` : "unlabelled: pick its book"}</div>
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
          : row.journal.map((j, i) => <div key={i} style={{ color: C.mid }}>{j.closedAt} · {j.kind || "trade"} · {j.label} · <span style={{ color: j.pnl == null ? C.muted : j.pnl >= 0 ? C.green : C.red }}>{cm(j.pnl)}</span>{j.r != null ? ` · ${j.r >= 0 ? "+" : "−"}${Math.abs(j.r).toFixed(1)}R` : ""}</div>)}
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

// Rows grouped for the table: books in their own order (Core first, Unlabelled last), anything else
// alphabetical.
function groupRows(rows, by, bookOrder = []) {
  const m = new Map();
  for (const r of rows) {
    const k = (by === "expiry" ? r.expiry || "No expiry" : by === "pair" ? r.pair?.name || "Not paired" : r[by]) || "Other";
    m.set(k, [...(m.get(k) || []), r]);
  }
  const order = by === "group" ? bookOrder : null;
  return [...m.entries()].sort(([a], [b]) => (order ? order.indexOf(a) - order.indexOf(b) : String(a).localeCompare(String(b))));
}
// {currency: sum} of a field, skipping blanks.
function sumBy(rows, key, val) {
  const out = {};
  for (const r of rows) { const v = val(r); if (Number.isFinite(v)) out[key(r)] = (out[key(r)] || 0) + v; }
  return out;
}
const todayIso = () => { const t = new Date(); return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`; };
const dayDiff = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 864e5);
const daysSince = (d) => (/^\d{4}-\d{2}-\d{2}$/.test(String(d || "")) ? `${dayDiff(d, todayIso())}d` : "—");
// The nearest date that matters: the hard exit date or the first expiry, with days to go.
function nextDate(r) {
  const ds = [[r.hardDate, "exit"], [r.expiry, "expiry"]].filter(([x]) => /^\d{4}-\d{2}-\d{2}$/.test(String(x || ""))).sort(([a], [b]) => a.localeCompare(b));
  if (!ds.length) return null;
  const [date, what] = ds[0], n = dayDiff(todayIso(), date);
  return { text: `${what} ${date.slice(5)} · ${n}d`, soon: n <= 14 };
}

export function BookBlotter() {
  const [d, setD] = useState(null);
  const [err, setErr] = useState(null);
  const [by, setBy] = useState("group");
  const [view, setView] = useState("all");
  // GROUPS FOLD (2 Jan 2027): a click on a group's header folds it; the crypto group starts folded in
  // the All view so the IBKR book reads first. Remembered in this browser.
  const [folded, setFolded] = useState(() => { try { const a = JSON.parse(localStorage.getItem("dvcap:positions:folded") || "null"); return new Set(Array.isArray(a) ? a : ["crypto"]); } catch { return new Set(["crypto"]); } });
  const foldKey = (g) => (/^Crypto/.test(g) ? "crypto" : g);
  const flipFold = (g) => setFolded(f => { const n = new Set(f); const k = foldKey(g); if (n.has(k)) n.delete(k); else n.add(k); try { localStorage.setItem("dvcap:positions:folded", JSON.stringify([...n])); } catch { /* private window */ } return n; });
  const [showLeftOut, setShowLeftOut] = useState(false);
  const [pick, setPick] = useState(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState(null);
  const [cx, setCx] = useState(null);   // crypto: its own account (lib/cryptoBook.js), never in IBKR's totals
  const loadCrypto = (fresh = false) => fetch(`/api/flex-sync?book2=crypto${fresh ? "&fresh=1" : ""}`, { credentials: "include" }).then(r => r.json())
    .then(j => setCx(j && "ok" in j ? j : null)).catch(() => setCx(null));
  const load = () => fetch("/api/flex-sync?book2=1", { credentials: "include" }).then(r => r.json())
    .then(j => (j && "ok" in j ? setD(j) : setErr(j?.why || j?.error || "no answer")))
    .catch(e => setErr(String(e.message || e)));
  useEffect(() => { load(); loadCrypto(); }, []);
  const onCryptoBook = async (id, book) => {
    setBusy(true); setNote(null);
    try {
      const r = await fetch("/api/flex-sync?book2=crypto-book", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ id, book }) }).then(x => x.json());
      if (!r?.ok) throw new Error(r?.why || "the book was not saved");
      setNote({ ok: true, text: "Book saved" }); await loadCrypto();
    } catch (e) { setNote({ ok: false, text: String(e.message || e) }); }
    setBusy(false);
  };
  const onWalletShow = async (id, show) => {
    setBusy(true); setNote(null);
    try {
      const r = await fetch("/api/flex-sync?book2=crypto-show", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ id, show }) }).then(x => x.json());
      if (!r?.ok) throw new Error(r?.why || "not saved");
      setNote({ ok: true, text: show === true ? "Listed" : show === false ? "Hidden from the Book" : "Back to automatic" }); await loadCrypto(true);
    } catch (e) { setNote({ ok: false, text: String(e.message || e) }); }
    setBusy(false);
  };
  const onCryptoCost = async (id, body) => {
    setBusy(true); setNote(null);
    try {
      const r = await fetch("/api/flex-sync?book2=crypto-cost", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ id, ...body }) }).then(x => x.json());
      if (!r?.ok) throw new Error(r?.why || "the cost was not saved");
      setNote({ ok: true, text: body.avg === null ? "Cost cleared" : "Cost saved" }); await loadCrypto();
    } catch (e) { setNote({ ok: false, text: String(e.message || e) }); }
    setBusy(false);
  };
  const onRule = async (edit) => {
    setBusy(true); setNote(null);
    let ok = false;
    try {
      await postRule(edit);
      setNote({ ok: true, text: edit.op === "delete" ? "Rule deleted" : "Rule saved: checked at the next 16:20 New York close" });
      await load();
      ok = true;
    } catch (e) { setNote({ ok: false, text: String(e.message || e) }); }
    setBusy(false);
    return ok;
  };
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
  const title = "Positions";
  if (err) return <Card><SLabel>{title}</SLabel><div style={{ color: C.amber, fontWeight: 700, fontSize: 12.5 }}>Could not load: {err}</div></Card>;
  if (!d) return <Card><SLabel>{title}</SLabel><div style={{ color: C.muted, fontSize: 12.5 }}>Loading…</div></Card>;
  if (!d.ok) return <Card><SLabel>{title}</SLabel><div style={{ color: C.mid, fontSize: 12.5 }}>{d.why}</div></Card>;
  const all = d.rows || [];
  const crypto = cx?.ok ? (cx.rows || []) : [];
  const shown = view === "all" ? all : view === "crypto" ? [] : all.filter(r => (r.book || "none") === view);
  // Crypto is its own account: one group of its own at the bottom, never mixed into the IBKR groups.
  const grouped = [...groupRows(shown, by, d.groups), ...((view === "all" || view === "crypto") && crypto.length ? [["Crypto · Hyperliquid and wallet", crypto]] : [])];
  const isFolded = (g) => !(view === "crypto" && /^Crypto/.test(g)) && folded.has(foldKey(g));
  // Nothing picked: the first row as the table shows it.
  const row = shown.find(r => r.id === pick) || all.find(r => r.id === pick) || crypto.find(r => r.id === pick) || grouped[0]?.[1]?.[0] || null;
  const th = { ...LBL, textAlign: "left", padding: "4px 8px", whiteSpace: "nowrap" };
  const td = { padding: "7px 8px", fontSize: 13, color: C.text, borderTop: "1px solid " + C.bdr, whiteSpace: "nowrap" };
  const tdn = { ...td, textAlign: "right", fontVariantNumeric: "tabular-nums" };
  const tone = (x) => (x == null ? C.muted : x >= 0 ? C.green : C.red);
  // THE STRIP (Book redesign B2): what a PM reads before the list. P&L is summed per currency,
  // never converted here; USD leads, the rest are named.
  const byCcy = sumBy(all, r => r.currency || "USD", r => r.pnl);
  const other = Object.entries(byCcy).filter(([c]) => c !== "USD");
  // One USD figure, each row converted at the rate the strip names; a row with no rate is counted
  // and named, never added in as if it were dollars.
  const usdSum = (rs, k) => { const ok = rs.filter(r => r[k] != null); return { v: ok.length ? ok.reduce((a, r) => a + r[k], 0) : null, missing: rs.filter(r => r[k] == null && (k === "pnlUsd" ? r.pnl != null : r.kind !== "future" && r.value != null)).length }; };
  const totalPnl = usdSum(all, "pnlUsd");
  const hedgeValue = usdSum(all.filter(r => r.book === "hedge"), "valueUsd");
  const unlabelled = all.filter(r => !r.book).length;
  const views = [["all", "All", all.length], ...(d.books || []).map(b => [b.id, b.label, all.filter(r => r.book === b.id).length]).filter(([, , n]) => n),
    ...(unlabelled ? [["none", "Unlabelled", unlabelled]] : []), ...(crypto.length ? [["crypto", "Crypto", crypto.length]] : [])];
  const tile = (label, value, color, sub) => (
    <div style={{ background: C.surf, border: "1px solid " + C.bdr, borderRadius: 10, padding: "8px 10px", minWidth: 0 }}>
      <div style={LBL}>{label}</div>
      <div style={{ fontSize: 19, fontWeight: 900, color: color || C.text, fontVariantNumeric: "tabular-nums" }}>{value}</div>
      {sub && <div style={{ fontSize: 11.5, color: C.muted, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{sub}</div>}
    </div>
  );
  const pickRow = (id) => {
    setPick(id);
    // On a narrow screen the drawer sits under the list: bring it into view.
    if (typeof window !== "undefined" && window.innerWidth < 900) setTimeout(() => document.getElementById("position-drawer")?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
  };
  return (
    <div style={{ display: "grid", gap: 12, minWidth: 0 }}>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 150px), 1fr))", gap: 8, minWidth: 0 }}>
        {tile("Open P&L, USD", cm(totalPnl.v), tone(totalPnl.v), [other.length ? `incl. ${other.map(([c, v]) => cm(v, c)).join(" · ")}` : "IBKR close", totalPnl.missing ? `${totalPnl.missing} not converted` : ""].filter(Boolean).join(" · "))}
        {tile("Needs you", String((d.inbox || []).length), (d.inbox || []).length ? C.amber : C.green, (d.inbox || []).length ? "below the strip" : "nothing waiting")}
        {tile("Positions", String(all.length), null, (d.books || []).map(b => [b.label, all.filter(r => r.book === b.id).length]).filter(([, n]) => n).map(([l, n]) => `${l} ${n}`).join(" · "))}
        {tile("Hedges worth, USD", hedgeValue.v == null ? "—" : cp(hedgeValue.v, "USD", 0), null, `marked value, futures excluded${hedgeValue.missing ? ` · ${hedgeValue.missing} not converted` : ""}`)}
        {cx?.ok && tile("Crypto, USD", cp(cx.totals.venueValue, "USD", 0), null, [`perps ${cm(cx.totals.perpNotional)} exposure`, cx.totals.nearestLiq ? `liq ${(+cx.totals.nearestLiq.pct).toFixed(1)}% away` : "", cx.wallet?.value != null ? `wallet ${cp(cx.wallet.value, "USD", 0)} (${String(cx.wallet.at || "").slice(5, 10)})` : ""].filter(Boolean).join(" · "))}
        {tile("vs IBKR live", d.live ? (d.live.ok ? "In step" : "Differs") : "—", d.live ? (d.live.ok ? C.green : C.amber) : C.muted, `statement of ${d.asOf}`)}
      </div>
      {(d.fx || []).length > 0 && <div style={{ fontSize: 12, color: C.muted }}><b style={{ color: C.text }}>Totals in USD.</b> Rows show their own currency. {d.fx.map((f, i) => <span key={f.currency} style={{ color: f.rate == null ? C.red : C.muted }}>{i ? " · " : ""}{f.currency} {f.rate == null ? "no rate: not in the USD totals" : `at ${f.rate} per $ (${f.source || "source unknown"})`}</span>)}</div>}
      {note && <div style={{ fontSize: 12.5, fontWeight: 700, color: note.ok ? C.green : C.red }}>{note.text}</div>}
      {(d.inbox || []).length > 0 && <Inbox items={d.inbox || []} onPick={pickRow} onEdit={onEdit} busy={busy} />}
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
        {views.map(([k, l, n]) => (
          <button key={k} id={`positions-view-${k}`} onClick={() => setView(k)}
            style={{ fontSize: 12.5, fontWeight: 700, padding: "6px 11px", borderRadius: 999, cursor: "pointer", border: "1.5px solid " + C.bdr, background: view === k ? C.text : "transparent", color: view === k ? C.surf : C.text }}>{l} <span style={{ opacity: 0.6 }}>{n}</span></button>
        ))}
        <span style={{ ...LBL, marginLeft: "auto" }}>Group</span>
        <select id="positions-group" value={by} onChange={e => setBy(e.target.value)} style={{ fontSize: 12.5, padding: "5px 8px", borderRadius: 8, border: "1.5px solid " + C.bdr, background: C.surf, color: C.text }}>
          {GROUP_BY.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
      </div>
      <div className="book-split" style={{ display: "grid", gap: 12, alignItems: "start", minWidth: 0 }}>
        <Card style={{ minWidth: 0 }}>
          <div style={{ overflowX: "auto" }}>
            <table style={{ borderCollapse: "collapse", width: "100%" }}>
              <thead><tr><th style={th}>Position</th><th style={{ ...th, textAlign: "right" }}>P&amp;L</th><th style={{ ...th, textAlign: "right" }}>%</th><th style={{ ...th, textAlign: "right" }}>Held</th><th style={th}>Next</th><th style={th}>Rules</th></tr></thead>
              <tbody>
                {grouped.map(([g, rs]) => {
                  const sub = usdSum(rs, "pnlUsd");
                  return [
                    <tr key={"g" + g} onClick={() => flipFold(g)} style={{ cursor: "pointer" }} aria-expanded={!isFolded(g)}><td colSpan={6} style={{ ...td, ...LBL, background: alpha(C.bdr, 0x40) }}><span style={{ display: "inline-block", width: 12, transform: isFolded(g) ? "none" : "rotate(90deg)", transition: "transform .2s" }}>›</span>{g} · {rs.length}{sub.v != null ? <span style={{ float: "right", color: tone(sub.v) }}>{cm(sub.v)}{sub.missing ? ` · ${sub.missing} not converted` : ""}</span> : null}</td></tr>,
                    ...(isFolded(g) ? [] : rs).map(r => {
                      const nx = nextDate(r);
                      return (
                        <tr key={r.id} onClick={() => pickRow(r.id)} style={{ cursor: "pointer", background: row?.id === r.id ? alpha(C.blue, 0x12) : "transparent", boxShadow: row?.id === r.id ? `inset 3px 0 ${C.blue}` : "none" }}>
                          <td style={{ ...td, whiteSpace: "normal" }}><b>{r.label}</b>{r.side === "short" ? " · short" : ""}{r.pair && by !== "pair" ? <span style={{ color: C.muted, fontSize: 12 }}> · {r.pair.name}</span> : null}
                            <div style={{ fontSize: 11.5, color: C.muted }}>{r.kind === "wallet" ? `${num(r.qty, 4)}${r.avg != null ? ` @ ${cp(r.avg, "USD")}` : ""} · ${r.venue} · ${r.mark != null ? `${cp(r.mark, "USD")} · worth ${cp(r.value, "USD", 0)}` : "no price"}${r.avg == null ? " · no cost yet" : ""}` : `${num(r.qty, 4)} @ ${cp(r.avg, r.currency)} · mark ${cp(r.mark, r.currency)}${r.leverage ? ` · ${r.leverage}×` : ""}`}{r.thin ? " · thin market" : ""}</div></td>
                          <td style={{ ...tdn, color: tone(r.pnl) }} title={r.currency !== "USD" && r.pnlUsd != null ? `≈ ${cm(r.pnlUsd)}` : undefined}>{cm(r.pnl, r.currency)}</td>
                          <td style={{ ...tdn, color: tone(r.pnlPct) }}>{pct(r.pnlPct)}</td>
                          <td style={{ ...tdn, color: C.mid }}>{daysSince(r.opened)}</td>
                          {r.venue
                            ? <td style={{ ...td, color: r.liqDistPct != null && r.liqDistPct < LIQ_NEAR_PCT ? C.amber : C.mid }}>{r.liqDistPct != null ? `liq ${(+r.liqDistPct).toFixed(1)}% away` : "—"}</td>
                            : <td style={{ ...td, color: nx?.soon ? C.amber : C.mid }}>{nx ? nx.text : "—"}</td>}
                          <td style={{ ...td, color: r.rules.hit ? C.red : r.rules.due ? C.amber : r.rules.near ? C.amber : C.muted }}>{r.rules.total ? `${r.rules.hit ? r.rules.hit + " hit" : r.rules.due ? r.rules.due + " due" : r.rules.near ? r.rules.near + " near" : "ok"} · ${r.rules.total}` : "—"}</td>
                        </tr>
                      );
                    }),
                  ];
                })}
              </tbody>
            </table>
          </div>
          {cx?.wallet?.leftOut?.length > 0 && (view === "all" || view === "crypto") && (
            <div style={{ marginTop: 10, paddingTop: 8, borderTop: "1px solid " + C.bdr, fontSize: 12.5 }}>
              <button id="wallet-leftout" onClick={() => setShowLeftOut(x => !x)} style={{ border: 0, background: "transparent", padding: 0, cursor: "pointer", color: C.mid, fontSize: 12.5 }}>
                <b>Wallet: {cx.wallet.leftOut.length} token{cx.wallet.leftOut.length === 1 ? "" : "s"} left out</b>
                {" · "}{["airdrop", "unchecked"].map(v => { const n = cx.wallet.leftOut.filter(l => l.verdict === v && !l.hiddenByYou).length; return n ? `${n} ${v === "airdrop" ? "airdropped" : "unchecked"}` : null; }).filter(Boolean).concat(cx.wallet.leftOut.some(l => l.hiddenByYou) ? [`${cx.wallet.leftOut.filter(l => l.hiddenByYou).length} hidden by you`] : []).join(" · ")}
                <span style={{ color: C.blue }}> {showLeftOut ? "hide list" : "show list"}</span>
              </button>
              {showLeftOut && (
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 8 }}>
                  {cx.wallet.leftOut.map(l => (
                    <span key={l.id} style={{ display: "inline-flex", gap: 6, alignItems: "center", padding: "3px 4px 3px 9px", borderRadius: 8, border: "1px solid " + C.bdr, background: C.surf }}>
                      <b>{l.symbol}</b><span style={{ color: C.muted, fontSize: 11.5 }}>{l.chain} · {l.hiddenByYou ? "hidden by you" : l.verdict === "airdrop" ? "airdropped" : "unchecked"}</span>
                      <button disabled={busy} onClick={() => onWalletShow(l.id, l.hiddenByYou ? null : true)} style={{ ...BTN, padding: "1px 7px", fontSize: 11.5 }}>{l.hiddenByYou ? "Unhide" : "List it"}</button>
                    </span>
                  ))}
                </div>
              )}
              <div style={{ fontSize: 11.5, color: C.muted, marginTop: 6 }}>Only tokens you acted on are listed: bought in a transaction the wallet paid in, the chain&apos;s own coin, or a verified contract. Airdrops are left out; read from the chain by the weekly wallet run.</div>
            </div>
          )}
          <div style={{ fontSize: 11.5, color: C.muted, marginTop: 8 }}>From IBKR's statement of {d.asOf} · marks at IBKR's close · {d.bookLive ? "this is the book of record" : "the Console is the book of record until the switch-over"}{d.live?.cashEquivalents?.length ? ` · ${d.live.cashEquivalents.join(", ")} in cash` : ""}</div>
        </Card>
        <div id="position-drawer" style={{ position: "sticky", top: "calc(var(--nav-h, 0px) + 12px)", maxHeight: "calc(100vh - var(--nav-h, 0px) - 24px)", overflowY: "auto", minWidth: 0 }}>
          {row?.venue
            ? <CryptoDrawer key={row.id} row={row} books={d.books} onBook={onCryptoBook} onCost={onCryptoCost} onShow={onWalletShow} onRefresh={() => loadCrypto(true)} busy={busy} at={cx?.at} />
            : <Drawer key={row?.id || "none"} row={row} allRows={all} pairs={d.pairs} books={d.books} onEdit={onEdit} onRule={onRule} busy={busy} />}
        </div>
      </div>
    </div>
  );
}
