// lib/fedLanguage.js — the FOMC statement stance, kept by hand after each meeting or minutes.
//
// Moved out of src/App.jsx so the server side (the regime-log cron, lib/marketState.js's policy
// layer) reads the same stance the dashboard shows. The display vocabulary (FED_LANGUAGE_STATES:
// labels and colours) stays with the UI.
// ─── FED LANGUAGE STATUS ──────────────────────────────────────────────────────
// Manually-updated status card (no live fetch). Update the STATUS fields below
// after each FOMC meeting / significant Fed communication. The six STATES
// definitions are stable and only change on explicit request (active_tightening added 2026-09-27).
export const FED_LANGUAGE_STATUS = {
  status: "active_tightening", // current state — update manually (back to active_tightening on 2026-12-13: the Dec 9 hike ends the Oct 28 pause, and the December dots add two more hikes in 2027)
  lastUpdated: "2026-12-13",
  lastEvent: "December FOMC (Dec 8–9) — HIKED 25bp to 4.00–4.25%, 12–0; December SEP raises the 2027 dot to 4.6",
  decision: "HIKED 25bp to 4.00–4.25% — the second hike of the cycle, after the Oct 28 pause",
  vote: "12–0",
  dissents: "None. October's two hawkish dissenters (Cook, Hammack) got their hike; nobody dissented for a hold or a cut",
  dissentNote: "Unanimous: the October split closed in the hawkish direction",
  guidance: "Wording firmer than October: \"Today's policy action will help support a timely return of inflation to the Committee's 2 percent goal. The Committee will deliver price stability.\" The wait-and-see line (\"The accumulation of more information…\") is gone. December SEP median (Table 1): fed funds 4.1 at end-2026 (this meeting's level), 4.6 at end-2027 (two more 25bp hikes), 4.1 end-2028, 3.6 end-2029, longer run 3.4 (September: 4.1 / 4.1 / 3.9 / 3.6 / 3.2).",
  summary: "Tightening again, and the dots say more to come. The committee hiked 25bp to 4.00–4.25% on Dec 9, unanimously, and described activity as \"expanding at a strong pace\", with strong productivity, robust capital investment and inflation that \"remains elevated\". The December projections lift growth (GDP 2.9% in 2026, 2.5% in 2027; September 2.3 / 2.4), keep unemployment at 4.1–4.2%, edge core PCE up for 2027 (2.7%; September 2.5) and move the 2027 policy median from 4.1 to 4.6 — about two more hikes next year — with the longer-run rate up from 3.2 to 3.4. No minutes yet for this meeting (due about three weeks after it).",
  bias: "Active tightening — unanimous hike, two more 25bp hikes in the 2027 median, longer-run rate up to 3.4",
  nextEvent: "December minutes (about Dec 30), then FOMC Jan 26–27 (no SEP)",
  source: "federalreserve.gov — FOMC statement of 2026-12-09 (press release monetary20261209a), the December 2026 Summary of Economic Projections (fomcprojtabl20261209, Table 1) and the 2027 meeting calendar (fomccalendars, updated 2026-12-09)",
};
