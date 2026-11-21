# Option Trading System

## Recommended Core Strategy

For many beginner-to-intermediate traders, a sensible starting point is a defined-risk vertical spread strategy, especially:

- Bull Call Spread (debit spread)
- Bear Put Spread (debit spread)
- Bull Put Spread (credit spread)
- Bear Call Spread (credit spread)

These are reasonable for most retail traders because they:

- define maximum loss upfront at expiration
- limit emotional decision-making
- require less capital than naked short options
- have simpler payoff profiles than multi-leg structures, which makes them easier to track and review

Note: "defined risk" describes the payoff at expiration. Execution risks (slippage, assignment, early exercise, liquidity) still apply.

## Recommended Build Strategy

Use a two-layer system:

### Layer 1: Core Setup
Trade only defined-risk spreads, matched to the market view:

- Bull Call Spread: moderately bullish — needs an upward move to profit (debit paid)
- Bear Put Spread: moderately bearish — needs a downward move to profit (debit paid)
- Bull Put Spread: neutral to mildly bullish — profits from stall or rise (credit collected)
- Bear Call Spread: neutral to mildly bearish — profits from stall or decline (credit collected)

Supportive market environment (evaluate, do not treat as a rule):

- sideways or modest trend, with no strong conflicting signal
- away from major earnings or known volatility shocks unless the risk is understood
- expiration selected to match the thesis: ~30-60 DTE is a common example for credit spreads, but shorter or longer can be right depending on underlying, costs, and liquidity
- moderate implied volatility — neither unusually cheap nor a volatility spike

Debit spreads need a directional move; credit spreads need the underlying to stay on the right side of the short strike. Neither is "better for range-bound markets" — they answer different questions.

### Layer 2: Advanced Setup (Only After You Have Consistency)
After you have demonstrated consistency over a meaningful sample (for example 50-100 fully reviewed trades) and understand your edge and costs, consider adding:

- Iron Condors
- Calendar Spreads
- Diagonal Spreads
- Short premium strategies with strict risk rules

Do not start here. Most traders fail because they advance too early. Note that the trade count is a milestone, not proof of skill — winning record, risk discipline, and a reliable review process are what matter.

## Risk Rules

- Risk no more than 0.5% to 1% of total account per trade
- Keep no more than 3 to 5 active positions at one time
- Never open a trade without a clear exit plan
- Avoid trading around expected news events unless you understand the risk
- Do not widen losses; close early if the thesis breaks

## Entry Rules

Choose trades only when:

- directional bias is clear
- support/resistance or trend structure is favorable
- premium is not too expensive
- the spread has a realistic reward-to-risk ratio

A simple example:

- Bull Put Spread: sell a put spread in a range or mild uptrend
- Bear Call Spread: sell a call spread in a range or mild downtrend

These are good starter trades because they can collect time decay while keeping the payoff risk defined. Before relying on them, confirm liquidity (bid-ask width), commission and slippage costs, and the plan for handling early assignment or expiration.

## Exit Rules

Before entering, define:

- maximum loss tolerance
- target profit level
- stop-loss or adjustment rule

Example thresholds (illustrative only — calibrate to your own tested edge, costs, and volatility regime):

- Target: 25% to 40% of max profit, measured as the change in position P/L from entry (premium received minus current mark, or move in spread value for debit spreads)
- Stop: 50% to 70% of the maximum loss the position can incur beyond entry, or exit if the reason for the trade no longer holds
- If the trade moves against you quickly, reduce or exit early rather than adding size

Be explicit in your journal which basis you use for "max profit" and "max loss" (per-share, per-contract, or whole-position currency) so results across trades are comparable.

## Execution Risks to Understand

- **Liquidity and bid-ask spread:** wide spreads can erase the modeled edge; prefer strikes with real volume and open interest and use limit orders.
- **Commissions and slippage:** account for round-trip costs per leg before sizing a trade.
- **Assignment and early exercise:** short legs, especially American-style options, can be exercised before expiration, creating stock positions or margin calls if unhandled.
- **Expiration handling:** define in advance what you will do if the position is near the money at expiration — close, roll, or accept assignment.
- **Defined risk vs. defined outcome:** maximum loss is defined at expiration but the intraday mark can move before then, which is a real stress event even if the final loss is bounded.

## Greeks to Learn First

Focus on these before trying advanced trades:

- Delta: directional sensitivity
- Theta: time decay
- Vega: volatility sensitivity
- Gamma: acceleration of delta changes

Do not memorize them without understanding how they change a trade.

## Best Mental Model

Think in terms of:

- probability of success
- defined risk
- consistency
- position sizing
- rules over emotion

The best system is not the most complex one. It is the one you can repeat without panic.

## Simple Trading Framework

### Step 1: Define Market Context
Ask:

- Is the market trending, ranging, or choppy?
- Is volatility high or low?
- Is the trade near earnings or a major event?

### Step 2: Pick the Trade
Use:

- Bull Put Spread in range or mild bullish trend
- Bear Call Spread in range or mild bearish trend
- Bull Call Spread in directional bullish breakout
- Bear Put Spread in directional bearish breakdown

### Step 3: Size the Position
Risk only a small fraction of the account and keep position count low.

### Step 4: Manage the Trade
Check the trade daily or at least every few sessions. Do not ignore it.

### Step 5: Review After Every Trade
Maintain a journal with:

- setup
- reason for entry
- expected move
- result
- lesson learned

## What Not to Build Around

Avoid these as your primary system:

- Naked calls and puts
- Extremely short-dated options
- Complex multi-leg trades without clear risk mapping
- Trading every setup seen on social media
- Strategy hopping without a review process

## Final Recommendation

If you want a practical structure to build around, consider:

- Bull Put Spread for neutral-to-mildly-bullish markets
- Bear Call Spread for neutral-to-mildly-bearish markets

Then add:

- Bull Call Spread and Bear Put Spread for stronger directional setups

This sequence is a common beginner-to-intermediate foundation because it creates a repeatable, low-drama process that scales with discipline — not because it guarantees profit. Whether a spread is the right choice depends on your tested edge, underlying volatility, and freedom from unmanaged execution risk.

## 30-Day Learning Plan

This plan is a study schedule, not a readiness test. Each week should end with a review of what you did and did not understand.

### Week 1
- Learn option basics
- Understand calls, puts, premium, intrinsic value, time value
- Learn how spreads reduce risk

### Week 2
- Practice vertical spreads on paper or in a simulator
- Review profit/loss diagrams, including how Greek exposures change through the trade
- Study delta and theta; then add vega and gamma

### Week 3
- Trade small sizes with strict rules (or continue in the simulator if unclear)
- Track every attempt, including paper trades
- Review winners and losers separately, comparing actual outcome to the plan

### Week 4
- Add explicit risk management and trade journaling
- Focus on consistency of process (entry criteria, sizing, exits), not just P/L
- Only consider more advanced strategies once the core process is genuinely repeatable

## Bottom Line

The right options strategy to build around is not the flashiest one. It is the one you can under­stand, size responsibly, and repeat under pressure — with defined risk, tested edge, and consistent process.

For many traders, a reasonable starting point is vertical spreads with a structured plan around them, provided execution risks (liquidity, slippage, assignment, expiration handling) are understood and managed.
