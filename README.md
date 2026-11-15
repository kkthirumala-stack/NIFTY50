# NIFTY Strategy Builder

A browser-based NIFTY options strategy builder with payoff analysis and an NSE option-chain data bridge. It is an educational tool, not investment advice, and it does not place orders.

## Run locally

1. Install Node.js 20 or newer.
2. Run `Run_Nifty_Strategy_Builder.bat`, or run `npm start` in this folder.
3. Open <http://127.0.0.1:8765/>.

Open <http://127.0.0.1:8765/portfolio> for the portfolio workbench. It combines editable NIFTY option legs, calculates combined expiry risk and scenarios, and saves named portfolios in the current browser. Saved portfolios are local to that browser and are not uploaded or synchronized.

## Free deployment from GitHub

This app needs a Node.js server for `/api/option-chain`; GitHub Pages alone only hosts static files and cannot run that server. The included `render.yaml` configures a free Render web service that serves both the page and its same-origin data API.

1. Create a GitHub repository and push the files in this project folder to it. Do not include `.env` files or credentials.
2. In Render, choose **New → Blueprint** and connect that GitHub repository.
3. Review the `nifty-strategy-builder` web service and deploy it using the free plan.
4. Open the Render URL after the deployment health check passes.

Render's free service may sleep when idle, so the first visit or NSE refresh can take longer. Live data availability depends on NSE access and may be limited outside market hours.

## Verification

Run `npm test` to execute the Node regression tests for the option-chain bridge and server behavior, including the portfolio route.
