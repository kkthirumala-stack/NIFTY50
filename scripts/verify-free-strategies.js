'use strict'
const { freeRecommend } = require('../src/services/ai')
const pricing = require('../src/services/pricing')

const VIEWS = ['bullish', 'bearish', 'neutral', 'volatile', 'trending-up', 'trending-down']
const RISKS = ['low', 'medium', 'high']
const IVS = [10, 14, 22]

let failures = 0
function fail(msg) {
  failures++
  console.log('FAIL: ' + msg)
}

for (const view of VIEWS) {
  for (const risk of RISKS) {
    for (const iv of IVS) {
      const spot = 24737
      let r
      try {
        r = freeRecommend({ view, capital: 50000, risk, iv, spot, lotSize: 75, dte: 7 })
      } catch (e) {
        fail(`${view}/${risk}/iv${iv} threw: ${e.message}`)
        continue
      }
      // 1. legs structure
      if (!Array.isArray(r.legs) || r.legs.length === 0) {
        fail(`${view}/${risk}/iv${iv} no legs`)
        continue
      }
      for (const l of r.legs) {
        if (!['BUY', 'SELL'].includes(l.action))
          fail(`${view}/${risk}/iv${iv} bad action ${l.action}`)
        if (!['CE', 'PE'].includes(l.type)) fail(`${view}/${risk}/iv${iv} bad type ${l.type}`)
        if (!Number.isInteger(l.strike) || l.strike <= 0 || l.strike % 50 !== 0)
          fail(`${view}/${risk}/iv${iv} strike off-grid: ${l.strike}`)
        if (!Number.isInteger(l.qty) || l.qty <= 0)
          fail(`${view}/${risk}/iv${iv} qty bad: ${l.qty}`)
        if (!Number.isFinite(l.entryPrice) || l.entryPrice < 0)
          fail(`${view}/${risk}/iv${iv} entryPrice bad: ${l.entryPrice}`)
      }
      // 2. validateStrategy
      const vs = pricing.validateStrategy(r.legs, spot, 75)
      if (!vs.valid) fail(`${view}/${risk}/iv${iv} invalid strategy: ${vs.errors.join('; ')}`)
      // 3. payoff stats
      const stats = pricing.computePayoffStats({
        legs: r.legs,
        spot,
        years: 7 / 365,
        vol: iv / 100,
        lotSize: 75,
      })
      if (r.maxRisk == null || !Number.isFinite(r.maxRisk))
        fail(`${view}/${risk}/iv${iv} maxRisk null`)
      if (r.maxProfit == null && stats.maxProfit !== null)
        fail(`${view}/${risk}/iv${iv} maxProfit null but stats has value`)
      if (r.maxProfit !== null && stats.maxProfit === null)
        fail(`${view}/${risk}/iv${iv} maxProfit set but stats null`)
      // 4. breakevens finite
      for (const b of r.breakevens || [])
        if (!Number.isFinite(b)) fail(`${view}/${risk}/iv${iv} breakeven not finite: ${b}`)
      // 5. cost totals finite
      if (!Number.isFinite(r.totalCosts)) fail(`${view}/${risk}/iv${iv} totalCosts not finite`)
    }
  }
}
console.log(failures === 0 ? 'ALL STRUCTURAL CHECKS PASSED' : `${failures} FAILURES`)
process.exit(failures ? 1 : 0)
