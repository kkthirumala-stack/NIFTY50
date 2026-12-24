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

### 2. Strategy-template audit hardening

Updated `scripts/audit-templates.js`:

- Validates template input and each leg's action, option type, strike offset, and positive quantity.
- Fails incomplete or unpriceable templates instead of silently producing partial results.
- Calls the shared strategy validator and payoff statistics.
- Independently checks the payoff tails against the shared engine's unlimited-profit/unlimited-loss flags.
- Prints risk score, warnings count, breakevens, max profit/loss, and explicit pass/fail status.
- Supports controlled audit assumptions through `NIFTY_AUDIT_SPOT`, `NIFTY_AUDIT_LOT_SIZE`, `NIFTY_AUDIT_DAYS`, and `NIFTY_AUDIT_IV`.

Added `scripts/audit-templates.test.js` for a defined-risk spread, a naked short call, and malformed/empty templates. Added it to `npm test`.

## Important limitations found during review

1. **The checked-in template snapshot is not the live strategy catalogue.** The audit script reads `scripts/templates-snapshot.json`. It does not yet discover every strategy registered dynamically in the browser application. Passing this audit must not be interpreted as every UI strategy having been checked.
2. **Template entry prices are theoretical.** The audit uses Black–Scholes estimates at a controlled spot, IV, and DTE. It is a structural/payoff consistency check, not an executable quote, slippage, or fill validation.
3. **The Python margin calculator is an approximation.** It is not a live NSE/clearing-corporation SPAN calculator and should not be presented as an exchange margin guarantee.
4. **Backtest inputs need provenance.** The reviewed engine maps VIX to ATM IV as an approximation in its market snapshot. Actual option-contract closes, model-priced marks, and synthetic Monte Carlo paths must remain visibly distinct in results.
5. **The main browser builder is a very large single HTML application.** Splitting it into testable modules is a larger architectural task and was not attempted in this targeted pass.
6. **Runtime verification is outstanding.** The GitHub connector can read and commit source files, but it does not provide a local Node/Python runtime here. The full `npm test`, `npm run test:local`, browser/mobile checks, and Python regression test have not been run in this environment.

## Recommended next engineering pass

1. Export the actual runtime strategy registry to a machine-readable catalogue and audit every strategy from that source.
2. Add property-based payoff tests across random multi-leg combinations, including futures, calendars, ratios, and mixed expiries.
3. Add expiry-aware lot-size and contract-master tests; do not assume a single hard-coded lot size for all historical contracts.
4. Add backtest tests for quote coverage, stale/missing prices, fees, slippage, holiday gaps, and out-of-sample periods.
5. Add CI that installs dependencies and runs Node tests, Python safety tests, template audits, and browser smoke tests on each pull request.
6. Split the UI into modules only with parity tests to prevent regressions during refactoring.
7. Keep the CI Python dependency set aligned with package-level imports; the initial workflow attempt exposed the package's `requests` import and the workflow now installs `requests`, `scipy`, and `tqdm` in addition to NumPy/Pandas.

## Verification status

- Source changes committed to the working branch: yes.
- Automated tests added: yes.
- Tests executed in a local runtime during this review: no.
- Full strategy catalogue verified: no; the current audit source is a checked-in snapshot.
- Production deployment or `main` branch changed: no.
