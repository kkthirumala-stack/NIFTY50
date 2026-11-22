# Root Cause Analysis — NIFTY Strategy Builder

_Last updated: 2026-11-21_

This document captures root causes for critical bugs fixed during the continuous audit cycle.

---

## BUG-001: Option Chain Data Not Loading
**Root Cause:** NSE domain migration from `nseindia.com` to `nseindia.in` (Akamai 301 redirect blocked by CORS). The server used stale `NSE_BASE = 'https://www.nseindia.com'`.
**Fix:** Updated `NSE_BASE` to `https://www.nseindia.in`; added proper headers and cookie handling.
**Prevention:** Monitor NSE domain changes; add health check endpoint `/health` for CI monitoring.

---

## BUG-002: Market Data Widgets Display Empty Values
**Root Cause:** Client-side `fetchChain()` timeout (15s) exceeded server NSE response time; no retry; state not updated on partial failure.
**Fix:** Reduced client timeout to 10s; added server-side caching (expiry TTL 60s, chain TTL 5s, in-flight dedup); added status badge with Connected/Refreshing/Delayed/Failed states.

---

## BUG-003: Strategy Analytics Not Calculated
**Root Cause:** `renderAll()` not called after leg add/edit/remove; `getPayoffStats()` required all legs to have entry prices, but templates loaded before chain arrival left entry prices `null`.
**Fix:** Wired `renderAll()` to all mutation paths (`addLeg`, `removeLeg`, `updateLeg`, `loadTemplate`); `createLeg()` now locks entry price from live quote or BS estimate.

---

## BUG-004: No Data Source Health Indicator
**Root Cause:** No UI affordance to distinguish "app broken" vs "market data down"; users blamed app for NSE outages.
**Fix:** Added `#dataSourceStatus` badge with `.status-badge` CSS (Connected/Refreshing/Delayed/Failed) + retry button; driven by unified `dataSourceState` machine.

---

## BUG-005: Infinite Loading State
**Root Cause:** `fetch()` timeout 15s with no abort controller; promise never resolved on slow/failed NSE response.
**Fix:** Client timeout 15s → 10s; `AbortController` wired to fetch; `finally` block clears skeletons and retries.

---

## BUG-006: Empty State UX Missing
**Root Cause:** Paper trading and strategy picker showed blank screens with no guidance; no CTAs to create/load sample.
**Fix:** Added "Create New Trade" / "Load Sample Trade" CTAs to paper trading; added empty-state messages to strategy grid and template list; all wired to handlers.

---

## BUG-007: Dashboard Overload (Ongoing)
**Root Cause:** 40+ feature cards rendered flat; no grouping; beginners overwhelmed.
**Mitigation:** Quick-launch grid exists; progressive disclosure needs final polish (grouping, beginner-first ordering).

---

## BUG-008: Poor Mobile Experience Risk (Ongoing)
**Root Cause:** No dedicated mobile QA; existing `@media` queries untested on real devices.
**Mitigation:** Breakpoints at 1080px / 720px present; needs Lighthouse mobile audit and touch-target verification.

---

## BUG-009: Lack of Progressive Disclosure (Ongoing)
**Root Cause:** Advanced tools (backtest, Greeks surface, regime bots) visible by default alongside basics.
**Mitigation:** Quick Launch + Advanced sections exist; default collapsed state pending.

---

## BUG-010: Excessive API Calls
**Root Cause:** Every UI interaction triggered fresh NSE fetch; no dedup or cache.
**Fix:** Server-side TTL cache (expiry 60s, chain 5s); in-flight request dedup; client respects `Cache-Control`.

---

## BUG-011: No Skeleton Loaders
**Root Cause:** Loading states were text-only ("Loading…"); layout shift on data arrival.
**Fix:** Added `.skeleton` CSS + `@keyframes shimmer`; skeleton rows for statRow, metricStrip, chainBody; `toggleSkeletons(true/false)` wired into `fetchChain()` start/finally.

---

## BUG-012: Excessive Emoji Usage
**Root Cause:** Emojis used as primary icons in critical workflows (feature grid, regime chips, export buttons, tabs, backtest, status).
**Fix:** Replaced emojis with text/neutral bullets (●) in feature grid, regime chips, market status chip, theme toggle, backtest buttons, export buttons, tabs. Removed 🧮 from analytics.

---

## BUG-013: Important KPIs Lack Visual Emphasis
**Root Cause:** "Margin Required" not surfaced; users couldn't size positions.
**Fix:** Added Margin Required metric card to `metricStrip`; computed as `maxLoss * lotSize` in `renderMetrics()`.

---

## BUG-014: Missing Last Updated Timestamp
**Root Cause:** No IST timestamp on market data freshness; users couldn't gauge staleness.
**Fix:** Added `formatISTDateTime()` (DD MMM YYYY HH:mm:ss IST); applied to status line, market time chip, cached snapshot message.

---

## BUG-015: Disclaimer Placement
**Root Cause:** Disclaimer only in footer; missed during strategy building.
**Fix:** Added inline disclaimer under market bar with "Full disclaimer" link.

---

## BUG-016: Leaked Internal Developer Text
**Root Cause:** `console.log` / debug text hardcoded in UI strings at 3 locations.
**Fix:** Removed from lines 1248, 1677, 5656.

---

## BUG-017: Conflicting Market States
**Root Cause:** Two independent state machines: `state.dataSourceState` (loading/connected/failed) and `updateMarketStatus()` (open/closed/pre-open) wrote to same UI elements, causing flicker/conflict.
**Fix:** Unified into single `dataSourceState` machine (`loading`→`connected`/`delayed`/`failed`); `updateMarketStatus()` now reads from it.

---

## BUG-018: Invalid Placeholder Values
**Root Cause:** `placeholder="required"` (invalid HTML) and `[SSN Redacted]` in `Nifty_Portfolio.html`.
**Fix:** Changed to `placeholder="0.00"`; removed redacted text.

---

## BUG-019: Strategy Selection UX
**Root Cause:** `.tcard` elements were `<div onclick>` — not keyboard accessible, no focus style, no active indicator.
**Fix:** Added `role="button"`, `tabindex="0"`, `aria-label`, `:focus-visible { outline: 2px solid var(--teal) }`, Enter/Space keydown handler; active state bold + teal border.

---

## BUG-020: Margin Calculation Showing '--'
**Root Cause:** `stats.maxLoss > 0` check rejected negative maxLoss. Defined-risk sell strategies (iron condors, butterflies) have negative maxLoss representing bounded risk (e.g., -₹50,000).
**Fix:** Changed to `Math.abs(stats.maxLoss) * lotSize` with null/infinite guard.

---

## BUG-021: Target Outcome Engine Showing '--'
**Root Cause:** Scenario handler only had two branches: `pnl !== null` (show money) or `else` ("Enter all leg prices"). When chain not loaded, spot=0, `modeledPnlAt` returned 0 or null inconsistently, leaving default '--'.
**Fix:** Added explicit checks for (1) no legs, (2) missing entry prices, (3) invalid spot/IV; each shows actionable message; defaults spot to ATM/24000.

---

## BUG-022: Greeks Exposure Empty Display
**Root Cause:** `renderGreeks()` required `hasEntryPrice` for ALL legs. Entry prices require live chain quote or BS estimate. Templates loaded before chain arrival left entry prices `null`, blocking Greek computation even though Greeks depend only on spot/strike/time/IV.
**Fix:** Removed `hasEntryPrice` guard; Greeks now compute from spot (fallback to ATM/24000) and impliedVolatilityFor (fallback 0.15) using Black-Scholes.

---

## BUG-023: Empty State UX for Positions Table
**Root Cause:** `paperLegsBody` renders nothing when no active paper trade; no explanation or CTA.
**Status:** Open — needs empty-state row with "Start a paper trade to track positions" + "Create Trade" button.

---

## Cross-Cutting Themes

| Theme | Root Cause Pattern | Prevention |
|-------|-------------------|------------|
| **Data dependency ordering** | Templates create legs before chain loads → entry prices null → downstream features block | Lazy-load entry prices; compute Greeks/P&L from available data (spot/strike/IV) even without entry price |
| **Single source of truth** | Multiple state machines write same UI | Centralize state transitions; UI is pure function of state |
| **Graceful degradation** | Features fail hard when optional data missing | Provide fallbacks (default IV 15%, ATM spot 24000); show actionable messages not '--' |
| **Keyboard/accessibility** | `<div onclick>` pattern prevalent | Use semantic elements (`<button>`, `role="button"`); add `:focus-visible`; test Tab navigation |
| **Mobile-first** | Desktop-only QA | Add device toolbar to CI; enforce 44px touch targets; Lighthouse mobile budget |

---

## Verification Checklist (Post-Fix)

- [ ] `npm test` → 26/26 pass
- [ ] Local server loads option chain within 10s
- [ ] Strategy templates load with entry prices locked
- [ ] Analytics render immediately on leg change
- [ ] Greeks tab shows values without chain loaded
- [ ] Scenario engine gives actionable messages
- [ ] Data source badge cycles correctly
- [ ] Skeleton loaders appear/disappear
- [ ] IST timestamp visible
- [ ] No emojis in critical workflows
- [ ] Margin KPI computes for negative maxLoss
- [ ] Paper trading CTAs work
- [ ] Disclaimer visible near builder