'use strict'

const test = require('node:test')
const P = require('./payoff-math.js')
const assert = require('node:assert/strict')

const {
  normalCdf,
  optionModelPrice,
  optionGreeks,
  portfolioGreeks,
  payoffAt,
  computeBreakevens,
  estimatePop,
  computePayoffStats,
  estimateMargin,
  impliedVolatility,
  validateStrategy,
  getOneSigmaRange,
  expectedMove,
  computeStrategyCosts,
  normalInv,
  sttRatesForDate,
  lotSizeForExpiryDate,
} = require('./payoff-math.js')

const LOT = 75

test('normalCdf stays within [0,1] and is monotonic', () => {
  assert.equal(normalCdf(-Infinity), 0)
  assert.equal(normalCdf(Infinity), 1)
  assert.ok(Math.abs(normalCdf(0) - 0.5) < 1e-6)
  for (let x = -6; x < 6; x += 0.25) {
    const a = normalCdf(x)
    const b = normalCdf(x + 0.25)
    assert.ok(b > a, `cdf not increasing at x=${x}`)
    assert.ok(a >= 0 && a <= 1)
  }
  assert.ok(Math.abs(normalCdf(-2) + normalCdf(2) - 1) < 1e-3) // complement symmetry
})

test('optionModelPrice returns intrinsic at expiry', () => {
  assert.equal(optionModelPrice('CE', 105, 100, 0, 0.2), 5)
  assert.equal(optionModelPrice('CE', 95, 100, 0, 0.2), 0)
  assert.equal(optionModelPrice('PE', 95, 100, 0, 0.2), 5)
  assert.equal(optionModelPrice('PE', 105, 100, 0, 0.2), 0)
})

test('optionModelPrice rejects invalid inputs and stays arbitrage-bounded', () => {
  assert.equal(optionModelPrice('CE', 0, 100, 1, 0.2), null)
  assert.equal(optionModelPrice('CE', 100, 0, 1, 0.2), null)
  assert.equal(optionModelPrice('CE', 100, 100, 1, -0.1), null) // negative vol invalid
  assert.equal(optionModelPrice('CE', NaN, 100, 1, 0.2), null) // NaN spot invalid
  const call = optionModelPrice('CE', 100, 100, 0.5, 0.2)
  assert.ok(call > 0 && call < 100) // below spot bound
  const put = optionModelPrice('PE', 100, 100, 0.5, 0.2)
  assert.ok(put > 0 && put < 100 * Math.exp(-0.065 * 0.5)) // below discounted strike bound
  // Zero vol is deterministic and priceable
  const zeroVol = optionModelPrice('CE', 100, 100, 1, 0)
  assert.ok(Number.isFinite(zeroVol) && zeroVol > 0)
})

test('payoffAt matches intrinsic payoff for a bull call spread', () => {
  // Buy 24000 CE @ 300, Sell 24200 CE @ 150, lot 75
  const legs = [
    { action: 'BUY', type: 'CE', strike: 24000, qty: 1, entryPrice: 300 },
    { action: 'SELL', type: 'CE', strike: 24200, qty: 1, entryPrice: 150 },
  ]
  const maxProfit = (24200 - 24000 - 300 + 150) * LOT // 3750
  const maxLoss = -(300 - 150) * LOT // -11250
  assert.equal(payoffAt(legs, 23000, LOT), maxLoss) // both OTM
  assert.equal(payoffAt(legs, 24000, LOT), maxLoss)
  assert.equal(payoffAt(legs, 24300, LOT), maxProfit) // both deep ITM, capped
  assert.ok(payoffAt(legs, 24100, LOT) > maxLoss && payoffAt(legs, 24100, LOT) < maxProfit)
})

test('payoffAt ignores legs without a valid entry price', () => {
  const legs = [
    { action: 'BUY', type: 'CE', strike: 24000, qty: 1, entryPrice: null },
    { action: 'SELL', type: 'PE', strike: 23800, qty: 1, entryPrice: 100 },
  ]
  // Short 23800 PE @100, spot 23500 → intrinsic 300 against us → -200*75
  assert.equal(payoffAt(legs, 23500, LOT), (100 - (23800 - 23500)) * LOT)
})

test('payoffAt adjust104: long call, short put, iron condor (Grok cases)', () => {
  // Long call: BUY 22000 CE @150, lot 50
  const longCall = [{ action: 'BUY', type: 'CE', strike: 22000, qty: 1, entryPrice: 150 }]
  assert.equal(payoffAt(longCall, 22500, 50), (500 - 150) * 50)
  assert.equal(payoffAt(longCall, 21500, 50), -150 * 50)
  assert.equal(payoffAt(longCall, 22000, 50), -150 * 50)
  // Short put: SELL 22000 PE @120, lot 50
  const shortPut = [{ action: 'SELL', type: 'PE', strike: 22000, qty: 1, entryPrice: 120 }]
  assert.equal(payoffAt(shortPut, 21500, 50), (120 - 500) * 50)
  assert.equal(payoffAt(shortPut, 22500, 50), 120 * 50)
  // Iron condor: net credit 80 pts, wings 500 wide, lot 50
  const condor = [
    { action: 'BUY', type: 'PE', strike: 21000, qty: 1, entryPrice: 30 },
    { action: 'SELL', type: 'PE', strike: 21500, qty: 1, entryPrice: 70 },
    { action: 'SELL', type: 'CE', strike: 22500, qty: 1, entryPrice: 65 },
    { action: 'BUY', type: 'CE', strike: 23000, qty: 1, entryPrice: 25 },
  ]
  assert.equal(payoffAt(condor, 22000, 50), 80 * 50) // between shorts: full credit
  assert.equal(payoffAt(condor, 20500, 50), (80 - 500) * 50) // below put wing: capped
  assert.equal(payoffAt(condor, 23500, 50), (80 - 500) * 50) // above call wing: capped
})

test('payoffAt adjust104: invalid lotSize, negative premium, non-positive qty skipped', () => {
  const call = [{ action: 'BUY', type: 'CE', strike: 22000, qty: 1, entryPrice: 150 }]
  assert.equal(payoffAt(call, 22500, 0), 0)
  assert.equal(payoffAt(call, 22500, -50), 0)
  assert.equal(payoffAt(call, 22500, NaN), 0)
  // Negative CE/PE entry: leg skipped, other legs still count
  assert.equal(payoffAt([{ ...call[0], entryPrice: -150 }], 22500, 50), 0)
  const mixed = [
    { action: 'SELL', type: 'PE', strike: 22000, qty: 1, entryPrice: -120 },
    { action: 'BUY', type: 'CE', strike: 22000, qty: 1, entryPrice: 150 },
  ]
  assert.equal(payoffAt(mixed, 22500, 50), (500 - 150) * 50)
  // qty <= 0 skipped (negative qty must not invert the leg)
  assert.equal(payoffAt([{ ...call[0], qty: 0 }], 22500, 50), 0)
  assert.equal(payoffAt([{ ...call[0], qty: -2 }], 22500, 50), 0)
  assert.equal(payoffAt([{ ...call[0], qty: NaN }], 22500, 50), 0)
  // FUT unaffected by premium gate; still gated by lotSize/qty
  const fut = { action: 'BUY', type: 'FUT', strike: 25600, qty: 1, entryPrice: 25600 }
  assert.equal(payoffAt([fut], 26000, 65), 400 * 65)
  assert.equal(payoffAt([{ ...fut, action: 'SELL' }], 25200, 65), 400 * 65)
  assert.equal(payoffAt([fut], 26000, 0), 0)
  assert.equal(payoffAt([{ ...fut, qty: -1 }], 26000, 65), 0)
})

test('computePayoffStats returns nulls when no entry prices', () => {
  const stats = computePayoffStats({
    legs: [{ action: 'BUY', type: 'CE', strike: 24000, qty: 1, entryPrice: null }],
    lotSize: LOT,
    spot: 24000,
    years: 0.02,
  })
  assert.equal(stats.maxProfit, null)
  assert.equal(stats.maxLoss, null)
  assert.deepEqual(stats.breakevens, [])
  assert.equal(stats.pop, null)
})

test('computePayoffStats interpolates breakeven crossings', () => {
  // Buy 24000 CE @ 300, lot 1 for clean math
  const legs = [{ action: 'BUY', type: 'CE', strike: 24000, qty: 1, entryPrice: 300 }]
  const stats = computePayoffStats({ legs, lotSize: 1, spot: 24000, years: 0.02 })
  assert.deepEqual(stats.breakevens, [24300]) // strike + premium
  assert.equal(stats.maxProfit, null) // unbounded right slope -> null (JSON-safe)
  assert.equal(stats.maxLoss, -300)
})

test('computePayoffStats caps payoff below highest strike (no infinite loss)', () => {
  const legs = [
    { action: 'BUY', type: 'CE', strike: 24000, qty: 1, entryPrice: 300 },
    { action: 'SELL', type: 'CE', strike: 24200, qty: 1, entryPrice: 150 },
  ]
  const stats = computePayoffStats({ legs, lotSize: 1, spot: 24000, years: 0.02 })
  assert.equal(stats.maxProfit, 50) // (200-150)*1
  assert.equal(stats.maxLoss, -150)
  assert.ok(stats.breakevens.includes(24150)) // 24000+150 midpoint cross
})

test('computePayoffStats marks infinite max profit for unlimited right slope', () => {
  const legs = [{ action: 'BUY', type: 'CE', strike: 24000, qty: 2, entryPrice: 300 }]
  const stats = computePayoffStats({ legs, lotSize: LOT, spot: 24000, years: 0.02 })
  assert.equal(stats.maxProfit, null) // unbounded right slope -> null (JSON-safe)
  assert.equal(stats.maxLoss, -2 * 300 * LOT)
  assert.deepEqual(stats.breakevens, [24300]) // strike + premium
})

test('computePayoffStats flags unpriced legs incomplete instead of ignoring them (adjust36)', () => {
  const legs = [
    { action: 'BUY', type: 'CE', strike: 24000, qty: 1, entryPrice: 300 },
    { action: 'BUY', type: 'CE', strike: 24200, qty: 1, entryPrice: null },
  ]
  const stats = computePayoffStats({ legs, lotSize: 1, spot: 24000, years: 0.02 })
  assert.equal(stats.incomplete, true)
  assert.equal(stats.maxProfit, null)
  assert.equal(stats.maxLoss, null) // never present partial-leg stats as whole
  assert.deepEqual(stats.breakevens, [])
})

test('computePayoffStats marks infinite max loss for negative right slope', () => {
  const legs = [{ action: 'SELL', type: 'CE', strike: 24000, qty: 1, entryPrice: 300 }]
  const stats = computePayoffStats({ legs, lotSize: 1, spot: 24000, years: 0.02 })
  assert.equal(stats.maxProfit, 300)
  assert.equal(stats.maxLoss, null) // naked short call: unbounded downside -> null (JSON-safe)
  assert.deepEqual(stats.breakevens, [24300])
})

test('computePayoffStats clamps POP to (0.1, 99.9]', () => {
  // Iron condor: sell 24000/24300 CE wings, sell 23700/23400 PE wings around spot 23850
  const legs = [
    { action: 'BUY', type: 'CE', strike: 24300, qty: 1, entryPrice: 80 },
    { action: 'SELL', type: 'CE', strike: 24000, qty: 1, entryPrice: 160 },
    { action: 'SELL', type: 'PE', strike: 23700, qty: 1, entryPrice: 155 },
    { action: 'BUY', type: 'PE', strike: 23400, qty: 1, entryPrice: 75 },
  ]
  const stats = computePayoffStats({ legs, lotSize: LOT, spot: 23850, years: 0.05 })
  assert.ok(stats.pop !== null, 'pop should be computed')
  assert.ok(stats.pop >= 0.1 && stats.pop <= 99.9, `pop=${stats.pop} out of bounds`)
  assert.ok(stats.breakevens.length >= 2)

  // Degenerate: extremely tight vol should clamp, not hit 0 or 100
  const shortCall = [{ action: 'SELL', type: 'CE', strike: 24000, qty: 1, entryPrice: 1 }]
  const far = computePayoffStats({ legs: shortCall, lotSize: 1, spot: 24000, years: 0.001 })
  assert.ok(far.pop >= 0.1 && far.pop <= 99.9, `far pop=${far.pop}`)
})

test('computePayoffStats POP higher for wide iron condor than narrow', () => {
  const mk = (callLow, callHigh, putHigh, putLow) => [
    { action: 'BUY', type: 'CE', strike: callHigh, qty: 1, entryPrice: 50 },
    { action: 'SELL', type: 'CE', strike: callLow, qty: 1, entryPrice: 120 },
    { action: 'SELL', type: 'PE', strike: putHigh, qty: 1, entryPrice: 118 },
    { action: 'BUY', type: 'PE', strike: putLow, qty: 1, entryPrice: 48 },
  ]
  const narrow = computePayoffStats({
    legs: mk(23900, 24200, 23800, 23500),
    lotSize: LOT,
    spot: 23850,
    years: 0.02,
  })
  const wide = computePayoffStats({
    legs: mk(24200, 24500, 23500, 23200),
    lotSize: LOT,
    spot: 23850,
    years: 0.02,
  })
  assert.ok(narrow.pop !== null && wide.pop !== null)
  assert.ok(wide.pop > narrow.pop, `wide=${wide.pop} should beat narrow=${narrow.pop}`)
})

test('computeBreakevens returns exact zeros from sampled points', () => {
  const values = [
    { spot: 23900, pnl: -400 },
    { spot: 24000, pnl: 0 },
    { spot: 24100, pnl: 300 },
  ]
  assert.deepEqual(computeBreakevens(values), [24000])
})

test('computeBreakevens interpolates sign-flip crossings', () => {
  // -300 at 24000, +200 at 24300 -> cross at 24000 + 300*300/500 = 24180
  const values = [
    { spot: 24000, pnl: -300 },
    { spot: 24300, pnl: 200 },
  ]
  assert.deepEqual(computeBreakevens(values), [24180])
})

test('computeBreakevens finds both crossings of a straddle', () => {
  // Short 24000 straddle @ 500 total credit, lot 1: profit between 23500-24500
  const values = [
    { spot: 23000, pnl: -500 },
    { spot: 24000, pnl: 500 },
    { spot: 25000, pnl: -500 },
  ]
  assert.deepEqual(computeBreakevens(values), [23500, 24500])
})

test('computeBreakevens returns empty when payoff never crosses zero', () => {
  const values = [
    { spot: 23000, pnl: -100 },
    { spot: 24000, pnl: -50 },
    { spot: 25000, pnl: -200 },
  ]
  assert.deepEqual(computeBreakevens(values), [])
})

test('estimatePop null without spot; no-BE flat zero is 0.1 (adjust42)', () => {
  const payoffFn = () => 0
  assert.equal(estimatePop([], 24000, 0.02, 0.15, payoffFn), 0.1)
  assert.equal(estimatePop([24000], 0, 0.02, 0.15, payoffFn), null)
})

test('estimatePop computes probability for one breakeven', () => {
  const profitAbove = (s) => (s > 24300 ? 1 : -1)
  const profitBelow = (s) => (s < 24300 ? 1 : -1)
  const abovePop = estimatePop([24300], 24000, 0.02, 0.15, profitAbove)
  const belowPop = estimatePop([24300], 24000, 0.02, 0.15, profitBelow)
  assert.ok(abovePop > 0.1 && abovePop < 50)
  assert.ok(belowPop > 50 && belowPop <= 99.9)
  assert.ok(Math.abs(abovePop + belowPop - 100) < 0.5)
})

test('estimatePop sums profitable intervals across three breakevens', () => {
  // Profit below 100 or above 300; the middle interval and interval after 500 lose.
  const payoffFn = (s) => (s < 100 || (s > 300 && s < 500) ? 1 : -1)
  const actual = estimatePop([100, 300, 500], 300, 0.1, 0.3, payoffFn)
  // Lognormal, growing at 6.5%, like the option prices.
  const below = (x) =>
    normalCdf((Math.log(x / 300) - (0.065 - 0.045) * 0.1) / (0.3 * Math.sqrt(0.1)))
  const expected = (below(100) + below(500) - below(300)) * 100
  assert.ok(Math.abs(actual - expected) < 0.01, `expected ${expected}, got ${actual}`)
})

test('estimatePop handles disjoint profitable regions and clamps bounds', () => {
  const payoffFn = (s) => (s < 190 || s > 210 ? 1 : -1)
  const pop = estimatePop([190, 210], 200, 0.1, 0.3, payoffFn)
  const below = (x) =>
    normalCdf((Math.log(x / 200) - (0.065 - 0.045) * 0.1) / (0.3 * Math.sqrt(0.1)))
  const expected = (below(190) + 1 - below(210)) * 100
  assert.ok(Math.abs(pop - expected) < 0.01, `expected ${expected}, got ${pop}`)

  const clamped = estimatePop([99999], 24000, 0.001, 0.15, () => -1)
  assert.equal(clamped, 0.1)
})

test('validateStrategy nets quantities: a sell capped by a lower long leg is not naked', () => {
  const legs = [
    { action: 'SELL', type: 'CE', strike: 26100, qty: 1, entryPrice: 100 },
    { action: 'BUY', type: 'CE', strike: 26700, qty: 1, entryPrice: 50 },
    { action: 'SELL', type: 'CE', strike: 27100, qty: 1, entryPrice: 20 },
    { action: 'BUY', type: 'CE', strike: 28300, qty: 1, entryPrice: 5 },
    { action: 'SELL', type: 'CE', strike: 28900, qty: 1, entryPrice: 2 },
    { action: 'BUY', type: 'CE', strike: 29500, qty: 1, entryPrice: 1 },
  ]
  // Net CE quantity above the highest strike is 0, so risk is defined even
  // though the top sell has no buy above it.
  const result = validateStrategy(legs, 25600)
  assert.equal(result.valid, true)
  assert.deepEqual(result.errors, [])
})

test('validateStrategy still flags a truly naked short straddle', () => {
  const legs = [
    { action: 'SELL', type: 'CE', strike: 25600, qty: 1, entryPrice: 100 },
    { action: 'SELL', type: 'PE', strike: 25600, qty: 1, entryPrice: 100 },
  ]
  const result = validateStrategy(legs, 25600)
  assert.equal(result.valid, false)
  assert.ok(result.errors.some((e) => e.includes('Naked Call')))
})

test('optionModelPrice matches Black-Scholes at a NIFTY ATM point (guards the old erf(x) drift)', () => {
  // S=25600, K=25600, 7 DTE, IV 15%, r 6.5%: independent Python Black-Scholes
  // gives CE 228.34 / PE 196.45. The pre-fix local helper priced CE at 257.
  const ce = optionModelPrice('CE', 25600, 25600, 7 / 365, 0.15, 0.065)
  const pe = optionModelPrice('PE', 25600, 25600, 7 / 365, 0.15, 0.065)
  assert.ok(Math.abs(ce - 228.34) < 0.5, `ATM CE ${ce}`)
  assert.ok(Math.abs(pe - 196.45) < 0.5, `ATM PE ${pe}`)
  // Put-call parity: CE - PE = S - K * exp(-rT)
  assert.ok(Math.abs(ce - pe - (25600 - 25600 * Math.exp((-0.065 * 7) / 365))) < 0.01, 'parity')
})

test('optionGreeks theta is negative for long options (the Greeks tab used to overstate it)', () => {
  // ATM 7-DTE, IV 15%: correct theta is about -17.5/day (CE) and -12.9/day (PE).
  // The old inline Greeks-tab formula used N(d1) where the PDF belongs and the
  // same formula for CE and PE, showing about -22.4 for the CE.
  const ce = optionGreeks('CE', 25600, 25600, 7 / 365, 0.15, 0.065)
  const pe = optionGreeks('PE', 25600, 25600, 7 / 365, 0.15, 0.065)
  assert.ok(Math.abs(ce.theta - -17.48) < 0.5, `CE theta ${ce.theta}`)
  assert.ok(Math.abs(pe.theta - -12.93) < 0.5, `PE theta ${pe.theta}`)
  assert.ok(ce.delta > 0.5 && ce.delta < 0.55, `CE delta ${ce.delta}`)
  assert.ok(pe.delta < -0.45 && pe.delta > -0.5, `PE delta ${pe.delta}`)
  // A short call earns theta: portfolio theta must flip positive for the seller.
  const shortCe = portfolioGreeks(
    [{ action: 'SELL', type: 'CE', strike: 25600, qty: 1 }],
    25600,
    7 / 365,
    0.15,
    0.065,
    65
  )
  assert.ok(shortCe.theta > 0, `short CE theta ${shortCe.theta}`)
  assert.ok(shortCe.delta < 0, `short CE delta ${shortCe.delta}`)
})

test('Futures legs price at the underlying, delta 1, no IV (Opstra leg builder)', () => {
  assert.equal(optionModelPrice('FUT', 25600, 25600, 45 / 365, 0.12), 25600)
  assert.equal(optionModelPrice('FUT', 26000, 25600, 0, 0.12), 26000)
  assert.equal(optionModelPrice('FUT', -5, 25600, 45 / 365, 0.12), null)
  const g = optionGreeks('FUT', 25600, 25600, 45 / 365, 0.12)
  assert.equal(g.delta, 1)
  assert.equal(g.gamma, 0)
  assert.equal(g.theta, 0)
  assert.equal(g.vega, 0)
  assert.equal(impliedVolatility('FUT', 25600, 25600, 45 / 365, 25600), null)
  const pg = portfolioGreeks(
    [{ action: 'BUY', type: 'FUT', strike: 25600, qty: 1 }],
    25600,
    45 / 365,
    0.12,
    0.065,
    65
  )
  assert.equal(pg.delta, 65)
  assert.equal(pg.gamma, 0)
})

test('Futures payoff is linear in spot and caps correctly when hedged', () => {
  const fut = { action: 'BUY', type: 'FUT', strike: 25600, entryPrice: 25600, qty: 1 }
  assert.equal(payoffAt([fut], 26000, 65), 26000)
  assert.equal(payoffAt([{ ...fut, action: 'SELL' }], 26000, 65), -26000)
  assert.equal(payoffAt([fut], 25600, 65), 0)
  // Future + short call: future gains 26,000, short call keeps its ₹100 premium at spot 26000.
  const mixed = [fut, { action: 'SELL', type: 'CE', strike: 26000, entryPrice: 100, qty: 1 }]
  assert.equal(payoffAt(mixed, 26000, 65), 32500)
  // Long future alone: unbounded upside, max loss is the full notional at spot 0.
  const st = computePayoffStats({
    legs: [fut],
    lotSize: 65,
    spot: 25600,
    years: 45 / 365,
    vol: 0.12,
  })
  assert.equal(st.maxProfit, null)
  assert.equal(st.maxLoss, -1664000)
  assert.deepEqual(st.breakevens, [25600])
  // Hedged with a long ATM put (entry 200): worst case is the put premium.
  const hedged = [fut, { action: 'BUY', type: 'PE', strike: 25600, entryPrice: 200, qty: 1 }]
  const st2 = computePayoffStats({
    legs: hedged,
    lotSize: 65,
    spot: 25600,
    years: 45 / 365,
    vol: 0.12,
  })
  assert.equal(st2.maxLoss, -13000)
  assert.equal(st2.maxProfit, null)
  assert.deepEqual(st2.breakevens, [25800])
})

test('Futures margin is 12% of notional, entry price is not a premium', () => {
  const fut = { action: 'BUY', type: 'FUT', strike: 25600, entryPrice: 25600, qty: 1 }
  const m = estimateMargin([fut], 25600, 65)
  assert.equal(m.spnMargin, 199680)
  assert.equal(m.exposureMargin, 49920)
  assert.equal(m.totalMargin, 249600)
  assert.equal(m.netCreditPerLot, 0)
  // Future + naked short call: option SPAN (199,680 − 6,500) + future SPAN (199,680).
  const mixed = [fut, { action: 'SELL', type: 'CE', strike: 26000, entryPrice: 100, qty: 1 }]
  const m2 = estimateMargin(mixed, 25600, 65)
  assert.equal(m2.totalMargin, 442780)
})

test('margin scales with net short quantity and long-only books pay no exposure margin', () => {
  const short = (qty) => [{ action: 'SELL', type: 'CE', strike: 26000, entryPrice: 100, qty }]
  const m1 = estimateMargin(short(1), 25600, 65)
  const m2 = estimateMargin(short(2), 25600, 65)
  // SPAN term doubles with qty 2 (credit also doubles): margin2 = 2×(atm×lot×12%) − 2×credit.
  assert.equal(m1.spnMargin, 199680 - 6500)
  assert.equal(m2.spnMargin, 2 * (199680 - 6500))
  // Long-only: premium is the max loss; no exposure margin on top.
  const longOnly = estimateMargin(
    [{ action: 'BUY', type: 'CE', strike: 25600, entryPrice: 200, qty: 1 }],
    25600,
    65
  )
  assert.equal(longOnly.exposureMargin, 0)
  assert.equal(longOnly.totalMargin, 200 * 65)
})

test('getOneSigmaRange computes ±1σ from spot, IV percent, and DTE', () => {
  const r = getOneSigmaRange(25000, 15.0, 45)
  assert.ok(Number.isFinite(r.sigma) && r.sigma > 0)
  assert.equal(r.lower, 25000 - r.sigma)
  assert.equal(r.upper, 25000 + r.sigma)
})

test('getOneSigmaRange accepts IV as decimal (0.15) same as percent (15)', () => {
  const a = getOneSigmaRange(25000, 15.0, 45)
  const b = getOneSigmaRange(25000, 0.15, 45)
  assert.equal(a.sigma, b.sigma)
  assert.equal(a.lower, b.lower)
  assert.equal(a.upper, b.upper)
})

test('getOneSigmaRange handles comma-formatted spot string', () => {
  const a = getOneSigmaRange(24850.4, 15.1, 30)
  const b = getOneSigmaRange('24,850.40', 15.1, 30)
  assert.equal(a.sigma, b.sigma)
  assert.equal(a.lower, b.lower)
  assert.equal(a.upper, b.upper)
})

test('getOneSigmaRange returns null for missing or non-finite inputs', () => {
  assert.equal(getOneSigmaRange(undefined, 15.0, 45), null)
  assert.equal(getOneSigmaRange(25000, undefined, 45), null)
  assert.equal(getOneSigmaRange(25000, 15.0, undefined), null)
  assert.equal(getOneSigmaRange(NaN, 15.0, 45), null)
  assert.equal(getOneSigmaRange(25000, NaN, 45), null)
  assert.equal(getOneSigmaRange(25000, 15.0, NaN), null)
  assert.equal(getOneSigmaRange(0, 15.0, 45), null) // spot must be > 0
  assert.equal(getOneSigmaRange(25000, 0, 45), null) // IV must be > 0
  assert.equal(getOneSigmaRange(25000, 15.0, 0), null) // DTE must be > 0
  assert.equal(getOneSigmaRange(-100, 15.0, 45), null) // spot must be > 0
})

test('expectedMove returns a finite range for valid inputs (percent, decimal, comma string)', () => {
  const a = expectedMove(24000, 0.15, 0.08)
  assert.ok(Number.isFinite(a.move) && a.move > 0)
  assert.equal(a.upper, 24000 + a.move)
  assert.equal(a.lower, 24000 - a.move)
  assert.equal(expectedMove(24000, 15, 0.08).move, a.move)
  assert.equal(expectedMove('24,000', 0.15, 0.08).move, a.move)
})

test('expectedMove returns null uniformly for invalid inputs', () => {
  assert.equal(expectedMove('abc', 0.15, 0.08), null)
  assert.equal(expectedMove(NaN, 0.15, 0.08), null)
  assert.equal(expectedMove(0, 0.15, 0.08), null)
  assert.equal(expectedMove(24000, -1, 0.08), null)
  assert.equal(expectedMove(24000, 0, 0.08), null)
  assert.equal(expectedMove(24000, 0.15, 0), null)
  assert.equal(expectedMove(24000, 0.15, Infinity), null)
  assert.equal(expectedMove(undefined, 0.15, 0.08), null)
})

test('computePayoffStats defaults lotSize instead of silently returning zero payoff', () => {
  const legs = [{ action: 'BUY', type: 'CE', strike: 24000, qty: 1, entryPrice: 300 }]
  const withDefault = computePayoffStats({ legs, spot: 24000, years: 0.02, vol: 0.15 })
  const explicit = computePayoffStats({ legs, lotSize: 65, spot: 24000, years: 0.02, vol: 0.15 })
  assert.equal(withDefault.maxProfit, explicit.maxProfit)
  assert.deepEqual(withDefault.breakevens, explicit.breakevens)
  assert.notEqual(withDefault.maxProfit, 0)
})

test('computePayoffStats always returns slope (null when unavailable or qty missing)', () => {
  const unpriced = computePayoffStats({
    legs: [{ action: 'BUY', type: 'CE', strike: 24000, qty: 1 }],
    lotSize: 65,
    spot: 24000,
    years: 0.02,
    vol: 0.15,
  })
  assert.equal(unpriced.slope, null)
  const noQty = computePayoffStats({
    legs: [{ action: 'BUY', type: 'CE', strike: 24000, entryPrice: 100 }],
    lotSize: 65,
    spot: 24000,
    years: 0.02,
    vol: 0.15,
  })
  assert.equal(noQty.slope, 0)
})

test('optionGreeks returns zero Greeks for non-finite rate or years', () => {
  const zero = { delta: 0, gamma: 0, theta: 0, vega: 0, rho: 0 }
  assert.deepEqual(optionGreeks('CE', 24000, 24000, 0.1, 0.15, NaN), zero)
  assert.deepEqual(optionGreeks('CE', 24000, 24000, Infinity, 0.15, 0.065), zero)
  assert.deepEqual(optionGreeks('PE', 24000, 24000, 0.1, 0.15, 2), zero)
})

test('payoff functions tolerate null legs entries without throwing', () => {
  assert.equal(payoffAt([null], 24000, 65), 0)
  assert.equal(payoffAt(null, 24000, 65), 0)
  const stats = computePayoffStats({
    legs: [null, { action: 'BUY', type: 'CE', strike: 24000, qty: 1, entryPrice: 100 }],
    lotSize: 65,
    spot: 24000,
    years: 0.02,
    vol: 0.15,
  })
  // Long call: profit is unlimited (clamped to null), loss is finite.
  assert.equal(stats.maxProfit, null)
  assert.ok(Number.isFinite(stats.maxLoss))
})

test('sttRatesForDate returns the correct era rates (NSE FATAX/63809, FATAX/73524)', () => {
  assert.deepEqual(sttRatesForDate('2024-09-30'), {
    optionsSell: 0.000625,
    futuresSell: 0.000125,
    optionsExercise: 0.00125,
  })
  assert.deepEqual(sttRatesForDate('2024-10-01'), {
    optionsSell: 0.001,
    futuresSell: 0.0002,
    optionsExercise: 0.00125,
  })
  assert.deepEqual(sttRatesForDate('2025-12-31'), {
    optionsSell: 0.001,
    futuresSell: 0.0002,
    optionsExercise: 0.00125,
  })
  assert.deepEqual(sttRatesForDate('2026-04-01'), {
    optionsSell: 0.0015,
    futuresSell: 0.0005,
    optionsExercise: 0.0015,
  })
  assert.deepEqual(sttRatesForDate(new Date(2025, 5, 1)), {
    optionsSell: 0.001,
    futuresSell: 0.0002,
    optionsExercise: 0.00125,
  })
  // Missing/unparseable date falls back to the current era.
  assert.deepEqual(sttRatesForDate(undefined), {
    optionsSell: 0.0015,
    futuresSell: 0.0005,
    optionsExercise: 0.0015,
  })
  assert.deepEqual(sttRatesForDate('not-a-date'), {
    optionsSell: 0.0015,
    futuresSell: 0.0005,
    optionsExercise: 0.0015,
  })
})

test('computeStrategyCosts applies date-era STT and the futures rate by leg type', () => {
  const sellOpt = [{ action: 'SELL', type: 'CE', strike: 24000, qty: 1, entryPrice: 100 }]
  // Contract value 100 * 1 * 65 = 6500. 2025 era STT 0.10% -> 6.5; current era 0.15% -> 9.75.
  assert.equal(
    computeStrategyCosts(sellOpt, 65, [100], { asOf: '2025-06-02' }).legCosts[0].stt,
    6.5
  )
  assert.equal(
    computeStrategyCosts(sellOpt, 65, [100], { asOf: '2026-04-01' }).legCosts[0].stt,
    9.75
  )
  assert.equal(computeStrategyCosts(sellOpt, 65, [100]).legCosts[0].stt, 9.75)
  // Futures sell STT is on traded value at the futures rate, not the options rate.
  const sellFut = [{ action: 'SELL', type: 'FUT', strike: 24000, qty: 1, entryPrice: 24000 }]
  assert.equal(
    computeStrategyCosts(sellFut, 65, [24000], { asOf: '2025-06-02' }).legCosts[0].stt,
    24000 * 65 * 0.0002
  )
  assert.equal(
    computeStrategyCosts(sellFut, 65, [24000], { asOf: '2026-04-01' }).legCosts[0].stt,
    24000 * 65 * 0.0005
  )
  // Futures exchange/stamp use futures rates on traded value, not options premium rates.
  assert.equal(
    computeStrategyCosts(sellFut, 65, [24000], { asOf: '2025-06-02' }).legCosts[0].exchange,
    24000 * 65 * 0.0000183
  )
  const buyFut = [{ action: 'BUY', type: 'FUT', strike: 24000, qty: 1, entryPrice: 24000 }]
  assert.equal(computeStrategyCosts(buyFut, 65, [24000]).legCosts[0].stamp, 24000 * 65 * 0.00002)
  // Buys never pay STT in this engine.
  const buyOpt = [{ action: 'BUY', type: 'CE', strike: 24000, qty: 1, entryPrice: 100 }]
  assert.equal(computeStrategyCosts(buyOpt, 65, [100], { asOf: '2025-06-02' }).legCosts[0].stt, 0)
})

test('lotSizeForExpiryDate reflects the Oct-2025 NSE lot revision (75 -> 65)', () => {
  assert.equal(lotSizeForExpiryDate('2025-12-30'), 75)
  assert.equal(lotSizeForExpiryDate('2025-01-07'), 75)
  assert.equal(lotSizeForExpiryDate('2026-01-06'), 65)
  assert.equal(lotSizeForExpiryDate('30-Dec-2025'), 75)
  assert.equal(lotSizeForExpiryDate('06-Jan-2026'), 65)
  assert.equal(lotSizeForExpiryDate(new Date(2025, 11, 30)), 75)
  // Custom lots (e.g. BANKNIFTY 30, or a user override) are never rewritten.
  assert.equal(lotSizeForExpiryDate('2025-06-01', 30), 30)
  assert.equal(lotSizeForExpiryDate('2025-06-01', 25), 25)
  // Unparseable expiry keeps the current lot.
  assert.equal(lotSizeForExpiryDate('not-a-date'), 65)
})

test('normalInv matches known quantiles', () => {
  assert.ok(Math.abs(normalInv(0.5)) < 1e-9)
  assert.ok(Math.abs(normalInv(0.975) - 1.959964) < 1e-4)
  assert.ok(Math.abs(normalInv(0.84) - 0.994458) < 1e-4)
  assert.ok(Math.abs(normalInv(0.025) + 1.959964) < 1e-4)
  assert.ok(Math.abs(normalInv(0.001) + 3.090232) < 1e-3)
})

// ── enhance2 (12 Dec 2026): margin exposure + scenario/risk helpers ──────
const PM = require('./payoff-math.js')
const CONDOR = [
  { action: 'SELL', type: 'CE', strike: 26100, entryPrice: 100, qty: 1 },
  { action: 'BUY', type: 'CE', strike: 26600, entryPrice: 30, qty: 1 },
  { action: 'SELL', type: 'PE', strike: 25100, entryPrice: 100, qty: 1 },
  { action: 'BUY', type: 'PE', strike: 24600, entryPrice: 30, qty: 1 },
]

test('enhance2 R-13: condor margin = max loss + exposure (not bare max loss)', () => {
  const m = estimateMargin(CONDOR, 25600, 65)
  assert.equal(m.spnMargin, 23400) // (500 wing − 140 credit) × 65
  assert.equal(m.exposureMargin, 49920) // 3% × 25600 × 65 × 1 gross short unit
  assert.equal(m.totalMargin, 23400 + 49920)
  // Ratio book: exposure on net short CE (3), gross 4 double-counted the long leg (master-fix).
  const ratio = [
    { action: 'BUY', type: 'CE', strike: 25900, entryPrice: 300, qty: 1 },
    { action: 'SELL', type: 'CE', strike: 26400, entryPrice: 100, qty: 4 },
  ]
  assert.equal(estimateMargin(ratio, 25600, 65).exposureMargin, 49920 * 3)
})

test('enhance2 E1: modelPnlAt expiry column is exact, pre-expiry carries time value', () => {
  assert.equal(PM.modelPnlAt(CONDOR, 25600, 65, 0.15, 0), payoffAt(CONDOR, 25600, 65))
  // Short condor at centre 45 DTE: model mark is below expiry profit (shorts still have time value).
  const pre = PM.modelPnlAt(CONDOR, 25600, 65, 0.15, 45 / 365.25)
  assert.ok(
    pre < payoffAt(CONDOR, 25600, 65),
    `pre-expiry ${pre} < expiry ${payoffAt(CONDOR, 25600, 65)}`
  )
  assert.equal(
    PM.modelPnlAt(
      [{ action: 'BUY', type: 'CE', strike: 25600, entryPrice: null, qty: 1 }],
      25600,
      65,
      0.15,
      0.1
    ),
    null
  )
})

test('enhance2 E4: netPremiumAt mid/worst and missing-price null', () => {
  assert.equal(PM.netPremiumAt(CONDOR, [100, 30, 100, 30], 65), 140 * 65)
  assert.equal(PM.netPremiumAt(CONDOR, [95, 32, 95, 32], 65), (95 - 32 + 95 - 32) * 65)
  assert.equal(PM.netPremiumAt(CONDOR, [100, null, 100, 30], 65), null)
})

test('enhance2 E2: realizedMoveStats on observed-style series, no interpolation across gaps', () => {
  const series = []
  for (let d = 0; d <= 90; d += 1) {
    series.push({
      iso: new Date(Date.UTC(2026, 0, 1 + d)).toISOString().slice(0, 10),
      spot: 25000 * Math.pow(1.001, d),
    })
  }
  const r = PM.realizedMoveStats(series, 45, 5)
  assert.ok(r.count > 40)
  assert.ok(Math.abs(r.medianAbsPct - (Math.pow(1.001, 45) - 1) * 100) < 0.2)
  assert.equal(r.shareWithinBandPct, 100)
  assert.ok(r.histogram.reduce((a, b) => a + b.count, 0) === r.count)
  assert.equal(PM.realizedMoveStats([], 45), null)
})

test('enhance2 E2: historicalVol recovers a known daily sigma', () => {
  // Alternating ±1% log returns -> daily sigma ~1% -> annual ~15.9%.
  const spots = [25000]
  for (let i = 1; i <= 60; i++) spots.push(spots[i - 1] * Math.exp(i % 2 ? 0.01 : -0.01))
  const hv = PM.historicalVol(spots, 45)
  assert.ok(Math.abs(hv - 0.01 * Math.sqrt(252)) < 0.01, `hv ${hv}`)
  assert.equal(PM.historicalVol([1, 2, 3], 45), null)
})

test('enhance2 E5: positionSizing caps, unbounded max loss is n/a not a number', () => {
  const s = PM.positionSizing({
    capital: 1000000,
    marginPerSet: 73320,
    maxLossPerSet: 23400,
    drawdownPerSet: 100859,
    riskPct: 2,
    ddPct: 10,
  })
  assert.equal(s.byMargin, 13)
  assert.equal(s.byMaxLoss, 0) // 2% of 10L = 20k < 23.4k max loss
  assert.equal(s.byDrawdown, 0)
  const s2 = PM.positionSizing({
    capital: 1000000,
    marginPerSet: 73320,
    maxLossPerSet: null,
    drawdownPerSet: null,
    riskPct: 2,
    ddPct: 10,
  })
  assert.equal(s2.byMaxLoss, null)
  assert.equal(s2.byDrawdown, null)
  assert.equal(PM.positionSizing({ capital: 0 }), null)
  // enhance3: capital needed for 1 set under each cap (0-set explanation).
  assert.equal(s.capitalForOneSet.byMargin, 73320)
  assert.equal(s.capitalForOneSet.byMaxLoss, 23400 / 0.02) // ₹11,70,000 at 2%
  assert.equal(s.capitalForOneSet.byDrawdown, 100859 / 0.1)
  assert.equal(s2.capitalForOneSet.byMaxLoss, null, 'unlimited max loss: no finite capital')
  assert.equal(s2.capitalForOneSet.byDrawdown, null)
  const s3 = PM.positionSizing({
    capital: 1000000,
    marginPerSet: 73320,
    maxLossPerSet: 32341,
    drawdownPerSet: null,
    riskPct: 2,
    ddPct: 10,
  })
  assert.equal(s3.byMaxLoss, 0)
  assert.ok(Math.ceil(s3.capitalForOneSet.byMaxLoss) === 1617050)
})

test('enhance2 E3/R-14: simulatePaths marks at horizon, deterministic rng, touch stats', () => {
  // rng = 0.5 -> z = 0 every step; spot drifts at r only.
  const sim = PM.simulatePaths({
    legs: CONDOR,
    spot: 25600,
    lotSize: 65,
    baseVol: 0.15,
    days: 45,
    sims: 20,
    yearsToExpiry: 45 / 365.25,
    ptTarget: 4550,
    stopTarget: -27300,
    breakevens: [24960, 26240],
    shortStrikes: [26100, 25100],
    volModel: 'constant',
    rng: () => 0.5,
  })
  assert.equal(sim.results.length, 20)
  assert.ok(sim.results.every((r) => Math.abs(r - sim.results[0]) < 1e-6))
  // At expiry (45d horizon = expiry) the mark is intrinsic: spot drifted up ~0.8%.
  const expirySpot = 25600 * Math.exp(((0.065 - 0.5 * 0.0225) * 45) / 365.25)
  assert.ok(Math.abs(sim.results[0] - payoffAt(CONDOR, expirySpot, 65)) < 1)
  assert.equal(sim.probTouchShortPct, 0)
  assert.ok(sim.probPtPct === 0 || sim.probPtPct === 100)
  // 7-day horizon on the same trade must NOT equal expiry intrinsic.
  const sim7 = PM.simulatePaths({
    legs: CONDOR,
    spot: 25600,
    lotSize: 65,
    baseVol: 0.15,
    days: 7,
    sims: 5,
    yearsToExpiry: 45 / 365.25,
    volModel: 'constant',
    rng: () => 0.5,
  })
  assert.ok(sim7.results[0] < payoffAt(CONDOR, 25600, 65))
  assert.equal(
    PM.simulatePaths({ legs: [], spot: 1, lotSize: 65, baseVol: 0.15, days: 7, sims: 5 }),
    null
  )
})

test('enhance4 optimizer: per-group grid, guardrails reject collapsed/inverted, original kept', () => {
  const ratio = [
    { action: 'BUY', type: 'CE', strike: 25900, qty: 1 },
    { action: 'SELL', type: 'CE', strike: 26400, qty: 4 },
  ]
  const gen = PM.optimizerCandidates(ratio, { range: 500 })
  assert.equal(gen.considered, 441) // 21 x 21 shifts
  assert.ok(gen.rejected > 0, 'collapsed/inverted sets rejected')
  assert.ok(
    gen.candidates.every((c) => c.legs[0].strike < c.legs[1].strike),
    'long strike always below short strike'
  )
  assert.ok(
    gen.candidates.some((c) => c.isOriginal),
    'current strikes always in the set'
  )
  assert.match(gen.grid, /per-strike-group ±500 in 50-pt steps \(2 groups\)/)
  // Credit spread: wing must stay outside the short on every candidate.
  const spread = [
    { action: 'SELL', type: 'CE', strike: 26000, qty: 1 },
    { action: 'BUY', type: 'CE', strike: 26500, qty: 1 },
  ]
  const gen2 = PM.optimizerCandidates(spread, { range: 500 })
  assert.ok(gen2.candidates.every((c) => c.legs[1].strike > c.legs[0].strike))
  assert.ok(
    gen2.candidates.every((c) => PM.tailRisk(c.legs).defined),
    'defined-risk original stays defined'
  )
  // >3 groups: structured shift x widen grid, capped at 231.
  const condor = [
    { action: 'SELL', type: 'PE', strike: 24700, qty: 1 },
    { action: 'BUY', type: 'PE', strike: 24200, qty: 1 },
    { action: 'SELL', type: 'CE', strike: 26700, qty: 1 },
    { action: 'BUY', type: 'CE', strike: 27200, qty: 1 },
  ]
  const gen3 = PM.optimizerCandidates(condor, { range: 500 })
  assert.equal(gen3.considered, 231)
  assert.match(gen3.grid, /shift-all/)
  assert.ok(gen3.candidates.every((c) => PM.tailRisk(c.legs).defined))
  assert.ok(gen3.candidates.some((c) => c.isOriginal))
  assert.deepEqual(PM.optimizerCandidates([], {}).candidates, [])
})

test('enhance4 optimizer scoring: metrics, tail flag, ranking, unpriced null', () => {
  const priceFor = (l) => ({
    price: PM.optionModelPrice(l.type, 25600, l.strike, 45 / 365, 0.13),
    modeled: true,
  })
  const ctx = { spot: 25600, lotSize: 65, vol: 0.13, yearsList: 45 / 365, priceFor }
  const ratio = [
    { action: 'BUY', type: 'CE', strike: 25900, qty: 1 },
    { action: 'SELL', type: 'CE', strike: 26400, qty: 4 },
  ]
  const ev = PM.evaluateCandidate(ratio, ctx)
  assert.equal(ev.upsideUnlimited, true)
  assert.equal(ev.downsideUnlimited, false)
  assert.equal(ev.maxLoss, null, 'unlimited max loss is null, never a window number')
  assert.equal(ev.rewardRisk, null)
  assert.ok(ev.pop > 50 && ev.pop < 100)
  assert.ok(ev.netPremium > 0, 'ratio is a credit at these strikes/IV')
  assert.ok(ev.margin > 0 && ev.beSigma > 0 && ev.modeledCount === 2 && ev.liveCount === 0)
  assert.ok(ev.nearestBe > 25600 && ev.nearestBeDist > 0, 'nearest BE + distance pts')
  // BE-distance + profit hard filter (research): band inclusive, off = pass.
  const f = { minBeDist: 1300, maxBeDist: 1500, minMaxProfit: 15000 }
  assert.equal(
    PM.passesOptimizerFilters({ nearestBeDist: 1300, maxProfit: 15000, maxLoss: -1 }, f),
    true,
    'band edges inclusive'
  )
  assert.equal(
    PM.passesOptimizerFilters({ nearestBeDist: 1500, maxProfit: null, maxLoss: null }, f),
    true,
    'unlimited max profit passes floor'
  )
  assert.equal(
    PM.passesOptimizerFilters({ nearestBeDist: 1299, maxProfit: 99999, maxLoss: -1 }, f),
    false,
    'BE too near fails'
  )
  assert.equal(
    PM.passesOptimizerFilters({ nearestBeDist: 1501, maxProfit: 99999, maxLoss: -1 }, f),
    false,
    'BE too far fails'
  )
  assert.equal(
    PM.passesOptimizerFilters({ nearestBeDist: 1400, maxProfit: 14999, maxLoss: -1 }, f),
    false,
    'max profit below 15000 fails'
  )
  assert.equal(
    PM.passesOptimizerFilters({ nearestBeDist: null, maxProfit: 99999, maxLoss: -1 }, f),
    false,
    'no BE fails active band'
  )
  assert.equal(
    PM.passesOptimizerFilters({ nearestBeDist: null, maxProfit: 1, maxLoss: null }, {}),
    true,
    'empty bounds = off'
  )
  assert.equal(
    PM.passesOptimizerFilters(
      { nearestBeDist: 1400, maxProfit: 99999, maxLoss: null },
      { ...f, minMinProfit: -30000 }
    ),
    false,
    'uncapped loss fails min-profit floor'
  )
  assert.equal(
    PM.evaluateCandidate(ratio, { ...ctx, priceFor: () => null }),
    null,
    'unpriced leg -> whole candidate null, never zero'
  )
  const gen = PM.optimizerCandidates(ratio, { range: 250 })
  const scored = gen.candidates.map((c) => PM.evaluateCandidate(c.legs, ctx)).filter(Boolean)
  const byPop = PM.rankCandidates(scored, 'pop')
  assert.ok(
    byPop.every((r, i) => i === 0 || byPop[i - 1].score >= r.score),
    'POP rank descending'
  )
  const balanced = PM.rankCandidates(scored, 'balanced', {
    pop: 1,
    rewardRisk: 1,
    credit: 1,
    safety: 1,
    beSigma: 1,
  })
  assert.ok(balanced[0].score >= 0 && balanced[0].score <= 100)
  assert.ok(balanced.every((r, i) => i === 0 || balanced[i - 1].score >= r.score))
  // Unlimited max loss sorts last on the safety criterion.
  const condorEv = PM.evaluateCandidate(
    [
      { action: 'SELL', type: 'PE', strike: 24700, qty: 1 },
      { action: 'BUY', type: 'PE', strike: 24200, qty: 1 },
      { action: 'SELL', type: 'CE', strike: 26700, qty: 1 },
      { action: 'BUY', type: 'CE', strike: 27200, qty: 1 },
    ],
    ctx
  )
  assert.ok(condorEv.maxLoss < 0 && condorEv.rewardRisk > 0)
  assert.equal(PM.rankCandidates([ev, condorEv], 'maxLoss')[0].candidate, condorEv)
})

test('enhance4 roll candidates: full action set, wing qty, D4-style convert anchor', () => {
  const ratio = [
    { action: 'BUY', type: 'CE', strike: 25900, qty: 1, entryPrice: 300 },
    { action: 'SELL', type: 'CE', strike: 26400, qty: 4, entryPrice: 120 },
  ]
  const rolls = PM.buildRollCandidates(ratio, {
    nextExpiry: '25-Jan-2027',
    currentExpiry: '08-Dec-2026',
    daysAdded: 48,
    customShift: 300,
    wingWidth: 500,
    atm: 25600,
  })
  const ids = rolls.map((r) => r.id)
  for (const id of [
    'hold',
    'close',
    'roll-out',
    'roll--200',
    'roll--100',
    'roll-100',
    'roll-200',
    'roll-300',
    'roll-out--200',
    'roll-out-200',
    'add-wing',
    'convert-put-spread',
  ]) {
    assert.ok(ids.includes(id), 'missing candidate ' + id)
  }
  const wing = rolls.find((r) => r.id === 'add-wing')
  assert.deepEqual(
    wing.openLegs.map((l) => [l.action, l.type, l.strike, l.qty]),
    [['BUY', 'CE', 26900, 3]],
    'wing buys back the net-short 3 lots, 500 beyond the short'
  )
  const convert = rolls.find((r) => r.id === 'convert-put-spread')
  assert.deepEqual(
    convert.openLegs.map((l) => [l.action, l.type, l.strike, l.qty]),
    [
      ['SELL', 'PE', 25900, 2],
      ['BUY', 'PE', 25400, 2],
    ],
    'D4-style: SELL 2 PE at K1, BUY 2 PE K1-500'
  )
  const out = rolls.find((r) => r.id === 'roll-out')
  assert.equal(out.daysAdded, 48)
  assert.ok(out.resultLegs.every((l) => l.expiry === '25-Jan-2027'))
  assert.deepEqual(PM.buildRollCandidates([], {}), [])
  // No next expiry -> no roll-out rows.
  assert.ok(!PM.buildRollCandidates(ratio, {}).some((r) => r.id.startsWith('roll-out')))
})

test('enhance4 roll evaluation: banked net of costs + standalone = combined (adjust92)', () => {
  const priceFor = (l) => ({
    price: PM.optionModelPrice(l.type, 25600, l.strike, 45 / 365, 0.13),
    modeled: true,
  })
  const ratio = [
    { action: 'BUY', type: 'CE', strike: 25900, qty: 1, entryPrice: 300 },
    { action: 'SELL', type: 'CE', strike: 26400, qty: 4, entryPrice: 120 },
  ]
  const rolls = PM.buildRollCandidates(ratio, {
    nextExpiry: '25-Jan-2027',
    currentExpiry: '08-Dec-2026',
    daysAdded: 48,
    atm: 25600,
  })
  const ctx = {
    spot: 25600,
    lotSize: 65,
    vol: 0.13,
    priceFor,
    yearsFor: () => 45 / 365,
    priorBanked: 1000,
  }
  const ev = Object.fromEntries(rolls.map((d) => [d.id, PM.evaluateRollCandidate(d, ctx)]))
  assert.equal(ev.hold.execNet, 0)
  assert.equal(ev.hold.bankedRealized, 0)
  assert.equal(ev.hold.estCosts, 0)
  assert.equal(ev.hold.combinedMaxLoss, null, 'ratio tail stays unlimited on hold')
  // Close: combined result is exactly prior banked + locked P&L.
  assert.ok(
    Math.abs(ev.close.combinedMaxProfit - (1000 + ev.close.bankedNet)) < 1e-6,
    'combined banked net of costs'
  )
  assert.ok(Math.abs(ev.close.bankedNet - (ev.close.bankedRealized - ev.close.estCosts)) < 1e-6)
  assert.equal(ev.close.combinedMaxProfit, ev.close.combinedMaxLoss)
  assert.equal(ev.close.margin, 0)
  assert.ok(ev.close.estCosts > 0, 'execution costs estimated, shown separately')
  // Roll: combined = banked total + standalone, locked loss not hidden.
  const r = ev['roll-100']
  assert.ok(Math.abs(r.bankedTotal - (1000 + r.bankedNet)) < 1e-6)
  if (r.maxProfit !== null)
    assert.ok(Math.abs(r.combinedMaxProfit - (r.bankedTotal + r.maxProfit)) < 1e-6)
  assert.ok(
    r.resultLegs.every((l) => Number.isFinite(l.entryPrice)),
    'reopened legs carry exec entry prices'
  )
  // Add-wing caps the tail: finite combined max loss.
  assert.ok(ev['add-wing'].combinedMaxLoss !== null && ev['add-wing'].combinedMaxLoss < 0)
  assert.equal(ev['add-wing'].upsideUnlimited, false)
  assert.equal(ev['add-wing'].bankedRealized, 0, 'adding a wing banks nothing')
  // Best-by-max-loss never picks an unlimited row over a finite one.
  const best = PM.bestRollCandidate(Object.values(ev), 'maxLoss')
  assert.ok(best.combinedMaxLoss !== null)
  assert.equal(PM.evaluateRollCandidate(rolls[1], { ...ctx, priceFor: () => null }), null)
})

test('layout9 optimizer: ±1000/±1500 ranges scale step, grid bounded', () => {
  const ratio = [
    { action: 'BUY', type: 'CE', strike: 25900, qty: 1 },
    { action: 'SELL', type: 'CE', strike: 26400, qty: 4 },
  ]
  const g1000 = PM.optimizerCandidates(ratio, { range: 1000 })
  assert.match(g1000.grid, /per-strike-group ±1000 in 100-pt steps/)
  assert.equal(g1000.considered, 441) // 21 x 21, same bound as ±500/50
  assert.ok(
    g1000.candidates.some((c) => c.legs[1].strike === 26400 + 1000),
    'reaches +1000 shift'
  )
  const g1500 = PM.optimizerCandidates(ratio, { range: 1500 })
  assert.match(g1500.grid, /per-strike-group ±1500 in 150-pt steps/)
  assert.equal(g1500.considered, 441)
  assert.ok(
    g1500.candidates.some((c) => c.legs[0].strike === 25900 - 1500),
    'reaches -1500 shift'
  )
  assert.ok(
    g1500.candidates.every((c) => c.legs[0].strike < c.legs[1].strike),
    'order preserved'
  )
  const condor = [
    { action: 'SELL', type: 'PE', strike: 24700, qty: 1 },
    { action: 'BUY', type: 'PE', strike: 24200, qty: 1 },
    { action: 'SELL', type: 'CE', strike: 26700, qty: 1 },
    { action: 'BUY', type: 'CE', strike: 27200, qty: 1 },
  ]
  const g3 = PM.optimizerCandidates(condor, { range: 1500 })
  assert.ok(g3.candidates.length > 0 && g3.candidates.every((c) => PM.tailRisk(c.legs).defined))
})

test('layout9 creditVerdict: Good/Fair/Poor with reasons, debit + tail handled', () => {
  const good = PM.creditVerdict(
    { netPremium: 200 * 65, maxLoss: -400 * 65, maxProfit: 200 * 65, pop: 82, beSigma: 1.2 },
    { lotSize: 65, sigma: 700 }
  )
  assert.equal(good.grade, 'Good')
  assert.match(good.reason, /credit 200 pts/)
  assert.match(good.reason, /credit\/max-loss 0\.50/)
  const poor = PM.creditVerdict(
    { netPremium: 20 * 65, maxLoss: -900 * 65, maxProfit: 20 * 65, pop: 55, beSigma: 0.3 },
    { lotSize: 65, sigma: 700 }
  )
  assert.equal(poor.grade, 'Poor')
  const tail = PM.creditVerdict(
    { netPremium: 150 * 65, maxLoss: null, maxProfit: 150 * 65, pop: 85, beSigma: 1.1 },
    { lotSize: 65, sigma: 700 }
  )
  assert.match(tail.reason, /unlimited max loss/)
  assert.notEqual(tail.grade, 'Good', 'unlimited tail cannot grade Good on credit alone')
  const debit = PM.creditVerdict(
    { netPremium: -100 * 65, maxLoss: -100 * 65, maxProfit: 400 * 65, pop: 40, beSigma: 0.8 },
    { lotSize: 65, sigma: 700 }
  )
  assert.match(debit.reason, /net debit 100 pts/)
  assert.equal(PM.creditVerdict({}, {}).grade, 'Poor')
})

test('adjust1: classifyStructure covers every family', () => {
  const L = (action, type, strike, qty = 1, expiry) => ({
    action,
    type,
    strike,
    qty,
    entryPrice: 100,
    expiry,
  })
  assert.equal(PM.classifyStructure([L('BUY', 'CE', 26200), L('SELL', 'CE', 26700, 4)]), 'ratio')
  assert.equal(
    PM.classifyStructure([
      L('SELL', 'PE', 24900),
      L('BUY', 'PE', 24400),
      L('SELL', 'CE', 26900),
      L('BUY', 'CE', 27400),
    ]),
    'condor'
  )
  assert.equal(PM.classifyStructure([L('SELL', 'CE', 27000), L('SELL', 'PE', 25000)]), 'strangle')
  assert.equal(PM.classifyStructure([L('SELL', 'CE', 26000), L('SELL', 'PE', 26000)]), 'straddle')
  assert.equal(
    PM.classifyStructure([L('BUY', 'CE', 25500), L('SELL', 'CE', 26000, 2), L('BUY', 'CE', 26500)]),
    'butterfly'
  )
  assert.equal(
    PM.classifyStructure([
      L('SELL', 'CE', 26000, 1, '15-Dec-2026'),
      L('BUY', 'CE', 26000, 1, '25-Jan-2027'),
    ]),
    'calendar'
  )
  assert.equal(PM.classifyStructure([L('SELL', 'PE', 25000), L('BUY', 'PE', 24500)]), 'vertical')
  assert.equal(PM.classifyStructure([L('BUY', 'CE', 26000)]), 'directional')
  assert.equal(PM.classifyStructure([]), 'other')
})

test('adjust1: condor PT/stop trigger math + TAKE PROFIT / ADJUST calls, heuristic labelled', () => {
  const condor = [
    { action: 'SELL', type: 'PE', strike: 24900, qty: 1, entryPrice: 131 },
    { action: 'BUY', type: 'PE', strike: 24400, qty: 1, entryPrice: 75 },
    { action: 'SELL', type: 'CE', strike: 26900, qty: 1, entryPrice: 217 },
    { action: 'BUY', type: 'CE', strike: 27400, qty: 1, entryPrice: 108 },
  ]
  const credit = (131 - 75 + 217 - 108) * 65 // 10725
  const hold = PM.adjustmentAdvice({
    legs: condor,
    lotSize: 65,
    spot: 25922,
    mtm: 1000,
    dte: 43,
    sigma: 1100,
    ivPct: 13,
  })
  assert.equal(hold.family, 'condor')
  assert.equal(hold.call, 'HOLD')
  assert.equal(hold.plan.credit, credit)
  assert.equal(hold.plan.ptAmt, credit / 2, 'heuristic PT = 50% of max profit (= credit here)')
  assert.equal(
    hold.plan.stopAmt,
    Math.min(2 * credit, Math.abs(hold.stats.maxLoss)),
    'heuristic stop 2x credit capped at max loss'
  )
  assert.equal(hold.heuristic, true)
  assert.ok(
    hold.triggers.every((t) => t.validated === false),
    'no validated label without validated rule'
  )
  assert.ok(hold.nearest, 'nearest trigger present')
  const tp = PM.adjustmentAdvice({
    legs: condor,
    lotSize: 65,
    spot: 25922,
    mtm: credit / 2,
    dte: 43,
    sigma: 1100,
  })
  assert.equal(tp.call, 'TAKE PROFIT')
  const tested = PM.adjustmentAdvice({
    legs: condor,
    lotSize: 65,
    spot: 26850,
    mtm: -3000,
    dte: 30,
    sigma: 900,
    priceFor: () => ({ price: 60, modeled: true }),
  })
  assert.equal(tested.call, 'ADJUST')
  assert.equal(tested.suggested.mode, 'roll-untested-pe')
  assert.equal(tested.suggested.legs[0].type, 'PE')
  assert.ok(tested.suggested.legs[0].strike > 24900, 'untested put side rolled up toward spot')
  assert.equal(
    tested.suggested.legs[0].strike - tested.suggested.legs[1].strike,
    500,
    'original wing width preserved'
  )
  assert.ok(Number.isFinite(tested.suggested.resultMaxLoss), 'resulting max loss computed')
  assert.equal(tested.suggested.modeled, true, '~model pricing flagged')
})

test('adjust1: validated D1 3x stop + PT50 labelled VALIDATED, heuristic stop never 3x', () => {
  const ratio = [
    { action: 'BUY', type: 'CE', strike: 26200, qty: 1, entryPrice: 300 },
    { action: 'SELL', type: 'CE', strike: 26700, qty: 4, entryPrice: 180 },
  ]
  const credit = (4 * 180 - 300) * 65
  const d1 = PM.adjustmentAdvice({
    legs: ratio,
    lotSize: 65,
    spot: 25922,
    mtm: -3 * credit,
    dte: 40,
    sigma: 1000,
    validated: { stopMultiple: 3, label: 'D1', figures: '+₹13,83,739 · 76.1%' },
    priceFor: () => ({ price: 40, modeled: true }),
  })
  assert.equal(d1.family, 'ratio')
  assert.equal(d1.call, 'STOP LOSS')
  assert.equal(d1.plan.stopAmt, 3 * credit)
  assert.equal(d1.plan.stopValidated, true)
  assert.equal(d1.heuristic, false)
  assert.equal(d1.suggested.legs[0].qty, 3, 'hedge wing covers excess shorts')
  assert.ok(Number.isFinite(d1.suggested.resultMaxLoss), 'tail capped after hedge')
  const plain = PM.adjustmentAdvice({
    legs: ratio,
    lotSize: 65,
    spot: 25922,
    mtm: 0,
    dte: 40,
    sigma: 1000,
  })
  assert.equal(
    plain.plan.stopAmt,
    2 * credit,
    'unvalidated ratio stop defaults 2x, never the validated 3x'
  )
  assert.equal(plain.plan.stopValidated, false)
  const pt50 = PM.adjustmentAdvice({
    legs: ratio,
    lotSize: 65,
    spot: 25922,
    mtm: credit / 2,
    dte: 40,
    sigma: 1000,
    validated: { ptPct: 50, label: 'S5 PT50', figures: '+₹2,48,466 · 93.5%' },
  })
  assert.equal(pt50.call, 'TAKE PROFIT')
  assert.equal(pt50.plan.ptAmt, credit / 2, 'validated PT50 = 50% of entry premium')
  assert.equal(pt50.plan.ptValidated, true)
  const userOverride = PM.adjustmentAdvice({
    legs: ratio,
    lotSize: 65,
    spot: 25922,
    mtm: 0,
    dte: 40,
    sigma: 1000,
    validated: { stopMultiple: 3 },
    thresholds: { stopMultiple: 1.5 },
  })
  assert.equal(userOverride.plan.stopAmt, 1.5 * credit)
  assert.equal(userOverride.plan.stopValidated, false, 'user override is not the validated rule')
})

test('adjust1: debit, strangle wings, calendar, PR exit-DTE, unpriced legs', () => {
  const debitVert = [
    { action: 'BUY', type: 'CE', strike: 26000, qty: 1, entryPrice: 200 },
    { action: 'SELL', type: 'CE', strike: 26500, qty: 1, entryPrice: 80 },
  ]
  const dv = PM.adjustmentAdvice({
    legs: debitVert,
    lotSize: 65,
    spot: 25922,
    mtm: -0.5 * 120 * 65,
    dte: 30,
    sigma: 900,
  })
  assert.equal(dv.family, 'vertical')
  assert.equal(dv.plan.debit, 120 * 65)
  assert.equal(dv.call, 'STOP LOSS', 'debit stop at 50% of debit')
  const strangle = [
    { action: 'SELL', type: 'CE', strike: 27000, qty: 1, entryPrice: 90 },
    { action: 'SELL', type: 'PE', strike: 25000, qty: 1, entryPrice: 95 },
  ]
  const sg = PM.adjustmentAdvice({
    legs: strangle,
    lotSize: 65,
    spot: 25922,
    mtm: 0,
    dte: 40,
    sigma: 1000,
    priceFor: () => ({ price: 30, modeled: false }),
  })
  assert.equal(sg.suggested.legs.length, 2, 'both wings suggested')
  assert.ok(Number.isFinite(sg.suggested.resultMaxLoss), 'naked strangle becomes defined')
  const cal = PM.adjustmentAdvice({
    legs: [
      { action: 'SELL', type: 'CE', strike: 26000, qty: 1, entryPrice: 120, expiry: '15-Dec-2026' },
      { action: 'BUY', type: 'CE', strike: 26000, qty: 1, entryPrice: 220, expiry: '25-Jan-2027' },
    ],
    lotSize: 65,
    spot: 25922,
    mtm: -500,
    dte: 5,
    sigma: 400,
    nextExpiry: '25-Jan-2027',
  })
  assert.equal(cal.family, 'calendar')
  assert.equal(cal.call, 'ADJUST', 'near-leg expiry week adjusts')
  const pr = PM.adjustmentAdvice({
    legs: debitVert,
    lotSize: 65,
    spot: 25922,
    mtm: 100,
    dte: 21,
    sigma: 900,
    validated: { ptPct: 50, exitDte: 21, label: 'PR', figures: '+₹2,22,001 · 75.6%' },
  })
  assert.equal(pr.call, 'EXIT', 'validated 21-DTE exit fires')
  const unpriced = PM.adjustmentAdvice({
    legs: [{ action: 'BUY', type: 'CE', strike: 26000, qty: 1, entryPrice: null }],
    lotSize: 65,
    spot: 25922,
  })
  assert.match(unpriced.reason, /Entry prices missing/, 'never silent blank')
})

test('adjust2: nearest spot (sigma) vs nearest money, 0.11sigma BE is nearest risk; POP override; hold validated', () => {
  // D1-like ratio: downside BE ~144 pts below spot at sigma ~1300 (0.11σ),
  // take-profit ₹ distance small vs huge stop — old normalized ranking
  // marked take-profit nearest; spot trigger must surface.
  const ratio = [
    { action: 'BUY', type: 'CE', strike: 26200, qty: 1, entryPrice: 300 },
    { action: 'SELL', type: 'CE', strike: 26700, qty: 4, entryPrice: 180 },
  ]
  void ratio // ratio legs documented in the comment above; assertions below use the condor
  // spot just above a breakeven: construct via condor BE near spot instead
  const condor = [
    { action: 'SELL', type: 'PE', strike: 25900, qty: 1, entryPrice: 200 },
    { action: 'BUY', type: 'PE', strike: 25400, qty: 1, entryPrice: 80 },
    { action: 'SELL', type: 'CE', strike: 26900, qty: 1, entryPrice: 100 },
    { action: 'BUY', type: 'CE', strike: 27400, qty: 1, entryPrice: 40 },
  ]
  const a = PM.adjustmentAdvice({
    legs: condor,
    lotSize: 65,
    spot: 25860,
    mtm: 0,
    dte: 43,
    sigma: 1300,
    ivPct: 13,
    validated: {
      hold: true,
      label: 'VALIDATED management (hold to expiry)',
      figures:
        'Validated management: hold to expiry (+₹82,648 · 77.2% win, 45-DTE after full costs (no income tax), 92 trades); PT/stop below are heuristic alternatives, not the validated plan.',
    },
    pop: 63.4,
  })
  assert.ok(a.nearestSpot, 'nearest spot trigger present')
  assert.ok(Math.abs(a.nearestSpot.sigmaDist) < 0.5, 'BE within 0.5σ: ' + a.nearestSpot.sigmaDist)
  assert.equal(a.nearest.label, a.nearestSpot.label, 'nearest = nearest spot risk, not take-profit')
  assert.ok(
    a.nearestMoney &&
      (a.nearestMoney.kind === 'take-profit' || a.nearestMoney.kind === 'stop-loss'),
    'nearest ₹ trigger separate'
  )
  assert.equal(a.stats.pop, 63.4, 'POP override = analysis POP, one computation path')
  assert.equal(a.validated.hold, true)
  assert.match(
    a.validated.figures,
    /hold to expiry \(\+₹82,648 · 77\.2% win, 45-DTE after full costs \(no income tax\), 92 trades\); PT\/stop below are heuristic/
  )
  assert.equal(a.heuristic, true, 'PT/stop remain heuristic under hold-validated')
  assert.ok(
    a.triggers.every((x) => x.validated === false),
    'no trigger labelled validated under hold'
  )
})

test('adjust38: chain age label — garbage/future never live, IST weekday', () => {
  const now = new Date('2026-12-19T14:00:00Z') // Sat
  const g = P.chainAgeLabel('not-a-date', now)
  assert.equal(g.stale, true)
  assert.equal(g.ageMin, null)
  assert.ok(/age unknown, not labelled live/.test(g.label), g.label)
  const fut = P.chainAgeLabel('19-Dec-2026 23:59:59', now)
  assert.equal(fut.stale, true)
  assert.ok(/future timestamp/.test(fut.label), fut.label)
  const fri = P.chainAgeLabel('18-Dec-2026 15:40:14', now)
  assert.equal(fri.stale, true)
  assert.ok(/^Friday close/.test(fri.label), fri.label)
  const live = P.chainAgeLabel('18-Dec-2026 15:20:14', new Date('2026-12-18T09:55:00Z')) // 15:25 IST, in hours
  assert.equal(live.stale, false)
  assert.ok(/^live chain/.test(live.label), live.label)
  const afterClose = P.chainAgeLabel('18-Dec-2026 15:40:14', new Date('2026-12-18T10:20:00Z')) // 15:50 IST
  assert.equal(afterClose.stale, true, 'adjust93 M7: fresh but after close is not live')
})

test('adjust39: oiContext side-aware S/R, PCR definition, zero-OI null', () => {
  const rows = [
    { strike: 25000, callOi: 100, putOi: 900, putChgOi: 50, callVol: 10, putVol: 30 },
    { strike: 25500, callOi: 200, putOi: 500 },
    { strike: 26000, callOi: 800, putOi: 100, callChgOi: 40 },
    { strike: 26500, callOi: 600, putOi: 50 },
  ]
  const oc = P.oiContext(rows, 25728)
  assert.equal(oc.supports[0].strike, 25000)
  assert.equal(oc.resistances[0].strike, 26000)
  assert.ok(Math.abs(oc.pcr - 1550 / 1700) < 1e-9)
  assert.equal(oc.pcrVolume, 3)
  assert.equal(P.oiContext([{ strike: 25000, callOi: 0, putOi: 0 }], 25728), null)
  assert.ok(
    oc.supports.every((s) => s.strike < 25728) && oc.resistances.every((r) => r.strike > 25728)
  )
})

test('adjust40: oiContext scope, ties, partial data', () => {
  const rows = [
    { strike: 25000, callOi: 100, putOi: 900 },
    { strike: 25500, callOi: 200, putOi: 900 },
    { strike: 26000, callOi: 800, putOi: 100 },
    { strike: 26500, callOi: 800 },
    { strike: 27000, putOi: 10 },
  ]
  const oc = P.oiContext(rows, 25728)
  assert.equal(oc.scope.strikes, 5)
  assert.equal(oc.scope.from, 25000)
  assert.equal(oc.scope.to, 27000)
  assert.equal(oc.scope.tieSupport, true)
  assert.equal(oc.scope.tieResistance, true)
  assert.equal(oc.supports[0].strike, 25500, 'tie: nearer spot first')
  assert.equal(oc.resistances[0].strike, 26000, 'tie: nearer spot first')
  assert.equal(oc.scope.partial, true)
  assert.equal(oc.scope.partialRows, 2)
  const clean = P.oiContext(
    [
      { strike: 25000, callOi: 1, putOi: 2 },
      { strike: 26000, callOi: 2, putOi: 1 },
    ],
    25728
  )
  assert.equal(clean.scope.partial, false)
  assert.equal(clean.scope.tieSupport, false)
})

test('adjust41: BE iterates to actual Call-OI wall', () => {
  const price = (k) => P.optionModelPrice('CE', 25728.55, k, 45 / 365, 0.1115)
  for (const wall of [26500, 26750, 27000]) {
    const sp = P.anchorCallOiBE({ kind: 'spread', wall, atm: 25750, price })
    assert.ok(
      Math.abs(sp.breakeven - wall) <= 25,
      'spread BE near wall ' + wall + ' got ' + sp.breakeven
    )
    const ra = P.anchorCallOiBE({ kind: 'ratio', wall, atm: 25750, price })
    assert.ok(
      Math.abs(ra.breakeven - wall) <= 25,
      'ratio BE near wall ' + wall + ' got ' + ra.breakeven
    )
  }
  assert.equal(P.anchorCallOiBE({ kind: 'spread', wall: 0, atm: 25750, price }), null)
  // adjust52: 1:4 plain + defined wing BE at wall
  for (const wall of [26500, 26750, 27000, 27250]) {
    const r14 = P.anchorCallOiBE({ kind: 'ratio14', wall, atm: 25750, price })
    assert.ok(
      r14 && Math.abs(r14.breakeven - wall) <= 25,
      'ratio14 BE near wall ' + wall + ' got ' + (r14 && r14.breakeven)
    )
    assert.deepEqual(
      r14.legs.map((l) => [l[0], l[3]]),
      [
        ['BUY', 1],
        ['SELL', 4],
      ],
      'ratio14 legs'
    )
    const w14 = P.anchorCallOiBE({ kind: 'ratio14wing', wall, atm: 25750, price })
    assert.ok(
      w14 && Math.abs(w14.breakeven - wall) <= 25,
      'ratio14wing BE near wall ' + wall + ' got ' + (w14 && w14.breakeven)
    )
    assert.equal(w14.legs[2][2] - w14.legs[1][2], 1100, 'wing short+1100')
    assert.equal(
      w14.legs.reduce((n, l) => n + (l[0] === 'BUY' ? l[3] : -l[3]), 0),
      0,
      'defined net zero'
    )
  }
})

test('adjust42 Duck: oiContext duplicates not summed, missing!=zero, same-side share', () => {
  const oc = P.oiContext(
    [
      { strike: 25000, callOi: 100, putOi: 300 },
      { strike: 25000, callOi: 999, putOi: 999 },
      { strike: 26000, callOi: 200, putOi: null },
      { strike: 27000, callOi: -5, putOi: 10 },
    ],
    25500
  )
  assert.equal(oc.totalCallOi, 300)
  assert.equal(oc.scope.duplicateRows, 1)
  assert.equal(oc.scope.invalidRows, 1)
  assert.equal(oc.scope.partial, true)
  assert.ok(Math.abs(oc.resistances[0].share - 200 / 300) < 1e-9, 'share of total Call OI')
  assert.ok(Math.abs(oc.supports[0].share - 300 / 310) < 1e-9, 'share of total Put OI')
  assert.equal(
    P.estimatePop([], 25500, 45 / 365, 0.12, () => 100),
    99.9,
    'no BE always profit'
  )
  assert.equal(
    P.estimatePop([], 25500, 45 / 365, 0.12, () => -100),
    0.1,
    'no BE always loss'
  )
  assert.equal(
    P.estimatePop([], 25500, 45 / 365, 0.12, () => 0),
    0.1,
    'flat zero is not profit'
  )
})

test('adjust43 Duck verify: flat-zero BE/POP, missing PCR, invalid legs, rank breakdown', () => {
  const st = P.computePayoffStats({
    legs: [
      { action: 'BUY', type: 'CE', strike: 100, qty: 1, entryPrice: 10 },
      { action: 'SELL', type: 'CE', strike: 200, qty: 1, entryPrice: 10 },
    ],
    lotSize: 1,
    spot: 90,
    years: 1,
    vol: 0.5,
  })
  assert.deepEqual(st.breakevens, [100])
  assert.ok(Math.abs(st.pop - 37.0) < 0.5, 'POP ' + st.pop)
  assert.equal(
    P.oiContext(
      [
        { strike: 90, callOi: 100, putOi: null },
        { strike: 110, callOi: 100, putOi: null },
      ],
      100
    ).pcr,
    null
  )
  const bad = P.computePayoffStats({
    legs: [{ action: 'BUY', type: 'CE', strike: NaN, qty: 1, entryPrice: 10 }],
    lotSize: 65,
    spot: 26000,
    years: 0.1,
    vol: 0.12,
  })
  assert.equal(bad.incomplete, true)
  assert.equal(bad.maxProfitUnlimited, false)
  assert.equal(
    P.estimatePop([26000], 26000, NaN, 0.12, () => 1),
    null
  )
  const r = P.rankCandidates(
    [
      { pop: 80, rewardRisk: 1, netPremium: 100, maxLoss: -1000, beSigma: 1 },
      { pop: 60, rewardRisk: 2, netPremium: 200, maxLoss: -500, beSigma: 2 },
    ],
    'balanced'
  )
  assert.ok(
    r[0].breakdown &&
      Math.abs(Object.values(r[0].breakdown).reduce((a, b) => a + b, 0) - r[0].score) < 1e-6,
    'breakdown sums'
  )
})

test('adjust45 Duck transcription: pcrBand tiers + advisor do-nothing/costs/margin', () => {
  assert.equal(P.pcrBand(null), null)
  assert.equal(P.pcrBand(0.65).tier, 'extreme-low')
  assert.equal(P.pcrBand(0.75).tier, 'low')
  assert.equal(P.pcrBand(1.0).tier, 'ideal')
  assert.equal(P.pcrBand(1.25).tier, 'high')
  assert.equal(P.pcrBand(1.4).tier, 'extreme-high')
  const condor = [
    { action: 'SELL', type: 'PE', strike: 24900, qty: 1, entryPrice: 131 },
    { action: 'BUY', type: 'PE', strike: 24400, qty: 1, entryPrice: 75 },
    { action: 'SELL', type: 'CE', strike: 26900, qty: 1, entryPrice: 217 },
    { action: 'BUY', type: 'CE', strike: 27400, qty: 1, entryPrice: 108 },
  ]
  const adv = P.adjustmentAdvice({
    legs: condor,
    lotSize: 65,
    spot: 26850,
    mtm: -3000,
    dte: 30,
    sigma: 900,
    priceFor: () => ({ price: 60, modeled: true }),
  })
  assert.ok(adv.suggested.doNothing, 'do-nothing always attached')
  assert.ok(Number.isFinite(adv.suggested.doNothing.margin), 'do-nothing margin')
  assert.ok(Number.isFinite(adv.suggested.resultMargin), 'resulting margin')
  assert.ok(
    adv.suggested.estCosts > 65,
    'full costs + qty slippage, not flat proxy: ' + adv.suggested.estCosts
  )
  assert.equal(adv.suggested.modeled, true, 'modelled close/new legs flagged')
})

test('adjust50 rankCandidates maxProfit/minProfit: unlimited first/last', () => {
  const uncapped = { maxProfit: null, maxLoss: null }
  const defined = { maxProfit: 50000, maxLoss: -20000 }
  const small = { maxProfit: 10000, maxLoss: -5000 }
  const byMax = P.rankCandidates([defined, uncapped, small], 'maxProfit')
  assert.equal(byMax[0].candidate, uncapped, 'unlimited max profit first')
  assert.equal(byMax[1].candidate, defined)
  const byMin = P.rankCandidates([defined, uncapped, small], 'minProfit')
  assert.equal(byMin[0].candidate, small, 'highest min profit first')
  assert.equal(byMin[2].candidate, uncapped, 'uncapped min profit last')
})

test('adjust53: anchor prefers validated width; 1x wing BE past wing', () => {
  const price = (k) => P.optionModelPrice('CE', 25728.55, k, 37 / 365, 0.1115)
  const b = P.anchorCallOiBE({
    kind: 'ratio14',
    wall: 27000,
    atm: 25750,
    price,
    preferBuyOffset: 300,
    preferWidth: 500,
  })
  assert.ok(b && Math.abs(b.breakeven - 27000) <= 25, 'BE at wall got ' + (b && b.breakeven))
  assert.ok(b.legs[0][2] > 26050, 'legs shifted out vs fixed +300: ' + JSON.stringify(b.legs))
  const w = P.anchorCallOiBE({
    kind: 'ratio14wing',
    wall: 27000,
    atm: 25750,
    price,
    preferBuyOffset: 300,
    preferWidth: 500,
    wingQty: 1,
    wingDist: 700,
  })
  assert.ok(w && Math.abs(w.breakeven - 27000) <= 25, 'wing1 BE at wall got ' + (w && w.breakeven))
  assert.equal(w.legs[2][3], 1, 'wing qty 1')
  assert.equal(w.legs[2][2] - w.legs[1][2], 700, 'wing dist preserved')
})

test('master-fix: optimizer calendar front-expiry stats + segment tail', () => {
  const priceFor = (leg) => ({
    price: P.optionModelPrice(leg.type, 25600, leg.strike, leg.years, 0.13),
    modeled: true,
  })
  const cal = [
    { action: 'SELL', type: 'CE', strike: 25600, qty: 1, years: 7 / 365 },
    { action: 'BUY', type: 'CE', strike: 25600, qty: 1, years: 45 / 365 },
  ]
  const r = P.evaluateCandidate(cal, {
    spot: 25600,
    lotSize: 65,
    vol: 0.13,
    yearsList: [7 / 365, 45 / 365],
    priceFor,
  })
  assert.ok(
    r && r.mixedExpiry && r.maxProfit > 0 && r.breakevens.length === 2 && r.pop > 20,
    JSON.stringify(r)
  )
  const wing = [
    { action: 'BUY', type: 'CE', strike: 25900, qty: 1 },
    { action: 'SELL', type: 'CE', strike: 26400, qty: 4 },
    { action: 'BUY', type: 'CE', strike: 27600, qty: 3 },
  ]
  assert.equal(
    P.tailRisk(wing, [45 / 365, 45 / 365, 7 / 365]).upsideUnlimited,
    true,
    'weekly wing expires, tail unlimited after'
  )
  assert.equal(P.tailRisk(wing, [45 / 365, 45 / 365, 45 / 365]).upsideUnlimited, false)
})

test('adjust87 audit: BE 1300-1500 band — no breakeven fails ANY active bound', () => {
  // Number(null) === 0 must not let a no-BE candidate pass a max-only band
  // (0 <= 1500). The comment in passesOptimizerFilters already promises
  // "No breakeven fails an active BE band" — pin it for every bound shape.
  const noBe = { nearestBeDist: null, maxProfit: 99999, maxLoss: -1 }
  assert.equal(
    P.passesOptimizerFilters(noBe, { minBeDist: 1300, maxBeDist: 1500 }),
    false,
    'both bounds'
  )
  assert.equal(P.passesOptimizerFilters(noBe, { maxBeDist: 1500 }), false, 'max-only band, no BE')
  assert.equal(P.passesOptimizerFilters(noBe, { minBeDist: 1300 }), false, 'min-only band, no BE')
  assert.equal(
    P.passesOptimizerFilters({ ...noBe, nearestBeDist: undefined }, { maxBeDist: 1500 }),
    false,
    'undefined BE, max-only'
  )
  assert.equal(
    P.passesOptimizerFilters({ ...noBe, nearestBeDist: NaN }, { maxBeDist: 1500 }),
    false,
    'NaN BE, max-only'
  )
  assert.equal(
    P.passesOptimizerFilters({ ...noBe, nearestBeDist: '' }, { maxBeDist: 1500 }),
    false,
    'empty BE is not 0 pts'
  )
  // Inverted / nonsense bounds never silently pass everything.
  assert.equal(
    P.passesOptimizerFilters(
      { nearestBeDist: 1400, maxProfit: 1, maxLoss: -1 },
      { minBeDist: 1500, maxBeDist: 1300 }
    ),
    false,
    'inverted band matches nothing'
  )
  assert.equal(
    P.passesOptimizerFilters(
      { nearestBeDist: 1400, maxProfit: 1, maxLoss: -1 },
      { minBeDist: 'abc', maxBeDist: 1500 }
    ),
    true,
    'non-numeric bound = off, max still applies'
  )
  // Nearest, not any: evaluateCandidate reports the NEAREST breakeven.
  const priceFor = (l) => ({ price: 0, modeled: true })
  const ev = P.evaluateCandidate(
    [
      { action: 'SELL', type: 'PE', strike: 24200, qty: 1 },
      { action: 'SELL', type: 'CE', strike: 27000, qty: 1 },
    ],
    { spot: 25600, lotSize: 65, vol: 0.13, yearsList: 45 / 365, priceFor }
  )
  assert.ok(
    ev && Math.abs(ev.nearestBeDist - 1400) < 1,
    'nearest BE is the -1400 put side, not the +1400 call side tie / far side: ' +
      (ev && ev.nearestBeDist)
  )
})

test('optimizer BE band: debit lottery + unlimited tail rejected when required', () => {
  const f = {
    minBeDist: 1300,
    maxBeDist: 1500,
    minMaxProfit: 15000,
    requireCredit: true,
    definedOnly: true,
  }
  assert.equal(
    P.passesOptimizerFilters(
      { nearestBeDist: 1400, maxProfit: 82190, maxLoss: -5560, netPremium: -5560 },
      f
    ),
    false,
    'debit tent fails credit'
  )
  assert.equal(
    P.passesOptimizerFilters(
      {
        nearestBeDist: 1400,
        maxProfit: 20000,
        maxLoss: null,
        netPremium: 5000,
        upsideUnlimited: true,
      },
      f
    ),
    false,
    'unlimited fails defined-only'
  )
  assert.equal(
    P.passesOptimizerFilters(
      { nearestBeDist: 1311, maxProfit: 24877, maxLoss: -40123, netPremium: 5377 },
      f
    ),
    true,
    'defined credit D passes'
  )
})

test('adjust92: classify 1:4+weekly hedge ratio not calendar; defined BUY1/SELL4/BUY3 ratio not vertical', () => {
  const L = (action, strike, qty, expiry, entryPrice = 100) => ({
    action,
    type: 'CE',
    strike,
    qty,
    expiry,
    entryPrice,
  })
  assert.equal(
    P.classifyStructure([
      L('BUY', 25800, 1, '25-Jan-2027'),
      L('SELL', 26750, 4, '25-Jan-2027'),
      L('BUY', 27050, 3, '29-Dec-2026'),
    ]),
    'ratio'
  )
  assert.equal(
    P.classifyStructure([L('BUY', 25800, 1), L('SELL', 26750, 4), L('BUY', 27600, 3)]),
    'ratio'
  )
  assert.equal(
    P.classifyStructure([L('SELL', 26000, 1, '15-Dec-2026'), L('BUY', 26000, 1, '25-Jan-2027')]),
    'calendar',
    'true calendar stays calendar'
  )
  const hedged = P.adjustmentAdvice({
    legs: [
      L('BUY', 25800, 1, '25-Jan-2027', 514),
      L('SELL', 26750, 4, '25-Jan-2027', 138),
      L('BUY', 27050, 3, '29-Dec-2026', 4),
    ],
    lotSize: 65,
    spot: 25728,
    mtm: 0,
    dte: 29,
    sigma: 900,
    nextExpiry: '05-Jan-2027',
    priceFor: () => ({ price: 10, modeled: true }),
  })
  assert.equal(hedged.family, 'ratio')
  assert.equal(hedged.suggested.mode, 'roll-hedge')
  assert.ok(
    hedged.suggested.closeLegs.every((l) => l.expiry === '29-Dec-2026'),
    'closes only front hedge, never main short'
  )
  assert.ok(
    !/close the main short(?! for this)/.test(
      hedged.suggested.description.replace('do not close the main short for this', '')
    )
  )
  const defined = P.adjustmentAdvice({
    legs: [
      L('BUY', 25800, 1, undefined, 514),
      L('SELL', 26750, 4, undefined, 138),
      L('BUY', 27600, 3, undefined, 20),
    ],
    lotSize: 65,
    spot: 25728,
    mtm: 0,
    dte: 29,
    sigma: 900,
    priceFor: () => ({ price: 10, modeled: true }),
  })
  assert.equal(defined.family, 'ratio')
  assert.equal(defined.suggested.legs.length, 0, 'defined wing: no extra hedge inside wing')
  // insufficient hedge tops up only uncovered qty
  const top = P.adjustmentAdvice({
    legs: [
      L('BUY', 25800, 1, '25-Jan-2027', 514),
      L('SELL', 26750, 4, '25-Jan-2027', 138),
      L('BUY', 27050, 1, '29-Dec-2026', 4),
    ],
    lotSize: 65,
    spot: 25728,
    mtm: 0,
    dte: 29,
    sigma: 900,
    priceFor: () => ({ price: 10, modeled: true }),
  })
  assert.equal(top.suggested.legs[0].qty, 2, 'top-up 3-1=2')
  // roll candidates: defined wing gets no add-wing; hedged main still naked for wing candidate
  const defRolls = P.buildRollCandidates(
    [L('BUY', 25800, 1), L('SELL', 26750, 4), L('BUY', 27600, 3)],
    { currentExpiry: '25-Jan-2027' }
  )
  assert.ok(!defRolls.some((r) => r.id === 'add-wing'), 'defined: no extra wing candidate')
})

test('adjust93 H1/M7: quoteBounds PE discounted, isStale 0, chain market hours', () => {
  const b = P.quoteBounds('PE', 24000, 26000, 1)
  assert.ok(
    Math.abs(b.lower - (26000 * Math.exp(-0.065) - 24000)) < 1e-9,
    'PE lower is discounted intrinsic, not 2000'
  )
  assert.ok(Math.abs(b.upper - 26000 * Math.exp(-0.065)) < 1e-9, 'PE upper is discounted strike')
  assert.equal(P.quoteBounds('PE', 24000, 26000, NaN), null, 'invalid years unknown tenor')
  assert.equal(
    P.isStaleQuote('PE', 24000, 26000, 1, 1500),
    false,
    'valid PE below undiscounted intrinsic'
  )
  assert.equal(P.isStaleQuote('CE', 24000, 26000, 0.1, 0), false, '0 legit for worthless OTM')
  assert.equal(P.isStaleQuote('PE', 24000, 26000, 0.1, 0), true, '0 stale below discounted floor')
  // Market hours: fresh stamps outside Mon-Fri 09:15-15:30 IST are not live (adjust96: no 15:35 grace).
  assert.equal(
    P.chainAgeLabel('18-Dec-2026 02:50:00', new Date('2026-12-17T21:20:00Z')).stale,
    true,
    '03:00 IST not live'
  )
  assert.equal(
    P.chainAgeLabel('19-Dec-2026 10:50:00', new Date('2026-12-19T05:25:00Z')).stale,
    true,
    'Saturday not live'
  )
  assert.equal(
    P.chainAgeLabel('18-Dec-2026 09:00:00', new Date('2026-12-18T03:40:00Z')).stale,
    true,
    'pre-open not live'
  )
  assert.equal(
    P.chainAgeLabel('18-Dec-2026 10:50:00', new Date('2026-12-18T05:25:00Z')).stale,
    false,
    'in-hours fresh is live'
  )
})

test('adjust93 M1/L2/L3/M6: margin heavier side, classify shapes, costs validate, provenance', () => {
  const single = P.estimateMargin(
    [{ action: 'SELL', type: 'CE', strike: 26000, qty: 1, entryPrice: 100 }],
    25500,
    65
  )
  const strangle = P.estimateMargin(
    [
      { action: 'SELL', type: 'CE', strike: 26000, qty: 1, entryPrice: 100 },
      { action: 'SELL', type: 'PE', strike: 25000, qty: 1, entryPrice: 100 },
    ],
    25500,
    65
  )
  assert.equal(
    strangle.spnMargin,
    single.spnMargin - 100 * 65,
    'strangle SPAN = heavier side minus both credits, not 2x'
  )
  const L = (action, type, strike, qty = 1) => ({ action, type, strike, qty })
  assert.notEqual(
    P.classifyStructure([L('BUY', 'CE', 25000, 2), L('SELL', 'CE', 26000, 2)]),
    'butterfly',
    '2x2 two-strike is not a fly'
  )
  assert.equal(
    P.classifyStructure([L('BUY', 'CE', 25000), L('SELL', 'CE', 26000, 2), L('BUY', 'CE', 26800)]),
    'butterfly',
    'broken-wing 1-2-1 is a fly'
  )
  assert.notEqual(
    P.classifyStructure([
      L('SELL', 'PE', 26000),
      L('BUY', 'PE', 26500),
      L('SELL', 'CE', 25500),
      L('BUY', 'CE', 25000),
    ]),
    'condor',
    'inverted wings not condor'
  )
  assert.notEqual(
    P.classifyStructure([
      L('SELL', 'PE', 24900),
      L('BUY', 'PE', 24400),
      L('SELL', 'CE', 26900, 4),
      L('BUY', 'CE', 27400),
    ]),
    'condor',
    'ratio-qty side not condor'
  )
  assert.equal(
    P.classifyStructure([
      L('SELL', 'PE', 26000),
      L('BUY', 'PE', 25500),
      L('SELL', 'CE', 26000),
      L('BUY', 'CE', 26500),
    ]),
    'butterfly',
    'iron fly'
  )
  assert.throws(
    () =>
      P.computeStrategyCosts(
        [{ action: 'SELL', type: 'CE', strike: 26000, qty: 1, entryPrice: -5 }],
        65
      ),
    /premium/
  )
  assert.throws(
    () => P.computeStrategyCosts([{ action: 'SELL', type: 'CE', strike: 26000, qty: 1 }], 65),
    /premium/,
    'missing entryPrice not costed as 0'
  )
  assert.throws(
    () =>
      P.computeStrategyCosts(
        [{ action: 'SELL', type: 'CE', strike: 26000, qty: 0, entryPrice: 5 }],
        65
      ),
    /qty/
  )
  assert.throws(
    () =>
      P.computeStrategyCosts(
        [{ action: 'SELL', type: 'CE', strike: 26000, qty: 1, entryPrice: 5 }],
        0
      ),
    /lotSize/
  )
  assert.throws(
    () =>
      P.computeStrategyCosts(
        [{ action: 'SELL', type: 'CE', strike: 26000, qty: 1, entryPrice: 5 }],
        65,
        [5, 6]
      ),
    /premiums/
  )
  assert.throws(
    () =>
      P.computeStrategyCosts(
        [{ action: 'SELL', type: 'CE', strike: 26000, qty: 1, entryPrice: 5 }],
        65,
        null,
        { asOf: 'garbage' }
      ),
    /asOf/
  )
  assert.match(
    P.powerBiCsv([{ strategy: 'X', pnl: 100 }], true),
    /unknown — not recorded/,
    'no fabricated validated provenance'
  )
  assert.equal(
    P.dashboardAggregate(
      [
        { strategy: 'X', pnl: null },
        { strategy: 'X', pnl: 50 },
      ],
      {}
    ).trades,
    1,
    'null pnl is not a 0 trade'
  )
})

test('adjust93 L1: optimizer original on odd range, grouping by expiry', () => {
  const ratio = [
    { action: 'BUY', type: 'CE', strike: 25900, qty: 1 },
    { action: 'SELL', type: 'CE', strike: 26400, qty: 4 },
  ]
  assert.ok(
    P.optimizerCandidates(ratio, { range: 750 }).candidates.some((c) => c.isOriginal),
    'original present at ±750'
  )
  assert.ok(
    P.optimizerCandidates(ratio, { range: 750, maxCandidates: 3 }).candidates.some(
      (c) => c.isOriginal
    ),
    'cap cannot crowd out original'
  )
  const cal = [
    { action: 'SELL', type: 'CE', strike: 26000, qty: 1, expiry: '2026-12-29' },
    { action: 'BUY', type: 'CE', strike: 26000, qty: 1, expiry: '2027-01-25' },
  ]
  const gen = P.optimizerCandidates(cal, { range: 100 })
  assert.match(gen.grid, /2 groups/, 'front/back same strike are separate groups')
  assert.ok(
    gen.candidates.some((c) => c.legs[0].strike !== c.legs[1].strike),
    'calendar legs move independently'
  )
})

test('adjust93: adjustment suggested expiry, per-hedge roll, front-expiry basis', () => {
  const priceFor = () => ({ price: 10, modeled: true })
  const hedged = P.adjustmentAdvice({
    legs: [
      { action: 'BUY', type: 'CE', strike: 25800, qty: 1, entryPrice: 400, expiry: '2027-01-25' },
      { action: 'SELL', type: 'CE', strike: 26750, qty: 4, entryPrice: 120, expiry: '2027-01-25' },
      { action: 'BUY', type: 'CE', strike: 27050, qty: 2, entryPrice: 5, expiry: '2026-12-29' },
      { action: 'BUY', type: 'CE', strike: 27250, qty: 1, entryPrice: 3, expiry: '2026-12-29' },
    ],
    lotSize: 65,
    spot: 26000,
    mtm: 0,
    dte: 2,
    sigma: 500,
    ivPct: 13,
    nextExpiry: '2027-01-05',
    priceFor,
  })
  assert.equal(hedged.suggested.mode, 'roll-hedge')
  assert.deepEqual(
    hedged.suggested.legs.map((l) => [l.strike, l.qty, l.expiry]),
    [
      [27050, 2, '2027-01-05'],
      [27250, 1, '2027-01-05'],
    ],
    'each hedge leg rolls at its own strike/qty'
  )
  assert.equal(hedged.suggested.statsBasis, 'front-expiry, far legs ~model')
  const naked = P.adjustmentAdvice({
    legs: [
      { action: 'BUY', type: 'CE', strike: 25800, qty: 1, entryPrice: 400, expiry: '2027-01-25' },
      { action: 'SELL', type: 'CE', strike: 26750, qty: 4, entryPrice: 120, expiry: '2027-01-25' },
    ],
    lotSize: 65,
    spot: 26000,
    mtm: 0,
    dte: 29,
    sigma: 500,
    ivPct: 13,
    priceFor,
  })
  assert.ok(
    naked.suggested.legs.length && naked.suggested.legs.every((l) => l.expiry === '2027-01-25'),
    'suggested main wing carries main expiry, not front/default'
  )
})

test('adjust93: roll-out preserves hedge gap, mixed-expiry eval, slippage costs', () => {
  const legs = [
    { action: 'BUY', type: 'CE', strike: 25800, qty: 1, entryPrice: 400, expiry: '2027-01-25' },
    { action: 'SELL', type: 'CE', strike: 26750, qty: 4, entryPrice: 120, expiry: '2027-01-25' },
    { action: 'BUY', type: 'CE', strike: 27050, qty: 3, entryPrice: 5, expiry: '2026-12-29' },
  ]
  const rolls = P.buildRollCandidates(legs, {
    nextExpiry: '2027-02-23',
    currentExpiry: '2027-01-25',
    daysAdded: 29,
    atm: 26000,
  })
  const out = rolls.find((r) => r.id === 'roll-out')
  assert.deepEqual(
    out.resultLegs.map((l) => l.expiry),
    ['2027-02-23', '2027-02-23', '2027-01-27'],
    'hedge keeps its gap before the new main expiry'
  )
  const priceFor = (l) => ({ price: l.action === 'SELL' ? 100 : 120, modeled: true })
  const hold = rolls.find((r) => r.id === 'hold')
  const evHold = P.evaluateRollCandidate(hold, {
    spot: 26000,
    lotSize: 65,
    vol: 0.13,
    priceFor,
    yearsFor: (l) => (l.expiry === '2026-12-29' ? 2 / 365 : 29 / 365),
  })
  assert.equal(evHold.statsBasis, 'front-expiry, far legs ~model')
  const close = rolls.find((r) => r.id === 'close')
  const evSlip = P.evaluateRollCandidate(close, {
    spot: 26000,
    lotSize: 65,
    vol: 0.13,
    priceFor,
    yearsFor: () => 29 / 365,
  })
  const evNoSlip = P.evaluateRollCandidate(close, {
    spot: 26000,
    lotSize: 65,
    vol: 0.13,
    priceFor,
    yearsFor: () => 29 / 365,
    slippage: 0,
  })
  assert.ok(evSlip.estCosts > evNoSlip.estCosts, 'default 0.5pt slippage in roll costs')
  assert.ok(
    Math.abs(evSlip.estCosts - evNoSlip.estCosts - 8 * 65 * 0.5) < 1e-6,
    'qty-weighted slippage'
  )
})

test('adjust98 optimizer leg finder: diagnostics, provenance, costs, cash, payoff preview', () => {
  const legs = [
    { action: 'BUY', type: 'CE', strike: 25900, qty: 1 },
    { action: 'SELL', type: 'CE', strike: 26400, qty: 4 },
    { action: 'BUY', type: 'CE', strike: 26900, qty: 3 },
  ]
  const prices = [266.39, 157.76, 24.26]
  const sources = [
    { modeled: false, source: 'last-close' },
    { modeled: false, executable: true, spread: 2.5 },
    { modeled: true, source: 'model' },
  ]
  const ev = P.evaluateCandidate(legs, {
    spot: 25280,
    lotSize: 65,
    vol: 0.144,
    yearsList: [38 / 365, 38 / 365, 38 / 365],
    priceFor: (l) => {
      const i = legs.findIndex((x) => x.strike === l.strike)
      return { price: prices[i], ...sources[i] }
    },
  })
  assert.equal(ev.sourceCounts.lastClose, 1, 'last-close not lumped as live')
  assert.equal(ev.sourceCounts.executable, 1)
  assert.equal(ev.sourceCounts.model, 1)
  assert.equal(ev.sourceCounts.live, 0, 'no live claim on last-close/executable/model mix')
  assert.equal(ev.maxSpread, 2.5)
  assert.equal(ev.defined, true)
  assert.ok(ev.entryCosts > 0, 'entry costs estimated')
  assert.ok(
    Math.abs(ev.maxProfitAfterEntryCosts - (ev.maxProfit - ev.entryCosts)) < 1e-9,
    'maxP after entry costs'
  )
  assert.ok(Math.abs(ev.netPremiumAfterEntryCosts - (ev.netPremium - ev.entryCosts)) < 1e-9)
  assert.equal(ev.peakCash7Sets, ev.margin * 7, 'peak 7 concurrent sets')
  assert.equal(ev.avgCash6Sets, ev.margin * 6)
  assert.ok(
    ev.payoffPreview.length >= 5 && ev.payoffPreview.every((pt) => Number.isFinite(pt.pnl)),
    'payoff preview points'
  )
  assert.ok(
    ev.payoffPreview.some((pt) => Math.abs(pt.spot - 25280) <= 1),
    'preview includes spot'
  )

  const f = {
    minBeDist: 1300,
    maxBeDist: 1500,
    minMaxProfit: 15000,
    requireCredit: true,
    definedOnly: true,
  }
  const near = { nearestBeDist: 1250, maxProfit: 20000, maxLoss: -30000, netPremium: 5000 }
  const far = {
    nearestBeDist: 900,
    maxProfit: 5000,
    maxLoss: null,
    netPremium: -1000,
    upsideUnlimited: true,
  }
  const pass = { nearestBeDist: 1400, maxProfit: 20000, maxLoss: -30000, netPremium: 5000 }
  const diag = P.optimizerDiagnostics([far, near, pass], f, { limit: 5 })
  assert.equal(diag.total, 3)
  assert.equal(diag.pass, 1)
  assert.equal(diag.failCounts.beTooNear, 2)
  assert.equal(diag.failCounts.maxProfit, 1)
  assert.equal(diag.failCounts.credit, 1)
  assert.equal(diag.failCounts.defined, 1)
  assert.equal(diag.nearest[0].candidate, near, 'closest miss first')
  assert.match(diag.nearest[0].reasons.join(';'), /too near/)
  assert.ok(diag.nearest[1].reasons.length >= 3, 'multiple reasons named')
})

test('adjust101 scenario heatmap spot x IV x days', () => {
  const legs = [
    { action: 'BUY', type: 'CE', strike: 25500, qty: 1, entryPrice: 300 },
    { action: 'SELL', type: 'CE', strike: 26000, qty: 1, entryPrice: 120 },
  ]
  const h = P.scenarioHeatmap101(legs, 25280, 65, 0.13, [38 / 365.25, 38 / 365.25])
  assert.equal(h.slices.length, 3)
  assert.equal(h.slices[0].rows.length, 5)
  assert.equal(h.slices[0].rows[0].cells.length, 3)
  assert.ok(
    h.slices.every((s) => s.rows.every((r) => r.cells.every((c) => Number.isFinite(c.pnl))))
  )
  assert.match(h.basis, /model/)
})
test('adjust101 vol context labels and unavailable term/skew', () => {
  const series = Array.from({ length: 80 }, (_, i) => ({ spot: 25000 + i * 10 }))
  const v = P.volContext101({
    iv: 0.14,
    ivHistory: Array.from({ length: 50 }, (_, i) => 0.1 + i * 0.001),
    series,
    spot: 25280,
    years: 38 / 365,
    ivSource: 'chain last close',
  })
  assert.ok(
    v.ivRank > 0 &&
      v.ivPercentile > 0 &&
      v.hv20 !== null &&
      v.vrp !== null &&
      v.expectedMove.move > 0
  )
  assert.equal(v.term, null)
  assert.match(v.labels.term, /unavailable/)
})
test('adjust101 GEX profile, flip scan, coverage guard', () => {
  const rows = Array.from({ length: 21 }, (_, i) => ({
    strike: 24000 + i * 100,
    callOi: i > 10 ? 2000 : 200,
    putOi: i < 10 ? 2000 : 200,
    callIv: 13,
    putIv: 13,
  }))
  const g = P.gexProfile101(rows, 25000, 0.1, 65)
  assert.equal(g.available, true)
  assert.ok(Number.isFinite(g.totalGex))
  assert.equal(g.callWall.strike, 25100)
  assert.match(g.basis, /assumed/)
  assert.equal(
    P.gexProfile101(
      rows.map((r) => ({ ...r, callIv: 0, putIv: 0 })),
      25000,
      0.1,
      65
    ).available,
    false
  )
  assert.equal(P.gexProfile101(rows, 25000, 0, 65).available, false)
})
test('adjust101 robustness split DSR PBO warning', () => {
  const trades = Array.from({ length: 40 }, (_, i) => ({
    entryDate:
      '2025-' +
      String(1 + Math.floor(i / 28)).padStart(2, '0') +
      '-' +
      String(1 + (i % 28)).padStart(2, '0'),
    pnl: i < 28 ? 1000 + (i % 5) * 100 : -800,
  }))
  const r = P.robustness101(trades, { trials: 500 })
  assert.equal(r.available, true)
  assert.equal(r.train.n, 28)
  assert.equal(r.validation.n, 12)
  assert.ok(r.dsrApproxPct >= 0 && r.dsrApproxPct <= 100)
  assert.match(r.pboWarning, /HIGH|MEDIUM|No strong/)
})
test('adjust101 margin skip log overlapping capital', () => {
  const trades = [
    { entryDate: '2026-01-01', exitDate: '2026-02-15', strategy: 'A', margin: 600000 },
    { entryDate: '2026-01-08', exitDate: '2026-02-22', strategy: 'B', margin: 600000 },
    { entryDate: '2026-03-01', exitDate: '2026-04-15', strategy: 'C', margin: 600000 },
  ]
  const m = P.marginSkip101(trades, 1000000)
  assert.equal(m.taken, 2)
  assert.equal(m.skipCount, 1)
  assert.equal(m.skipped[0].strategy, 'B')
})
test('adjust101 share JSON validate refuses secrets', () => {
  const s = P.shareRun101({
    strategyName: 'Test',
    expiry: '02-Feb-2027',
    spot: 25280,
    legs: [{ action: 'BUY', type: 'CE', strike: 25500, qty: 1, entryPrice: 300 }],
  })
  assert.equal(P.validateShare101(s).ok, true)
  assert.equal(P.validateShare101({ ...s, apiKey: 'x' }).ok, false)
  assert.equal(P.validateShare101({ schema: 'x' }).ok, false)
})

test('adjust103 contract calendar versioned lot/expiry eras provisional holidays', () => {
  assert.equal(P.CONTRACT_CALENDAR103.holidaysProvisional, true)
  assert.equal(P.contractFor103('2025-12-30').lot, 75)
  assert.equal(P.contractFor103('2026-02-02').lot, 65)
  assert.equal(P.contractFor103('2026-02-02').expiryWeekdayLabel, 'Tuesday')
  assert.equal(P.isTradingDay103('2026-12-26'), false) // Saturday
  assert.equal(P.shiftToTradingDay103('2026-12-27'), '2026-12-25')
  assert.match(P.MODEL_ASSUMPTIONS103, /q=0/)
})
test('adjust103 quote envelope bid/ask spread executable, no silent LTP', () => {
  const q = P.quoteEnvelope103(
    { lastPrice: 100, buyPrice1: 98, sellPrice1: 102, totalTradedVolume: 5 },
    { source: 'NSE', chainTimestamp: 't' }
  )
  assert.equal(q.spread, 4)
  assert.equal(q.executable, true)
  assert.equal(q.chainTimestamp, 't')
  assert.equal(P.quoteEnvelope103({ lastPrice: 0 }, { source: 'NSE' }).ltp, null)
  assert.equal(P.quoteEnvelope103({ lastPrice: 100 }, { modeled: true }).executable, false)
})
test('adjust103 parity check flags misaligned CE/PE', () => {
  const S = 25000,
    T = 0.1,
    K = 25000,
    disc = Math.exp(-0.065 * T)
  const fairCe = 300,
    fairPe = fairCe - (S - K * disc)
  const ok = P.parityCheck103([{ strike: K, callLtp: fairCe, putLtp: fairPe }], S, T)
  assert.equal(ok.flagged.length, 0)
  const bad = P.parityCheck103([{ strike: K, callLtp: fairCe + 500, putLtp: fairPe }], S, T)
  assert.equal(bad.flagged.length, 1)
})
test('adjust103 golden BS table + seeded property invariants', () => {
  // golden point values (r=6.5%)
  assert.ok(Math.abs(P.optionModelPrice('CE', 25000, 25000, 0.1, 0.14) - 525.8) < 1.5)
  assert.ok(Math.abs(P.optionModelPrice('PE', 25000, 25000, 0.1, 0.14) - 363.83) < 1.5)
  let seed = 103
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0
    return seed / 4294967296
  }
  for (let i = 0; i < 300; i++) {
    const S = 20000 + rnd() * 10000,
      K = S * (0.85 + rnd() * 0.3),
      T = 0.01 + rnd() * 0.4,
      iv = 0.08 + rnd() * 0.25
    const ce = P.optionModelPrice('CE', S, K, T, iv),
      pe = P.optionModelPrice('PE', S, K, T, iv)
    assert.ok(ce >= 0 && pe >= 0)
    assert.ok(Math.abs(ce - pe - (S - K * Math.exp(-0.065 * T))) < 0.5, 'parity')
    const g = P.optionGreeks('CE', S, K, T, iv)
    assert.ok(g.delta >= 0 && g.delta <= 1 && g.gamma >= 0 && g.vega >= 0)
    const legs = [
      { action: 'BUY', type: 'CE', strike: Math.round(K / 50) * 50, qty: 1, entryPrice: ce },
    ]
    const p1 = P.payoffAt(legs, S, 65),
      p2 = P.payoffAt([{ ...legs[0], qty: 2 }], S, 65)
    assert.ok(Math.abs(p2 - 2 * p1) < 0.01, 'qty linearity')
    const ivBack = P.impliedVolatility('CE', S, K, T, ce)
    if (ivBack && Math.abs(K / S - 1) < 0.05 && ce > 1)
      assert.ok(Math.abs(ivBack - iv) < 0.02, 'IV round-trip')
  }
})
test('adjust103 charges label breakdown', () => {
  assert.match(
    P.chargesLabel103({
      totals: { brokerage: 20, stt: 100, exchange: 10, sebi: 1, stampDuty: 2, gst: 6, total: 139 },
    }),
    /STT ₹100/
  )
})

test('adjust105 chainFreshness105: server meta used, downgrade-only, fallback on bad meta', () => {
  const ts = '18-Dec-2026 15:20:14' // Friday 15:20 IST
  const meta = {
    schema: 'nifty-chain-meta-v1',
    chainTimestamp: ts,
    servedAt: '2026-12-18T09:55:00Z',
    fetchedAt: '2026-12-18T09:54:00Z',
    cache: { hit: true },
    freshness: {
      stale: false,
      live: true,
      state: 'live',
      ageMin: 5,
      marketOpen: true,
      label: 'live chain · ' + ts,
    },
  }
  const chain = { records: { timestamp: ts }, meta }
  const live = P.chainFreshness105(chain, new Date('2026-12-18T09:55:00Z')) // 15:25 IST
  assert.equal(live.stale, false)
  assert.equal(live.live, true)
  assert.equal(live.source, 'server-meta')
  assert.equal(live.cacheHit, true)
  assert.equal(live.fetchedAt, meta.fetchedAt)
  // Cached payload read next day: meta said live, local recompute downgrades.
  const later = P.chainFreshness105(chain, new Date('2026-12-19T14:00:00Z'))
  assert.equal(later.stale, true)
  assert.equal(later.live, false)
  assert.match(later.label, /Friday close/)
  // Server stale verdict is honoured even if local clock would say live.
  const serverStale = P.chainFreshness105(
    {
      records: { timestamp: ts },
      meta: {
        ...meta,
        freshness: {
          ...meta.freshness,
          stale: true,
          live: false,
          state: 'delayed',
          label: 'delayed chain · ' + ts + ' — not live',
        },
      },
    },
    new Date('2026-12-18T09:55:00Z')
  )
  assert.equal(serverStale.stale, true)
  assert.match(serverStale.label, /delayed/)
  // Missing / malformed / mismatched meta -> client fallback, never live-by-meta.
  for (const bad of [
    null,
    {},
    { schema: 'x' },
    { ...meta, chainTimestamp: 'other' },
    { ...meta, servedAt: 'junk' },
    { ...meta, freshness: { stale: 'no', label: 'live' } },
  ]) {
    const f = P.chainFreshness105(
      { records: { timestamp: ts }, meta: bad },
      new Date('2026-12-19T14:00:00Z')
    )
    assert.equal(f.source, 'client-fallback')
    assert.equal(f.stale, true)
  }
})

test('adjust106 Grok pricing defaults verified + validateQuote106', () => {
  assert.deepEqual(
    { ...P.PRICING_DEFAULTS106 },
    {
      basis: 'mid',
      maxLiveAgeMs: 90000,
      maxDelayedAgeMs: 900000,
      wideSpreadPct: 0.08,
      fallback: 'none',
    }
  )
  const now = 1000000
  const ok = P.validateQuote106(
    { bid: 98, ask: 102, ltp: 100, timestampMs: now - 1000, source: 'live' },
    now
  )
  assert.equal(ok.ok, true)
  assert.equal(ok.suggestedPremium, 100)
  assert.equal(ok.useMidBlocked, false)
  // NSE field names
  assert.equal(
    P.validateQuote106(
      { buyPrice1: 98, sellPrice1: 102, lastPrice: 100, source: 'historical' },
      now
    ).suggestedPremium,
    100
  )
  for (const q of [
    { ltp: 100, source: 'live', timestampMs: now }, // missing book: no silent LTP
    { bid: 98, source: 'live', timestampMs: now }, // one-sided
    { bid: 103, ask: 102, source: 'live', timestampMs: now }, // crossed
    { bid: 0, ask: 102, source: 'live', timestampMs: now }, // invalid
    { bid: 98, ask: 102, source: 'live', timestampMs: now - 91000 }, // stale live >90s
    { bid: 98, ask: 102, source: 'delayed', timestampMs: now - 901000 }, // stale delayed >15m
    null,
  ]) {
    const v = P.validateQuote106(q, now)
    assert.equal(v.ok, false)
    assert.equal(v.suggestedPremium, null)
    assert.equal(v.useMidBlocked, true)
  }
  // warnings label, do not block: wide spread, delayed fresh, LTP outside book
  const wide = P.validateQuote106(
    { bid: 90, ask: 110, ltp: 130, source: 'delayed', timestampMs: now - 1000 },
    now
  )
  assert.equal(wide.ok, true)
  assert.equal(wide.suggestedPremium, 100)
  assert.ok(wide.issues.some((i) => i.code === 'WIDE_SPREAD' && i.level === 'warning'))
  assert.ok(wide.issues.some((i) => i.code === 'LTP_OUTSIDE_BOOK'))
  assert.ok(wide.issues.some((i) => i.code === 'DELAYED_SOURCE'))
})

test('adjust110 finder110 any-DTE maxP>=25k BE>=1500 defined wing', () => {
  const r = P.finder110({
    spot: 25280.4,
    vol: 0.152,
    expiries: [
      { expiry: 'a', dte: 45 },
      { expiry: 'b', dte: 30 },
      { expiry: 'c', dte: 36 },
    ],
  })
  assert.ok(r.searched > 500)
  assert.ok(r.candidates.length > 0, 'candidates at 45/30/any')
  for (const c of r.candidates) {
    assert.ok(c.maxProfit >= 25000, 'maxP gate')
    assert.ok(c.beDist >= 1500, 'BE gate')
    assert.ok(c.credit > 0 && c.defined && c.maxLoss < 0)
    assert.equal(c.legs.length, 3)
    assert.ok(
      c.legs[2].strike > c.legs[1].strike && c.legs[1].strike > c.legs[0].strike,
      'wing outside short'
    )
  }
  const r45 = P.finder110({
    spot: 25280.4,
    vol: 0.152,
    targetDte: 45,
    expiries: [
      { expiry: 'a', dte: 45 },
      { expiry: 'b', dte: 30 },
    ],
  })
  assert.ok(r45.candidates.every((c) => Math.abs(c.dte - 45) <= 10))
  const none = P.finder110({
    spot: 25280.4,
    vol: 0.152,
    minProfit: 500000,
    expiries: [{ expiry: 'a', dte: 45 }],
  })
  assert.equal(none.candidates.length, 0)
  assert.ok(none.misses.length > 0)
  const plan = P.finder110Plan(r.candidates[0])
  assert.ok(plan.some((row) => /NO TRADE/.test(row[1])))
  assert.ok(plan.some((row) => /50% of max profit/.test(row[0])))
  assert.ok(plan.some((row) => /100% of max profit/.test(row[0])))
})

test('adjust123: optionModelPrice never fabricates on invalid inputs', () => {
  assert.equal(optionModelPrice('XX', 95, 100, 0, 0.2), null)
  assert.equal(optionModelPrice('PE', -5, 100, 0, 0.2), null)
  assert.equal(optionModelPrice('CE', 105, 0, 0, 0.2), null)
  assert.equal(optionModelPrice('CE', 105, 100, NaN, 0.2), null)
  assert.equal(optionModelPrice('CE', 105, 100, 0, 0.2), 5)
})

test('adjust123: invalid calendar date and prototype pollution guard', () => {
  const P2 = require('./payoff-math.js')
  if (P2.parseDateToIso) {
    assert.equal(P2.parseDateToIso('2026-02-31'), '')
    assert.equal(P2.parseDateToIso('31-Feb-2026'), '')
  }
  if (P2.aggregateRisk) {
    P2.aggregateRisk(
      [{ action: 'BUY', type: 'CE', strike: 26000, qty: 1, entryPrice: 10, expiry: '__proto__' }],
      25000,
      0.12,
      30 / 365,
      65
    )
    assert.equal({}.delta, undefined)
  }
})
