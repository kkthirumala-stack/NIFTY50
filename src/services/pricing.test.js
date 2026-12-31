'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const pricing = require('./pricing')
const PayoffMath = require('../../payoff-math.js')

const LEGS = [
  { action: 'BUY', type: 'CE', strike: 25000, qty: 1, entryPrice: 100 },
  { action: 'SELL', type: 'CE', strike: 25500, qty: 1, entryPrice: 40 },
]

// Run fn with CONFIG overridden, always restoring the original values so
// test order can never leak a mutated rate/lot into another test file.
function withConfig(overrides, fn) {
  const saved = {}
  for (const key of Object.keys(overrides)) {
    saved[key] = PayoffMath.CONFIG[key]
    PayoffMath.CONFIG[key] = overrides[key]
  }
  try {
    return fn()
  } finally {
    for (const key of Object.keys(saved)) PayoffMath.CONFIG[key] = saved[key]
  }
}

test('pricing service hardcodes no rate or lot-size default', () => {
  const src = fs.readFileSync(path.join(__dirname, 'pricing.js'), 'utf8')
  assert.doesNotMatch(src, /rate\s*=/, 'no rate default in the wrapper')
  assert.doesNotMatch(src, /lotSize\s*=/, 'no lotSize default in the wrapper')
  assert.doesNotMatch(src, /0\.065/, 'no copied risk-free rate literal')
  assert.doesNotMatch(src, /\b65\b/, 'no copied lot-size literal')
})

test('omitted rate uses PayoffMath CONFIG.RISK_FREE_RATE everywhere', () => {
  const r = PayoffMath.CONFIG.RISK_FREE_RATE
  assert.equal(
    pricing.optionModelPrice('CE', 25000, 25000, 0.1, 0.15),
    PayoffMath.optionModelPrice('CE', 25000, 25000, 0.1, 0.15, r)
  )
  assert.deepEqual(
    pricing.optionGreeks('CE', 25000, 25000, 0.1, 0.15),
    PayoffMath.optionGreeks('CE', 25000, 25000, 0.1, 0.15, r)
  )
  assert.deepEqual(
    pricing.portfolioGreeks(LEGS, 25000, 0.1, 0.15),
    PayoffMath.portfolioGreeks(LEGS, 25000, 0.1, 0.15, r)
  )
  assert.equal(
    pricing.probabilityOfTouch(25000, 25500, 0.1, 0.15),
    PayoffMath.probabilityOfTouch(25000, 25500, 0.1, 0.15, r)
  )
  const price = pricing.optionModelPrice('CE', 25000, 25000, 0.1, 0.15)
  assert.ok(
    Math.abs(pricing.impliedVolatility('CE', 25000, 25000, 0.1, price) - 0.15) < 1e-6,
    'IV round-trips at the default rate'
  )
})

test('changing CONFIG.RISK_FREE_RATE changes omitted-rate pricing (single source)', () => {
  const before = pricing.optionModelPrice('CE', 25000, 25000, 0.1, 0.15)
  const changed = withConfig({ RISK_FREE_RATE: 0.01 }, () =>
    pricing.optionModelPrice('CE', 25000, 25000, 0.1, 0.15)
  )
  assert.notEqual(changed, before, 'wrapper follows CONFIG, not a copied literal')
  assert.equal(changed, PayoffMath.optionModelPrice('CE', 25000, 25000, 0.1, 0.15, 0.01))
  assert.equal(
    pricing.optionModelPrice('CE', 25000, 25000, 0.1, 0.15),
    before,
    'CONFIG restored after the override'
  )
})

test('explicit rate is honoured and explicit null is never silently replaced', () => {
  assert.equal(
    pricing.optionModelPrice('CE', 25000, 25000, 0.1, 0.15, 0.01),
    PayoffMath.optionModelPrice('CE', 25000, 25000, 0.1, 0.15, 0.01)
  )
  assert.equal(pricing.optionModelPrice('CE', 25000, 25000, 0.1, 0.15, null), null)
  assert.deepEqual(pricing.optionGreeks('CE', 25000, 25000, 0.1, 0.15, null), {
    delta: 0,
    gamma: 0,
    theta: 0,
    vega: 0,
    rho: 0,
  })
})

test('omitted lot size uses PayoffMath CONFIG.LOT_SIZE for costs/margin/validate/stats', () => {
  const lot = PayoffMath.CONFIG.LOT_SIZE
  assert.deepEqual(pricing.computeStrategyCosts(LEGS), PayoffMath.computeStrategyCosts(LEGS, lot))
  assert.deepEqual(pricing.estimateMargin(LEGS, 25000), PayoffMath.estimateMargin(LEGS, 25000, lot))
  assert.deepEqual(
    pricing.validateStrategy(LEGS, 25000),
    PayoffMath.validateStrategy(LEGS, 25000, lot)
  )
  assert.deepEqual(
    pricing.computePayoffStats({ legs: LEGS, spot: 25000, years: 0.1, vol: 0.15 }),
    PayoffMath.computePayoffStats({ legs: LEGS, lotSize: lot, spot: 25000, years: 0.1, vol: 0.15 })
  )
})

test('changing CONFIG.LOT_SIZE changes omitted-lot results (single source)', () => {
  const statsBefore = pricing.computePayoffStats({ legs: LEGS, spot: 25000, years: 0.1, vol: 0.15 })
  const { stats, costs, margin } = withConfig({ LOT_SIZE: 25 }, () => ({
    stats: pricing.computePayoffStats({ legs: LEGS, spot: 25000, years: 0.1, vol: 0.15 }),
    costs: pricing.computeStrategyCosts(LEGS),
    margin: pricing.estimateMargin(LEGS, 25000),
  }))
  assert.equal(
    stats.maxProfit,
    PayoffMath.computePayoffStats({ legs: LEGS, lotSize: 25, spot: 25000, years: 0.1, vol: 0.15 })
      .maxProfit
  )
  assert.notEqual(stats.maxProfit, statsBefore.maxProfit)
  assert.equal(costs.legCosts[0].contractValue, 100 * 25)
  assert.deepEqual(margin, PayoffMath.estimateMargin(LEGS, 25000, 25))
  assert.deepEqual(
    pricing.computePayoffStats({ legs: LEGS, spot: 25000, years: 0.1, vol: 0.15 }),
    statsBefore,
    'CONFIG restored after the override'
  )
})

test('portfolioGreeks omitted lot is per-unit; explicit lot scales', () => {
  const perUnit = pricing.portfolioGreeks(LEGS, 25000, 0.1, 0.15)
  assert.deepEqual(
    perUnit,
    PayoffMath.portfolioGreeks(LEGS, 25000, 0.1, 0.15, PayoffMath.CONFIG.RISK_FREE_RATE, 1)
  )
  const lot = PayoffMath.CONFIG.LOT_SIZE
  const scaled = pricing.portfolioGreeks(LEGS, 25000, 0.1, 0.15, undefined, lot)
  assert.ok(Math.abs(scaled.delta - perUnit.delta * lot) < 1e-9)
})

test('payoffAt has no lot default and explicit null lot is rejected, not substituted', () => {
  assert.equal(pricing.payoffAt(LEGS, 26000), 0, 'missing lot is bad data, not CONFIG')
  assert.equal(
    pricing.payoffAt(LEGS, 26000, PayoffMath.CONFIG.LOT_SIZE),
    PayoffMath.payoffAt(LEGS, 26000, PayoffMath.CONFIG.LOT_SIZE)
  )
  assert.throws(() => pricing.computeStrategyCosts(LEGS, null), /lotSize must be a positive number/)
})
