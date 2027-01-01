"""Independent check of the strategy backtests.

Shares no code with the site. It reads the raw daily closes, prices options
with its own Black-Scholes, applies each strategy's own rules (3x stop, add-on
put spread, profit boost, regime gate) and charges full costs.

    python3 scripts/validate_backtests.py                  table
    python3 scripts/validate_backtests.py --json           machine readable
    python3 scripts/validate_backtests.py --end 2026-12-31 last expiry included
    python3 scripts/validate_backtests.py --estimates      no real option closes,
        which is what the site does while they are not loaded

Settings match the site's Run ALL: 45-day entry, lot 75 for expiries up to
30-Dec-2025 then 65, slippage 1 point per side, Rs 20 per order, real option
closes where the site uses them.
"""

import csv
import gzip
import json
import math
import sys
from datetime import date, timedelta
from pathlib import Path
from statistics import median

ROOT = Path(__file__).resolve().parent.parent
RATE = 0.065
DAY = date.fromisoformat


def norm_cdf(x):
    return 0.5 * math.erfc(-x / math.sqrt(2))


def price(kind, spot, strike, years, vol):
    if years <= 0:
        return max(0.0, spot - strike if kind == "CE" else strike - spot)
    root = vol * math.sqrt(years)
    d1 = (math.log(spot / strike) + (RATE + vol * vol / 2) * years) / root
    d2 = d1 - root
    disc = strike * math.exp(-RATE * years)
    if kind == "CE":
        return spot * norm_cdf(d1) - disc * norm_cdf(d2)
    return disc * norm_cdf(-d2) - spot * norm_cdf(-d1)


def load_days():
    days, expiries = {}, set()
    with open(ROOT / "chain-data-daily.csv", encoding="utf-8") as handle:
        for row in csv.DictReader(handle):
            day = DAY(row["date"])
            expiries.add(DAY(row["expiry"]))
            ce, pe = float(row["ce_iv"]) / 100, float(row["pe_iv"]) / 100
            days[day] = {"d": day, "s": float(row["spot"]), "ce": ce, "pe": pe, "iv": (ce + pe) / 2}
    obs = [days[k] for k in sorted(days)]
    good, ivs, last, ema = [], [], None, obs[0]["s"]
    for i, o in enumerate(obs):
        lo, hi = min(o["ce"], o["pe"]), max(o["ce"], o["pe"])
        usable = 0.05 <= o["iv"] <= 1.5 and not (lo > 0 and (lo < 0.03 or hi / lo > 3))
        if usable:
            good.append(o)
            last = o["iv"]
            o["mark"] = {k: o[k] for k in ("iv", "ce", "pe")}
        elif good:
            o["mark"] = {k: median(x[k] for x in good[-5:]) for k in ("iv", "ce", "pe")}
        else:
            o["mark"] = dict.fromkeys(("iv", "ce", "pe"), 0.15)
    return obs, sorted(expiries)


OBS, EXPIRIES = load_days()
BY_DAY = {o["d"]: o for o in OBS}
QUOTES = {}


def load_quotes(wanted):
    """Real option closes for the entry days and settlement days we need."""
    with gzip.open(ROOT / "history/nifty-option-history.csv.gz", "rt", encoding="utf-8") as handle:
        for r in csv.DictReader(handle):
            if (r["date"], r["expiry"]) in wanted and r["close"]:
                key = (r["date"], r["expiry"], r["option_type"], int(float(r["strike"])))
                QUOTES[key] = float(r["close"])


def on_or_before(day):
    found = [o for o in OBS if o["d"] <= day]
    return found[-1] if found else None


def quote(o, expiry, kind, strike):
    value = QUOTES.get((str(o["d"]), str(expiry), kind, strike))
    if value is None:
        return None
    disc = strike * math.exp(-RATE * max(0, (expiry - o["d"]).days) / 365)
    low = max(0.0, o["s"] - disc if kind == "CE" else disc - o["s"])
    slack = max(0.1, low * 0.005)
    cap = o["s"] if kind == "CE" else disc
    return value if low - slack <= value <= cap + slack else None


def costs(orders, lot, slip, day):
    """orders: (sign, qty, price). Returns brokerage, taxes, fees and slippage."""
    stt = 0.000625 if day < DAY("2024-10-01") else 0.001 if day < DAY("2026-04-01") else 0.0015
    total = 0.0
    for sign, qty, premium in orders:
        value = premium * qty * lot
        fees = value * 0.0003553 + value * 10 / 1e7
        total += 20 + fees + (20 + fees) * 0.18 + slip * qty * lot
        total += value * stt if sign < 0 else value * 0.00003
    return total


def weekly_expiries():
    """One expiry per weekly cycle (a holiday can list both Monday and Tuesday)."""
    out, anchor = [], None
    for e in EXPIRIES:
        if out and (e - anchor).days <= 3:
            usual = 3 if out[-1] < DAY("2025-09-01") else 1

            def score(x, usual=usual):
                return (2 if x.weekday() == usual else 1) if x in BY_DAY else 0

            if score(e) > score(out[-1]):
                out[-1] = e
            continue
        out.append(e)
        anchor = e
    return out


def to_50(x):
    return math.floor(x / 50 + 0.5) * 50


def trade(rules, expiry, end, slip=1.0):
    target = expiry - timedelta(45)
    if expiry > end or target < OBS[0]["d"]:
        return None
    lot = 75 if expiry <= DAY("2025-12-30") else 65
    entry = on_or_before(target)
    if (target - entry["d"]).days > 4:
        return None
    atm = to_50(entry["s"])
    legs = [(1 if a == "BUY" else -1, t, atm + off, q) for a, t, off, q in rules["legs"]]

    def value(o, kind, strike, dte):
        return price(kind, o["s"], strike, dte / 365, o["mark"]["iv"])

    hold_only = not (rules.get("stop") or rules.get("add"))
    dte0 = (expiry - entry["d"]).days
    book = []
    for sign, kind, strike, qty in legs:
        real = quote(entry, expiry, kind, strike) if hold_only else None
        book.append((sign, kind, strike, qty, value(entry, kind, strike, dte0) if real is None else real))
    paid = costs([(s, q, p) for s, _, _, q, p in book], lot, slip, entry["d"])
    stop = rules.get("stop", 0) * lot * abs(sum(s * q * p for s, _, _, q, p in book))
    k1 = next(k for s, _, k, _ in legs if s > 0)
    k2 = next(k for s, _, k, _ in legs if s < 0)

    day, added, reason = entry["d"], None, "Expiry"
    while True:
        day += timedelta(1)
        if day.weekday() > 4 and day < expiry:
            continue
        o, traded = BY_DAY.get(day) or on_or_before(day), day in BY_DAY
        dte, spot = (expiry - day).days, o["s"]
        marks = [value(o, t, k, dte) for _, t, k, _, _ in book]
        gross = sum(s * q * (m - p) * lot for (s, _, _, q, p), m in zip(book, marks))
        if traded and stop and gross <= -stop:
            reason = "Stop"
            break
        if day >= expiry:
            break
        rule = rules.get("add")
        if rule and traded and not added:
            pair = None
            if k1 < spot < k2 and dte > 7:
                pair = (k1, k1 - 500)
            if pair:
                added = str(day)
                new = [(s, "PE", k, 2, value(o, "PE", k, dte)) for s, k in ((-1, pair[0]), (1, pair[1]))]
                paid += costs([(s, q, p) for s, _, _, q, p in new], lot, slip, day)
                book += new
    closing = [
        (-s, q, m) for (s, _, _, q, _), m in zip(book, marks) if not (dte <= 0 and m == 0)
    ]
    return {
        "expiry": str(expiry),
        "entry": str(entry["d"]),
        "exit": str(day),
        "reason": reason,
        "added": added,
        "pnl": gross - paid - costs(closing, lot, slip, day),
    }


RATIO = [("BUY", "CE", 300, 1), ("SELL", "CE", 800, 4)]
STRATEGIES = {
    "Long Range 1:4 Call Ratio Spread": {"legs": RATIO},
    "Profit Breakout 0.20 Sell + 2× 0.10 Hedge": {
        "legs": [("SELL", "CE", 1050, 1), ("SELL", "PE", -550, 1), ("BUY", "CE", 1450, 2), ("BUY", "PE", -950, 2)]
    },
    "Smooth Profile 1:4 Call Ratio Spread + CE Wing (+1500)": {"legs": [*RATIO, ("BUY", "CE", 1500, 1)]},
    "Managed 1:4 Call Ratio Spread (3× Stop)": {"legs": RATIO, "stop": 3},
    "Managed 1:4 Call Ratio Spread (3× Stop + Put Spread)": {"legs": RATIO, "stop": 3, "add": "put500"},
    "Managed 1:4 Call Ratio +300/+700 (3× Stop)": {"legs": [RATIO[0], ("SELL", "CE", 700, 4)], "stop": 3},
    "Call-OI BE 1:4 + Wing Defined (3× Stop)": {
        "legs": [("BUY", "CE", 650, 1), ("SELL", "CE", 1050, 4), ("BUY", "CE", 2150, 3)],
        "stop": 3,
    },
}


def summarise(trades):
    by_day = {}
    for t in trades:
        by_day[t["exit"]] = by_day.get(t["exit"], 0) + t["pnl"]
    running = peak = drawdown = 0.0
    for day in sorted(by_day):
        running += by_day[day]
        peak = max(peak, running)
        drawdown = max(drawdown, peak - running)
    return {
        "total": round(running),
        "win": round(100 * sum(t["pnl"] > 0 for t in trades) / len(trades), 1) if trades else 0,
        "trades": len(trades),
        "worst": round(min((t["pnl"] for t in trades), default=0)),
        "dd": round(drawdown),
        "stops": sum(t["reason"] == "Stop" for t in trades),
        "added": sum(bool(t["added"]) for t in trades),
    }


def main(args):
    end = DAY(args[args.index("--end") + 1]) if "--end" in args else OBS[-1]["d"]
    weeks = weekly_expiries()
    if "--estimates" not in args:
        load_quotes({(str(on_or_before(e - timedelta(45))["d"]), str(e)) for e in weeks if e - timedelta(45) >= OBS[0]["d"]})
    out = {}
    for name, rules in STRATEGIES.items():
        trades = [t for e in weeks if (t := trade(rules, e, end))]
        out[name] = {**summarise(trades), "list": trades}
    if "--json" in args:
        print(json.dumps(out, ensure_ascii=False))
        return
    print(f"{'Strategy':56}{'Trades':>7}{'Win %':>7}{'Total':>13}{'Worst':>11}{'Drawdown':>12}{'Stops':>6}{'Added':>6}")
    for name, r in out.items():
        print(
            f"{name:56}{r['trades']:>7}{r['win']:>7}{r['total']:>13,}{r['worst']:>11,}"
            f"{r['dd']:>12,}{r['stops']:>6}{r['added']:>6}"
        )


if __name__ == "__main__":
    main(sys.argv[1:])
