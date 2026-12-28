# adjust110 — BE ≥1500 pts + max profit ≥₹25–30k, any DTE (1:4 family)

Research only. No builder HTML edited, zero stored figures changed,
Deploy **No**. Reproduce: `python3 nifty_quant/ratio_be1500_adjust110.py`
(~60s; `--full` adds every screened result).

## Question and interpretation
Any entry DTE (45/30/other), 1:4 family + defined-wing variants, minimum
max profit ₹25–30k, breakeven ≥1500 pts from spot at entry. "Min max
profit ₹25–30k" is read as **at least ₹25k** (target band ₹25–30k noted
where it binds — see band-strict result below). Standing gate also
applied: ≥75% win **and** profitable after full costs.

## Method
- Real daily spot/CE-IV, `chain-data-daily.csv`: 485 obs,
  2025-01-01–2026-12-18, observed + 1 carried, 0 interpolated; 3 sub-5%
  CE-IV data errors (2026-08-03, 2026-12-01, 2026-12-15) carry last sane
  IV. Marks Black-Scholes (r=6.5%, q=0) at observed CE IV → **~model,
  flat IV across strikes (no smile)**.
- Full Indian costs + 0.5pt/leg/side slippage (slip2 = 1.0pt), lot 75 to
  2025-12-30 then 65, no income tax. Daily-close management only (gaps
  not captured; stops optimistic).
- Entry: weekly expiries, date closest to target DTE (21/30/45/60/75/90)
  within ±7d. **Correction vs adjust108/109 engine:** expiries after the
  last observation are excluded, not settled early at the last close
  (102 usable expiries; entries/DTE 100/99/97/95/93/91).
- Geometry per entry, BUY 1 CE atm+b / SELL q CE atm+s / BUY (q−1) CE
  atm+w, credit pts c: max profit = (c+s−b)×lot (at short strike),
  upper BE = atm+s+(c+s−b)/(q−1), defined max loss =
  (c−b+q·s−(q−1)·w)×lot. Entry gate filter: take the trade only if
  BE-dist ≥1500 **and** max profit ≥₹25,000 at that entry's model credit
  (live: check on actual fills, skip otherwise).
- Grid: q∈{3,4,5}, b 0–1600 step 100, width 200–800, wing dist
  {none,400,600,800,1100,1500} × 6 DTE = 11,016 geometries. Screened
  1,060 with gate-pass ≥90% of weeks, median max profit ₹25–40k, defined
  (or strict naked), median max loss ≥−₹2L, under hold / SL3xCredit /
  PT50credit+SL3xCredit (prior convention) / PT50maxP+SL1xMaxP =
  4,010 results, 1,339 pass win≥75 + profitable. Finalists then run
  under all 11 managements + ungated + monthly-only + every-4th-entry +
  concurrency + bhavcopy real-quote coverage.

## Headline verdict
**Geometry is easy; tradability is the constraint.** BE≥1500 + max
profit ≥₹25k is satisfied in ≥90% of weeks by 1,060 geometries — pushing
the short strike far OTM does it. What separates candidates is credit:
at 21–45 DTE the credit left after the wing is ₹0.8–6k, so costs/slippage
eat the edge; at **60–90 DTE** credit is ₹5.5–26.5k and defined 1:4
variants pass the gate on model marks. But far **weekly** expiries
mostly do not trade 60–90 days out (bhavcopy: only 1–2 of ~88 gated
entries have all three legs traded), so the weekly-entry sums below are
**not tradable as modelled** — the monthly-expiry-only form is the
honest version, and it still passes for the 60/75/90-DTE finalists
(n=21–23, small sample).

## Finalists (strict 1:4 defined, PT50maxP+SL1xMaxP, gated, weekly entries)
PT = exit at +50% of max profit, SL = exit at −100% of max profit,
daily close. Sequential net/DD overlap heavily (see concurrency) and
are **not** comparable to stored 45-DTE rows.

| Candidate | n | Win | Net ₹ | slip2 ₹ | Avg ₹ | Worst ₹ | Seq DD ₹ | H1/H2 ₹ | Med maxP ₹ | Med BE pts | Med maxL ₹ | Avg credit ₹ |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 90DTE +1200/+1400/+2200 | 88 | 90.9% | 12,85,634 | 12,36,594 | 14,609 | −65,552 | 2,52,296 | 4,33,891/8,51,743 | 40,143 | 1,593 | −1,26,590 | 26,534 |
| 90DTE +1100/+1400/+1800 | 88 | 87.5% | 4,92,924 | 4,62,311 | 5,601 | −48,664 | 3,20,871 | 1,22,241/3,70,682 | 32,943 | 1,558 | −50,804 | 11,866 |
| 75DTE +1200/+1500/+2100 | 89 | 87.6% | 6,59,569 | 6,26,304 | 7,411 | −66,344 | 2,40,862 | 2,56,820/4,02,749 | 33,098 | 1,660 | −90,637 | 13,494 |
| 75DTE +1400/+1700/+2500 | 86 | 87.2% | 6,05,304 | 5,72,744 | 7,038 | −61,476 | 2,50,146 | 2,20,707/3,84,597 | 33,873 | 1,860 | −1,30,128 | 14,434 |
| 60DTE +1600/+2000/+2800 | 95 | 81.1% | 2,42,206 | 2,13,098 | 2,550 | −46,302 | 1,53,126 | 1,13,702/1,28,504 | 31,692 | 2,149 | −1,30,010 | 5,511 |
| 45DTE +1000/+1400/+2000 | 97 | 81.4% | 1,02,605 | 71,775 | 1,058 | −66,600 | 2,85,010 | 1,18,448/−15,843 | 32,328 | 1,553 | −91,092 | 5,796 |
| 30DTE +1300/+1700/+2800 | 99 | 68.7% | 10,864 | −19,159 | 110 | −75,956 | 2,09,529 | 1,54,310/−1,43,446 | 31,239 | 1,852 | −1,88,660 | 4,720 |
| 21DTE +1000/+1400/+1800 | 100 | 41.0% | −1,24,384 | −1,54,319 | −1,244 | −45,065 | 1,36,398 | −24,687/−99,697 | 29,617 | 1,543 | −53,412 | 777 |

Best strict-defined per DTE in screen (any of 4 managements):
21DTE +1400/+1800/+2900 SL3xCredit 75.5%/+₹63,717 (n49, credit-filtered);
30DTE +1300/+1700/+2800 SL3xCredit 75.0%/+₹1,48,782;
45DTE +900/+1400/+2200 PT50maxP+SL1xMaxP 76.3%/+₹1,25,180 (med maxP
₹39,158); 60DTE +1100/+1500/+2100 86.3%/+₹3,36,315;
75DTE +1200/+1400/+2500 SL3xCredit 86.9%/+₹11,49,907;
90DTE +1200/+1400/+2200 90.9%/+₹12,85,634.

**Band-strict (median max profit ≤₹30k): essentially fails.** Only 3
strict-defined results pass win≥75+profit, all 21DTE, best
+1400/+1800/+2900 SL3xCredit 75.5%/+₹63,717 over n49 with avg credit
₹2,534 — and the +1000/+1400/+1800 twin is slip2-negative (−₹3,315).
Width 400×lot 65 = ₹26,000 leaves almost no room for credit inside a
₹30k max-profit cap. Adjacent 1:3 75DTE +1300/+1700/+2100 (med maxP
₹29,809, BE 1,913, maxL −₹25,922) passes weekly (76.3%/+₹33,924,
avg ₹365) but **fails monthly-only** (72.7%/−₹54,120). Not a keeper.

**45/30/21 DTE verdict: fail robustness.** 45DTE H2 and 2026 negative,
monthly-only 73.9%/−₹97,487. 30DTE passes only under credit-multiple
management (PT50credit+SL3xCredit 77.4%/+₹1,38,144, n84) and fails
monthly-only (−₹34,723). 21DTE credit ₹777 avg cannot pay costs.

## Monthly-expiry-only (tradable form, same management)
One entry/month into monthly expiry at target DTE ±10d:

| Candidate | n | Win | Net ₹ | slip2 ₹ | Worst ₹ | DD ₹ | Peak sets | Peak defined capital ₹ |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 90DTE +1200/+1400/+2200 | 22 | 90.9% | 3,55,609 | 3,43,369 | −47,121 | 47,121 | 3 | 3,92,879 |
| 90DTE +1100/+1400/+1800 | 22 | 90.9% | 1,78,136 | 1,70,148 | −38,188 | 38,188 | 4 | 2,19,586 |
| 75DTE +1200/+1500/+2100 | 21 | 85.7% | 71,610 | 64,030 | −66,344 | 1,04,689 | 3 | 3,12,288 |
| 75DTE +1400/+1700/+2500 | 21 | 85.7% | 45,794 | 38,814 | −61,476 | 1,09,126 | 3 | 4,50,403 |
| 60DTE +1600/+2000/+2800 | 23 | 78.3% | 59,717 | 52,589 | −32,848 | 61,281 | 3 | 4,43,384 |
| 45DTE +1000/+1400/+2000 | 23 | 73.9% | −97,487 | −1,05,065 | −66,600 | 1,07,880 | 2 | 2,08,310 |

Weekly-entry concurrency for scale: 90DTE +1200/+1400/+2200 peaks at
12 concurrent sets / ₹15,99,025 defined capital (avg hold 39.1d);
+1100/+1400/+1800 peaks 14 sets / ₹7,82,463 (hold 87.1d, mostly to
expiry). Ungated ≈ gated for finalists (gate selects ≥90% of weeks
anyway; e.g. 90DTE +1200 ungated 90.1%/+₹12,76,968) — the filter is
not manufacturing the result. Every-4th-entry also passes for
60/75/90 finalists.

## Management and adjustment plan (tested, finalists)
- **Prior convention PT50credit+SL3xCredit** also passes at 75/90 DTE
  with higher win, lower net (90DTE +1200: 94.3%/+₹8,01,679, DD
  ₹3,20,242; +1100: 94.3%/+₹3,26,063, DD ₹1,39,135). PT50maxP+SL1xMaxP
  earns more because PT is ~₹16–20k instead of half a ₹12–27k credit.
  PT35maxP+SL1xMaxP is the smoother variant (90DTE +1200: 93.2%/
  +₹9,98,059, DD ₹1,40,642).
- **Hold-to-expiry** passes at 75/90 but worst trade −₹1,43,052 and DD
  ₹8,13,600 (90DTE +1200) — management is doing real work.
- **Time-21 exit hurts** every finalist (cuts theta tail). Reject.
- **Buyback 2 shorts at short-strike breach:** mixed — DD down on
  90DTE +1200 (₹2,52,296→₹1,93,000, net −₹1,671) and 75DTE finalists,
  but hurts 90DTE +1100 (net −₹90,676, worst −₹86,877). Not proven.
- **Close on BE breach:** mixed, roughly neutral (90DTE +1100 net
  +₹322, worst −₹48,664→−₹37,465; 90DTE +1200 net −₹45,612). A risk
  choice, not a profit rule.
- **Naked twin** 75DTE +1400/+1700 hold: 92.1%/+₹13,03,732 but worst
  −₹3,12,230, uncapped — the wing is what makes the tail survivable;
  wing at entry, never a late hedge (consistent with adjust109).
- **Plan:** wing at entry; PT +50% of max profit; SL −100% of max
  profit on daily close; no adjustment ladder; optional BE-breach close
  only as pre-committed risk rule. Skip entry if actual fills give
  BE <1500 or max profit <₹25k.

## Real-quote (smile) check — the main caveat
Bhavcopy traded-contract closes (`history/nifty-option-history.csv.gz`):
gated entries with **all legs traded** that day — 90DTE finalists 1/88
each, 75DTE 2/86 and 2/89, 60DTE 1/95, 45DTE 7/97, 21DTE 29/100.
Where traded, real credit vs BS credit: 90DTE +1200 ₹39,618 vs ₹41,848
(95%, n1), +1100 ₹17,199 vs ₹17,860 (96%, n1), 75DTE +1400 ₹17,235 vs
₹21,680 (79%, n2), +1200 ₹18,166 vs ₹20,235 (90%, n2), 45DTE ₹4,765 vs
₹8,172 (58%, n7), 21DTE ₹81 vs ₹847 (n29). Flat-IV BS overstates far-OTM
credit; live max profit/BE will be lower than modelled, and far-weekly
liquidity is effectively absent. Monthly far expiries are the only
realistic vehicle and even there spreads will exceed 0.5pt.

## Illustrative legs at last close (~model, not live)
Spot 25,728.55, CE IV 11.15% (2026-12-18), ATM 25,750, lot 65:
- 90DTE +1100/+1400/+1800: BUY 1× 26,850 CE ~293.99 / SELL 4× 27,150 CE
  ~213.84 / BUY 3× 27,550 CE ~134.87 → credit ₹10,189, max profit
  ₹29,689 (in ₹25–30k band), BE 27,302 (1,574 pts), max loss −₹48,311.
- 90DTE +1200/+1400/+2200: BUY 26,950 ~265.08 / SELL 4× 27,150 ~213.84 /
  BUY 3× 27,950 ~81.55 → credit ₹22,465, max profit ₹35,465, BE 27,332
  (1,603 pts), max loss −₹1,20,535.
- 75DTE +1200/+1500/+2100: credit ₹11,376, max profit ₹30,876, BE
  27,408 (1,680 pts), max loss −₹86,124.

## Recommendation
Closest honest candidate: **90-DTE monthly-expiry 1:4
+1100/+1400/+1800, PT50maxP+SL1xMaxP** — smallest defined tail
(−₹51k/set), monthly 90.9%/+₹1,78,136 (n22), weekly-model 87.5%/
+₹4,92,924. Higher-earning sibling +1200/+1400/+2200 if −₹1.27L/set
tail is acceptable. Both are **grid-selected on a 2-year, mostly
range-bound sample, flat-IV modelled, daily-close stops** — paper-trade
against live monthly chain quotes (check BE/maxP on real fills) before
any row is built. Stored Managed +300/+700 remains validated #1;
nothing here overwrites it.
