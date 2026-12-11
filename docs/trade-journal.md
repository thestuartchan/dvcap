# The trade journal

dvcap is the record of every closed trade (10 Dec 2026). Pages read it through the Book connector.

## Where each entry comes from

| Trade | Source | Id |
|---|---|---|
| Swing, hold, hedge, spread (any console row that closed) | the console, read live on every call | `cr-<rowId>` |
| Round trip the console never held (scalps, 0DTE, QQQ/SPY options ≤ 7 DTE) | Flex statement orders, cut flat to flat per contract | `fx-<orderId>:<conid>` |
| Today's round trips | IBKR's same-day report, `provisional: true` | same `fx-` id, replaced by tomorrow's statement |
| Before the cutover | the Day Trading Journal artifact, imported once | the artifact's own id (`ib-…`) |

- **Day rule:** unchanged (`lib/dayTradeJournal.js journalReason`).
- **Rolled leg:** not an entry. Its P&L is in the row that replaced it.
- **Same trade on a console card and in a round trip:** one entry (the round trip).

## Fields

- **Filled in by dvcap:** symbol, legs, side, qty, times, avg in/out, fills, P&L (USD too), kind, plan, R, rule hits, day context, rule set.
- **Kind:**
  - `day`: the day rule.
  - `family`: plan sleeve or row tag.
  - `hedge`: hedge or Nikkei sleeve.
  - `hold`: long, UAE or cash sleeve, or held 30+ days.
  - `swing`: the rest.
- **R** = pnlUsd ÷ risk. Risk is:
  1. the plan's stop on a share or future, or
  2. the debit paid, or
  3. a credit spread's width less the credit, or
  4. 1R = $2,000.
  - `rBasis` says which.
  - A long option or debit spread risks the debit paid even with no plan (Stu, 11 Dec 2026). With no plan, shares, futures and short options take 1R.
- **Plan:** the console's `planId`, or the plan whose contracts the trade traded (filled > 0, staged by the day after it opened). Carries `filledPct`.
  - IBKR is right: `planMismatch` names any disagreement.
  - No staged plan: the Position Desk card the console row was tracked under stands in (`planId` `desk:<deskId>`): its first stop and take-profit, and the stop/exit wording as `wrongIf`. Each Desk save is kept by console row (`dvcap:tradejournal:deskplans:v1`, 400 days), so a card's rules outlive its close. A console `planId: null` still means no plan.
- **Rule hits:** Desk rules hit or due at the 16:20 check while the row was open. Recorded from 10 Dec 2026.
- **Day context:** for an option day trade, that morning's Signal Board row (plans verdict, QQQ/SPY median R and P(≥1×), cushion).
- **Stu's fields:** lesson (≤ 200 chars), tags, copy / from / notCopy. Kept apart from the entries, so a rebuild never touches them.

## Stats

Computed server-side (`lib/tradeJournal.js summaryOf`), the page's maths moved here:

- net, win rate, PF, avg win/loss, per trade, per day, best/worst, avg R
- Sortino, max drawdown
- own vs copy, by kind, by rule set, by trader

## Connector tools

| Tool | Does |
|---|---|
| `get_journal({from, to, kind, scope, entries})` | entries + summary (default: last 30 days) |
| `put_journal_note({id, lesson, tags, copy, from, notCopy})` | Stu's fields only |
| `put_rule_set({id?, date, name, note})` / `{id, delete:true}` | rule sets |
| `put_journal_import({weeks, marks, rules, cutover})` | one-off migration from the artifact |
| `put_journal_rebuild({from, to})` | read a Flex range into the journal (fills a gap) |
| `get_positions` | adds `closedToday: [{journalId, …}]` |

## Redis

`dvcap:tradejournal:` + `fills:v1:<month>`, `entries:v1:<month>`, `notes:v1`, `rulesets:v1`, `rulehits:v1`, `today:v1`, `meta:v1`.

Private. Never posted anywhere public.
