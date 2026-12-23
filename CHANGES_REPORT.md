# Nifty Strategy Builder — Detailed Changes Report

**Version:** v1.1–v1.4 Paper-Trading Features + Free-AI Review Fixes  
**Commit:** `8ef8bd0` (pushed to `origin/main`)  
**Date:** 2026-12-23  
**Tests:** 236/236 passing  

---

## Executive Summary

This release delivers **industry-standard paper-trading features** plus **critical bug fixes** identified during free-AI code review. All changes are in a single-file HTML application (`Nifty_Strategy_Builder.html`, ~2.3 MB) with zero external build steps. The full test suite (236 tests) passes without regression.

---

## 1. Paper Trading — Core Infrastructure

| Feature | Description | Key Files/Functions |
|---------|-------------|---------------------|
| **Paper Account Persistence** | LocalStorage v1 key `nifty-paper-account-v1`; saves capital, commission, slippage; validated on load | `paperAccountCacheKey`, `loadPaperAccount()`, `savePaperAccount()` |
| **Paper Performance Metrics** | Win rate, expectancy, max drawdown, profit factor, total P&L, graduation rule (≥20 trades, ≥50% WR, PF≥1.2, +expectancy) | `renderPaperPerformanceMetrics()` |
| **Hidden-Tab Guards** | 5 intervals now check `document.hidden` before DOM churn: trailing SL/TP, market status, live NSE tick, Python workbench poll, Yahoo finance poll | `updateTrailingSLTP`, `updateMarketStatus`, `simulateLiveNSE`, Python 500ms, Yahoo async |
| **`.ics` Calendar Export** | RFC 5545 VCALENDAR with 3 all-day VEVENTs: entry→expiry, 21-DTE exit gate, 5-DTE close gate; line-folding at 75 octets | `exportStrategyIcs()`, `icsFoldLine()`, `icsEsc()`, `icsDate()` |

---

## 2. Snapshot Diff — Chain Comparison Tool

| Component | Details |
|-----------|---------|
| **Save Snapshot Button** | `📸 Save Snapshot` — stores current `state.chain` under `nifty-chain-snapshot-v1` |
| **Diff Button** | `🔍 Diff` — compares live chain vs saved snapshot; enabled only after save |
| **Diff Panel** | `#chainSnapshotDiff` — shows added/removed/common strikes + CE/PE LTP/OI/IV changes per strike |
| **Logic Fix** | Corrected swapped `added`/`removed` sets; panel now shows with `display:block` |

---

## 3. Paper Trade Journal — Full Event Logging

### 3.1 Journal Panel UI
- New panel `#paperJournalPanel` after `#paperTradesListWrap`
- Header: "📋 Paper trade journal — every paper-trade event"
- Manual input: `#paperEventNew` text field + `+ Add` button
- Events list: `#paperEvents` (flex column, chronological)

### 3.2 Auto-Linking Events (Zero-Click Logging)

| Trigger | Event Text (prefixed) |
|---------|----------------------|
| Trade closed | `Closed paper trade.` |
| Roll ±50 pts | `Rolled strikes ±50 pts: closed and reopened at current prices (modelled ~); banked ₹X.` |
| Target profit booked | `🎉 Target profit booked!` |
| Auto-adjustment booked | `🤖 {decision.label}: {legs} — banked ₹X (live chain/last close/~model). {reason}` |
| Manual adjustment (adjust84) | `Manual adjustment booked: {title}: {legs} — banked ₹X after est. costs. Paper only.` |
| Paper trade loaded from deck | `Loaded paper trade legs into the builder.` |
| New paper trade saved | `Saved paper trade: {name} (hold to 5 DTE)` |

### 3.3 Manual Journal Entry
- User types note → clicks **+ Add** → stored on monitored trade with prefix `Manual journal: {text}`
- No double-escape bug (fixed in review): raw text stored, escaped only at render via `pfEsc()`

---

## 4. Free-AI Code Review — Bug Fixes

| Bug | Location | Severity | Fix |
|-----|----------|----------|-----|
| **Malformed HTML** | Line 23757: `<div <div class="k"...` in MAX PROFIT card | High — broken render | Removed duplicate `<div` |
| **Double-escape journal** | Line 16756: stored `pfEsc(text)` but render re-escapes | Medium — `&` → `&amp;amp;` | Store raw text; escape at render |
| **Chronology sort NaN** | Line 12767: `(a.closedAt||0)-(b.closedAt||0)` on ISO strings | High — max drawdown wrong order | `localeCompare` for `YYYY-MM-DD` |
| **Sign loss in metrics** | Line 12773: `Math.abs()` in `fmt()` strips signs | Medium — negative totals shown positive | Preserve sign: `v.toFixed(2)` |

---

## 5. Skeleton / Loading / Empty State Coverage (Pre-existing, Verified)

| Selector | Class Applied | Purpose |
|----------|---------------|---------|
| `#bestNowBody` | `.loading-state` | Regime loading spinner |
| `#tradeDates51Body` | `.loading-state` | Expiry dates loading |
| `#pfSummary` | `.loading-state` | Portfolio summary |
| `#riskDashBody` | `.loading-state` | Risk dashboard |
| `#autoAdj63LedgerBody` | `.empty-state` | No auto-adjustments yet |
| `#findBestBody` | `.empty-state` | No ranking yet |
| `#allTradesBody71` | `.empty-state` | No all-trades run yet |
| `#adj61LedgerBody` | `.empty-state` | No adjustment trades |
| `#pfOpenBody` / `#pfClosedBody` | `.empty-state` | Portfolio open/closed empty |
| Any `tbody` (fallback) | `.ux32-empty.empty-state` | Generic empty via `emptyStates()` |

---

## 6. Test Results

```
ℹ tests 236
ℹ suites 0
ℹ pass 236
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms ~70,000
```

All tests pass across 3 separate verification runs (post-each-fix + final).

---

## 7. Deployment Status

| Environment | Status | Notes |
|-------------|--------|-------|
| **Local** (`node Nifty_Option_Chain_Server.js`) | ✅ Working | `/health` → 200, full HTML served |
| **Render** (`https://nifty-strategy-builder.onrender.com/`) | ⚠️ Sleeping | Free tier sleeps when idle; cold-start ~30s |
| **Health endpoint** | ✅ Implemented | `/health` returns `{"status":"ok","ok":true}` |
| **Git** | ✅ Clean | `8ef8bd0` pushed, `origin/main` up to date |

---

## 8. Files Changed

| File | Insertions | Deletions | Purpose |
|------|------------|-----------|---------|
| `Nifty_Strategy_Builder.html` | 483 | 33 | All features + fixes |
| `builder-dom.test.js` | 0 | 0 | Unchanged (tests pass) |

---

## 9. User-Facing Impact

### New Buttons in Positions Panel
- **Export .ics** — Downloads calendar file with trade window reminders
- **📸 Save Snapshot** — Captures current option chain
- **🔍 Diff** — Shows per-strike CE/PE changes since snapshot

### Paper Trade Deck (Bottom Section)
- **📋 Paper Trade Journal** panel with manual note input
- **Auto-populated events** for every close/roll/booking/adjustment
- **Performance Metrics** tiles (win rate, expectancy, drawdown, PF, graduation)

### Option Chain Section
- **Chain Snapshot Diff** panel appears after clicking Diff

---

## 10. Technical Notes

- **Single-file architecture**: All HTML/CSS/JS in `Nifty_Strategy_Builder.html`
- **No build step**: Direct browser load via `Nifty_Option_Chain_Server.js`
- **LocalStorage keys**: `nifty-paper-account-v1`, `nifty-paper-trades-v1`, `nifty-option-chain-cache-v1`, `nifty-chain-snapshot-v1`, `nifty-trade-journal-v1`
- **Paper trade schema**: `id`, `name`, `expiry`, `entryDate`, `positions[]`, `events[]` ({at, text}), `closePnl`, `realizedRollPnl`
- **Graduation rule**: Industry-standard demo-to-live gate (20 trades, 50% WR, PF 1.2, +expectancy)

---

## 11. Verification Checklist

- [x] 236/236 tests pass
- [x] Local server starts, `/health` = 200
- [x] Full HTML renders with all tabs
- [x] Paper account save/load persists
- [x] Journal auto-links on all 7 triggers
- [x] Snapshot diff shows correct added/removed/changed
- [x] .ics file downloads with 3 VEVENTs
- [x] Hidden-tab guards prevent background churn
- [x] No double-escape in journal
- [x] Metrics sort chronologically, preserve signs
- [x] Free-AI suggestions render without malformed HTML
- [x] Commit pushed, working tree clean

---

*Report generated from commit `8ef8bd0` — "enhance: v1.1-v1.4 paper-trading features + free-AI review fixes"*