"""The hedged 1:4 with a buy-back at breakeven, in calls and in puts, on real NSE closes.

    python3 scripts/research_hedged.py          text
    python3 scripts/research_hedged.py --json   figures shown on the site

Calls: buy 1 call 300 points above NIFTY, sell 4 at 700 above, buy 3 at 1,500
above, in a monthly expiry about 45 days away. Enter only when breakeven WITHOUT
the three far calls is 3.5-5% above NIFTY.
Puts: buy 1 put 300 points below NIFTY, sell 4 at 900 below, buy 3 at 1,800
below. Enter whenever the four sold bring in more than the others cost.
On the first close at the hedged breakeven, buy back 3 sold options and sell the
3 far ones; hold the rest to expiry.

"card" enters once per monthly expiry, 45 days before, like every strategy card.
"weekly" enters on the first trading day of each week, like the Trade signal page.
"alone" is the same weekly trade without the buy-back. Same closes, charges and
slippage as research_real_prices.py.
"""

import json
import math
import sys
from collections import defaultdict

import research_real_prices as study

# kind, (quantity, points from the money), breakeven range before the hedge
SHAPES = {
    "calls": ("CE", ((1, 300), (-4, 700), (3, 1500)), study.GAP),
    "puts": ("PE", ((1, -300), (-4, -900), (3, -1800)), (0, 1)),
}
YEARS = (2024, 2025, 2026)


def trade(m, expiry, day, buy_back=True, shape="calls"):
    """(entry day, P&L, bought back) or None when the rule skips it."""
    kind, legs, gap = SHAPES[shape]
    side = 1 if kind == "CE" else -1
    spot, atm = m.spot[day], math.floor(m.spot[day] / 50 + 0.5) * 50
    strikes, qty = [atm + off for _, off in legs], [q for q, _ in legs]
    paid_in = [m.price(day, expiry, kind, k) for k in strikes]
    if None in paid_in:
        return None
    low, sold, _ = strikes

    def even(credit):
        return sold + side * (credit + abs(sold - low)) / 3

    plain = 4 * paid_in[1] - paid_in[0]
    if plain - 3 * paid_in[2] <= 0 or not gap[0] <= side * (even(plain) / spot - 1) <= gap[1]:
        return None
    limit = even(plain - 3 * paid_in[2])
    paid, banked, done = study.costs(list(zip(qty, paid_in)), day), 0.0, False
    for now in m.days[m.at[day] + 1 :]:
        marks = [m.price(now, expiry, kind, k) for k in strikes]
        if None in marks:
            continue
        if now >= expiry:
            gross = banked + sum(q * (v - p) * study.LOT for q, v, p in zip(qty, marks, paid_in))
            return day, gross - paid - study.costs([(-q, v) for q, v in zip(qty, marks) if q and v], now), done
        if buy_back and not done and side * (m.spot[now] - limit) >= 0:
            done = True
            paid += study.costs([(3, marks[1]), (-3, marks[2])], now)
            banked = 3 * (paid_in[1] - marks[1] + marks[2] - paid_in[2]) * study.LOT
            qty = [1, -1, 0]
    return None


def summary(rows):
    """rows: (expiry, entry day, P&L, bought back)"""
    by_expiry = defaultdict(float)
    for e, _, p, _ in rows:
        by_expiry[e] += p
    return {
        **study.split([(e, d, p) for e, d, p, _ in rows]),
        "years": {y: [sum(d.year == y for _, d, *_ in rows), round(sum(p for _, d, p, _ in rows if d.year == y))] for y in YEARS},
        "worst_expiry": round(min(by_expiry.values())),
        "expiries": len(by_expiry),
        "losing_expiries": sum(v < 0 for v in by_expiry.values()),
        "bought_back": sum(b for *_, b in rows),
    }


def results(m, shape):
    weeks = [(e, d) for e, d in study.first_days(m) if (d, e) in m.quotes]
    card = [(e, m.entry_day(e, 45)) for e in m.monthly]
    return {
        "card": summary([(e, *t) for e, d in card if d and (t := trade(m, e, d, shape=shape))]),
        "weekly": summary([(e, *t) for e, d in weeks if (t := trade(m, e, d, shape=shape))]),
        "alone": summary([(e, *t) for e, d in weeks if (t := trade(m, e, d, buy_back=False, shape=shape))]),
    }


if __name__ == "__main__":
    market = study.Market()
    found = {shape: results(market, shape) for shape in SHAPES}
    # By expiry, because trades in one expiry move together; and how often the
    # far put had not traded on the entry day, so its price is an estimate.
    kind, legs, _ = SHAPES["puts"]
    weeks = [(e, d, *t) for e, d in study.first_days(market) if (d, e) in market.quotes and (t := trade(market, e, d, shape="puts"))]
    by_expiry = defaultdict(float)
    for e, _, _, p, _ in weeks:
        by_expiry[e] += p
    found["puts"]["weekly"]["t_expiry"] = study.stats(list(by_expiry.values()))["t"]
    found["puts"]["estimated"] = sum(
        math.floor(market.spot[d] / 50 + 0.5) * 50 + legs[2][1] not in market.quotes[d, e][kind] for e, d, *_ in weeks
    )
    print(json.dumps(found) if "--json" in sys.argv else json.dumps(found, indent=1))
