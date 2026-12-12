# Claude Code Review — paste-ready prompt (for claude.ai free)

How to use: open https://claude.ai (free plan, Sonnet model), start a new chat, paste the prompt
below, then attach these files (in this order, as many as the free limits allow):
`payoff-math.js`, `backtest-core.js`, `Nifty_Option_Chain_Server.js`, `src/api/gateway.js`,
`src/services/pricing.js`. If attachments are too large, paste `payoff-math.js` first and ask
for a follow-up review of each remaining file in subsequent messages in the same chat.

---

You are a senior code reviewer. Review the attached JavaScript source files from a NIFTY 50
options strategy builder/backtester (Node server + shared pricing/backtest engine).

Focus on: correctness bugs (Black-Scholes, payoff, costs, margin, backtest logic),
lookahead/data bugs in backtests, security issues (injection, path traversal, rate limiting,
error leakage), concurrency/robustness, and performance risks in request paths.

Already fixed in recent commits (do NOT re-report): date-era STT via sttRatesForDate
(options 0.0625% pre-Oct-2024, 0.10% to Mar-2026, 0.15% from Apr-2026; futures lower);
IPFT-inclusive exchange rate (options 0.03553%, futures 0.00183%) and futures stamp duty;
lot-size-by-expiry helper (75 to 30-Dec-2025 expiry, 65 after); CORS allowlist (loopback/file/
same-origin/Render domain) plus per-IP rate limiter and legs caps in the prod server;
repo-root static serving removed from the Express gateway; gateway /api/market/sync
fail-closed auth; seeded Monte Carlo in backtest-core; margin scaled by net short qty with
exposure only on short/futures lots; graceful shutdown; generic 500s (crafted 4xx preserved);
spotAtDate no longer backfills future observations; parseCsv keeps closest-to-ATM IV row and
ignores stale zero closes on ITM legs; conditional-leg friction lands on the trigger day;
historical/rolling pricing uses actual entry-to-expiry tenor; scenario entry pricing uses the
pricing observation's tenor (entryIso); Classic synthetic (no-CSV) spot/exit/snapshot draws
are seeded per expiry+spot for reproducibility; Classic paper-trade stats delegate to the
shared computePayoffStats.

Output: ranked findings (max 12). Each: severity (critical/high/medium/low), file + function,
concrete failure scenario with example values where possible, minimal fix. Mark anything you
inferred but could not confirm from the code as UNCONFIRMED. End with a short list of things
that look correct. Be specific; no generic advice.
