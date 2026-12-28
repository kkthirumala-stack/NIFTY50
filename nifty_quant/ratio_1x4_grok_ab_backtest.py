"""Grok A/B audit: Managed 1:4 +300/+700 management variants.

Real daily spot/IV from chain-data-daily.csv (485 obs, 2025-01-01..
2026-12-18, observed + 1 carried, 0 interpolated). Marks are BS
(r=6.5%, q=0) at observed CE IV -> ~model, not fills. Full Indian
costs + 0.5pt/leg/side slippage (slip2 = 1.0pt). Daily-close
management only; gap stress section prices instant shocks separately.
Research only; never overwrites stored validated figures.

IV sanity: 3 dates have ce_iv <5% (2026-08-03, 2026-12-01,
2026-12-15) which are data errors, not markets. Main run carries the
last sane CE IV on those dates (labelled); --raw-iv reproduces the
adjust108 engine exactly for tie-out.
"""
import csv, json, math, os, statistics, sys
from datetime import date
from itertools import product

R = 0.065
LOT = lambda exp: 75 if exp <= "2025-12-30" else 65  # noqa: E731

def ncdf(x): return 0.5 * (1 + math.erf(x / math.sqrt(2)))

def bs_call(spot, strike, years, vol):
    if years <= 0 or vol <= 0: return max(0.0, spot - strike)
    d1 = (math.log(spot/strike) + (R + vol*vol/2)*years) / (vol*math.sqrt(years))
    d2 = d1 - vol*math.sqrt(years)
    return spot*ncdf(d1) - strike*math.exp(-R*years)*ncdf(d2)

def costs(legs, lot, as_of, slip):
    total, stt_rate = 0.0, (0.0015 if as_of >= "2026-04-01" else 0.0010)
    for action, premium, qty in legs:
        value = max(0.0, premium) * qty * lot
        brokerage = 20.0
        stt = 0.0 if action == "BUY" else value * stt_rate
        exchange, sebi = value*0.0003553, value/1e7*10
        stamp = value*0.00003 if action == "BUY" else 0.0
        gst = (brokerage + exchange + sebi) * 0.18
        total += brokerage + stt + exchange + sebi + stamp + gst + slip*qty*lot
    return total

def load(path, raw_iv=False):
    obs, expiries = {}, set()
    for row in csv.DictReader(open(path)):
        expiries.add(row["expiry"])
        obs.setdefault(row["date"], {"spot": float(row["spot"]),
            "ce_iv": float(row["ce_iv"])/100.0, "pe_iv": float(row["pe_iv"])/100.0})
    fixed = []
    if not raw_iv:
        last = None
        for iso in sorted(obs):
            if obs[iso]["ce_iv"] < 0.05:
                if last is not None:
                    fixed.append(iso); obs[iso]["ce_iv"] = last
            else:
                last = obs[iso]["ce_iv"]
    return obs, sorted(expiries), fixed

def d(iso): return date.fromisoformat(iso)

class Cfg:
    def __init__(self, name, buy=300, sell=700, wing=None, entry_dte=45,
                 pt=None, sl=3.0, time_exit=0, hedge=None, filt=None):
        self.__dict__.update(locals()); del self.self
    def clone(self, **kw):
        c = Cfg(self.name); c.__dict__.update(self.__dict__); c.__dict__.update(kw); return c

def entry_context(obs, dates, iso):
    i = dates.index(iso); spot = obs[iso]["spot"]; iv = obs[iso]["ce_iv"]
    hist = [obs[x]["spot"] for x in dates[max(0, i-19):i+1]]
    sma20 = statistics.mean(hist)
    iv_hist = sorted(obs[x]["ce_iv"] for x in dates[max(0, i-119):i+1])
    iv_pct = 100.0 * sum(1 for v in iv_hist if v <= iv) / len(iv_hist)
    mom10 = spot / obs[dates[max(0, i-10)]]["spot"] - 1 if i >= 10 else 0.0
    return {"sma20": sma20, "iv_pct120": iv_pct, "mom10": mom10}

def passes(filt, ctx, iv, spot, credit, be_dist):
    if not filt: return True
    if filt == "iv>=11": return iv >= 0.11
    if filt == "iv11-18": return 0.11 <= iv <= 0.18
    if filt == "iv<=16": return iv <= 0.16
    if filt == "ivpct>=40": return ctx["iv_pct120"] >= 40
    if filt == "ivpct<=70": return ctx["iv_pct120"] <= 70
    if filt == "no-meltup": return spot <= ctx["sma20"]*1.02 and ctx["mom10"] <= 0.03
    if filt == "below-sma20": return spot < ctx["sma20"]
    if filt == "credit>=25k": return credit >= 25000
    if filt == "be>=900": return be_dist >= 900
    if filt == "iv11-18+no-meltup":
        return 0.11 <= iv <= 0.18 and spot <= ctx["sma20"]*1.02 and ctx["mom10"] <= 0.03
    raise ValueError(filt)

def run(obs, expiries, cfg, slip=0.5):
    dates = sorted(obs); trades = []
    for exp in expiries:
        exp_d = d(exp)
        cand = [x for x in dates if abs((exp_d-d(x)).days - cfg.entry_dte) <= 7]
        if not cand: continue
        entry_iso = min(cand, key=lambda x: abs((exp_d-d(x)).days - cfg.entry_dte))
        e = obs[entry_iso]; spot0, iv0 = e["spot"], e["ce_iv"]
        atm = round(spot0/50)*50
        legs = [("BUY", atm+cfg.buy, 1), ("SELL", atm+cfg.sell, 4)]
        if cfg.wing: legs.append(("BUY", atm+cfg.wing, 3))
        lot, dte0 = LOT(exp), (exp_d-d(entry_iso)).days
        prem = [bs_call(spot0, k, dte0/365, iv0) for _, k, _ in legs]
        credit_pts = sum((p if a == "SELL" else -p)*q for (a,_,q), p in zip(legs, prem))
        credit = credit_pts * lot
        if credit <= 0: continue
        be = atm + cfg.sell + (credit_pts + (cfg.sell-cfg.buy))/3.0
        if not passes(cfg.filt, entry_context(obs, dates, entry_iso), iv0, spot0, credit, be-spot0):
            continue
        entry_cost = costs([(a,p,q) for (a,_,q),p in zip(legs,prem)], lot, entry_iso, slip)
        hedge_cost, hedged = 0.0, False
        exit_iso = exit_pnl = None; reason = "expiry"; min_pnl = 0.0
        for iso in dates:
            if iso <= entry_iso or iso > exp: continue
            o = obs[iso]; dte = (exp_d-d(iso)).days
            marks = [bs_call(o["spot"], k, max(dte,0)/365, o["ce_iv"]) for _,k,_ in legs]
            close_debit = sum((p if a=="SELL" else -p)*q for (a,_,q),p in zip(legs,marks))*lot
            pnl = credit - close_debit - hedge_cost
            min_pnl = min(min_pnl, pnl)
            # hedge-on-breach: buy 3x wing instead of closing, once
            if cfg.hedge and not hedged:
                trig = {"breach-short": atm+cfg.sell, "breach-be": be,
                        "breach-short+200": atm+cfg.sell+200}[cfg.hedge[0]]
                if o["spot"] >= trig:
                    wk = (atm + cfg.hedge[1]) if cfg.hedge[1] > 0 else round((o["spot"]+700)/50)*50
                    if wk > atm + cfg.sell:
                        hp = bs_call(o["spot"], wk, max(dte,0)/365, o["ce_iv"])
                        hedge_cost += hp*3*lot + costs([("BUY",hp,3)], lot, iso, slip)
                        legs = legs + [("BUY", wk, 3)]; hedged = True
                        marks = marks + [hp]
                        close_debit = sum((p if a=="SELL" else -p)*q
                                          for (a,_,q),p in zip(legs,marks))*lot
                        pnl = credit - close_debit - hedge_cost
            hit = None
            if cfg.pt and pnl >= cfg.pt*credit: hit = f"PT{int(cfg.pt*100)}"
            elif cfg.sl and pnl <= -cfg.sl*credit: hit = f"SL{cfg.sl:g}x"
            elif cfg.time_exit and dte <= cfg.time_exit: hit = f"time{cfg.time_exit}DTE"
            if hit:
                flipped = [("SELL" if a=="BUY" else "BUY", p, q) for (a,_,q),p in zip(legs,marks)]
                exit_iso, reason = iso, hit + ("+hedged" if hedged else "")
                exit_pnl = pnl - entry_cost - costs(flipped, lot, iso, slip)
                break
        if exit_pnl is None:
            settle = [x for x in dates if x <= exp]
            if not settle: continue
            ss = obs[settle[-1]]["spot"]
            payoff = sum((1 if a=="BUY" else -1)*max(0.0,ss-k)*q for a,k,q in legs)*lot
            itm = [(("SELL" if a=="BUY" else "BUY"), max(0.0,ss-k), q)
                   for a,k,q in legs if ss > k]
            exit_iso = settle[-1]
            exit_pnl = credit + payoff - hedge_cost - entry_cost - (
                costs(itm, lot, exit_iso, slip) if itm else 0.0)
            if hedged: reason = "expiry+hedged"
        trades.append({"entry": entry_iso, "expiry": exp, "exit": exit_iso,
                       "reason": reason, "credit": credit, "net": exit_pnl,
                       "min_pnl": min_pnl, "hedged": hedged, "lot": lot,
                       "spot0": spot0, "iv0": iv0, "atm": atm, "dte0": dte0})
    return trades

def summarize(trades):
    if not trades: return {"n": 0}
    nets = [t["net"] for t in trades]
    cum = peak = dd = 0.0
    for n in nets:
        cum += n; peak = max(peak, cum); dd = max(dd, peak-cum)
    wins = [n for n in nets if n > 0]; losses = [n for n in nets if n <= 0]
    half = len(nets)//2
    return {"n": len(nets), "win": round(100*len(wins)/len(nets),1),
        "net": round(sum(nets)), "avg": round(statistics.mean(nets)),
        "worst": round(min(nets)), "best": round(max(nets)), "seqDD": round(dd),
        "PF": round(sum(wins)/abs(sum(losses)),2) if losses and sum(losses) else None,
        "ret/DD": round(sum(nets)/dd,2) if dd else None,
        "H1": round(sum(nets[:half])), "H2": round(sum(nets[half:])),
        "avg_credit": round(statistics.mean(t["credit"] for t in trades)),
        "reasons": {r: sum(1 for t in trades if t["reason"]==r)
                    for r in sorted(set(t["reason"] for t in trades))}}

def eval_cfg(obs, expiries, cfg):
    t = run(obs, expiries, cfg, 0.5); t2 = run(obs, expiries, cfg, 1.0)
    return {**summarize(t), "slip2_net": round(sum(x["net"] for x in t2))}, t

def gap_stress(obs, expiries, cfg):
    """Instant shock 1 day after entry: spot +g%, IV +dv pts; exit at shocked marks."""
    base = run(obs, expiries, cfg, 0.5); out = {}
    for g, dv in product([0.02,0.03,0.05],[0.0,0.05,0.10]):
        pnls = []
        for t in base:
            atm, lot = t["atm"], t["lot"]
            legs = [("BUY", atm+cfg.buy, 1), ("SELL", atm+cfg.sell, 4)]
            if cfg.wing: legs.append(("BUY", atm+cfg.wing, 3))
            prem = [bs_call(t["spot0"], k, t["dte0"]/365, t["iv0"]) for _,k,_ in legs]
            credit = sum((p if a=="SELL" else -p)*q for (a,_,q),p in zip(legs,prem))*lot
            ec = costs([(a,p,q) for (a,_,q),p in zip(legs,prem)], lot, t["entry"], 0.5)
            ss, iv = t["spot0"]*(1+g), t["iv0"]+dv
            marks = [bs_call(ss, k, max(t["dte0"]-1,0)/365, iv) for _,k,_ in legs]
            debit = sum((p if a=="SELL" else -p)*q for (a,_,q),p in zip(legs,marks))*lot
            flipped = [("SELL" if a=="BUY" else "BUY", p, q) for (a,_,q),p in zip(legs,marks)]
            pnls.append(credit - debit - ec - costs(flipped, lot, t["entry"], 0.5))
        pnls.sort()
        out[f"+{int(g*100)}% IV+{int(dv*100)}"] = {
            "mean": round(statistics.mean(pnls)), "median": round(statistics.median(pnls)),
            "p10": round(pnls[len(pnls)//10]), "worst": round(pnls[0]),
            "pct_beyond_SL3x": round(100*sum(1 for p,t in zip(pnls,base) if p < -3*t["credit"])/len(pnls),1) if False else None,
            "pct_loss>1L": round(100*sum(1 for p in pnls if p < -100000)/len(pnls),1),
            "pct_loss>2L": round(100*sum(1 for p in pnls if p < -200000)/len(pnls),1)}
    return out

def walk_forward(obs, expiries, candidates):
    """Quarterly: select on prior 2 quarters (score net-0.5*DD), trade next quarter."""
    all_trades = {c.name: run(obs, expiries, c, 0.5) for c in candidates}
    def q(iso): return f"{iso[:4]}Q{(int(iso[5:7])-1)//3+1}"
    quarters = sorted(set(q(t["entry"]) for v in all_trades.values() for t in v))
    folds, oos = [], []
    for i in range(2, len(quarters)):
        train_q, test_q = quarters[i-2:i], quarters[i]
        scored = []
        for name, tr in all_trades.items():
            sel = [t for t in tr if q(t["entry"]) in train_q]
            if len(sel) < 15: continue
            s = summarize(sel); scored.append((s["net"] - 0.5*s["seqDD"], name))
        if not scored: continue
        best = max(scored)[1]
        test = [t for t in all_trades[best] if q(t["entry"]) == test_q]
        folds.append({"train": train_q, "test": test_q, "picked": best,
                      **{k: summarize(test).get(k) for k in ("n","win","net","worst")}})
        oos += test
    fixed = {}
    for name, tr in all_trades.items():
        sel = [t for t in tr if q(t["entry"]) in quarters[2:]]
        fixed[name] = summarize(sel)
    return {"folds": folds, "oos_total": summarize(oos), "fixed_same_period": fixed}

def main():
    here = os.path.dirname(os.path.abspath(__file__))
    obs, expiries, fixed = load(os.path.join(here, "..", "chain-data-daily.csv"),
                                raw_iv="--raw-iv" in sys.argv)
    base = Cfg("BASE +300/+700 SL3x (stored mgmt)")
    groups = {}
    groups["A_stop_loss"] = [base.clone(name=f"SL{x:g}x", sl=x) for x in (2,2.5,3,4)]
    groups["A_stop_loss"] += [base.clone(name="no-stop hold", sl=None)]
    groups["B_profit_target"] = [base.clone(name=f"PT{int(p*100)}+SL3x", pt=p) for p in (0.25,0.5,0.75)]
    groups["C_time_exit"] = [base.clone(name=f"time{x}DTE+SL3x", time_exit=x) for x in (10,7)]
    groups["C_time_exit"] += [base.clone(name=f"PT50+time{x}DTE+SL3x", pt=0.5, time_exit=x) for x in (10,7)]
    groups["D_entry_dte"] = [base.clone(name=f"entry{x}DTE SL3x", entry_dte=x) for x in (45,35,30)]
    groups["E_strike_gaps"] = [base.clone(name=f"+{b}/+{s} SL3x", buy=b, sell=s)
        for b,s in [(200,700),(300,600),(300,700),(300,800),(400,800),(300,900),(500,900)]]
    groups["F_hedge_breach"] = [
        base.clone(name="hedge@short wing+1500, no SL", sl=None, hedge=("breach-short",1500)),
        base.clone(name="hedge@short wing+1500 +SL3x", hedge=("breach-short",1500)),
        base.clone(name="hedge@BE wing+1500 +SL3x", hedge=("breach-be",1500)),
        base.clone(name="hedge@short+200 wing+1800 +SL3x", hedge=("breach-short+200",1800)),
        base.clone(name="hedge@short wing spot+700 +SL3x", hedge=("breach-short",-1)),
        base.clone(name="entry wing+1500 SL3x (defined)", wing=1500),
        base.clone(name="entry wing+1800 SL3x (defined)", wing=1800),
    ]
    groups["G_filters"] = [base.clone(name=f"filter {f}", filt=f) for f in
        ["iv>=11","iv11-18","iv<=16","ivpct>=40","ivpct<=70","no-meltup",
         "below-sma20","credit>=25k","be>=900","iv11-18+no-meltup"]]
    groups["H_combos"] = [
        base.clone(name="PT50+SL2.5x", pt=0.5, sl=2.5),
        base.clone(name="PT25+SL2.5x", pt=0.25, sl=2.5),
        base.clone(name="PT75+SL3x+time10", pt=0.75, time_exit=10),
        base.clone(name="SL2.5x+time10", sl=2.5, time_exit=10),
        base.clone(name="wing1500 PT50+SL3x", wing=1500, pt=0.5),
        base.clone(name="wing1500 SL2x", wing=1500, sl=2.0),
        base.clone(name="hedge@short1500+PT50 (no SL)", sl=None, pt=0.5, hedge=("breach-short",1500)),
        base.clone(name="credit>=25k+PT50+SL3x", filt="credit>=25k", pt=0.5),
        base.clone(name="be>=900+PT50+SL3x", filt="be>=900", pt=0.5),
        base.clone(name="+300/+600 PT50+SL3x", sell=600, pt=0.5),
        base.clone(name="wing1500 PT75+SL3x", wing=1500, pt=0.75),
    ]
    out = {"obs": len(obs), "expiries": len(expiries), "iv_fixed_dates": fixed, "groups": {}}
    for gname, cfgs in groups.items():
        out["groups"][gname] = {}
        for c in cfgs:
            s, _ = eval_cfg(obs, expiries, c); out["groups"][gname][c.name] = s
    out["gap_stress_uncapped_base"] = gap_stress(obs, expiries, base)
    out["gap_stress_wing1500"] = gap_stress(obs, expiries, base.clone(name="w", wing=1500))
    wf_candidates = [base.clone(name="SL3x"), base.clone(name="SL2.5x", sl=2.5),
        base.clone(name="SL2x", sl=2.0), base.clone(name="SL4x", sl=4.0),
        base.clone(name="PT50+SL3x", pt=0.5), base.clone(name="PT25+SL3x", pt=0.25),
        base.clone(name="time10+SL3x", time_exit=10),
        base.clone(name="hedge@short1500+SL3x", hedge=("breach-short",1500)),
        base.clone(name="wing1500+SL3x", wing=1500),
        base.clone(name="filter iv11-18+no-meltup", filt="iv11-18+no-meltup"),
        base.clone(name="credit>=25k+PT50+SL3x", filt="credit>=25k", pt=0.5)]
    out["walk_forward"] = walk_forward(obs, expiries, wf_candidates)
    print(json.dumps(out, indent=1))

if __name__ == "__main__":
    main()
