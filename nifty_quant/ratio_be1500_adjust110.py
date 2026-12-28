"""adjust110 research: BE>=1500pts + max-profit>=Rs25k, any entry DTE.

Question: can a 1:4-family call ratio (defined-wing variants included),
entered at 21/30/45/60/75/90 DTE, give BOTH (a) expiry breakeven at
least 1500 pts above spot at entry and (b) max profit at least
Rs25,000 per set (target band Rs25-30k), and still pass the standing
gate (>=75% win AND profitable after full costs)?

Method (same conventions as adjust108/109, one correction):
- Real daily spot/CE-IV from chain-data-daily.csv (485 obs,
  2025-01-01..2026-12-18, observed + 1 carried, 0 interpolated;
  3 sub-5% CE-IV data errors carry last sane IV, labelled in the
  loader). Marks are Black-Scholes (r=6.5%, q=0) at observed CE IV
  -> ~model, not fills. Flat IV across strikes (no smile), so far-OTM
  legs are probably underpriced vs live: credits/max-profit here are
  optimistic for far strikes, wing cost understated.
- Full Indian costs (brokerage/STT/exchange/SEBI/stamp/GST) +
  0.5pt/leg/side slippage; slip2 = 1.0pt.
- Entry: weekly expiries, entry date closest to target DTE within
  +/-7 days. CORRECTION vs adjust108/109 engine: expiries after the
  last observation (2026-12-18) are excluded, not settled early at
  the last close. Sequential sums overlap (weekly entries, longer
  DTE = more concurrent sets); net/DD are NOT portfolio figures.
- Geometry per entry (expiry payoff, per set):
    BUY 1 CE atm+b / SELL q CE atm+s / [BUY (q-1) CE atm+w]
    credit_pts c, max profit = (c + (s-b)) * lot  (at short strike)
    upper BE = atm + s + (c + (s-b))/(q-1); BE-dist = BE - spot0
    defined max loss = (c - b + q*s - (q-1)*w) * lot (above wing)
  'gate' filter = entry taken only if BE-dist>=1500 AND
  max-profit>=25000 at that entry's model credit. That is an
  entry-computable rule (live: use actual fills), but it selects a
  subset of weeks; n and pass-% are always reported beside it.
- Management checked on daily closes only (gaps not captured, stops
  optimistic): hold; prior PT50-of-credit+SL3x-credit; PT as % of
  max profit with SL as multiple of max profit (credit multiples
  break when far-OTM credit is small); time exits.
- Grid-selected on the same sample = overfitting risk. Research
  only, Deploy No, zero stored figures changed.

Reproduce: python3 nifty_quant/ratio_be1500_adjust110.py [--full]
"""
import json, os, statistics, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ratio_1x4_grok_ab_backtest import load, bs_call, costs, d, LOT, summarize

HERE = os.path.dirname(os.path.abspath(__file__))
OBS, EXPIRIES, IV_FIXED = load(os.path.join(HERE, "..", "chain-data-daily.csv"))
DATES = sorted(OBS)
EXPIRIES = [e for e in EXPIRIES if e <= DATES[-1]]  # no early settlement
_CACHE = {}

def price(iso, exp, strike):
    key = (iso, exp, strike)
    if key not in _CACHE:
        o = OBS[iso]
        _CACHE[key] = bs_call(o["spot"], strike,
                              max((d(exp) - d(iso)).days, 0) / 365.0, o["ce_iv"])
    return _CACHE[key]

def entries(target_dte):
    out = []
    for exp in EXPIRIES:
        cand = [x for x in DATES if abs((d(exp) - d(x)).days - target_dte) <= 7]
        if not cand:
            continue
        e = min(cand, key=lambda x: abs((d(exp) - d(x)).days - target_dte))
        spot = OBS[e]["spot"]
        out.append({"entry": e, "expiry": exp, "spot0": spot,
                    "atm": round(spot / 50) * 50, "lot": LOT(exp),
                    "dte0": (d(exp) - d(e)).days, "iv0": OBS[e]["ce_iv"],
                    "path": [(x, OBS[x]["spot"], (d(exp) - d(x)).days)
                         for x in DATES if e < x <= exp]})
    return out

ENTRIES = {t: entries(t) for t in (21, 30, 45, 60, 75, 90)}

def legs_of(ctx, q, b, s, w):
    legs = [("BUY", ctx["atm"] + b, 1), ("SELL", ctx["atm"] + s, q)]
    if w:
        legs.append(("BUY", ctx["atm"] + w, q - 1))
    return legs

_GEOM = {}
def geometry(ctx, q, b, s, w):
    key = (ctx["entry"], ctx["expiry"], q, b, s, w)
    if key in _GEOM:
        return _GEOM[key]
    out = _geometry(ctx, q, b, s, w)
    _GEOM[key] = out
    return out

def _geometry(ctx, q, b, s, w):
    legs = legs_of(ctx, q, b, s, w)
    c = sum((price(ctx["entry"], ctx["expiry"], k) if a == "SELL"
             else -price(ctx["entry"], ctx["expiry"], k)) * qty
            for a, k, qty in legs)  # pts per share
    maxp = (c + (s - b)) * ctx["lot"]
    be_dist = ctx["atm"] + s + (c + (s - b)) / (q - 1) - ctx["spot0"]
    maxloss = None
    if w:
        maxloss = (c - b + q * s - (q - 1) * w) * ctx["lot"]
        if maxloss >= 0:
            be_dist = 9999.0  # capped payoff never crosses zero above
    return {"credit_pts": c, "credit": c * ctx["lot"], "maxp": maxp,
            "be_dist": be_dist, "maxloss": maxloss, "legs": legs}

def geom_scan():
    rows = []
    for target, ctxs in ENTRIES.items():
        for q in (3, 4, 5):
            for b in range(0, 1601, 100):
                for width in (200, 300, 400, 500, 600, 800):
                    s = b + width
                    for wd in (None, 400, 600, 800, 1100, 1500):
                        w = s + wd if wd else None
                        gs = [geometry(c, q, b, s, w) for c in ctxs]
                        med = lambda k: statistics.median(g[k] for g in gs)
                        rows.append({
                            "dte": target, "q": q, "b": b, "s": s, "w": w,
                            "n_all": len(gs), "med_credit": round(med("credit")),
                            "med_maxp": round(med("maxp")),
                            "med_be": round(med("be_dist")),
                            "med_maxloss": (round(med("maxloss")) if w else None),
                            "pct_gate": round(100 * sum(
                                1 for g in gs if g["be_dist"] >= 1500
                                and g["maxp"] >= 25000) / len(gs), 1),
                            "pct_be": round(100 * sum(
                                1 for g in gs if g["be_dist"] >= 1500) / len(gs), 1),
                            "pct_maxp25": round(100 * sum(
                                1 for g in gs if g["maxp"] >= 25000) / len(gs), 1),
                            "pct_maxp_band": round(100 * sum(
                                1 for g in gs if 25000 <= g["maxp"] <= 30000) / len(gs), 1)})
    return rows

# management: (name, pt_frac_of_maxp, pt_frac_of_credit, sl_mult_maxp,
#              sl_mult_credit, time_exit_dte, adjust)
MGMT = [
    ("hold", None, None, None, None, 0, None),
    ("SL3xCredit", None, None, None, 3.0, 0, None),
    ("PT50credit+SL3xCredit(prior)", None, 0.5, None, 3.0, 0, None),
    ("PT50maxP+SL1xMaxP", 0.5, None, 1.0, None, 0, None),
    ("PT50maxP+SL1.5xMaxP", 0.5, None, 1.5, None, 0, None),
    ("PT35maxP+SL1xMaxP", 0.35, None, 1.0, None, 0, None),
    ("SL1xMaxP", None, None, 1.0, None, 0, None),
    ("PT50maxP+SL3xCredit", 0.5, None, None, 3.0, 0, None),
    ("PT50maxP+SL1xMaxP+time21", 0.5, None, 1.0, None, 21, None),
    ("PT50maxP+SL1xMaxP+adjBuyback2@short", 0.5, None, 1.0, None, 0, "buyback2"),
    ("PT50maxP+SL1xMaxP+adjClose@BE", 0.5, None, 1.0, None, 0, "closeBE"),
]

def monthly_entries(target_dte):
    """Tradable form at long DTE: monthly expiries only (last expiry of
    each calendar month), one entry per month. Far weekly expiries in
    the CSV list mostly have no traded contracts 60-90 days out
    (bhavcopy coverage check below), so weekly-entry 75/90-DTE sums
    are not tradable as modelled."""
    monthly = []
    for exp in EXPIRIES:
        same_month = [e for e in EXPIRIES if e[:7] == exp[:7]]
        if exp == max(same_month):
            monthly.append(exp)
    out = []
    for exp in monthly:
        cand = [x for x in DATES if abs((d(exp) - d(x)).days - target_dte) <= 10]
        if not cand:
            continue
        e = min(cand, key=lambda x: abs((d(exp) - d(x)).days - target_dte))
        spot = OBS[e]["spot"]
        out.append({"entry": e, "expiry": exp, "spot0": spot,
                    "atm": round(spot / 50) * 50, "lot": LOT(exp),
                    "dte0": (d(exp) - d(e)).days, "iv0": OBS[e]["ce_iv"],
                    "path": [(x, OBS[x]["spot"], (d(exp) - d(x)).days)
                             for x in DATES if e < x <= exp]})
    return out

def run(target, q, b, s, w, mgmt, slip=0.5, gate=True, ctxs=None):
    name, pt_maxp, pt_cred, sl_maxp, sl_cred, time_exit, adjust = mgmt
    trades = []
    for ctx in (ctxs if ctxs is not None else ENTRIES[target]):
        g = geometry(ctx, q, b, s, w)
        if gate and not (g["be_dist"] >= 1500 and g["maxp"] >= 25000):
            continue
        if g["credit"] <= 0 and (pt_cred or sl_cred):
            continue  # credit-multiple management undefined on debit
        legs = [list(x) for x in g["legs"]]
        lot, credit, maxp = ctx["lot"], g["credit"], g["maxp"]
        entry_cost = costs([(a, price(ctx["entry"], ctx["expiry"], k), qty)
                            for a, k, qty in legs], lot, ctx["entry"], slip)
        banked = 0.0  # cash from adjustments (negative = paid)
        adj_cost = 0.0
        adjusted = False
        exit_iso = exit_pnl = None
        reason = "expiry"
        be_level = ctx["spot0"] + g["be_dist"]
        for iso, spot_now, dte_now in ctx["path"]:
            marks = [price(iso, ctx["expiry"], k) for _, k, _ in legs]
            debit = sum((p if a == "SELL" else -p) * qty
                        for (a, _, qty), p in zip(legs, marks)) * lot
            pnl = banked + credit - debit
            hit = None
            if adjust == "closeBE" and spot_now >= be_level:
                hit = "adjClose@BE"
            if adjust == "buyback2" and not adjusted and spot_now >= ctx["atm"] + s:
                # buy back 2 of the shorts at mark; ratio drops q -> q-2
                sp = marks[1]
                banked -= sp * 2 * lot
                adj_cost += costs([("BUY", sp, 2)], lot, iso, slip)
                legs[1][2] -= 2
                adjusted = True
                marks = [price(iso, ctx["expiry"], k) for _, k, _ in legs]
                debit = sum((p if a == "SELL" else -p) * qty
                            for (a, _, qty), p in zip(legs, marks)) * lot
                pnl = banked + credit - debit
            if not hit:
                if pt_maxp and pnl >= pt_maxp * maxp:
                    hit = "PTmaxP"
                elif pt_cred and pnl >= pt_cred * credit:
                    hit = "PTcredit"
                elif sl_maxp and pnl <= -sl_maxp * maxp:
                    hit = "SLmaxP"
                elif sl_cred and pnl <= -sl_cred * credit:
                    hit = "SLcredit"
                elif time_exit and dte_now <= time_exit \
                        and ctx["dte0"] > time_exit:
                    hit = f"time{time_exit}"
            if hit:
                flipped = [("SELL" if a == "BUY" else "BUY", p, qty)
                           for (a, _, qty), p in zip(legs, marks)]
                exit_iso, reason = iso, hit
                exit_pnl = pnl - entry_cost - adj_cost - costs(flipped, lot, iso, slip)
                break
        if exit_pnl is None:
            settle = [x for x in DATES if x <= ctx["expiry"]]
            ss = OBS[settle[-1]]["spot"]
            payoff = sum((1 if a == "BUY" else -1) * max(0.0, ss - k) * qty
                         for a, k, qty in legs) * lot
            itm = [(("SELL" if a == "BUY" else "BUY"), max(0.0, ss - k), qty)
                   for a, k, qty in legs if ss > k]
            exit_iso = settle[-1]
            exit_pnl = (banked + credit + payoff - entry_cost - adj_cost
                        - (costs(itm, lot, exit_iso, slip) if itm else 0.0))
        trades.append({"entry": ctx["entry"], "expiry": ctx["expiry"],
                       "exit": exit_iso, "reason": reason, "credit": credit,
                       "net": exit_pnl, "maxp": maxp, "be_dist": g["be_dist"],
                       "maxloss": g["maxloss"], "spot0": ctx["spot0"],
                       "atm": ctx["atm"], "lot": lot, "dte0": ctx["dte0"],
                       "adjusted": adjusted})
    return trades

def evaluate(target, q, b, s, w, mgmt, gate=True, ctxs=None):
    t = run(target, q, b, s, w, mgmt, 0.5, gate, ctxs)
    t2 = run(target, q, b, s, w, mgmt, 1.0, gate, ctxs)
    out = {"dte": target, "q": q, "b": b, "s": s, "w": w, "mgmt": mgmt[0],
           "gate": gate, **summarize(t),
           "slip2_net": round(sum(x["net"] for x in t2))}
    if t:
        out.update({
            "med_maxp": round(statistics.median(x["maxp"] for x in t)),
            "med_be": round(statistics.median(x["be_dist"] for x in t)),
            "min_be": round(min(x["be_dist"] for x in t)),
            "min_maxp": round(min(x["maxp"] for x in t)),
            "med_maxloss": (round(statistics.median(
                x["maxloss"] for x in t if x["maxloss"] is not None))
                if w else None),
            "years": {y: round(sum(x["net"] for x in t if x["entry"][:4] == y))
                      for y in sorted(set(x["entry"][:4] for x in t))}})
    return out, t

def concurrency(trades):
    if not trades:
        return {}
    events = []
    for t in trades:
        events.append((t["entry"], 1, abs(t["maxloss"] or 0)))
        events.append((t["exit"], -1, -abs(t["maxloss"] or 0)))
    cur = peak = 0
    cap = peak_cap = 0.0
    for _, delta, cap_delta in sorted(events, key=lambda x: (x[0], -x[1])):
        cur += delta; cap += cap_delta
        peak = max(peak, cur); peak_cap = max(peak_cap, cap)
    holds = [(d(t["exit"]) - d(t["entry"])).days for t in trades]
    return {"avg_hold_days": round(statistics.mean(holds), 1),
            "peak_concurrent_sets": peak,
            "peak_defined_capital": round(peak_cap)}

# Finalists from the stage-2 screen (strict 1:4 defined unless noted),
# chosen across DTE for max-profit near the Rs25-30k minimum, BE>=1500,
# win>=75 + profitable, both halves positive where available.
FINALISTS = [
    (90, 4, 1200, 1400, 2200), (90, 4, 1100, 1400, 1800),
    (75, 4, 1400, 1700, 2500), (75, 4, 1200, 1500, 2100),
    (60, 4, 1600, 2000, 2800), (45, 4, 1000, 1400, 2000),
    (30, 4, 1300, 1700, 2800), (21, 4, 1000, 1400, 1800),
    (75, 4, 1400, 1700, None),   # naked twin: wing value / tail
    (75, 3, 1300, 1700, 2100),   # adjacent 1:3, maxp in 25-30k band
]
MAIN_MGMT = "PT50maxP+SL1xMaxP"

def real_quote_coverage():
    """Bhavcopy (history/nifty-option-history.csv.gz, traded contracts
    only): how many gated finalist entries have all legs actually
    traded that day, and real close credit vs BS credit (smile)."""
    import csv, gzip
    need = {}
    for dte, q, b, s, w in FINALISTS:
        if not w:
            continue
        for ctx in ENTRIES[dte]:
            g = geometry(ctx, q, b, s, w)
            if g["be_dist"] >= 1500 and g["maxp"] >= 25000:
                for off in (b, s, w):
                    need.setdefault((ctx["entry"], ctx["expiry"],
                                     ctx["atm"] + off), None)
    found = {}
    path = os.path.join(HERE, "..", "history", "nifty-option-history.csv.gz")
    with gzip.open(path, "rt") as f:
        for row in csv.DictReader(f):
            if row["option_type"] != "CE":
                continue
            key = (row["date"], row["expiry"], int(float(row["strike"])))
            if key in need:
                found[key] = (float(row["close"]), float(row["volume"]))
    out = {}
    for dte, q, b, s, w in FINALISTS:
        if not w:
            continue
        rows, gated = [], 0
        for ctx in ENTRIES[dte]:
            g = geometry(ctx, q, b, s, w)
            if not (g["be_dist"] >= 1500 and g["maxp"] >= 25000):
                continue
            gated += 1
            ks = [ctx["atm"] + o for o in (b, s, w)]
            if all((ctx["entry"], ctx["expiry"], k) in found for k in ks):
                p = [found[(ctx["entry"], ctx["expiry"], k)][0] for k in ks]
                real = (-p[0] + q * p[1] - (q - 1) * p[2]) * ctx["lot"]
                rows.append((g["credit"], real))
        out[f"{dte}DTE 1:{q} +{b}/+{s}/+{w}"] = {
            "gated_entries": gated, "all_legs_traded": len(rows),
            "med_bs_credit": round(statistics.median(r[0] for r in rows)) if rows else None,
            "med_real_credit": round(statistics.median(r[1] for r in rows)) if rows else None}
    return out

def main():
    full = "--full" in sys.argv
    scan = geom_scan()
    strict = [r for r in scan if r["q"] == 4 and r["w"]]
    out = {"obs": len(OBS), "expiries_usable": len(EXPIRIES),
           "iv_fixed_dates": IV_FIXED,
           "entries_per_dte": {t: len(v) for t, v in ENTRIES.items()},
           "geom_strict_1x4_defined_top_pct_gate": sorted(
               strict, key=lambda r: -r["pct_gate"])[:15],
           "geom_any_ratio_defined_top_pct_gate": sorted(
               [r for r in scan if r["w"]], key=lambda r: -r["pct_gate"])[:15]}
    # Stage 2 screen: pct_gate>=90, median maxp Rs25-40k (above 40k is
    # wide-width debit geometry, max profit far above the 25-30k ask),
    # defined wing or strict naked, median max loss >= -Rs2L.
    cands = [r for r in scan if r["pct_gate"] >= 90
             and 25000 <= r["med_maxp"] <= 40000
             and (r["w"] or r["q"] == 4)
             and (r["med_maxloss"] is None or r["med_maxloss"] >= -200000)]
    screen_mgmt = [x for x in MGMT if x[0] in (
        "hold", "SL3xCredit", "PT50credit+SL3xCredit(prior)", MAIN_MGMT)]
    results = []
    for r in cands:
        for mgmt in screen_mgmt:
            t = run(r["dte"], r["q"], r["b"], r["s"], r["w"], mgmt, 0.5, True)
            if len(t) >= 20:
                results.append({**{k: r[k] for k in (
                    "dte", "q", "b", "s", "w", "med_credit", "med_maxp",
                    "med_be", "med_maxloss", "pct_gate")},
                    "mgmt": mgmt[0], **summarize(t)})
    passing = [r for r in results if r["win"] >= 75 and r["net"] > 0]
    out["stage2_candidates"] = len(cands)
    out["stage2_results"] = len(results)
    out["passing_win75_profitable"] = len(passing)
    out["best_strict_defined_by_dte"] = {}
    for dte in (21, 30, 45, 60, 75, 90):
        sel = sorted([r for r in passing if r["q"] == 4 and r["w"]
                      and r["dte"] == dte], key=lambda r: -r["net"])
        out["best_strict_defined_by_dte"][dte] = sel[0] if sel else None
    out["best_strict_defined_maxp_le_30k"] = sorted(
        [r for r in passing if r["q"] == 4 and r["w"] and r["med_maxp"] <= 30000],
        key=lambda r: -r["net"])[:5]
    # Finalists: every management, ungated, monthly-only, every-4th
    # (de-overlapped), concurrency/capital, real-quote coverage.
    mgmt_by_name = {x[0]: x for x in MGMT}
    out["finalists"] = {}
    for dte, q, b, s_, w in FINALISTS:
        key = f"{dte}DTE 1:{q} +{b}/+{s_}" + (f"/+{w}" if w else " naked")
        main_res, main_trades = evaluate(dte, q, b, s_, w, mgmt_by_name[MAIN_MGMT])
        entry = {"main_mgmt": main_res, **concurrency(main_trades),
                 "all_mgmt": {}, }
        for mgmt in MGMT:
            res, _ = evaluate(dte, q, b, s_, w, mgmt)
            entry["all_mgmt"][mgmt[0]] = {k: res.get(k) for k in (
                "n", "win", "net", "slip2_net", "worst", "seqDD", "H1", "H2",
                "reasons")}
        ungated, _ = evaluate(dte, q, b, s_, w, mgmt_by_name[MAIN_MGMT],
                              gate=False)
        entry["ungated_main_mgmt"] = {k: ungated.get(k) for k in (
            "n", "win", "net", "slip2_net", "worst", "seqDD")}
        monthly = monthly_entries(dte)
        mon_res, mon_trades = evaluate(dte, q, b, s_, w,
                                       mgmt_by_name[MAIN_MGMT], ctxs=monthly)
        entry["monthly_only_main_mgmt"] = {
            **{k: mon_res.get(k) for k in (
                "n", "win", "net", "slip2_net", "worst", "seqDD", "H1", "H2",
                "med_maxp", "med_be", "med_maxloss", "avg_credit", "reasons")},
            **concurrency(mon_trades)}
        every4 = ENTRIES[dte][::4]
        e4_res, _ = evaluate(dte, q, b, s_, w, mgmt_by_name[MAIN_MGMT],
                             ctxs=every4)
        entry["every4th_entry_main_mgmt"] = {k: e4_res.get(k) for k in (
            "n", "win", "net", "slip2_net", "worst", "seqDD")}
        out["finalists"][key] = entry
    out["real_quote_coverage"] = real_quote_coverage()
    if full:
        out["all_stage2"] = sorted(results, key=lambda r: -r["net"])
    print(json.dumps(out, indent=1))

if __name__ == "__main__":
    main()
