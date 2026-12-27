// src/pages/nav.js — the dashboard's pages, in nav order.
//
// FIVE PAGES (revamp Phase 3, 19 Dec 2026). Nine pages had grown one feature at a time. A desk
// screen answers three questions in order: what needs me, what is my risk, what is the market
// doing. So:
//
//   Today → Markets → Book → Research → Ops
//
// Markets holds every read of the market (state, drivers, ratios, gamma, one ticker, the calendar).
// Book holds everything about the positions (the console, the new blotter, plan, hedges, income,
// performance). Rules & Alerts moved to Ops beside data health; each position's own rules live in
// its drawer on the Book blotter. Every view keeps its id, so the Go bar (lib/goCommands.js) and the
// error boundary still land where they did. The address bar carries the open view as #<id>
// (lib/goCommands.js viewFromHash), and old names (#positions, #risk) resolve through the Go bar.
//
// `dot: true` marks the page whose pill carries the data-health dot (green / amber / red).
export const PAGES = Object.freeze([
  { id: "today",    label: "Today",       title: "Daily Overview: the day's read across regions", tabs: [
    { id: "global",    label: "🌏 Daily Overview" },
  ] },
  { id: "markets",  label: "Markets",     title: "The market: state, drivers, ratios, gamma, one ticker, the calendar", tabs: [
    { id: "state",     label: "🧭 State"    },
    { id: "drivers",   label: "📈 Drivers"  },
    { id: "ratios",    label: "⚖️ Ratios"   },
    { id: "gex",       label: "🌀 Gamma"    },
    { id: "ticker",    label: "🔎 Ticker"   },
    { id: "calendar",  label: "📅 Calendar" },
  ] },
  { id: "book",     label: "Book",        title: "The book: positions, plan, hedges, income and performance", tabs: [
    { id: "blotter",   label: "🧾 Positions" },
    { id: "risk",      label: "📐 Risk" },
    { id: "pipeline",  label: "🗂️ Pipeline" },
    { id: "console",   label: "🎚️ Sizing (old console)" },
    { id: "plan",      label: "🎯 Plan"   },
    { id: "insurance", label: "🛡️ Hedges" },
    { id: "income",    label: "💰 Income" },
    { id: "uae",       label: "🏙️ UAE income" },
    { id: "results",   label: "📊 Results" },
  ] },
  { id: "research", label: "Research",    title: "Smart Money (13F) and the paper trials", tabs: [
    { id: "street",    label: "🏦 Smart Money" },
    { id: "mls",       label: "🧪 Paper trial" },
    { id: "noiseband", label: "📈 Noise band" },
  ] },
  { id: "ops",      label: "Ops",         title: "Data health, job health, and every rule and alert", dot: true, tabs: [
    { id: "health",    label: "🩺 Data health" },
    { id: "alerts",    label: "🔔 Rules & Alerts" },
  ] },
]);

// Every view, flat — what the error boundary and the Go bar look up by id.
export const VIEWS = Object.freeze(PAGES.flatMap(p => p.tabs));

// The page a view sits on. Derived from the open view, never stored beside it: two sources of truth
// for "where am I" is how a nav ends up highlighting one thing while showing another.
export const pageOf = (viewId) => PAGES.find(p => p.tabs.some(t => t.id === viewId)) || PAGES[0];
