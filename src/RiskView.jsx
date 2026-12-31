// src/RiskView.jsx — the Book's Risk view (Book redesign B4, 27 Dec 2026): allocation against the
// regime's targets, what the hedges pay if QQQ drops, and what the book is carrying per name.
// Reads /api/flex-sync?book2=risk (lib/bookRisk.js), built on the book IBKR's statement makes.
// Every figure is USD; a position in another currency is converted at the rate named in the
// currency line, and a line with no rate is listed, never summed. Private: the signed-in session.
import { useEffect, useMemo, useState } from "react";
import { C, alpha } from "./theme.js";
import { Card, SLabel, Explainer } from "./ui.jsx";
import { postureGrid, blendedPosture } from "../lib/plan.js";
import { targetsFrom, versus } from "../lib/bookRisk.js";
import { regimeName } from "../lib/regimeNames.js";
import { SizeTrade } from "./SizeTrade.jsx";

const LBL = { fontSize: 10.5, fontWeight: 800, color: C.lbl, textTransform: "uppercase", letterSpacing: 0.4 };
const BOOK_LABEL = { core: "Core", tactical: "Tactical", hedge: "Hedges", income: "Income", cash: "Cash", unlabelled: "Unlabelled" };
const BOOK_COLOR = { core: C.blue, tactical: C.amber, hedge: C.red, income: C.green, cash: C.muted, unlabelled: C.muted };
const usd = (x, sign = false) => (x == null ? "—" : `${x < 0 ? "−" : sign && x > 0 ? "+" : ""}$${Math.abs(Math.round(x)).toLocaleString("en-US")}`);
const pct = (x, sign = false) => (x == null ? "—" : `${x < 0 ? "−" : sign && x > 0 ? "+" : ""}${Math.abs(x).toFixed(1)}%`);
const upDown = (x) => (x == null ? C.muted : x < 0 ? C.red : x > 0 ? C.green : C.mid);
const BTN = { fontSize: 12, fontWeight: 700, padding: "4px 10px", borderRadius: 8, cursor: "pointer", border: "1.5px solid " + C.bdr, background: "transparent", color: C.text };
const TH = { ...LBL, textAlign: "right", padding: "4px 6px", whiteSpace: "nowrap" };
const TD = { textAlign: "right", padding: "5px 6px", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" };

async function fetchRisk(fresh) {
  try {
    const r = await fetch(`/api/flex-sync?book2=risk${fresh ? "&fresh=1" : ""}`, { credentials: "include" });
    const j = await r.json().catch(() => null);
    return j?.ok ? { d: j, err: null } : { d: null, err: j?.why || `the risk view did not load (HTTP ${r.status})` };
  } catch (e) { return { d: null, err: String(e.message || e) }; }
}

function Tile({ label, value, sub, col }) {
  return (
    <div style={{ minWidth: 0 }}>
      <div style={LBL}>{label}</div>
      <div style={{ fontSize: 20, fontWeight: 900, color: col || C.text, marginTop: 2 }}>{value}</div>
      {sub && <div style={{ fontSize: 11.5, color: C.muted, marginTop: 1 }}>{sub}</div>}
    </div>
  );
}

// One book's bar: where it is now, with the target range shaded behind it.
function AllocBar({ a, t }) {
  const scale = Math.max(70, (t?.hi ?? 0) + 5, (a.pct ?? 0) + 5);
  const x = (v) => `${Math.max(0, Math.min(100, (v / scale) * 100))}%`;
  const vs = versus(a.pct, t);
  const vsCol = vs === "in" ? C.green : vs ? C.amber : C.muted;
  return (
    <div style={{ display: "grid", gridTemplateColumns: "86px minmax(0,1fr) 128px", gap: 10, alignItems: "center", padding: "5px 0" }}>
      <b style={{ fontSize: 13, color: C.text }}>{BOOK_LABEL[a.book]}</b>
      <div style={{ position: "relative", height: 16, background: C.inset, borderRadius: 5, overflow: "hidden" }}>
        {t && <div title={`target ${t.lo}–${t.hi}%`} style={{ position: "absolute", left: x(t.lo), width: `calc(${x(t.hi)} - ${x(t.lo)})`, top: 0, bottom: 0, background: alpha(C.green, 0x2a), borderLeft: "1.5px solid " + alpha(C.green, 0x90), borderRight: "1.5px solid " + alpha(C.green, 0x90) }} />}
        <div style={{ position: "absolute", left: 0, width: x(Math.max(0, a.pct ?? 0)), top: 4, bottom: 4, background: BOOK_COLOR[a.book], borderRadius: 3 }} />
      </div>
      <div style={{ fontSize: 12.5, textAlign: "right", whiteSpace: "nowrap" }}>
        <b>{pct(a.pct)}</b> <span style={{ color: C.muted }}>{usd(a.value)}</span>
        {t && <div style={{ fontSize: 11, color: vsCol, fontWeight: 700 }}>{vs === "in" ? "in range" : vs} · target {t.lo}–{t.hi}%</div>}
      </div>
    </div>
  );
}

export function RiskView({ mstate = null, allocations = null, onGo = () => {} }) {
  const [d, setD] = useState(null);
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const [all, setAll] = useState(false);
  // Crypto, its own account (lib/cryptoBook.js): shown beside the IBKR book, added in only when asked.
  const [cx, setCx] = useState(null);
  const [withCrypto, setWithCrypto] = useState(false);
  useEffect(() => { let off = false; fetch("/api/flex-sync?book2=crypto", { credentials: "include" }).then(r => r.json()).then(j => { if (!off) setCx(j?.ok ? j : null); }).catch(() => {}); return () => { off = true; }; }, []);
  const apply = (r) => { setD(r.d); setErr(r.err); };
  const load = async (fresh = false) => { setBusy(true); apply(await fetchRisk(fresh)); setBusy(false); };
  useEffect(() => {
    let off = false;
    fetchRisk(false).then(r => { if (!off) apply(r); });
    return () => { off = true; };
  }, []);

  // The targets: the Plan tab's blended posture for the measured regime and conditions.
  const grid = useMemo(() => (allocations ? postureGrid(allocations) : null), [allocations]);
  const probs = mstate?.regime?.available ? mstate.regime.probs : null;
  const band = mstate?.conditions?.band?.id ?? null;
  const blend = grid ? blendedPosture(grid, probs, band) : null;
  const targets = targetsFrom(blend);

  if (err) return <Card><SLabel>Risk</SLabel><div style={{ fontSize: 13, color: C.amber }}>{err}</div><button style={{ ...BTN, marginTop: 8 }} onClick={() => load(true)}>Try again</button></Card>;
  if (!d) return <Card><SLabel>Risk</SLabel><div style={{ fontSize: 13, color: C.muted }}>Loading the book, its greeks and 6 months of closes…</div></Card>;

  const s10 = d.scenarios.find(s => s.move === -0.1);
  const names = all ? d.exposure.names : d.exposure.names.slice(0, 12);

  return (
    <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 14 }}>
      {/* ── the strip ── */}
      <Card style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 14 }}>
        <Tile label="NLV" value={usd(d.nlv)} sub={d.nav?.asOf ? `IBKR, ${d.nav.asOf}` : (d.nav?.missing ? "not in the statement" : "no NLV yet")} />
        <Tile label="Net exposure, QQQ terms" value={usd(d.exposure.betaNet, true)} sub={`${pct(d.exposure.betaNetPct, true)} of NLV${withCrypto && cx ? ` · with crypto ${usd(d.exposure.net + (cx.totals.perpNotional || 0) + (cx.totals.spotValue || 0), true)} (not beta-weighted)` : ""}`} col={upDown(d.exposure.betaNet)} />
        <Tile label="Gross exposure" value={usd(d.exposure.gross)} sub={`${pct(d.exposure.grossPct)} of NLV${withCrypto && cx ? ` · with crypto ${usd(d.exposure.gross + (cx.totals.perpGross || 0) + (cx.totals.spotValue || 0))}` : ""}`} />
        <Tile label="Hedges pay if QQQ −10%" value={usd(s10?.hedges, true)} sub={s10?.cover != null ? `${Math.round(s10.cover)}% of the book's loss covered` : "—"} col={upDown(s10?.hedges)} />
      </Card>

      {/* ── the sizer: the most-used tool on the old console, on the IBKR book ── */}
      <SizeTrade risk={d} />

      {/* ── currencies: what every figure is in ── */}
      <div style={{ fontSize: 12, color: C.muted, padding: "0 4px" }}>
        <b style={{ color: C.text }}>All figures USD.</b>{" "}
        {d.fx.length ? d.fx.map((f, i) => (
          <span key={f.currency} style={{ color: f.rate == null ? C.red : C.muted }}>{i ? " · " : ""}{f.currency}{f.sign !== f.currency ? ` (${f.sign})` : ""} {f.rate == null ? "no rate: its lines are left out" : `at ${f.rate} per $ (${f.source || "source unknown"})`}</span>
        )) : "Every position is in USD."}
      </div>

      {/* ── allocation ── */}
      <Card>
        <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap", alignItems: "baseline" }}>
          <SLabel style={{ marginBottom: 4 }}>Allocation · now against the regime's target</SLabel>
          <span style={{ fontSize: 11.5, color: C.muted }}>{blend ? `Target: Plan tab, ${regimeName(blend.lead) || blend.lead} lead, ${band} conditions` : "No target: the regime read has not loaded"}</span>
        </div>
        {d.allocation.map(a => <AllocBar key={a.book} a={a} t={targets?.[a.book] || null} />)}
        {d.allocation.find(a => a.book === "cash") && (() => { const c = d.allocation.find(a => a.book === "cash"); return (
          <div style={{ fontSize: 11.5, color: C.muted, marginTop: 4 }}>Cash = NLV less everything invested: broker cash, T-bill ETFs and short-sale proceeds{c.bills ? ` (T-bill ETFs ${usd(c.bills)})` : ""}. Futures carry no capital: exposure only.</div>); })()}
        {d.unvalued.length > 0 && <div style={{ fontSize: 11.5, color: C.amber, marginTop: 4 }}>Not valued (no mark or no rate): {d.unvalued.join(", ")}</div>}
      </Card>

      {/* ── scenarios ── */}
      <Card>
        <SLabel style={{ marginBottom: 6 }}>If QQQ moves · every name by its own beta, options repriced</SLabel>
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
            <thead><tr><th style={{ ...TH, textAlign: "left" }}>QQQ</th><th style={TH}>Book ex-hedges</th><th style={TH}>Hedges</th><th style={TH}>Net</th><th style={TH}>Net % NLV</th><th style={TH}>Covered</th></tr></thead>
            <tbody>{d.scenarios.map(s => (
              <tr key={s.move} style={{ borderTop: "1px solid " + C.bdr }}>
                <td style={{ ...TD, textAlign: "left", fontWeight: 800 }}>{`${s.move < 0 ? "−" : "+"}${Math.round(Math.abs(s.move) * 100)}%`}</td>
                <td style={{ ...TD, color: upDown(s.rest) }}>{usd(s.rest, true)}</td>
                <td style={{ ...TD, color: upDown(s.hedges) }}>{usd(s.hedges, true)}</td>
                <td style={{ ...TD, color: upDown(s.net), fontWeight: 800 }}>{usd(s.net, true)}</td>
                <td style={{ ...TD, color: upDown(s.net) }}>{pct(s.netPct, true)}</td>
                <td style={TD}>{s.cover != null ? `${Math.round(s.cover)}%` : "—"}</td>
              </tr>))}</tbody>
          </table>
        </div>
        {d.excluded.length > 0 && <div style={{ fontSize: 11.5, color: C.amber, marginTop: 6 }}>Left out ({d.excluded.length}): {d.excluded.map(x => `${x.label} (${x.why})`).join(" · ")}</div>}
      </Card>

      {/* ── outside IBKR: crypto ── */}
      {cx && (
        <Card>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap", alignItems: "baseline" }}>
            <SLabel style={{ marginBottom: 6 }}>Outside IBKR · crypto on Hyperliquid</SLabel>
            <label style={{ fontSize: 12.5, display: "flex", gap: 6, alignItems: "center", cursor: "pointer" }}>
              <input id="risk-with-crypto" type="checkbox" checked={withCrypto} onChange={e => setWithCrypto(e.target.checked)} /> Add to the exposure tiles
            </label>
          </div>
          <Explainer rows={[
            ["Worth on the venue", usd(cx.totals.venueValue)],
            ["Perp exposure", `${usd(cx.totals.perpNotional, true)} net · ${usd(cx.totals.perpGross)} gross`],
            ["Spot", `${usd(cx.totals.spotValue)}${cx.totals.spotThin ? ` · ${cx.totals.spotThin} thin, left out` : ""}`],
            ["Nearest liquidation", cx.totals.nearestLiq ? `${cx.totals.nearestLiq.label}: ${(+cx.totals.nearestLiq.pct).toFixed(1)}% away` : "no perp open", cx.totals.nearestLiq && cx.totals.nearestLiq.pct < 15 ? C.amber : undefined],
            ...(cx.wallet?.value != null ? [["Wallet (on chain)", `${usd(cx.wallet.value)} · ${cx.wallet.tokens} token${cx.wallet.tokens === 1 ? "" : "s"}${cx.wallet.unpriced ? ` (${cx.wallet.unpriced} unpriced)` : ""} · snapshot ${String(cx.wallet.at || "").slice(0, 10)} · listed in Positions`]] : []),
            ["Not in", "NLV, allocation or the QQQ scenarios above: a separate account, and crypto has no stable beta to QQQ"],
          ]} />
        </Card>
      )}

      {/* ── the hedges held ── */}
      <Card>
        <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap", alignItems: "baseline" }}>
          <SLabel style={{ marginBottom: 6 }}>Hedges held</SLabel>
          <button style={BTN} onClick={() => onGo("insurance")}>Regime playbook ›</button>
        </div>
        {d.hedges.length ? (
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
              <thead><tr><th style={{ ...TH, textAlign: "left" }}>Hedge</th><th style={TH}>Worth now, USD</th><th style={TH}>QQQ −10%</th><th style={TH}>Most at expiry</th><th style={TH}>Beta</th></tr></thead>
              <tbody>{d.hedges.map(h => (
                <tr key={h.id} style={{ borderTop: "1px solid " + C.bdr }}>
                  <td style={{ ...TD, textAlign: "left", whiteSpace: "normal" }}><b>{h.label}</b>{h.currency !== "USD" && <span style={{ color: C.muted }}> · {h.currency} → USD</span>}{h.excluded && <div style={{ fontSize: 11, color: C.amber }}>{h.excluded}</div>}</td>
                  <td style={TD}>{usd(h.value)}</td>
                  <td style={{ ...TD, color: upDown(h.at10) }}>{usd(h.at10, true)}</td>
                  <td style={TD}>{h.maxValue != null ? usd(h.maxValue) : "open-ended"}</td>
                  <td style={TD}>{h.beta ?? "—"}</td>
                </tr>))}</tbody>
            </table>
          </div>
        ) : <div style={{ fontSize: 13, color: C.muted }}>No position is in the Hedges book. Set a position's book in Positions › drawer.</div>}
      </Card>

      {/* ── exposure by name ── */}
      <Card>
        <SLabel style={{ marginBottom: 6 }}>Exposure by name · net {usd(d.exposure.net, true)} ({pct(d.exposure.netPct, true)} of NLV)</SLabel>
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
            <thead><tr><th style={{ ...TH, textAlign: "left" }}>Name</th><th style={TH}>Delta, USD</th><th style={TH}>% NLV</th><th style={TH}>Beta</th><th style={TH}>QQQ terms, USD</th></tr></thead>
            <tbody>{names.map(n => (
              <tr key={n.root} style={{ borderTop: "1px solid " + C.bdr }}>
                <td style={{ ...TD, textAlign: "left" }}><b>{n.root}</b>{n.currency !== "USD" && <span style={{ color: C.muted }}> · {n.currency} → USD</span>} <span style={{ color: C.muted, fontSize: 11 }}>{n.books.map(b => BOOK_LABEL[b] || b).join(", ")}</span>{n.unpriced ? <span style={{ color: C.amber, fontSize: 11 }}> · {n.unpriced} unpriced</span> : null}</td>
                <td style={{ ...TD, color: upDown(n.deltaNotional) }}>{usd(n.deltaNotional, true)}</td>
                <td style={TD}>{pct(n.pct, true)}</td>
                <td style={TD}>{n.beta ?? "—"}</td>
                <td style={{ ...TD, color: upDown(n.betaNotional) }}>{usd(n.betaNotional, true)}</td>
              </tr>))}</tbody>
          </table>
        </div>
        {d.exposure.names.length > 12 && <button style={{ ...BTN, marginTop: 8 }} onClick={() => setAll(x => !x)}>{all ? "Top 12" : `All ${d.exposure.names.length}`}</button>}
      </Card>

      {/* ── how to read it ── */}
      <Card>
        <Explainer rows={[
          ["Allocation", "Each book's value ÷ NLV. Bar = now, green band = the Plan tab's target range. Shorts count negative"],
          ["Targets", "Core = long-term holds · Tactical = deployment-ready · Hedges = insurance · Income · Cash"],
          ["Exposure", "Delta × price × size, in USD. QQQ terms = × each name's 60-day beta to QQQ"],
          ["Scenario", "QQQ moves; each name moves beta × that; option legs repriced at their own implied vol"],
          ["Crash caveat", "Correlations rise in a crash: credit and non-US hedges usually pay more than shown"],
          ["Currencies", "Converted to USD at the rate named above; a line with no rate is listed, not summed"],
          ["Sources", `Book: IBKR statement ${d.asOf || "—"} · greeks: ${d.greeks?.source || "none"} · closes: ${d.closes?.date || "—"}`],
        ]} />
        <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap", alignItems: "center" }}>
          <button style={BTN} disabled={busy} onClick={() => load(true)}>{busy ? "Refreshing…" : "Refresh"}</button>
          <span style={{ fontSize: 11.5, color: C.muted }}>Built {new Date(d.at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}{d.cached ? " (cached)" : ""}</span>
        </div>
      </Card>
    </div>
  );
}
