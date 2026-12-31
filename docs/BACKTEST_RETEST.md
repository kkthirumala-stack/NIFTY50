# Backtest re-test, 31 December 2026

> **Read first.** Most weekly contracts are not listed 45 days before expiry, so
> many of these trades could not have been placed. Results on real prices and
> real contracts are in [REAL_PRICE_RESEARCH.md](REAL_PRICE_RESEARCH.md). The
> strategy cards show those; the totals below are kept only so that Run ALL can
> check itself.

Every strategy was replayed on daily NSE data to 31-Dec-2026 with its own rules
applied, by the site's engine and by a separate Python engine that shares no
code with it. The two agree on trade counts and win rates, and on totals to
within ₹250.

| Strategy                                               | Old saved total | Re-tested total | Win rate | Trades | Worst trade | Max drawdown |
| ------------------------------------------------------ | --------------- | --------------- | -------- | ------ | ----------- | ------------ |
| Long Range 1:4 Call Ratio Spread                       | ₹9,63,327       | ₹1,30,781       | 82.7%    | 98     | -₹4,30,758  | ₹20,05,708   |
| Profit Breakout 0.20 Sell + 2× 0.10 Hedge              | ₹4,67,387       | ₹1,06,289       | 41.8%    | 98     | -₹33,353    | ₹2,77,029    |
| Smooth Profile 1:4 Call Ratio Spread + CE Wing (+1500) | ₹8,21,854       | ₹2,13,367       | 82.7%    | 98     | -₹3,17,391  | ₹15,27,687   |
| Managed 1:4 Call Ratio Spread (3× Stop)                | ₹13,83,739      | ₹12,89,131      | 74.5%    | 98     | -₹1,47,489  | ₹5,85,452    |
| Managed 1:4 Call Ratio Spread (3× Stop + Put Spread)   | ₹13,36,953      | ₹12,50,174      | 65.3%    | 98     | -₹1,82,494  | ₹5,94,187    |
| Managed 1:4 Call Ratio +300/+700 (3× Stop)             | ₹17,10,008      | ₹14,88,971      | 80.6%    | 98     | -₹2,15,794  | ₹7,31,110    |
| Canvas A9: 1:4 + Loss Defense A (LDA)                  | ₹9,92,646       | ₹2,78,633       | 69.4%    | 98     | -₹4,09,653  | ₹19,12,770   |
| Canvas A11: 1:4 + Profit Boost (split-IV)              | ₹11,56,289      | ₹3,04,611       | 79.6%    | 98     | -₹4,42,272  | ₹20,21,785   |
| Canvas A1: Regime-Gated EM 1:4 Ratio                   | ₹6,32,605       | ₹7,00,832       | 96.7%    | 30     | -₹37,277    | ₹37,277      |
| Call-OI BE 1:4 + Wing Defined (3× Stop)                | ₹6,19,544       | ₹6,88,223       | 76.5%    | 98     | -₹1,34,883  | ₹3,03,165    |

## What changed

- The old figures stopped before the December 2026 losses.
- Run ALL ignored the stop, put-spread, Profit Boost and split-IV rules, so five
  rows showed the same result. Each row now runs its own rules.
- Legs that expire worthless on a holiday expiry were charged closing costs.
- The Profit Breakout Hedge figure could not be reproduced at any of the five end dates tried.

## Settings

45-day entry, one trade per weekly expiry, lot 75 for expiries to 30-Dec-2025
then 65, slippage 1 point per side, ₹20 per order, all statutory charges, no
income tax. Held-to-expiry rows use real option closes at entry where the
history has them (about one trade in seven); everything else is Black-Scholes at
the day's observed volatility. Stops are checked on daily closes only.

## Limits

- Daily data for 21-24 December 2026 is missing. The 22-Dec expiry therefore
  settles at the 18-Dec close, and stops could not fire on those days. This
  affects the last two of the 98 trades.
- Trades overlap (about seven open at once), so 98 trades are far fewer
  independent results.
- The +300/+700 and Call-OI rows were chosen as the best of many variants on
  this same data. Expect less from them in future.
- Canvas A1 has 30 trades.

## Repeat it

```
python3 scripts/validate_backtests.py
```

`backtest-saved.test.js` fails if a card stops matching this replay.
