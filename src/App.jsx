import { useState, useEffect, useCallback, useMemo, useRef, lazy, Suspense } from "react";
import { C, P, THEMES, DEFAULT_THEME, THEME_KEY } from "./theme.js";
import { Btn, TabErrorBoundary } from "./ui.jsx";
import { cacheLoad, cacheSave } from "./cache.js";
import { InterventionToggle, FedPathCard, UsfrSecYieldForm, IsmEntryPanel, RecessionEntryPanel } from "./pages/editors.jsx";
import { liveCashYield, fillLiveRates } from "./pages/cash.js";
import { INS_RANK_KEY, INCOME_RANK_KEY, rankKeyFor, byRank } from "./pages/ranking.js";
import { GlobalPlaybook, SouthboundPanel, KoreaManualEntry } from "./pages/TodayPage.jsx";
import { PB_REGIONS } from "./pages/regions.js";
import { ASSETS } from "../lib/assets.js";
import { REGIMES, REGIME_PALETTE } from "../lib/regimes.js";
import { regimeName } from "../lib/regimeNames.js";
import { GoBar, GoKey } from "./GoBar.jsx";
import { viewFromHash, hashForView } from "../lib/goCommands.js";
import { useNewVersion } from "./useNewVersion.js";
import { PAGES, VIEWS, pageOf } from "./pages/nav.js";
import { pendingReconciliations, reconStats } from "../lib/recon.js";
import {  } from "../lib/regimeProb.js";

import { STATUS, BAND_STATUS, creditStatus } from "../lib/status.js";
import { computeMarketState, stateLogRow } from "../lib/marketState.js";
import { StateView } from "./MarketState.jsx";
import { useJobHealth, jobHealthNote } from "./jobHealth.js";
import { expectedRank } from "../lib/plan.js";

import { measuredAxes, axesLogRow } from "../lib/quadrant.js";
import { handKeptLedger } from "../lib/ledger.js";
import { newerKofia } from "../lib/handEntry.js";
import CALENDAR from "../data/calendar.json";
import { FED_LANGUAGE_STATUS } from "../lib/fedLanguage.js";
import { RECESSION_SOURCES, mergeRecessionSources, CONSENSUS_VINTAGE, FALLBACK_REGIMES, regimeSnapshot, regimeLogRow, RECESSION_SOURCE_CADENCE, ANNOUNCED_PRINTS, LABOR_ANNOUNCED } from "../lib/regimeEngine.js";

import { nextMeetingOdds } from "../lib/fedpath.js";
import HOLIDAYS from "../data/holidays.json";
import { SEC_YIELDS } from "../lib/cashyield.js";
  // one map, shared with the trade console
import { dubaiEtStamp } from "../lib/timeFmt.js";

// A page's own panel loads when the page opens, not with the dashboard: Today paints without the
// Console's or Gamma's code. Each is its own chunk; the Suspense fallback sits inside the tab's
// error boundary, so a chunk that fails to load shows that tab's error, not a blank page.
const named = (load, name) => lazy(() => load().then(m => ({ default: m[name] })));
const TradeConsole  = named(() => import("./TradeConsole.jsx"), "TradeConsole");
const GexPanel      = named(() => import("./GexPanel.jsx"), "GexPanel");
const LevelTape     = named(() => import("./LevelTape.jsx"), "LevelTape");
const FlowPanel     = named(() => import("./FlowPanel.jsx"), "FlowPanel");
const RatiosPanel   = named(() => import("./RatiosPanel.jsx"), "RatiosPanel");
const CalendarPanel = named(() => import("./CalendarPanel.jsx"), "CalendarPanel");
const TickerPanel   = named(() => import("./TickerPanel.jsx"), "TickerPanel");
const MlsPanel      = named(() => import("./MlsPanel.jsx"), "MlsPanel");
const BookBlotter   = named(() => import("./BookBlotter.jsx"), "BookBlotter");
const RiskView      = named(() => import("./RiskView.jsx"), "RiskView");
const ResultsView   = named(() => import("./ResultsView.jsx"), "ResultsView");
const PipelineView  = named(() => import("./PipelineView.jsx"), "PipelineView");
const TodayPanel    = named(() => import("./TodayPanel.jsx"), "TodayPanel");
const UaeIncomePanel = named(() => import("./UaeIncomePanel.jsx"), "UaeIncomePanel");
const NoiseBandPanel = named(() => import("./NoiseBandPanel.jsx"), "NoiseBandPanel");
const PlanView      = named(() => import("./PlanView.jsx"), "PlanView");
const OpsPage       = named(() => import("./pages/OpsPage.jsx"), "OpsPage");
const DriversPage   = named(() => import("./pages/MarketsPage.jsx"), "DriversPage");
const HedgesView    = named(() => import("./pages/RiskPage.jsx"), "HedgesView");
const IncomeView    = named(() => import("./pages/RiskPage.jsx"), "IncomeView");
const ResearchPage  = named(() => import("./pages/ResearchPage.jsx"), "ResearchPage");
const AlertsPage    = named(() => import("./pages/AlertsPage.jsx"), "AlertsPage");













// A3 — auto-suggest the Insurance phase from the VIX term-structure regime + the OAS 20-obs trend.
//   BACKWARDATION → Liquidity Phase (front above back; stress / forced selling).
//   CONTANGO + OAS off its lows and rolling over → Recovery (credit stabilising AFTER a widening).
//   CONTANGO + OAS calm/tight → Pre-Crash (the accumulation window).
//   FLAT → regime transition; no confident call, leave the user's selection alone.
// The OAS 20-obs change is the discriminator between Pre-Crash and Recovery — both read contango, but
// recovery follows a widening and pre-crash does not. Suggestion only; the user can pin (see A3 banner).
function suggestInsurancePhase(volTerm, oasSeries) {
  if (!volTerm?.available || !volTerm.regime) return null;
  if (volTerm.regime === "BACKWARDATION") return { phase: "liquidity", why: "VIX backwardation — front above back; a stress / forced-selling regime" };
  if (volTerm.regime === "FLAT") return null; // transition — don't override a manual read
  const vals = (oasSeries || []).map(x => (typeof x === "number" ? x : (x?.value ?? x?.oas ?? null))).filter(v => v != null);
  if (vals.length >= 6) {
    const last = vals[vals.length - 1];
    const back = vals[Math.max(0, vals.length - 21)];
    const widened = last - back; // OAS units (percentage points); positive = wider than ~20 obs ago
    if (widened >= 0.2) return { phase: "recovery", why: `VIX contango + credit stabilising after a widening (OAS +${widened.toFixed(2)} over ~20 obs)` };
  }
  return { phase: "preCrash", why: "VIX contango + credit calm — the accumulation window" };
}


// ─── PORTFOLIO POSTURE ────────────────────────────────────────────────────────
// Fund-manager allocation framework. Keyed by regime (activeRegime.id); "baseline"
// is the fallback. Methodology: volatility-adjusted risk contribution per bucket,
// regime-specific correlation structure, hardcoded 25% cash floor (no employment
// income). Stage tracker (below) is driven separately by the live signal + manual
// toggles — allocations = regime, stages = where we are in the cycle.
const POSTURE_ALLOCATIONS = {
  baseline: {
    cash:            { range: "55–65%", status: "HOLD",       note: "Core liquidity. Floor: never below 25%. Current optimal hold: USFR (WisdomTree Floating Rate Treasury ETF) for bulk — yield resets weekly, tracks T-bill/Fed funds, currently {{CASH}} annualized. SGOV for trading-ready portion — marginally lower yield but identical liquidity. IBKR cash sweep for active trading float (tracks Fed funds less a spread) — automatic, zero friction. UAE bank account for AED living expenses only. Do not hold investment capital in bank accounts earning 2-3%." },
    insurance:       { range: "0–3%",   status: "PREPARE",    note: "Insurance is cheap now (VIX <20). Begin sizing positions. Don't activate yet." },
    income:          { range: "8–12%",  status: "HOLD",       note: "Regime-agnostic yield plays. Pipelines, utilities, dividend aristocrats." },
    longTermHolds:   { range: "15–20%", status: "HOLD",       note: "AI infrastructure hardware. Quality compounders. Hold through volatility." },
    deploymentReady: { range: "5–10%",  status: "WATCH",      note: "Stage-gated. Do not deploy until Stage 4 triggered." },
    categoryNote:    "AI infrastructure hardware (semiconductors, compute) and highest-quality compounders with pricing power.",
  },
  stag: {
    cash:            { range: "50–60%", status: "HOLD",       note: "Preserve optionality. Real yield eroding in real terms but cash dominates over equity drawdowns. Hold USFR — floating rate resets weekly, so it earns {{CASH}} now and more if the Fed keeps tightening. Do not rotate out of USFR until a Fed pivot is confirmed. Bank AED expenses only." },
    insurance:       { range: "8–15%",  status: "ACTIVATE",   note: "Gold miners, GLD, put spreads. TLT is a trap in stagflation — avoid bonds here." },
    income:          { range: "12–18%", status: "ACCUMULATE", note: "Pipelines and utilities with inflation pass-through contracts. Real asset income only." },
    longTermHolds:   { range: "12–18%", status: "HOLD",       note: "Hardware only. Avoid high-multiple software — multiples compress with sticky inflation." },
    deploymentReady: { range: "0–5%",   status: "PAUSE",      note: "Do not deploy into stagflation. Wait for regime shift before adding exposure." },
    categoryNote:    "AI infrastructure hardware only (ASML, AVGO, AMAT). No software adds until regime clears.",
  },
  def: {
    cash:            { range: "60–70%", status: "HOLD",       note: "Cash is king in deflation — purchasing power rises as prices fall. Hold USFR until Fed pivot signal confirmed, then rotate immediately: USFR → IEF (7-10yr Treasuries) on pivot day. IEF appreciates ~7-8% per 100bps of cuts on top of coupon. TLT for more aggressive duration play if deflation is deep. Do NOT rotate to IEF/TLT before pivot confirmation — in crash onset, USFR stays put and earns yield while you wait." },
    insurance:       { range: "10–18%", status: "ACTIVATE",   note: "TLT and SPY puts dominate. Gold moderate. Miners underperform until Fed pivots." },
    income:          { range: "8–12%",  status: "SELECTIVE",  note: "Dividend aristocrats with 20+ year track records only. Avoid high-yield — default risk spikes." },
    longTermHolds:   { range: "8–12%",  status: "REDUCE",     note: "Equity multiples compress in deflation. Hold only highest-conviction names. Trim speculative." },
    deploymentReady: { range: "0–3%",   status: "PAUSE",      note: "Near zero deployment. This is the crash phase — preserve cash for Stage 4 entry." },
    categoryNote:    "Highest-quality compounders with pricing power and zero leverage only. No new positions.",
  },
  ref: {
    cash:            { range: "25–35%", status: "DEPLOY",     note: "Pivot confirmed — cash is now a drag in real terms as rates fall and yield compresses. Execute rotation immediately: (1) Sell USFR — yield collapsing as rates cut. (2) Buy IEF same day — captures rate duration appreciation. (3) Begin Stage 4 equity deployment 30-60 days after first cut — software sleeve first, then hardware. (4) Maintain 25% cash floor throughout — deploy into equities from IEF proceeds as positions fill. UAE banks lag Fed cuts by 1-2 months — briefly check FAB/Emirates NBD term deposit rates post-pivot, may briefly exceed T-bill yields." },
    insurance:       { range: "0–3%",   status: "REDUCE",     note: "Roll off puts as VIX normalises. Minimal insurance — you want exposure, not hedges." },
    income:          { range: "12–18%", status: "ACCUMULATE", note: "REITs and dividend growers re-rate on rate cuts. Best income regime." },
    longTermHolds:   { range: "25–35%", status: "ACCUMULATE", note: "Full AI infrastructure stack — hardware and software. Growth names re-rate on cuts." },
    deploymentReady: { range: "20–30%", status: "ACTIVATE",   note: "Stage 4 deployment window. Software sleeve first, then hardware fills. ARM adds $360–375." },
    categoryNote:    "Full AI infrastructure stack: hardware (ASML, AVGO, AMAT, ARM) + software (NOW, DDOG, CRWD, PLTR, SNOW). Drift to 50/50 by mid-2027.",
  },
  inf: {
    cash:            { range: "40–50%", status: "HOLD",       note: "Cash erodes in real terms but maintains optionality. Hold USFR — floating rate captures elevated yield. Do not extend duration into TLT/IEF — inflation persistence means rates stay higher for longer. Monitor for debasement signals: Fed balance sheet expanding + CPI sticky above 4% = begin building BTC and gold positions from cash. Maintain floor." },
    insurance:       { range: "5–10%",  status: "HOLD",       note: "Gold and BTC as debasement hedges. Not crash insurance — monetary system insurance." },
    income:          { range: "15–20%", status: "ACCUMULATE", note: "Pipelines and energy infrastructure with inflation escalator contracts. Highest income allocation of any regime." },
    longTermHolds:   { range: "15–20%", status: "SELECTIVE",  note: "Names with hard pricing power only. Avoid pure software multiples — rate pressure compresses them." },
    deploymentReady: { range: "5–10%",  status: "SELECTIVE",  note: "Selective only. Real asset adjacent tech and commodity-linked names with pricing power." },
    categoryNote:    "Pricing power names only: AVGO, ASML, AMAT. Avoid high-multiple software. Add energy-adjacent infrastructure.",
  },
};
const POSTURE_BUCKET_META = [
  { key:"cash",            name:"Cash",             icon:"💵", sub:"dry powder · 25% floor" },
  { key:"insurance",       name:"Insurance",        icon:"🛡️", sub:"active hedges · links to Insurance tab", link:"insurance" },
  { key:"income",          name:"Income",           icon:"💰", sub:"regime-ranked yield · links to Income tab", link:"income" },
  { key:"longTermHolds",   name:"Long-term holds",  icon:"🏛️", sub:"core conviction positions" },
  { key:"deploymentReady", name:"Deployment ready", icon:"🚀", sub:"stage-gated adds" },
];
const POSTURE_STATUS = {
  HOLD:       { color:P.gray500, bg:C.inset, bdr:P.gray200 },
  PREPARE:    { color:C.blue, bg:C.blBg, bdr:C.blBdr },
  WATCH:      { state:"WATCH" },
  ACTIVATE:   { state:"BENIGN" },
  ACCUMULATE: { state:"BENIGN" },
  DEPLOY:     { state:"BENIGN" },
  SELECTIVE:  { state:"WATCH" },
  REDUCE:     { color:P.amber700, bg:C.oBg, bdr:P.orange200 },
  PAUSE:      { state:"DANGER" },
};
// A status resolved to its colours. Half the table names a STATUS token rather than colours, and
// reading `.color` off those gave undefined — the Activate / Accumulate / Pause cards drew no accent.
const postureTone = (s) => { const x = POSTURE_STATUS[s] || POSTURE_STATUS.HOLD; return x.state ? STATUS[x.state] : x; };

// ─── INCOME PLAYS ─────────────────────────────────────────────────────────────
const INCOME_PLAYS = [
  {
    rank:1, defRank:5, refRank:5, infRank:1, category:"Energy Pipelines / MLPs", icon:"🛢️", yieldRange:"5–9%", stagProof:true,
    color:P.amber700, bg:C.aBg,
    why:"Toll-road model — fee-based contracts insulated from commodity price swings. AI data center power demand driving new gas pipeline demand. Pass inflation through contract escalators.",
    globalNote:"Canadian & HK holders: use AMLP ETF to avoid K-1 tax form complexity. US withholding on distributions varies — check with local tax advisor.",
    risks:"MLPs issue K-1 tax forms (complex for international filers). Distribution cuts possible in severe oil crashes.",
    tickers:[
      {t:"EPD",  name:"Enterprise Products Partners", yield:"6.8%", note:"27 consecutive distribution increases. A- credit. Best in class."},
      {t:"ET",   name:"Energy Transfer",              yield:"7.5%", note:"Largest US midstream network. Higher yield, more leverage."},
      {t:"MPLX", name:"MPLX LP",                     yield:"8.1%", note:"Marathon Petroleum subsidiary. Highest yield of majors."},
      {t:"KMI",  name:"Kinder Morgan",               yield:"5.2%", note:"C-corp structure — no K-1. Better for international accounts."},
      {t:"AMLP", name:"Alerian MLP ETF",             yield:"7.2%", note:"ETF wrapper avoids K-1. Best for HK/Canada holders."},
      {t:"ENB",  name:"Enbridge (TSX/NYSE)",         yield:"5.0%", note:"30+ consecutive dividend increases. ~5% yield. 98% contracted. Best-in-class pipeline income. 15% Canadian withholding tax."},
      {t:"ADNOCGAS.AE", name:"ADNOC Gas (ADX)",      yield:"5.0%", note:"UAE energy infrastructure. Inflation pass-through. Stable dividends. Zero UAE tax. Check ADX directly for price.", link:"https://www.adx.ae"},
      {t:"0883.HK", name:"CNOOC (HKEX)",             yield:"7.0%", note:"~6-8% yield. Chinese offshore oil. High yield energy income. China geopolitical risk — tactical only. Zero HK withholding tax.", link:"https://www.hkex.com.hk"},
    ],
  },
  {
    rank:2, defRank:3, refRank:1, infRank:3, category:"Triple-Net Lease REITs", icon:"🏪", yieldRange:"4–7%", stagProof:true,
    color:C.blue, bg:C.blBg,
    why:"Tenants pay taxes, insurance, maintenance. Landlord gets pure rental income insulated from rising costs. Long-term leases = predictable cash flows. Monthly payers available.",
    globalNote:"Accessible via IBKR from all your family jurisdictions. 30% US withholding for non-US (15% for Canada under treaty, 30% for HK unless treaty applies).",
    risks:"Rate sensitivity — REIT prices fall when rates rise. Commercial real estate weakens in severe recessions.",
    tickers:[
      {t:"O",    name:"Realty Income",   yield:"5.8%", note:"667 consecutive monthly dividends since 1969. Gold standard."},
      {t:"NNN",  name:"NNN REIT",        yield:"5.7%", note:"35yr dividend increases. 3,500+ retail properties."},
      {t:"WPC",  name:"W.P. Carey",      yield:"5.9%", note:"Industrial + retail + office. International exposure."},
      {t:"STAG", name:"STAG Industrial", yield:"4.3%", note:"Industrial/logistics. Monthly dividend."},
      {t:"EMAAR.AE", name:"Emaar Properties (DFM)", yield:"7.0%", note:"~7% dividend yield. Dominant Dubai developer. Tied to UAE premium property demand. Zero UAE tax. Priced live as EMAAR.AE (Yahoo, DFM).", link:"https://www.dfm.ae"},
    ],
  },
  {
    rank:3, defRank:2, refRank:2, infRank:4, category:"Dividend Aristocrats", icon:"👑", yieldRange:"2.5–5%", stagProof:true,
    color:P.violet800, bg:P.violet50,
    why:"25+ years of consecutive dividend increases. Pricing power means dividends grow with inflation. Capital preservation + income growth.",
    globalNote:"Most accessible globally via IBKR. 15% US withholding for Canada (treaty), 30% for HK. SCHD is the ETF wrapper with quality screening.",
    risks:"Lower current yields than MLPs/REITs. Slower income build but more reliable long-term.",
    tickers:[
      {t:"PG",   name:"Procter & Gamble",              yield:"2.5%", note:"69yr streak. Dividend King."},
      {t:"KO",   name:"Coca-Cola",                      yield:"2.7%", note:"62yr streak. Berkshire's #3."},
      {t:"JNJ",  name:"Johnson & Johnson",              yield:"3.1%", note:"62yr streak. Healthcare moat."},
      {t:"SCHD", name:"Schwab US Dividend Equity ETF",  yield:"3.8%", note:"Best dividend growth ETF. Quality-screened."},
      {t:"VIG",  name:"Vanguard Dividend Appreciation", yield:"1.8%", note:"Dividend growth focus. Lower yield, higher quality."},
      {t:"FTS",  name:"Fortis Inc (TSX/NYSE)",          yield:"3.3%", note:"Utility · 52 consecutive dividend increases. ~3.3% yield. Regulated utility. 15% Canadian withholding tax."},
      {t:"DEWA.AE", name:"DEWA (DFM)",                  yield:"4.5%", note:"Utility · Dubai electricity/water monopoly. ~4-5% yield. Regime-agnostic defensive income. Zero UAE tax. Priced live as DEWA.AE (Yahoo, DFM).", link:"https://www.dfm.ae"},
      {t:"0005.HK", name:"HSBC Holdings (HKEX)",        yield:"6.5%", note:"Financials · ~6-7% yield. Global bank, Asia-focused. Consistent dividends. Zero HK withholding tax.", link:"https://www.hkex.com.hk"},
      {t:"FAB.AE", name:"First Abu Dhabi Bank (ADX)",   yield:"5.5%", note:"Financials · UAE's largest bank. ~5-6% yield. USD-pegged income. Zero UAE tax. Check ADX for price.", link:"https://www.adx.ae"},
      {t:"1299.HK", name:"AIA Group (HKEX)",            yield:"2.0%", note:"Financials · Pan-Asian life insurer. ~2% yield but strong dividend growth. Growing Asian middle class tailwind. Zero HK withholding tax.", link:"https://www.hkex.com.hk"},
      {t:"3070.HK", name:"Hang Seng China High Div ETF", yield:"6.0%", note:"Financials/ETF · Broad HK/China high-dividend exposure. ~5-7% yield. Alternative to individual H-shares. Zero HK withholding tax.", link:"https://www.hkex.com.hk"},
    ],
  },
  {
    rank:4, defRank:6, refRank:3, infRank:2, category:"Covered Call ETFs", icon:"📈", yieldRange:"7–12%", stagProof:false,
    color:C.green, bg:C.gBg,
    why:"Sell calls against existing holdings to generate premium income. Works well in volatile, sideways markets — exactly the stagflationary environment. Non-correlated income.",
    globalNote:"Accessible from all jurisdictions via IBKR. Income treated as ordinary income in most jurisdictions.",
    risks:"You give up upside beyond the strike. Income falls in low-volatility bull markets. Net losers in strong rallies.",
    tickers:[
      {t:"JEPI",  name:"JPMorgan Equity Premium Income", yield:"7.5%",  note:"S&P 500 covered calls. Monthly income."},
      {t:"JEPQ",  name:"JPMorgan Nasdaq Equity Premium", yield:"9.2%",  note:"Nasdaq covered calls. Higher yield."},
      {t:"XYLD",  name:"Global X S&P 500 Covered Call",  yield:"10.5%", note:"At-the-money calls. High income, capped appreciation."},
    ],
  },
  {
    rank:5, defRank:4, refRank:4, infRank:5, category:"Preferred Shares", icon:"💳", yieldRange:"5–8%", stagProof:false,
    color:P.teal700, bg:P.teal50,
    why:"Fixed dividend, senior to common equity, junior to debt. Yielding 6–7% currently. More liquid than bonds.",
    globalNote:"Monthly income. Subject to US withholding. PFF is the most accessible ETF wrapper.",
    risks:"Rate sensitive. Callable risk. Not ideal in rising rate environment.",
    tickers:[
      {t:"PFF",  name:"iShares Preferred & Income Securities", yield:"6.2%", note:"Largest preferred ETF. 500+ holdings."},
      {t:"PFFD", name:"Global X U.S. Preferred ETF",          yield:"6.8%", note:"Monthly income. Lower fee than PFF."},
    ],
  },
  {
    rank:6, defRank:1, refRank:6, infRank:6, category:"Short-Duration / Cash", icon:"💵", yieldRange:"3.5–5%", stagProof:true,
    color:P.gray700, bg:C.inset,
    why:"T-bills yield ~4.2% — risk-free income while you wait for dislocations. Berkshire's $397B strategy. Optionality > chasing yield in uncertain environments.",
    globalNote:"Best for all your family members as safe USD yield. Fully liquid. No withholding tax complexity.",
    risks:"Yield falls when Fed cuts. No capital appreciation. Inflation erodes real returns over time.",
    tickers:[
      {t:"BIL",  name:"SPDR 1-3 Month T-Bill ETF",          rateLinked:true, note:"Safest USD yield. Essentially cash with income."},
      {t:"SGOV", name:"iShares 0-3 Month T-Bill",           rateLinked:true, note:"Minimal duration risk."},
      {t:"USFR", name:"WisdomTree Floating Rate Treasury",  rateLinked:true, note:"Adjusts with Fed. Rate rise protection."},
    ],
  },
];

// ─── FUND DEFAULTS ────────────────────────────────────────────────────────────
const DEFAULT_FUNDS = [
  {
    id:"berkshire", name:"Berkshire Hathaway", manager:"Greg Abel (Buffett chairman)",
    aum:"$304.2B equity (Q3 13F) · $377.4B cash + T-bills (Q3 10-Q, Nov 9)", style:"Quality compounder / Value", color:C.blue,
    turnover:"Low", signal:"BUYING ITSELF BACK", signalColor:C.blue,
    lastUpdated:"Q3 2026 · as of Sep 30 · cash Q3 10-Q (Nov 9)",
    regimeBet:"Buybacks over stocks — small net seller",
    regimeBetColor:C.blue,
    regimeBetSignal:"Q3 10-Q: a small NET SELLER of stocks ($2.4B bought vs $2.8B sold) after Q2's net buying — but $9.3B of BUYBACKS, about double Q2's $4.4B, plus $6.5B of acquisitions. Cash + T-bills $377.4B (from $365.5B), though that includes $20.5B of T-bill purchases not yet settled: $356.9B net of them. The 13F is quiet: no exits, one new name (Bending Spoons), Lennar doubled.",
    thesis:"Q3: a holding quarter on the 13F. No exits; one new stake (Bending Spoons, $0.69B). Lennar roughly doubled (+99% shares), Delta +12%. Trims at the edges: Bank of America −6% (still #5), VeriSign −34%, Kroger −10%, Nucor −15%, Capital One −62%. Alphabet unchanged at ~11.9% across GOOGL + GOOG (top-4). Apple is back to 25% of the book on price alone (shares unchanged). Off the 13F (Q3 10-Q, filed Nov 9): stocks bought $2.4B vs sold $2.8B — a small net seller after Q2's buying — while buybacks jumped to $9.3B (Q2 $4.4B) and acquisitions took $6.5B. Cash + T-bills $377.4B (Q2 $365.5B), including $20.5B of T-bill purchases awaiting settlement ($356.9B net of them). The $10B Alphabet private placement also sits outside the 13F. Positions as of Sep 30.",
    holdings:[
      {name:"AAPL", shares:227917808, pct:25.0,value:75.90,sector:"Tech",      action:"hold"},
      {name:"AXP",  shares:151610700, pct:15.2,value:46.10,sector:"Financials",action:"hold"},
      {name:"KO",   shares:400000000, pct:11.3,value:34.43,sector:"Consumer",  action:"hold"},
      {name:"GOOGL",shares:78791167, pct:8.9, value:27.11,sector:"Tech",      action:"hold"},
      {name:"BAC",  shares:455860908, pct:8.2, value:24.81,sector:"Financials",action:"trim"},
      {name:"CVX",  shares:84375856, pct:5.7, value:17.23,sector:"Energy",    action:"hold"},
      {name:"OXY",  shares:264941431, pct:4.8, value:14.66,sector:"Energy",    action:"hold"},
      {name:"MCO",  shares:24669778, pct:3.7, value:11.20,sector:"Financials",action:"hold"},
      {name:"CB",   shares:34249183, pct:3.7, value:11.14,sector:"Insurance", action:"hold"},
      {name:"GOOG", shares:27188433, pct:3.0, value:9.26,sector:"Tech",       action:"hold"},
      {name:"KHC",  shares:325634818, pct:2.4, value:7.40,sector:"Consumer",   action:"hold"},
      {name:"DAL",  shares:64450000, pct:1.8, value:5.38,sector:"Airlines",   action:"added"},
      {name:"DVA",  shares:28697229, pct:1.7, value:5.02,sector:"Healthcare", action:"hold"},
      {name:"LEN",  shares:26034436, pct:0.7, value:2.12,sector:"Homebuilders",action:"added"},
      {name:"Other",pct:3.9, value:12.44,sector:"Mix (SIRI, KR, V, MA, Bending Spoons…)",        action:"hold"},
    ],
    sectors:[{name:"Tech",pct:37},{name:"Financials",pct:28},{name:"Consumer",pct:14},{name:"Energy",pct:10},{name:"Insurance",pct:4},{name:"Healthcare",pct:2},{name:"Airlines",pct:2},{name:"Other",pct:3}],
    recentBuys:["Lennar LEN (+99% shares)","Delta DAL (+12%)","Bending Spoons (NEW, $0.69B)"],
    recentSells:["Bank of America (−6%, still #5)","VeriSign (−34%), Kroger (−10%), Nucor (−15%)","Capital One (−62%)"],
    radar:[{axis:"Value",score:88},{axis:"Growth",score:35},{axis:"Defensiveness",score:83},{axis:"AI Exposure",score:48},{axis:"International",score:10},{axis:"Income",score:68}],
  },
  {
    id:"pershing", name:"Pershing Square", manager:"Bill Ackman",
    aum:"$20.5B (Q3 13F, via Pershing Square Inc.) · $30.8B incl. its own shares", style:"Concentrated activist", color:P.violet700,
    turnover:"Medium", signal:"QUALITY COMPOUNDERS", signalColor:C.blue,
    lastUpdated:"Q3 2026 · as of Sep 30 · Q2 amended Nov 16 (13F-HR/A)",
    regimeBet:"Quality compounding / soft landing",
    regimeBetColor:P.violet700,
    regimeBetSignal:"NEW Intercontinental Exchange and Alcon. Trimmed Microsoft −35%, and Meta, Visa, Mastercard, QSR and Brookfield by 11–15%. Netflix +18%. Still quality compounders — now adding an exchange operator and a med-tech name. Not crisis positioning.",
    thesis:"Q3: two NEW stakes — Intercontinental Exchange (exchanges + mortgage data) and Alcon (eye care) — funded by trims: Microsoft −35%, Restaurant Brands −15%, Visa/Mastercard −11–12%, Meta and Brookfield −11%. Netflix added (+18%); Uber, Amazon, Howard Hughes and S&P Global held. The filing also lists Pershing Square Inc.'s own shares held by affiliated funds (184.3M shares, $10.3B) — added to the Q2 filing too by a 13F-HR/A on Nov 16. Weights here leave that stake out so they compare with Q2. Capital Management again filed a 13F-NT pointing to the parent. Positions as of Sep 30.",
    holdings:[
      {name:"UBER", shares:34268279, pct:11.5,value:2.35,sector:"Transport",     action:"hold"},
      {name:"AMZN", shares:8505779, pct:10.3,value:2.12,sector:"Tech",          action:"hold"},
      {name:"MSFT", shares:4064779, pct:10.2,value:2.08,sector:"Tech",          action:"trim"},
      {name:"META", shares:2833299, pct:10.0,value:2.05,sector:"Tech",          action:"trim"},
      {name:"HHH",  shares:27852064, pct:10.0,value:2.05,sector:"Real Estate",   action:"hold"},
      {name:"BN",   shares:51331099, pct:9.1, value:1.87,sector:"Alts/RE",       action:"trim"},
      {name:"QSR",  shares:22007079, pct:7.6, value:1.56,sector:"Consumer",      action:"trim"},
      {name:"NFLX", shares:15412744, pct:5.2, value:1.07,sector:"Tech/Media",    action:"added"},
      {name:"MA",   shares:1888419, pct:5.1, value:1.04,sector:"Payments",      action:"trim"},
      {name:"V",    shares:2870720, pct:5.0, value:1.03,sector:"Payments",      action:"trim"},
      {name:"SPGI", shares:2593155, pct:5.0, value:1.02,sector:"Fin Data",      action:"hold"},
      {name:"ICE",  shares:6635899, pct:4.9, value:1.01,sector:"Exchanges",     action:"bought"},
      {name:"ALC",  shares:14736308, pct:4.7, value:0.95,sector:"Healthcare",    action:"bought"},
      {name:"Other",pct:1.4, value:0.29,sector:"Mix (PSUS, Seaport)", action:"hold"},
    ],
    sectors:[{name:"Tech",pct:36},{name:"Payments/Fin-Data/Exchanges",pct:20},{name:"Alts/RE",pct:20},{name:"Transport",pct:11},{name:"Consumer",pct:8},{name:"Healthcare",pct:5}],
    recentBuys:["Intercontinental Exchange ICE (NEW)","Alcon ALC (NEW)","Netflix (+18%)"],
    recentSells:["Microsoft (−35%)","QSR (−15%), Visa/Mastercard (−11–12%)","Meta + Brookfield (−11%); Hertz exited"],
    radar:[{axis:"Value",score:62},{axis:"Growth",score:64},{axis:"Defensiveness",score:56},{axis:"AI Exposure",score:46},{axis:"International",score:28},{axis:"Income",score:32}],
  },
  {
    id:"bridgewater", name:"Bridgewater Associates", manager:"Karniol-Tambour / Prince / Jensen",
    aum:"$23.0B (13F) · $92B total", style:"Global macro / Risk parity", color:C.green,
    turnover:"High (~40%)", signal:"LESS BETA, MORE CHIP TOOLS", signalColor:C.amber,
    lastUpdated:"Q3 2026 · as of Sep 30",
    regimeBet:"De-risking the index core; AI supply chain kept",
    regimeBetColor:C.amber,
    regimeBetSignal:"Cut the passive S&P core by ~40% (SPY −36%, IVV −50%) and the mega-caps (NVDA −30%, AMZN −52%, GOOGL −65%, MSFT −69%) — but ADDED chip equipment and memory (Applied +93%, Micron +103%, Lam +13%). Gold trimmed (Newmont −22%, Barrick −10%).",
    thesis:"~1,000 holdings — a systematic risk-parity book, not stock-picking. Q3 de-risked the core: the S&P 500 ETFs fell to ~16% of the book (SPY −36%, IVV −50%) from ~27%, and the mega-caps were cut hard (NVDA −30%, AMZN −52%, GOOGL −65%, MSFT −69%). The AI exposure rotated rather than shrank: Applied Materials +93%, Micron +103%, Lam +13%, AppLovin +366%; Broadcom held. New in the tail: Dominion, Occidental, Fortinet, Cisco, Synaptics; Shell +35%, the Vanguard EM ETF +16%. Gold trimmed (Newmont −22%, Barrick −10%). Exits include Union Pacific and PACCAR. Positions as of Sep 30.",
    holdings:[
      {name:"SPY",  shares:3403317, pct:11.3,value:2.60,sector:"Passive",     action:"trim"},
      {name:"IVV",  shares:1508053, pct:5.0, value:1.15,sector:"Passive",     action:"trim"},
      {name:"NVDA", shares:2688221, pct:2.7, value:0.61,sector:"Semis",       action:"trim"},
      {name:"AVGO", shares:1314746, pct:2.0, value:0.46,sector:"Semis",       action:"hold"},
      {name:"LRCX", shares:1059885, pct:1.5, value:0.35,sector:"Semis",       action:"added"},
      {name:"AMD",  shares:491337, pct:1.3, value:0.30,sector:"Semis",       action:"trim"},
      {name:"AMAT", shares:563379, pct:1.3, value:0.29,sector:"Semis",       action:"added"},
      {name:"MU",   shares:237119, pct:1.1, value:0.25,sector:"Semis",       action:"added"},
      {name:"NEM",  shares:2103682, pct:1.1, value:0.24,sector:"Gold",        action:"trim"},
      {name:"AMZN", shares:970756, pct:1.1, value:0.24,sector:"Consumer",    action:"trim"},
      {name:"EWY",  shares:1256034, pct:1.0, value:0.23,sector:"EM/Korea",    action:"trim"},
      {name:"APP",  shares:683040, pct:0.9, value:0.20,sector:"Tech",        action:"added"},
      {name:"SHEL", shares:2061329, pct:0.9, value:0.20,sector:"Energy",      action:"added"},
      {name:"VWO",  shares:3176858, pct:0.8, value:0.19,sector:"EM",          action:"added"},
      {name:"STX",  shares:197892, pct:0.8, value:0.18,sector:"Semis",       action:"hold"},
      {name:"Other",pct:67.2,value:15.50,sector:"Mix",         action:"mixed"},
    ],
    sectors:[{name:"Passive ETFs",pct:17},{name:"Semis/AI",pct:15},{name:"Tech/Cloud",pct:5},{name:"EM/Intl ETFs",pct:4},{name:"Gold",pct:2},{name:"Other",pct:57}],
    recentBuys:["Applied Materials (+93%), Micron (+103%), Lam (+13%)","AppLovin (+366%), Shell (+35%), Vanguard EM VWO (+16%)","NEW: Dominion, Occidental, Fortinet, Cisco"],
    recentSells:["SPY −36% / IVV −50% (passive core cut ~40%)","NVDA −30%, AMZN −52%, GOOGL −65%, MSFT −69%","Newmont −22%; exited Union Pacific, PACCAR"],
    radar:[{axis:"Value",score:52},{axis:"Growth",score:60},{axis:"Defensiveness",score:60},{axis:"AI Exposure",score:74},{axis:"International",score:78},{axis:"Income",score:45}],
  },
  {
    id:"duquesne", name:"Duquesne Family Office", manager:"Stanley Druckenmiller",
    aum:"$4.5B (13F, incl. calls)", style:"Global macro / Top-down rotator", color:P.amber700,
    turnover:"Very High (38–43%)", signal:"NATERA + STORAGE", signalColor:P.violet700,
    lastUpdated:"Q3 2026 · as of Sep 30",
    regimeBet:"Concentrated biotech + AI storage; EM kept",
    regimeBetColor:P.amber700,
    regimeBetSignal:"Natera now 29% of the 13F. Seagate +180% to #2 (plus calls); NEW gold miners on-13F (Newmont, Barrick, Agnico, ~1% each) and SpaceX. EXITED Alphabet, United, Delta, SanDisk, AMD — after re-entering Alphabet in Q2. Gold held off-13F per earlier manager disclosure (size not in the filing).",
    thesis:"Q3: Natera (NTRA) is 29% of the 13F book — shares about flat, so the weight is mostly price. Seagate tripled (+180%, now #2, with calls on top); Western Digital and TTM are new, so the AI sleeve is now storage-led — TSM was cut 94% and STMicro 48%. Mega-caps split: Amazon +43% (its AMZN calls held), but Alphabet was EXITED one quarter after the Q2 re-entry. Airlines gone (United, Delta). EM held: YPF +13%, Sea +45%, Brazil (EWZ) held, BBB Foods −43%. NEW on-13F gold miners (Newmont, Barrick, Agnico, ~1% each) next to the gold held off-13F; NEW SpaceX, AppLovin, Palantir, Humana. Calls on AMZN, Seagate, Insmed, CDW and Tesla for leverage. Positions as of Sep 30.",
    holdings:[
      {name:"NTRA", shares:3160666, pct:29.2,value:1.31,sector:"Biotech",      action:"hold"},
      {name:"STX",  shares:341790, pct:7.1, value:0.32,sector:"Semis/Storage", action:"added"},
      {name:"AMZN", shares:772600, pct:4.3, value:0.19,sector:"Consumer",     action:"added"},
      {name:"FOXA", shares:3046050, pct:4.3, value:0.19,sector:"Media",        action:"added"},
      {name:"YPF",  shares:3541897, pct:4.0, value:0.18,sector:"EM/Argentina", action:"added"},
      {name:"U",    shares:3956385, pct:3.6, value:0.16,sector:"Tech",         action:"added"},
      {name:"SE",   shares:1592765, pct:3.5, value:0.16,sector:"China/EM",     action:"added"},
      {name:"EWZ",  shares:3377570, pct:2.8, value:0.13,sector:"EM/Brazil",    action:"hold"},
      {name:"INSM", shares:1092650, pct:2.8, value:0.12,sector:"Biotech",      action:"trim"},
      {name:"AMZN calls", pct:2.6, value:0.11,sector:"Consumer (calls)", action:"hold"},
      {name:"STX calls",  pct:2.0, value:0.09,sector:"Semis (calls)",    action:"bought"},
      {name:"RVMD", shares:436287, pct:2.0, value:0.09,sector:"Biotech",      action:"added"},
      {name:"BBB",  shares:1647408, pct:1.9, value:0.09,sector:"EM/Mexico",    action:"trim"},
      {name:"STM",  shares:1615380, pct:1.9, value:0.09,sector:"Semis",        action:"trim"},
      {name:"Other",pct:28.0,value:1.24,sector:"Mix (incl. INSM/CDW/TSLA calls, gold miners, SpaceX)", action:"mixed"},
    ],
    sectors:[{name:"Biotech/Health",pct:41},{name:"Tech/Internet",pct:15},{name:"Semis/Storage",pct:13},{name:"EM / Macro",pct:12},{name:"Gold miners (on-13F)",pct:3},{name:"Other",pct:16}],
    recentBuys:["Seagate STX (+180%, plus calls)","Amazon (+43%), Unity (+436%), Sea (+45%)","NEW: Newmont, Barrick, Agnico, SpaceX, WDC"],
    recentSells:["Alphabet (EXITED, after the Q2 re-entry)","United + Delta (exited), SanDisk, AMD (exited)","TSM (−94%), STMicro (−48%), BBB Foods (−43%)"],
    radar:[{axis:"Value",score:40},{axis:"Growth",score:62},{axis:"Defensiveness",score:30},{axis:"AI Exposure",score:50},{axis:"International",score:75},{axis:"Income",score:20}],
  },
  {
    id:"tiger", name:"Tiger Global", manager:"Chase Coleman",
    aum:"$20.2B (13F)", style:"Global tech / Growth", color:P.pink700,
    turnover:"High", signal:"NVDA-LED, DE-GROSSING", signalColor:C.green,
    lastUpdated:"Q3 2026 · as of Sep 30",
    regimeBet:"AI growth, more concentrated",
    regimeBetColor:C.green,
    regimeBetSignal:"NVDA back to #1 (+7%), Cerebras +48%, Intel +30% — but TSM −36%, Lam −31%, Applied −26%, Alphabet −42%, Meta −20%. Book shrank to $20.2B from $24.0B: net selling, concentrated into Nvidia.",
    thesis:"Q3: a de-grossing quarter — the 13F fell to $20.2B from $24.0B with broad trims (TSM −36%, Lam −31%, Applied −26%, Alphabet −42%, Meta −20%, Sea −43%, GE Vernova −27%) — while Nvidia was added (+7%) back to #1 at 13.6%. Cerebras +48% and Intel +30% kept growing. MercadoLibre +60% and Danaher +178% the non-chip adds; NEW Ferrari, Bending Spoons and Xanadu (small). Exited the AI-hosting / bitcoin-miner stubs (Applied Digital, Cipher, Core Scientific) and Chime. Still AI at the core, now more concentrated. Positions as of Sep 30.",
    holdings:[
      {name:"NVDA",  shares:12000000, pct:13.6,value:2.74,sector:"Semis",      action:"added"},
      {name:"AMZN",  shares:9279060, pct:11.5,value:2.31,sector:"Tech",       action:"hold"},
      {name:"META",  shares:2248337, pct:8.1, value:1.63,sector:"Tech",       action:"trim"},
      {name:"TSM",   shares:3133924, pct:7.1, value:1.43,sector:"Semis",      action:"trim"},
      {name:"MSFT",  shares:2266913, pct:5.8, value:1.16,sector:"Tech",       action:"hold"},
      {name:"GOOGL", shares:3349218, pct:5.7, value:1.15,sector:"Tech",       action:"trim"},
      {name:"CPAY",  shares:2149877, pct:4.1, value:0.84,sector:"Fintech",    action:"hold"},
      {name:"CBRS",  shares:4446347, pct:3.9, value:0.79,sector:"Semis/AI",   action:"added"},
      {name:"LRCX",  shares:2193339, pct:3.6, value:0.72,sector:"Semis",      action:"trim"},
      {name:"SE",    shares:7107616, pct:3.4, value:0.69,sector:"China/EM",   action:"trim"},
      {name:"INTC",  shares:5544368, pct:3.3, value:0.67,sector:"Semis",      action:"added"},
      {name:"AVGO",  shares:1754062, pct:3.1, value:0.62,sector:"Semis",      action:"hold"},
      {name:"AMAT",  shares:1201364, pct:3.0, value:0.61,sector:"Semis",      action:"trim"},
      {name:"GEV",   shares:579294, pct:2.7, value:0.55,sector:"Industrials",action:"trim"},
      {name:"Other", pct:21.1,value:4.26,sector:"Mix (CPNG, MELI, RDDT, TTWO, DHR, RACE…)",        action:"mixed"},
    ],
    sectors:[{name:"Semis/AI",pct:38},{name:"Tech/Internet",pct:34},{name:"China/EM",pct:8},{name:"Fintech",pct:5},{name:"Industrials",pct:3},{name:"Other",pct:12}],
    recentBuys:["Nvidia (+7% — back to #1)","Cerebras CBRS (+48%), Intel (+30%)","MercadoLibre (+60%), Danaher (+178%), Ferrari (NEW)"],
    recentSells:["TSM (−36%), Lam (−31%), Applied (−26%)","Alphabet (−42%), Meta (−20%), Sea (−43%)","Exited Applied Digital, Cipher, Core Scientific, Chime"],
    radar:[{axis:"Value",score:30},{axis:"Growth",score:90},{axis:"Defensiveness",score:22},{axis:"AI Exposure",score:88},{axis:"International",score:42},{axis:"Income",score:15}],
  },
  {
    id:"appaloosa", name:"Appaloosa Management", manager:"David Tepper",
    aum:"$7.6B (13F)", style:"Distressed / Deep value", color:P.amber600,
    turnover:"Medium–High", signal:"AI MEMORY + SPACEX", signalColor:P.amber700,
    lastUpdated:"Q3 2026 · as of Sep 30",
    regimeBet:"AI capex / memory cycle",
    regimeBetColor:P.amber600,
    regimeBetSignal:"Micron now #1 (17.6%, +28%); SpaceX built to 7.4% (#4); Nvidia +31%, Lam +63%, ASML +30%, NEW Applied + Oracle. The AAPL PUT hedge is gone. Trimmed Alphabet −46%, Meta −22%, Amazon −10%; exited AMD, Broadcom, Qualcomm.",
    thesis:"Q3: Micron (MU) is now #1 at 17.6% (+28% shares) — the biggest AI-memory bet in the set. SpaceX was built to 7.4% (#4, +1,626% shares after it listed). Chips added across the stack: Nvidia +31%, Lam +63%, ASML +30%, NEW Applied Materials, CoreWeave +13%; but AMD, Broadcom and Qualcomm were exited. NEW Oracle (2.3%). The AAPL PUT hedge from Q2 is gone — no hedge shows on the 13F. Mega-caps trimmed: Alphabet −46%, Meta −22%, Amazon −10% (still #2). Korea (EWY) −13%; BABA −7% to 2.6%. Power held (Vistra; NRG −19%). Positions as of Sep 30.",
    holdings:[
      {name:"MU",       shares:1250000, pct:17.6,value:1.33,sector:"Semis/AI",    action:"added"},
      {name:"AMZN",     shares:4475000, pct:14.7,value:1.11,sector:"Tech",        action:"trim"},
      {name:"TSM",      shares:1575000, pct:9.5, value:0.72,sector:"Semis/AI",    action:"hold"},
      {name:"SPACEX",   shares:3883329, pct:7.4, value:0.56,sector:"Space",       action:"added"},
      {name:"UBER",     shares:7315000, pct:6.6, value:0.50,sector:"Consumer",    action:"hold"},
      {name:"NVDA",     shares:2000000, pct:6.0, value:0.46,sector:"Semis/AI",    action:"added"},
      {name:"EWY",      shares:2106149, pct:5.1, value:0.38,sector:"EM/Korea",    action:"trim"},
      {name:"META",     shares:525000, pct:5.0, value:0.38,sector:"Tech",        action:"trim"},
      {name:"GOOG",     shares:1000000, pct:4.5, value:0.34,sector:"Tech",        action:"trim"},
      {name:"VST",      shares:2115272, pct:3.9, value:0.29,sector:"Energy",      action:"hold"},
      {name:"LRCX",     shares:625000, pct:2.7, value:0.21,sector:"Semis/AI",    action:"added"},
      {name:"BABA",     shares:1850000, pct:2.6, value:0.20,sector:"China/EM",    action:"trim"},
      {name:"ORCL",     shares:1253932, pct:2.3, value:0.17,sector:"Tech",        action:"bought"},
      {name:"BA",       shares:760000, pct:1.9, value:0.14,sector:"Industrials", action:"hold"},
      {name:"Other",    pct:10.2,value:0.77,sector:"Mix (NRG, ASML, AMAT, CoreWeave, BIDU, AAL, Modine, PG&E)", action:"mixed"},
    ],
    sectors:[{name:"Semis/AI",pct:40},{name:"Tech/Internet",pct:27},{name:"Space (SpaceX)",pct:7},{name:"Consumer",pct:7},{name:"Energy/Power",pct:6},{name:"EM/Korea",pct:5},{name:"China",pct:4},{name:"Other",pct:4}],
    recentBuys:["Micron MU (+28% — now #1)","SpaceX (built to 7.4%, #4)","Nvidia +31%, Lam +63%, ASML +30%; NEW Applied, Oracle"],
    recentSells:["AAPL put closed (hedge gone)","Alphabet −46%, Meta −22%, Amazon −10%","Exited AMD, Broadcom, Qualcomm"],
    radar:[{axis:"Value",score:62},{axis:"Growth",score:70},{axis:"Defensiveness",score:28},{axis:"AI Exposure",score:80},{axis:"International",score:45},{axis:"Income",score:25}],
  },
  {
    id:"fairfax", name:"Fairfax Financial Holdings", manager:"Prem Watsa",
    aum:"~$83B cash & investments (associates at fair value; $77.3B as carried) · book value $1,349/share", style:"Value / Insurance Float", color:P.yellow700,
    turnover:"Low (buy & hold)", signal:"DEPLOYING: IDBI + BOOTS", signalColor:P.amber700,
    lastUpdated:"Q3 2026 interim · as of Sep 30 · fairfax.ca (not a US 13F filer)",
    regimeBet:"Short-duration bonds; cash for deals",
    regimeBetColor:P.amber700,
    regimeBetSignal:"After quarter-end: chosen Oct 14 as Strategic Buyer for 60.72% of IDBI Bank (~$5.6B, no binding agreement yet) and committed up to ~$2.3B for 50% of Boots (closing Q1 2027). Funding: sold half of Poseidon ($1.9B, May), cash, credit, possible asset sales, and contributing Digit + IIFL Capital at market. Bond book short: US Treasuries $20.9B, nearly all maturing within 5 years.",
    thesis:"The 'Canadian Berkshire': Prem Watsa invests the insurance float. Q3 interim (9 months to Sep 30): ~$83B of cash and investments with associates at fair value — mostly short bonds (US Treasuries $20.9B, nearly all within 5 years; corporate/mortgage, other-government and Canadian bonds ~$23.8B), $10.4B cash and short-term, $10.0B common stocks, and equity-accounted stakes worth $12.5B at fair value: Eurobank 31.8% ($6.4B), Poseidon 22.2% ($1.8B, after selling half in May), Waterous Energy Fund III ($0.75B), EXCO Resources ($0.59B), Digit 49% ($0.37B) — plus Fairfax India ($3.4B fair value). Kennedy Wilson was taken private in June; Fairfax now holds Kona Bidco preferreds and common. Book value $1,349.15/share, +7.1% in 2026 (+8.4% with the $15 dividend); 1.09M shares bought back ($1.77B). Long total return swaps on 1.34M Fairfax shares (notional $532M), down from 1.76M. After Sep 30: IDBI Bank (~$5.6B, not yet binding) and Boots (up to ~$2.3B for 50%). Canadian-listed (TSX: FFH). Figures from the interim report, not a 13F.",
    holdings:[
      {name:"US Treasuries",      pct:25.1,value:20.89,sector:"Govt bonds",        action:"added"},
      {name:"Corporate & mortgage bonds", pct:14.4,value:11.94,sector:"Corporate/mortgages", action:"hold"},
      {name:"Cash & short-term",  pct:12.5,value:10.39,sector:"Cash",              action:"trim"},
      {name:"Common stocks",      pct:12.0,value:9.96, sector:"Equities",          action:"added"},
      {name:"Other govt bonds",   pct:10.0,value:8.27, sector:"Govt bonds",        action:"added"},
      {name:"EUROB.AT",           pct:7.7, value:6.43, sector:"Financials (31.8% stake)", action:"trim"},
      {name:"Canadian govt bonds",pct:4.3, value:3.61, sector:"Govt bonds",        action:"added"},
      {name:"FIH.U",              pct:4.1, value:3.39, sector:"India/EM (Fairfax India)", action:"hold"},
      {name:"Poseidon",           pct:2.2, value:1.83, sector:"Shipping/leasing (22.2%)", action:"trim"},
      {name:"Other",              pct:7.7, value:6.37, sector:"Mix (Waterous, EXCO, Digit, Albingia, Kona Bidco, preferreds, derivatives)", action:"mixed"},
    ],
    sectors:[{name:"Government bonds",pct:39},{name:"Associates & Fairfax India",pct:19},{name:"Corporate/mortgage bonds",pct:14},{name:"Cash & short-term",pct:13},{name:"Common stocks",pct:12},{name:"Other",pct:3}],
    recentBuys:["Bonds: other govt $6.1B→$8.3B, Canadian $2.6B→$3.6B (Dec→Sep)","Waterous Energy Fund III (+$310M)","Own stock: 1.09M shares bought back ($1.77B)"],
    recentSells:["Poseidon: sold half for $1.9B (May)","Eurobank: sold 22.8M shares ($114M); stake 31.8%","Total return swaps on FFH cut to 1.34M shares (from 1.76M)"],
    radar:[{axis:"Value",score:90},{axis:"Growth",score:30},{axis:"Defensiveness",score:75},{axis:"AI Exposure",score:15},{axis:"International",score:80},{axis:"Income",score:55}],
  },
];



























// ─── ANNOUNCED PRINTS (published, but not yet in FRED) ────────────────────────
// BEA/BLS release ahead of FRED's ingest, so on release day the live series still shows the
// PRIOR period. Rather than hardcode a number over a live field (which would fabricate a
// "FRED" value) or show a stale figure as current (which would misread the trend), announced
// prints live here with their source and release date, render as an explicitly-labelled
// overlay, and AUTO-RETIRE the moment FRED's own asOf reaches the same period.


// Section A — the consensus inputs are a VINTAGE, not a live feed. The refresh was deliberately
// deferred pending two releases, but the engine keeps producing live-looking output in the
// meantime, so the vintage is stamped on the regime block itself rather than only in the table
// below it. The age and the deferral are DERIVED (lib/recession.js::consensusVintage) — both were
// hardcoded prose, so the age could not tick and the deferral could not expire.

// ─── WALL STREET RECESSION PROBABILITY ────────────────────────────────────────
// Manually-updated source table. `color` drives the probability cell colour; `year` and `name` are
// used by the regime-probability derivation.
//
// THESE NUMBERS ARE FALLBACKS, NOT THE DISPLAY. mergeRecessionSources overlays api/indicators'
// recessionFeeds on top of them, so every row with a live feed — both Kalshi contracts, Polymarket,
// and the NY Fed yield-curve model — shows today's value and not what is written here. What is
// written here is what the board falls back to when a feed fails, which is the only reason it has
// to be right.
//
// It had drifted badly. Refreshed 2026-09-07 against the live feed the board itself serves:
// Kalshi 2026 22 -> 5, Kalshi 2027 41 -> 25, Polymarket 12.5 -> 7. A failed feed would have shown
// a 22% recession probability against a market pricing 5%, which is a worse failure than a blank.
//
// The RESEARCH-HOUSE rows below have no feed and are updated by hand. Checked 2026-09-07; what
// changed is recorded in each note. A number goes in here only from a source that was actually
// read — a search-engine summary of a house's view is not one, which is why two rows below say
// "unverified" rather than carrying a plausible figure.


// Map weighted recession prob (+ live CPI + Kalshi 2027) to regime probabilities.
// (regime probability mapping + contested guard now live in lib/regimeProb.js — see there
//  for why the reflationary share must be EARNED rather than granted.)

// ─── DATA SOURCE CONFIG ───────────────────────────────────────────────────────
//
//  HOW TO CONFIGURE LIVE DATA FOR DEPLOYMENT
//  ─────────────────────────────────────────
//  This app supports three data source modes. Set DATA_SOURCE below:
//
//  "claude"   — Works only inside Claude.ai artifact sandbox (current default).
//               No API key needed there, but won't work when self-hosted.
//
//  "polygon"  — Uses Massive.com free tier (5 req/min, delayed 15min on free plan).
//               (Massive = formerly Polygon.io, rebranded Oct 2025. Same API, same keys.)
//               Sign up free at https://massive.com → copy your API key below.
//               (formerly Polygon.io — rebranded Oct 2025, same API, same keys)
//               Free tier covers all tickers in this dashboard.
//
//  "proxy"    — You run a small backend endpoint at /api/prices and /api/indicators.
//               Most secure: API key never touches the browser.
//               See DEPLOYMENT.md (generated alongside this file) for exact code.
//
const DATA_SOURCE = "proxy"; // change to "polygon" or "proxy" when deploying
const MASSIVE_API_KEY = "YOUR_MASSIVE_API_KEY_HERE"; // only needed for "polygon" mode
const PROXY_BASE_URL = "/api"; // only needed for "proxy" mode — adjust if different

// ─── PRICE FETCHER ────────────────────────────────────────────────────────────
// Fetches { price, changePercent } for a batch of tickers using the active source.
async function fetchTickerPrices(tickers) {
  if (!tickers || !tickers.length) return {};

  // ── Option A (REMOVED): an LLM call is not a price feed ──
  // A prior version asked a model to "return today's price" for each ticker. With no market-data
  // tool wired in, the model answers from training data — a plausible number rendered as a live
  // quote. That is fabricated data presented as a feed, and it is never acceptable (enforced by
  // scripts/check-no-llm-feeds.mjs). Prices come only from the /api/prices proxy below.
  if (DATA_SOURCE === "claude") {
    throw new Error("DATA_SOURCE 'claude' is disabled — an LLM cannot stand in for a price feed. Use 'proxy'.");
  }

  // ── Option B: Massive.com (client-side, free tier) ──
  // Free tier: 15-min delayed quotes. Upgrade to Starter ($29/mo) for real-time.
  // Rate limit: 5 calls/minute on free tier — we batch into one call per ticker
  // then merge results. For >5 tickers, calls are staggered 200ms apart.
  if (DATA_SOURCE === "polygon") {
    const results = {};
    for (let i = 0; i < tickers.length; i++) {
      const ticker = tickers[i];
      // Stagger requests to avoid rate limit
      if (i > 0) await new Promise(r => setTimeout(r, 250));
      try {
        const res = await fetch(
          `https://api.massive.com/v2/snapshot/locale/us/markets/stocks/tickers/${ticker}?apiKey=${MASSIVE_API_KEY}`
        );
        const data = await res.json();
        const snap = data?.ticker;
        if (snap) {
          results[ticker] = {
            price: snap.day?.c ?? snap.prevDay?.c ?? 0,
            changePercent: snap.todaysChangePerc ?? 0,
          };
        }
      } catch (e) {
        console.warn("Massive fetch failed for", ticker, e);
      }
    }
    return results;
  }

  // ── Option C: Backend proxy (most secure, recommended for production) ──
  // Your serverless function at /api/prices receives tickers and returns the
  // same { TICK: { price, changePercent } } shape. API key stays server-side.
  if (DATA_SOURCE === "proxy") {
    const res = await fetch(`${PROXY_BASE_URL}/prices?tickers=${tickers.join(",")}&t=${Date.now()}`, {
      credentials: "include",
    });    if (!res.ok) throw new Error("Proxy error " + res.status);
    return await res.json();
  }

  return {};
}

// ─── INDICATOR FETCHER ────────────────────────────────────────────────────────
// Returns { yieldSpread, tenY, twoY, unemployment, creditSpread }
async function fetchMacroIndicators() {
  // Removed: the same LLM-as-feed anti-pattern for macro values. Indicators come only from the
  // /api/indicators proxy (FRED / Treasury / Yahoo, server-side keys). See check-no-llm-feeds.mjs.
  if (DATA_SOURCE === "claude") {
    throw new Error("DATA_SOURCE 'claude' is disabled — an LLM cannot stand in for a data feed. Use 'proxy'.");
  }

  if (DATA_SOURCE === "polygon") {
    // Massive (formerly Polygon) doesn't cover macro indicators on free tier —
    // the US Treasury's public JSON API (free, no key required).
    // HY spreads require a paid data provider; we return null for that field.
    try {
      await fetch("https://home.treasury.gov/resource-center/data-chart-center/interest-rates/pages/xml?data=daily_treasury_yield_curve&field_tdr_date_value_month=" + new Date().toISOString().slice(0,7).replace("-",""));
      // Treasury returns XML; parsing is complex — recommend proxy mode for indicators
      console.info("Treasury XML parsing not implemented client-side. Use proxy mode for live indicators.");
      return null;
    } catch (e) {
      return null;
    }
  }

  if (DATA_SOURCE === "proxy") {
    const res = await fetch(`${PROXY_BASE_URL}/indicators?t=${Date.now()}`, {
      credentials: "include",
    });
    if (!res.ok) return null;
    return await res.json();
  }

  return null;
}

// Tickers fetched by the header "Refresh All" button and the on-mount auto-fetch.
const HEADER_TICKERS = ["AAPL","AXP","KO","BAC","CVX","OXY","GOOGL","DAL","BN","AMZN","UBER","MSFT","SPY","NVDA","AVGO","MU","TSM","NTRA","EWZ","ARGT","BABA","META","CRWD","GDX","XLP","TLT","EPD","O","JEPI","BIL","IBIT","FBTC","BTC-USD"];

// ─── SHARED HOOKS ─────────────────────────────────────────────────────────────
// localStorage cache so the last successful fetch survives a page reload, instead
// of resetting to the hardcoded static fallbacks (oil 88, spread 2.75, prices "—").
// ── THE THEME ────────────────────────────────────────────────────────────────
// Three palettes, one attribute. The choice lives on <html data-theme> (index.html sets it from
// storage before the first paint, so there is no flash) and in localStorage under THEME_KEY;
// this hook is the header toggle's view of both. "soft" is the default and needs no attribute.
// Setting the attribute is the whole mechanism: the tokens in src/index.css resolve differently
// and nothing re-renders for it.
function useTheme() {
  const [theme, setThemeState] = useState(() => {
    try { const t = localStorage.getItem(THEME_KEY); return THEMES.includes(t) ? t : DEFAULT_THEME; }
    catch (_) { return DEFAULT_THEME; }
  });
  useEffect(() => {
    if (theme === DEFAULT_THEME) document.documentElement.removeAttribute("data-theme");
    else document.documentElement.setAttribute("data-theme", theme);
  }, [theme]);
  const setTheme = (t) => {
    if (!THEMES.includes(t)) return;
    setThemeState(t);
    try { localStorage.setItem(THEME_KEY, t); } catch (_) { /* storage refused — the choice holds for this page and resets on reload */ }
  };
  return [theme, setTheme];
}

// Light · Soft · Dark, as one control. The three are a segmented pill rather than a cycling
// button because the reader should be able to see what the other choices ARE — a single button
// that says "Dark" leaves you guessing whether it names the current state or the next one.
function ThemeToggle({ theme, setTheme }) {
  const names = { light: "Light", soft: "Soft", dark: "Dark" };
  return (
    <div role="radiogroup" aria-label="Colour theme" title="Light is the palette the dashboard had before; Soft is the same a notch lower in contrast; Dark is the same on a dark ground."
         style={{ display: "inline-flex", border: "1.5px solid " + C.bdr, borderRadius: 999, padding: 2, background: C.inset, gap: 2 }}>
      {THEMES.map(t => {
        const on = t === theme;
        return (
          <button key={t} role="radio" aria-checked={on} onClick={() => setTheme(t)}
                  style={{ border: "none", borderRadius: 999, padding: "4px 10px", fontSize: 12, fontWeight: 700, cursor: on ? "default" : "pointer",
                           background: on ? C.surf : "transparent", color: on ? C.text : C.muted,
                           boxShadow: on ? "0 1px 3px rgba(0,0,0,.08)" : "none" }}>
            {names[t]}
          </button>
        );
      })}
    </div>
  );
}

function cacheLoadDate(key) {
  try { const s = localStorage.getItem(key); return s ? new Date(s) : null; }
  catch (_) { return null; }
}

function useLivePrices() {
  const [prices, setPrices] = useState(() => cacheLoad("cache_prices_v1", {}));
  const [loading, setLoading] = useState(false);
  const [updated, setUpdated] = useState(() => cacheLoadDate("cache_prices_updated_v1"));

  const fetchPrices = useCallback(async function(tickers) {
    if (!tickers || !tickers.length) return;
    setLoading(true);
    try {
      const result = await fetchTickerPrices(tickers);
      if (result && Object.keys(result).length) {
        setPrices(prev => {
          const merged = { ...prev, ...result };
          cacheSave("cache_prices_v1", merged);
          return merged;
        });
        const now = new Date();
        setUpdated(now);
        try { localStorage.setItem("cache_prices_updated_v1", now.toISOString()); } catch (_) { /* storage refused — a private window stores nothing, and none of this is load-bearing */ }
      }
    } catch (e) { console.error("Price fetch error:", e); }
    setLoading(false);
  }, []);

  return { prices, loading, updated, fetchPrices };
}

function useLiveIndicators() {
  const [live, setLive] = useState(() => cacheLoad("cache_indicators_v1", null));
  const [loading, setLoading] = useState(false);
  const [updated, setUpdated] = useState(() => cacheLoadDate("cache_indicators_updated_v1"));
  const [error, setError] = useState(null);

  const fetchIndicators = useCallback(async function() {
    setLoading(true);
    setError(null);
    try {
      const result = await fetchMacroIndicators();
      // Validate: reject if all key values are zero or missing (failed API call)
      const isValid = result &&
        (result.tenY > 0 || result.unemployment > 0 || result.creditSpread > 0);
      if (isValid) {
        setLive(result);
        const now = new Date();
        setUpdated(now);
        setError(null);
        cacheSave("cache_indicators_v1", result);
        try { localStorage.setItem("cache_indicators_updated_v1", now.toISOString()); } catch (_) { /* storage refused — a private window stores nothing, and none of this is load-bearing */ }
      } else if (result) {
        // Got a response but values are all zero — API key likely not configured
        setError("API returned zero values — check FRED_API_KEY is set in Vercel environment variables.");
      } else {
        setError("Could not reach indicators API. Check FRED_API_KEY in Vercel settings.");
      }
    } catch (e) {
      console.error("Indicator fetch error:", e);
      setError("Fetch error: " + e.message);
    }
    setLoading(false);
  }, []);

  return { live, loading, updated, error, fetchIndicators };
}

// ─── PLAYBOOK FETCHER (Global Playbook tab) ──────────────────────────────────
// Hits the /api/playbook proxy (structured spine + regime, no model). Cached per
// region in localStorage so switching tabs/regions shows the last value instantly.
async function fetchPlaybook(region) {
  const res = await fetch(`${PROXY_BASE_URL}/playbook?region=${region}&t=${Date.now()}`, {
    credentials: "include",
  });
  if (!res.ok) throw new Error("Playbook error " + res.status);
  return await res.json();
}

function useLivePlaybook() {
  // Cache key is VERSIONED: the playbook payload shape changes as the spine grows (v2 added
  // regime.aiAxis + per-name session). Bumping the key retires payloads of an older shape
  // instead of rehydrating them into a renderer that expects the new fields.
  const [byRegion, setByRegion] = useState(() => cacheLoad("cache_playbook_v2", {}));
  // PER REGION (P8): the three regions are fetched separately, so each keeps its own fetch time
  // and its own error. One shared stamp was whatever region finished last, and one error was
  // whichever failed last — neither said which region it was about.
  const [updatedBy, setUpdatedBy] = useState(() => cacheLoad("cache_playbook_updated_v2", {}));
  const [errorBy, setErrorBy] = useState({});
  const [pending, setPending] = useState(0);

  const fetchRegion = useCallback(async function(region) {
    setPending(n => n + 1);
    setErrorBy(prev => ({ ...prev, [region]: null }));
    try {
      const data = await fetchPlaybook(region);
      if (data && data.region) {
        setByRegion(prev => {
          const merged = { ...prev, [region]: data };
          cacheSave("cache_playbook_v2", merged);
          return merged;
        });
        setUpdatedBy(prev => {
          const next = { ...prev, [region]: new Date().toISOString() };
          cacheSave("cache_playbook_updated_v2", next);
          return next;
        });
      } else {
        setErrorBy(prev => ({ ...prev, [region]: "Playbook returned no data." }));
      }
    } catch (e) {
      console.error("Playbook fetch error:", e);
      setErrorBy(prev => ({ ...prev, [region]: "Fetch error: " + e.message }));
    }
    setPending(n => Math.max(0, n - 1));
  }, []);

  return { byRegion, loading: pending > 0, updatedBy, errorBy, fetchRegion };
}

async function loadFunds() {
  try {
    const r = await window.storage.get("funds_v4");
    if (r && r.value) {
      const p = JSON.parse(r.value);
      if (Array.isArray(p) && p.length) return p;
    }
  } catch (_) { /* storage refused — a private window stores nothing, and none of this is load-bearing */ }
  return null;
}











// ─── MAIN APP ─────────────────────────────────────────────────────────────────
export default function App() {
  // Lands on the first tab of the first group. Declaring Trade Desk first and then opening in the
  // middle of Market Watch is the kind of small incoherence that makes an ordering feel arbitrary.
  // A link (#blotter, #gex/QQQ, an old name like #positions) opens its view; nothing opens Today.
  const [link] = useState(() => { try { return viewFromHash(window.location.hash); } catch { return null; } });
  const [tab, setTab]           = useState(() => link?.tab || "global");
  const jobHealth = useJobHealth();     // the scheduler's job states: the Data health tab and the header pill
  // THE GO BAR (src/GoBar.jsx): open state, and the last Gamma symbol it asked for.
  const [goOpen, setGoOpen] = useState(false);
  const [gexRequest, setGexRequest] = useState(() => (link?.tab === "gex" && link.symbol ? { symbol: link.symbol, n: 0 } : null));
  // A newer build shipped since this tab loaded: say so, or new features are silently missing.
  const newVersion = useNewVersion();
  // The ticker page's symbol, kept across visits in this browser (a convenience, nothing private).
  const [tickerSym, setTickerSymRaw] = useState(() => { if (link?.tab === "ticker" && link.symbol) return link.symbol; try { return localStorage.getItem("ticker_last_v1") || "NVDA"; } catch { return "NVDA"; } });
  const setTickerSym = (s) => { setTickerSymRaw(s); try { localStorage.setItem("ticker_last_v1", s); } catch { /* private window: the last symbol is only a convenience */ } };
  // "/" outside a text field, or Ctrl/Cmd+K anywhere, opens it — the keys every palette uses.
  useEffect(() => {
    const onKey = (e) => {
      const el = e.target, typing = el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
      if ((e.key === "k" || e.key === "K") && (e.metaKey || e.ctrlKey)) { e.preventDefault(); setGoOpen(true); return; }
      if (e.key === "/" && !typing && !e.metaKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); setGoOpen(true); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const [theme, setTheme]       = useTheme();
  // THE PINNED NAV'S HEIGHT, as --nav-h on the root. Anything that pins itself below the nav (the
  // Console's book tabs) uses it as its `top`, so the two never overlap however the nav wraps.
  const navRef = useRef(null);
  useEffect(() => {
    const el = navRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const set = () => document.documentElement.style.setProperty("--nav-h", `${el.offsetHeight}px`);
    set();
    const ro = new ResizeObserver(set);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const [pbRegions, setPbRegions] = useState(["asia", "eu", "us"]); // Global Playbook — multi-select, default All
  const toggleRegion = (r) => setPbRegions(prev => {
    const next = prev.includes(r) ? prev.filter(x => x !== r) : [...prev, r];
    if (next.length === 0) return prev;                              // keep at least one region on
    return PB_REGIONS.map(x => x.id).filter(id => next.includes(id)); // canonical asia→eu→us order
  });
  const [activeAsset, setActiveAsset]   = useState(ASSETS[0]);
  const [activeIncome, setActiveIncome] = useState(INCOME_PLAYS[0]);
  const [activeRegime, setActiveRegime] = useState(REGIMES[0]);
  // Pin survives reloads — an override you forgot about is exactly what the banner exists to
  // make visible, so it must not silently reset.
  const [regimePin, setRegimePin] = useState(() => cacheLoad("regime_pin_v1", { pinned: false, note: "", setAt: null }));
  const savePin = (p) => { setRegimePin(p); cacheSave("regime_pin_v1", p); };
  const [insurancePhase, setInsurancePhase] = useState("preCrash"); // Insurance tab — "preCrash" | "liquidity" | "recovery" | "def" | "inf" | "stag" | "hawkish"
  const [insurancePinned, setInsurancePinned] = useState(false);    // A3 — true once the user manually sets a phase; suppresses the vol-regime auto-suggest
  // A3 — manual override: clicking any phase pins it (same pattern as the regime pin). Auto-suggest
  // still computes and, when it diverges from the pin, surfaces a banner with a follow-signal action.
  const pickInsurancePhase = (k) => { setInsurancePhase(k); setInsurancePinned(true); };
  const followInsuranceSignal = () => { setInsurancePinned(false); };
  const [portfolioValue, setPortfolioValue] = useState(""); // Plan portfolio total (digits only), this browser only
  const [funds, setFunds]       = useState(DEFAULT_FUNDS);
  const [selectedFund, setSelectedFund] = useState(DEFAULT_FUNDS[0]);
  // Task 1b — manual recession-source overrides, keyed by recessionSrcKey. Loaded once from the
  // manual store; refreshed after a save by the RecessionEntryPanel via onSaved.
  const [recessionOverrides, setRecessionOverrides] = useState({});
  const [ismEntry, setIsmEntry] = useState(null);   // the hand-kept ISM print, shared by the growth card and the log
  const [manualStore, setManualStore] = useState(null);   // the whole manual-entry store, for the hand-kept ledger
  useEffect(() => {
    fetch("/api/manual-entry").then(r => r.json()).then(j => { setRecessionOverrides(j.recession || {}); setIsmEntry(j.ism || null); setManualStore(j); }).catch(() => {});
  }, []);
  // After a save from the hand-entry hub: re-read the store so the ledger's ages update.
  const refreshManual = () => {
    fetch("/api/manual-entry").then(r => r.json()).then(j => { setRecessionOverrides(j.recession || {}); setIsmEntry(j.ism || null); setManualStore(j); }).catch(() => {});
  };

  const { prices, loading: pricesLoading, updated: pricesUpdated, fetchPrices } = useLivePrices();
  const { live: liveInd, loading: indLoading, updated: indUpdated, error: indError, fetchIndicators } = useLiveIndicators();
  const { byRegion: pbData, loading: pbLoading, updatedBy: pbUpdatedBy, errorBy: pbErrorBy, fetchRegion: fetchPlaybookRegion } = useLivePlaybook();
  // Task 1a+1b — the recession table the whole app reads: manual override > auto-feed > static.
  const effectiveRecessionSources = useMemo(
    () => mergeRecessionSources(RECESSION_SOURCES, liveInd?.recessionFeeds || {}, recessionOverrides),
    [liveInd, recessionOverrides]
  );

  // ── THE REGIME, FROM THE SHARED ENGINE ──────────────────────────────────────
  // lib/regimeEngine.js runs the whole pipeline — merged sources, decayed consensus, announced
  // overlays, labour signal, context, probabilities, vintage — on the indicators payload. The
  // pre-read cron calls the same function on the same payload to write the daily log, so the
  // dashboard and the log cannot disagree about what the regime was.
  const fallbackRegimes = FALLBACK_REGIMES;
  const snap = useMemo(() => regimeSnapshot(liveInd, { overrides: recessionOverrides }), [liveInd, recessionOverrides]);
  const { recConsensus, recKalshi2027, laborView, laborAnnounced, laborExtras, derivedRegimes, regimeVintage } = snap;
  // ── THE HAND-KEPT LEDGER ─────────────────────────────────────────────────────
  // Every input a person keeps, with its age and what the system does when it is late. One list,
  // so nothing is overlooked for a while because its badge was on a tab nobody opened.
  // The Southbound feed, for the ledger only (the panel fetches its own) — the same edge-cached
  // ?smic=1 answer, so the ledger can say the flow is automatic rather than "missing".
  const [sbFeedTop, setSbFeedTop] = useState(null);
  useEffect(() => { fetch("/api/indicators?smic=1").then(r => r.json()).then(j => setSbFeedTop(j?.southbound || null)).catch(() => {}); }, []);
  // A Korea save's answer, held until the redeploy carries it into the Asia payload (newerKofia).
  const [kofiaSaved, setKofiaSaved] = useState(null);
  const ledger = useMemo(() => handKeptLedger({
    manual: manualStore || {}, kofia: newerKofia(pbData?.asia?.kofia?.latest || null, kofiaSaved),
    consts: {
      consensusVintage: CONSENSUS_VINTAGE, recessionSources: effectiveRecessionSources, recessionCadence: RECESSION_SOURCE_CADENCE,
      fedLanguage: FED_LANGUAGE_STATUS, secYields: SEC_YIELDS, southboundFeed: sbFeedTop,
      fedPathFeed: liveInd?.fedPathFeed ?? null, ismFeed: liveInd?.ismFeed ?? null,
      analystBoard: { asOf: "2026-06-29", cadence: 90 }, recessionProse: { asOf: "2026-11-08", cadence: 30 },
      announced: {
        pceCore: { ...ANNOUNCED_PRINTS.pceCore, fredAsOf: liveInd?.asOf?.pceCoreCurrent ?? null },
        gdpGrowth: { ...ANNOUNCED_PRINTS.gdpGrowth, fredAsOf: liveInd?.asOf?.gdpGrowth ?? null },
        labor: { label: "July Employment Situation", period: LABOR_ANNOUNCED.period, released: LABOR_ANNOUNCED.released, fredAsOf: liveInd?.labor?.empPop?.date ?? null },
      },
    },
    files: {
      holidaysThrough: Object.entries(HOLIDAYS).filter(([k]) => !k.startsWith("_")).flatMap(([, v]) => [...(v?.closed || []), ...(v?.half || [])]).sort().at(-1) ?? null,
      calendarEvents: Array.isArray(CALENDAR) ? CALENDAR : (CALENDAR?.events || []),
      uae: HOLIDAYS.UAE ? { ...HOLIDAYS.UAE, checkedAt: HOLIDAYS._uae?.checkedAt ?? null, names: HOLIDAYS._uae?.names ?? {}, openClosure: HOLIDAYS._uae?.openClosure ?? null } : null,
    },
  }), [manualStore, pbData, kofiaSaved, liveInd, effectiveRecessionSources, sbFeedTop]);
  const regimeProbFor = (id) => (derivedRegimes || fallbackRegimes)[
    { stag: "stagflation", ref: "reflationary", def: "deflationary", inf: "inflationary" }[id]
  ];


  // ── P0.2 — computed regime vs displayed regime, deliberately separate ────────
  // liveRegime is ALWAYS what the engine computes; it is never user-editable. viewRegime is
  // what the page renders (best/worst assets, roadmap, sorting) and IS user-selectable.
  // Full auto-switch would change the page underneath you with no record; full manual drifts
  // and goes stale silently. Keeping both, and showing the gap, is the point.
  const liveRegimeId = (() => {
    const src = derivedRegimes || fallbackRegimes;
    const byId = { stag: src.stagflation, ref: src.reflationary, def: src.deflationary, inf: src.inflationary };
    return Object.entries(byId).filter(([, v]) => v != null).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  })();
  const liveRegime = REGIMES.find(r => r.id === liveRegimeId) || REGIMES[0];
  // The pin carries WHY and WHEN, so a stale override is self-explaining rather than a mystery.
  const regimeDiverged = regimePin.pinned && activeRegime.id !== liveRegime.id;

  // ── THE MEASURED MARKET STATE (lib/marketState.js) ──
  // The gauges come from /api/indicators?state=1 (half-hour KV cache on the server); the regime is
  // combined here from the main payload's measured axes. Cached locally so the State tab paints the
  // last read at once and replaces it when the fetch lands.
  const [stateFeed, setStateFeed] = useState(() => cacheLoad("cache_marketstate_v1", null));
  const [stateFeedStatus, setStateFeedStatus] = useState({ loading: true, error: null, done: false });
  const loadStateFeed = useCallback(() => {
    return fetch(`${PROXY_BASE_URL}/indicators?state=1`).then(r => r.json()).then(j => {
      if (j?.ok) { setStateFeed(j); cacheSave("cache_marketstate_v1", j); setStateFeedStatus({ loading: false, error: null, done: true }); }
      else setStateFeedStatus({ loading: false, error: j?.error || "no conditions read", done: true });
    }).catch(e => setStateFeedStatus({ loading: false, error: String(e?.message || e), done: true }));
  }, []);
  useEffect(() => { loadStateFeed(); }, [loadStateFeed]);
  // The cross-check sources' statuses, for Data health — fetched when that tab opens.
  const [xcHealth, setXcHealth] = useState(null);
  useEffect(() => {
    if (tab !== "health" || xcHealth) return;
    fetch(`${PROXY_BASE_URL}/indicators?xc=1`).then(r => r.json()).then(setXcHealth).catch(e => setXcHealth({ ok: false, error: String(e?.message || e) }));
  }, [tab, xcHealth]);
  const fetchStateFeed = () => { setStateFeedStatus(s => ({ ...s, loading: true })); loadStateFeed(); };
  const mstate = useMemo(() => computeMarketState({
    axes: liveInd ? measuredAxes(liveInd, { ism: ismEntry }) : null,
    precomputed: stateFeed ? { conditions: stateFeed.conditions, conditionsWeekAgo: stateFeed.conditionsWeekAgo ?? null, liquidity: stateFeed.liquidity } : null,
    stance: FED_LANGUAGE_STATUS.status, stanceAsOf: FED_LANGUAGE_STATUS.lastUpdated,
    next: nextMeetingOdds(liveInd?.fedPathFeed ?? null), asOf: stateFeed?.at ?? null,
  }), [liveInd, ismEntry, stateFeed]);
  // The Hedges tab's phase follows the measured conditions (lib/marketState.js hedgePhase). The old
  // vol-term + OAS suggestion is the fallback while the gauges have not loaded.
  const insuranceSuggest = mstate.hedgePhase
    ? { phase: mstate.hedgePhase.id, why: `conditions: ${mstate.hedgePhase.why}` }
    : suggestInsurancePhase(pbData?.us?.volTerm, pbData?.us?.macro?.oas?.series);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- deliberate sync from storage, the network or a prop change; kept as is so behaviour does not change
    if (!insurancePinned && insuranceSuggest?.phase && insuranceSuggest.phase !== insurancePhase) setInsurancePhase(insuranceSuggest.phase);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- deps deliberately narrowed: the omitted values derive from the listed ones, or adding them would re-fire the effect
  }, [insuranceSuggest?.phase, insurancePinned]);
  // Income and hedges are ranked on the measured regime MIX (expected rank over the quadrant probabilities);
  // the consensus regime is the fallback while the axes have not loaded.
  const hedgeSorted = mstate.regime.available
    ? expectedRank(ASSETS, mstate.regime.probs, INS_RANK_KEY)
    : [...ASSETS].sort(byRank(rankKeyFor(INS_RANK_KEY, activeRegime.id)));
  const planRegime = (mstate.regime.available && REGIMES.find(r => r.id === mstate.regime.id)) || activeRegime;
  const incomeSorted = mstate.regime.available
    ? expectedRank(INCOME_PLAYS, mstate.regime.probs, INCOME_RANK_KEY)
    : [...INCOME_PLAYS].sort(byRank(rankKeyFor(INCOME_RANK_KEY, activeRegime.id)));
  const streetView = { id: liveRegime?.id ?? null, vintage: CONSENSUS_VINTAGE.label,
    probs: Object.fromEntries(["ref", "inf", "stag", "def"].map(id => [id, regimeProbFor(id)])) };
  const switchToLive = () => { setActiveRegime(liveRegime); savePin({ pinned: false, note: "", setAt: null }); };
  const keepPinned = (note) => savePin({ pinned: true, note: note ?? regimePin.note ?? "", setAt: regimePin.setAt || new Date().toISOString().slice(0, 10) });

  // Follow the engine unless the user has explicitly pinned a view.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- deliberate sync from storage, the network or a prop change; kept as is so behaviour does not change
    if (!regimePin.pinned && liveRegime && activeRegime.id !== liveRegime.id) setActiveRegime(liveRegime);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- deps deliberately narrowed: the omitted values derive from the listed ones, or adding them would re-fire the effect
  }, [liveRegime?.id, regimePin.pinned]);

  // ── P0.3 — append one row per day, with the RAW INPUTS so logic changes stay backtestable.
  // Guarded by a local marker so a day's worth of refreshes produces one write, not hundreds.
  // F3 — the live flag. assemble.js reads the store from the deployed bundle, so the
  // server-side copy only refreshes on redeploy; this holds the just-saved value so the
  // annotation appears the moment it is set.
  const [liveIntervention, setLiveIntervention] = useState(null);
  const [regimeHistory, setRegimeHistory] = useState([]);
  useEffect(() => { fetch("/api/regime-log?limit=90").then(r => r.json()).then(j => setRegimeHistory(j.rows || [])).catch(() => {}); }, []);
  useEffect(() => {
    if (!derivedRegimes || !liveRegime) return;
    if (!stateFeedStatus.done) return;                                 // wait for the gauges, so the row carries the measured state
    const today = new Date().toISOString().slice(0, 10);
    if (cacheLoad("regime_log_last_v1", null) === today) return;   // already logged today
    // The same row builder the cron uses, plus what only the client knows: the pinned view, the
    // tape state and the same-day HYG reading the delayed OAS print is later scored against.
    const body = regimeLogRow(snap, {
      date: today, source: 'client',
      extra: {
        hawkish_repricing: pbData?.us?.marketRegime?.state ?? null,
        view_regime: activeRegime.id, pinned: !!regimePin.pinned,
        hyg_chg: pbData?.us?.hyg?.changePct ?? null,
        hyg_qqq_divergence: pbData?.us?.hyg?.divergence?.spread ?? null,
        tape: pbData?.us?.marketRegime?.inputs ?? null,
        ladderSpread: pbData?.us?.ladder?.spread ?? null,
        inputs: { oas: liveInd?.creditSpread ?? null, tenY: liveInd?.tenY ?? null, twoY: liveInd?.twoY ?? null },
        axes: liveInd ? axesLogRow(measuredAxes(liveInd, { ism: ismEntry })) : null,
        state: stateLogRow(mstate),
      },
    });
    fetch("/api/regime-log", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), credentials: "include" })
      .then(r => r.ok ? cacheSave("regime_log_last_v1", today) : null)
      .catch(() => {});
  // eslint-disable-next-line react-hooks/exhaustive-deps -- deps deliberately narrowed: the omitted values derive from the listed ones, or adding them would re-fire the effect
  }, [derivedRegimes?.stagflation, liveRegime?.id, activeRegime.id, stateFeedStatus.done]);

  // ── P2.5 — OAS/HYG reconciliation, run on the same daily hook ───────────────
  // Necessarily retrospective: HY OAS for date D publishes ~2 business days later, so each
  // day we look BACK for logged days whose observation has since landed and score them.
  // Scoring only happens when BOTH sides exist — never on an assumed or interpolated print.
  const [oasRecon, setOasRecon] = useState([]);
  useEffect(() => { fetch("/api/manual-entry").then(r => r.json()).then(j => setOasRecon(j.oasRecon || [])).catch(() => {}); }, []);
  useEffect(() => {
    const oasSeries = pbData?.us?.macro?.oas?.series;
    if (!oasSeries?.length || !regimeHistory.length) return;
    const pending = pendingReconciliations(regimeHistory, oasSeries, oasRecon);
    if (!pending.length) return;
    fetch("/api/manual-entry", {
      method: "POST", headers: { "Content-Type": "application/json" }, credentials: "include",
      body: JSON.stringify({ oasRecon: pending }),
    })
      .then(r => r.ok ? fetch("/api/manual-entry").then(x => x.json()).then(j => setOasRecon(j.oasRecon || [])) : null)
      .catch(() => {});
  // eslint-disable-next-line react-hooks/exhaustive-deps -- deps deliberately narrowed: the omitted values derive from the listed ones, or adding them would re-fire the effect
  }, [regimeHistory.length, pbData?.us?.macro?.oas?.date, oasRecon.length]);
  const reconSummary = reconStats(oasRecon);

  useEffect(function() {
    loadFunds().then(function(saved) {
      if (saved) { setFunds(saved); setSelectedFund(saved[0]); }
    });
  }, []);

  // Auto-refresh live data on load. Cached values (from localStorage) render
  // immediately, so there's no static-fallback flash while this fetch runs.
  useEffect(function() {
    fetchIndicators();
    fetchPrices(HEADER_TICKERS);
  }, [fetchIndicators, fetchPrices]);

  // Income: quote the open category's tickers, so the yields shown are the feed's, not the authored ones.
  useEffect(function() {
    if (tab === "income") fetchPrices(activeIncome.tickers.map(t => t.t));
  }, [tab, activeIncome, fetchPrices]);

  // Fetch the Global Playbook when its tab is open or the region changes.
  useEffect(function() {
    if (tab === "global") pbRegions.forEach(r => fetchPlaybookRegion(r));
    // Credit detail and the yen toggle on Drivers (and the previous Macro layout) read the US payload.
    // Hedges too: its tape chip and fallback phase read pbData.us, which it never fetched itself.
    // Smart Money: the analyst board's FOMC row reads the latest statement from the US payload.
    // Ticker: the next-earnings card reads the calendar rows from the same payload.
    else if (tab === "drivers" || tab === "insurance" || tab === "calendar" || tab === "street" || tab === "ticker") fetchPlaybookRegion("us");
    // Data health: the hand-entry hub's Korea editor and the ledger's KOFIA rows read the Asia payload.
    else if (tab === "health") { fetchPlaybookRegion("asia"); fetchPlaybookRegion("us"); }
  }, [tab, pbRegions, fetchPlaybookRegion]);

  // Load manual deploy-stage toggles + portfolio value from localStorage
  useEffect(function() {
    try {
      const pv = localStorage.getItem("portfolio_total_value");
      // eslint-disable-next-line react-hooks/set-state-in-effect -- deliberate sync from storage, the network or a prop change; kept as is so behaviour does not change
      if (pv) setPortfolioValue(pv.replace(/[^0-9]/g, ""));
    } catch (_) { /* storage refused — a private window stores nothing, and none of this is load-bearing */ }
  }, []);
  function updatePortfolioValue(raw) {
    const digits = String(raw).replace(/[^0-9]/g, "");
    setPortfolioValue(digits);
    try { localStorage.setItem("portfolio_total_value", digits); } catch (_) { /* storage refused — a private window stores nothing, and none of this is load-bearing */ }
  }

  // "Updated 14:32" on a payload cached three weeks ago reads exactly like one fetched two
  // minutes ago, because the clock face repeats every day. The last successful indicator fetch is
  // restored from localStorage and re-rendered as "Live:" whether or not today's fetch worked, so
  // the timestamp is the only thing standing between a stale payload and a confident misread of
  // the macro board. Anything not from today therefore carries its DATE and says how old it is.
  // WITH THE ZONES: Dubai first, ET in brackets (lib/timeFmt.js). "Updated 15:53" once sat above
  // region panels reading exchange-local times and could not be reconciled with any of them.
  const fmtTime = d => (d ? dubaiEtStamp(d) : "—");

  // ── ONE ROW OF PAGES (src/pages/nav.js) ──
  // Each page is one job in the order a day runs; a page with several views shows them in a second
  // row, a page with one shows none. The open page is DERIVED from the open view, never stored.
  const page = pageOf(tab);
  // THE INPUTS, AT A GLANCE — what the status dot shows, from what is already loaded (nothing is
  // fetched for it). Red: the conditions read failed. Amber: serving a last good copy, a feed
  // erroring, or a hand-kept input stale or never entered. Green otherwise.
  const health = (() => {
    const jobNote = jobHealthNote(jobHealth);
    const feedErrs = Array.isArray(liveInd?.feedErrors) ? liveInd.feedErrors.length : 0;
    const handOut = (ledger?.counts?.stale || 0) + (ledger?.counts?.missing || 0);
    const notes = [];
    if (stateFeedStatus.error && !stateFeed) notes.push("the conditions read failed");
    if (stateFeed?.source === "stale") notes.push("gauges on their last good copy");
    if (feedErrs) notes.push(`${feedErrs} feed${feedErrs === 1 ? "" : "s"} erroring`);
    if (handOut) notes.push(`${handOut} hand-kept input${handOut === 1 ? "" : "s"} out of date`);
    if (jobNote) notes.push(jobNote);
    const level = (stateFeedStatus.error && !stateFeed) || jobNote ? "red" : notes.length ? "amber" : "green";
    return { level, title: notes.length ? `Data health: ${notes.join(", ")}. Click for detail.` : "Data health: every input current. Click for detail." };
  })();
  // What a Go bar line does once chosen (lib/goCommands.js says what it means).
  const runGo = (r) => {
    if (r.tab) {
      setTab(r.tab);
      if (r.tab === "gex" && r.symbol) setGexRequest({ symbol: r.symbol, n: Date.now() });
      if (r.tab === "ticker" && r.symbol) setTickerSym(r.symbol);
      if (r.anchor) setTimeout(() => document.getElementById(r.anchor)?.scrollIntoView({ behavior: "smooth", block: "start" }), 80);
    } else if (r.action === "refresh") { fetchPrices(HEADER_TICKERS); fetchIndicators(); }
    else if (String(r.action || "").startsWith("theme:")) setTheme(r.action.slice(6));
  };
  // THE ADDRESS BAR follows the open view (replaceState: no history entry per click), so a reload
  // stays put and the URL can be copied as a link; a hash typed or pasted in moves the view.
  const runGoRef = useRef(runGo);
  useEffect(() => { runGoRef.current = runGo; });
  useEffect(() => {
    if (link?.anchor) setTimeout(() => document.getElementById(link.anchor)?.scrollIntoView({ behavior: "smooth", block: "start" }), 400);
    const onHash = () => { const r = viewFromHash(window.location.hash); if (r) runGoRef.current(r); };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, [link]);
  useEffect(() => {
    // Gamma reads #gex/QQQ on the way in but writes plain #gex: its panel clears the request once
    // loaded and keeps its own symbol. The ticker page keeps one, so its symbol stays in the link.
    const h = hashForView(tab, tab === "ticker" ? tickerSym : null);
    if (h && window.location.hash !== h) { try { window.history.replaceState(null, "", h); } catch { /* sandboxed frame: the link is a convenience */ } }
  }, [tab, tickerSym]);

  return (
    <div style={{ background: C.bg, minHeight: "100vh", width: "100%", color: C.text, fontFamily: "'DM Sans', system-ui, sans-serif" }}>
      {/* ── HEADER ── */}
      {/* ── MASTHEAD — scrolls away on purpose ──
          The whole header used to be sticky: title, tagline, refresh, status block, tabs and the
          regime strip, all pinned. On a phone that is most of the screen permanently occupied by a
          name you already know. What has to stay is what you NAVIGATE and MONITOR with; the title
          is not that, so it scrolls and the bar below it pins. */}
      <div className="mwd-masthead" style={{ background: C.surf, padding: "14px 16px 0" }}>
        <div style={{ maxWidth: 1080, margin: "0 auto" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12, flexWrap: "wrap", gap: 8 }}>
            <div>
              <h1 className="mwd-title" style={{ margin: 0, fontSize: 19, fontWeight: 900, letterSpacing: -0.5 }}>
                📊 Market Watch Dashboard
              </h1>
              <p className="mwd-tagline" style={{ margin: 0, color: C.muted, fontSize: 13 }}>
                {PAGES.map(p => p.label).join(" · ")}
              </p>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", justifyContent: "flex-end", maxWidth: "100%" }}>
              <ThemeToggle theme={theme} setTheme={setTheme} />
              {/* Unified refresh — fires both prices and indicators */}
              <button
                onClick={() => {
                  fetchPrices(HEADER_TICKERS);
                  fetchIndicators();
                }}
                disabled={pricesLoading || indLoading}
                style={{ background: C.bg, color: C.mid, border: "1.5px solid " + C.bdr, borderRadius: 8, padding: "6px 12px", fontSize: 12, fontWeight: 700, cursor: "pointer", opacity: (pricesLoading || indLoading) ? 0.5 : 1, whiteSpace: "nowrap" }}
              >
                {(pricesLoading || indLoading) ? "⏳ Refreshing…" : "🔄 Refresh All"}
              </button>
              {(() => {
                // ── THE HEADER IS THE MEASURED STATE (lib/marketState.js) ──
                // It was the consensus regime with credit's veto (headerSignal) — a lookup on
                // strategists' recession odds. It is now the stage the conditions score implies,
                // coloured by the conditions band, with the score and the size it sets. The tape
                // stance for this session stays on the Daily Overview.
                const c = mstate.conditions, stg = mstate.stage;
                const tok = STATUS[BAND_STATUS[c?.band?.id]] || { color: C.mid, bg: C.inset, bdr: C.bdr };
                return (
                  <div style={{ background: tok.bg, border: "1.5px solid " + tok.bdr, borderRadius: 10, padding: "6px 14px", textAlign: "center", minWidth: 90, cursor: "pointer" }}
                       onClick={() => setTab("state")}
                       title="The measured market state: the stage the conditions score implies, the score and its band, and the size multiplier (regime mix × conditions). Opens Markets › State.">
                    <div style={{ color: C.lbl, fontSize: 10, letterSpacing: 2, textTransform: "uppercase", fontWeight: 700 }}>Market state</div>
                    <div style={{ color: tok.color, fontSize: 17, fontWeight: 900, lineHeight: 1, whiteSpace: "nowrap" }} title={stg ? `Stage ${stg.n} — ${stg.label}: ${stg.plan}` : undefined}>{stg ? `${stg.n} · ${stg.id.toUpperCase()}` : "—"}</div>
                    <div style={{ color: tok.color, fontSize: 10, marginTop: 2, opacity: 0.8, lineHeight: 1.2 }}>
                      {c?.score != null ? `conditions ${c.score} · ${c.band.label.toLowerCase()}${c.trend && c.trend !== "steady" ? `, ${c.trend}` : ""}` : "conditions loading"}
                    </div>
                    <div style={{ color: C.lbl, fontSize: 9, marginTop: 2, letterSpacing: 0.3 }}>{mstate.sizing?.total != null ? `size ×${mstate.sizing.total.toFixed(2)}` : "measured"}</div>
                  </div>
                );
              })()}
            </div>
          </div>
        </div>
      </div>

      {/* ── STICKY NAV ──
          Pages, views and the regime strip. Roughly a third the height of the old sticky header,
          which is what makes pinning it worth doing rather than something to scroll past. */}
      <div ref={navRef} className="mwd-sticky-nav" style={{ background: C.surf, borderBottom: "2px solid " + C.bdr, padding: "8px 16px 0", position: "sticky", top: 0, zIndex: 100 }}>
        <div style={{ maxWidth: 1080, margin: "0 auto" }}>
          {/* ── PAGE ROW ──
              Choosing a page opens its FIRST view. Ops carries the data-health dot, so the state of
              the inputs is visible from every page without a separate pill. */}
          <div className="mwd-tabrow mwd-grouprow" style={{ display: "flex", gap: 6, overflowX: "auto", WebkitOverflowScrolling: "touch", scrollbarWidth: "none" }}>
            {PAGES.map(pg => {
              const on = pg.id === page.id;
              const dot = pg.dot ? { green: C.green, amber: C.amber, red: C.red }[health.level] : null;
              const title = pg.dot ? health.title : pg.title;
              return (
                <button key={pg.id} className="mwd-group-btn" onClick={() => { if (!on) setTab(pg.tabs[0].id); }} title={title} aria-label={pg.dot ? `${pg.label}. ${health.title}` : pg.label} style={{
                  background: on ? C.blBg : "transparent",
                  border: "1.5px solid " + (on ? C.blue : C.bdr),
                  borderRadius: 999, color: on ? C.blue : C.mid,
                  padding: "5px 12px", fontSize: 13, fontWeight: 800,
                  cursor: "pointer", whiteSpace: "nowrap", flexShrink: 0,
                  display: "inline-flex", alignItems: "center", gap: 6,
                }}>
                  {dot && <span aria-hidden="true" style={{ width: 9, height: 9, borderRadius: 99, background: dot, display: "inline-block" }} />}
                  {pg.label}
                </button>
              );
            })}
            <button className="mwd-nav-pill" onClick={() => setGoOpen(true)} title="Go to any view: type a code like ECO or PORT, or a ticker with GEX. Shortcut: / or Ctrl+K" aria-label="Open the Go bar"
              style={{ background: "transparent", border: "1.5px solid " + C.bdr, borderRadius: 999, color: C.mid, padding: "5px 10px", fontSize: 12, fontWeight: 800,
                       cursor: "pointer", whiteSpace: "nowrap", flexShrink: 0, marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: 6 }}>
              <GoKey small /><span className="mwd-data-label" style={{ color: C.muted }}>/</span>
            </button>
          </div>
          {/* ── VIEW ROW — only on a page with more than one view ── */}
          {page.tabs.length > 1 ? (
            <div className="mwd-tabrow" style={{ display: "flex", gap: 0, marginTop: 6, overflowX: "auto", WebkitOverflowScrolling: "touch", scrollbarWidth: "none" }}>
              {page.tabs.map(t => (
                <button key={t.id} onClick={() => setTab(t.id)} style={{
                  background: "none", border: "none",
                  borderBottom: "3px solid " + (tab === t.id ? C.blue : "transparent"),
                  color: tab === t.id ? C.blue : C.muted,
                  padding: "8px 14px", fontSize: 14, fontWeight: 700,
                  cursor: "pointer", whiteSpace: "nowrap", marginBottom: -2, flexShrink: 0,
                }}>
                  {t.label}
                </button>
              ))}
            </div>
          ) : <div style={{ height: 8 }} />}
          {/* THE STATE STRIP — on every tab, sticky: the measured regime, conditions and policy
              (lib/marketState.js). The consensus regime and the credit ladder it used to show are
              on Research › Smart Money (folded, under the 13F data) and inside the conditions score. */}
          {(() => {
            const r = mstate.regime, c = mstate.conditions, pol = mstate.policy;
            const chip = (k, v, col, onClick) => (
              <span onClick={onClick} style={{ display: "inline-flex", alignItems: "baseline", gap: 6, whiteSpace: "nowrap", cursor: onClick ? "pointer" : "default" }}>
                <span style={{ fontSize: 9.5, fontWeight: 800, letterSpacing: 1, textTransform: "uppercase", color: C.lbl }}>{k}</span>
                <span style={{ fontSize: 12.5, fontWeight: 800, color: col }}>{v}</span>
              </span>
            );
            const flag = (txt) => <span style={{ fontSize: 10, fontWeight: 800, color: C.amber, background: C.aBg, border: "1px solid " + C.aBdr, borderRadius: 5, padding: "1px 6px", whiteSpace: "nowrap" }}>{txt}</span>;
            const pal = r.available ? REGIME_PALETTE[r.id] : null;
            const bandCol = { calm: C.green, caution: C.amber, stress: C.orange, crisis: C.red }[c?.band?.id] || C.mid;
            const regTxt = !r.available ? "no read" : r.contested
              ? `Between · ${["ref", "inf", "stag", "def"].sort((a, b) => r.probs[b] - r.probs[a]).slice(0, 2).map(id => `${regimeName(id)} ${r.probs[id]}%`).join(" / ")}`
              : `${REGIMES.find(x => x.id === r.id)?.label ?? r.label} ${r.probs[r.id]}%`;
            const streetDisagrees = r.available && liveRegime && !r.contested && liveRegime.id !== r.id;
            return (
              // WRAPS, NOT SCROLLS. On a 390px phone the strip ran past the edge with its scrollbar
              // hidden, so "Reflation 48% → deflation" read as cut off and the chips after it
              // were invisible. It now breaks onto a second line.
              <div style={{ display: "flex", columnGap: 14, rowGap: 4, alignItems: "center", flexWrap: "wrap", padding: "7px 2px 3px", borderTop: "1px solid " + C.bdr, marginTop: 4 }}>
                {chip("Regime", `${regTxt}${r.available && r.drifting ? ` → ${regimeName(r.drifting).toLowerCase()}` : ""}`, pal?.color || C.mid, () => setTab("state"))}
                <span style={{ color: C.bdr }}>·</span>
                {chip("Conditions", c?.score != null ? `${c.score} ${c.band.label}${c.trend === "rising" ? " ↑" : c.trend === "easing" ? " ↓" : ""}` : "—", bandCol, () => setTab("state"))}
                <span style={{ color: C.bdr }}>·</span>
                {chip("Fed", pol?.stance ? `${pol.stance}${pol.next?.hikeOdds != null && pol.next.hikeOdds >= 10 ? ` · hike ${Math.round(pol.next.hikeOdds)}%` : pol.next?.cutOdds != null && pol.next.cutOdds >= 10 ? ` · cut ${Math.round(pol.next.cutOdds)}%` : ""}` : "—",
                  pol?.stance === "tightening" ? C.red : pol?.stance === "easing" ? C.green : C.amber)}
                {mstate.sizing?.total != null && <><span style={{ color: C.bdr }}>·</span>{chip("Size", `×${mstate.sizing.total.toFixed(2)}`, C.text)}</>}
                {streetDisagrees && <span title={`The Street's consensus reads ${liveRegime.label} ${regimeProbFor(liveRegime.id)}% — see Research › Smart Money`}>{flag(`STREET: ${liveRegime.label.toUpperCase()}`)}</span>}
                {(() => { const ia = pbData?.us?.interventionAuto; if (!ia?.active) return null;
                  const g = ia.latest?.confirmation?.status === "confirmed" ? "CONFIRMED" : "SUSPECTED";
                  return <span title={ia.headline}>{flag(`⚑ YEN INTERVENTION ${g}`)}</span>; })()}
                {regimeDiverged && flag("📌 PINNED ≠ LIVE")}
                {(ledger.counts.stale + ledger.counts.missing) > 0 && <span onClick={() => runGo({ tab: "health", anchor: "hand-entry" })} style={{ cursor: "pointer" }} title={`${ledger.counts.stale} stale, ${ledger.counts.missing} never entered — open the hand-entry list`}>{flag(`✍ ${ledger.counts.stale + ledger.counts.missing} HAND-KEPT OUT`)}</span>}
                {stateFeed?.source === "stale" && flag("GAUGES: LAST GOOD COPY")}
              </div>
            );
          })()}
        </div>
      </div>

      {goOpen && <GoBar onClose={() => setGoOpen(false)} onRun={runGo} />}

      {/* ── CONTENT ── */}
      <div className="mwd-content-pad" style={{ maxWidth: 1080, margin: "0 auto", padding: "16px" }}>

        {/* Every tab is fail-soft: a render error shows a scoped error card instead of blanking
            the whole dashboard. key={tab} remounts the boundary on tab change, so an error on
            one tab clears when you navigate away rather than sticking. The footer stays
            OUTSIDE, so it renders even if the active tab dies. */}
        {/* P0.2 — divergence banner. Persistent and on EVERY tab, because a pinned view that
            no longer matches the engine is exactly the thing you stop noticing. Carries the
            note and the date it was set, so a stale override explains itself. */}
        {regimeDiverged && (
          <div style={{ marginBottom: 14, padding: "10px 14px", background: C.aBg, border: "1.5px solid " + C.aBdr, borderRadius: 10,
            display: "flex", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
            <span style={{ fontSize: 13, color: C.amber, fontWeight: 700, lineHeight: 1.5 }}>
              📌 Viewing <b>{activeRegime.label}</b> (pinned{regimePin.setAt ? ` ${regimePin.setAt}` : ""}).
              Live engine reads <b>{liveRegime.label}</b> ({regimeProbFor(liveRegime.id)}%).
              {regimePin.note ? <span style={{ fontStyle: "italic", color: C.mid }}> — “{regimePin.note}”</span> : null}
            </span>
            <span style={{ display: "flex", gap: 8, marginLeft: "auto" }}>
              <Btn onClick={switchToLive} color={C.onFill} bgColor={C.blue} label="Switch to live" />
              <Btn onClick={() => {
                const n = window.prompt("Why keep this pinned? (shown in the banner)", regimePin.note || "");
                if (n !== null) keepPinned(n);
              }} color={C.amber} bgColor={C.aBg} label="Keep pinned…" />
            </span>
          </div>
        )}

        <TabErrorBoundary key={tab} name={(VIEWS.find(t => t.id === tab)?.label || "This tab").replace(/^\S+\s/, "")}>
        <Suspense fallback={<div style={{ padding: 24, color: C.muted, fontSize: 13 }}>Loading…</div>}>

        {/* ── GAMMA EXPOSURE ──
            Self-contained: its own tab, its own endpoints, its own state. Nothing about it lives
            in this file beyond the mount, which is the whole point of building it separately. */}
        {/* A FAILED MACRO REFRESH IS SAID, ON EVERY TAB THAT READS IT. The error was rendered only
            on the retired Indicators tab, so State, Drivers, Plan, Hedges and Income kept drawing
            the last stored copy with nothing to say it was old. */}
        {newVersion && (
          <div style={{ padding: "8px 12px", marginBottom: 10, borderRadius: 8, background: C.blBg, border: "1px solid " + C.blue, color: C.blue, fontSize: 12.5, fontWeight: 700, display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            ↻ dvcap was updated since this tab opened.
            <button onClick={() => window.location.reload()} style={{ cursor: "pointer", fontSize: 12, fontWeight: 800, padding: "3px 10px", borderRadius: 7, border: "1.5px solid " + C.blue, background: C.surf, color: C.blue }}>Reload</button>
          </div>
        )}
        {indError && ["state", "drivers", "plan", "insurance", "income", "global", "street"].includes(tab) && (
          <div style={{ padding: "8px 12px", marginBottom: 10, borderRadius: 8, background: C.aBg, border: "1px solid " + C.aBdr, color: C.amber, fontSize: 12.5, fontWeight: 700 }}>
            ⚠ Macro indicators did not refresh — {indError} Showing the copy from {indUpdated ? dubaiEtStamp(indUpdated) : "an earlier load"}.
          </div>
        )}
        {/* A Go bar request is spent once Gamma has acted on it, so returning to the tab later opens it as usual. */}
        {tab === "gex" && <GexPanel request={gexRequest} onRequestDone={() => setGexRequest(null)} />}
        {/* The level tape and the watch list: a name picked there opens its board above. */}
        {tab === "gex" && <div style={{ marginTop: 14 }}><LevelTape onOpen={(s) => setGexRequest({ symbol: s, n: Date.now() })} /></div>}
        {/* Unusual Whales flow under the board (build step 8): hidden unless the session can read it. */}
        {tab === "gex" && <FlowPanel />}
        {/* The Console's rows reach the ticker page from the store this browser already loaded; the
            page shows them and sends them nowhere. */}
        {tab === "ticker" && <TickerPanel key={tickerSym} symbol={tickerSym} onSymbol={setTickerSym}
          consoleRows={Array.isArray(manualStore?.console?.rows) ? manualStore.console.rows : null}
          calendarExtra={[...(pbData?.us?.calendar || []), ...(pbData?.us?.calendarAuto?.events || [])]}
          onOpenGamma={(s) => { setGexRequest({ symbol: s, n: Date.now() }); setTab("gex"); }}
          onOpenConsole={() => setTab("console")} />}
        {tab === "ratios" && <RatiosPanel />}
        {/* The feed's calendar rows add announced Treasury auctions to the hand-kept list. */}
        {tab === "calendar" && <CalendarPanel extra={[...(pbData?.us?.calendar || []), ...(pbData?.us?.calendarAuto?.events || [])]} autoSources={pbData?.us?.calendarAuto?.sources || null} />}

        {/* ── TRADE CONSOLE (Tier 3) ── */}
        {tab === "console" && (
          <TradeConsole
            // THE MEASURED REGIME, as the header shows it. The console was handed the consensus
            // engine's pick (the Street's stagflation) while the strip above it read Goldilocks
            // — so the multiplier tile marked Stagflation "live" and each card's regime fit
            // argued from it. The consensus regime stays where it belongs, on the Street chip.
            liveRegime={(mstate.regime.available && REGIMES.find(r => r.id === mstate.regime.id)) || liveRegime}
            liveInd={liveInd}
            creditDanger={creditStatus(liveInd?.creditSpread) === "DANGER"}
            // The consensus engine's own pick and qualifier, for the "consensus engine was ×…"
            // comparison the sizer prints beside the measured multiplier.
            consensusRegime={liveRegime}
            contested={!!derivedRegimes?.contested}
            regimeDiverged={regimeDiverged}
            regimeVintage={regimeVintage}
            marketState={mstate.regime.available && mstate.conditions.band ? { probs: mstate.regime.probs, band: mstate.conditions.band.id } : null}
            prices={prices}
            fetchPrices={fetchPrices}
            pricesLoading={pricesLoading}
          />
        )}

        {/* ── MARKET WATCH: STATE / DRIVERS / DATA HEALTH (src/MarketState.jsx) ── */}
        {tab === "state" && (
          <StateView st={mstate} feed={stateFeed} loading={stateFeedStatus.loading || indLoading} error={stateFeedStatus.error}
            onRefresh={() => { fetchStateFeed(); fetchIndicators(); }}
            streetLabel={liveRegime ? `${liveRegime.label} ${regimeProbFor(liveRegime.id)}%` : null} />
        )}
        {tab === "drivers" && (
          <DriversPage mstate={mstate} stateFeed={stateFeed} liveInd={liveInd} ismEntry={ismEntry} setIsmEntry={setIsmEntry}
            laborView={laborView} laborExtras={laborExtras} laborAnnounced={laborAnnounced} pbData={pbData} reconSummary={reconSummary}
            setLiveIntervention={setLiveIntervention} setTab={setTab} />
        )}
        {tab === "health" && (
          <OpsPage ledger={ledger} stateFeed={stateFeed} liveInd={liveInd} indUpdated={indUpdated} xcHealth={xcHealth} jobHealth={jobHealth}
            onOpenTicker={(sym) => runGo({ tab: "ticker", symbol: sym })}
            renderEditor={(editor) => {
              // The same components, props and save paths as on their own tabs.
              if (editor === "ism") return <IsmEntryPanel entry={ismEntry} feed={liveInd?.ismFeed} onChange={(v) => { setIsmEntry(v); refreshManual(); }} />;
              if (editor === "usfr") return <UsfrSecYieldForm liveInd={liveInd} onSaved={refreshManual} />;
              if (editor === "korea") return pbData?.asia?.kofia
                ? <KoreaManualEntry kofia={pbData.asia.kofia} gate2={pbData.asia.won?.gate2 ?? null} onSaved={(latest) => { if (latest) setKofiaSaved(latest); fetchPlaybookRegion("asia"); }} />
                : <div style={{ fontSize: 12, color: C.muted }}>Loading the Asia payload the Korea entry reads…</div>;
              if (editor === "fedPath") return <FedPathCard effr={liveInd?.fedPathFeed?.effr ?? liveInd?.currentFedFunds ?? null} feed={liveInd?.fedPathFeed ?? null} onSaved={refreshManual} />;
              if (editor === "southbound") return <SouthboundPanel onSaved={refreshManual} />;
              if (editor === "intervention") return <InterventionToggle
                jpyChangePct={pbData?.us?.cross?.fx?.rows?.find(r => r.sym === "JPY=X")?.changePct ?? null}
                dxyChangePct={pbData?.us?.cross?.fx?.rows?.find(r => r.sym === "DX-Y.NYB")?.changePct ?? null}
                onChange={(v) => { setLiveIntervention(v); refreshManual(); }} auto={pbData?.us?.interventionAuto ?? null} />;
              if (editor === "recession") return <RecessionEntryPanel overrides={recessionOverrides} onSaved={(v) => { setRecessionOverrides(v); refreshManual(); }} />;
              return null;
            }} />
        )}

        {/* ── RULES & ALERTS (src/pages/AlertsPage.jsx, lib/alerts.js) ── */}
        {tab === "alerts" && <AlertsPage />}


        {/* ── RESULTS (src/ResultsView.jsx): the book vs SPY by book, and every closed trade — Book redesign B5 ── */}
        {(tab === "results" || tab === "performance") && <ResultsView />}
        {/* ── THE NEW BOOK (src/BookBlotter.jsx, lib/bookBlotter.js): revamp Phase 2 ── */}
        {tab === "blotter" && <BookBlotter />}
        {/* ── RISK (src/RiskView.jsx, lib/bookRisk.js): Book redesign B4 ── */}
        {/* ── PIPELINE (src/PipelineView.jsx, lib/ideas.js): Book redesign B6 ── */}
        {tab === "pipeline" && <PipelineView onGo={setTab} />}
        {tab === "risk" && <RiskView mstate={mstate} allocations={POSTURE_ALLOCATIONS} onGo={setTab} />}
        {/* ── THE UAE DIVIDEND BASKET (src/UaeIncomePanel.jsx, lib/uaeIncome.js) ── */}
        {tab === "uae" && <UaeIncomePanel />}
        {/* ── THE PAPER TRIAL (src/MlsPanel.jsx) ── */}
        {tab === "mls" && <MlsPanel />}
        {tab === "noiseband" && <NoiseBandPanel />}

        {/* ── PLAN ── */}
        {tab === "plan" && (
          <PlanView st={mstate} allocations={POSTURE_ALLOCATIONS} bucketMeta={POSTURE_BUCKET_META} statusTone={postureTone}
            fillNote={(t) => fillLiveRates(t, liveCashYield(liveInd))} portfolioValue={portfolioValue} onPortfolioValue={updatePortfolioValue} onGo={setTab} />
        )}

        {/* ── INSURANCE ── */}
        {tab === "insurance" && (
          <HedgesView insurancePhase={insurancePhase} insuranceSuggest={insuranceSuggest} planRegime={planRegime} mstate={mstate}
            regimeProbFor={regimeProbFor} pbData={pbData} pickInsurancePhase={pickInsurancePhase} insurancePinned={insurancePinned}
            followInsuranceSignal={followInsuranceSignal} liveInd={liveInd} hedgeSorted={hedgeSorted} activeAsset={activeAsset}
            setActiveAsset={setActiveAsset} prices={prices} fetchPrices={fetchPrices} pricesLoading={pricesLoading} pricesUpdated={pricesUpdated} />
        )}

        {/* ── INCOME ── */}
        {tab === "income" && (
          <IncomeView incomeSorted={incomeSorted} planRegime={planRegime} mstate={mstate} activeIncome={activeIncome}
            setActiveIncome={setActiveIncome} prices={prices} fetchPrices={fetchPrices} pricesLoading={pricesLoading} liveInd={liveInd} />
        )}

        {/* ── SMART MONEY ── */}
        {tab === "street" && (
          <ResearchPage funds={funds} selectedFund={selectedFund} setSelectedFund={setSelectedFund} prices={prices} fetchPrices={fetchPrices}
            pricesLoading={pricesLoading} pricesUpdated={pricesUpdated} setTab={setTab} mstate={mstate} streetView={streetView}
            recession={{ liveInd, pbData, laborView, liveRegime, recConsensus, effectiveRecessionSources, recessionOverrides, setRecessionOverrides, stateFeed, recKalshi2027 }} />
        )}

        {/* ── DAILY OVERVIEW ── */}
        {/* ── TODAY (revamp Phase 3): what needs Stu and where the book stands, above the read ── */}
        {tab === "global" && <TodayPanel onOpenBlotter={() => setTab("blotter")} />}
        {tab === "global" && (
          <GlobalPlaybook
            /* The stance card runs the regime guard client-side. The MEASURED state: the combined
               probability of the two hostile quadrants, and the conditions band (Stress or Crisis
               withholds RISK-ON on its own). The consensus regime only while the axes load. */
            regime={mstate.regime.available
              ? { id: mstate.regime.probs.stag >= mstate.regime.probs.def ? "stag" : "def", label: `${regimeName("stag")} or ${regimeName("def")} (measured)`,
                  pct: mstate.regime.probs.stag + mstate.regime.probs.def, band: mstate.conditions.band?.id ?? null, score: mstate.conditions.score }
              : { id: liveRegime?.id, label: liveRegime?.label, pct: regimeProbFor(liveRegime?.id) }}
            /* The two slower layers the stance card names beside today's tape, and the IF/THEN
               transitions whose stage feeds its DO — the same measured state the Market State tab shows. */
            layers={{
              regime: mstate.regime.available ? mstate.regime.headline : null,
              conditions: mstate.conditions.band ? `${mstate.conditions.band.label}${mstate.conditions.score != null ? ` (${mstate.conditions.score})` : ""}` : null,
              transitions: mstate.transitions || [],
            }}
            liveIntervention={liveIntervention}
            reconSummary={reconSummary}
            byRegion={pbData}
            onOpenCalendar={() => setTab("calendar")}
            regions={pbRegions}
            toggleRegion={toggleRegion}
            loading={pbLoading}
            errorBy={pbErrorBy}
            updatedBy={pbUpdatedBy}
            onRefresh={() => pbRegions.forEach(r => fetchPlaybookRegion(r))}
            fmtTime={fmtTime}
          />
        )}


        </Suspense>
        </TabErrorBoundary>

        {/* FOOTER */}
        <div style={{ color: C.lbl, fontSize: 12, textAlign: "center", marginTop: 20, paddingTop: 14, borderTop: "1px solid " + C.bdr }}>
          Data: SEC 13F (Q3 2026 · positions as of Sep 30, filed by the Nov 16 deadline · read direct from EDGAR) — Pershing files via public parent Pershing Square Inc., Fairfax non-13F · FRED / ICE BofA / US Treasury · Berkshire cash + T-bills $377.4B is the Q3 10-Q (Nov 9; $356.9B net of unsettled T-bill purchases).<br />
          Editable fund data auto-saves to browser storage · Global family portfolio (UAE/HK/Canada) — consult local tax advisors for withholding treatment · Not investment advice.
        </div>
      </div>
    </div>
  );
}