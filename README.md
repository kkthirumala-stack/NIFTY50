# NIFTY Strategy Builder

A browser-based NIFTY options strategy builder with payoff analysis and an NSE option-chain data bridge. It is an educational tool, not investment advice, and it does not place orders.

## Run locally

1. Install Node.js 20 or newer.
2. Run `npm ci` and then `npm start` in this folder. The web server serves the installed Chart.js bundle from the same origin.
3. Open <http://127.0.0.1:8765/>.

Open <http://127.0.0.1:8765/portfolio> for the portfolio workbench. It combines editable NIFTY option legs, calculates combined expiry risk and scenarios, and saves named portfolios in the current browser. Saved portfolios are local to that browser and are not uploaded or synchronized.

## Understand backtest results

- **Daily simulator:** Open Day-by-Day Backtest from the builder after loading a strategy, or visit <http://127.0.0.1:8765/backtest>. Without imported data, the daily path is synthetic. Monte Carlo paths are always synthetic. Options settle to intrinsic on the modeled expiry. Fees depend on the selected cost mode, and weekends are skipped; exchange holidays are not modeled.
- **Expiry backtest:** No CSV means synthetic spots and model dates. No bundled dataset is automatically treated as verified market history. To use observed NIFTY spots, import a local CSV with `Date` and `Spot`, plus optional `Expiry` and `IV` in percent (for example, `14.5`). Use `YYYY-MM-DD`, `DD/MM/YYYY`, or `DD-Mon-YYYY` dates. Supply actual contract dates in `Expiry` if you need to avoid inferred model schedules. Use consistent daily snapshots and use ATM IV when supplied.
- **Coverage:** The expiry backtest uses only observations on or before the required date, up to four calendar days old. An expiry settlement requires the exact expiry-day observation. Missing coverage and intraday-only trades are skipped. Prices are modeled from those observations, not actual option fills. A historical CSV stays in memory until the page closes or the data is removed.

## Free deployment from GitHub

This app needs a Node.js server for `/api/option-chain`; GitHub Pages alone only hosts static files and cannot run that server. The included `render.yaml` configures a free Render web service that serves both the page and its same-origin data API.

1. Create a GitHub repository and push the files in this project folder to it. Do not include `.env` files or credentials.
2. In Render, choose **New → Blueprint** and connect that GitHub repository.
3. Review the `nifty-strategy-builder` web service and deploy it using the free plan.
4. Open the Render URL after the deployment health check passes.

Render's free service may sleep when idle, so the first visit or NSE refresh can take longer. Live data availability depends on NSE access and may be limited outside market hours.

## Verification

Run `npm test` for HTTP routes, option-chain error handling, payoff calculations, historical data handling, and simulation accounting. Install Chromium with `npx playwright install chromium`, then run `npm run test:browser` for core user flows with a fixed option-chain fixture. Both suites run in GitHub Actions. These checks do not establish historical execution or future profitability.

## Optional Gemini analysis

The public web service does not enable Gemini analysis by default. Only enable it if you intend to send position data to Google and have permission to spend the provider quota. Configure a fresh `GEMINI_API_KEY`, a supported `GEMINI_MODEL`, and `GEMINI_ANALYSIS_ENABLED=true` in the service environment, never in Git. Set provider-side quotas appropriate for a public endpoint; the application also has a per-process request limit.
