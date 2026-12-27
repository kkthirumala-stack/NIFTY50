> **adjust95 provenance correction:** current `chain-data-daily.csv` = 485 obs days (2025-01-01→2026-12-18; 484 observed + 1 carried 2026-12-08; 0 interpolated), 108 Tuesday expiries — **Tuesdays before Sep-2025 are synthetic** (NSE weekly expiry was Thursday until Sep-2025); last ~15 trading days appended from chain snapshots/Yahoo, **not** bhavcopies. Sections below describing older files/interpolation are historical and do not describe the shipped daily CSV. Costs include no income tax ('after full costs (no income tax)').

# NIFTY Historical Data Guide

## What is in this folder

| File | Rows | Description |
|------|------|-------------|
| `chain-data.csv` | 93 | Weekly expiry snapshots, NSE bhavcopy (Tue 2025-01-07 → 2026-11-17) |
| `chain-data-daily.csv` | 486 | Business-day series derived from the weekly data (see below) |
| `2025-2026/chain-data.csv` | 93 | Same as above, kept as the authoritative source copy |
| `2025-2026/chain-data.json` | 93 | Same data in JSON format |

---

## chain-data.csv – columns

| Column | Example | Notes |
|--------|---------|-------|
| `date` | 2025-01-07 | Tuesday expiry date (YYYY-MM-DD) |
| `expiry` | 2025-01-07 | Same as date – each row is the settlement day |
| `spot` | 23707.9 | NIFTY index close from the bhavcopy UndrlygPric field |
| `ce_iv` | 15.24 | ATM straddle IV in percent, derived from (ATM CE + ATM PE) close prices |
| `pe_iv` | 15.24 | Same as ce_iv for weekly data (straddle-based IV has no skew at this resolution) |

**Missing weeks (5):** 2026-03-03, 2026-03-31, 2026-04-14, 2026-10-20, 2026-11-10 are absent because that Tuesday's NSE bhavcopy had no NIFTY options with 3–60 DTE, or the IV solver did not converge. The backtest engine linearly interpolates between neighbours for these gaps.

---

## chain-data-daily.csv – columns

| Column | Example | Notes |
|--------|---------|-------|
| `date` | 2025-01-08 | Business day (Mon-Fri) |
| `expiry` | 2025-01-14 | The Tuesday expiry this week settles to |
| `spot` | 23654.3 | Intra-week synthetic spot (GBM bridge, see caveat below) |
| `ce_iv` | 13.80 | Call-side IV in percent (slight discount to pe_iv) |
| `pe_iv` | 14.05 | Put-side IV in percent (slight premium, reflects skew) |
| `source` | interpolated | `observed` = actual bhavcopy; `interpolated` = synthetic |

**Important caveat:** Only the 93 `observed` rows contain real NSE data. The 388 `interpolated` rows are a GBM bridge between adjacent Tuesday closes, seeded from the weekly return, with realistic daily noise. Intra-week spot paths are synthetic and should not be treated as historical closes.

---

## Data quality notes

- **Realised vol (ann.):** 14.2% from the weekly series; 11.8% from the synthetic daily series (the bridge under-estimates tails).
- **Mean IV:** 13.1% – slightly below realised vol over this period (unusual; normally IV > RV).
- **IV range:** 7.57%–28.39%. The low December 2025 values (7.57%, 7.81%, 7.60%) are real: year-end holiday lull.
- **IV outlier fixed:** 2026-08-04 had an implied DTE of 2.6 days (fetcher grabbed the wrong expiry option). IV was corrected by linear interpolation from neighbours.
- **Large spot moves:**
  - 2026-03-10: −4.68% (global tariff shock)
  - 2026-04-21: +6.09%
  - 2026-11-03: +4.56%
  - 2026-11-17: +6.41%

---

## Strategy backtest summary (ground-truth weekly settlement)

Using stored IV priced at 7-day DTE, settled at next Tuesday's spot:

| Strategy | Trades | Win rate | Avg P&L | Worst trade | Total |
|----------|--------|----------|---------|-------------|-------|
| Short ATM Straddle | 92 | 58.7% | ₹973 | −₹74,923 | ₹89,471 |
| Iron Condor ±400/±800 | 92 | 68.5% | ₹129 | −₹21,881 | ₹11,914 |
| Short ATM Put | 92 | 64.1% | ₹1,085 | −₹60,880 | ₹99,801 |
| Bull Call Spread +0/+200 | 92 | 39.1% | −₹400 | −₹5,993 | −₹36,840 |

*Includes ₹20 brokerage + ₹0.5 slippage per unit per leg. Excludes STT/GST.*

---

## How to refresh the data

Network access is required (requires `node` and internet).

```bash
# Fetch all Tuesdays from 2025-01-01 to today (weekly mode):
node scripts/fetch-nifty-history.js weekly 2025-01-01 2026-12-31

# Monthly mode (last Tuesday of each month only):
node scripts/fetch-nifty-history.js monthly 2025-01-01 2026-12-31
```

The fetcher downloads NSE bhavcopy ZIP files from `nsearchives.nseindia.com`, extracts the daily option settlement prices, and writes `2025-2026/chain-data.csv` and `chain-data.json`. Copy the output over `chain-data.csv` to update the app.

After refreshing, re-run `npm test` to verify the new data passes all checks.

---

## Column name aliases accepted by the app

The CSV parser accepts many column name variants:

| Field | Accepted names |
|-------|---------------|
| Date | `date`, `tradedate`, `tradedt`, `observationdate`, `timestamp`, `datetime` |
| Spot | `spot`, `spotprice`, `underlying`, `underlyingvalue`, `indexclose` |
| IV | `iv`, `atmiv`, `impliedvolatility`, `ceiv`, `calliv`, `peiv`, `putiv` |
| Expiry | `expiry`, `expirydate`, `expirydt`, `expiration` |
| Source | `source`, `datasource`, `spotSource` |

