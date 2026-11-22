# ARCHITECTURE REVIEW — NIFTY Strategy Builder

_Last updated: 2026-11-21 (continuous-audit cycle 1)_

## Overview

Single-page application (`Nifty_Strategy_Builder.html`) + local NSE data bridge (`Nifty_Option_Chain_Server.js`, Node.js, port 8765). Backtest/analytics math extracted to `payoff-math.js` (with 21+ unit tests).

## Components

| Layer | File | Role |
|-------|------|------|
| UI | `Nifty_Strategy_Builder.html` | Single-file SPA: strategy builder, payoff chart, AI bots, analytics, backtester, paper trading |
| Backend | `Nifty_Option_Chain_Server.js` | Node.js HTTP server; `/health`, `/api/option-chain` with NSE India integration + caching |
| Math | `payoff-math.js` | Pure payoff/Black-Scholes/POP/breakeven math; unit-tested |
| Portfolio | `Nifty_Portfolio.html` | Separate portfolio view served at `/portfolio` |
| Tests | `Nifty_Option_Chain_Server.test.js`, `payoff-math.test.js` | 26/26 passing |

## Data Flow

```
Browser ──fetch('/api/option-chain')──▶ Node bridge ──▶ NSE India API (www.nseindia.in)
   ▲                                                    │
   └──────── JSON (records.data) ◀──── cache(60s expiry / 5s chain) + dedup ◀─┘
```

## Caching

- Expiry dates: 60s TTL.
- Option chain: 5s TTL per expiry.
- In-flight request dedup (single-flight per expiry).

## Error Handling

- AbortController timeout (10s client-side; 15s server-side upstream).
- Falls back to `localStorage` cached snapshot on failure.
- Status badge reports Connected / Refreshing / Delayed / Failed + retry via Refresh NSE data button.
- Skeleton loaders shown during fetch; hidden in `finally`.

## Tech Debt / Follow-ups

- [ ] Consider splitting `Nifty_Strategy_Builder.html` into modules (currently ~700 KB single file).
- [ ] Extract repeated risk-stat rendering into shared helpers.
- [ ] Add server-side rate limiting + request logging beyond console.
- [ ] Move inline styles to CSS classes where missing.

## Current Status

- Core math: stable, tested.
- Data bridge: stable, tested, live via `.in` domain.
- UI/UX: being hardened per bug tracker (BUG-004/005/006/011/012/013/014/015).