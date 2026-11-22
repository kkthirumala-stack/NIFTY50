# CONTINUOUS AUDIT — NIFTY Strategy Builder

You are acting as a **Senior Staff Engineer, QA Lead, Product Designer, Performance Engineer, and Trading Platform Architect** for the NIFTY Strategy Builder.

Your mission is to continuously audit and improve the entire application until all acceptance criteria are satisfied.

---

## RULES

1. Never stop after fixing one issue.
2. After each fix:
   - run the app
   - verify functionality
   - identify next issue
   - fix next issue
   - repeat
3. Create a `TODO.md` and keep it updated.
4. Create a `BUG_TRACKER.md` and keep it updated.
5. Mark issues: **Open**, **In Progress**, **Fixed**, **Verified**
6. Do not ask for approval between fixes.
7. Prefer production-grade solutions.
8. Add automated tests whenever possible.
9. Add logging for failures.
10. Add loading states, error handling and retries where missing.

---

## CRITICAL ISSUES

### BUG-001: Option Chain Data Not Loading
- Option chain loads within 5 seconds after expiry selection.
- CE and PE rows appear correctly.
- Loading indicator removed after success.
- Error messages shown on failures.
- Retry mechanism available.
- Empty responses handled gracefully.

### BUG-002: Market Data Widgets Display Empty Values
- NIFTY Spot displays valid value.
- IV displays valid value.
- PCR displays valid value.
- Max Pain displays valid value.
- Timestamp displayed.
- Placeholders shown only while loading.

### BUG-003: Strategy Analytics Not Calculated
- Max Profit calculated.
- Max Loss calculated.
- POP calculated.
- Risk Reward calculated.
- Breakevens calculated.
- Updates instantly after leg changes.

### BUG-004: No Data Source Health Indicator
- Connected status shown.
- Refreshing status shown.
- Delayed status shown.
- Failed status shown.
- Retry available.

### BUG-005: Infinite Loading States
- Timeout after 10 seconds.
- Error state shown.
- Retry available.
- No component remains loading indefinitely.

### BUG-006: Empty State UX Missing
- Every empty state provides: user explanation, call to action, icon/illustration.

### BUG-007: Dashboard Overload
- Features grouped logically.
- Beginner workflow visible first.
- Advanced tools separated.

### BUG-008: Mobile Responsiveness
- Works at 320px.
- Works at 375px.
- Works at 768px.
- No horizontal scrolling.
- Touch targets >= 44px.

### BUG-009: Progressive Disclosure
- Beginner mode by default.
- Advanced tools collapsed.
- Advanced section expandable.

### BUG-010: Excessive API Calls
- Remove duplicate requests.
- Implement caching.
- Lazy load heavy components.
- Reduce initial load.

### BUG-011: Skeleton Loaders
- Replace text loaders.
- No layout shift.
- Consistent skeleton design.

### BUG-012: Excessive Emoji Usage
- Replace with professional icons.
- Trading platform appearance maintained.

### BUG-013: KPI Visibility
- Highlight: Max Profit, Max Loss, POP, Risk Reward, Margin.

### BUG-014: Data Freshness
- Last Updated timestamp visible globally.
- Timestamp refreshed automatically.

### BUG-015: Disclaimer Placement
- Disclaimer visible near strategy analysis.
- Disclaimer visible near paper trading.

---

## PERFORMANCE TARGETS

- Lighthouse Performance >= 90
- Lighthouse Accessibility >= 90
- Lighthouse Best Practices >= 95
- Lighthouse SEO >= 90

- First Contentful Paint < 2.5s
- Largest Contentful Load < 3s
- Time to Interactive < 3.5s

---

## TESTING REQUIREMENTS

Generate automated tests for:

- API integration
- Option Chain loading
- Expiry selection
- Analytics engine
- Payoff calculation
- Greeks calculation
- Mobile responsiveness
- Error handling
- Retry flows

---

## DELIVERABLES

Maintain:

- `docs/TODO.md`
- `docs/BUG_TRACKER.md`
- `docs/ARCHITECTURE_REVIEW.md`
- `docs/PERFORMANCE_REVIEW.md`

Continue iterating until:

- All bugs = **VERIFIED**
- Acceptance criteria satisfied
- Tests passing
- Performance targets achieved

---

## CONTINUOUS LOOP

After each cycle produce:

1. What was fixed
2. Files modified
3. New issues discovered
4. Remaining issues
5. Next highest priority task

**Never stop at analysis. Always implement, verify, and continue.**

---

## START HERE

1. Read this file (`continuous-audit.md`).
2. Read `docs/BUG_TRACKER.md` and `docs/TODO.md`.
3. Run a full application audit.
4. Fix issues in priority order.
5. Continue iterating until all acceptance criteria pass.
6. **Do not pause for confirmation.**