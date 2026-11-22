# PERFORMANCE REVIEW — NIFTY Strategy Builder

_Last updated: 2026-11-21 (continuous-audit cycle 1)_

## Targets (Epic-level acceptance criteria)

- Lighthouse Performance >= 90
- Lighthouse Accessibility >= 90
- Lighthouse Best Practices >= 95
- Lighthouse SEO >= 90
- FCP < 2.5s
- LCP < 3s
- TTI < 3.5s

## Current Findings (audit cycle 1)

- **API caching:** Implemented server-side (expiry TTL 60s, chain TTL 5s, single-flight). Reduces redundant NSE calls. ✅
- **Loading states:** Skeletons now implemented for market stat row, KPI metric strip, and option chain rows. ✅ (today)
- **Timeout:** Client fetch timeout set to 10s. ✅ (today)
- **Health indicator:** Implemented. ✅ (today)
- **First Contentful Paint / TTI:** Not yet measured locally via Lighthouse in this session (runtime Lighthouse run pending).

## Measurements

| Metric | Target | Status |
|--------|--------|--------|
| FCP | < 2.5s | Pending (Lighthouse run) |
| LCP | < 3.0s | Pending (Lighthouse run) |
| TTI | < 3.5s | Pending (Lighthouse run) |
| Lighthouse Perf | >= 90 | Pending (Lighthouse run) |
| Lighthouse Access | >= 90 | Pending (Lighthouse run) |
| Lighthouse BP | >= 95 | Pending (Lighthouse run) |
| Lighthouse SEO | >= 90 | Pending (Lighthouse run) |

## Recommendations

1. Run Lighthouse in Chrome against `http://127.0.0.1:8765/` and record results in this file.
2. If TTI/FCP exceeded, defer heavy chart/bots code behind tab activation.
3. Keep cache TTLs configurable via environment if latency budget grows.

## Blockers / Unknowns

- No local Lighthouse CLI install verified yet.
- Mobile Lighthouse run (emulated device) pending.
