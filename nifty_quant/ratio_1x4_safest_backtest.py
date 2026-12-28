"""adjust108: 1:4 call-ratio safest-variant historical backtest.

Real daily NIFTY spot + CE/PE IV from chain-data-daily.csv (NSE-derived,
observed; 1 carried holiday row, 0 interpolated). Option marks are
Black-Scholes (r=6.5%, q=0) at each day's observed CE IV — entry quotes
are therefore ~model, NOT live fills; this is research, not a stored
validated figure, and it never overwrites stored builder figures.

Entry: observation closest to 45 DTE within 38-52 DTE per weekly expiry.
Lot: 75 for expiries <=2025-12-30, else 65 (matches builder computed
replay; stored figures use flat 65, so totals will differ from stored).
Costs: brokerage Rs20/order, STT sell-side 0.10% (0.15% from Apr-2026),
exchange 0.03553%, SEBI Rs10/cr, stamp 0.003% buy-side, GST 18% on
brokerage+exchange+SEBI, slippage 0.5pt/leg/side (1.0pt = slip2 stress).
No income tax modelled. Management checked on daily closes only —
intraday stop breaches/gaps are not captured, so stop results are
optimistic vs live.
"""
import csv
import json
import math
import os
import statistics
import sys
from datetime import date

R = 0.065
LOT = lambda exp: 75 if exp <= "2025-12-30" else 65  # noqa: E731


def ncdf(x):
    return 0.5 * (1 + math.erf(x / math.sqrt(2)))


def bs_call(spot, strike, years, vol):
    if years <= 0 or vol <= 0:
        return max(0.0, spot - strike)
    d1 = (math.log(spot / strike) + (R + vol * vol / 2) * years) / (vol * math.sqrt(years))
    d2 = d1 - vol * math.sqrt(years)
    return spot * ncdf(d1) - strike * math.exp(-R * years) * ncdf(d2)


def costs(legs, lot, as_of, slippage_pts):
    """legs: [(action, premium_pts, qty)] one side of the trade."""
    total = 0.0
    stt_rate = 0.0015 if as_of >= "2026-04-01" else 0.0010
    for action, premium, qty in legs:
        value = max(0.0, premium) * qty * lot
        brokerage = 20.0
        stt = 0.0 if action == "BUY" else value * stt_rate
        exchange = value * 0.0003553
        sebi = value / 1e7 * 10
        stamp = value * 0.00003 if action == "BUY" else 0.0
        gst = (brokerage + exchange + sebi) * 0.18
        total += brokerage + stt + exchange + sebi + stamp + gst
        total += slippage_pts * qty * lot
    return total


def load(csv_path):
    obs, expiries = {}, set()
    with open(csv_path) as f:
        for row in csv.DictReader(f):
            expiries.add(row["expiry"])
            # First row per date wins; spot/IV are date-level observations.
            obs.setdefault(row["date"], {
                "spot": float(row["spot"]),
                "ce_iv": float(row["ce_iv"]) / 100.0,
                "source": row.get("source", "observed"),
            })
    return obs, sorted(expiries)


def d(iso):
    return date.fromisoformat(iso)


# (name, buy_off, sell_off, wing_off or None) — wing = BUY 3x, defined risk
STRUCTURES = [
    ("Managed +300/+700 UNCAPPED (reference)", 300, 700, None),
    ("+300/+700/+1500 wing", 300, 700, 1500),
    ("+300/+700/+1800 wing", 300, 700, 1800),
    ("+300/+800/+1600 wing", 300, 800, 1600),
    ("+350/+750/+1750 wing", 350, 750, 1750),
    ("Call-OI wing +650/+1050/+2150", 650, 1050, 2150),
]
# management: (name, pt_frac_of_credit, stop_mult_of_credit, exit_dte, be_close)
MANAGEMENT = [
    ("hold", None, None, 0, False),
    ("stop3x", None, 3.0, 0, False),
    ("stop2x", None, 2.0, 0, False),
    ("stop1x", None, 1.0, 0, False),
    ("PT50+stop3x", 0.50, 3.0, 0, False),
    ("exit21DTE", None, None, 21, False),
    ("stop3x+exit21", None, 3.0, 21, False),
    ("BE-close", None, None, 0, True),
]


def run_one(obs, expiries, structure, mgmt, slippage_pts=0.5):
    _, buy_off, sell_off, wing_off = structure
    _, pt, stop_mult, exit_dte, be_close = mgmt
    dates = sorted(obs)
    trades = []
    for exp in expiries:
        exp_d = d(exp)
        candidates = [x for x in dates
                      if 38 <= (exp_d - d(x)).days <= 52]
        if not candidates:
            continue
        entry_iso = min(candidates, key=lambda x: abs((exp_d - d(x)).days - 45))
        entry = obs[entry_iso]
        spot0, iv0 = entry["spot"], entry["ce_iv"]
        atm = round(spot0 / 50) * 50
        legs = [("BUY", atm + buy_off, 1), ("SELL", atm + sell_off, 4)]
        if wing_off:
            legs.append(("BUY", atm + wing_off, 3))
        lot = LOT(exp)
        dte0 = (exp_d - d(entry_iso)).days
        entry_premiums = [bs_call(spot0, k, dte0 / 365, iv0) for _, k, _ in legs]
        credit_pts = sum((p if a == "SELL" else -p) * q
                         for (a, _, q), p in zip(legs, entry_premiums))
        credit = credit_pts * lot
        if credit <= 0:
            continue
        # Defined max loss (expiry, before costs): worst at wing strike.
        max_loss = None
        if wing_off:
            wing_k = atm + wing_off
            payoff_wing = sum(
                (1 if a == "BUY" else -1) * max(0.0, wing_k - k) * q
                for a, k, q in legs) * lot
            max_loss = -(credit + payoff_wing)  # positive = loss amount
        breakeven = atm + sell_off + (credit_pts + (sell_off - buy_off)) / 3.0
        entry_cost = costs([(a, p, q) for (a, _, q), p in zip(legs, entry_premiums)],
                           lot, entry_iso, slippage_pts)
        exit_iso, exit_pnl, reason = None, None, "expiry"
        for iso in dates:
            if iso <= entry_iso or iso > exp:
                continue
            o = obs[iso]
            dte = (exp_d - d(iso)).days
            marks = [bs_call(o["spot"], k, max(dte, 0) / 365, o["ce_iv"])
                     for _, k, _ in legs]
            close_debit = sum((p if a == "SELL" else -p) * q
                              for (a, _, q), p in zip(legs, marks)) * lot
            pnl = credit - close_debit
            hit = None
            if pt and pnl >= pt * credit:
                hit = "PT50"
            elif stop_mult and pnl <= -stop_mult * credit:
                hit = f"stop{stop_mult:g}x"
            elif be_close and o["spot"] >= breakeven:
                hit = "BE-close"
            elif exit_dte and dte <= exit_dte:
                hit = f"exit{exit_dte}DTE"
            if hit:
                exit_iso, reason = iso, hit
                flipped = [("SELL" if a == "BUY" else "BUY", p, q)
                           for (a, _, q), p in zip(legs, marks)]
                exit_pnl = pnl - entry_cost - costs(flipped, lot, iso, slippage_pts)
                break
        if exit_pnl is None:
            settle = [x for x in dates if x <= exp]
            if not settle:
                continue
            ss = obs[settle[-1]]["spot"]
            payoff = sum((1 if a == "BUY" else -1) * max(0.0, ss - k) * q
                         for a, k, q in legs) * lot
            itm = [(("SELL" if a == "BUY" else "BUY"), max(0.0, ss - k), q)
                   for a, k, q in legs if ss > k]
            exit_iso = settle[-1]
            exit_pnl = credit + payoff - entry_cost - (
                costs(itm, lot, exit_iso, slippage_pts) if itm else 0.0)
        trades.append({"entry": entry_iso, "expiry": exp, "exit": exit_iso,
                       "reason": reason, "credit": credit, "max_loss": max_loss,
                       "net": exit_pnl, "lot": lot})
    return trades


def summarize(trades):
    if not trades:
        return {"trades": 0}
    nets = [t["net"] for t in trades]
    cum = peak = max_dd = 0.0
    for n in nets:
        cum += n
        peak = max(peak, cum)
        max_dd = max(max_dd, peak - cum)
    half = len(nets) // 2
    return {
        "trades": len(nets),
        "win_rate_pct": round(100 * sum(1 for n in nets if n > 0) / len(nets), 1),
        "total_net": round(sum(nets)),
        "avg_net": round(statistics.mean(nets)),
        "worst": round(min(nets)), "best": round(max(nets)),
        "max_drawdown_seq": round(max_dd),
        "avg_credit": round(statistics.mean(t["credit"] for t in trades)),
        "avg_max_loss_defined": (round(statistics.mean(
            t["max_loss"] for t in trades if t["max_loss"] is not None))
            if any(t["max_loss"] is not None for t in trades) else None),
        "first_half_net": round(sum(nets[:half])),
        "second_half_net": round(sum(nets[half:])),
        "exit_reasons": {r: sum(1 for t in trades if t["reason"] == r)
                         for r in sorted(set(t["reason"] for t in trades))},
    }


def main():
    here = os.path.dirname(os.path.abspath(__file__))
    csv_path = sys.argv[1] if len(sys.argv) > 1 else os.path.join(
        here, "..", "chain-data-daily.csv")
    obs, expiries = load(csv_path)
    results = {}
    for structure in STRUCTURES:
        for mgmt in MANAGEMENT:
            trades = run_one(obs, expiries, structure, mgmt, 0.5)
            slip2 = run_one(obs, expiries, structure, mgmt, 1.0)
            results[f"{structure[0]} | {mgmt[0]}"] = {
                **summarize(trades),
                "slip2_total_net": round(sum(t["net"] for t in slip2)),
            }
    print(json.dumps({"observations": len(obs), "expiries": len(expiries),
                      "results": results}, indent=1))


if __name__ == "__main__":
    main()
