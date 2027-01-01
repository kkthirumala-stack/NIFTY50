# Real-price research, 31 December 2026

Official NSE daily closes, Jan 2024 to 3 Dec 2026, one lot of 65, all charges,
1 point slippage per side. Rules were chosen on expiries before July 2025 and
judged on later ones. Repeat with `python3 scripts/research_real_prices.py`.

## Findings

1. **The 45-day weekly backtest is mostly untradeable.** Only 34 of 147 expiries
   had a contract trading 45 days before. On the monthly contracts that did,
   the best current strategy (+300/+700, 3× stop) made ₹3.84 lakh over 33
   trades, t-score 1.07. Every strategy lost money before July 2025 except
   Canvas A1, which only traded five times in all. The strategy cards show these
   results, and Deploy says Yes only with 30+ trades and a t-score of 2.
   None qualifies.
2. **Adjustments did not rescue the 1:4 ratio.** Stops at 1, 2, 3 and 5× the
   credit, profit targets, early exits, rolling the shorts, halving them, buying
   futures or a wing on a touch, and added put spreads were tested. Rolling up
   and adding put spreads made the later period worse (−₹6.6 and −₹7.3 lakh).
   A 3× stop was the only one of the simple loss stops with a useful result in
   both periods, and it was not strong (t 0.62 and 1.41).
3. **When you enter matters more than how you adjust.** The +300/+700 ratio at 28
   days made money after calm markets (20-day volatility at or under 13%) and
   lost it after rough ones, in both periods.
4. **No weekly trade showed a dependable edge.** 3,268 combinations; t-scores in
   the two periods correlated 0.12.

## How the calm-market rule was tested

| Check on the uncapped version              | Result                          |
| ------------------------------------------ | ------------------------------- |
| Volatility limits from 11% to 15%          | Profitable overall at each      |
| Slippage at 2 and 4 points                 | ₹10.3 and ₹9.5 lakh, from ₹10.6 |
| Calendar of calm days shifted through time | No shift did as well            |

For the capped version (three +1500 calls added): ₹6.68 lakh, 95 trades, t 3.32;
₹2.07, ₹3.09 and ₹1.52 lakh in 2024, 2025 and 2026.

## Reasons for doubt

- Trades overlap by up to four weeks, which inflates the t-scores. Split into
  four monthly sequences the capped totals are ₹2.33, ₹0.76, ₹2.90 and ₹0.69
  lakh; two of the four have t-scores near 0.6.
- The rule was found among 600 variants, on under three years of data.
- Limits just above 13% let in the ₹3.5 lakh loss of the uncapped version, so the
  exact limit is partly luck.
- Closing prices are not fills, and margin is not included.
- The wide searches (600 and 3,268 variants) were exploratory; the script
  repeats the main tables, not every variant.

Use it for paper trading first. Nothing here predicts the market.

## Breakeven rule (31 December 2026)

One 1:4 call ratio a week (+300/+700, monthly expiry nearest 45 days). Enter only
when breakeven is 3.5% to 5% above spot; on the first close at or above it, buy
back three of the four sold calls.

| Version                          | Trades | Won   | Total      | Worst trade | Worst expiry | t by expiry |
| -------------------------------- | ------ | ----- | ---------- | ----------- | ------------ | ----------- |
| Calmer (+300/+700, sell 3) | 132 | 84.1% | ₹13,39,310 | −₹79,103 | −₹1,39,201 | 3.66 |
| Standard (+300/+700, sell 4) | 129 | 81.4% | ₹21,09,101 | −₹95,873 | −₹2,13,697 | 3.4 |
| More premium (+400/+800, sell 5) | 133 | 84.2% | ₹25,72,215 | −₹1,41,183 | −₹2,86,204 | 3.37 |
| Standard, over 5% away | 11 | 27.3% | −₹2,37,762 | −₹1,02,299 | −₹1,78,807 | −1.01 |
| Standard, never adjusted | 129 | 87.6% | ₹12,30,938 | −₹3,95,214 | −₹13,47,619 | 0.75 |

- Adjusting one day late cut the unfiltered total from ₹18.7 to ₹15.2 lakh
  (closing everything). The rule needs same-day action.
- Strikes, limit and adjustment were all picked on these trades. 23 of the 129
  were adjusted, and most of the benefit came from two rallies.
- Trades overlap, up to nine at once, so t-scores count expiries, not trades.
- `scripts/validate-breakeven-rule.js` is a second engine that shares no code with the
  study. It agrees to the rupee, and found that the study had charged expiry costs on
  calls already bought back; the figures above include that fix.
- The position finder offers 30 of 84 shapes: 100+ trades, t of 2 or more, and a profit
  both before and after July 2025.
