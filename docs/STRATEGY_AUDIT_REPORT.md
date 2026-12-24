# NIFTY50 strategy audit — 24 December 2026

## Scope and branch

- Repository: `kkthirumala-stack/NIFTY50`
- Base: `main`
- Working branch: `codex/strategy-audit-hardening`
- This is a source review and targeted hardening pass, not a claim that the full application has been executed or certified.

## Changes in this branch

### 1. Python position sizing hardening

Updated `nifty_quant/risk/sizing.py`:

- Validates market and sizing inputs before calculations.
- Blocks sizing when `position.max_loss` is missing, non-finite, zero, or negative rather than substituting an arbitrary fixed loss estimate.
- Applies the portfolio margin ceiling after the strategy's requested size is calculated.
- Does not force a minimum lot when the minimum lot is unaffordable under the margin cap.
- Recomputes margin, margin percentage, risk amount, and risk percentage from the final permitted lot count.
- Adds warnings when Kelly sizing uses fallback assumptions because the trade history is too small.

Added `nifty_quant/test_sizing_safety.py` with regression coverage for margin reductions, unaffordable minimum lots, invalid/unbounded max loss, and invalid correlation multipliers.

Run with:

```powershell
python -m unittest nifty_quant.test_sizing_safety
```

### 2. Runtime strategy catalogue and template audit hardening

The main builder and ratio builder now expose read-only runtime catalogues to CI. The new `scripts/audit-live-templates.js` opens `/classic` and `/ratio` in Playwright and extracts the actual UI strategy definitions. It audits the main builder's runtime entries plus all 192 ratio-builder combinations across FRONT/BACK, four breakeven modes, wing on/off, and 30D/45D horizons. Multi-expiry and conditional builders are reported separately for scenario-specific verification; the old 23-row JSON snapshot is retained as an additional regression source.

The audit distinguishes malformed or undisclosed unlimited call-side loss (failure) from an explicitly disclosed unlimited-risk strategy (risk review). It uses each generated strategy's own spot, DTE, IV, and lot size. It also treats short-put losses as bounded at spot zero, rather than incorrectly calling them mathematically unlimited. A conservative unlimited-risk label remains a review item when a static same-expiry payoff is bounded, because operational hedge-roll risk may be path-dependent. The checked-in snapshot now explicitly discloses the five legacy structures with unlimited-loss tails.

Updated `scripts/audit-templates.js`:



Updated `scripts/audit-templates.js`:

- Validates template input and each leg's action, option type, strike offset, and positive quantity.
- Fails incomplete or unpriceable templates instead of silently producing partial results.
- Calls the shared strategy validator and payoff statistics.
- Independently checks the payoff tails against the shared engine's unlimited-profit/unlimited-loss flags.
- Prints risk score, warnings count, breakevens, max profit/loss, and explicit pass/fail status.
- Supports controlled audit assumptions through `NIFTY_AUDIT_SPOT`, `NIFTY_AUDIT_LOT_SIZE`, `NIFTY_AUDIT_DAYS`, and `NIFTY_AUDIT_IV`.

Added `scripts/audit-templates.test.js` for defined-risk spreads, short puts, naked short calls, explicit and conservative unlimited-risk labels, per-strategy market assumptions, dynamic builders, and malformed/empty templates. Added a browser regression asserting the ratio builder marks short-put ratios as bounded while retaining unlimited risk for uncovered short calls. Added it to `npm test`. CI now runs both snapshot and live-catalogue audits.

## Important limitations found during review

1. **Static and dynamic strategies need different verification.** CI now extracts the actual static strategy arrays from the main browser UI. Dynamic builders without fixed legs are counted as `DYNAMIC REVIEW`; they still need scenario-specific tests that generate real legs and run the payoff engine.
2. **Template entry prices are theoretical.** The audit uses Black–Scholes estimates at a controlled spot, IV, and DTE. It is a structural/payoff consistency check, not an executable quote, slippage, or fill validation.
3. **The Python margin calculator is an approximation.** It is not a live NSE/clearing-corporation SPAN calculator and should not be presented as an exchange margin guarantee.
4. **Backtest inputs need provenance.** The reviewed engine maps VIX to ATM IV as an approximation in its market snapshot. Actual option-contract closes, model-priced marks, and synthetic Monte Carlo paths must remain visibly distinct in results.
5. **The main browser builder is a very large single HTML application.** Splitting it into testable modules is a larger architectural task and was not attempted in this targeted pass.
6. **Production runtime verification remains outstanding.** GitHub Actions is the execution environment for this review. The earlier revision passed all 452 Node tests and Python sizing checks; mobile verification then caught a 320px overflow in the ratio page. A min-width fix and more detailed overflow diagnostics have been added; the latest CI run must confirm the fix and complete the snapshot/live-catalogue audits.

### 3. Python backtest transaction-cost correction

Updated `nifty_quant/backtest/engine.py`:

- Computes buy-side and sell-side turnover separately across both entry and exit fills.
- Applies STT to sell-side premium turnover, stamp duty to buy-side turnover, and exchange/SEBI/slippage charges to total turnover.
- Keeps brokerage at two orders per leg (entry + exit) and GST on brokerage plus exchange charges.
- Honors the existing `include_costs` and `include_slippage` backtest switches instead of charging fees unconditionally.
- Rejects invalid lot sizes, quantities, and non-finite/negative option prices rather than returning misleading costs.

Added `nifty_quant/test_backtest_costs.py` with hand-calculated multi-leg entry/exit tests, including long/short side reversals, invalid price/lot-size cases, and the backtest cost toggles. The Python CI job runs this alongside the position-sizing safety tests.

This corrects fee arithmetic under the repository's configured rates; it does not independently validate those configured rates against every historical exchange tariff or account/broker schedule.

### 4. Webpage and deployment improvements

- Added explicit unlimited-loss warning chips to the main strategy list.
- Applied consistent keyboard focus, reduced-motion, touch-target, and small-screen overflow improvements to the main builder, ratio builder, ladder simulator, portfolio page, V2 redirect page, backtest simulator, and Gemini review page.
- Extended browser smoke coverage to the Gemini review route and 320px/390px viewport checks.
- Updated `render.yaml` to target `main` and use Render's `checksPass` auto-deploy mode. Render should deploy only after GitHub CI checks pass, assuming the existing Render service is linked to this repository/branch and the Blueprint is synced.

### 5. Builder workflow and model-only reliability

- Removed the blanket option-chain requirement from ordinary static strategy loading. When NSE strike rows are unavailable but a valid spot is present, the builder can construct the strategy on its 50-point strike grid using clearly labelled Black–Scholes estimates. OI-, max-pain-, IV-rank-, and regime-dependent templates remain gated by their required market inputs.
- Moved the payoff pane into the right-hand workspace column and aligned it with the left Positions panel. The strategy picker is constrained to a scrollable panel so it cannot push the trade workspace far below the fold; narrow layouts stack the panels.
- Split daily spot/IV history readiness from the optional option-contract quote-history enhancement. A model-priced backtest can proceed from the daily CSV without waiting for the large option-history parse, and late quote data is prevented from changing the selected daily backtest universe after the user chooses to skip it.
- Added a Playwright workflow test that exercises all 17 offline-loadable static strategies in the 21-entry runtime catalogue, checks positions/payoff/advisor/roll-comparator/KPI refresh, validates the desktop left/right layout, runs the legs optimizer, round-trips a saved strategy, and runs an expiry backtest using daily history with model-priced marks. The remaining four catalogue entries require market context and are intentionally not asserted as offline-loadable.

## Recommended next engineering pass

1. Add scenario-based runtime-generated-leg tests for every dynamic builder kind (event, IV-rank, OI-anchored, and any future generator).
2. Add property-based payoff tests across random multi-leg combinations, including futures, calendars, ratios, and mixed expiries.
3. Add expiry-aware lot-size and contract-master tests; do not assume a single hard-coded lot size for all historical contracts.
4. Expand backtest tests for quote coverage, stale/missing prices, partial exits, roll execution costs, holiday gaps, and out-of-sample periods.
5. Split the UI into modules only with parity tests to prevent regressions during refactoring.

## Verification status

- Source changes committed to the working branch: yes.
- Automated tests added: yes.
- Latest GitHub Actions run: 454/454 Node tests passed; all 10 Python sizing/backtest-cost tests passed.
- Desktop and mobile browser smoke tests passed across all served routes, including 320px and 390px widths.
- Snapshot audit passed. Live runtime audit passed 213 definitions (21 main-builder entries plus 192 ratio-builder combinations): 35 explicit risk reviews, 9 dynamic/multi-expiry reviews, and 0 hard failures.
- The short-put risk regression confirms put losses are bounded at zero spot; uncovered short-call losses remain classified as unlimited.
- Static strategy structures pass the payoff/validation checks under controlled model assumptions. Dynamic and multi-expiry structures are explicitly reported for separate scenario verification, not claimed fully certified.
- `main` branch: one helper-only commit (`ee48430`) was created directly by GitHub's file-creation operation; it adds an unused audit script and does not alter application behavior. The working branch now includes that commit and carries the updated version. No production deployment has been verified.
