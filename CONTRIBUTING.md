# Contributing to NIFTY Strategy Builder

## Prerequisites

- Node.js >= 18
- Playwright Chromium (auto-installed: `npm run install:pw`)
- Python 3.11+ (for `nifty_quant/` research backtests)

## Quick Start

```bash
# install deps
npm ci
npx playwright install chromium

# start local dev server (port 8765)
npm start
# open http://127.0.0.1:8765/

# run all tests
npm test

# lint + format
npm run lint
npm run format
```

## Git Workflow

- Branch naming: `feat/<short>`, `fix/<short>`, `chore/<short>`
- Commit messages: `type: summary` (conventional: feat/fix/chore/docs/refactor/test)
- All commits must pass `npm test`, `npm run lint`, `npm run format`

## Test Suite

```bash
# Node unit + DOM tests (Playwright)
npm test

# Local smoke tests against running server
npm run test:local

# Template audit (checked-in strategy snapshots)
npm run audit:templates

# Live strategy catalogue audit
npm run audit:live

# Python risk/sizing regression tests
python -m unittest nifty_quant.test_sizing_safety nifty_quant.test_backtest_costs
```

Expected: **570/570 tests pass** (node + Playwright). No flaky failures accepted.

## Code Style

- **ESLint**: `eslint.config.js` flat config; `npm run lint` (warns on unused vars, eqeqeq, loop condition anti-patterns). Fix with `npm run lint:fix`.
- **Prettier**: `.prettierrc.json` (`singleQuote:true, semi:false, tabWidth:2, printWidth:100`). Run `npm run format` to fix.
- **Ignore**: `_site/**`, `_site-final/**`, `history/**`, `snapshots/**`, `data/**`, `*.html`, `*.csv`, `*.patch`, `*.pptx`, `*.min.js`, `node_modules/**`, `.kilo/**`, `.vscode/**`

## Pages Build

```bash
# standard build (no minify, no compress)
npm run build:pages:plain   # -> _site/

# minified + compressed build (used for CI deploy)
npm run build:pages         # env PAGES_MINIFY=1 PAGES_COMPRESS=1 -> _site/
```

Outputs:
- `_site/index.html` etc. (minified HTML with route rewrites)
- `_site/*.js.gz` and `*.br` (pre-compressed assets for gzip/brotli)
- `_site/_headers` (security headers: X-Content-Type-Options, Referrer-Policy, X-Frame-Options, Permissions-Policy)
- `_site/.nojekyll` (prevents Jekyll processing on Pages)

## Deploy

- GitHub Actions publishes `_site/` to GitHub Pages on every push to `main`.
- Cloudflare Worker (`cloudflare/worker.mjs`) deployed separately (Wrangler) — proxies `/api/*` and `/health` so the Pages site can call the API cross-origin.
- Set GitHub repo variable `NIFTY_API_ORIGIN` to the Worker URL (e.g. `https://nifty-api.workers.dev`) after Worker deploy.

## Architecture Notes

- The main builder (`Nifty_Strategy_Builder.html`) is a 2.6MB monolithic HTML file with 49 inline `<script>` blocks. Do not attempt to split it — the test suite contains source-string assertions that depend on exact needle positions.
- All pricing math lives in `payoff-math.js` (pure functions, no DOM deps). Add unit tests there.
- Backtest engine in `backtest-core.js` uses `historical-data.js` for close-history rows.
- Server routes: `/health`, `/api/option-chain`, `/api/history`, static assets served via `PUBLIC_ASSETS` allowlist.
- CSS is inline in `<style>` blocks; Tailwind is vendored (`libs/tailwind-play.min.js`).

## Adding a New Strategy Template

1. Edit `Nifty_Strategy_Builder.html` → locate `defaultStrategies` array.
2. Add object: `{ name, legs: [...], group, source: 'template' }` (legs: `side`, `qty`, `type`, `strike`, `expiry`, `premium`).
3. Run `npm run audit:templates` to validate the snapshot.
4. If changing template counts/names, update `scripts/audit-templates.js` expected values.

## Debugging Tips

- Browser DevTools console: `window.PayoffMath`, `window.NIFTY_HISTORY`, `window.NIFTY_DAILY_HISTORY` exposed.
- `localStorage` keys: `nifty_1x4_saved_setup`, `nifty_cached_chain_<expiry>`, `nifty_chain_age_<expiry>`.
- Server logs: `NIFTY_API_ORIGIN` warning if unset; chain fetch errors surface as console warnings, not silent blanks.
- Playwright trace: `npx playwright show-trace` on failed CI run artifacts.

## Issue Triage

- **Critical**: chain fetch fails, analytics blank, margin KPI missing, no retry button.
- **High**: timeout/retry flows broken, skeleton loaders missing, empty-state CTAs absent.
- **Medium**: dashboard grouping, mobile layout (<44px touch targets), progressive disclosure.
- **Low**: code formatting, dead code, unused imports.

## Reporting Bugs

Include:
- Browser + OS
- Steps to reproduce
- Expected vs actual behavior
- Console/network screenshots
- Server log snippet (`node Nifty_Option_Chain_Server.js`)

## Security

- `npm audit` runs in CI; fix via `npm audit fix` or upgrade `package.json`.
- CSP is strict (`default-src 'self'`, `connect-src 'self' + Worker origin`, no inline scripts allowed without the fetch patch). Do not weaken it.
- `_headers` injects `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY`, `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()`.

## License

MIT — see `LICENSE` if present. NSE data usage subject to NSE terms.