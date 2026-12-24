# NIFTY Strategy Builder

A browser-based NIFTY options strategy builder with payoff analysis and an NSE option-chain data bridge. It is an educational tool, not investment advice, and it does not place orders.

## Run locally

1. Install Node.js 20 or newer.
2. Run `npm ci` and then `npm start` in this folder. Chart.js is vendored under `libs/` and served same-origin by the web server.
3. Open <http://127.0.0.1:8765/>.

Open <http://127.0.0.1:8765/portfolio> for the portfolio workbench. It combines editable NIFTY option legs, calculates combined expiry risk and scenarios, and saves named portfolios in the current browser. Saved portfolios are local to that browser and are not uploaded or synchronized.

## Gemini layout review

Open <http://127.0.0.1:8765/gemini-review> for a one-click layout review. On Windows, run `.\scripts\set-gemini-api-key.ps1` in PowerShell once and enter your key at the secure prompt. The script saves it as a Windows user environment variable; restart the terminal and local server afterward. The app captures fixed-size screenshots of the Strategy Builder, Portfolio, and Options Simulator in memory and sends them to Google Gemini only after you click **Capture and review**. The local server sends the key to Google as the Gemini request credential; the browser never receives it, and screenshots are not saved locally. This feature is restricted to localhost and is disabled in production/Render. The environment variable is readable by other processes running as your Windows user, so do not configure it on a shared account. Google's API quotas or billing may apply.

Create a Gemini API key in <https://aistudio.google.com/apikey>. If Playwright Chromium is not installed, run `npm run install:pw` in the project folder. The review uses Google's Gemini Interactions API, tries `gemini-3.8-flash` first, and falls back once to `gemini-3.6-flash` if the first model is overloaded or times out. Google processes the screenshots and prompt under its API terms.

## Quick start

- **Option simulator:** Choose Beginner mode in the builder to keep optional analysis out of the way. Open Historical Options Simulator, select an entry date, expiry, and strategy, then run. It uses observed daily spot/IV and exact NSE option closes when available; unmatched marks are model-priced and reported. Validated strategy profit targets are prefilled and can be overridden; optional stop loss is off unless set. Rules are checked on every observed daily mark, with gross P&L thresholds based on absolute net entry premium. The replay is EOD history, not intraday execution or a forecast.
- **Daily backtest:** Open Day-by-Day Backtest, choose a start date and expiry, then run. Advanced pricing, risk, and Monte Carlo settings are optional.
- **Expiry backtest:** Choose a strategy and timeframe, then run the backtest. Cadence, lot size, profit target, and stop loss are under Advanced settings.

## Understand backtest results

- **Daily simulator:** Open Day-by-Day Backtest from the builder after loading a strategy, or visit <http://127.0.0.1:8765/backtest>. It replays observed daily spot/IV and uses matching NSE option closes; unmatched marks are model-priced. The historical builder replay requires data to load and does not invent a spot path. Monte Carlo paths are always synthetic. The end date is a weekday expiry, options settle to intrinsic, and full trading costs are included. Weekends are skipped; exchange holidays without an observed row carry the prior close.
- **Expiry backtest:** The app loads observed NIFTY spot/IV history and, when available, actual NSE option contract closes. Historical entry/mark prices use a quote only when date, expiry, strike, and CE/PE all match; unavailable contracts are model-priced and reported as model/mixed coverage. Expiry settlement uses the observed index close and intrinsic value. To import a local CSV, include `Date` and `Spot`, plus optional `Expiry`, `IV`, `Strike`, `Option Type`, and `Close` columns.
- **Coverage:** Historical backtests use daily EOD data only; intraday execution is not represented. Expiry settlement requires an exact expiry-day spot observation. Some entry-date lookups may use a prior close within four calendar days. Option closes are actual NSE bhavcopy values only for matching contracts; missing quotes are model-priced and identified in the result status. Imported data stays in browser memory until the page closes or it is removed.
- **NSE option history:** Run `npm run history:options -- 2024-01-01` to retrieve NIFTY CE/PE bhavcopies through today and build `history/nifty-option-history.csv.gz` plus its metadata. The importer is resumable; use `npm run history:options -- 2024-01-01 2026-12-04 --retry-missing` to retry dates previously unavailable from the archive. It includes NIFTY CE/PE contracts with positive traded volume, and retains official daily closes, expiry, strike, spot, and volume. These are EOD observations, not intraday quotes or guaranteed executable fills. A missing contract/date is never fabricated; the backtest reports model prices where an exact observed close is unavailable. Regenerate the asset before deployment to refresh its end date.

## Free deployment from GitHub

This app needs a Node.js server for `/api/option-chain`; GitHub Pages alone only hosts static files and cannot run that server. The included `render.yaml` configures a free Render web service that serves both the page and its same-origin data API.

1. Create a GitHub repository and push the files in this project folder to it. Do not include `.env` files or credentials.
2. In Render, choose **New → Blueprint** and connect that GitHub repository.
3. Review the `nifty-strategy-builder` web service and deploy it using the free plan.
4. The Blueprint targets `main` and uses `autoDeployTrigger: checksPass`: after the service is linked and the Blueprint is synced, Render deploys main-branch commits only after the repository's GitHub checks pass.
5. Open the Render URL after the deployment health check passes.

Render's free service may sleep when idle, so the first visit or NSE refresh can take longer. Live data availability depends on NSE access and may be limited outside market hours. A GitHub merge alone cannot prove that Render is connected; confirm the service's Deploys page shows the new commit.

## Verification

Run `npm test` for HTTP routes, option-chain error handling, payoff calculations, historical data handling, simulation accounting, and page-load checks (Playwright). Run `npm run test:local` to verify every served page loads with zero JS errors and no document-level horizontal overflow at mobile widths. `npm run audit:templates` checks the checked-in snapshot; `npm run audit:live` extracts and audits the actual runtime strategy catalogues from the main builder and the ratio builder. The Python sizing safety tests run with `python -m unittest nifty_quant.test_sizing_safety nifty_quant.test_backtest_costs`. These checks run in GitHub Actions and do not establish historical execution or future profitability.

## Optional Gemini analysis

The public web service does not enable Gemini features by default; the layout review above is localhost-only and disabled in production. Configure a fresh `GEMINI_API_KEY` in the service environment only (never in Git) if you intend to send screenshots to Google and have permission to spend the provider quota. Set provider-side quotas appropriate for a public endpoint.
