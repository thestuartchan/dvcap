#!/usr/bin/env python3
"""Band -> past the middle earnings tracker (the live side of the Dec 2026 BB earnings backtest).

The rule, exactly as backtested (10 years, 18 big-tech names):
  - Bollinger bands: 20-day, 2 standard deviations (population, as TradingView draws them), set from the
    close BEFORE the report, so the move cannot widen its own band. %B: 0 = lower band, 0.5 = middle, 1 = upper.
  - Reaction day: of the report day and the next session, the one with the bigger opening gap (most of these
    names report after the close). It is only decided once both sessions have traded.
  - Signal: the reaction close moved %B by 0.5 or more (at least middle-to-edge).
  - Band -> past the middle: %B before > 0.75 and after < 0.5 (down), or before < 0.25 and after > 0.5 (up).
  - Outcome: return held in the earnings direction from the reaction close at 1, 5, 10 and 20 sessions, and
    the 10-session return net of QQQ's move in the same direction. Backtest: kept going 69% at 10 sessions.

Research only: market data, no account data. Prices are Yahoo daily bars fetched with curl (proxy-aware).

  scan      python3 -I scripts/bb-earnings-tracker.py scan --dates dates.json --since 2026-12-01 --out new.json
            dates.json: {"ORCL": ["2026-12-09", ...], ...} report dates (calendar dates, time not needed).
            Writes every decided reaction since --since, with signal / pattern flags; band_middle lists the hits.
  outcomes  python3 -I scripts/bb-earnings-tracker.py outcomes --open open.json --out out.json
            open.json: [{"t": "ORCL", "react": "2026-12-10", "dir": "down"}, ...]
"""
import argparse, json, math, subprocess, sys
from datetime import datetime, timezone

N, K = 20, 2.0
HORIZONS = (1, 5, 10, 20)
UA = "Mozilla/5.0 (research script)"
TICKERS = ["AAPL", "MSFT", "NVDA", "GOOGL", "AMZN", "META", "TSLA", "AVGO", "ORCL", "AMD", "MU", "NFLX",
           "CRM", "ADBE", "PLTR", "INTC", "QCOM", "ARM"]


def bars(symbol, rng="1y"):
    """Daily bars [{d, o, c}] from Yahoo's chart API, split-adjusted. Raises on a fetch failure."""
    url = f"https://query1.finance.yahoo.com/v8/finance/chart/{symbol}?range={rng}&interval=1d"
    raw = subprocess.run(["curl", "-sS", "--max-time", "25", "-A", UA, url], capture_output=True, text=True, check=True).stdout
    r = json.loads(raw)["chart"]["result"][0]
    q = r["indicators"]["quote"][0]
    out = []
    for i, ts in enumerate(r["timestamp"]):
        o, c = q["open"][i], q["close"][i]
        if o is None or c is None:
            continue
        # Daily bars are stamped at the New York open; +4h keeps the stamp on the New York date.
        out.append({"d": datetime.fromtimestamp(ts + 4 * 3600, tz=timezone.utc).strftime("%Y-%m-%d"), "o": o, "c": c})
    return out


def bands(closes):
    m = sum(closes) / len(closes)
    sd = math.sqrt(sum((c - m) ** 2 for c in closes) / len(closes))
    return m - K * sd, m, m + K * sd


def pctb(c, lo, hi):
    return (c - lo) / (hi - lo) if hi > lo else 0.5


def tier(price):
    return "Retail-friendly" if price <= 200 else "Mid ticket" if price <= 450 else "Heavy ticket"


def reaction(b, report):
    """(index of the reaction session, timing) or (None, reason) while it cannot be decided yet."""
    days = [x["d"] for x in b]
    i0 = next((i for i, d in enumerate(days) if d >= report), None)
    if i0 is None:
        return None, "not traded yet"
    if i0 < N + 1:
        return None, "not enough history"
    if days[i0] == report:
        if i0 + 1 >= len(b):
            return None, "waiting for the next session to compare gaps"
        before = abs(b[i0]["o"] / b[i0 - 1]["c"] - 1)
        after = abs(b[i0 + 1]["o"] / b[i0]["c"] - 1)
        return (i0 + 1, "after close") if after >= before else (i0, "before open")
    return i0, "non-trading day"


def scan(dates, since):
    out = []
    for t, ds in sorted(dates.items()):
        ds = sorted(d for d in set(ds) if d >= since)
        if not ds:
            continue
        b = bars(t)
        for report in ds:
            r, timing = reaction(b, report)
            if r is None:
                out.append({"t": t, "report": report, "status": "pending", "why": timing})
                continue
            p = r - 1
            lo, mid, hi = bands([x["c"] for x in b[p - N + 1:p + 1]])
            cp, cr = b[p]["c"], b[r]["c"]
            b0, b1 = pctb(cp, lo, hi), pctb(cr, lo, hi)
            up = cr > cp
            if (b0 > 0.75 and b1 < 0.5) or (b0 < 0.25 and b1 > 0.5):
                pattern = "band to past the middle"
            elif 0.25 <= b0 <= 0.75 and (b1 > 1 or b1 < 0):
                pattern = "middle to past a band"
            else:
                pattern = None
            out.append({"t": t, "report": report, "react": b[r]["d"], "timing": timing, "status": "decided",
                        "dir": "up" if up else "down", "from": ("lower band" if up else "upper band") if pattern == "band to past the middle" else None,
                        "move_pct": round((cr / cp - 1) * 100, 2), "b0": round(b0, 3), "b1": round(b1, 3),
                        "signal": abs(b1 - b0) >= 0.5, "pattern": pattern,
                        "entry_close": round(cr, 2), "band_lo": round(lo, 2), "band_mid": round(mid, 2), "band_hi": round(hi, 2),
                        "tier": tier(b[-1]["c"])})
    return out


def outcomes(open_rows):
    q = bars("QQQ")
    qi = {x["d"]: i for i, x in enumerate(q)}
    cache, out = {}, []
    for row in open_rows:
        t = row["t"]
        if t not in cache:
            cache[t] = bars(t)
        b = cache[t]
        idx = {x["d"]: i for i, x in enumerate(b)}
        r = idx.get(row["react"])
        res = {"t": t, "react": row["react"]}
        if r is None:
            res["error"] = "reaction day not in the price history"
            out.append(res)
            continue
        d = 1 if row["dir"] == "up" else -1
        for k in HORIZONS:
            if r + k < len(b):
                res[f"r{k}"] = round((b[r + k]["c"] / b[r]["c"] - 1) * 100 * d, 2)
                if k == 10 and row["react"] in qi and b[r + k]["d"] in qi:
                    qr = (q[qi[b[r + k]["d"]]]["c"] / q[qi[row["react"]]]["c"] - 1) * 100 * d
                    res["x10"] = round(res["r10"] - qr, 2)
        res["sessions"] = len(b) - 1 - r
        res["closed"] = "r20" in res
        res["last_close"] = round(b[-1]["c"], 2)
        res["last_date"] = b[-1]["d"]
        out.append(res)
    return out


def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("scan"); s.add_argument("--dates", required=True); s.add_argument("--since", required=True); s.add_argument("--out", required=True)
    o = sub.add_parser("outcomes"); o.add_argument("--open", required=True); o.add_argument("--out", required=True)
    a = ap.parse_args()
    if a.cmd == "scan":
        dates = {t: v for t, v in json.load(open(a.dates)).items() if t in TICKERS}
        rows = scan(dates, a.since)
        hits = [x for x in rows if x.get("pattern") == "band to past the middle" and x.get("signal")]
        json.dump({"since": a.since, "reactions": rows, "band_middle": hits}, open(a.out, "w"), indent=1)
        print(f"{len(rows)} reactions ({sum(x['status'] == 'pending' for x in rows)} pending), {len(hits)} band -> past the middle")
    else:
        rows = outcomes(json.load(open(a.open)))
        json.dump(rows, open(a.out, "w"), indent=1)
        print(f"{len(rows)} open signals updated, {sum(1 for x in rows if x.get('closed'))} reached 20 sessions")


if __name__ == "__main__":
    sys.exit(main())
