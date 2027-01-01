"""What the strategies made on real NSE option closes, on contracts that existed.

    python3 scripts/research_real_prices.py          tables
    python3 scripts/research_real_prices.py --json   figures used by the site panel

Prices are the official daily closes in history/. A strike that did not trade
that day is priced from the volatility of its traded neighbours. One lot of 65,
all charges, 1 point slippage per side. Results before July 2025 were used to
choose rules; later results only to judge them.
"""

import bisect
import csv
import gzip
import json
import math
import statistics
import sys
from collections import defaultdict
from datetime import date, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DAY = date.fromisoformat
SPLIT = DAY("2025-07-01")
LOT, RATE, CALM = 65, 0.065, 0.13


def cdf(x):
    return 0.5 * math.erfc(-x / math.sqrt(2))


def model(kind, spot, strike, years, vol):
    root = vol * math.sqrt(years)
    d = (math.log(spot / strike) + (RATE + vol * vol / 2) * years) / root
    disc = strike * math.exp(-RATE * years)
    call = spot * cdf(d) - disc * cdf(d - root)
    return call if kind == "CE" else call - spot + disc


def implied(kind, spot, strike, years, value):
    low, high = 0.01, 3.0
    if not model(kind, spot, strike, years, low) + 0.05 < value < model(kind, spot, strike, years, high):
        return None
    for _ in range(40):
        mid = (low + high) / 2
        if model(kind, spot, strike, years, mid) > value:
            high = mid
        else:
            low = mid
    return low


class Market:
    def __init__(self):
        self.quotes, self.spot = defaultdict(lambda: {"CE": {}, "PE": {}}), {}
        listed = defaultdict(set)
        with gzip.open(ROOT / "history/nifty-option-history.csv.gz", "rt", encoding="utf-8") as handle:
            for r in csv.DictReader(handle):
                day, expiry = DAY(r["date"]), DAY(r["expiry"])
                self.spot[day] = float(r["spot"])
                if (expiry - day).days > 70:
                    continue
                self.quotes[day, expiry][r["option_type"]][int(float(r["strike"]))] = float(r["close"])
                listed[expiry].add(day)
        self.days = sorted(self.spot)
        self.at = {d: i for i, d in enumerate(self.days)}
        # A contract that traded on its own expiry day really settled then.
        self.expiries = [e for e in sorted(listed) if e in listed[e]]
        last = {(e.year, e.month): e for e in self.expiries}
        self.monthly = [e for e in last.values() if e.day >= 22]

    def price(self, day, expiry, kind, strike):
        spot = self.spot[day]
        if day >= expiry:
            return max(0.0, spot - strike if kind == "CE" else strike - spot)
        chain = self.quotes.get((day, expiry), {}).get(kind)
        if not chain:
            return None
        if strike in chain:
            return chain[strike]
        ks, years = sorted(chain), (expiry - day).days / 365
        i = bisect.bisect(ks, strike)
        vols = [(k, v) for k in ks[max(0, i - 3) : i + 3] if (v := implied(kind, spot, k, years, chain[k]))]
        if not vols:
            return None
        below, above = [p for p in vols if p[0] < strike], [p for p in vols if p[0] > strike]
        if below and above:
            (a, x), (b, y) = below[-1], above[0]
            vol = x + (y - x) * (strike - a) / (b - a)
        else:
            vol = min(vols, key=lambda p: abs(p[0] - strike))[1]
        return model(kind, spot, strike, years, vol)

    def entry_day(self, expiry, before):
        target = expiry - timedelta(before)
        i = bisect.bisect_right(self.days, target) - 1
        if i < 0 or (target - self.days[i]).days > 4 or (self.days[i], expiry) not in self.quotes:
            return None
        return self.days[i]

    def volatility(self, day, n=20):
        """Close-to-close, last 20 moves, annualised."""
        i = self.at[day]
        if i < n:
            return None
        s = [self.spot[d] for d in self.days[i - n : i + 1]]
        return math.sqrt(sum(math.log(b / a) ** 2 for a, b in zip(s, s[1:])) / n * 252)


def costs(orders, day, slip=1.0):
    stt = 0.000625 if day < DAY("2024-10-01") else 0.001 if day < DAY("2026-04-01") else 0.0015
    total = 0.0
    for qty, premium in orders:
        value = abs(qty) * premium * LOT
        fees = value * 0.0003553 + value / 1e6
        total += 20 + fees + (20 + fees) * 0.18 + min(slip, max(0.05, premium / 2)) * abs(qty) * LOT
        total += value * stt if qty < 0 else value * 0.00003
    return total


def load_iv_rank():
    """IV Rank from the site's daily file (starts Jan 2025), as the site has it."""
    days, seen, rank = {}, [], {}
    with open(ROOT / "chain-data-daily.csv", encoding="utf-8") as handle:
        for r in csv.DictReader(handle):
            days[DAY(r["date"])] = (float(r["ce_iv"]) / 100, float(r["pe_iv"]) / 100)
    last = None
    for day in sorted(days):
        low, high = sorted(days[day])
        mid = (low + high) / 2
        if 0.05 <= mid <= 1.5 and not (low > 0 and (low < 0.03 or high / low > 3)):
            last = mid
        seen.append(last)
        window = [v for v in seen[-252:] if v]
        spread = max(window) - min(window) if window else 0
        rank[day] = (last - min(window)) / spread * 100 if spread else 50.0
    return rank


IV_RANK = load_iv_rank()


def expected_move(m, day, expiry):
    """One standard deviation to expiry, from that day's at-the-money straddle."""
    atm = math.floor(m.spot[day] / 50 + 0.5) * 50
    ends = [m.price(day, expiry, k, atm) for k in ("CE", "PE")]
    return None if None in ends else sum(ends) / 0.8


def regime_trade(m, expiry):
    """Canvas A1: first passing day from 45 to 39 days before expiry."""
    for before in range(45, 38, -1):
        day = expiry - timedelta(before)
        if day not in m.at or day not in IV_RANK or m.at[day] < 60:
            continue
        i = m.at[day]
        moves = [m.spot[m.days[j]] - m.spot[m.days[j - 1]] for j in range(i - 12, i + 1)]
        up, down = sum(max(x, 0) for x in moves), sum(max(-x, 0) for x in moves)
        trend = 100 * abs(up - down) / (up + down) if up + down else 20
        move = expected_move(m, day, expiry)
        if move is None or IV_RANK[day] < 35 or (trend < 20 and IV_RANK[day] >= 50):
            continue
        ema = m.spot[m.days[0]]
        for d in m.days[1 : i + 1]:
            ema = m.spot[d] * 2 / 51 + ema * 49 / 51
        side, kind = (1, "CE") if m.spot[day] >= ema else (-1, "PE")
        atm = math.floor(m.spot[day] / 50 + 0.5) * 50
        k1, k2 = (math.floor((m.spot[day] + side * x * move) / 50 + 0.5) * 50 for x in (0.25, 0.85))
        a, b = m.price(day, expiry, kind, k1), m.price(day, expiry, kind, k2)
        if a is None or b is None or 4 * b - a < 0.10 * abs(k2 - k1):
            continue
        return play(m, expiry, before, [(1, kind, k1 - atm), (-4, kind, k2 - atm)])
    return None


def play(m, expiry, before, legs, stop=0, puts=""):
    """legs: (signed quantity, kind, offset from ATM). Returns (entry day, P&L)."""
    day = m.entry_day(expiry, before)
    if not day:
        return None
    atm = math.floor(m.spot[day] / 50 + 0.5) * 50
    book = [(q, k, atm + off, m.price(day, expiry, k, atm + off)) for q, k, off in legs]
    if any(p is None for *_, p in book):
        return None
    paid = costs([(q, p) for q, _, _, p in book], day)
    limit = stop * abs(sum(q * p for q, _, _, p in book)) * LOT
    long_k = min((k for q, _, k, _ in book if q > 0), default=0)
    short_k = min((k for q, _, k, _ in book if q < 0), default=0)
    for now in m.days[m.at[day] + 1 :]:
        marks = [m.price(now, expiry, t, k) for _, t, k, _ in book]
        if None in marks:
            continue
        gross = sum(q * (v - p) * LOT for (q, _, _, p), v in zip(book, marks))
        if now >= expiry or (stop and gross <= -limit):
            orders = [(-q, v) for (q, *_), v in zip(book, marks) if not (now >= expiry and v == 0)]
            return day, gross - paid - costs(orders, now)
        left, spot, strikes = (expiry - now).days, m.spot[now], None
        if puts in ("500", "half move") and long_k < spot < short_k and left > 7:
            move = expected_move(m, now, expiry)
            if puts == "500":
                strikes = long_k, long_k - 500
            elif move:
                strikes = long_k, math.floor((long_k - move / 2) / 50 + 0.5) * 50
        elif puts == "boost" and spot < long_k and left > 20 and IV_RANK.get(now, 0) > 45:
            move = expected_move(m, now, expiry)
            if move:
                strikes = tuple(math.floor((spot - x * move) / 50 + 0.5) * 50 for x in (1, 1.5))
        if strikes:
            pair = [(q, "PE", k, m.price(now, expiry, "PE", k)) for q, k in zip((-2, 2), strikes)]
            if all(p for *_, p in pair):
                puts = ""
                paid += costs([(q, p) for q, _, _, p in pair], now)
                book += pair
    return None


# The breakeven rule. Name: (bought call, sold call, number sold).
RULE = {
    "Calmer": (300, 700, 3),
    "Standard": (300, 700, 4),
    "More premium": (400, 800, 5),
}
# Shapes the position finder may offer, each with its own history.
FINDER = [(a, a + w, n) for a in range(0, 601, 100) for w in (300, 400, 500, 600) for n in (3, 4, 5)]
GAP = (0.035, 0.05)


def first_days(m):
    """First trading day of each week with the monthly expiry nearest 45 days."""
    weeks = {}
    for day in m.days:
        weeks.setdefault(day.isocalendar()[:2], day)
    out = []
    for day in weeks.values():
        reach = [e for e in m.monthly if 25 <= (e - day).days <= 66]
        if reach:
            expiry = min(reach, key=lambda e: abs((e - day).days - 45))
            if expiry != m.monthly[-1] or (expiry - day).days >= 31:
                out.append((expiry, day))
    return out


def rule_trade(m, expiry, day, long_off, short_off, sold, gap=GAP, adjust=True):
    """Buy 1 call, sell several higher; buy back all but one on the first close
    at or above breakeven. Returns (day, P&L, adjusted) or None when skipped."""
    spot, atm = m.spot[day], math.floor(m.spot[day] / 50 + 0.5) * 50
    low, high = atm + long_off, atm + short_off
    a, b = m.price(day, expiry, "CE", low), m.price(day, expiry, "CE", high)
    if a is None or b is None:
        return None
    credit = sold * b - a
    even = high + (credit + high - low) / (sold - 1)
    if credit <= 0 or (gap and not gap[0] <= even / spot - 1 <= gap[1]):
        return None
    book = [(1, low, a), (-sold, high, b)]
    paid, banked, adjusted = costs([(1, a), (-sold, b)], day), 0.0, False
    for now in m.days[m.at[day] + 1 :]:
        marks = [m.price(now, expiry, "CE", k) for _, k, _ in book]
        if None in marks:
            continue
        if now >= expiry:
            gross = sum(q * (v - p) * LOT for (q, _, p), v in zip(book, marks))
            orders = [(-q, v) for (q, *_), v in zip(book, marks) if v]
            return day, banked + gross - paid - costs(orders, now), adjusted
        if adjust and not adjusted and m.spot[now] >= even:
            adjusted = True
            paid += costs([(sold - 1, marks[1])], now)
            banked = (sold - 1) * (b - marks[1]) * LOT
            book[1] = (-1, high, b)
    return None


def rule_row(m, shape, **how):
    rows = [(e, *t) for e, d in first_days(m) if d in m.at and (d, e) in m.quotes and (t := rule_trade(m, e, d, *shape, **how))]
    months = defaultdict(float)
    for e, _, p, _ in rows:
        months[e] += p
    by_month = stats([months[e] for e in sorted(months)])
    return {
        **split([r[:3] for r in rows]),
        # Trades in one expiry move together, so the t-score counts expiries.
        "expiries": by_month["n"],
        "worst_expiry": by_month["worst"],
        "t_expiry": by_month["t"],
        "adjusted": sum(r[3] for r in rows),
    }


def stats(pnl):
    if not pnl:
        return {"n": 0, "total": 0, "win": 0, "worst": 0, "drawdown": 0, "t": 0}
    run = peak = down = 0.0
    for x in pnl:
        run += x
        peak = max(peak, run)
        down = max(down, peak - run)
    spread = statistics.stdev(pnl) if len(pnl) > 1 else 0
    return {
        "n": len(pnl),
        "total": round(run),
        "win": round(100 * sum(x > 0 for x in pnl) / len(pnl), 1),
        "worst": round(min(pnl)),
        "drawdown": round(down),
        "t": round(statistics.mean(pnl) / spread * math.sqrt(len(pnl)), 2) if spread else 0,
    }


C, P = "CE", "PE"
RATIO = [(1, C, 300), (-4, C, 800)]
SHORT = [(1, C, 300), (-4, C, 700)]
CURRENT = {
    "+300/+700 (3× stop)": (SHORT, 3, ""),
    "1:4 (3× stop + put spread)": (RATIO, 3, "500"),
    "1:4 (3× stop)": (RATIO, 3, ""),
    "1:4 + CE wing": ([*RATIO, (1, C, 1500)], 0, ""),
    "1:4 plain": (RATIO, 0, ""),
    "Canvas A9 (put spread)": (RATIO, 0, "half move"),
    "Canvas A11 (Profit Boost)": (RATIO, 0, "boost"),
    "Call-OI + wing (3× stop)": ([(1, C, 650), (-4, C, 1050), (3, C, 2150)], 3, ""),
    "Profit Breakout Hedge": ([(-1, C, 1050), (-1, P, -550), (2, C, 1450), (2, P, -950)], 0, ""),
}
CAPPED = [*SHORT, (3, C, 1500)]


def weekly(m, expiry, shape):
    """Six days before expiry, strikes set by the ATM straddle (expected move)."""
    day = m.entry_day(expiry, 6)
    if not day:
        return None
    atm = math.floor(m.spot[day] / 50 + 0.5) * 50
    ends = [m.price(day, expiry, k, atm) for k in (C, P)]
    if None in ends:
        return None
    move = sum(ends)

    def off(x):
        return max(50, math.floor(x * move / 50 + 0.5) * 50)

    legs = {
        "Short straddle": [(-1, C, 0), (-1, P, 0)],
        "Short strangle at 1.5× expected move": [(-1, C, off(1.5)), (-1, P, -off(1.5))],
        "Iron condor at 1×, 400 wide": [(-1, C, off(1)), (1, C, off(1) + 400), (-1, P, -off(1)), (1, P, -off(1) - 400)],
        "Iron fly, wings at 1×": [(-1, C, 0), (-1, P, 0), (1, C, off(1)), (1, P, -off(1))],
        "Bull put spread at 1×, 400 wide": [(-1, P, -off(1)), (1, P, -off(1) - 400)],
        "Bear call spread at 1×, 400 wide": [(-1, C, off(1)), (1, C, off(1) + 400)],
        "Long straddle": [(1, C, 0), (1, P, 0)],
    }[shape]
    return play(m, expiry, 6, legs)


SHAPES = [
    "Short straddle",
    "Short strangle at 1.5× expected move",
    "Iron condor at 1×, 400 wide",
    "Iron fly, wings at 1×",
    "Bull put spread at 1×, 400 wide",
    "Bear call spread at 1×, 400 wide",
    "Long straddle",
]


def split(rows):
    return {
        "all": stats([p for _, _, p in rows]),
        "chosen_on": stats([p for e, _, p in rows if e < SPLIT]),
        "judged_on": stats([p for e, _, p in rows if e >= SPLIT]),
    }


def main(args):
    m = Market()

    def trades(expiries, make):
        return [(e, *t) for e in expiries if (t := make(e))]

    out = {"listed": {}, "current": {}, "calm": {}, "weekly": {}, "rule": {}}
    reach = [e for e in m.expiries if e - timedelta(45) >= m.days[0]]
    out["listed"] = {"expiries": len(reach), "tradeable_at_45": sum(bool(m.entry_day(e, 45)) for e in reach)}
    for name, (legs, stop, puts) in CURRENT.items():
        out["current"][name] = split(trades(m.monthly, lambda e: play(m, e, 45, legs, stop, puts)))
    out["current"]["Canvas A1 (regime gate)"] = split(trades(m.monthly, lambda e: regime_trade(m, e)))
    for name, legs in (("capped", CAPPED), ("uncapped", SHORT)):
        rows = trades(m.expiries, lambda e: play(m, e, 28, legs))
        vol = {e: m.volatility(d) for e, d, _ in rows}
        calm = [r for r in rows if vol[r[0]] is not None and vol[r[0]] <= CALM]
        rough = [r for r in rows if vol[r[0]] is not None and vol[r[0]] > CALM]
        out["calm"][name] = {**split(calm), "not_calm": stats([p for *_, p in rough])}
    for shape in SHAPES:
        out["weekly"][shape] = split(trades(m.expiries, lambda e: weekly(m, e, shape)))
    for name, shape in RULE.items():
        out["rule"][name] = rule_row(m, shape)
    out["rule"]["Standard, over 5% away"] = rule_row(m, RULE["Standard"], gap=(GAP[1], 1))
    out["rule"]["Standard, never adjusted"] = rule_row(m, RULE["Standard"], adjust=False)
    if "--json" in args:
        rows = {"/".join(map(str, shape)): rule_row(m, shape) for shape in FINDER}
        # Offer only shapes with 100+ trades, a t-score of 2 and a profit in both halves.
        out["finder"] = {k: v for k, v in rows.items() if v["all"]["n"] >= 100 and v["t_expiry"] >= 2 and min(v["chosen_on"]["total"], v["judged_on"]["total"]) > 0}
        print(json.dumps(out, ensure_ascii=False))
        return

    def line(name, s):
        a, b, c = s["all"], s["chosen_on"], s["judged_on"]
        print(f"{name:38}{a['n']:4}{a['win']:7}%{a['total']:>12,}{a['worst']:>11,}{a['drawdown']:>11,}{a['t']:>7}{b['total']:>12,}{c['total']:>12,}")

    print(f"Contracts trading 45 days before expiry: {out['listed']['tradeable_at_45']} of {out['listed']['expiries']}\n")
    head = f"{'':38}{'n':>4}{'win':>8}{'total':>12}{'worst':>11}{'drawdown':>11}{'t':>7}{'to Jun-25':>12}{'from Jul-25':>12}"
    for title, key in (("Current strategies, monthly expiries, 45 days", "current"), ("+300/+700 at 28 days, only after calm markets", "calm"), ("Weekly trades, 6 days", "weekly")):
        print(title + "\n" + head)
        for name, s in out[key].items():
            line(name, s)
        print()
    print("Breakeven rule, one trade a week, monthly expiry nearest 45 days\n" + head)
    for name, s in out["rule"].items():
        line(name, s)
        print(f"{'':38}adjusted {s['adjusted']}, worst expiry {s['worst_expiry']:,}, t by expiry {s['t_expiry']} over {s['expiries']}")


if __name__ == "__main__":
    main(sys.argv[1:])
