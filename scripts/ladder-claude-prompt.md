# Manual Claude (claude.ai Free) review prompt — Ladder simulator page

How to use: open claude.ai (Free plan), attach `Nifty_Ladder_Simulator.html`
from the repo root, paste the prompt below. Free-tier limits may require
splitting into 2–3 messages; paste the prompt first, then the file if the
attachment fails.

---

Please review the attached single-file HTML page: a NIFTY 3-leg step-down
ladder payoff & Greeks simulator.

Strategy modelled: baseline +1x 26200 CE @ ₹369.05 and −4x 26700 CE @ ₹185.00,
plus 3 user-configurable BUY legs (strike dropdowns + LTP inputs). Sliders
control spot (25200–27800), DTE (0–31) and IV (6%–30%). It draws expiry and
theoretical (Black-Scholes, r=7%) payoff curves on canvas, a 100-pt interval
payoff/Greeks table, a 5-leg breakdown table, and a "zero-loss buffer" badge
that compares the added debit (sum of the 3 LTPs) against a dynamic buffer =
baseline credit (₹24,111.75) + intrinsic value of the ladder at
highestStrike+500.

Please audit and report bugs only (do not redesign the UI):

1. Black-Scholes correctness in `bsCallMetrics` (d1/d2, price, delta, gamma,
   theta per day, vega per +1% IV) and the DTE=0 intrinsic branch.
2. The zero-loss buffer maths: verify the baseline credit constant, the
   flat-tail claim (net expiry slope above the highest strike should be
   0 lots: +1+1−4+1+1), and whether the badge logic can ever disagree with
   `calcLadderExpiry` evaluated far above the cap.
3. Whether "Max Profit (26,700)" is always the true expiry peak given the
   strike dropdown ranges (leg1 ∈ {26400,26500,26600}, leg2 ∈ {26800,26900,
   27000}, leg3 ∈ {27000,27100,27200,27300}).
4. NaN/runtime edge cases: slider extremes, canvas redraw on resize and on
   tab switch, devicePixelRatio handling in `drawChart`.
5. XSS: table rows are built with `innerHTML` — confirm every interpolated
   value is numeric or a fixed constant string, or flag the exact line.

For each issue give: severity, the exact line/function, the wrong value it
produces (with a concrete numeric example), and a minimal fix. If a section
is correct, say so briefly with the check you performed. End with a verdict:
ship as-is, or fix-first (list the must-fix items only).
