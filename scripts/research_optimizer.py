"""The study behind "Best position now" on the Trade signal page.

    python3 scripts/research_optimizer.py          tables
    python3 scripts/research_optimizer.py --json   figures used by the page

Every 1-by-n call ratio on a grid, with and without bought calls 1,000 points
above the sold ones to cap the loss, traded by the breakeven rule of
research_real_prices.py: one trade a week, monthly expiry nearest 45 days,
breakeven 3.5-5% above NIFTY, all but one sold call bought back on the first
close at breakeven. Same real closes, charges and slippage.

Trades in one expiry move together, so results are averaged per expiry first
and every ratio below counts expiries, not trades.
"""

import json
import math
import random
import statistics
import sys
from collections import defaultdict
from functools import lru_cache

import research_real_prices as study

LOT, GAP, SPLIT = study.LOT, study.GAP, study.SPLIT
GRID = [(a, a + w, n, wing) for a in range(0, 701, 100) for w in range(200, 601, 100) for n in (2, 3, 4, 5) for wing in (0, 1000)]
OFTEN = 0.73  # share of weeks a shape must have traded (100 of 137)
LEARN = 12  # closed expiries needed before the walk-forward test picks


def trade(m, expiry, day, long_off, short_off, sold, wing, late=False):
    """One trade. late: the buy-back happens a trading day after the signal."""
    spot, atm = m.spot[day], math.floor(m.spot[day] / 50 + 0.5) * 50
    strikes = [atm + long_off, atm + short_off] + ([atm + short_off + wing] if wing else [])
    qty = [1, -sold] + ([sold - 1] if wing else [])
    paid_in = [m.price(day, expiry, "CE", k) for k in strikes]
    if None in paid_in:
        return None
    credit = -sum(q * p for q, p in zip(qty, paid_in))
    even = strikes[1] + (credit + strikes[1] - strikes[0]) / (sold - 1)
    if credit <= 0 or not GAP[0] <= even / spot - 1 <= GAP[1]:
        return None
    paid, banked, adjusted, due = study.costs(list(zip(qty, paid_in)), day), 0.0, False, False
    for now in m.days[m.at[day] + 1 :]:
        marks = [m.price(now, expiry, "CE", k) for k in strikes]
        if None in marks:
            continue
        if now >= expiry:
            gross = banked + sum(q * (v - p) * LOT for q, v, p in zip(qty, marks, paid_in))
            return gross - paid - study.costs([(-q, v) for q, v in zip(qty, marks) if q and v], now)
        if adjusted:
            continue
        hit = m.spot[now] >= even
        if due or (hit and not late):
            adjusted = True
            orders = [(sold - 1, marks[1])] + ([(1 - sold, marks[2])] if wing else [])
            paid += study.costs(orders, now)
            banked = (sold - 1) * (paid_in[1] - marks[1]) * LOT
            if wing:
                banked += (sold - 1) * (marks[2] - paid_in[2]) * LOT
            qty = [1, -1, 0][: len(qty)]
        due = hit
    return None


def entries(m):
    return [(e, d) for e, d in study.first_days(m) if (d, e) in m.quotes]


def per_expiry(rows):
    groups = defaultdict(list)
    for expiry, _, pnl in rows:
        groups[expiry].append(pnl)
    return {e: statistics.mean(groups[e]) for e in sorted(groups)}


def t_score(x):
    spread = statistics.stdev(x) if len(x) > 1 else 0
    return statistics.mean(x) / spread * math.sqrt(len(x)) if spread else 0


def eligible(x, trades, weeks, split):
    """What a shape must show before the page offers it: a trade in most weeks,
    a t-score of 2, and a profit in both halves."""
    halves = [[v for e, v in x.items() if (e < split) is c] for c in (True, False)]
    return trades >= OFTEN * weeks and t_score(list(x.values())) >= 2 and all(h and sum(h) > 0 for h in halves)


def walk_forward(rows, days, shapes):
    """The page's own choice, tested fairly. For each expiry, apply the page's
    rules to expiries already closed, take the best t-score, trade only that.
    Standard is the fixed +300/+700, sell 4 trade on the same expiries."""
    first_day, weeks = {}, defaultdict(int)
    for e, d in days:
        first_day.setdefault(e, d)
        weeks[e] += 1
    results = {s: per_expiry(rows[s]) for s in shapes}
    count = {s: defaultdict(int) for s in shapes}
    for s in shapes:
        for e, *_ in rows[s]:
            count[s][e] += 1
    made, standard, names = [], [], set()
    for expiry in sorted(first_day):
        known = [e for e in sorted(first_day) if e < first_day[expiry]]
        if len(known) < LEARN:
            continue
        best = None
        for s in shapes:
            x = {e: results[s][e] for e in known if e in results[s]}
            if len(x) < 2 or not eligible(x, sum(count[s][e] for e in known), sum(weeks[e] for e in known), known[len(known) // 2]):
                continue
            score = t_score(list(x.values()))
            if best is None or score > best[0]:
                best = score, s
        if best and expiry in results[best[1]]:
            made.append(results[best[1]][expiry])
            names.add(best[1])
            standard.append(per_expiry(rows[300, 700, 4, 0]).get(expiry, 0))

    def row(x):
        return {"expiries": len(x), "total": round(sum(x)), "won": round(100 * sum(v > 0 for v in x) / len(x)), "worst": round(min(x)), "t": round(t_score(x), 2)}

    return {**row(made), "shapes_used": len(names), "standard": row(standard)}


def luck(results, shapes, draws=1000):
    """Chance that the best of this many shapes looks this good with no edge:
    each shape's average is removed, expiries are redrawn, the best t is kept."""
    expiries = sorted({e for s in shapes for e in results[s]})
    full = [s for s in shapes if len(results[s]) >= 30]
    best = max(t_score(list(results[s].values())) for s in full)
    flat = [[results[s].get(e) for e in expiries] for s in full]
    flat = [[None if v is None else v - statistics.mean([u for u in row if u is not None]) for v in row] for row in flat]
    rng, beaten = random.Random(7), 0
    for _ in range(draws):
        pick = [rng.randrange(len(expiries)) for _ in expiries]
        beaten += any(t_score([row[i] for i in pick if row[i] is not None]) >= best for row in flat)
    return {"shapes": len(full), "best_t": round(best, 2), "p": round(beaten / draws, 3)}


def market_split(m, rows):
    """How the rule did by what the market looked like on the entry day."""
    def trend(day):
        i = m.at[day]
        return None if i < 19 else m.spot[day] / statistics.mean(m.spot[d] for d in m.days[i - 19 : i + 1]) - 1

    def name(day):
        t, v = trend(day), m.volatility(day)
        if t is None or v is None:
            return None
        return ("falling" if t < -0.01 else "rising" if t > 0.01 else "flat"), ("calm" if v < 0.10 else "rough" if v > 0.13 else "normal")

    groups = defaultdict(list)
    for r in rows:
        if got := name(r[1]):
            for g in got:
                groups[g].append(r)
    out = {}
    for g in ("falling", "flat", "rising", "calm", "normal", "rough"):
        x = list(per_expiry(groups[g]).values())
        out[g] = [len(groups[g]), round(100 * sum(r[2] > 0 for r in groups[g]) / len(groups[g]), 1), round(statistics.mean(x)), round(min(r[2] for r in groups[g]))]
    return out


def main(args):
    m = study.Market()
    m.price = lru_cache(None)(m.price)
    days = entries(m)

    def run(shape, **how):
        return [(e, d, p) for e, d in days if (p := trade(m, e, d, *shape, **how)) is not None]

    rows = {s: run(s) for s in GRID}
    results = {s: per_expiry(r) for s, r in rows.items() if len(r) >= 20}
    open_, capped = ([s for s in results if bool(s[3]) is c] for c in (False, True))
    out = {"shapes": {}}
    for s, x in results.items():
        pnl, late = [p for *_, p in rows[s]], [p for *_, p in run(s, late=True)]
        if not eligible(x, len(pnl), len(days), SPLIT):
            continue
        out["shapes"]["/".join(map(str, s))] = [len(pnl), round(100 * sum(p > 0 for p in pnl) / len(pnl), 1), round(min(pnl)), round(min(late)), round(statistics.mean(late)), [round(v) for v in x.values()]]
    out["tested"] = len(GRID)
    out["walk"] = {"open": walk_forward(rows, days, open_), "capped": walk_forward(rows, days, capped)}
    out["luck"] = luck(results, list(results))
    out["market"] = market_split(m, rows[300, 700, 4, 0])
    if "--json" in args:
        print(json.dumps(out))
        return
    print(f"{'shape':>18}{'n':>5}{'win':>7}{'mean':>9}{'t':>6}{'worst':>10}{'late worst':>12}{'late mean':>11}")
    for k, v in sorted(out["shapes"].items(), key=lambda kv: -t_score(kv[1][5])):
        print(f"{k:>18}{v[0]:>5}{v[1]:>7}{statistics.mean(v[5]):>9,.0f}{t_score(v[5]):>6.2f}{v[2]:>10,}{v[3]:>12,}{v[4]:>11,}")
    for k in ("walk", "luck", "market"):
        print(k, json.dumps(out[k], indent=1))


if __name__ == "__main__":
    main(sys.argv[1:])
