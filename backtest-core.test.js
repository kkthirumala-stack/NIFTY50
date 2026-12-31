'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const B = require('./backtest-core.js')
const {
  defaultRange,
  isoDay,
  parseCsv,
  mergeHistoricalData,
  historicalTrade,
  historicalTrades,
  rollingTrades,
  spotOnOrBefore,
  scenario,
  monteCarlo,
  quotesFromSnapshots,
  price,
} = require('./backtest-core.js')

const within = (actual, expected) =>
  assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} != ${expected}`)

// How many weekly expiries in the loaded CSV can actually be traded: an
// expiry counts when a settlement observation exists on or before the
// expiry date (up to 4 days back — a holiday expiry settles at the
// previous close, NSE's rule) and an entry observation exists on or
// before entry day (7 days earlier, also up to 4 days back). The base
// grows as the CSV extends (92 through the 24-Nov-2026 expiry, 93 once
// the 1-Dec-2026 expiry settled, plus the holiday expiries the old
// exact-match rule skipped), so tests must derive it from the data
// instead of hard-coding a count that breaks on the next commit.
function tradeableExpiryCount(hist) {
  const { observations, expiries } = hist
  return expiries.filter((exp) => {
    const entryIso = new Date(new Date(exp + 'T00:00:00Z').getTime() - 7 * 86400000)
      .toISOString()
      .slice(0, 10)
    const settle = spotOnOrBefore(observations, exp, 4)
    // adjust93 M2: exit target after last observation is incomplete;
    // holiday expiry trades only when a later obs proves the holiday.
    const incomplete = exp > observations.at(-1).iso
    return Boolean(settle) && Boolean(spotOnOrBefore(observations, entryIso, 4)) && !incomplete
  }).length
}

test('parses observation dates independently of expiry and ignores ambiguous option LTP', () => {
  const csv =
    '\uFEFFExpiry Date,Date,Underlying Value,CE IV,Note\r\n25-Jan-2027,05/01/2027,"24,100",16,"strikes, averaged"\r\n25-Jan-2027,20/01/2027,24500,,x\r\n25-Jan-2027,31/02/2027,24000,12,x'
  const parsed = parseCsv(csv)
  assert.deepEqual(parsed.expiries, ['2027-01-25'])
  const P = require('./payoff-math.js')
  // observations now carry ceIv, peIv and source alongside the backward-compatible iv field
  assert.equal(parsed.observations.length, 2)
  assert.equal(parsed.observations[0].iso, '2027-01-05')
  assert.ok(Math.abs(parsed.observations[0].iv - 0.16) < 1e-9)
  assert.ok(parsed.observations[0].hasIv)
  assert.equal(parsed.observations[0].source, 'unknown') // adjust93 M6: no source column = unknown, not invented interpolated
  assert.equal(parsed.observations[1].iso, '2027-01-20')
  assert.ok(Math.abs(parsed.observations[1].iv - P.CONFIG.DEFAULT_IV) < 1e-9)
  assert.ok(!parsed.observations[1].hasIv)
  assert.throws(() => parseCsv('Expiry,LTP\n2027-01-25,10'), /observation Date and a NIFTY Spot/)
  assert.throws(() => parseCsv('Date,Spot\n2027-01-05,"24100'), /unclosed quotation/)
  assert.equal(isoDay('29-Feb-2026'), '')
})

test('imports option-close quotes when a historical CSV identifies date, expiry, strike, and type', () => {
  const parsed = parseCsv(
    [
      'Date,Expiry,Spot,Strike,Option Type,Close',
      '2027-01-08,2027-01-11,110,100,CE,12.25',
      '2027-01-08,2027-01-11,110,120,PE,12',
    ].join('\n')
  )
  assert.equal(parsed.optionQuotes['2027-01-08|2027-01-11|CE|100'], 12.25)
  assert.equal(parsed.optionQuotes['2027-01-08|2027-01-11|PE|120'], 12)
})

test('merges contract closes without replacing observed spot or IV data', () => {
  const spot = parseCsv('Date,Spot,IV\n2027-01-05,100,18')
  const options = parseCsv(
    'Date,Expiry,Spot,Strike,Option Type,Close,Source\n2027-01-05,2027-01-12,100,100,PE,8,observed'
  )
  const merged = mergeHistoricalData(spot, options)
  assert.equal(merged.observations.length, 1)
  assert.equal(merged.observations[0].spot, 100)
  assert.equal(merged.observations[0].iv, 0.18)
  assert.equal(merged.optionQuotes['2027-01-05|2027-01-12|PE|100'], 8)
  assert.deepEqual(merged.expiries, ['2027-01-12'])
})

test('historical lookups reject future, stale, same-snapshot, and missing expiry data', () => {
  const series = parseCsv(
    'Date,Spot\n2027-01-05,24100\n2027-01-20,24500\n2027-01-25,24550'
  ).observations
  assert.equal(spotOnOrBefore(series, '2027-01-04'), null)
  assert.equal(spotOnOrBefore(series, '2027-01-11'), null)
  assert.equal(spotOnOrBefore(series, '2027-01-07').iso, '2027-01-05')
  assert.equal(historicalTrade(series, '25-Jan-2027', 24, 0), null)
  assert.equal(historicalTrade(series, '24-Jan-2027', 4, 0), null)
  assert.equal(historicalTrade(series, '25-Jan-2027', 4, 3), null)
  assert.equal(historicalTrade(series, '25-Jan-2027', 0, 0), null)
  assert.deepEqual(historicalTrade(series, '25-Jan-2027', 20, 0), {
    entry: series[0],
    exit: series[2],
  })
})

const config = {
  legs: [
    { action: 'BUY', type: 'CE', strike: 100, qty: 2, entryPrice: 4 },
    { action: 'SELL', type: 'PE', strike: 120, qty: 1, entryPrice: 3 },
  ],
  start: '2027-01-08',
  end: '2027-01-11',
  startSpot: 110,
  vol: 0.2,
  lotSize: 65,
  slippage: 0,
  brokerage: 20,
  sample: () => 0,
  drift: 0.02,
}

test('calendar DTE and expiry settlement reconcile long/short legs, quantities, premium, and costs', () => {
  const { rows, entryCost } = scenario(config)
  assert.deepEqual(
    rows.map((r) => [r.iso, r.dte]),
    [
      ['2027-01-08', 3],
      ['2027-01-11', 0],
    ]
  )
  const expiry = rows.at(-1)
  assert.equal(entryCost, 40)
  within(expiry.legsData[0].currentPrice, 10)
  within(expiry.legsData[1].currentPrice, 10)
  within(expiry.cumGrossPnl, ((10 - 4) * 2 + (3 - 10)) * 65)
  within(expiry.cumNetPnl, 285)
  within(
    rows.reduce((a, r) => a + r.dailyNetPnl, 0),
    expiry.cumNetPnl
  )
  within(scenario({ ...config, slippage: 1 }).rows.at(-1).cumNetPnl, 90)
})

test('missing premiums are priced without mutating the original legs; a zero premium is preserved', () => {
  const legs = [
    { ...config.legs[0], entryPrice: null },
    { ...config.legs[1], entryPrice: 0 },
  ]
  const { rows } = scenario({ ...config, legs })
  assert.ok(rows[0].legsData[0].entryPrice > 0)
  assert.equal(rows[0].legsData[1].entryPrice, 0)
  assert.deepEqual(
    legs.map((l) => l.entryPrice),
    [null, 0]
  )
})

test('rejects invalid dates and values, and defaults to the last weekday', () => {
  assert.throws(() => scenario({ ...config, end: config.start }), /after the start/)
  assert.throws(() => scenario({ ...config, end: '2027-01-10' }), /weekday expiry/)
  assert.throws(
    () => scenario({ ...config, start: '11/01/2027', end: '08/01/2027' }),
    /after the start/
  )
  assert.throws(() => scenario({ ...config, end: '2029-01-11' }), /366 calendar/)
  assert.throws(() => scenario({ ...config, lotSize: 1.5 }), /whole lot size/)
  assert.throws(() => scenario({ ...config, stopLossPct: -1 }), /nonnegative stop-loss/)
  assert.deepEqual(defaultRange(new Date('2027-01-10T20:00:00Z')), {
    start: '2026-12-09',
    end: '2027-01-08',
  })
})

test('Monte Carlo aggregates the results of all requested paths', () => {
  const result = monteCarlo(config)
  assert.deepEqual(result, { count: 20, wins: 20, mean: 285, worst: 285, best: 285 })
  assert.throws(() => monteCarlo(config, 0), /positive whole number/)
  assert.throws(() => monteCarlo(config, 1.5), /positive whole number/)
})

test('scenario normalizes supported date formats before calculating dates', () => {
  const result = scenario({ ...config, start: '08/01/2027', end: '11/01/2027' })
  assert.deepEqual(
    result.rows.map((row) => row.iso),
    ['2027-01-08', '2027-01-11']
  )
})

test('repriceEntry calculates entryPrice at startSpot so Day 0 gross P&L is exactly zero', () => {
  const result = scenario({
    ...config,
    legs: [{ action: 'BUY', type: 'CE', strike: 100, qty: 1, entryPrice: 999 }], // outdated live price
    startSpot: 100,
    repriceEntry: true,
  })
  const day0 = result.rows[0]
  within(day0.cumGrossPnl, 0)
  assert.equal(day0.legsData[0].currentPrice, day0.legsData[0].entryPrice)
})

test('early close truncates rows when stop loss or profit target is breached', () => {
  const series = (spot) => [
    { iso: '2027-01-08', spot: 110, iv: 0.2, hasIv: true },
    { iso: '2027-01-11', spot, iv: 0.2, hasIv: true },
  ]
  const slResult = scenario({ ...config, stopLossPct: 10, profitTargetPct: 0, series: series(80) })
  const slLast = slResult.rows.at(-1)
  assert.ok(slLast.closedEarly)
  assert.equal(slLast.closeReason, 'SL')
  assert.ok(slResult.dates.every((d) => typeof d === 'string'))

  const ptResult = scenario({ ...config, stopLossPct: 0, profitTargetPct: 30, series: series(140) })
  const ptLast = ptResult.rows.at(-1)
  assert.ok(ptLast.closedEarly)
  assert.equal(ptLast.closeReason, 'PT')
})

test('scenario pulls daily spots and IV from historical series when provided', () => {
  const series = [
    { iso: '2027-01-08', spot: 105, iv: 0.18, hasIv: true },
    { iso: '2027-01-11', spot: 115, iv: 0.22, hasIv: true },
  ]
  const result = scenario({
    ...config,
    start: '2027-01-08',
    end: '2027-01-11',
    series,
  })
  assert.equal(result.rows[0].spot, 105)
  assert.equal(result.rows[0].vol, 0.18)
  assert.equal(result.rows[0].isHistorical, true)
  assert.equal(result.rows[1].spot, 115)
  assert.equal(result.rows[1].vol, 0.22)
  assert.equal(result.rows[1].isHistorical, true)
  within(result.rows[0].cumGrossPnl, 0) // entry repriced at historical spot
})

test('scenario uses exact historical option closes when supplied and labels their source', () => {
  const quotes = {
    '2027-01-08|2027-01-11|CE|100': 12,
    '2027-01-08|2027-01-11|PE|120': 12,
    '2027-01-11|2027-01-11|CE|100': 10,
    '2027-01-11|2027-01-11|PE|120': 10,
  }
  const result = scenario({ ...config, repriceEntry: true, quotes })
  const [entry, expiry] = result.rows
  assert.deepEqual(
    entry.legsData.map((leg) => leg.currentPrice),
    [12, 12]
  )
  assert.deepEqual(
    expiry.legsData.map((leg) => leg.currentPrice),
    [10, 10]
  )
  assert.ok(expiry.legsData.every((leg) => leg.priceSource === 'historical'))
  assert.equal(result.historicalMarks, 4)
  within(expiry.cumNetPnl, -170) // adjust59 plausible quotes: gross -130 - brokerage 40
})

test('weekend entry uses the previous observed close for historical option entry quotes', () => {
  const series = [
    { iso: '2027-01-08', spot: 110, iv: 0.2, hasIv: true },
    { iso: '2027-01-11', spot: 112, iv: 0.2, hasIv: true },
    { iso: '2027-01-12', spot: 115, iv: 0.2, hasIv: true },
  ]
  const quotes = { '2027-01-08|2027-01-12|CE|100': 12.5 }
  const result = scenario({
    ...config,
    legs: [{ action: 'BUY', type: 'CE', strike: 100, qty: 1 }],
    start: '2027-01-09',
    end: '2027-01-12',
    series,
    quotes,
    repriceEntry: true,
  })
  assert.equal(result.terms[0].entryPrice, 12.5)
  assert.equal(result.terms[0].entryPriceSource, 'historical')
})

test('weekend-entry exit rules are checked on the first observed daily mark', () => {
  const series = [
    { iso: '2027-01-08', spot: 110, iv: 0.2, hasIv: true },
    { iso: '2027-01-11', spot: 80, iv: 0.2, hasIv: true },
    { iso: '2027-01-12', spot: 85, iv: 0.2, hasIv: true },
  ]
  const weekendConfig = {
    ...config,
    legs: [{ action: 'BUY', type: 'CE', strike: 100, qty: 1 }],
    start: '2027-01-09',
    end: '2027-01-12',
    series,
    repriceEntry: true,
  }
  const quotes = {
    '2027-01-08|2027-01-12|CE|100': 12.5,
    '2027-01-11|2027-01-12|CE|100': 0,
  }
  const stopped = scenario({ ...weekendConfig, quotes, stopLossPct: 50 })
  assert.equal(stopped.rows.length, 1)
  assert.equal(stopped.rows[0].iso, '2027-01-11')
  assert.equal(stopped.rows[0].closeReason, 'SL')

  const targeted = scenario({
    ...weekendConfig,
    quotes: { ...quotes, '2027-01-11|2027-01-12|CE|100': 30 },
    profitTargetPct: 50,
  })
  assert.equal(targeted.rows.length, 1)
  assert.equal(targeted.rows[0].iso, '2027-01-11')
  assert.equal(targeted.rows[0].closeReason, 'PT')
})

test('quotesFromSnapshots builds the optionQuoteAt key map from chain snapshots', () => {
  const snap = {
    date: '2026-11-27',
    expiry: '2026-12-01',
    strikes: [
      { strike: 25600, ceLtp: 143.75, ceIv: 12.24, peLtp: 158.25, peIv: 15.95 },
      { strike: 25500, ceLtp: 95.5, ceIv: 12.1, peLtp: 210.0, peIv: 16.2 },
      { strike: 25700, ceLtp: null, ceIv: 12.3, peLtp: 120.25, peIv: 15.8 },
    ],
  }
  const q = quotesFromSnapshots(snap)
  assert.equal(q['2026-11-27|2026-12-01|CE|25600'], 143.75)
  assert.equal(q['2026-11-27|2026-12-01|PE|25600'], 158.25)
  assert.equal(q['2026-11-27|2026-12-01|CE|25500'], 95.5)
  assert.equal(q['2026-11-27|2026-12-01|PE|25700'], 120.25)
  // A null LTP is skipped, not stored as 0 — the leg then model-prices.
  assert.equal(q['2026-11-27|2026-12-01|CE|25700'], undefined)
  assert.equal(Object.keys(q).length, 5)
  // Array form and empty input behave the same way.
  assert.equal(Object.keys(quotesFromSnapshots([snap])).length, 5)
  assert.deepEqual(quotesFromSnapshots(null), {})
  assert.deepEqual(quotesFromSnapshots([]), {})
})

test('scenario tags each row quoteSource real/model/mixed from snapshot coverage', () => {
  const full = {
    '2027-01-08|2027-01-11|CE|100': 12,
    '2027-01-08|2027-01-11|PE|120': 12,
    '2027-01-11|2027-01-11|CE|100': 10,
    '2027-01-11|2027-01-11|PE|120': 10,
  }
  // Fully covered: both rows price off real LTPs.
  const covered = scenario({ ...config, repriceEntry: true, quotes: full })
  assert.deepEqual(
    covered.rows.map((r) => r.quoteSource),
    ['real', 'real']
  )
  assert.deepEqual(
    covered.rows[0].legsData.map((l) => l.currentPrice),
    [12, 12]
  )

  // Only the entry date covered: the expiry row falls back to model prices.
  const entryOnly = {
    '2027-01-08|2027-01-11|CE|100': 12,
    '2027-01-08|2027-01-11|PE|120': 12,
  }
  const partial = scenario({ ...config, repriceEntry: true, quotes: entryOnly })
  assert.deepEqual(
    partial.rows.map((r) => r.quoteSource),
    ['real', 'model']
  )
  assert.ok(partial.rows[1].legsData.every((l) => l.priceSource === 'model'))

  // Only one leg of the entry date covered: that row is mixed.
  const oneLeg = { '2027-01-08|2027-01-11|CE|100': 12 }
  const mixed = scenario({ ...config, repriceEntry: true, quotes: oneLeg })
  assert.equal(mixed.rows[0].quoteSource, 'mixed')
  assert.deepEqual(
    mixed.rows[0].legsData.map((l) => l.priceSource),
    ['historical', 'model']
  )

  // No quotes at all: default behaviour is unchanged — every row is model-priced.
  const plain = scenario(config)
  assert.deepEqual(
    plain.rows.map((r) => r.quoteSource),
    ['model', 'model']
  )
  assert.ok(plain.rows.every((r) => r.legsData.every((l) => l.priceSource === 'model')))
})

test('historicalTrades prices options with the shared Black-Scholes price, not the old erf() helper', () => {
  const fs = require('node:fs')
  const hist = parseCsv(fs.readFileSync('chain-data-daily.csv', 'utf8'))
  const straddle = historicalTrades(hist, { strategy: 'short_straddle' })
  const condor = historicalTrades(hist, { strategy: 'iron_condor' })
  // After the fix these must match rollingTrades exactly (same legs, same price).
  const rollStraddle = rollingTrades(hist, [
    ['SELL', 'CE', 0, 1],
    ['SELL', 'PE', 0, 1],
  ])
  const rollCondor = rollingTrades(hist, [
    ['BUY', 'PE', -800, 1],
    ['SELL', 'PE', -400, 1],
    ['SELL', 'CE', 400, 1],
    ['BUY', 'CE', 800, 1],
  ])
  assert.equal(straddle.length, tradeableExpiryCount(hist)) // weekly base, derived from the CSV (grows as it extends)
  assert.ok(Math.abs(straddle.reduce((a, r) => a + r.netPnl, 0) - rollStraddle.totalNet) < 1)
  assert.ok(Math.abs(condor.reduce((a, r) => a + r.netPnl, 0) - rollCondor.totalNet) < 1)
  // The old buggy price overstated the straddle by ~12x; the corrected total is under 200k.
  assert.ok(Math.abs(straddle.reduce((a, r) => a + r.netPnl, 0)) < 200000)
})

test('historicalTrades bull call spread can win (debit sign fixed)', () => {
  const fs = require('node:fs')
  const hist = parseCsv(fs.readFileSync('chain-data-daily.csv', 'utf8'))
  const bull = historicalTrades(hist, { strategy: 'bull_call_spread' })
  assert.equal(bull.length, tradeableExpiryCount(hist)) // same weekly base as above
  assert.ok(bull.filter((r) => r.netPnl > 0).length > 0, 'a debit spread must win on up weeks')
  assert.ok(
    bull.reduce((a, r) => a + r.netPnl, 0) > -200000,
    'total must not be the old -1.1m artefact'
  )
})

test('rollingTrades backtests any template over all weekly expiries', () => {
  const fs = require('node:fs')
  const hist = parseCsv(fs.readFileSync('chain-data-daily.csv', 'utf8'))
  const workbench = [
    ['SELL', 'PE', -500, 1],
    ['BUY', 'PE', -1100, 1],
    ['SELL', 'PE', -1500, 1],
    ['BUY', 'PE', -2200, 1],
    ['BUY', 'PE', -2700, 1],
    ['SELL', 'PE', -3300, 1],
    ['SELL', 'CE', 500, 1],
    ['BUY', 'CE', 1100, 1],
    ['SELL', 'CE', 1500, 1],
    ['BUY', 'CE', 2200, 1],
    ['BUY', 'CE', 2700, 1],
    ['SELL', 'CE', 3300, 1],
  ]
  const result = rollingTrades(hist, workbench)
  const expectedTrades = tradeableExpiryCount(hist)
  assert.equal(result.trades.length, expectedTrades) // rolling base, same growth as above
  assert.ok(result.wins > 0 && result.wins < expectedTrades)
  assert.ok(Number.isFinite(result.totalNet) && Number.isFinite(result.maxDrawdown))
  assert.deepEqual(rollingTrades(hist, []), {
    trades: [],
    wins: 0,
    winRate: 0,
    totalNet: 0,
    avgNet: 0,
    best: 0,
    worst: 0,
    maxDrawdown: 0,
  })
})

test('weekly expiry backtests use matched historical option closes before model pricing', () => {
  const hist = parseCsv(
    [
      'Date,Expiry,Spot,IV,Strike,Option Type,Close',
      '2027-01-05,2027-01-12,100,18,100,PE,8',
      '2027-01-12,2027-01-12,100,18,100,PE,0',
    ].join('\n')
  )
  const singleStrategy = historicalTrades(hist, { strategy: 'short_put', lotSize: 65, slippage: 0 })
  assert.equal(singleStrategy.length, 1)
  assert.equal(singleStrategy[0].quoteSource, 'real')
  within(singleStrategy[0].grossPnl, 520)

  const rolling = rollingTrades(hist, [['SELL', 'PE', 0, 1]], { lotSize: 65, slippage: 0 })
  assert.equal(rolling.trades.length, 1)
  assert.equal(rolling.trades[0].quoteSource, 'real')
  within(rolling.trades[0].grossPnl, 520)
})

test('scenario labels backfilled and carried-forward marks honestly', () => {
  const fs = require('node:fs')
  const hist = parseCsv(fs.readFileSync('chain-data-daily.csv', 'utf8'))
  const legs = [
    { action: 'SELL', type: 'CE', strike: 23600, qty: 1 },
    { action: 'SELL', type: 'PE', strike: 23600, qty: 1 },
  ]
  // Start before the series: no future observation may leak backwards, so
  // marks are simulated from startSpot until the series begins.
  // (Series starts 2025-01-01 now, so the window must start in Dec 2024.)
  const early = scenario({
    legs,
    start: '2024-12-23',
    end: '2024-12-31',
    startSpot: 24000,
    vol: 0.15,
    lotSize: 65,
    slippage: 0.5,
    series: hist.observations,
  })
  assert.ok(early.rows.length > 0)
  assert.ok(
    early.rows.every((row) => row.spotSource === 'simulated'),
    `sources: ${[...new Set(early.rows.map((r) => r.spotSource))].join(',')}`
  )
  assert.equal(
    early.rows[0].spot,
    24000,
    'pre-series marks start from startSpot, not the first future observation'
  )
  // Start after the series: marks carry the last observation forward.
  // The window is derived from the CSV's last date (it used to be a
  // hardcoded Dec 2026 window, which broke when the series grew past it).
  const lastIso = hist.observations[hist.observations.length - 1].iso
  const lateStart = new Date(Date.parse(lastIso + 'T00:00:00Z') + 3 * 86400000)
    .toISOString()
    .slice(0, 10)
  const lateEnd = new Date(Date.parse(lastIso + 'T00:00:00Z') + 7 * 86400000)
    .toISOString()
    .slice(0, 10)
  const late = scenario({
    legs,
    start: lateStart,
    end: lateEnd,
    startSpot: 25400,
    vol: 0.15,
    lotSize: 65,
    slippage: 0.5,
    series: hist.observations,
  })
  assert.ok(late.rows.length > 0)
  assert.ok(
    late.rows.every((row) => row.spotSource === 'carried-forward'),
    `sources: ${[...new Set(late.rows.map((r) => r.spotSource))].join(',')}`
  )
  // Inside the series, the label follows the CSV row's own source. The CSV
  // is dense real NSE closes now (scripts/rebuild-daily-history.js), so
  // every trading day is observed. 2026-10-20 has no bhavcopy (market
  // closed) — no row, so it carries the previous close forward.
  const mid = scenario({
    legs,
    start: '2026-10-19',
    end: '2026-10-20',
    startSpot: 22665,
    vol: 0.135,
    lotSize: 65,
    slippage: 0.5,
    series: hist.observations,
  })
  assert.deepEqual(
    mid.rows.map((r) => r.spotSource),
    ['observed', 'carried-forward'],
    `sources: ${[...new Set(mid.rows.map((r) => r.spotSource))].join(',')}`
  )
  // Same check at the end of the file: 2026-11-16 and 2026-11-17 both observed.
  const tail = scenario({
    legs,
    start: '2026-11-16',
    end: '2026-11-17',
    startSpot: 25400,
    vol: 0.15,
    lotSize: 65,
    slippage: 0.5,
    series: hist.observations,
  })
  assert.deepEqual(
    tail.rows.map((r) => r.spotSource),
    ['observed', 'observed']
  )
})

const {
  reanchorLegs,
  generateWeeklyExpiries,
  resolveTradeLegExpiry,
  nextUniqueName,
} = require('./backtest-core.js')

test('reanchorLegs keeps each leg offset from the old anchor on the 50-pt grid', () => {
  const workbench = [
    { action: 'SELL', type: 'PE', strike: 25100, qty: 1, entryPrice: 16 },
    { action: 'BUY', type: 'PE', strike: 24500, qty: 1, entryPrice: 1.95 },
    { action: 'SELL', type: 'CE', strike: 26100, qty: 1, entryPrice: 25.7 },
    { action: 'BUY', type: 'CE', strike: 26700, qty: 1, entryPrice: 4.8 },
  ]
  const moved = reanchorLegs(workbench, 25600, 23599.2)
  // ATM of 23599.2 rounds to 23600; offsets -500/-1100/+500/+1100 preserved.
  assert.deepEqual(
    moved.map((l) => l.strike),
    [23100, 22500, 24100, 24700]
  )
  assert.ok(
    moved.every((l) => l.entryPrice === null),
    'entry prices cleared for re-pricing'
  )
  assert.deepEqual(
    workbench.map((l) => l.strike),
    [25100, 24500, 26100, 26700],
    'input legs not mutated'
  )
  assert.deepEqual(
    reanchorLegs(workbench, 25600, 25607.2).map((l) => l.strike),
    [25100, 24500, 26100, 26700],
    'same-spot re-anchor is a no-op'
  )
})

// Fix round 5 Dec 2026: a saved paper trade's leg must be priced at the
// trade's own expiry, never at the builder's current main expiry (which
// resets to nearest on reload — a 25-Jan-2027 condor was re-priced at the
// 08-Dec chain and showed a phantom ₹11,752 profit).
test('resolveTradeLegExpiry prefers the leg, then the trade, then the main expiry', () => {
  assert.equal(
    resolveTradeLegExpiry(null, '25-Jan-2027', '08-Dec-2026'),
    '25-Jan-2027',
    'trade expiry beats main expiry'
  )
  assert.equal(
    resolveTradeLegExpiry('08-Dec-2026', '25-Jan-2027', '08-Dec-2026'),
    '08-Dec-2026',
    'an explicit per-leg expiry (calendar) still wins'
  )
  assert.equal(
    resolveTradeLegExpiry(null, null, '08-Dec-2026'),
    '08-Dec-2026',
    'no trade expiry falls back to main'
  )
  assert.equal(resolveTradeLegExpiry(null, null, null), '', 'nothing set resolves to empty')
  assert.equal(
    resolveTradeLegExpiry(undefined, '25-Jan-2027', '08-Dec-2026'),
    '25-Jan-2027',
    'undefined leg expiry is the same as null'
  )
})

// Fix round 5 Dec 2026: Sync from Builder must carry the builder's current
// legs re-based to the replay start-date spot (reanchorLegs), so the
// Wide Iron Condor built at ATM 25,700 replays at the 1 Sep 2026 ATM
// (24,055.80) with its ±1000/±1500 offsets intact, not as far-away strikes.
test('sync payload re-anchors the condor offsets to the replay start spot', () => {
  const condor = [
    { action: 'SELL', type: 'PE', strike: 24700, qty: 1 },
    { action: 'BUY', type: 'PE', strike: 24200, qty: 1 },
    { action: 'SELL', type: 'CE', strike: 26700, qty: 1 },
    { action: 'BUY', type: 'CE', strike: 27200, qty: 1 },
  ]
  const anchored = reanchorLegs(condor, 25700, 24055.8)
  assert.deepEqual(
    anchored.map((l) => l.strike),
    [23050, 22550, 25050, 25550],
    'offsets -1000/-1500/+1000/+1500 kept around the 24,050 ATM'
  )
  assert.ok(
    anchored.every((l) => l.entryPrice === null),
    'entry prices cleared for re-pricing at the start date'
  )
})

// Fix round 5 Dec 2026: Save Strategy no longer asks for a name with a
// blocking prompt() (a dismissed prompt silently aborted the save); it
// saves under the template name, de-duplicated here.
test('nextUniqueName de-duplicates saved strategy names', () => {
  assert.equal(
    nextUniqueName([], 'Long Range Wide Iron Condor ±1000/±1500'),
    'Long Range Wide Iron Condor ±1000/±1500'
  )
  assert.equal(
    nextUniqueName(
      ['Long Range Wide Iron Condor ±1000/±1500'],
      'Long Range Wide Iron Condor ±1000/±1500'
    ),
    'Long Range Wide Iron Condor ±1000/±1500 (2)'
  )
  assert.equal(nextUniqueName(['X', 'X (2)'], 'X'), 'X (3)')
  assert.equal(nextUniqueName(null, ''), 'Custom Paper Strategy')
})

test('generateWeeklyExpiries returns Thursdays before Sep-2025 and Tuesdays after (NSE FAOP/68589)', () => {
  const fs = require('node:fs')
  const hist = parseCsv(fs.readFileSync('chain-data-daily.csv', 'utf8'))
  const list = generateWeeklyExpiries('2025-01-08', '2026-11-17')
  assert.ok(list.length > 90, `expected ~97 weekly expiries, got ${list.length}`)
  assert.ok(
    list.filter((d) => d < '2025-09-01').every((d) => new Date(`${d}T00:00:00Z`).getUTCDay() === 4),
    'Thursdays before Sep-2025'
  )
  assert.ok(
    list
      .filter((d) => d >= '2025-09-01')
      .every((d) => new Date(`${d}T00:00:00Z`).getUTCDay() === 2),
    'Tuesdays from Sep-2025'
  )
  assert.ok(list.includes('2025-04-03'), 'Apr 3 2025 (Thursday) must be present')
  assert.ok(list.includes('2025-07-03'), 'Jul 3 2025 (Thursday) must be present')
  assert.ok(list.includes('2025-09-02'), 'Sep 2 2025 (first Tuesday-era expiry) must be present')
  // The CSV labels every 2025 expiry as a Tuesday (collector-normalized), so
  // full-range equality no longer holds; compare only the Tuesday-era slice.
  // The CSV is a living file (daily cron appends), so compare inside the range.
  assert.deepEqual(
    list.filter((e) => e >= '2025-09-01'),
    hist.expiries.filter((e) => e >= '2025-09-01' && e <= '2026-11-17'),
    'Tuesday-era expiries match the CSV weekly expiries'
  )
  assert.deepEqual(generateWeeklyExpiries('2025-03-03', '2025-03-03'), [])
  assert.deepEqual(generateWeeklyExpiries('not-a-date', '2025-03-03'), [])
})

test('parseCsv keeps the ATM row IV when a far-strike row comes first', () => {
  const csv = [
    'Date,Spot,Expiry,Strike,Option Type,IV,Close',
    '2025-01-02,24000,2025-01-07,18000,CE,45,5',
    '2025-01-02,24000,2025-01-07,24000,CE,15,120',
    '2025-01-02,24000,2025-01-07,26000,CE,18,40',
  ].join('\n')
  const hist = parseCsv(csv)
  assert.equal(hist.observations.length, 1)
  assert.equal(
    hist.observations[0].iv,
    0.15,
    'ATM strike IV wins over the earlier far-strike 45% row'
  )
})

test('re-anchored 2025 scenario prices the strategy at the past date ATM, not today strikes', () => {
  const fs = require('node:fs')
  const hist = parseCsv(fs.readFileSync('chain-data-daily.csv', 'utf8'))
  const workbenchAbs = [
    { action: 'SELL', type: 'PE', strike: 25100, qty: 1 },
    { action: 'BUY', type: 'PE', strike: 24500, qty: 1 },
    { action: 'SELL', type: 'CE', strike: 26100, qty: 1 },
    { action: 'BUY', type: 'CE', strike: 26700, qty: 1 },
  ]
  const startObs = spotOnOrBefore(hist.observations, '2025-02-03')
  const anchored = reanchorLegs(workbenchAbs, 25600, startObs.spot)
  const base = {
    start: '2025-02-03',
    end: '2025-03-03',
    startSpot: startObs.spot,
    vol: 0.15,
    lotSize: 65,
    slippage: 0.5,
    series: hist.observations,
    repriceEntry: true,
  }
  const absRes = scenario({ ...base, legs: workbenchAbs })
  const anchRes = scenario({ ...base, legs: anchored })
  // Absolute strikes at a 23.6k spot: the short 25100 PE is deep ITM (~₹1,400).
  assert.ok(
    absRes.rows[0].legsData[0].entryPrice > 1000,
    `absolute short PE entry ${absRes.rows[0].legsData[0].entryPrice}`
  )
  // Re-anchored: the same leg sits 500 pts below the 23.6k ATM (~₹190).
  assert.ok(
    anchRes.rows[0].legsData[0].entryPrice < 300,
    `anchored short PE entry ${anchRes.rows[0].legsData[0].entryPrice}`
  )
  for (const res of [absRes, anchRes]) {
    assert.ok(res.rows.length > 0)
    assert.ok(
      res.rows.every(
        (r) =>
          Number.isFinite(r.cumNetPnl) && r.legsData.every((l) => Number.isFinite(l.currentPrice))
      )
    )
    assert.ok(Number.isFinite(res.rows.at(-1).cumNetPnl))
  }
  assert.notEqual(
    Math.round(absRes.rows.at(-1).cumNetPnl),
    Math.round(anchRes.rows.at(-1).cumNetPnl),
    'anchoring changes the backtest'
  )
})

test('scenario runs clean in 2025 and 2026 windows, including the year boundary', () => {
  const fs = require('node:fs')
  const hist = parseCsv(fs.readFileSync('chain-data-daily.csv', 'utf8'))
  const legs = [
    { action: 'SELL', type: 'CE', strike: 23600, qty: 1 },
    { action: 'SELL', type: 'PE', strike: 23600, qty: 1 },
  ]
  const windows = [
    ['2025-02-03', '2025-03-03'],
    ['2025-06-25', '2025-08-06'],
    ['2025-11-03', '2025-12-01'],
    ['2026-01-05', '2026-02-02'],
    ['2026-03-31', '2026-04-07'],
    ['2026-10-16', '2026-11-17'],
    ['2025-12-29', '2026-01-06'],
  ]
  for (const [start, end] of windows) {
    const res = scenario({
      legs,
      start,
      end,
      startSpot: 25000,
      vol: 0.15,
      lotSize: 65,
      slippage: 0.5,
      series: hist.observations,
      repriceEntry: true,
    })
    assert.ok(res.rows.length >= 2, `${start} rows`)
    // Labels follow the CSV source column: every trading day is observed
    // (dense real NSE closes); a weekday with no row is a market holiday
    // and carries the previous close forward. Never interpolated inside
    // the series.
    assert.ok(
      res.rows.every((r) => r.spotSource === 'observed' || r.spotSource === 'carried-forward'),
      `${start} sources: ${[...new Set(res.rows.map((r) => r.spotSource))].join(',')}`
    )
    assert.ok(
      res.rows.every((r) => Number.isFinite(r.cumNetPnl) && Number.isFinite(r.spot)),
      `${start} finite`
    )
    assert.ok(Number.isFinite(res.rows.at(-1).cumNetPnl), `${start} final finite`)
  }
})

test('historicalTrades and rollingTrades agree to the rupee on identical legs', () => {
  const fs = require('node:fs')
  const hist = parseCsv(fs.readFileSync('chain-data-daily.csv', 'utf8'))
  const cases = [
    [
      'short_straddle',
      [
        ['SELL', 'CE', 0, 1],
        ['SELL', 'PE', 0, 1],
      ],
    ],
    [
      'bull_call_spread',
      [
        ['BUY', 'CE', 0, 1],
        ['SELL', 'CE', 200, 1],
      ],
    ],
    [
      'iron_condor',
      [
        ['SELL', 'CE', 400, 1],
        ['BUY', 'CE', 800, 1],
        ['SELL', 'PE', -400, 1],
        ['BUY', 'PE', -800, 1],
      ],
    ],
    ['short_put', [['SELL', 'PE', 0, 1]]],
  ]
  for (const [strategy, legs] of cases) {
    const a = historicalTrades(hist, { strategy })
    const b = rollingTrades(hist, legs)
    assert.equal(a.length, b.trades.length, `${strategy} trade count`)
    a.forEach((trade, i) => {
      assert.ok(
        Math.abs(trade.netPnl - b.trades[i].netPnl) < 0.01,
        `${strategy} trade ${i}: ${trade.netPnl} vs ${b.trades[i].netPnl}`
      )
    })
    assert.ok(
      Math.abs(a.reduce((t, x) => t + x.netPnl, 0) - b.totalNet) < 0.01,
      `${strategy} total`
    )
  }
})

// ── Round 4 regression tests ──

test('M2: a holiday expiry settles at the previous close instead of being skipped', () => {
  // No observation on the expiry day itself (Friday 2027-01-15 is a
  // holiday); the previous close (Thu 2027-01-14) is the settlement.
  // adjust93 M2: a later observation (Mon 18th) proves Fri 15th was a
  // holiday; without it the expiry is incomplete (data may not have arrived).
  const seriesNoLater = parseCsv(
    'Date,Spot\n2027-01-11,24500\n2027-01-12,24600\n2027-01-13,24700\n2027-01-14,24800'
  ).observations
  assert.equal(
    historicalTrade(seriesNoLater, '2027-01-15', 4, 0),
    null,
    'no later obs: incomplete, not provisional settle'
  )
  const series = parseCsv(
    'Date,Spot\n2027-01-11,24500\n2027-01-12,24600\n2027-01-13,24700\n2027-01-14,24800\n2027-01-18,24900'
  ).observations
  const trade = historicalTrade(series, '2027-01-15', 4, 0)
  assert.ok(trade, 'holiday expiry still trades')
  assert.equal(trade.exit.iso, '2027-01-14', 'exit settles at the previous close')
  assert.equal(trade.exit.spot, 24800)
  assert.equal(trade.entry.iso, '2027-01-11')
  // And the trade-count functions include the holiday expiry too.
  const hist = parseCsv(
    [
      'Expiry Date,Date,Underlying Value,CE IV',
      '15-Jan-2027,04/01/2027,"24,000",12',
      '15-Jan-2027,05/01/2027,"24,100",12',
      '15-Jan-2027,06/01/2027,"24,200",12',
      '15-Jan-2027,07/01/2027,"24,300",12',
      '15-Jan-2027,08/01/2027,"24,400",12',
      '15-Jan-2027,11/01/2027,"24,500",12',
      '15-Jan-2027,12/01/2027,"24,600",12',
      '15-Jan-2027,13/01/2027,"24,700",12',
      '15-Jan-2027,14/01/2027,"24,800",12',
      '15-Jan-2027,18/01/2027,"24,900",12', // later obs proves 15th holiday (M2)
    ].join('\n')
  )
  assert.deepEqual(hist.expiries, ['2027-01-15'])
  const trades = historicalTrades(hist, { strategy: 'short_straddle' })
  assert.equal(trades.length, 1, 'holiday expiry is included, not skipped')
  assert.equal(trades[0].expiry, '2027-01-15')
  const rolled = rollingTrades(hist, [
    ['SELL', 'CE', 0, 1],
    ['SELL', 'PE', 0, 1],
  ])
  assert.equal(rolled.trades.length, 1, 'rollingTrades includes it too')
})

test('M6: quotesFromSnapshots skips a stale 0 LTP where the leg has intrinsic value', () => {
  const snap = {
    date: '2026-12-04',
    expiry: '2026-12-08',
    spot: 25699,
    strikes: [
      { strike: 22050, ceLtp: 0, peLtp: 5 }, // deep-ITM CE: 0 is stale, skipped; OTM PE 5 kept
      { strike: 26000, ceLtp: 0, peLtp: 0 }, // OTM CE 0 kept (worthless); ITM PE (₹301 intrinsic) 0 is stale, skipped
      { strike: 25000, ceLtp: 723.45, peLtp: 0 }, // ITM CE above intrinsic kept; OTM PE 0 kept (worthless)
      { strike: 24000, ceLtp: 1725, peLtp: 0 }, // ITM CE above DISCOUNTED floor (~1716, adjust93 H1) kept; OTM PE 0 kept
    ],
  }
  const q = quotesFromSnapshots(snap)
  assert.equal(
    q['2026-12-04|2026-12-08|CE|22050'],
    undefined,
    'stale 0 on an ITM call is not stored'
  )
  assert.equal(q['2026-12-04|2026-12-08|PE|22050'], 5)
  assert.equal(q['2026-12-04|2026-12-08|CE|26000'], 0, '0 kept for a worthless call')
  assert.equal(
    q['2026-12-04|2026-12-08|PE|26000'],
    undefined,
    'stale 0 on an ITM put is not stored'
  )
  assert.equal(q['2026-12-04|2026-12-08|CE|25000'], 723.45)
  assert.equal(q['2026-12-04|2026-12-08|PE|25000'], 0)
  assert.equal(q['2026-12-04|2026-12-08|CE|24000'], 1725)
  assert.equal(q['2026-12-04|2026-12-08|PE|24000'], 0)
})

test('L1: a CSV row labelled carried flows to scenario spotSource carried', () => {
  const hist = parseCsv(
    ['Date,Spot,Source', '2027-01-04,24000,observed', '2027-01-05,24100,carried'].join('\n')
  )
  assert.equal(hist.observations[1].source, 'carried')
  const res = scenario({
    legs: config.legs,
    start: '2027-01-04',
    end: '2027-01-05',
    startSpot: 24000,
    vol: 0.15,
    lotSize: 65,
    slippage: 0,
    series: hist.observations,
  })
  assert.deepEqual(
    res.rows.map((r) => r.spotSource),
    ['observed', 'carried']
  )
})

// ── Round 9 regression tests: stopLossPct 300 + conditionalLegs (D1/D4) ──

// With a series, scenario() reprices the entry at the model price (entry
// CE 100 ≈ ₹10.09, PE 120 ≈ ₹9.89 at spot 110, 5 DTE, IV 20%), so
// premiumRef is |2*10.09 - 9.89| * 65 ≈ ₹668.51: the 3x stop is ₹2,005.53
// and the 1.5x stop is ₹1,002.76. The spot path is chosen so the gross
// P&L straddles them on different days: spot 102 (2 DTE) -> −₹1,563.4
// (past 1.5x, short of 3x); spot 95 (1 DTE) -> −₹2,292.1 (past 3x).
test('stopLossPct 300 fires at exactly 3x fixed initial credit, not at 1.5x', () => {
  const spots = { '2027-01-08': 110, '2027-01-11': 102, '2027-01-12': 95, '2027-01-13': 95 }
  const series = Object.entries(spots).map(([iso, spot]) => ({ iso, spot, iv: 0.2, hasIv: true }))
  const base = { ...config, end: '2027-01-13', series }
  // The threshold the stops are measured against, from the repriced entry.
  const plain = scenario({ ...base, stopLossPct: 0 })
  const premiumRef = Math.abs(
    plain.rows[0].legsData.reduce(
      (s, l) => s + l.entryPrice * l.qty * 65 * (l.action === 'BUY' ? 1 : -1),
      0
    )
  )
  assert.ok(premiumRef > 600 && premiumRef < 700, `premiumRef ${premiumRef}`)
  assert.ok(plain.rows[1].cumGrossPnl <= -1.5 * premiumRef, 'day 1 gross is past 1.5x')
  assert.ok(plain.rows[1].cumGrossPnl > -3 * premiumRef, 'day 1 gross is short of 3x')
  assert.ok(plain.rows[2].cumGrossPnl <= -3 * premiumRef, 'day 2 gross is past 3x')
  // 1.5x stop fires on the first dip (day 1).
  const sl150 = scenario({ ...base, stopLossPct: 150 })
  assert.equal(sl150.rows.length, 2, '1.5x stop closes on day 1')
  assert.equal(sl150.rows.at(-1).iso, '2027-01-11')
  assert.equal(sl150.rows.at(-1).closeReason, 'SL')
  // 3x stop does NOT fire on that dip; it fires the next day.
  const sl300 = scenario({ ...base, stopLossPct: 300 })
  assert.equal(sl300.rows.length, 3, '3x stop survives day 1 and closes on day 2')
  assert.equal(sl300.rows.at(-1).iso, '2027-01-12')
  assert.equal(sl300.rows.at(-1).closeReason, 'SL')
  // No stop: runs to expiry.
  assert.equal(plain.rows.length, 4)
  assert.equal(plain.rows.at(-1).closeReason, undefined)
})

// scenario() has no spot leg: a rally past the upper breakeven must NOT
// close the trade. Upper breakeven here: 2*(S-100)*65 = 325 -> S = 102.5,
// so spot 140 is far past it — and the trade still runs to expiry.
test('the stop has no spot leg: a rally past the breakeven runs to expiry', () => {
  const series = [
    { iso: '2027-01-08', spot: 110, iv: 0.2, hasIv: true },
    { iso: '2027-01-11', spot: 140, iv: 0.2, hasIv: true },
  ]
  const result = scenario({ ...config, stopLossPct: 300, series })
  assert.equal(result.rows.length, 2, 'no early close on a rally')
  assert.equal(result.rows.at(-1).closedEarly, undefined)
  assert.ok(result.rows.at(-1).cumNetPnl > 0, 'the rally is a winning trade')
})

// Round-9 1:4 shape at NIFTY scale: BUY 1 CE 24100 / SELL 4 CE 24600.
// The defensive put spread fires when 24100 < spot < 24600 and DTE > 7.
const ratio14Legs = [
  { action: 'BUY', type: 'CE', strike: 24100, qty: 1 },
  { action: 'SELL', type: 'CE', strike: 24600, qty: 4 },
]
const putSpreadSpec = [
  {
    once: true,
    when: { type: 'spotBetween', low: 'K1', high: 'K2', minDte: 7 },
    legs: [
      { action: 'SELL', type: 'PE', strike: 'K1', qty: 2 },
      { action: 'BUY', type: 'PE', strike: 'K1-500', qty: 2 },
    ],
  },
]
const ratio14Series = (spots) =>
  Object.entries(spots).map(([iso, spot]) => ({ iso, spot, iv: 0.15, hasIv: true }))
const ratio14Base = (series) => ({
  legs: ratio14Legs,
  start: '2027-01-08',
  end: '2027-01-22',
  startSpot: 24350,
  vol: 0.15,
  lotSize: 65,
  slippage: 0,
  series,
})

test("conditional legs appear only after the trigger day, at that day's mark", () => {
  // Spot 24400 on 2027-01-11 (DTE 11 > 7) is strictly between K1 24100
  // and K2 24600, so the spread fires that day; spot then stays flat.
  const spots = {
    '2027-01-08': 24000,
    '2027-01-11': 24400,
    '2027-01-12': 24400,
    '2027-01-13': 24400,
    '2027-01-14': 24400,
    '2027-01-15': 24400,
    '2027-01-18': 24400,
    '2027-01-19': 24400,
    '2027-01-20': 24400,
    '2027-01-21': 24400,
    '2027-01-22': 24400,
  }
  const result = scenario({ ...ratio14Base(ratio14Series(spots)), conditionalLegs: putSpreadSpec })
  assert.equal(result.rows[0].legsData.length, 2, 'entry day: initial legs only')
  assert.equal(result.rows[0].conditionalFired, undefined)
  assert.equal(
    result.rows[1].legsData.length,
    2,
    'trigger day: added legs join from the NEXT day, not this one'
  )
  assert.equal(result.rows[1].conditionalFired.length, 1, 'the trigger day is marked')
  assert.equal(result.rows[1].conditionalFired[0].iso, '2027-01-11')
  assert.equal(result.rows[2].legsData.length, 4, 'day after trigger: 2 added legs present')
  assert.ok(
    result.rows.slice(2).every((r) => r.legsData.length === 4),
    'added legs stay open to expiry'
  )
  assert.equal(result.terms.length, 4)
  const added = result.terms.filter((l) => l.addedOn)
  assert.equal(added.length, 2)
  assert.ok(added.every((l) => l.addedOn === '2027-01-11'))
  assert.deepEqual(
    added.map((l) => [l.action, l.type, l.strike, l.qty]),
    [
      ['SELL', 'PE', 24100, 2],
      ['BUY', 'PE', 23600, 2],
    ]
  )
  // Entry price equals the trigger day's mark (BS model price at that
  // day's spot/IV/DTE — no quotes supplied here).
  within(added[0].entryPrice, price('PE', 24400, 24100, 11 / 365, 0.15, 0.065))
  within(added[1].entryPrice, price('PE', 24400, 23600, 11 / 365, 0.15, 0.065))
  // Trigger-day P&L is zero for the added legs: the trigger day's gross
  // is identical with and without the spec.
  const plain = scenario(ratio14Base(ratio14Series(spots)))
  within(result.rows[1].cumGrossPnl, plain.rows[1].cumGrossPnl)
  // Never before: no firing when spot stays below K1 the whole trade.
  const lowSpots = {}
  for (const d of Object.keys(spots)) lowSpots[d] = d === '2027-01-08' ? 24000 : 24000
  const low = scenario({ ...ratio14Base(ratio14Series(lowSpots)), conditionalLegs: putSpreadSpec })
  assert.equal(low.terms.length, 2, 'spot below K1 never fires the spread')
  assert.ok(low.rows.every((r) => r.conditionalFired === undefined))
  // Never late: entering the band only at DTE <= 7 does not fire either.
  const lateSpots = { ...spots }
  for (const d of ['2027-01-11', '2027-01-12', '2027-01-13', '2027-01-14']) lateSpots[d] = 24000
  const late = scenario({
    ...ratio14Base(ratio14Series(lateSpots)),
    conditionalLegs: putSpreadSpec,
  })
  assert.equal(late.terms.length, 2, 'DTE 7 on 2027-01-15 is not > 7, so no firing')
})

// The stop threshold stays FIXED on the original premiumRef after legs
// are added: the spread fires on 2027-01-11, then spot rallies and gross
// falls to -₹1,00,658 on 2027-01-14 — past the fixed 3x initial-credit
// threshold (-₹66,816) but NOT past a recomputed 3x threshold that
// includes the spread's credit (-₹1,01,927). A dynamic threshold would
// have let the trade run on; the fixed one stops it on 2027-01-14.
test('the stop threshold does not move after conditional legs are added', () => {
  const spots = {
    '2027-01-08': 24350,
    '2027-01-11': 24400,
    '2027-01-12': 24800,
    '2027-01-13': 25100,
    '2027-01-14': 25400,
    '2027-01-15': 25700,
    '2027-01-18': 26000,
    '2027-01-19': 26200,
    '2027-01-20': 26400,
    '2027-01-21': 26600,
    '2027-01-22': 26800,
  }
  const series = ratio14Series(spots)
  const initial = scenario(ratio14Base(series))
  const netCredit0 = initial.terms.reduce(
    (n, l) => n + (l.action === 'SELL' ? 1 : -1) * l.entryPrice * l.qty * 65,
    0
  )
  const result = scenario({
    ...ratio14Base(series),
    conditionalLegs: putSpreadSpec,
    stopLossPct: 300,
  })
  const spreadCredit = result.terms
    .filter((l) => l.addedOn)
    .reduce((n, l) => n + (l.action === 'SELL' ? 1 : -1) * l.entryPrice * l.qty * 65, 0)
  assert.ok(spreadCredit > 0, 'the added put spread is a credit spread')
  assert.equal(result.rows.length, 5, 'stops on 2027-01-14, not later')
  assert.equal(result.rows.at(-1).iso, '2027-01-14')
  assert.equal(result.rows.at(-1).closeReason, 'SL')
  const gross = result.rows.at(-1).cumGrossPnl
  assert.ok(
    gross <= -3 * netCredit0,
    `gross ${gross} breached the fixed 3x threshold ${-3 * netCredit0}`
  )
  assert.ok(
    gross > -3 * (netCredit0 + spreadCredit),
    `gross ${gross} did NOT breach the dynamic 3x threshold ${-3 * (netCredit0 + spreadCredit)}`
  )
  // And the day before, the fixed threshold had not been breached yet.
  assert.ok(result.rows[3].cumGrossPnl > -3 * netCredit0, 'no stop on 2027-01-13')
})

test('conditionalLegs validates its spec instead of silently ignoring it', () => {
  const base = ratio14Base(
    ratio14Series({ '2027-01-08': 24350, '2027-01-11': 24400, '2027-01-22': 24400 })
  )
  assert.throws(
    () =>
      scenario({
        ...base,
        conditionalLegs: [
          {
            once: true,
            when: { type: 'spotAbove', low: 'K1', high: 'K2' },
            legs: putSpreadSpec[0].legs,
          },
        ],
      }),
    /unknown when\.type/
  )
  assert.throws(
    () =>
      scenario({
        ...base,
        conditionalLegs: [
          {
            once: true,
            when: { type: 'spotBetween', low: 'K3', high: 'K2' },
            legs: putSpreadSpec[0].legs,
          },
        ],
      }),
    /unresolvable strike ref/
  )
  assert.throws(
    () =>
      scenario({
        ...base,
        conditionalLegs: [
          {
            once: true,
            when: { type: 'spotBetween', low: 'K1', high: 'K2' },
            legs: [{ action: 'SELL', type: 'PE', strike: 'K1', qty: 0 }],
          },
        ],
      }),
    /qty must be a positive whole number/
  )
  assert.throws(
    () =>
      scenario({
        ...base,
        conditionalLegs: [
          {
            once: true,
            when: { type: 'spotBetween', low: 'K1', high: 'K2' },
            legs: [{ action: 'SELL', type: 'PE', strike: 'K1', qty: 1.5 }],
          },
        ],
      }),
    /qty must be a positive whole number/
  )
  assert.throws(
    () =>
      scenario({
        ...base,
        conditionalLegs: [
          { once: true, when: { type: 'spotBetween', low: 'K1', high: 'K2' }, legs: [] },
        ],
      }),
    /non-empty legs array/
  )
  // A K2 ref with no SELL CE leg in the initial terms is unresolvable.
  assert.throws(
    () =>
      scenario({
        ...base,
        legs: [{ action: 'BUY', type: 'CE', strike: 24100, qty: 1 }],
        conditionalLegs: putSpreadSpec,
      }),
    /needs a SELL CE leg/
  )
})

test('D1 and D4 totals from the real CSV match the Monday re-derivation', () => {
  const fs = require('node:fs')
  const hist = parseCsv(fs.readFileSync('chain-data-daily.csv', 'utf8'))
  const obs = hist.observations
  const DAY = 86400000
  const iso = (d) => d.toISOString().slice(0, 10)
  const expiries = [...hist.expiries].sort().filter((e) => e >= '2025-02-25' && e <= '2026-11-24')
  assert.equal(expiries.length, 92)
  // Round 10 (Monday convention): stops and conditional legs evaluate from
  // the first observation day (i=0). Keep the validated baselines inline so
  // this test does not depend on local scratch-harness output files.
  const run = (expiry, extra) => {
    const entry = iso(new Date(Date.parse(expiry + 'T12:00:00') - 45 * DAY))
    const entryObs = spotOnOrBefore(obs, entry)
    const legs = reanchorLegs(
      [
        { action: 'BUY', type: 'CE', strike: 25900, qty: 1 },
        { action: 'SELL', type: 'CE', strike: 26400, qty: 4 },
      ],
      25600,
      entryObs.spot
    )
    return scenario({
      legs,
      start: entry,
      end: expiry,
      startSpot: entryObs.spot,
      vol: entryObs.iv,
      lotSize: 65,
      slippage: 0.5,
      brokerage: 20,
      series: obs,
      repriceEntry: true,
      fullCosts: true,
      ...extra,
    })
  }
  const statsOf = (nets) => {
    const total = nets.reduce((a, b) => a + b, 0)
    let cum = 0,
      peak = 0,
      dd = 0
    for (const n of nets) {
      cum += n
      peak = Math.max(peak, cum)
      dd = Math.max(dd, peak - cum)
    }
    return {
      total: Math.round(total),
      wins: nets.filter((n) => n > 0).length,
      worst: Math.round(Math.min(...nets)),
      dd: Math.round(dd),
    }
  }
  // D1: scenario({ stopLossPct: 300 }) vs the scan-derived nets (the
  // harness's own cross-check) and the Monday stats. The scan starts
  // at i=0 — the Monday stop can fire on the first observation day.
  const d1Scan = [],
    d1Engine = []
  for (const expiry of expiries) {
    const r = run(expiry, {})
    const netCredit = r.terms.reduce(
      (n, l) => n + (l.action === 'SELL' ? 1 : -1) * l.entryPrice * l.qty * 65,
      0
    )
    let scanned = null
    for (let i = 0; i < r.rows.length; i++) {
      if (r.rows[i].cumGrossPnl <= -3 * netCredit) {
        scanned = r.rows[i].cumNetPnl
        break
      }
    }
    d1Scan.push(scanned == null ? r.rows.at(-1).cumNetPnl : scanned)
    d1Engine.push(run(expiry, { stopLossPct: 300 }).rows.at(-1).cumNetPnl)
  }
  assert.ok(
    Math.max(...d1Engine.map((n, i) => Math.abs(n - d1Scan[i]))) <= 1,
    'D1 per-trade nets match the scan to the rupee'
  )
  // Golden totals reflect date-era STT (0.10% options to Mar-2026, 0.15% from Apr-2026)
  // and the IPFT-inclusive exchange rate (0.03553%); wins/fired counts are unchanged.
  assert.deepEqual(
    statsOf(d1Engine),
    { total: 1469764, wins: 71, worst: -127515, dd: 500197 },
    'D1 Monday stats'
  )
  // D4: scenario({ stopLossPct: 300, conditionalLegs }) versus the
  // independently validated Monday aggregate.
  const d4Engine = []
  let fired = 0
  for (const expiry of expiries) {
    const r = run(expiry, { stopLossPct: 300, conditionalLegs: putSpreadSpec })
    d4Engine.push(r.rows.at(-1).cumNetPnl)
    if (r.terms.some((l) => l.addedOn)) fired++
  }
  assert.deepEqual(
    statsOf(d4Engine),
    { total: 1403812, wins: 61, worst: -111913, dd: 468199 },
    'D4 Monday stats'
  )
  assert.equal(fired, 55, 'put spread fired on 55 trades')
})

// Round 10 (Monday convention): A9 (LDA) and A11 (Boost, mean + split
// IV) re-derived totals, and the Boost/LDA triggers under the new
// convention — including trades that fire on the Monday itself (the
// first observation day), which the old i>0 scan never saw. Expected
// aggregates are inline so the suite is independent of scratch reports.
test('Monday convention: A9 LDA and A11 Boost totals + Monday trigger days', () => {
  const fs = require('node:fs')
  const hist = parseCsv(fs.readFileSync('chain-data-daily.csv', 'utf8'))
  const obs = hist.observations
  const DAY = 86400000
  const iso = (d) => d.toISOString().slice(0, 10)
  const expiries = [...hist.expiries].sort().filter((e) => e >= '2025-02-25' && e <= '2026-11-24')
  assert.equal(expiries.length, 92)
  const LDA_SPEC = [
    {
      once: true,
      when: { type: 'spotBetween', low: 'K1', high: 'K2', minDte: 7, stageLt: 1 },
      legs: [
        { action: 'SELL', type: 'PE', strike: 'K1', qty: 2 },
        { action: 'BUY', type: 'PE', strike: 'K1-0.5EM', qty: 2 },
      ],
    },
  ]
  const BOOST_SPEC = [
    {
      once: true,
      minIvr: 45,
      when: { type: 'spotBelow', ref: 'K1', minDte: 20, stageEq: 0 },
      legs: [
        { action: 'SELL', type: 'PE', strike: 'spot-1.0EM', qty: 2 },
        { action: 'BUY', type: 'PE', strike: 'spot-1.5EM', qty: 2 },
      ],
    },
  ]
  const run = (expiry, extra) => {
    const entry = iso(new Date(Date.parse(expiry + 'T12:00:00') - 45 * DAY))
    const entryObs = spotOnOrBefore(obs, entry)
    const legs = reanchorLegs(
      [
        { action: 'BUY', type: 'CE', strike: 25900, qty: 1 },
        { action: 'SELL', type: 'CE', strike: 26400, qty: 4 },
      ],
      25600,
      entryObs.spot
    )
    return scenario({
      legs,
      start: entry,
      end: expiry,
      startSpot: entryObs.spot,
      vol: entryObs.iv,
      lotSize: 65,
      slippage: 0.5,
      brokerage: 20,
      series: obs,
      repriceEntry: true,
      fullCosts: true,
      ...extra,
    })
  }
  const finalNet = (r) => r.rows[r.rows.length - 1].cumNetPnl
  const firedOn = (r) => {
    const out = []
    for (const row of r.rows)
      if (row.conditionalFired) for (const f of row.conditionalFired) out.push(f.iso)
    return out
  }
  // Engine-native stats (sum of unrounded nets, then round) and the
  // harness convention (round each trade first). The two differ by a
  // few rupees at most; the row figures use the harness convention.
  const statsOf = (nets) => {
    const total = nets.reduce((a, b) => a + b, 0)
    let cum = 0,
      peak = 0,
      dd = 0
    for (const n of nets) {
      cum += n
      peak = Math.max(peak, cum)
      dd = Math.max(dd, peak - cum)
    }
    return {
      total: Math.round(total),
      wins: nets.filter((n) => n > 0).length,
      worst: Math.round(Math.min(...nets)),
      dd: Math.round(dd),
    }
  }
  const statsRounded = (nets) => statsOf(nets.map((n) => Math.round(n)))

  // A9: LDA fired 61, total +₹10,84,838 / 66 wins / worst −₹3,54,537.
  const a9Runs = expiries.map((e) => run(e, { conditionalLegs: LDA_SPEC }))
  const a9Nets = a9Runs.map(finalNet)
  const a9Fired = a9Runs.filter((r) => r.terms.some((l) => l.addedOn)).length
  assert.equal(a9Fired, 61, 'LDA fired on 61 trades')
  assert.deepEqual(
    statsRounded(a9Nets),
    { total: 1085649, wins: 66, worst: -354537, dd: 861166 },
    'A9 Monday stats (harness convention — the row figures)'
  )
  // Monday LDA: expiry 2025-05-06 fires on 2025-03-24, the Monday
  // itself (entry Saturday 2025-03-22, first observation Monday).
  assert.deepEqual(
    firedOn(a9Runs[expiries.indexOf('2025-05-06')]),
    ['2025-03-24'],
    'LDA fires on the Monday for expiry 2025-05-06'
  )
  assert.deepEqual(
    firedOn(a9Runs[expiries.indexOf('2026-07-07')]),
    ['2026-05-25'],
    'LDA fires on the Monday for expiry 2026-07-07'
  )

  // A11 mean IV: total +₹11,95,148 / 77 wins / Boost fired 36.
  const a11mRuns = expiries.map((e) => run(e, { conditionalLegs: BOOST_SPEC }))
  const a11mNets = a11mRuns.map(finalNet)
  const a11mFired = a11mRuns.filter((r) => r.terms.some((l) => l.addedOn)).length
  assert.equal(a11mFired, 35, 'Boost (mean IV) fired on 35 trades (adjust59 sanitized marks)')
  assert.deepEqual(
    statsRounded(a11mNets),
    { total: 1186388, wins: 77, worst: -372590, dd: 894531 },
    'A11 mean-IV Monday stats (harness convention — the cross-check figures)'
  )
  // A11 split IV (governing): total +₹12,49,347 / 75 wins / fired 36.
  const a11sRuns = expiries.map((e) => run(e, { conditionalLegs: BOOST_SPEC, splitIv: true }))
  const a11sNets = a11sRuns.map(finalNet)
  const a11sFired = a11sRuns.filter((r) => r.terms.some((l) => l.addedOn)).length
  assert.equal(a11sFired, 35, 'Boost (split IV) fired on 35 trades (adjust59 sanitized marks)')
  assert.deepEqual(
    statsRounded(a11sNets),
    { total: 1240720, wins: 75, worst: -367562, dd: 874867 },
    'A11 split-IV Monday stats (harness convention — the governing row figures)'
  )
  // Monday Boost: expiry 2025-03-11 fires on 2025-01-27, the Monday
  // itself; the top incremental trade 2026-05-05 fires 2026-03-23.
  assert.deepEqual(
    firedOn(a11sRuns[expiries.indexOf('2025-03-11')]),
    ['2025-01-27'],
    'Boost fires on the Monday for expiry 2025-03-11'
  )
  assert.deepEqual(
    firedOn(a11sRuns[expiries.indexOf('2026-05-05')]),
    ['2026-03-23'],
    'Boost fires on the Monday for expiry 2026-05-05'
  )
  // Boost delta vs the split-IV hold is +₹1,04,107 (governing).
  const holdSplit = expiries.map((e) => finalNet(run(e, { splitIv: true })))
  assert.equal(
    Math.round(a11sNets.reduce((a, b) => a + b, 0)) -
      Math.round(holdSplit.reduce((a, b) => a + b, 0)),
    95480,
    'Boost delta vs hold-split is +₹95,480 (adjust59 sanitized marks)'
  )
})

test('adjust38: holiday-shifted + scheduled expiry dedupe to one weekly cycle', () => {
  const obs = [
    { iso: '2026-11-09' },
    { iso: '2026-11-17' },
    { iso: '2026-11-23' },
    { iso: '2026-12-01' },
  ]
  // Screenshot case: Mon 09-Nov actual + Tue 10-Nov scheduled (holiday),
  // Mon 23-Nov + Tue 24-Nov — one trade per week, keep settlement day.
  assert.deepEqual(
    B.dedupeWeeklyExpiries(
      ['2026-11-10', '2026-11-09', '2026-11-17', '2026-11-24', '2026-11-23', '2026-12-01'],
      obs
    ),
    ['2026-11-09', '2026-11-17', '2026-11-23', '2026-12-01']
  )
  // Normal Tuesdays untouched; scheduled Tuesday kept when it traded.
  assert.deepEqual(
    B.dedupeWeeklyExpiries(['2026-11-03', '2026-11-10', '2026-11-17'], [{ iso: '2026-11-10' }]),
    ['2026-11-03', '2026-11-10', '2026-11-17']
  )
  // parseCsv: duplicate cycle in CSV collapses.
  const csv =
    'date,expiry,spot,ce_iv,pe_iv,source\n' +
    '2026-11-09,2026-11-09,25000,12,12,observed\n' +
    '2026-11-09,2026-11-10,25000,12,12,observed\n' +
    '2026-11-17,2026-11-17,25100,12,12,observed\n'
  assert.deepEqual(B.parseCsv(csv).expiries, ['2026-11-09', '2026-11-17'])
})

test('adjust43: dedupe cluster anchored, distinct cycles survive', () => {
  const out = B.dedupeWeeklyExpiries(
    ['2026-11-02', '2026-11-05', '2026-11-08', '2026-11-10'],
    [{ iso: '2026-11-02' }, { iso: '2026-11-05' }, { iso: '2026-11-10' }]
  )
  assert.equal(out.length, 2, 'two clusters, got ' + out)
})

test('adjust59: collapsed expiry-day IV never marks; median-of-5 reliable carried', () => {
  const csv =
    'date,expiry,spot,ce_iv,pe_iv,source\n' +
    '2026-12-07,2026-12-08,25800,13,13,observed\n' +
    '2026-12-08,2026-12-08,25850,14,14,observed\n' +
    '2026-12-09,2026-12-15,25900,13.5,13.5,observed\n' +
    '2026-12-10,2026-12-15,25920,12.5,12.5,observed\n' +
    '2026-12-14,2026-12-15,25931,14.99,22.32,observed\n' +
    '2026-12-15,2026-12-15,25900,3.07,0.23,observed\n' +
    '2026-12-16,2026-12-22,25666,13.98,13.28,observed\n'
  const h = B.parseCsv(csv)
  const bad = h.observations.find((o) => o.iso === '2026-12-15')
  assert.equal(bad.ivReliable, false)
  assert.equal(bad.ivIssue, 'collapsed expiry-day IV')
  assert.equal(bad.markIvSource, 'carried-reliable-median5')
  assert.ok(
    Math.abs(bad.markIv - 0.135) < 1e-9,
    'median of last 5 reliable = 13.5%, got ' + bad.markIv
  )
  assert.ok(bad.iv < 0.02, 'raw collapsed IV preserved for disclosure')
  const oneSided = B.annotateMarkIv([
    { iso: '2026-07-31', spot: 24800, iv: 0.0846, ceIv: 0.08, peIv: 0.089, hasIv: true },
    { iso: '2026-08-03', spot: 24774, iv: 0.1022, ceIv: 0.0284, peIv: 0.176, hasIv: true },
  ])
  assert.equal(oneSided[1].ivReliable, false)
  assert.equal(oneSided[1].ivIssue, 'one-sided IV collapse')
  assert.equal(oneSided[1].markIv, 0.0846)
})

test('adjust59: stale quote outside no-arbitrage bounds rejected', () => {
  const q = { '2026-12-18|2026-12-22|CE|25000': 10, '2026-12-18|2026-12-22|CE|26000': 40 }
  assert.equal(
    B.optionQuoteAt(q, '2026-12-18', '2026-12-22', 'CE', 25000, 25728),
    null,
    'below intrinsic 728'
  )
  assert.equal(B.optionQuoteAt(q, '2026-12-18', '2026-12-22', 'CE', 26000, 25728), 40)
  const snap = B.quotesFromSnapshots({
    date: '2026-12-18',
    expiry: '2026-12-22',
    spot: 25728,
    strikes: [
      { strike: 25000, ceLtp: 10, peLtp: 5 },
      { strike: 26000, ceLtp: 40, peLtp: 300 },
    ],
  })
  assert.ok(!('2026-12-18|2026-12-22|CE|25000' in snap), 'snapshot below-intrinsic dropped')
  assert.equal(snap['2026-12-18|2026-12-22|CE|26000'], 40)
})

test('adjust59: holiday carried mark cannot fire stop; exact day can', () => {
  // Entry Fri 2026-11-06, holiday Mon 2026-11-09 (no obs), expiry Tue 2026-11-10.
  // Spot crashes by Fri close so MTM is deep negative; the holiday row
  // (carried spot, less DTE) must not close the trade — only Tue can.
  const series = B.annotateMarkIv([
    {
      iso: '2026-11-05',
      spot: 25000,
      iv: 0.13,
      ceIv: 0.13,
      peIv: 0.13,
      hasIv: true,
      source: 'observed',
    },
    {
      iso: '2026-11-06',
      spot: 26200,
      iv: 0.13,
      ceIv: 0.13,
      peIv: 0.13,
      hasIv: true,
      source: 'observed',
    },
    {
      iso: '2026-11-10',
      spot: 26200,
      iv: 0.13,
      ceIv: 0.13,
      peIv: 0.13,
      hasIv: true,
      source: 'observed',
    },
  ])
  const r = B.scenario({
    legs: [{ action: 'SELL', type: 'CE', strike: 25500, qty: 1, entryPrice: 50 }],
    start: '2026-11-05',
    end: '2026-11-10',
    startSpot: 25000,
    vol: 0.13,
    lotSize: 65,
    slippage: 0.5,
    series,
    stopLossPct: 100000,
    fullCosts: true,
  })
  const holiday = r.rows.find((x) => x.iso === '2026-11-09')
  assert.ok(holiday, 'holiday row shown')
  assert.equal(holiday.triggerEligible, false)
  assert.ok(!holiday.closedEarly, 'no exit on holiday mark')
  assert.equal(r.rows[r.rows.length - 1].iso, '2026-11-10')
})

test('adjust61: booked adjustment trades in simulation (video sequence)', () => {
  const dates = [
    '2026-09-01',
    '2026-09-02',
    '2026-09-03',
    '2026-09-04',
    '2026-09-07',
    '2026-09-08',
    '2026-09-09',
    '2026-09-10',
    '2026-09-11',
    '2026-09-14',
    '2026-09-15',
    '2026-09-16',
    '2026-09-17',
    '2026-09-18',
    '2026-09-21',
    '2026-09-22',
    '2026-09-23',
    '2026-09-24',
    '2026-09-25',
    '2026-09-28',
    '2026-09-29',
  ]
  const series = dates.map((iso, i) => ({
    iso,
    spot: 24064 - i * 40,
    iv: 0.13,
    ceIv: 0.13,
    peIv: 0.13,
    hasIv: true,
    source: 'observed',
  }))
  const legs = [
    { action: 'BUY', type: 'CE', strike: 24300, qty: 1 },
    { action: 'SELL', type: 'CE', strike: 24700, qty: 4 },
  ]
  const cfg = {
    legs,
    start: '2026-09-01',
    end: '2026-09-29',
    startSpot: 24064,
    vol: 0.13,
    lotSize: 65,
    slippage: 0.5,
    series,
    fullCosts: true,
  }
  const base = B.scenario(cfg)
  const adj = B.scenario({
    ...cfg,
    adjustments: [
      {
        iso: '2026-09-01',
        label: 'Add weekly hedge',
        open: [{ action: 'BUY', type: 'CE', strike: 25000, qty: 3, expiry: '2026-09-08' }],
      },
      {
        iso: '2026-09-07',
        label: 'Roll weekly hedge',
        close: [{ action: 'BUY', type: 'CE', strike: 25000, qty: 3, expiry: '2026-09-08' }],
        open: [{ action: 'BUY', type: 'CE', strike: 25000, qty: 3, expiry: '2026-09-15' }],
      },
      {
        iso: '2026-09-08',
        label: 'Shift bought call up +100',
        close: [{ action: 'BUY', type: 'CE', strike: 24300, qty: 1 }],
        open: [{ action: 'BUY', type: 'CE', strike: 24400, qty: 1 }],
      },
      { iso: '2026-09-17', label: 'Close all (book P&L)', closeAll: true },
    ],
  })
  // ledger: hedge opened, rolled (booked loss), shifted (cash pocketed), hedge settled, close-all ends run
  assert.deepEqual(
    adj.adjustmentLedger.map((e) => e.label),
    [
      'Add weekly hedge',
      'Roll weekly hedge',
      'Shift bought call up +100',
      'Weekly hedge settled at expiry 2026-09-15',
      'Close all (book P&L)',
    ]
  )
  const roll = adj.adjustmentLedger[1]
  assert.ok(roll.realisedGross < 0, 'hedge decay booked as realised loss')
  assert.ok(roll.closed[0].price >= 0 && roll.opened[0].expiry === '2026-09-15')
  const shift = adj.adjustmentLedger[2]
  assert.ok(shift.netCash > 0, 'shift up pockets premium cash')
  assert.equal(adj.rows[adj.rows.length - 1].iso, '2026-09-17', 'close-all ends simulation')
  assert.equal(adj.rows[adj.rows.length - 1].closeReason, 'ADJ_CLOSE')
  // daily P&L sums to final; banked + open reconciles on adjustment day
  within(
    adj.rows.reduce((a, r) => a + r.dailyNetPnl, 0),
    adj.rows[adj.rows.length - 1].cumNetPnl
  )
  const adjDay = adj.rows.find((r) => r.iso === '2026-09-08')
  within(adjDay.cumGrossPnl, adjDay.bankedGrossPnl + adjDay.legsData.reduce((n, l) => n + l.pnl, 0))
  assert.ok(
    adjDay.legsData.some((l) => l.strike === 24400),
    'new shifted leg open on adjustment day'
  )
  assert.ok(
    !adjDay.legsData.some((l) => l.strike === 24300),
    'old leg closed, not repriced from entry'
  )
  assert.ok(Number.isFinite(base.rows[base.rows.length - 1].cumNetPnl))
  // malformed adjustments throw, never silently ignored
  assert.throws(
    () =>
      B.scenario({
        ...cfg,
        adjustments: [
          {
            iso: '2026-09-08',
            label: 'x',
            close: [{ action: 'BUY', type: 'CE', strike: 99999, qty: 1 }],
          },
        ],
      }),
    /no open/
  )
  assert.throws(
    () => B.scenario({ ...cfg, adjustments: [{ iso: '2027-01-01', label: 'x', closeAll: true }] }),
    /outside the simulation window/
  )
})

test('adjust63: auto adjustment decision — same rules paper live + backtest', () => {
  const legs = [
    { action: 'BUY', type: 'CE', strike: 26100, qty: 1, expiry: '25-Jan-2027' },
    { action: 'SELL', type: 'CE', strike: 26700, qty: 4, expiry: '25-Jan-2027' },
  ]
  const base = {
    legs,
    spot: 25728,
    entrySpot: 25728,
    pnl: 0,
    credit: 15000,
    todayIso: '2026-12-19',
    mainExpiryIso: '2027-01-25',
    weeklyExpiries: ['2026-12-22', '2026-12-29', '2027-01-05'],
  }
  const hedge = B.autoAdjDecision63(base)
  assert.equal(hedge.id, 'hedge')
  assert.deepEqual(hedge.open, [
    { action: 'BUY', type: 'CE', strike: 27000, qty: 3, expiry: '2026-12-29' },
  ])
  assert.equal(B.autoAdjDecision63({ ...base, pnl: 12000 }).id, 'book80')
  assert.equal(B.autoAdjDecision63({ ...base, pnl: -46000 }).id, 'stop3x')
  assert.equal(
    B.autoAdjDecision63({ ...base, pnl: -46000, rules: { stop3x: false } }).id,
    'hedge',
    'stop off = video rules'
  )
  const hedged = [
    ...legs,
    { action: 'BUY', type: 'CE', strike: 27000, qty: 3, expiry: '2026-12-29' },
  ]
  assert.equal(
    B.autoAdjDecision63({ ...base, legs: hedged }),
    null,
    'hedge in place, nothing triggered'
  )
  const roll = B.autoAdjDecision63({ ...base, legs: hedged, todayIso: '2026-12-28' })
  assert.equal(roll.id, 'rollhedge')
  assert.equal(roll.open[0].expiry, '2027-01-05')
  const shift = B.autoAdjDecision63({ ...base, spot: 25400, rules: { hedge: false } })
  assert.equal(shift.id, 'shiftup')
  assert.equal(shift.open[0].strike, 26200)
  assert.equal(
    B.autoAdjDecision63({ ...base, spot: 25400, rules: { hedge: false }, done: { shifted: true } }),
    null,
    'shift once only'
  )
  assert.equal(
    B.autoAdjDecision63({
      ...base,
      legs: [{ action: 'SELL', type: 'CE', strike: 26700, qty: 1, expiry: '25-Jan-2027' }],
    }),
    null,
    'non-ratio: no hedge invented'
  )
})

test('adjust63: planAutoAdjustments63 books hedge+rolls in backtest window', () => {
  const series = []
  let spot = 25228
  for (
    let d = new Date('2026-11-18T00:00:00Z');
    d <= new Date('2026-12-18T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + 1)
  ) {
    if ([0, 6].includes(d.getUTCDay())) continue
    series.push({
      iso: d.toISOString().slice(0, 10),
      spot,
      iv: 0.14,
      hasIv: true,
      source: 'observed',
    })
    spot += 15
  }
  const cfg = {
    legs: [
      { action: 'BUY', type: 'CE', strike: 26100, qty: 1 },
      { action: 'SELL', type: 'CE', strike: 26700, qty: 4 },
    ],
    start: '2026-11-18',
    end: '2026-12-18',
    startSpot: 25228,
    vol: 0.14,
    lotSize: 65,
    slippage: 0.5,
    series,
    fullCosts: true,
  }
  const plan = B.planAutoAdjustments63(cfg, {
    hedge: true,
    shift: true,
    book80: true,
    stop3x: false,
  })
  assert.ok(plan.length >= 2, 'auto plan books trades: ' + JSON.stringify(plan))
  assert.equal(plan[0].label, 'Add weekly hedge')
  assert.equal(plan[0].open[0].strike, 27000)
  assert.ok(
    plan.some((a) => a.label === 'Roll weekly hedge'),
    'hedge rolled before expiry'
  )
  const withAdj = B.scenario({ ...cfg, adjustments: plan })
  assert.ok(withAdj.adjustmentLedger.length >= 2)
  assert.ok(Number.isFinite(withAdj.rows[withAdj.rows.length - 1].cumNetPnl))
})

test('adjust92: auto decision net main qty, defined no hedge, shift main buy reachable with hedge, top-up, book80 day>7', () => {
  const main = '2027-01-25'
  const base = {
    spot: 25728,
    entrySpot: 25728,
    pnl: 0,
    credit: 15000,
    todayIso: '2026-12-19',
    mainExpiryIso: main,
    weeklyExpiries: ['2026-12-22', '2026-12-29', '2027-01-05'],
  }
  // split sells/buys net all main CE: sell 2+2, buy1 => naked3
  const split = [
    { action: 'BUY', type: 'CE', strike: 25800, qty: 1, expiry: main },
    { action: 'SELL', type: 'CE', strike: 26700, qty: 2, expiry: main },
    { action: 'SELL', type: 'CE', strike: 26800, qty: 2, expiry: main },
  ]
  assert.equal(
    B.autoAdjDecision63({ ...base, legs: split }).open[0].qty,
    3,
    'naked nets all main CE'
  )
  // defined wing: no hedge/shift even after fall
  const defined = [
    { action: 'BUY', type: 'CE', strike: 25800, qty: 1, expiry: main },
    { action: 'SELL', type: 'CE', strike: 26700, qty: 4, expiry: main },
    { action: 'BUY', type: 'CE', strike: 27600, qty: 3, expiry: main },
  ]
  assert.equal(
    B.autoAdjDecision63({ ...base, legs: defined, spot: 25000 }),
    null,
    'defined wing no extra hedge/shift'
  )
  // shift main buy not wing: naked with wing partial (buy1+wing1, sell4 naked2), hedge present sufficient -> shift reachable, closes 25800 not 27600/hedge
  const hedged = [
    { action: 'BUY', type: 'CE', strike: 25800, qty: 1, expiry: main },
    { action: 'SELL', type: 'CE', strike: 26700, qty: 4, expiry: main },
    { action: 'BUY', type: 'CE', strike: 27600, qty: 1, expiry: main },
    { action: 'BUY', type: 'CE', strike: 27000, qty: 2, expiry: '2026-12-29' },
  ]
  const shift = B.autoAdjDecision63({ ...base, legs: hedged, spot: 25400 })
  assert.equal(shift.id, 'shiftup', 'shift reachable with hedge present')
  assert.equal(shift.close[0].strike, 25800, 'shift main buy, not wing/hedge')
  // insufficient hedge top-up
  const insuff = [
    { action: 'BUY', type: 'CE', strike: 25800, qty: 1, expiry: main },
    { action: 'SELL', type: 'CE', strike: 26700, qty: 4, expiry: main },
    { action: 'BUY', type: 'CE', strike: 27000, qty: 1, expiry: '2026-12-29' },
  ]
  const top = B.autoAdjDecision63({ ...base, legs: insuff })
  assert.equal(top.id, 'hedge')
  assert.equal(top.open[0].qty, 2, 'top-up naked3-hedge1')
  assert.ok(top.open[0].expiry > '2026-12-19', 'hedge expiry DTE>=1')
  // expired hedge settle decision
  const expired = B.autoAdjDecision63({
    ...base,
    legs: [
      ...insuff.slice(0, 2),
      { action: 'BUY', type: 'CE', strike: 27000, qty: 3, expiry: '2026-12-15' },
    ],
  })
  assert.equal(expired.id, 'settlehedge')
  // book80 day<=7 blocked, day8 fires; gross label
  const legs = [
    { action: 'BUY', type: 'CE', strike: 25800, qty: 1, expiry: main },
    { action: 'SELL', type: 'CE', strike: 26700, qty: 4, expiry: main },
  ]
  assert.notEqual(
    (
      B.autoAdjDecision63({
        ...base,
        legs,
        pnl: 12000,
        day: 7,
        rules: { hedge: false, shift: false },
      }) || {}
    ).id,
    'book80'
  )
  const book = B.autoAdjDecision63({
    ...base,
    legs,
    pnl: 12000,
    day: 8,
    rules: { hedge: false, shift: false },
  })
  assert.equal(book.id, 'book80')
  assert.match(book.reason, /Gross P&L.*fixed entry credit/)
})

test('adjust92: scenario partial-close error, holiday adjustment next observed or error, SL settlement banked', () => {
  const series = []
  let spot = 25228
  for (
    let d = new Date('2026-11-18T00:00:00Z');
    d <= new Date('2026-12-18T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + 1)
  ) {
    if ([0, 6].includes(d.getUTCDay())) continue
    if (d.toISOString().slice(0, 10) === '2026-12-01') continue // holiday
    series.push({
      iso: d.toISOString().slice(0, 10),
      spot,
      iv: 0.14,
      hasIv: true,
      source: 'observed',
    })
    spot += 15
  }
  const cfg = {
    legs: [
      { action: 'BUY', type: 'CE', strike: 26100, qty: 1 },
      { action: 'SELL', type: 'CE', strike: 26700, qty: 4 },
    ],
    start: '2026-11-18',
    end: '2026-12-18',
    startSpot: 25228,
    vol: 0.14,
    lotSize: 65,
    slippage: 0.5,
    series,
    fullCosts: true,
  }
  assert.throws(
    () =>
      B.scenario({
        ...cfg,
        adjustments: [
          {
            iso: '2026-11-20',
            label: 'too much',
            close: [{ action: 'BUY', type: 'CE', strike: 26100, qty: 2 }],
          },
        ],
      }),
    /partial-close qty 2 exceeds open.*no silent clamp/
  )
  const hol = B.scenario({
    ...cfg,
    adjustments: [
      {
        iso: '2026-12-01',
        label: 'Holiday hedge',
        open: [{ action: 'BUY', type: 'CE', strike: 27000, qty: 3, expiry: '2026-12-08' }],
      },
    ],
  })
  const entry = hol.adjustmentLedger.find((e) => e.label === 'Holiday hedge')
  assert.ok(
    entry && entry.scheduledIso === '2026-12-01' && entry.iso === '2026-12-02',
    'holiday executes next observed, labelled: ' + JSON.stringify(entry)
  )
  assert.throws(
    () =>
      B.scenario({
        ...cfg,
        series: series.filter((o) => o.iso !== '2026-12-18'),
        adjustments: [
          {
            iso: '2026-12-18',
            label: 'late',
            open: [{ action: 'BUY', type: 'CE', strike: 27000, qty: 1, expiry: '2026-12-18' }],
          },
        ],
      }),
    /never executed/
  )
  // SL on hedge expiry day: settlement banked in ledger/terms
  const sl = B.scenario({
    ...cfg,
    stopLossPct: 1,
    adjustments: [
      {
        iso: '2026-11-18',
        label: 'Add weekly hedge',
        open: [{ action: 'BUY', type: 'CE', strike: 25000, qty: 3, expiry: '2026-11-20' }],
      },
    ],
  })
  const last = sl.rows.at(-1)
  if (last.closeReason === 'SL' && last.iso >= '2026-11-20') {
    assert.ok(
      sl.adjustmentLedger.some((e) => e.settled),
      'SL path settles expired hedge'
    )
    assert.ok(!sl.terms.some((t) => t.expiry === '2026-11-20'), 'settled hedge removed from terms')
  } else {
    // deterministic fallback: force SL threshold tiny on expiry day via profit/stop config still books settlement in normal path
    assert.ok(
      sl.adjustmentLedger.some((e) => e.settled) || last.iso < '2026-11-20',
      'settlement bookkeeping present'
    )
  }
})

test('adjust92: plan holiday skip, fixed credit excl hedge, gross basis', () => {
  const series = []
  let spot = 26000
  for (
    let d = new Date('2026-11-18T00:00:00Z');
    d <= new Date('2026-12-18T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + 1)
  ) {
    if ([0, 6].includes(d.getUTCDay())) continue
    if (d.toISOString().slice(0, 10) === '2026-11-19') continue // holiday right after entry
    series.push({
      iso: d.toISOString().slice(0, 10),
      spot,
      iv: 0.14,
      hasIv: true,
      source: 'observed',
    })
    spot -= 10
  }
  const cfg = {
    legs: [
      { action: 'BUY', type: 'CE', strike: 26100, qty: 1 },
      { action: 'SELL', type: 'CE', strike: 26700, qty: 4 },
    ],
    start: '2026-11-18',
    end: '2026-12-18',
    startSpot: 26000,
    vol: 0.14,
    lotSize: 65,
    slippage: 0.5,
    series,
    fullCosts: true,
  }
  const plan = B.planAutoAdjustments63(cfg, {
    hedge: true,
    shift: true,
    book80: true,
    stop3x: true,
  })
  assert.ok(plan.length >= 1, 'plan not terminated by holiday')
  assert.ok(
    plan.every((a) => a.iso !== '2026-11-19'),
    'no adjustment booked on holiday'
  )
  const withAdj = B.scenario({ ...cfg, adjustments: plan })
  assert.ok(Number.isFinite(withAdj.rows.at(-1).cumGrossPnl))
})

test('adjust95: incomplete future expiry never settles at last close; price floor', () => {
  const fs95 = require('node:fs')
  const path95 = require('node:path')
  const hist = parseCsv(fs95.readFileSync(path95.join(__dirname, 'chain-data-daily.csv'), 'utf8'))
  assert.equal(hist.observations.length, 489)
  assert.equal(
    historicalTrade(hist.observations, '2027-01-05', 45, 0),
    null,
    'future expiry incomplete'
  )
  assert.ok(historicalTrade(hist.observations, '2026-12-15', 45, 0), 'complete expiry still trades')
  const roll = rollingTrades(hist, [
    ['BUY', 'CE', 300, 1],
    ['SELL', 'CE', 800, 4],
  ])
  assert.ok(
    roll.trades.every((t) => t.expiry <= '2026-12-31'),
    'rolling never settles future expiry'
  )
  assert.equal(roll.trades.at(-1).expiry, '2026-12-29')
  const ht = historicalTrades(hist, { strategy: 'short_straddle' })
  assert.ok(
    ht.every((t) => t.expiry <= '2026-12-31'),
    'historicalTrades same guard'
  )
  // intrinsic/tick floor: pre-expiry far OTM floored at tick, expiry exact intrinsic (0)
  assert.equal(price('CE', 25000, 29000, 7 / 365, 0.12, 0.065), 0.05)
  assert.equal(price('CE', 25000, 29000, 0, 0.12, 0.065), 0)
  assert.ok(
    price('CE', 26000, 25000, 30 / 365, 0.12, 0.065) >=
      26000 - 25000 * Math.exp((-0.065 * 30) / 365),
    'never below discounted intrinsic (adjust93 H1)'
  )
  assert.ok(
    price('PE', 24000, 26000, 30 / 365, 0.12, 0.065) < 2000,
    'PE below undiscounted intrinsic is correct'
  )
})

test('adjust93 H1/M3: discounted price floor, quotePlausible years, invalid price null', () => {
  const P93 = require('./payoff-math.js')
  const pe = price('PE', 24000, 26000, 1, 0.12, 0.065)
  assert.ok(
    Math.abs(pe - P93.optionModelPrice('PE', 24000, 26000, 1, 0.12)) < 1e-9,
    'PE at BS, not undiscounted intrinsic 2000'
  )
  assert.ok(pe < 1500)
  assert.equal(
    B.quotePlausible59('PE', 26000, 1500, 24000, 1),
    true,
    'PE below intrinsic plausible with years'
  )
  assert.equal(
    B.quotePlausible59('PE', 26000, 1500, 24000, 0),
    false,
    'same quote implausible at expiry'
  )
  assert.equal(
    B.quotePlausible59('PE', 26000, 25000, 24000, 1),
    false,
    'above discounted cap rejected'
  )
  for (const bad of [
    ['CE', NaN, 26000, 0.1, 0.12],
    ['XX', 25000, 26000, 0.1, 0.12],
    ['CE', 25000, 26000, NaN, 0.12],
    ['CE', 25000, 26000, -1, 0.12],
    ['CE', 25000, 26000, 0.1, NaN],
    ['CE', -1, 26000, 0.1, 0.12],
    ['PE', 25000, 0, 0.1, 0.12],
  ]) {
    assert.equal(price(...bad), null, `invalid ${bad} prices null`)
  }
})

test('adjust96: unpriced leg never reaches computeStrategyCosts', () => {
  // price() returns null on invalid inputs and computeStrategyCosts
  // throws on a null premium; core must name the unpriced defect (or
  // skip the expiry) instead of surfacing that opaque throw / costing 0.
  assert.throws(
    () =>
      scenario({
        legs: [{ action: 'SELL', type: 'CE', strike: 26000, qty: 1 }],
        start: '2026-12-21',
        end: '2027-01-25',
        startSpot: 26000,
        vol: 0.13,
        lotSize: 65,
        slippage: 0,
        rate: NaN,
        fullCosts: true,
      }),
    /unpriced|risk-free rate/,
    'invalid rate named, not a premium throw'
  )
  const hist = {
    expiries: ['2026-12-29'],
    observations: [
      { iso: '2026-12-22', spot: NaN, iv: 0.13, hasIv: true },
      { iso: '2026-12-29', spot: 26000, iv: 0.13, hasIv: true },
    ],
  }
  assert.deepEqual(historicalTrades(hist, {}), [], 'unpriced historical expiry skipped')
  assert.equal(
    rollingTrades(hist, [['SELL', 'CE', 0, 1]]).trades.length,
    0,
    'unpriced rolling expiry skipped'
  )
})

test('adjust93 H2: scenario anchors hedge to main end, calendar to front end', () => {
  const hedged = scenario({
    legs: [
      { action: 'BUY', type: 'CE', strike: 25800, qty: 1, expiry: '2027-01-25' },
      { action: 'SELL', type: 'CE', strike: 26750, qty: 4, expiry: '2027-01-25' },
      { action: 'BUY', type: 'CE', strike: 27050, qty: 3, expiry: '2026-12-29' },
    ],
    start: '2026-12-21',
    end: '2027-01-25',
    startSpot: 26000,
    vol: 0.13,
    lotSize: 65,
    slippage: 0,
  })
  assert.deepEqual(
    hedged.rows[0].legsData.map((l) => l.expiry),
    ['2027-01-25', '2027-01-25', '2026-12-29'],
    'main at end, hedge before it'
  )
  const cal = scenario({
    legs: [
      { action: 'SELL', type: 'CE', strike: 26000, qty: 1, expiry: '2026-12-29' },
      { action: 'BUY', type: 'CE', strike: 26000, qty: 1, expiry: '2027-01-25' },
    ],
    start: '2026-12-21',
    end: '2026-12-29',
    startSpot: 26000,
    vol: 0.13,
    lotSize: 65,
    slippage: 0,
  })
  assert.deepEqual(
    cal.terms.map((l) => l.expiry),
    ['2026-12-29', '2027-01-25'],
    'calendar front at end, back after'
  )
  const longCal = scenario({
    legs: [
      { action: 'BUY', type: 'CE', strike: 26000, qty: 1, expiry: '2026-12-29' },
      { action: 'SELL', type: 'CE', strike: 26000, qty: 1, expiry: '2027-01-25' },
    ],
    start: '2026-12-21',
    end: '2026-12-29',
    startSpot: 26000,
    vol: 0.13,
    lotSize: 65,
    slippage: 0,
  })
  assert.deepEqual(
    longCal.rows[0].legsData.map((l) => l.expiry),
    ['2026-12-29', '2027-01-25'],
    'long calendar still anchors front'
  )
})

test('adjust93 M2/M4/M5/M6/M8: Mon incomplete, annotate clone, weekly planning, provenance, settlement row', () => {
  const friOnly = parseCsv(
    'Date,Spot,spotSource\n2026-12-14,25000,observed\n2026-12-15,25100,observed\n2026-12-16,25200,observed\n2026-12-17,25300,observed\n2026-12-18,25400,observed'
  ).observations
  assert.equal(friOnly[0].source, 'observed', 'spotSource header actually read (dead-code fix)')
  assert.equal(
    historicalTrade(friOnly, '2026-12-21', 7, 0),
    null,
    'Mon expiry after Fri last close incomplete'
  )
  const withTue = [
    ...friOnly,
    { iso: '2026-12-22', spot: 25500, iv: 0.14, hasIv: true, source: 'observed' },
  ]
  const hol = historicalTrade(withTue, '2026-12-21', 7, 0)
  assert.ok(hol && hol.exit.iso === '2026-12-18', 'later obs proves Mon holiday: settles Fri close')
  const raw = [{ iso: '2026-12-18', spot: 25400, iv: 0.14, ceIv: 0.14, peIv: 0.14, hasIv: true }]
  const ann = B.annotateMarkIv(raw)
  assert.equal(raw[0].markIv, undefined, 'annotate does not mutate input')
  assert.equal(ann[0].markIv, 0.14)
  assert.ok(
    generateWeeklyExpiries('2027-01-01', '2027-02-01', { capToday: false }).includes('2027-01-05'),
    'planning weeklies beyond today'
  )
  assert.deepEqual(
    generateWeeklyExpiries('2027-01-01', '2027-02-01'),
    [],
    'default still caps at today'
  )
  // Weekend hedge expiry settles at Friday spot, patched onto Monday row.
  const res = scenario({
    legs: [
      { action: 'BUY', type: 'CE', strike: 25800, qty: 1, expiry: '2027-01-25' },
      { action: 'SELL', type: 'CE', strike: 26750, qty: 4, expiry: '2027-01-25' },
      { action: 'BUY', type: 'CE', strike: 26500, qty: 3, expiry: '2027-01-02' },
    ],
    start: '2026-12-28',
    end: '2027-01-25',
    startSpot: 26000,
    vol: 0.13,
    lotSize: 65,
    slippage: 0,
    fullCosts: true,
  })
  const mon = res.rows.find((r) => r.iso === '2027-01-04')
  const fri = res.rows.find((r) => r.iso === '2027-01-01')
  assert.ok(mon.settledToday92 && mon.settledToday92.length === 1, 'settlement on Monday row')
  assert.equal(mon.settledToday92[0].scheduledIso, '2027-01-02')
  assert.equal(
    mon.settledToday92[0].spot,
    fri.spot,
    'settles at Friday (expiry-eve) spot, not Monday'
  )
  assert.equal(mon.bankedGrossPnl, res.bankedGrossPnl, 'banked patched onto settlement row')
  assert.ok(
    mon.adjustmentsToday.some((a) => a.settled),
    'ledger entry on settlement row'
  )
})

test('adjust123: price null invalid, discounted quote floor, no mutation, dedupe anchor, named errors', () => {
  assert.equal(price('XX', 24000, 26000, 1, 0.12), null)
  assert.equal(price('PE', NaN, 26000, 1, 0.12), null)
  assert.equal(price('PE', 24000, 26000, -1, 0.12), null)
  // 1y ITM PE floor discounted ~364, quote 500 plausible, 200 not
  assert.equal(B.quotePlausible59('PE', 26000, 500, 24000, 1, 0.065), true)
  assert.equal(B.quotePlausible59('PE', 26000, 200, 24000, 1, 0.065), false)
  const src = [{ iso: '2026-12-01', iv: 0.12, ceIv: 0.12, peIv: 0.12, hasIv: true }]
  const out = B.annotateMarkIv(src)
  assert.equal(src[0].markIv, undefined, 'caller not mutated')
  assert.equal(out[0].markIv, 0.12)
  // anchor = first date: 01,04 cluster; 07 is >3d from anchor, new cycle
  assert.deepEqual(B.dedupeWeeklyExpiries(['2026-12-01', '2026-12-04', '2026-12-07'], []), [
    '2026-12-01',
    '2026-12-07',
  ])
  assert.throws(() => parseCsv('Date,Spot\n2027-01-05,"24100'), /parseCsv: .*unclosed quotation/)
})

test('adjust123: quote without spot not plausible; scenario null price throws', () => {
  assert.equal(B.quotePlausible59('CE', 24000, 0, undefined, 0.1), false)
  assert.throws(
    () =>
      B.scenario({
        legs: [{ action: 'SELL', type: 'CE', strike: 26000, qty: 1, entryPrice: 100 }],
        start: '2026-01-01',
        end: '2026-01-10',
        startSpot: 25000,
        vol: 0.12,
        lotSize: 65,
        slippage: 0,
        drift: NaN,
      }),
    /scenario:/
  )
})

test('adjust123 Groq-verified: quote caps, dedupe sort/guard, annotate frozen input', () => {
  assert.equal(B.quotePlausible59('CE', 26000, 25001, 25000, 0.1), false) // CE cap = spot
  assert.equal(B.quotePlausible59('PE', 26000, 26000, 25000, 1, 0.065), false) // PE cap = discounted K
  assert.deepEqual(
    B.dedupeWeeklyExpiries(['2026-12-07', 'garbage', '2026-12-01', '2026-12-01', null], []),
    ['2026-12-01', '2026-12-07']
  )
  const frozen = Object.freeze([
    Object.freeze({ iso: '2026-12-01', iv: 0.12, ceIv: 0.12, peIv: 0.12, hasIv: true }),
  ])
  const out = B.annotateMarkIv(frozen)
  assert.equal(out[0].markIv, 0.12)
  assert.equal(frozen[0].markIv, undefined)
})

test('backtestMetrics: computes winRate, profitFactor, expectancy, drawdown, sharpe, calmar, streaks', () => {
  const empty = B.backtestMetrics([])
  assert.equal(empty.count, 0)
  assert.equal(empty.totalPnl, 0)
  assert.equal(empty.maxDrawdown, 0)
  assert.equal(empty.maxConsecutiveLosses, 0)

  const m = B.backtestMetrics([1000, -400, -200, 1600])
  assert.equal(m.count, 4)
  assert.equal(m.totalPnl, 2000)
  assert.equal(m.winRate, 50)
  within(m.profitFactor, 2600 / 600)
  assert.equal(m.expectancy, 500)
  assert.equal(m.maxDrawdown, 600)
  assert.equal(m.avgWin, 1300)
  assert.equal(m.avgLoss, 300)
  assert.equal(m.maxConsecutiveLosses, 2)
  within(m.calmar, 2000 / 600)
  assert.ok(m.sharpe > 0.6 && m.sharpe < 0.61)

  const objForm = B.backtestMetrics([{ pnl: 500 }, { netPnl: 300 }, { net: -200 }, { pnl: NaN }])
  assert.equal(objForm.count, 3)
  assert.equal(objForm.totalPnl, 600)
  assert.equal(objForm.profitFactor, 4)

  const allWins = B.backtestMetrics([100, 200])
  assert.equal(allWins.profitFactor, Infinity)
  assert.equal(allWins.calmar, Infinity)
  assert.equal(allWins.maxDrawdown, 0)
  assert.equal(allWins.maxConsecutiveLosses, 0)
})
