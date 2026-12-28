# adjust108 — Grok optimizer audit step 1 + 1:4 safest defined-wing variant

Research only. Stored validated builder figures unchanged; nothing here is a
new stored row and nothing is deploy advice. Reproduce:
`python3 nifty_quant/ratio_1x4_safest_backtest.py`

## Genetic optimizer audit fixes (`nifty_quant/optimizers/genetic.py`)
- Defined-risk only: short strangle / jade lizard (naked put) / ratio spread
  removed from search spaces and refused by `optimize`, fitness creation and
  walk-forward. Iron-condor wing-inside-short genes rejected.
- No silent mock: `data_source` required; mock refused unless explicit
  `allow_mock=True`, results labelled `is_mock`. Fitness no longer hardcodes
  `SETTINGS.data.source = "mock"`.
- Fitness after full costs + slippage (forced on), rejected (not scaled) on
  max drawdown over cap (default 15%), too few trades, or
  credit/max-loss below floor (default 0.10); continuous penalties for
  drawdown and worst-trade-vs-capital.
- Walk-forward implemented: optimize train window, evaluate best params on
  the following unseen test window, roll; too-short range raises.
- Sequential evaluation for `n_jobs<=1` (closure fitness is not picklable;
  the old ProcessPool path would fail every evaluation).
- Gap: the Python strategy engine has no defined-wing 1:4 builder yet, so
  the genetic optimizer cannot yet search 1:4 params — the backtest below
  is the standalone engine for that structure. Do not claim otherwise.

## 1:4 historical backtest (real daily spot/IV, ~model marks)
485 observation days (2025-01-01–2026-12-18, observed + 1 carried, 0
interpolated), 108 expiries, entry closest to 45 DTE within 38–52, daily
Black-Scholes marks at observed CE IV (r 6.5%), lot 75 to 2025-12-30 then
65, full Indian costs, slippage 0.5 pt/leg/side (slip2 = 1.0 pt), no income
tax. Daily-close management only (intraday gaps not captured — stops are
optimistic). Sequential DD sums overlapping weekly entries (~7 concurrent
sets at peak), so it is not a portfolio drawdown; peak defined max-loss
capital for the safest candidate ≈ ₹8,25,116 across 7 concurrent sets.

Selected results (net after full costs):

| Structure | Management | n | Win | Net ₹ | slip2 ₹ | Worst ₹ | Seq DD ₹ | Avg credit ₹ | Avg max loss ₹ |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| +300/+700 uncapped (ref) | stop3x | 103 | 79.6% | 18,68,581 | 18,44,963 | −1,63,517 | 7,65,286 | 37,532 | uncapped |
| +300/+700/+1800 wing | stop3x | 103 | 80.6% | 13,83,720 | 13,48,137 | −1,61,641 | 6,26,477 | 26,963 | 1,74,770 |
| +300/+700/+1500 wing | stop2x | 103 | 76.7% | 10,45,280 | 10,08,425 | −87,900 | 3,57,733 | 21,478 | 1,17,649 |
| +300/+800/+1600 wing | PT50+stop3x | 101 | 86.1% | 5,73,359 | 5,17,079 | −1,03,095 | 1,38,486 | 16,050 | 1,16,291 |
| +300/+800/+1600 wing | stop2x | 101 | 73.3% | 8,43,489 | 8,05,919 | −69,221 | 3,12,534 | 16,050 | 1,16,291 |
| Call-OI +650/+1050/+2150 | stop3x | 101 | 79.2% | 8,66,511 | 8,31,599 | −1,39,520 | 3,29,811 | 16,725 | 1,85,270 |

Adjustment rules that failed here: exit-21-DTE lost money on every defined
variant; stop1x collapsed win rate to ~50%; hold-to-expiry carried the
deepest drawdowns. PT50 raised win rate but cut total profit roughly in
half vs stop-only (the known PT50 trap shape) while cutting sequential DD
by ~55–60% — it is a smoothness choice, not a profit choice.

## Verdict
- Safest defined variant: **BUY 1 CE +300 / SELL 4 CE +800 / BUY 3 CE +1600,
  PT50 + 3×-credit stop** — 86.1% win, +₹5,73,359 after full costs
  (slip2 +₹5,17,079), worst −₹1,03,095, sequential DD ₹1,38,486,
  both halves profitable (H1 +₹1,43,128 / H2 +₹4,30,232).
- Most profitable defined variant: +300/+700/+1800 wing, stop3x —
  +₹13,83,720, but avg max loss ₹1,74,770 and DD ₹6,26,477.
- Grid-selected on the same sample = overfitting risk; entry marks are
  ~model, not fills. Needs out-of-sample / live-quote validation before
  any row is built. Stored Managed +300/+700 remains the validated #1.
