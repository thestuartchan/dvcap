// src/SizeTrade.jsx — "Size a trade", the Risk view's sizer (Book redesign B4b, 27 Dec 2026).
// The same rules as the old console's Position sizer (lib/sizer.js sizeTrade / sizeFuture, the hold
// types in lib/holdTypes.js), on one row of inputs and one answer: the size, the test that set it,
// and what it does to the book. NLV and what the book already carries come from the Risk view
// (lib/bookRisk.js), so the size is checked against the IBKR book, not the old console's.
// Money is USD; a non-US price is shown in its own currency and converted at the rate named.
import { useMemo, useState } from "react";
import { C } from "./theme.js";
import { Card, SLabel, Explainer } from "./ui.jsx";
import { sizeTrade, sizeFuture, sizerRun, SINGLE_NAME_EXEMPT } from "../lib/sizer.js";
import { HOLD_TYPES, HOLD_LABEL, holdSettings, ccyOfSymbol } from "../lib/holdTypes.js";
import { leverageFor } from "../lib/leverage.js";
import { modelledDelta } from "../lib/blackscholes.js";
import { CURRENCIES } from "../lib/fxrates.js";

const LBL = { fontSize: 10.5, fontWeight: 800, color: C.lbl, textTransform: "uppercase", letterSpacing: 0.4 };
const IN = { fontSize: 13, padding: "5px 8px", borderRadius: 7, border: "1.5px solid " + C.bdr, background: C.surf, color: C.text, marginTop: 3, width: "100%", boxSizing: "border-box" };
const BTN = { fontSize: 12.5, fontWeight: 800, padding: "6px 12px", borderRadius: 8, cursor: "pointer", border: "1.5px solid " + C.bdr, background: "transparent", color: C.text };
const usd = (x) => (x == null ? "—" : `${x < 0 ? "−" : ""}$${Math.abs(Math.round(x)).toLocaleString("en-US")}`);
const local = (x, ccy) => { if (x == null) return "—"; const sg = CURRENCIES[ccy]?.sign || ccy; const v = (+x).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }); return sg === "$" ? `$${v}` : `${sg} ${v}`; };
// The hold types' settings: the defaults (lib/holdTypes.js HOLD_DEFAULTS); the old console's own
// Settings card is not read here.
const HS = holdSettings({});
const KINDS = [["stock", "Shares"], ["option", "Option"], ["future", "Future"]];
const UNIT = { stock: "shares", option: "contracts", future: "contracts" };
const num = (v) => (v === "" || v == null || !Number.isFinite(Number(v)) ? null : Number(v));
const Fld = ({ label, children, w }) => <label style={{ ...LBL, minWidth: 0, flex: w ? `0 0 ${w}px` : "1 1 90px" }}>{label}{children}</label>;

export function SizeTrade({ risk }) {
  const [f, setF] = useState({ tkr: "", kind: "stock", right: "C", strike: "", expiry: "", hold: "trade", entry: "", stop: "", dd: "", gap: "", qty: "", month: "" });
  const set = (k) => (e) => setF(x => ({ ...x, [k]: e.target.value }));
  const [got, setGot] = useState(null);   // { px, greek, fut, cat, root, kind }
  const [note, setNote] = useState(null);
  const [busy, setBusy] = useState(false);
  const [logged, setLogged] = useState(null);
  const root = f.tkr.trim().toUpperCase();
  const ready = !!root && (f.kind !== "option" || (num(f.strike) > 0 && /^\d{4}-\d{2}-\d{2}$/.test(f.expiry)));

  const look = async () => {
    if (!ready) return;
    setBusy(true); setNote(null); setLogged(null);
    const out = { root, kind: f.kind, px: null, greek: null, fut: null, cat: null };
    try {
      if (f.kind === "future") {
        const j = await fetch(`/api/atr?future=${encodeURIComponent(root)}`, { credentials: "include" }).then(r => r.json());
        out.fut = j?.ok ? j : null;
        out.px = j?.atr?.atr != null ? { atr: j.atr.atr, atrPct: j.atr.atrPct, price: j.front?.price ?? j.atr.lastClose ?? null, name: j.name ?? j.atr.name ?? null } : null;
        if (!j?.ok) setNote(j?.reason || `${root} did not resolve as a future`);
        if (j?.ok) setF(x => ({ ...x, month: j.front?.code || j.months?.[0]?.code || "" }));
      } else {
        const catQ = f.kind === "option" ? `catalyst=${encodeURIComponent(root)}&expiry=${encodeURIComponent(f.expiry)}&kind=option` : `catalyst=${encodeURIComponent(root)}&kind=stock`;
        const catP = fetch(`/api/flex-sync?${catQ}`, { credentials: "include" }).then(r => (r.ok ? r.json() : null)).catch(() => null);
        const a = await fetch(`/api/atr?tickers=${encodeURIComponent(root)}`, { credentials: "include" }).then(r => r.json());
        const hit = a?.[root];
        if (hit?.status === "ok") out.px = { atr: hit.atr, atrPct: hit.atrPct, price: hit.lastClose ?? null, name: hit.name ?? null };
        else setNote(`no ATR for ${root}: ${hit?.status || "not returned"}`);
        if (f.kind === "option") {
          const key = `${root}|${f.expiry}|${f.right}|${Number(f.strike)}`;
          const g = await fetch(`/api/flex-sync?greeks=${encodeURIComponent(key)}`, { credentials: "include" }).then(r => r.json());
          const row = g?.greeks?.[key];
          if (g?.spots?.[root] != null && out.px) out.px.price = g.spots[root];
          out.greek = row ? { delta: row.delta, mark: row.mark ?? row.bid ?? null, asOf: g.asOf || null } : null;
          if (!row) setNote(n => n || `no greeks for ${root} ${f.expiry} ${f.strike}${f.right}`);
        }
        // A currency the book does not hold yet has no rate in the Risk view: read today's close.
        const c = ccyOfSymbol(root), ySym = CURRENCIES[c]?.symbol;
        if (c !== "USD" && ySym && !(risk?.fx || []).some(x => x.currency === c && x.rate > 0)) {
          const q = await fetch(`/api/atr?tickers=${encodeURIComponent(ySym)}`, { credentials: "include" }).then(r => r.json()).catch(() => null);
          if (q?.[ySym]?.lastClose > 0) out.fx = { rate: q[ySym].lastClose, source: `${ySym} last close` };
        }
        const cat = await catP;
        out.cat = cat?.ok ? cat : null;
      }
    } catch (e) { setNote(String(e.message || e)); }
    setGot(out); setBusy(false);
  };

  const nlv = risk?.nlv ?? null;
  const ccy = got?.kind === "future" ? "USD" : ccyOfSymbol(got?.root);
  const held$ = (risk?.fx || []).find(x => x.currency === ccy && x.rate > 0);
  const rate = ccy === "USD" ? 1 : held$?.rate ?? got?.fx?.rate ?? CURRENCIES[ccy]?.pegRate ?? null;
  const rateSrc = ccy === "USD" ? null : held$?.source || got?.fx?.source || (CURRENCIES[ccy]?.pegRate ? "published peg" : null);
  const fx = rate > 0 ? 1 / rate : null;
  const held = (risk?.exposure?.names || []).find(n => n.root === got?.root) || null;
  const hs = HS;

  const res = useMemo(() => {
    const hold = { type: f.hold, entry: num(f.entry), stop: num(f.stop), ddPct: num(f.dd), gapPct: num(f.gap), fx: fx || 1, settings: HS };
    if (!got?.px?.atr || !(nlv > 0)) return null;
    if (got.kind !== "future" && fx == null) return { ok: false, why: `no ${ccy} rate to turn the price into dollars` };
    const common = { nlv, bookDeltaNotional: risk?.exposure?.net ?? 0, entered: num(f.qty), exempt: SINGLE_NAME_EXEMPT, hold,
      underlyingShares: held ? held.shares : 0, underlyingOptions: held ? held.options : 0, underlyingUnpriced: held?.unpriced ?? 0 };
    if (got.kind === "future") {
      const fut = got.fut;
      const month = fut ? (fut.months || []).find(m => m.code === f.month) || fut.front || null : null;
      const r = sizeFuture({ family: fut?.family || got.root, month, front: fut?.front || null, price: month?.price ?? got.px.price, atr: got.px.atr, atrPct: got.px.atrPct, multiplier: fut?.multiplier ?? null, ...common });
      return r?.ok ? { ...r.chosen, futRes: r } : { ok: false, why: r?.why || "the future could not be sized" };
    }
    let delta = got.greek?.delta ?? null, deltaSource = delta != null ? "exchange" : null;
    if (got.kind === "option" && delta == null && got.greek?.mark > 0 && got.px.price > 0) {
      const m = modelledDelta({ S: got.px.price, K: Number(f.strike), expiry: f.expiry, mark: got.greek.mark, right: f.right });
      if (m) { delta = m.delta; deltaSource = "modelled"; }
    }
    const lv = got.kind === "stock" ? leverageFor(got.root) : null;
    return sizeTrade({ kind: got.kind, symbol: got.kind === "option" ? `${got.root} ${f.expiry} ${f.right}${f.strike}` : got.root,
      price: got.px.price, atr: got.px.atr, atrPct: got.px.atrPct, delta, mark: got.greek?.mark ?? null, deltaSource, expiry: got.kind === "option" ? f.expiry : null,
      catalysts: got.cat?.macro || null, asOf: got.greek?.asOf ?? null, fx, ...(lv ? { leverage: lv.factor, underlying: lv.underlying, reset: lv.reset, name: got.px.name } : {}), ...common });
  }, [got, nlv, fx, ccy, risk, f.qty, f.month, f.strike, f.expiry, f.right, f.hold, f.entry, f.stop, f.dd, f.gap, held]);

  const logRun = async () => {
    const run = sizerRun(res, { window: got?.cat?.log || null, future: res?.futRes || null });
    if (!run) return;
    try {
      const r = await fetch("/api/flex-sync?sizer=1", { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ run }) });
      setLogged(r.ok ? "logged: matched to the fill when IBKR reports it" : "not logged");
    } catch { setLogged("not logged"); }
  };

  const unit = UNIT[got?.kind || f.kind];
  const size = res?.ok ? (res.size ?? null) : null;
  const pctNlv = (v) => (v != null && nlv > 0 ? `${((v / nlv) * 100).toFixed(1)}% of NLV` : "");

  return (
    <Card>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap", alignItems: "baseline" }}>
        <SLabel style={{ marginBottom: 6 }}>Size a trade</SLabel>
        <span style={{ fontSize: 11.5, color: C.muted }}>{nlv ? `against NLV ${usd(nlv)} and the book as held` : "waiting for NLV"}</span>
      </div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "flex-end" }}>
        <Fld label="Ticker"><input id="sz-tkr" value={f.tkr} onChange={set("tkr")} onKeyDown={e => e.key === "Enter" && look()} placeholder="e.g. AVGO, 0981.HK, MES" style={IN} /></Fld>
        <Fld label="Type"><select id="sz-kind" value={f.kind} onChange={e => { set("kind")(e); setGot(null); }} style={IN}>{KINDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Fld>
        {f.kind === "option" && <Fld label="Right" w={78}><select value={f.right} onChange={set("right")} style={IN}><option value="C">Call</option><option value="P">Put</option></select></Fld>}
        {f.kind === "option" && <Fld label="Strike" w={82}><input id="sz-strike" value={f.strike} inputMode="decimal" onChange={set("strike")} style={IN} /></Fld>}
        {f.kind === "option" && <Fld label="Expiry" w={150}><input id="sz-exp" type="date" value={f.expiry} onChange={set("expiry")} style={IN} /></Fld>}
        <Fld label="Hold"><select id="sz-hold" value={f.hold} onChange={set("hold")} style={IN}>{HOLD_TYPES.map(t => <option key={t} value={t}>{HOLD_LABEL[t]}</option>)}</select></Fld>
        {f.hold === "trade" && <Fld label="Stop" w={86}><input id="sz-stop" value={f.stop} inputMode="decimal" onChange={set("stop")} placeholder={`${hs.atrMult}× ATR`} style={IN} /></Fld>}
        {f.hold === "long" && <Fld label="Bad case %" w={90}><input value={f.dd} inputMode="decimal" onChange={set("dd")} placeholder="default" style={IN} /></Fld>}
        {f.hold === "event" && <Fld label="Gap %" w={80}><input value={f.gap} inputMode="decimal" onChange={set("gap")} placeholder="avg" style={IN} /></Fld>}
        <Fld label="I plan" w={80}><input id="sz-qty" value={f.qty} inputMode="numeric" onChange={set("qty")} placeholder="qty" style={IN} /></Fld>
        <button id="sz-go" style={{ ...BTN, opacity: ready ? 1 : 0.5 }} disabled={!ready || busy} onClick={look}>{busy ? "Sizing…" : "Size it"}</button>
      </div>
      {got?.kind === "future" && got.fut?.months?.length > 0 && (
        <div style={{ marginTop: 6, maxWidth: 360 }}><Fld label="Contract month"><select value={f.month} onChange={set("month")} style={IN}>{got.fut.months.map(m => <option key={m.code} value={m.code}>{m.label} ({m.code}){m.price != null ? ` · ${m.price.toFixed(2)}` : ""}</option>)}</select></Fld></div>
      )}
      {note && <div style={{ fontSize: 12, color: C.amber, marginTop: 8 }}>{note}</div>}

      {res && !res.ok && <div style={{ fontSize: 13, color: C.amber, marginTop: 10 }}>{res.why}</div>}
      {res?.ok && (
        <div style={{ marginTop: 12, display: "grid", gap: 10 }}>
          <div style={{ display: "flex", gap: 18, flexWrap: "wrap", alignItems: "baseline" }}>
            <div><div style={LBL}>Size</div><div style={{ fontSize: 26, fontWeight: 900, color: C.text }}>{size ?? "—"} <span style={{ fontSize: 14, fontWeight: 700, color: C.muted }}>{unit}</span></div></div>
            <div><div style={LBL}>Set by</div><div style={{ fontSize: 14, fontWeight: 800, color: C.text }}>{res.binding || "—"}</div></div>
            <div><div style={LBL}>{got.kind === "option" ? "Premium" : "Cost"}</div><div style={{ fontSize: 14, fontWeight: 800 }}>{usd(res.premium)} <span style={{ fontSize: 11.5, color: C.muted, fontWeight: 400 }}>{pctNlv(res.premium)}</span></div></div>
            <div><div style={LBL}>One ATR against</div><div style={{ fontSize: 14, fontWeight: 800 }}>{usd(res.riskAtSize)} <span style={{ fontSize: 11.5, color: C.muted, fontWeight: 400 }}>{pctNlv(res.riskAtSize)}</span></div></div>
            {res.book && <div><div style={LBL}>Book after</div><div style={{ fontSize: 14, fontWeight: 800, color: res.pastCeiling ? C.red : res.pastTarget ? C.amber : C.text }}>{res.book.after ?? res.book.before}× NLV <span style={{ fontSize: 11.5, color: C.muted, fontWeight: 400 }}>target {res.book.target}× · ceiling {res.book.ceiling}×</span></div></div>}
          </div>
          {res.entered != null && <div style={{ fontSize: 12.5, color: res.enteredMultiple > 1 ? C.amber : C.muted }}>You plan <b>{res.entered}</b>: {res.enteredMultiple != null ? `${res.enteredMultiple}× the rule's size` : "—"}</div>}
          <Explainer rows={[
            ...(ccy !== "USD" ? [["Currency", `Budgets and per-share figures in the tests are USD; the price is in ${ccy}`]] : []),
            ...(res.tests || []).map(t => [t.name, `${t.size ?? "—"}${t.binds ? " · sets the size" : ""}${t.detail ? ` · ${t.detail}` : ""}`, t.binds ? C.text : undefined]),
            ["Price", `${local(res.price ?? got.px.price, ccy)}${ccy !== "USD" && rate ? ` (= $${((res.price ?? got.px.price) / rate).toFixed(2)} at ${rate} ${ccy} per $, ${rateSrc || "source unknown"})` : ""} · ATR ${local(res.atr ?? got.px.atr, ccy)}${got.px.name ? ` · ${got.px.name}` : ""}`],
            ...(got.kind === "option" ? [["Delta", res.delta != null ? `${(+res.delta).toFixed(2)}${got.greek?.delta == null ? " (modelled from the mark)" : ""}` : "—"]] : []),
            ...(res.catalysts?.note ? [["Before expiry", res.catalysts.note]] : []),
          ]} />
          {(res.warnings || []).length > 0 && <div style={{ display: "grid", gap: 3 }}>{res.warnings.map((w, i) => <div key={i} style={{ fontSize: 12, color: C.amber }}>{String(w)}</div>)}</div>}
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <button style={BTN} onClick={logRun}>Log this size</button>
            <span style={{ fontSize: 11.5, color: C.muted }}>{logged || "Logged sizes are matched to IBKR's fills: rule size vs what was done"}</span>
          </div>
        </div>
      )}
    </Card>
  );
}
