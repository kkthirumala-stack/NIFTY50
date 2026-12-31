// Options-simulator engine verification.  Run: node --test simulator.test.js
const test = require('node:test')
const assert = require('node:assert/strict')
const P = require('./payoff-math.js')
const B = require('./backtest-core.js')

const L = 65
const leg = (a, t, k, e, q = 1) => ({ action: a, type: t, strike: k, entryPrice: e, qty: q })
const IC = [
  leg('SELL', 'PE', 23800),
  leg('BUY', 'PE', 23600),
  leg('SELL', 'CE', 24200),
  leg('BUY', 'CE', 24400),
]
const STRADDLE = [leg('SELL', 'CE', 24000), leg('SELL', 'PE', 24000)]
// Tue 2026-03-03 -> Tue 2026-03-10 (5 trading days). Constant-spot path: drift = vol^2/2 cancels the Ito term.
const base = (extra = {}) => ({
  start: '2026-03-03',
  end: '2026-03-10',
  startSpot: 24000,
  vol: 0.16,
  lotSize: L,
  slippage: 0,
  brokerage: 0,
  repriceEntry: true,
  ...extra,
})
const flat = (legs, extra = {}) => B.scenario(base({ legs, drift: 0.16 ** 2 / 2, ...extra }))

test('day-1 gross P&L is zero (entry is marked at the same model price)', () => {
  const r = flat(IC)
  assert.ok(Math.abs(r.rows[0].cumGrossPnl) < 1e-6)
})

test('expiry-day gross P&L equals the payoff diagram at the final spot (8 core strategies)', () => {
  const sets = {
    'Long Call': [leg('BUY', 'CE', 24000)],
    'Short Call': [leg('SELL', 'CE', 24000)],
    'Long Put': [leg('BUY', 'PE', 24000)],
    'Short Put': [leg('SELL', 'PE', 24000)],
    'Bull Call Spread': [leg('BUY', 'CE', 24000), leg('SELL', 'CE', 24200)],
    'Bear Put Spread': [leg('BUY', 'PE', 24000), leg('SELL', 'PE', 23800)],
    'Iron Condor': IC,
    'Short Straddle': STRADDLE,
  }
  // moves of: flat, +400, -400 via a scripted path of shocks
  for (const [name, legs] of Object.entries(sets))
    for (const shock of [0, 1.5, -1.5]) {
      const r = B.scenario(base({ legs, sample: () => shock }))
      const last = r.rows.at(-1)
      assert.equal(last.dte, 0)
      const expected = P.payoffAt(r.terms, last.spot, L)
      assert.ok(
        Math.abs(last.cumGrossPnl - expected) < 1e-6,
        `${name} shock ${shock}: ${last.cumGrossPnl} vs ${expected}`
      )
    }
})

test('short straddle on a flat path decays monotonically (theta works for the seller)', () => {
  const rows = flat(STRADDLE).rows
  for (let i = 1; i < rows.length; i++)
    assert.ok(rows[i].cumGrossPnl > rows[i - 1].cumGrossPnl, `day ${i}`)
  assert.ok(rows.at(-1).cumGrossPnl > 0)
})

test('aggregate Greeks carry the right sign and match Black-Scholes', () => {
  const row = flat(STRADDLE).rows[0]
  assert.ok(row.netDelta < 0.2 * L * 2 && Math.abs(row.netDelta) < 0.5 * L, 'near delta-neutral') // ATM straddle ~ 0 delta
  assert.ok(row.netTheta > 0, 'short straddle earns theta')
  assert.ok(row.netVega < 0 && row.netGamma < 0)
  const g = P.optionGreeks('CE', 24000, 24000, 7 / 365, 0.16, 0.065)
  const single = flat([leg('SELL', 'CE', 24000)]).rows[0]
  assert.ok(Math.abs(single.netDelta - -g.delta * L) < 1e-6, 'short call delta')
  assert.ok(Math.abs(single.netTheta - -g.theta * L) < 1e-6, 'short call theta')
})

test('costs: net = gross - entry costs; stop-loss / profit-target close the trade', () => {
  const r = flat(IC, { brokerage: 20, slippage: 0.5 })
  assert.equal(r.entryCost, 4 * 20 + 4 * 0.5 * L)
  assert.ok(Math.abs(r.rows[0].cumNetPnl - (r.rows[0].cumGrossPnl - r.entryCost)) < 1e-9)
  const sl = B.scenario(base({ legs: STRADDLE, sample: () => -3, stopLossPct: 20 }))
  assert.equal(sl.rows.at(-1).closeReason, 'SL')
  const pt = flat(STRADDLE, { profitTargetPct: 10 })
  assert.equal(pt.rows.at(-1).closeReason, 'PT')
})

test('Monte Carlo draws genuinely different paths, even when a historical series is loaded', () => {
  const series = [
    { iso: '2026-03-03', spot: 24000, iv: 0.16, hasIv: true },
    { iso: '2026-03-10', spot: 24100, iv: 0.16, hasIv: true },
  ]
  let seed = 7
  const rnd = () => {
    seed = (seed * 16807) % 2147483647
    return (seed / 2147483647 - 0.5) * 3.4
  }
  const mc = B.monteCarlo({ ...base({ legs: STRADDLE }), series, sample: rnd }, 30)
  assert.ok(mc.best - mc.worst > 1000, `paths must differ (range ${mc.best - mc.worst})`)
})

test('carried-forward marks are labelled, not passed off as observed history', () => {
  const series = [
    { iso: '2026-03-03', spot: 24000, iv: 0.16, hasIv: true },
    { iso: '2026-03-10', spot: 24100, iv: 0.16, hasIv: true },
  ]
  const r = B.scenario(base({ legs: STRADDLE, series }))
  assert.equal(r.rows[0].spotSource, 'observed')
  assert.equal(r.rows[2].spotSource, 'carried-forward')
  assert.equal(r.rows.at(-1).spotSource, 'observed')
  const late = B.scenario(base({ legs: STRADDLE, series: [series[0]] }))
  assert.equal(late.rows.at(-1).spotSource, 'carried-forward')
})

test('full cost mode charges exit-side costs and statutory fees, reconciled to the cost engine', () => {
  const r = B.scenario(
    base({ legs: IC, drift: 0.16 ** 2 / 2, brokerage: 20, slippage: 0.5, fullCosts: true })
  )
  const mid = r.rows[2] // still 2 days to expiry: a real closing trade
  const entry =
    P.computeStrategyCosts(
      r.terms,
      L,
      r.terms.map((t) => t.entryPrice),
      { asOf: r.rows[0].iso }
    ).totals.total +
    4 * 0.5 * L
  const closeLegs = r.terms.map((t) => ({ ...t, action: t.action === 'BUY' ? 'SELL' : 'BUY' }))
  const exit =
    P.computeStrategyCosts(
      closeLegs,
      L,
      mid.legsData.map((l) => l.currentPrice),
      { asOf: mid.iso }
    ).totals.total +
    4 * 0.5 * L
  assert.ok(Math.abs(r.entryCost - entry) < 1e-6, 'entry cost incl. statutory')
  assert.ok(Math.abs(mid.exitCost - exit) < 1e-6, 'exit cost')
  assert.ok(Math.abs(mid.cumNetPnl - (mid.cumGrossPnl - entry - exit)) < 1e-6)
  // legs that expire worthless need no closing order, so the last day carries no exit brokerage for them
  const last = r.rows.at(-1)
  assert.equal(
    last.legsData.every((l) => l.currentPrice === 0),
    true
  )
  assert.equal(last.exitCost, 0)
  // default (legacy) mode is unchanged: entry brokerage + slippage only
  const legacy = B.scenario(base({ legs: IC, brokerage: 20, slippage: 0.5 }))
  assert.equal(legacy.entryCost, 4 * 20 + 4 * 0.5 * L)
})

test('CSV IV accepts percent (15.2) and decimal (0.152) forms, rejects nonsense', () => {
  const csv = (iv) => `date,expiry,spot,iv\n2026-03-03,2026-03-10,24000,${iv}\n`
  assert.ok(Math.abs(B.parseCsv(csv('15.2')).observations[0].iv - 0.152) < 1e-9)
  assert.ok(Math.abs(B.parseCsv(csv('0.152')).observations[0].iv - 0.152) < 1e-9)
  assert.equal(B.parseCsv(csv('900')).observations[0].hasIv, false)
})

test('input validation: bad dates, lot size, legs, and strikes are rejected', () => {
  assert.throws(() => B.scenario(base({ legs: IC, end: '2026-03-03' })))
  assert.throws(() => B.scenario(base({ legs: IC, lotSize: 0 })))
  assert.throws(() => B.scenario(base({ legs: IC, lotSize: 65.5 })))
  assert.throws(() => B.scenario(base({ legs: [] })))
  assert.throws(() => B.scenario(base({ legs: [leg('HOLD', 'CE', 24000)] })))
  assert.throws(() => B.scenario(base({ legs: IC, vol: NaN })))
  assert.throws(() => B.scenario(base({ legs: IC, end: '2027-06-01' })))
})

test('stress: extreme spot / IV / span never produce NaN or Infinity', () => {
  for (const spot of [15000, 30000])
    for (const vol of [0.05, 0.8]) {
      const legs = [
        leg('SELL', 'CE', spot, null),
        leg('SELL', 'PE', spot, null),
        leg('BUY', 'CE', spot * 1.1, null),
        leg('BUY', 'PE', spot * 0.9, null),
      ]
      const r = B.scenario({
        legs,
        start: '2026-01-05',
        end: '2026-12-31',
        startSpot: spot,
        vol,
        lotSize: L,
        slippage: 0.5,
        brokerage: 20,
        sample: () => (Math.random() - 0.5) * 4,
      })
      for (const row of r.rows)
        for (const k of [
          'spot',
          'cumGrossPnl',
          'cumNetPnl',
          'netDelta',
          'netGamma',
          'netTheta',
          'netVega',
          'portVal',
        ])
          assert.ok(Number.isFinite(row[k]), `${k} ${spot} ${vol}`)
    }
})

test('parseCsv: daily CSV with ce_iv/pe_iv/source columns parses skew and provenance correctly', () => {
  const csv = `date,expiry,spot,ce_iv,pe_iv,source
2026-01-06,2026-01-13,24000,13.50,14.10,observed
2026-01-07,2026-01-13,24050,13.60,14.20,interpolated
2026-01-13,2026-01-13,24100,13.70,14.30,observed`
  const r = B.parseCsv(csv)
  assert.equal(r.observations.length, 3)
  const o = r.observations[0]
  // ceIv stored as decimal
  assert.ok(Math.abs(o.ceIv - 0.135) < 1e-9, 'ceIv')
  assert.ok(Math.abs(o.peIv - 0.141) < 1e-9, 'peIv')
  // average iv
  assert.ok(Math.abs(o.iv - (0.135 + 0.141) / 2) < 1e-9, 'mean iv')
  assert.equal(o.source, 'observed')
  assert.equal(r.observations[1].source, 'interpolated')
})

test('daily CSV backtest: short weekly straddles on 2025-2026 data give realistic win rate and loss distribution', () => {
  const fs = require('node:fs')
  const csv = fs.readFileSync(require('node:path').join(__dirname, 'chain-data-daily.csv'), 'utf8')
  const hist = B.parseCsv(csv)
  assert.ok(hist.observations.length > 450, 'enough daily rows')

  // Run short weekly straddles using BacktestCore.historicalTrade (entry=each Tuesday, settle=next)
  const results = B.historicalTrades(hist, {
    strategy: 'short_straddle',
    lotSize: 65,
    brokerage: 20,
    slippage: 0.5,
  })
  const wins = results.filter((r) => r.netPnl > 0).length
  const losses = results.filter((r) => r.netPnl < 0).length
  assert.ok(
    wins + losses === results.length && results.length >= 80,
    `enough trades ${results.length}`
  )
  const wr = wins / results.length
  assert.ok(wr > 0.45 && wr < 0.8, `win rate ${(wr * 100).toFixed(1)}% should be 45-80%`)
  const worstLoss = Math.min(...results.map((r) => r.netPnl))
  assert.ok(worstLoss < -10000, `worst trade should exceed -₹10,000 (got ₹${worstLoss.toFixed(0)})`)
  assert.ok(worstLoss > -200000, `worst trade shouldn't exceed -₹2L (got ₹${worstLoss.toFixed(0)})`)
  console.log(
    `  ${results.length} trades | WR ${(wr * 100).toFixed(1)}% | Total ₹${results.reduce((a, r) => a + r.netPnl, 0).toFixed(0)} | Worst ₹${worstLoss.toFixed(0)}`
  )
})
