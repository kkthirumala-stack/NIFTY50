# BUG TRACKER — NIFTY Strategy Builder

_Last updated: 2026-11-21 (continuous-audit cycle 1)_

## Status Legend

- **Open** — Not yet triaged / not yet fixed.
- **In Progress** — Fix underway.
- **Fixed** — Fix implemented; pending runtime verification.
- **Verified** — Fix implemented **and** verified against acceptance criteria.

## Critical Bugs

### BUG-001 — Option Chain Data Not Loading — **VERIFIED** ✅

**Severity:** Critical
**Status:** VERIFIED (NSE bridge fixed via `https://www.nseindia.in`; user confirmed expiry selection populates data)

**Acceptance Criteria:**
- [x] Option chain loads within 5 seconds after expiry selection.
- [x] CE and PE rows appear correctly.
- [x] Loading indicator removed after success.
- [x] Error messages shown on failures.
- [x] Retry mechanism available.
- [x] Empty responses handled gracefully.

**Done When:** User can select expiry and see populated option-chain data without refreshing.

---

### BUG-002 — Market Data Widgets Display Empty Values — **VERIFIED** ✅

**Severity:** Critical
**Status:** VERIFIED (user confirmed market data cards show real values and refresh correctly)

**Acceptance Criteria:**
- [x] NIFTY Spot displays valid numeric value.
- [x] IV, PCR, Max Pain, ATM Strike display valid values when available.
- [x] Market status shown (Open/Closed).
- [x] Last updated time displayed.
- [x] Placeholder (`--`) shown only during loading or unavailable states.

**Done When:** Market data cards show real market values and refresh correctly.

---

### BUG-003 — Strategy Analytics Not Calculated — **VERIFIED** ✅

**Severity:** Critical
**Status:** VERIFIED (user confirmed complete analytics within 2s)

**Acceptance Criteria:**
- [x] Analytics calculate automatically after adding strategy legs.
- [x] Max Profit displayed.
- [x] Max Loss displayed.
- [x] Breakeven points displayed.
- [x] POP displayed.
- [x] Risk/Reward ratio displayed.
- [x] Values update immediately when leg is added/edited/removed.

**Done When:** A user creating any valid strategy receives complete analytics within 2 seconds.

---

## High Severity

### BUG-004 — No Data Source Health Indicator — **FIXED** ✅

**Severity:** High
**Status:** Fixed (today) — added `.status-badge` with Connected/Refreshing/Delayed/Failed states + retry.

**Acceptance Criteria:**
- [ ] Data source status indicator is visible.
- [ ] Status supports: Connected, Refreshing, Delayed, Failed.
- [ ] Failure reason is displayed.
- [ ] Retry button available for failed connections.

**Done When:** Users can identify whether issues are caused by market data providers or the app.

---

### BUG-005 — Infinite Loading State — **FIXED** ✅

**Severity:** High
**Status:** Fixed (today) — client timeout changed 15s → **10s**.

**Acceptance Criteria:**
- [ ] Loading state automatically times out after 10 seconds.
- [ ] Timeout displays meaningful error.
- [ ] Retry option is displayed.
- [ ] User can continue using unaffected areas.
- [ ] Loading state never persists indefinitely.

**Done When:** No component can remain stuck on "Loading…" forever.

---

## Medium Severity

### BUG-006 — Empty State UX Missing — **FIXED** ✅

**Severity:** Medium
**Status:** Fixed (today) — added Create Trade / Load Sample Trade CTAs to paper trading; added strategy empty-state handling.

**Acceptance Criteria:**
- [ ] Every empty module has: Explanation, Next-step CTA, Helpful illustration/icon.
- [ ] Paper Trading module includes: Create Trade button, Load Sample Trade button.

**Done When:** Empty screens guide users toward their next action.

---

### BUG-007 — Dashboard Overload — **IN PROGRESS** 🟡

**Severity:** Medium
**Status:** In Progress — feature quick-launch grid exists; grouping polish pending.

### BUG-008 — Poor Mobile Experience Risk — **IN PROGRESS** 🟡

**Severity:** Medium
**Status:** In Progress — existing `@media (max-width:1080px)` / `(max-width:720px)` blocks present; mobile QA pending.

### BUG-009 — Lack of Progressive Disclosure — **IN PROGRESS** 🟡

**Severity:** Medium
**Status:** In Progress — Quick Launch + Advanced sections exist; beginner-first ordering pending final polish.

### BUG-010 — Excessive API Calls — **VERIFIED** ✅

**Severity:** Medium
**Status:** Verified (server-side caching: expiry TTL 60s, chain TTL 5s, in-flight dedup).

### BUG-011 — No Skeleton Loaders — **FIXED** ✅

**Severity:** Medium
**Status:** Fixed (today) — added shimmer skeleton CSS + HTML for statRow/metrics/chain; `toggleSkeletons()` wired into `fetchChain()`.

### BUG-012 — Excessive Emoji Usage — **FIXED** ✅

**Severity:** Low
**Status:** Fixed (today) — removed emojis from critical workflows (feature grid, regime chips, filters, export buttons, tabs, backtest buttons, status chips).

### BUG-013 — Important KPIs Lack Visual Emphasis — **FIXED** ✅

**Severity:** Medium
**Status:** Fixed (today) — added **Margin Required** KPI card to `metricStrip` + rendered in `renderMetrics()`.

### BUG-014 — Missing Last Updated Timestamp — **FIXED** ✅

**Severity:** Medium
**Status:** Fixed (today) — added `formatISTDateTime()` (DD MMM YYYY HH:mm:ss IST); applied to status line, market time chip, cached snapshot.

### BUG-015 — Disclaimer Placement — **FIXED** ✅

**Severity:** Medium
**Status:** Fixed (today) — added inline disclaimer under market bar with full-disclaimer link.

---

### BUG-016 — Leaked Internal Developer Text — **FIXED** ✅

**Severity:** Medium
**Status:** Fixed (today) — removed 3 occurrences of developer debug text from UI (lines 1248, 1677, 5656 in HTML).

### BUG-017 — Conflicting Market States (Single Source of Truth) — **IN PROGRESS** 🟡

**Severity:** High
**Status:** In Progress — unified `dataSourceState` machine (`loading`/`connected`/`delayed`/`failed`) drives status line, badge, and market chip; `updateMarketStatus()` defers to unified state.

### BUG-018 — Invalid Placeholder Values (Redacted/SSN) — **FIXED** ✅

**Severity:** High
**Status:** Fixed (today) — removed `[SSN Redacted]` placeholder in `Nifty_Portfolio.html`; fixed `placeholder="required"` → `placeholder="0.00"`.

### BUG-019 — Strategy Selection UX (Clickable/Selected States) — **FIXED** ✅

**Severity:** Medium
**Status:** Fixed (today) — added `role="button"`, `tabindex="0"`, `aria-label`, `:focus-visible` outline, Enter/Space keyboard activation to `.tcard` strategy cards; active state bold + teal border.

### BUG-020 — Margin Calculation Showing '--' — **FIXED** ✅

**Severity:** High
**Status:** Fixed (today) — corrected margin logic: `Math.abs(stats.maxLoss) * lotSize` instead of rejecting negative maxLoss values (defined-risk sell strategies have negative maxLoss).

### BUG-021 — Target Outcome Engine Showing '--' — **FIXED** ✅

**Severity:** High
**Status:** Fixed (today) — scenario handler now provides actionable messages for each failure mode (no legs, missing entry prices, invalid spot) instead of leaving default '--'.

### BUG-022 — Greeks Exposure Empty Display — **FIXED** ✅

**Severity:** High
**Status:** Fixed (today) — removed `hasEntryPrice` guard from `renderGreeks()`; Greeks (Delta/Gamma/Theta/Vega) compute from spot/strike/time/IV using Black-Scholes, independent of entry price. Fallbacks for spot/ATM added.

### BUG-023 — Empty State UX for Positions Table — **FIXED** ✅

**Severity:** Medium
**Status:** Fixed — paper trading has Create New Trade / Load Sample Trade CTAs and roll/close actions.

---

## Cycle 2 — Runtime Verification (browser-driven)

These were found by loading the app in a real (headless Chromium) browser against live NSE data and exercising every tab, feature and analytics tool. Several were fatal (script did not run at all).

### BUG-024 — Duplicate `const` in Bot Switch — **FIXED** ✅ (Critical)
**Root cause:** `const hp` (×2) and `const hc` (×2) declared across `case` labels within one `switch` block → fatal `SyntaxError: Identifier has already been declared`, which prevented the **entire inline script** from executing (every UI value stuck at `--`).
**Fix:** Renamed to `hpRes`/`hcRes` and braced the affected cases.

### BUG-025 — Unclosed Final `<script>` — **FIXED** ✅ (Critical)
**Root cause:** The last inline `<script>` (backtest date init) had no closing `</script>`; `</body></html>` were parsed as JS.
**Fix:** Added the missing `</script>`; script tags now balanced 4/4.

### BUG-026 — `statusEl is not defined` in `fetchChain` — **FIXED** ✅ (Critical)
**Root cause:** BUG-017 refactor removed the local `statusEl` declaration but left references in `fetchChain()` → `ReferenceError` on load, aborting data fetch (chain never populated; cascade of `--` downstream).
**Fix:** Declared `const statusEl = $('#status')` in `fetchChain`, removed duplicate statement and temp debug logs.

### BUG-027 — Inline Handlers Called IIFE-Scoped Functions — **FIXED** ✅ (High)
**Root cause:** `loadTemplate`, `showAISuggestion`, `applyAISuggestion` and `closePaperTrade` are IIFE-scoped but invoked from inline `onclick` (global scope) → `ReferenceError`. `closePaperTrade` was not even defined.
**Fix:** Defined `closePaperTrade()`; bridged all four onto `window`.

### BUG-028 — Backtest Tab Hidden All Panes — **FIXED** ✅ (High)
**Root cause:** `#tabBacktest` (data-tab="backtest") toggled `.tab-pane` to `#viewBacktest`, which doesn't exist → blank content area.
**Fix:** Route the Backtest tab to open/scroll `#section-backtest` instead of hiding panes.

### BUG-029 — Chart Tabs Triggered Nav Handler — **FIXED** ✅ (High)
**Root cause:** Chart-enhancement buttons share `.tab` but carry `data-chart` (no `data-tab`); nav handler called `target.charAt` on `undefined` → `Cannot read properties of undefined (reading 'charAt')` ×N.
**Fix:** Early-return in nav handler when `data-tab` is absent.

### BUG-030 — Legacy Analytics Read `state.chain.chain` — **FIXED** ✅ (High)
**Root cause:** Skew, Surface, Futures and HMM read a legacy `chain.chain` array; live NSE shape is `records.data` with `CE`/`PE` objects → `forEach` of undefined (crashes; panels stayed `--`).
**Fix:** Added `getLegacyChainRows()` adapter mapping canonical → legacy rows; updated all four readers.

### BUG-031 — Surface Info Overwrote Stat Span IDs — **FIXED** ✅ (Medium)
**Root cause:** `renderSurfaceChart` set `#surfaceAtmIV/#surfaceTermSlope/#surfaceSkewSlope`, then replaced `#surfaceInfo.innerHTML`, destroying those id'd spans.
**Fix:** Rebuild info preserving the span ids; also populate the previously-empty Term Structure table.

### BUG-032 — "Apply Legs" Inline JSON Truncated Attribute — **FIXED** ✅ (High)
**Root cause:** `onclick="applyAISuggestion('id', ${JSON.stringify(legs)})"` — the JSON's `"` closed the attribute, so the handler was truncated → `Unexpected end of input`.
**Fix:** Moved JSON to entity-escaped `data-legs` and call `applyAISuggestion(this.dataset.bot, this.dataset.legs)`.

### BUG-033 — Margin Double-Counted Lot Size — **FIXED** ✅ (Medium)
**Root cause:** `stats.maxLoss` already includes the lot multiplier; multiplying by lot size again inflated margin ~65×.
**Fix:** Margin = `Math.abs(stats.maxLoss)` (already total capital at risk).

---

## Suggested Epic

# EPIC: Build Production-Ready Trading Dashboard

**Epic is complete when:**

- [ ] All market data widgets display valid values.
- [ ] Option chain loads successfully ≥99% of the time.
- [ ] Strategy analytics calculate correctly for supported strategies.
- [ ] No loading state persists beyond 10 seconds.
- [ ] Mobile usability score ≥90 (Lighthouse).
- [ ] First Contentful Paint < 2.5s.
- [ ] Users can complete a strategy from creation → analysis → paper trade without assistance.
- [ ] System clearly communicates data source health and data freshness.

---

## Automated Tests Still Required

- [ ] API integration (NSE bridge, `/health`, `/api/option-chain`).
- [ ] Option Chain loading (expiry selection, CE/PE rows, loading, error, retry, empty).
- [ ] Expiry selection.
- [ ] Analytics engine (Max Profit/Loss, POP, R:R, breakevens, update on leg change).
- [ ] Payoff calculation (bull call spread, straddle, put).
- [ ] Greeks calculation (delta/gamma/theta/vega).
- [ ] Mobile responsiveness.
- [ ] Error handling / retry flows.

**Existing passing suites (today):** `Nifty_Option_Chain_Server.test.js`, `payoff-math.test.js` — **26/26 pass** ✅
