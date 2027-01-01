# NIFTY Strategy Builder

A browser-based NIFTY options strategy builder with payoff analysis and an NSE option-chain data bridge. It is an educational tool, not investment advice, and it does not place orders.

## Run locally

1. Install Node.js 20 or newer.
2. Run `npm ci` and then `npm start` in this folder. Chart.js is vendored under `libs/` and served same-origin by the web server.
3. Open <http://127.0.0.1:8765/>.

Open <http://127.0.0.1:8765/portfolio> for the portfolio workbench. It combines editable NIFTY option legs, calculates combined expiry risk and scenarios, and saves named portfolios in the current browser. Saved portfolios are local to that browser and are not uploaded or synchronized.

## Gemini layout review

Open <http://127.0.0.1:8765/gemini-review> for a one-click layout review. On Windows, run `.\scripts\set-gemini-api-key.ps1` in PowerShell once and enter your key at the secure prompt. The script saves it as a Windows user environment variable; restart the terminal and local server afterward. The app captures fixed-size screenshots of the Strategy Builder, Portfolio, and Options Simulator in memory and sends them to Google Gemini only after you click **Capture and review**. The local server sends the key to Google as the Gemini request credential; the browser never receives it, and screenshots are not saved locally. This feature is restricted to localhost and is disabled on the public GitHub Pages site. The environment variable is readable by other processes running as your Windows user, so do not configure it on a shared account. Google's API quotas or billing may apply.

Create a Gemini API key in <https://aistudio.google.com/apikey>. If Playwright Chromium is not installed, run `npm run install:pw` in the project folder. The review uses Google's Gemini Interactions API, tries `gemini-3.8-flash` first, and falls back once to `gemini-3.6-flash` if the first model is overloaded or times out. Google processes the screenshots and prompt under its API terms.

## Quick start

- **Option simulator:** Choose Beginner mode in the builder to keep optional analysis out of the way. Open Historical Options Simulator, select an entry date, expiry, and strategy, then run. It uses observed daily spot/IV and exact NSE option closes when available; unmatched marks are model-priced and reported. Validated strategy profit targets are prefilled and can be overridden; optional stop loss is off unless set. Rules are checked on every observed daily mark, with gross P&L thresholds based on absolute net entry premium. The replay is EOD history, not intraday execution or a forecast.
- **Daily backtest:** Open Day-by-Day Backtest, choose a start date and expiry, then run. Advanced pricing, risk, and Monte Carlo settings are optional.
- **Expiry backtest:** Every strategy is replayed on official NSE option closes, one trade per monthly expiry, with its own stop and add-on rules; the totals equal the strategy cards. A strike that did not trade is priced from its traded neighbours on the same day and expiry. If the price file cannot load, estimates are used and labelled. To import a local CSV, include `Date` and `Spot`, plus optional `Expiry`, `IV`, `Strike`, `Option Type`, and `Close` columns.

## Understand backtest results

- **Daily simulator:** Open Day-by-Day Backtest from the builder after loading a strategy, or visit <http://127.0.0.1:8765/backtest>. It replays observed daily spot/IV and uses matching NSE option closes; unmatched marks are model-priced. The historical builder replay requires data to load and does not invent a spot path. Monte Carlo paths are always synthetic. The end date is a weekday expiry, options settle to intrinsic, and full trading costs are included. Weekends are skipped; exchange holidays without an observed row carry the prior close.
- **Expiry backtest:** The app loads observed NIFTY spot/IV history and, when available, actual NSE option contract closes. Historical entry/mark prices use a quote only when date, expiry, strike, and CE/PE all match; unavailable contracts are model-priced and reported as model/mixed coverage. Expiry settlement uses the observed index close and intrinsic value. To import a local CSV, include `Date` and `Spot`, plus optional `Expiry`, `IV`, `Strike`, `Option Type`, and `Close` columns.
- **Coverage:** Historical backtests use daily EOD data only; intraday execution is not represented. Expiry settlement requires an exact expiry-day spot observation. Some entry-date lookups may use a prior close within four calendar days. Option closes are actual NSE bhavcopy values only for matching contracts; missing quotes are model-priced and identified in the result status. Imported data stays in browser memory until the page closes or it is removed.
- **NSE option history:** Run `npm run history:options -- 2024-01-01` to retrieve NIFTY CE/PE bhavcopies through today and build `history/nifty-option-history.csv.gz` plus its metadata. The importer is resumable; use `npm run history:options -- 2024-01-01 2026-12-04 --retry-missing` to retry dates previously unavailable from the archive. It includes NIFTY CE/PE contracts with positive traded volume, and retains official daily closes, expiry, strike, spot, and volume. These are EOD observations, not intraday quotes or guaranteed executable fills. A missing contract/date is never fabricated; the backtest reports model prices where an exact observed close is unavailable. Regenerate the asset before deployment to refresh its end date.
- **Daily NSE closes:** `npm run history:update` adds the trading days since the last run to `history/options-YYYY-MM.csv.gz` (one file per month, listed in `history/options-index.json`). The `Add NSE closing prices` workflow runs it every weekday evening and redeploys the site. The main file never changes, so the published figures can be reproduced. If NSE refuses the download the run fails and nothing is saved.
- **Trade signal:** `scripts/research_optimizer.py` trades 320 call-ratio positions on real closes and tests the choice without hindsight; `trade-optimizer.js` prices the good ones now, runs them through 2,000 simulated markets and sizes them. `real-prices.test.js` checks the figures with a second engine.

## Free deployment: GitHub Pages + Cloudflare Worker

The public website is hosted on **GitHub Pages**. Pages serves the static HTML, JavaScript, CSS, and historical snapshots; the **Cloudflare Worker** in `cloudflare/worker.mjs` provides the browser-facing live NSE option-chain and quote API. GitHub Pages cannot run the Node.js API server itself.

1. In the repository settings, set **Pages → Build and deployment → Source** to **GitHub Actions**.
2. Deploy the Worker from the repository's `cloudflare/` folder with `npx wrangler login` and `npx wrangler deploy`. The included `cloudflare/wrangler.toml` configures the Worker name and allowed browser origins.
3. Set the GitHub Actions repository variable `NIFTY_API_ORIGIN` to the Worker HTTPS origin (for example, `https://nifty-api.<your-subdomain>.workers.dev`). Do not include an API path or trailing slash.
4. Push to `main`. The `pages.yml` workflow builds the static site, injects the Worker origin, and deploys the Pages artifact. The validation workflow separately runs browser and strategy checks.
5. Verify the deployed site's `/health` API through the configured Worker and confirm that option-chain responses report their freshness honestly. NSE may block or delay requests from some network locations; the UI must show stale/unavailable states rather than label old data as live.

The current Worker ports the public GET endpoints for health, NIFTY option-chain, and quotes. AI/recommendation POST endpoints are not ported to the Worker yet; those features should remain clearly marked unavailable rather than silently implying that they ran.

## Verification

Run `npm test` for HTTP routes, option-chain error handling, payoff calculations, historical data handling, simulation accounting, and page-load checks (Playwright). Run `npm run test:local` to verify every served page loads with zero JS errors and no document-level horizontal overflow at mobile widths. `npm run audit:templates` checks the checked-in snapshot; `npm run audit:live` extracts and audits the actual runtime strategy catalogues from the main builder and the ratio builder. The Python sizing safety tests run with `python -m unittest nifty_quant.test_sizing_safety nifty_quant.test_backtest_costs`. These checks run in GitHub Actions and do not establish historical execution or future profitability.

## Optional Gemini analysis

The public web service does not enable Gemini features by default; the layout review above is localhost-only and disabled in production. Configure a fresh `GEMINI_API_KEY` in the service environment only (never in Git) if you intend to send screenshots to Google and have permission to spend the provider quota. Set provider-side quotas appropriate for a public endpoint.
