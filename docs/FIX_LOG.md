# FIX LOG — NIFTY Strategy Builder

_Last updated: 2026-12-24_

## Cycle 3 — Data states for the three feed-driven views (2026-12-24)

Dashboard, Backtest and Optimizer render from the live NSE option chain and
the historical series, and all three looked finished while those feeds were
still in flight and looked empty when a feed failed. Each now shows what is
actually happening and offers a retry that re-runs the real request.

### Verified

| Bug | Symptom | Root Cause | Fix | Status |
|-----|---------|------------|-----|--------|
| DATA-01 | Dashboard and Optimizer looked complete with a chain request still running | Nothing in either panel knew the chain had not arrived | One shared notice at the top of each panel: spinner, what is loading, the history stage and elapsed seconds | **Verified** |
| DATA-02 | A failed chain request left the panels looking merely empty | `setDataSourceState('failed')` only updated the global status line | Error notice naming the cause (`HTTP 502`, timeout) with a Retry button that re-runs the live fetch | **Verified** |
| DATA-03 | Backtest reported a history failure it never had | The history loader called `ui()` and `populateScenarioExpiries()`, both closure-local to other script blocks; the ReferenceError landed in its catch and stamped `phase='failed'` on a load that had succeeded | Reads the date field from the DOM and reaches the simulator helper through the window it now exports | **Verified** |
| DATA-04 | No distinction between "nothing works" and "usable but modelled" | A single failure path for every degraded feed | Cached chain and model-priced quotes are a quieter degraded notice, not an error | **Verified** |
| DATA-05 | A slow feed would re-announce itself every second | Re-rendering the whole notice on each tick | Only the elapsed counter repaints once the wording settles; errors use `role="alert"` | **Verified** |
| DATA-06 | A history phase string outranked the data actually loaded | `phase === 'failed'` was trusted over the presence of 485 observations | A loaded series counts as usable whatever the phase says | **Verified** |

**Verification (2026-12-24):** all four states rendered and measured in light
and dark at 375, 768 and 1440px with no overflow; a chain that fails then
recovers drives error → loading → hidden in about a second, and the Retry
button issues a fresh `/api/option-chain` request; `npm test` 455/455;
`npm run audit:templates` 23 audited / 0 failed; `npm run audit:live` 213
audited / 0 failed.

### Test flake fixed on the way (TEST-01)

`adjust8` and `adjust9` failed between 09:15 and 15:30 IST on any weekday, on
`main` as well as on this branch. Both assert that a stale chain is never
labelled `live`, but the fake chain stamps itself with the current IST clock,
so during market hours the quote really is live and `live` was the correct
answer to a question the test assumed had one answer. The tests now pin the
chain to a finished session (`18-Dec-2026 15:30:00` and `04-Dec-2026
15:30:00`) before asserting, so the provenance assertion means the same thing
at any hour. No product code changed: the app was labelling correctly.

## Cycle 2 — Layout sweep (2026-12-24)

Measured the running app at 1440, 1366, 1280, 1180, 1027 and 900px: element
rects for floating controls, cell `scrollWidth` vs `clientWidth` for every
table cell, and control fit against each field's own minimum. Six defects
found this way, all fixed and re-measured after the fix.

### Verified

| Bug | Symptom | Root Cause | Fix | Status |
|-----|---------|------------|-----|--------|
| LAYOUT-01 | Positions table drew LTP as `~158…` | LTP column 8% of the 660px table floor = 53px for a 57px value | Column budget rebalanced to 11/8/8/12/13/12/11/10/11/4 (still 100%) | **Verified** |
| LAYOUT-02 | Qty input clipped mid-field | 6% column too narrow for the 44px minimum on its input | Qty column raised to 8% (52.8px >= 44px + cell padding) | **Verified** |
| LAYOUT-03 | Entry `~` source marker printed on its own line above the field | 8px marker plus 64px field did not fit the 11% column, so the cell wrapped | Cell is nowrap; field sized to the space left after the marker | **Verified** |
| LAYOUT-04 | Help and Top buttons overlapped each other and the rail toggle | Injected rail stylesheet pinned them at 14px/22px and 14px/84px | 12px right inset, Help 64px and Top 120px from the bottom, one column | **Verified** |
| LAYOUT-05 | Breakeven chart label struck through by the marker it labels | Label was centred on its own dashed marker | Label drawn beside the marker, flipping side near the right edge | **Verified** |
| LAYOUT-06 | Payoff annotation cut by a marker line | Annotation sits inside the plot, where marker lines run full height | Light halo behind the annotation text | **Verified** |

**Verification (2026-12-24):** zero overflowing cells and no overlapping
floating controls at all six widths; `npm test` 454/454;
`npm run audit:templates` 23 audited / 0 failed; `npm run audit:live`
213 audited / 0 failed.

## Cycle 1 — Continuous Audit (2026-11-21)

### Fixed

| Bug | Symptom | Root Cause | Fix | Status |
|-----|---------|------------|-----|--------|
| BUG-004 | No data source health indicator | No UI affordance for NSE outage vs app failure | Added `#dataSourceStatus` badge + status machine | **Fixed** |
| BUG-005 | Infinite loading state | 15s fetch timeout, no abort | Reduced to 10s; AbortController wired | **Fixed** |
| BUG-011 | No skeleton loaders | Text-only loading; layout shift | Added shimmer skeletons + `toggleSkeletons()` | **Fixed** |
| BUG-012 | Excessive emoji usage | Emojis as primary icons | Replaced with text/bullets | **Fixed** |
| BUG-013 | Important KPIs lack emphasis | Margin Required not surfaced | Added KPI card; computed from maxLoss × lotSize | **Fixed** |
| BUG-014 | Missing last updated timestamp | No IST freshness marker | Added `formatISTDateTime()` | **Fixed** |
| BUG-015 | Disclaimer placement | Only in footer | Added inline disclaimer | **Fixed** |
| BUG-016 | Leaked internal dev text | Debug strings in UI | Removed 3 occurrences | **Fixed** |
| BUG-018 | Invalid placeholder values | `placeholder="required"`, `[SSN Redacted]` | Fixed to `0.00`; removed redacted | **Fixed** |
| BUG-020 | Margin shows '--' | `maxLoss > 0` rejected negative maxLoss | Use `Math.abs(maxLoss) × lotSize` | **Fixed** |
| BUG-021 | Target outcome shows '--' | Inconsistent null handling in scenario path | Added explicit leg/entry checks; actionable messages | **Fixed** |
| BUG-022 | Greeks exposure empty | Required `hasEntryPrice` (entry price not needed) | Compute Greeks from spot/strike/IV directly | **Fixed** |

### Verified

| Bug | Symptom | Root Cause | Fix | Status |
|-----|---------|------------|-----|--------|
| BUG-001 | Chain not loading | NSE domain migration | `NSE_BASE = nseindia.in` | **Verified** |
| BUG-002 | Market widgets empty | Timeout/dedup | TTL cache + badge | **Verified** |
| BUG-003 | Analytics not calculated | renderAll not wired / entry price null | renderAll + createLeg locking | **Verified** |

### In Progress

| Bug | Symptom | Root Cause | Fix | Status |
|-----|---------|------------|-----|--------|
| BUG-017 | Conflicting market states | Two state machines | Unified `dataSourceState` | **In Progress** |
| BUG-007 | Dashboard overload | 40+ cards flat | Group quick-launch | **In Progress** |
| BUG-008 | Mobile experience | No real-device QA | Lighthouse audit | **In Progress** |
| BUG-009 | Progressive disclosure | Advanced visible by default | Default ordering | **In Progress** |
| BUG-023 | Positions empty state | `paperLegsBody` empty when no active trade | Missing CTA/UX | **Open** |

---

## Cycle 2 — Runtime Verification (2026-11-21/22)

Verified by loading the app in headless Chromium against live NSE data and exercising every tab, feature card and analytics tool. **43/43 browser checks pass, 0 uncaught/console errors, 26/26 unit tests pass.**

Verification harness (temp, not committed):
- `verify_scripts.js` — parses every inline `<script>` block with `vm.Script`.
- `pw_verify.js` — core runtime checks (globals, cards, margin, scenario, Greeks).
- `pw_sweep.js` — full 43-check feature sweep with screenshots.

| Bug | Symptom | Root Cause | Fix | Status |
|-----|---------|------------|-----|--------|
| BUG-024 | Whole app dead; all values `--` | Duplicate `const hp`/`const hc` across switch cases → fatal SyntaxError | Rename + brace cases | **Fixed** |
| BUG-025 | Last script unparsed | Missing `</script>` on final inline block | Added closing tag (4/4 balanced) | **Fixed** |
| BUG-026 | Chain never loads | `statusEl` referenced but undeclared in `fetchChain` | Declare local `statusEl`; remove dup/debug logs | **Fixed** |
| BUG-027 | Cards/bot buttons throw | IIFE functions not global for inline handlers; `closePaperTrade` undefined | Define `closePaperTrade`; window bridge for 4 fns | **Fixed** |
| BUG-028 | Backtest tab blank | No `#viewBacktest`; all panes hidden | Route to `#section-backtest` | **Fixed** |
| BUG-029 | `charAt` of undefined | Chart `.tab[data-chart]` hit nav handler | Early-return when no `data-tab` | **Fixed** |
| BUG-030 | Skew/Surface/Futures `--`; `forEach` crash | Read non-existent `chain.chain` | `getLegacyChainRows()` from `records.data` | **Fixed** |
| BUG-031 | Surface stats vanish | `#surfaceInfo.innerHTML` destroyed span ids | Preserve span ids; populate Term Structure | **Fixed** |
| BUG-032 | Apply Legs `Unexpected end of input` | JSON quotes truncated `onclick` attribute | `data-legs` (entity-escaped) + dataset call | **Fixed** |
| BUG-033 | Margin inflated ~65× | `maxLoss` already ×lotSize; ×lotSize again | `margin = abs(maxLoss)` | **Fixed** |

### Verified working (live NSE, spot ≈ 25,800)
Live chain (CONNECTED) · strategy load (12 legs) · Payoff/Chain/Table/Greeks tabs · Backtest tab routing · metrics · scenario P&L · option chain (13 rows) · payoff table (33 rows) · Greeks NET row · Vol Skew · Vol Surface (+7 term rows) · Simulator payoff + intraday play · Trade Finder (10) · Futures + heatmap · Position sizing · ATM-from-futures · HMM regime · Risk-of-ruin/Monte Carlo · Permutation test · AI bots · OI/PCR/MaxPain · bot suggestion→apply (12→14 legs) · paper start/roll/close · 4 chart tabs · hover HUD · Monte Carlo distribution · Backtest (13 expiries × 44 strategies = 572 trades) · broker config toggle · all 8 quick-launch cards.

---

## Historical Fixes (from previous sessions)

| Commit | Bug | Area | Status |
|--------|-----|------|--------|
| `6503110` | Backtest single-strategy selector | Backtester | Deployed |
| `d691cc9` | NSE_BASE + health/chain endpoints | Data layer | Deployed |
| `d6edeea` | Enhanced simulator payoff graph | Charts | Deployed |
| `97f20c3` | Multi-bot suggestions | AI engine | Deployed |

---

## Test Results

- `payoff-math.test.js`: 21/21 pass (payoff, pricing, breakevens, POP, stats)
- Full `npm test`: 26/26 pass (incl. `Nifty_Option_Chain_Server.test.js`)

**2026-11-21 session:** 26/26 pass.

---

## Pending Verification

- [ ] BUG-017 runtime: badge + status line + chip converge
- [ ] BUG-007 grouping done
- [ ] BUG-008 mobile audit complete
- [ ] BUG-009 progressive disclosure default
- [ ] BUG-023 positions empty state UX
- [ ] EPIC complete (all widgets, chain ≥99%, analytics, loading, mobile, P1/P2/P3 pass)
