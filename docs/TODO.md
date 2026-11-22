# TODO — NIFTY Strategy Builder

_Last updated: 2026-11-21 (continuous-audit cycle 1)_

## Priority-Ordered Next Tasks

### Immediate (run now, no dependencies)

1. [ ] **Verify BUG-004/BUG-005/BUG-011/BUG-012/BUG-013/BUG-014/BUG-015 at runtime**
   - Start local server (`node Nifty_Option_Chain_Server.js`).
   - Open `http://127.0.0.1:8765/`.
   - Confirm health badge cycles Refreshing → Connected/Delayed/Failed.
   - Confirm skeleton loaders render during fetch then disappear.
   - Confirm IST timestamps render in status line & market chip.
   - Confirm Margin Required KPI renders and updates.
   - Confirm inline disclaimer visible near builder area.
   - Confirm no emojis remain in critical buttons/chips/tabs.

2. [ ] **Add automated tests for retry flows and loading timeout**
   - Add client-side test: `fetchChain` aborts after 10s timeout (mock fetch).
   - Add test: retry via Refresh button re-triggers fetch.
   - Add test: fallback to localStorage cache when NSE unavailable.
   - Add test: analytics renderMetrics updates after leg add/edit/remove.

3. [ ] **Polish BUG-007 Dashboard Overload**
   - Group quick-launch feature cards into logical categories (Builder, Analytics, Execution).
   - Ensure beginner workflow visible first (Strategy Builder → Payoff → Analytics → Paper Trading).

4. [ ] **Polish BUG-008 Mobile Responsiveness**
   - Audit layout at 320px / 375px / 768px widths.
   - Verify no horizontal scrolling; buttons ≥44px touch targets.

5. [ ] **Polish BUG-009 Progressive Disclosure**
   - Advanced tools collapsed by default; beginner view by default.
   - Advanced section expandable.

### Later (after fixes verified)

6. [ ] **BUG_TRACKER.md** — update bug statuses as verification completes.
7. [ ] **ARCHITECTURE_REVIEW.md** — review app architecture vs production-grade standards.
8. [ ] **PERFORMANCE_REVIEW.md** — measure FCP/LCP/TTI; target Lighthouse P90/A90/BP95/SEO90.
9. [ ] Add more automated tests (payoff, Greeks, mobile, API).
10. [ ] Final pass: all bugs VERIFIED → mark EPIC complete.

---

## Recently Completed (this session)

| # | Task | Status |
|---|------|--------|
| 1 | Create `.kilo/tasks/continuous-audit.md` master prompt | Done |
| 2 | Create `docs/BUG_TRACKER.md` | Done |
| 3 | Fix BUG-005: client timeout 15s → 10s | Done |
| 4 | Fix BUG-014: add `formatISTDateTime()` helper + apply to status/market chip/cached snapshot | Done |
| 5 | Fix BUG-004: add data source health badge (Connected/Refreshing/Delayed/Failed + retry + reason) | Done |
| 6 | Fix BUG-011: add skeleton loaders CSS + HTML + `toggleSkeletons()` wired into `fetchChain()` | Done |
| 7 | Fix BUG-006: add Create Trade + Load Sample Trade CTAs to paper trading + wired handlers | Done |
| 8 | Fix BUG-013: add Margin Required KPI card + `renderMetrics()` population | Done |
| 9 | Fix BUG-015: add inline disclaimer near builder area | Done |
| 10| Fix BUG-012: remove emojis from critical workflows | Done |
| 11| Run test suite: `Nifty_Option_Chain_Server.test.js` + `payoff-math.test.js` → **26/26 pass** | Done |

---

## Rules (from `.kilo/tasks/continuous-audit.md`)

- Never stop after fixing one issue.
- After each fix: run app → verify → identify next issue → fix next issue → repeat.
- Keep `TODO.md` and `BUG_TRACKER.md` updated.
- Mark issues: Open / In Progress / Fixed / Verified.
- Do not ask for approval between fixes.
- Prefer production-grade solutions; add automated tests; add logging for failures; add loading states, error handling, and retries where missing.
