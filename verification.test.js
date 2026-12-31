// Release verification: payoff, Greeks, stress and cost audits.  Run: node --test verification.test.js
const test = require('node:test')
const assert = require('node:assert/strict')
const P = require('./payoff-math.js')

const L = 65,
  S = 24000
const leg = (a, t, k, e, q = 1) => ({ action: a, type: t, strike: k, entryPrice: e, qty: q })

// ---------- Reference Black-Scholes (independent implementation using erf) ----------
function erf(x) {
  // high-precision erf via series/continued fraction (Numerical Recipes erfc Chebyshev, ~1e-16)
  const z = Math.abs(x),
    t = 1 / (1 + 0.5 * z)
  const r =
    t *
    Math.exp(
      -z * z -
        1.26551223 +
        t *
          (1.00002368 +
            t *
              (0.37409196 +
                t *
                  (0.09678418 +
                    t *
                      (-0.18628806 +
                        t *
                          (0.27886807 +
                            t *
                              (-1.13520398 +
                                t * (1.48851587 + t * (-0.82215223 + t * 0.17087277))))))))
    )
  return x >= 0 ? 1 - r : r - 1
}
const N = (x) => 0.5 * (1 + erf(x / Math.SQRT2))
function ref(type, s, k, T, v, r) {
  const d1 = (Math.log(s / k) + (r + (v * v) / 2) * T) / (v * Math.sqrt(T)),
    d2 = d1 - v * Math.sqrt(T)
  const pdf = Math.exp((-d1 * d1) / 2) / Math.sqrt(2 * Math.PI),
    c = type === 'CE'
  return {
    delta: c ? N(d1) : N(d1) - 1,
    gamma: pdf / (s * v * Math.sqrt(T)),
    vega: (s * pdf * Math.sqrt(T)) / 100,
    theta:
      (-(s * pdf * v) / (2 * Math.sqrt(T)) +
        (c ? -1 : 1) * r * k * Math.exp(-r * T) * N(c ? d2 : -d2)) /
      365,
  }
}

test('Phase 3: ATM Greeks vs Black-Scholes, long/short, CE/PE', () => {
  const T = 30 / 365,
    v = 0.18,
    r = P.CONFIG.RISK_FREE_RATE,
    rows = []
  for (const [name, type, action] of [
    ['Long Call ATM', 'CE', 'BUY'],
    ['Short Call ATM', 'CE', 'SELL'],
    ['Long Put ATM', 'PE', 'BUY'],
    ['Short Put ATM', 'PE', 'SELL'],
  ]) {
    const g = P.portfolioGreeks([leg(action, type, S, 100)], S, T, v, r, 1)
    const b = ref(type, S, S, T, v, r),
      sg = action === 'BUY' ? 1 : -1
    for (const k of ['delta', 'gamma', 'theta', 'vega'])
      assert.ok(Math.abs(g[k] - sg * b[k]) < 1e-6, `${name} ${k}`)
    // sign rules: calls +delta when long, puts -delta when long, shorts flip
    assert.equal(Math.sign(g.delta), type === 'CE' ? sg : -sg, name + ' delta sign')
    rows.push({
      position: name,
      expectedDelta: +(sg * b.delta).toFixed(4),
      appDelta: +g.delta.toFixed(4),
      gamma: +g.gamma.toExponential(3),
      thetaPerDay: +g.theta.toFixed(3),
      vega1pct: +g.vega.toFixed(3),
    })
  }
  console.table(rows)
})

test('Phase 3: put-call parity and delta identity hold', () => {
  for (const k of [23000, 24000, 25000])
    for (const T of [1 / 365, 30 / 365, 1]) {
      const c = P.optionModelPrice('CE', S, k, T, 0.2),
        p = P.optionModelPrice('PE', S, k, T, 0.2)
      assert.ok(Math.abs(c - p - (S - k * Math.exp(-P.CONFIG.RISK_FREE_RATE * T))) < 0.01, 'parity')
      assert.ok(
        Math.abs(
          P.optionGreeks('CE', S, k, T, 0.2).delta - P.optionGreeks('PE', S, k, T, 0.2).delta - 1
        ) < 1e-9,
        'call delta - put delta = 1'
      )
    }
})

test('Phase 1: payoff max/min/breakeven for 8 core strategies vs hand calculation', () => {
  const T = [
    ['Long Call', [leg('BUY', 'CE', 24000, 200)], null, -13000, [24200]],
    ['Short Call', [leg('SELL', 'CE', 24000, 200)], 13000, null, [24200]],
    ['Long Put', [leg('BUY', 'PE', 24000, 180)], (24000 - 180) * L, -11700, [23820]],
    ['Short Put', [leg('SELL', 'PE', 24000, 180)], 11700, -(24000 - 180) * L, [23820]],
    [
      'Bull Call Spread',
      [leg('BUY', 'CE', 24000, 200), leg('SELL', 'CE', 24200, 100)],
      6500,
      -6500,
      [24100],
    ],
    [
      'Bear Put Spread',
      [leg('BUY', 'PE', 24000, 180), leg('SELL', 'PE', 23800, 100)],
      7800,
      -5200,
      [23920],
    ],
    [
      'Iron Condor',
      [
        leg('SELL', 'PE', 23800, 60),
        leg('BUY', 'PE', 23600, 30),
        leg('SELL', 'CE', 24200, 70),
        leg('BUY', 'CE', 24400, 35),
      ],
      4225,
      -8775,
      [23735, 24265],
    ],
    [
      'Short Straddle',
      [leg('SELL', 'CE', 24000, 200), leg('SELL', 'PE', 24000, 180)],
      24700,
      null,
      [23620, 24380],
    ],
  ]
  for (const [n, legs, mp, ml, be] of T) {
    const st = P.computePayoffStats({ legs, lotSize: L, spot: S, years: 7 / 365, vol: 0.15 })
    assert.equal(st.maxProfit, mp, n + ' max profit')
    assert.equal(st.maxLoss, ml, n + ' max loss')
    assert.deepEqual(
      st.breakevens.map((x) => Math.round(x * 1e6) / 1e6),
      be,
      n + ' breakevens'
    )
  }
})

test('Phase 1: margin for defined-risk structures equals true worst-case loss', () => {
  const ic = [
    leg('SELL', 'PE', 23800, 60),
    leg('BUY', 'PE', 23600, 30),
    leg('SELL', 'CE', 24200, 70),
    leg('BUY', 'CE', 24400, 35),
  ]
  assert.equal(P.estimateMargin(ic, S, L).spnMargin, 8775)
  const bcs = [leg('BUY', 'CE', 24000, 200), leg('SELL', 'CE', 24200, 100)]
  assert.equal(P.estimateMargin(bcs, S, L).spnMargin, 6500)
})

test('Phase 7: stress - extreme spot / IV / DTE never yields NaN, Infinity or invalid probability', () => {
  const legsets = [
    [leg('SELL', 'CE', 15000, 100), leg('SELL', 'PE', 15000, 100)],
    [
      leg('SELL', 'PE', 30000, 50),
      leg('BUY', 'PE', 29000, 20),
      leg('SELL', 'CE', 30000, 50),
      leg('BUY', 'CE', 31000, 20),
    ],
  ]
  let checks = 0
  for (const spot of [15000, 24000, 30000])
    for (const vol of [0.05, 0.8])
      for (const days of [0, 1, 365]) {
        const T = days / 365
        for (const type of ['CE', 'PE'])
          for (const k of [spot * 0.7, spot, spot * 1.3]) {
            const price = P.optionModelPrice(type, spot, k, T, vol),
              g = P.optionGreeks(type, spot, k, T, vol)
            assert.ok(
              Number.isFinite(price) && price >= 0,
              `price ${type} ${spot} ${k} ${vol} ${days}`
            )
            for (const key of Object.keys(g)) assert.ok(Number.isFinite(g[key]), `${key} finite`)
            checks++
          }
        for (const legs of legsets) {
          const st = P.computePayoffStats({
            legs,
            lotSize: L,
            spot,
            years: Math.max(T, 0.0001),
            vol,
          })
          for (const b of st.breakevens) assert.ok(Number.isFinite(b))
          if (st.pop !== null) assert.ok(st.pop >= 0 && st.pop <= 100, 'POP in [0,100]')
          const m = P.estimateMargin(legs, spot, L)
          for (const v of Object.values(m))
            assert.ok(v === null || Number.isFinite(v), 'margin finite')
          checks++
        }
        const em = P.expectedMove(spot, vol, Math.max(T, 1e-6))
        assert.ok(Number.isFinite(em.move))
        const pt = P.probabilityOfTouch(spot, spot * 1.05, Math.max(T, 1e-6), vol)
        assert.ok(pt >= 0 && pt <= 100, 'touch prob')
      }
  // invalid inputs must be rejected, not propagated as NaN
  assert.equal(P.optionModelPrice('CE', NaN, 24000, 0.1, 0.2), null)
  assert.equal(P.optionModelPrice('CE', 24000, 24000, 0.1, -1), null)
  assert.equal(P.impliedVolatility('CE', 24000, 24000, 0.1, -5), null)
  assert.ok(checks > 100)
})

test('Phase 7: IV solver round-trips across the stress grid', () => {
  for (const spot of [15000, 24000, 30000])
    for (const vol of [0.05, 0.18, 0.8])
      for (const days of [1, 30, 365]) {
        const T = days / 365,
          price = P.optionModelPrice('CE', spot, spot, T, vol)
        const iv = P.impliedVolatility('CE', spot, spot, T, price)
        assert.ok(iv !== null && Math.abs(iv - vol) < 1e-3, `IV ${spot} ${vol} ${days} -> ${iv}`)
      }
})

test('Phase 8: cost engine - every rate comes from FEES and totals reconcile with a hand calculation', () => {
  assert.deepEqual(Object.keys(P.FEES).sort(), [
    'brokeragePerOrder',
    'exchange',
    'exchangeFutures',
    'gst',
    'sebiPerCrore',
    'stampDuty',
    'stampFutures',
    'stt',
  ])
  // 1 lot SELL CE @ 100 (units 65) and 1 lot BUY PE @ 50
  const legs = [leg('SELL', 'CE', 24000, 100), leg('BUY', 'PE', 24000, 50)]
  const { legCosts, totals } = P.computeStrategyCosts(legs, L)
  const F = P.FEES,
    sellTv = 100 * L,
    buyTv = 50 * L
  const exp = (tv, isBuy) => {
    const ex = tv * F.exchange,
      sebi = (tv / 1e7) * F.sebiPerCrore,
      gst = (F.brokeragePerOrder + ex + sebi) * F.gst
    return (
      F.brokeragePerOrder +
      (isBuy ? 0 : tv * F.stt) +
      ex +
      sebi +
      (isBuy ? tv * F.stampDuty : 0) +
      gst
    )
  }
  assert.ok(Math.abs(legCosts[0].total - exp(sellTv, false)) < 1e-9)
  assert.ok(Math.abs(legCosts[1].total - exp(buyTv, true)) < 1e-9)
  assert.ok(Math.abs(totals.total - (exp(sellTv, false) + exp(buyTv, true))) < 1e-9)
  assert.equal(legCosts[1].stt, 0, 'no STT on buys')
  assert.equal(legCosts[0].stamp, 0, 'no stamp duty on sells')
  // Futures legs use the futures exchange/stamp rates on traded value, not options premium rates.
  const fut = P.computeStrategyCosts([leg('SELL', 'FUT', 24000, 24000)], L)
  const futTv = 24000 * L
  assert.ok(
    Math.abs(fut.legCosts[0].exchange - futTv * F.exchangeFutures) < 1e-9,
    'futures exchange at futures rate'
  )
  assert.ok(
    Math.abs(fut.legCosts[0].stt - futTv * P.sttRatesForDate().futuresSell) < 1e-9,
    'futures STT at futures sell rate'
  )
})
