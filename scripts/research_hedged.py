"""The hedged 1:4 with a buy-back at breakeven, on real NSE closes.

    python3 scripts/research_hedged.py          text
    python3 scripts/research_hedged.py --json   figures shown on the site

Buy 1 call 300 points above NIFTY, sell 4 at 700 above, buy 3 at 1,500 above, in
a monthly expiry about 45 days away. Enter only when breakeven WITHOUT the three
far calls is 3.5-5% above NIFTY. On the first close at the hedged breakeven, buy
back 3 sold calls and sell the 3 far ones; hold the rest to expiry.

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

LEGS = ((1, 300), (-4, 700), (3, 1500))
YEARS = (2024, 2025, 2026)


def trade(m, expiry, day, buy_back=True):
    """(entry day, P&L, bought back) or None when the rule skips it."""
    spot, atm = m.spot[day], math.floor(m.spot[day] / 50 + 0.5) * 50
    strikes, qty = [atm + off for _, off in LEGS], [q for q, _ in LEGS]
    paid_in = [m.price(day, expiry, "CE", k) for k in strikes]
    if None in paid_in:
        return None
    low, sold, _ = strikes

    def even(credit):
        return sold + (credit + sold - low) / 3

    plain = 4 * paid_in[1] - paid_in[0]
    if plain <= 0 or not study.GAP[0] <= even(plain) / spot - 1 <= study.GAP[1]:
        return None
    limit = even(plain - 3 * paid_in[2])
    paid, banked, done = study.costs(list(zip(qty, paid_in)), day), 0.0, False
    for now in m.days[m.at[day] + 1 :]:
        marks = [m.price(now, expiry, "CE", k) for k in strikes]
        if None in marks:
            continue
        if now >= expiry:
            gross = banked + sum(q * (v - p) * study.LOT for q, v, p in zip(qty, marks, paid_in))
            return day, gross - paid - study.costs([(-q, v) for q, v in zip(qty, marks) if q and v], now), done
        if buy_back and not done and m.spot[now] >= limit:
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


def results(m):
    weeks = [(e, d) for e, d in study.first_days(m) if (d, e) in m.quotes]
    card = [(e, m.entry_day(e, 45)) for e in m.monthly]
    return {
        "card": summary([(e, *t) for e, d in card if d and (t := trade(m, e, d))]),
        "weekly": summary([(e, *t) for e, d in weeks if (t := trade(m, e, d))]),
        "alone": summary([(e, *t) for e, d in weeks if (t := trade(m, e, d, buy_back=False))]),
    }


if __name__ == "__main__":
    found = results(study.Market())
    print(json.dumps(found) if "--json" in sys.argv else json.dumps(found, indent=1))
