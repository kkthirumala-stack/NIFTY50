"""History of the optimizer's "₹25,000 credit, breakeven 1,500 points away" target.

    python3 scripts/research_target.py          text
    python3 scripts/research_target.py --json   figures shown by the optimizer

On the first trading day of each week, in the monthly expiry nearest 45 days:
buy 1 call, sell 2 to 5 higher, strikes in hundreds. Keep those that take in at
least ₹25,000 per lot of 65 and break even at least 5.9% above NIFTY (1,500
points at 25,276), then take the one with the farthest breakeven: the highest
probability of profit. Same real closes, charges and slippage as
research_real_prices.py. Weeks with no such trade are skipped.
"""

import json
import math
import sys

import research_real_prices as study

CREDIT, AWAY = 25000, 0.059


def pick(m, expiry, day):
    spot, chain = m.spot[day], m.quotes[day, expiry]["CE"]
    strikes = sorted(k for k in chain if k % 100 == 0 and spot < k < spot * 1.12)
    best = None
    for i, low in enumerate(strikes):
        for high in strikes[i + 1 :]:
            for sold in (2, 3, 4, 5):
                credit = sold * chain[high] - chain[low]
                even = high + (credit + high - low) / (sold - 1)
                if credit * study.LOT >= CREDIT and even >= spot * (1 + AWAY):
                    best = max(best or (0,), (even, low, high, sold))
    return best


def results(m):
    weeks = [(e, d) for e, d in study.first_days(m) if (d, e) in m.quotes]
    out = {"weeks": len(weeks)}
    picks = [(e, d, p) for e, d in weeks if (p := pick(m, e, d))]
    for name, adjust in (("held", False), ("bought_back", True)):
        rows = []
        for e, d, (_, low, high, sold) in picks:
            atm = math.floor(m.spot[d] / 50 + 0.5) * 50
            t = study.rule_trade(m, e, d, low - atm, high - atm, sold, gap=None, adjust=adjust)
            if t:
                rows.append((e, t[1]))
        pnl = [p for _, p in rows]
        out[name] = {
            "trades": len(pnl),
            "expiries": len({e for e, _ in rows}),
            "won": sum(p > 0 for p in pnl),
            "typical": round(sorted(pnl)[len(pnl) // 2]),
            "total": round(sum(pnl)),
            "worst": sorted(round(p) for p in pnl)[:3],
        }
    return out


if __name__ == "__main__":
    found = results(study.Market())
    print(json.dumps(found) if "--json" in sys.argv else json.dumps(found, indent=1))
