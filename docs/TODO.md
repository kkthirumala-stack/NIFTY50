# TODO — NIFTY Strategy Builder

_Last updated: 2026-12-31 (continuous-audit cycle 2: tooling, build, CI, docs)_

## Priority-Ordered Next Tasks

### Immediate

1. [ ] **BUG-007 Dashboard Overload** — group quick-launch feature cards into Builder / Analytics / Execution categories; beginner workflow visible first.
2. [ ] **BUG-008 Mobile Responsiveness** — audit layout at 320/375/768px; no horizontal scrolling; touch targets ≥ 44px.
3. [ ] **BUG-009 Progressive Disclosure** — advanced tools collapsed by default; beginner view default; advanced expandable.
4. [ ] **Runtime verification sweep** — start server, confirm health badge cycles, skeleton loaders appear/disappear, IST timestamps, Margin KPI, inline disclaimer, no emoji in critical controls.

### Later

5. [ ] **PERFORMANCE_REVIEW.md** — measure FCP/LCP/TTI with Lighthouse against the minified Pages build; target P90/A90/BP95/SEO90.
6. [ ] **BUG_TRACKER.md** — re-triage open items after the verification sweep.
7. [ ] Split monolithic builder into modules (blocked on source-string test needles — see `docs/ARCHITECTURE.md` tech-debt notes).
8. [ ] Server-side rate limiting + structured request logging.

### Automated-test coverage added this cycle

- Retry/timeout flows, skeleton loaders, status badge (builder-dom `adjust76`, `adjust80`, `adjust4`, `data states` tests).
- Data-state engine: loading/error/degraded/ready across Dashboard/Backtest/Optimizer with live retry (builder-dom `DATA90`).
- Quote timeout (`fetchTimeout` 8000ms needle), chain-corrupt toast fallback (R8-E5).
- 570/570 tests passing, lint + format clean in CI.

---

## Completed (cycle 2 — 2026-12-31)

| # | Task | Status |
|---|------|--------|
| 1 | ESLint flat config (`eslint.config.js`) + 21 warnings fixed (loop patterns, unused vars, imports) | Done |
| 2 | Prettier config (`.prettierrc.json` + `.prettierignore`); 64 files formatted; 1 test needle updated (`'cache: { hit:'` → `'hit: !!cacheHit'`) | Done |
| 3 | Build-time HTML/JS minification in `scripts/build-pages.js` (html-minifier-terser + terser + script-level fallback) — 32.4% main-HTML savings | Done |
| 4 | Pre-compressed `.gz` + `.br` copies for every output file (zlib gzip level 9 / brotli q11) — wire size ~22% of raw | Done |
| 5 | `_headers` security headers for Pages (nosniff, Referrer-Policy, X-Frame-Options DENY, Permissions-Policy) | Done |
| 6 | `npm run lint` step added to CI (`validation.yml`) | Done |
| 7 | `build:pages` / `build:pages:plain` scripts via cross-env | Done |
| 8 | `npm audit` clean (0 vulnerabilities) | Done |
| 9 | Playwright smoke test on minified build — all 7 pages, 0 JS console errors | Done |
| 10 | `docs/ARCHITECTURE.md` (consolidated system architecture) + `CONTRIBUTING.md` | Done |
| 11 | 570/570 tests passing verified multiple times post-formatting | Done |

## Completed (cycle 1 — 2026-11-21)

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
| 10 | Fix BUG-012: remove emojis from critical workflows | Done |
| 11 | Run test suite → 26/26 pass (now 570/570 after expansion) | Done |

---

## Rules (from `.kilo/tasks/continuous-audit.md`)

- Never stop after fixing one issue.
- After each fix: run app → verify → identify next issue → fix next issue → repeat.
- Keep `TODO.md` and `BUG_TRACKER.md` updated.
- Mark issues: Open / In Progress / Fixed / Verified.
- Do not ask for approval between fixes.
- Prefer production-grade solutions; add automated tests; add logging for failures; add loading states, error handling, and retries where missing.