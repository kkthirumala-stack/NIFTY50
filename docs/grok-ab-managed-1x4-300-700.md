> **Superseded.** The figures here were not re-run on 31-Dec-2026. See [BACKTEST_RETEST.md](BACKTEST_RETEST.md).

# Grok A/B — Managed 1:4 +300/+700 management variants

Research only. **No stored figure changed**; stored Managed +300/+700
(82.6%, +₹17,10,008, 45-DTE after full costs, flat lot 65, 92 trades)
remains the validated row. Reproduce:
`python3 nifty_quant/ratio_1x4_grok_ab_backtest.py`
(`--raw-iv` reproduces the adjust108 engine exactly: SL3x n=103,
79.6%, +₹18,68,581 — tie-out verified).

Method: real daily spot/IV, 485 obs 2025-01-01–2026-12-18 (observed +
1 carried, 0 interpolated), 108 expiries, entry closest to 45 DTE
(38–52 window) unless stated, BS marks at observed CE IV (r 6.5%,
~model not fills), lot 75 to 2025-12-30 then 65, full Indian costs
(brokerage ₹20/order, STT 0.10%→0.15% Apr-2026 sell-side, exchange,
SEBI, stamp, GST) + 0.5pt/leg/side slippage; slip2 = 1.0pt. No
income tax. Daily-close management (intraday breaches not captured;
gap stress below prices that separately). Sequential DD sums
overlapping weekly entries (peak 7 concurrent sets) — not portfolio
DD. 3 dates with ce_iv <5% (2026-08-03, 2026-12-01, 2026-12-15) are
data errors; main run carries last sane IV (base result unchanged).

## A. Stop loss (× entry credit), uncapped +300/+700
| Variant | n | Win | Net ₹ | slip2 ₹ | Worst ₹ | Seq DD ₹ | PF |
|---|---:|---:|---:|---:|---:|---:|---:|
| SL2x | 103 | 72.8% | 13,95,560 | 13,70,980 | −2,14,531 | 9,60,975 | 1.75 |
| SL2.5x | 103 | 75.7% | 15,79,998 | 15,55,743 | −1,63,517 | 8,75,573 | 1.91 |
| **SL3x (stored mgmt)** | 103 | 79.6% | **18,68,581** | 18,44,963 | −1,63,517 | 7,65,286 | 2.15 |
| SL4x | 103 | 82.5% | 18,49,933 | 18,26,778 | −2,29,967 | 8,83,037 | 2.06 |
| no stop | 103 | 84.5% | 5,31,918 | 5,09,088 | −4,60,738 | 21,35,233 | 1.17 |

SL3x is the profit peak; tighter stops whipsaw (SL2 worst trade is
worse than SL3 — daily-close gap overshoot), SL4 adds tail without
profit. No-stop is the trap: highest win, worst money.

## B. Profit target (+SL3x)
| Variant | Win | Net ₹ | Seq DD ₹ | ret/DD |
|---|---:|---:|---:|---:|
| PT25 | 90.3% | 7,87,432 | 3,58,877 | 2.19 |
| **PT50** | 87.4% | 13,14,558 | 3,11,046 | **4.23** |
| PT75 | 83.5% | 14,55,654 | 5,87,937 | 2.48 |

PT50 cuts DD ~59% for ~30% less profit — smoothness, not profit.

## C. Time exit (+SL3x): time10DTE +₹9,59,256 / DD ₹9,08,514;
time7DTE +₹13,43,195 / DD ₹7,47,446; PT50+time7 +₹11,48,285 /
DD ₹3,71,034. Both worse than PT50 alone. **Reject time exits.**

## D. Entry DTE: 45 +₹18,68,581; 35 +₹10,89,987 (worst −₹2,64,888);
30 +₹7,32,888. **45 DTE entry confirmed; shorter is worse.**

## E. Strike gaps (SL3x, uncapped)
+300/+600: 82.5%, +₹23,41,218, worst −₹1,82,277, DD ₹7,45,091 —
more profit, closer short = more tail per gap (see stress logic).
+200/+700 +₹16,57,940; +400/+800 +₹16,62,640 DD ₹6,05,880;
+300/+800 +₹13,06,649 (H1 negative); +300/+900 +₹9,97,205.
Wider short ≠ safer here; it starves credit. +300/+600 is a
grid-selected research candidate only, not validated.

## F. Hedge-on-breach vs entry wing (SL3x unless stated)
| Variant | Win | Net ₹ | Worst ₹ | DD ₹ |
|---|---:|---:|---:|---:|
| hedge@short, wing+1500, no SL | 80.6% | 9,90,140 | −1,83,663 | 9,65,280 |
| hedge@short, wing+1500 | 75.7% | 11,02,063 | −1,31,252 | 9,56,683 |
| hedge@BE, wing+1500 | 77.7% | 15,70,830 | −1,45,218 | 7,58,428 |
| hedge@short+200, wing+1800 | 76.7% | 14,44,553 | −1,64,998 | 8,52,116 |
| **entry wing+1500 (defined)** | 81.6% | 11,42,851 | −1,11,768 | 4,78,573 |
| entry wing+1800 (defined) | 80.6% | 13,83,720 | −1,61,641 | 6,26,477 |
| wing+1500 PT50 | 88.3% | 6,75,994 | −1,11,768 | 2,76,530 |
| wing+1500 SL2x | 76.7% | 10,45,280 | −87,900 | 3,57,733 |

Buying the wing after breach is expensive insurance bought late —
every hedge-on-breach variant loses to plain SL3x on profit and to
entry-wing on DD. **If defined risk is wanted, buy the wing at
entry; do not hedge on breach.**

## G. Entry filters (SL3x, uncapped; fewer trades = less overlap)
| Filter | n | Win | Net ₹ | DD ₹ | PF |
|---|---:|---:|---:|---:|---:|
| iv≥11% | 58 | 86.2% | 18,13,831 | 4,72,712 | 2.87 |
| iv 11–18% | 49 | 85.7% | 11,90,827 | 4,20,847 | 2.47 |
| iv≤16% | 86 | 76.7% | 7,11,522 | 6,01,769 | 1.49 |
| IV pct(120d)≥40 | 42 | 85.7% | 14,29,880 | 4,20,847 | 2.93 |
| IV pct≤70 | 78 | 74.4% | 3,76,523 | 6,01,769 | 1.26 |
| no-meltup (≤SMA20+2%, mom10≤3%) | 84 | 79.8% | 14,75,645 | 5,96,981 | 2.10 |
| below SMA20 | 48 | 77.1% | 6,22,485 | 5,96,981 | 1.56 |
| **credit ≥₹25k** | 66 | 86.4% | **19,87,280** | 4,91,551 | 3.01 |
| BE distance ≥900 | 91 | 83.5% | 19,88,608 | 6,90,785 | 2.38 |

Credit is the filter that matters: low-credit entries are the losers.
Low IV / low IV-percentile entries destroy the edge (credit starvation).

## H. Best combos
| Combo | n | Win | Net ₹ | slip2 ₹ | Worst ₹ | DD ₹ | PF |
|---|---:|---:|---:|---:|---:|---:|---:|
| **credit≥25k + PT50 + SL3x** | 66 | 93.9% | 14,01,822 | 13,78,822 | −1,63,517 | 2,11,973 | 3.86 |
| BE≥900 + PT50 + SL3x | 91 | 92.3% | 14,64,953 | 14,33,178 | −1,63,517 | 2,71,355 | 3.09 |
| credit≥25k + SL3x (no PT) | 66 | 86.4% | 19,87,280 | 19,72,597 | −1,63,517 | 4,91,551 | 3.01 |

## Gap stress (instant shock day after entry, exit at shocked marks)
Mean P&L per set; uncapped base vs entry wing+1500:
| Shock | Uncapped mean | Uncapped worst | Wing+1500 mean | Wing worst |
|---|---:|---:|---:|---:|
| +2% IV+0 | −35,623 | −45,292 | −19,988 | −26,056 |
| +2% IV+5 | −72,770 | −87,361 | −27,716 | −40,712 |
| +3% IV+5 | −98,657 | −1,17,703 | −36,660 | −53,891 |
| +3% IV+10 | −1,35,666 | −1,59,545 | −38,653 | −57,675 |
| +5% IV+5 | −1,60,625 | −1,88,805 | −55,067 | −81,597 |
| +5% IV+10 | −1,95,593 | −2,28,517 | −52,699 | −77,195 |

A +3%/IV+5 overnight gap costs ~₹99k/set uncapped (38% of sets lose
>₹1L) vs ~₹37k defined. With up to 7 concurrent sets, one gap day
can cost several lakh uncapped — the stop does not protect overnight.
This is the real safety argument for the entry wing.

## Walk-forward OOS (quarterly, select on prior 2Q by net−0.5·DD)
Picks: 2025Q3 credit+PT50 (+₹1,20,029), then SL4x four quarters
(+₹2,43,384 / +₹6,64,595 / +₹7,71,616 / +₹41,518), 2026Q4 SL3x
(−₹1,28,866). OOS total n=69, 87.0% win, +₹17,12,276, worst
−₹1,82,018, seq DD ₹6,13,385. Fixed variants on the same OOS period:
SL3x +₹17,67,820 (DD ₹5,19,919) beats the walk-forward selection —
**quarterly re-selection overfits (SL4x picked, SL3x better OOS)**.
PT50+SL3x fixed OOS: 88.2%, +₹10,43,315, DD ₹3,11,046.
credit≥25k+PT50 fixed OOS: n=42, 95.2%, +₹9,90,447, DD ₹2,11,973.
2026Q4 was negative for every uncapped variant — regime risk is real.

## Verdict — best safest profitable
1. **Safest profitable (uncapped, stored structure): credit ≥₹25k
   entry filter + PT50 + SL3x** — 93.9% win, +₹14,01,822 after full
   costs (slip2 +₹13,78,822), DD ₹2,11,973, PF 3.86, both halves
   positive, OOS-fixed 95.2%/+₹9,90,447. Still uncapped overnight.
2. **Safest defined: entry wing+1500 + PT50 + SL3x** — 88.3%,
   +₹6,75,994, DD ₹2,76,530, worst −₹1,11,768, gap loss ~⅓ of
   uncapped. Or wing+1500 SL2x for profit (+₹10,45,280, worst
   −₹87,900).
3. **Most profitable: stored SL3x management stands** (+₹18,68,581
   this engine); credit≥25k filter alone adds profit with fewer
   trades (+₹19,87,280, n=66). +300/+600 (+₹23,41,218) is
   grid-selected, closer tail — research only.
Rejected: SL2/2.5/4, PT25, time10/7 exits, 35/30 DTE entry,
hedge-on-breach, low-IV entries, no-stop.
All grid-selected on one 2-year sample with ~model marks — needs
live-quote/OOS validation before any row or rule change. Stored
figures unchanged.
