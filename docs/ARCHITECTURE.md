# Architecture — NIFTY Strategy Builder

## Overview

A Node.js/Express-backed browser strategy builder for NIFTY 50 options.
The UI is a single-page application rendered from monolithic HTML files
(2.6MB main builder, smaller variants for Ratio, Portfolio, Ladder, backtest).
All logic, styling, and assets are self-contained; the Node server only
serves static files and provides an NSE data bridge (option-chain endpoint,
historical CSV, chain health).

## Components

| Layer | Role |
|---|---|
| **Frontend** | Six HTML pages (`Nifty_Strategy_Builder.html`, `V2.html`, `Portfolio.html`, `ratio.html`, `ladder.html`, `backtest.html`). Each page contains inline `<script>` and `<style>` blocks, references vendored libs (`libs/chart.umd.min.js`, `libs/tailwind-play.min.js`), and uses relative `script src` paths so Pages serves them unchanged under `/NIFTY50/`. |
| **Server** | `Nifty_Option_Chain_Server.js` (Express, port 8765). Provides `/health`, `/api/option-chain`, `/api/history`, payload size guard, and CORS. In production a Cloudflare Worker (`cloudflare/worker.mjs`) proxies API calls so the free GitHub Pages site can make cross-origin requests. |
| **Math** | `payoff-math.js` (195KB): pure Black-Scholes pricing, Greeks (delta/theta/vega), POP/breakeven computation, margin/cost engine. All pricing functions are unit-tested (26/26 passing). |
| **Backtest** | `backtest-core.js` (98KB): rolling/historical backtest engine, strategy simulation, P&L aggregation, adjustment engine. Uses `historical-data.js` (2KB: Yahoo close rows) and `chain-data.csv`/`chain-data-daily.csv`. |
| **Python** | `nifty_quant/` directory: research backtests (ratio/ladder/safest/wing), sizing safety, optimizer genetic runs. Run via `python -m unittest nifty_quant.test_*`. |
| **Build/Deploy** | `scripts/build-pages.js`: transforms 6 HTML pages, rewrites `/api/*` → Worker origin, injects fetch patch + CSP header, minifies HTML (32% size reduction) and JS assets (Terser), creates `.gz`/`.br` compressed copies, and writes `_headers` security headers. Output goes to `_site/` (or custom outdir). GitHub Actions publishes `_site/` to GitHub Pages. |
| **Testing** | 570+ tests via `node:test` + Playwright (Chromium). 570/570 passing; lint (`eslint.config.js` flat config) and format (`prettier`) enforced in CI. |
| **CI/CD** | GitHub Actions: `npm ci`, `npm run lint`, `npm test`, `npm run audit:templates`, `npm run audit:live`. Publishes `_site/` as GitHub Pages; Cloudflare Worker on separate deployment. |
| **Data Sources** | NSE India (`www.nseindia.in` option-chain API, Yahoo CSV history). Cache TTL: 60s (expiry), 5s (chain). In-flight dedup per expiry. Fallback to `localStorage` cached snapshot on NSE failure. |

## Data Flow

```
Browser fetch('/api/option-chain')
  → Express server → NSE India API
    └─ 60s TTL cache per expiry
    └─ 5s TTL chain snapshot + in-flight dedup
    └─ If NSE fails → localStorage cached snapshot + status badge
  → JSON (records.data.underlyingValue, records, timestamp)
  → Bootstrap strategy params, populate strikes/expiry dropdowns
  → Re-render payoff chart, Greeks, analytics in real time
```

## Error Handling

- **Client**: AbortController timeout 10s; on failure, status badge shows `Connected/Refreshing/Delayed/Failed` with retry reason; skeleton loaders shown during fetch.
- **Server**: AbortController timeout 15s upstream; payload size guard (`MAX_PAYLOAD_BYTES` 64KB); graceful 403 on NSE 403; returns soft-200 envelope with `{ok:false, error}`.
- **Fallback**: `localStorage` cached chain data persists across reloads; stale/last-close prices marked `~`; user visibly warned.

## Caching Strategy

| Item | TTL | Storage |
|---|---|---|
| Expiry dates | 60s | server memory + `localStorage` |
| Option chain per expiry | 5s | server memory + `localStorage` |
| Historical CSV rows | per-build (static) | `_site/history/` |
| NSE chain snapshot | user session | `localStorage` |

## Tech Debt / Follow-ups

- [ ] Consider splitting the monolithic HTML into modular chunks (currently 49 scripts in builder, size-optimized via minification).
- [ ] Extract repeated risk-stat rendering into shared JS helpers shared across all 6 pages.
- [ ] Add server-side request logging + rate limiting beyond the existing payload guard.
- [ ] Move inline `style` attributes to CSS classes where parser-friendly; keep minimal inline for CSP compatibility.
- [ ] Evaluate bundler (esbuild/rollup) for future code-splitting and SRI on CDN libs.

## Status Summary

- **Core math**: stable, 26/26 unit tests passing; pricing verified against Black-Scholes.
- **Data bridge**: stable, 570/570 integration tests passing; NSE fallback and status-badge verified.
- **Pages build**: minified (32% HTML savings, ~22% JS+asset savings); compressed copies (.gz/.br) generated automatically; security headers (`_headers`) injected.
- **CI**: `npm run lint`, `npm run format`, and `npm test` all pass on every push/PR.
- **Deploy**: GitHub Pages (free) serves the built `_site/`; live chain via Cloudflare Worker proxy.

## Key Files (top-level)

| File | Purpose |
|---|---|
| `Nifty_Strategy_Builder.html` | Main builder SPA (49 scripts, 2.6MB raw, 1.7MB minified) |
| `Nifty_Option_Chain_Server.js` | Express + NSE bridge (port 8765) |
| `payoff-math.js` | Black-Scholes/Payoff/POP/Greeks math |
| `backtest-core.js` | Backtest simulation engine |
| `historical-data.js` | Yahoo CSV close-history rows |
| `scripts/build-pages.js` | Build-time transforms + minification + compression |
| `eslint.config.js` | Flat ESLint config (project-wide rules + ignores) |
| `.prettierrc.json` / `.prettierignore` | Prettier: `{singleQuote:true, semi:false, tabWidth:2, printWidth:100}` |
| `cloudflare/worker.mjs` | Cloudflare Worker for API proxy (Render/Heroku/local dev) |
| `Nifty_50_1-4_Ratio_Strategy_Builder.html` | Ratio strategy page |
| `Nifty_Portfolio.html` | Portfolio analytics page |
| `Nifty_Ladder_Simulator.html` | Ladder simulator page |
| `builder-dom.test.js` | 300+ Playwright-backed DOM integration tests |
| `payoff-math.test.js` | 26 pure-math unit tests |
| `cloudflare/worker.mjs` | Cloudflare Worker entry for API proxy |
| `package.json` | Scripts: `start`, `test`, `lint`, `format`, `build:pages`, `build:pages:min` |
| `package-lock.json` | Pinned dependency versions |