'use strict'
// The optimizer's maths against answers worked out another way.
const test = require('node:test')
const assert = require('node:assert/strict')
const T = require('./trade-optimizer.js')
const P = require('./payoff-math.js')

const near = (a, b, by, what) => assert.ok(Math.abs(a - b) <= by, `${what}: ${a} vs ${b}`)
// Daily closes with about 13.5% yearly moves.
function closes() {
  let s = 1
  const rand = () => (s = (s * 16807) % 2147483647) / 2147483647
  const out = [25000]
  for (let i = 0; i < 700; i++) {
    const z = Math.sqrt(-2 * Math.log(rand())) * Math.cos(2 * Math.PI * rand())
    out.push(out[i] * Math.exp(0.0085 * z))
  }
  return out
}

test('position: breakeven pays nothing, best and largest loss match a fine grid', () => {
  for (const strikes of [
    [25400, 26000],
    [25400, 26000, 27000],
  ]) {
    const prices = [520, 260, 60].slice(0, strikes.length)
    const c = T.position({ spot: 25300, strikes, prices, n: 4, lot: 65 })
    const qty = [1, -4, 3]
    const pay = (x) =>
      strikes.reduce((a, k, i) => a + qty[i] * (Math.max(0, x - k) - prices[i]) * 65, 0)
    near(pay(c.even), 0, 1e-6, 'breakeven')
    let best = -Infinity
    let worst = Infinity
    for (let x = 20000; x < 32000; x++) {
      best = Math.max(best, pay(x))
      worst = Math.min(worst, pay(x))
    }
    near(c.best, best, 1e-6, 'best case')
    if (strikes.length === 3) near(-c.maxLoss, worst, 1e-6, 'largest loss')
    else assert.equal(c.maxLoss, null, 'no limit')
  }
})

test('prices and implied volatility agree with the page', () => {
  for (const k of [24000, 25300, 27000]) {
    const p = T.call(25300, k, 0.13, 0.14)
    near(p, P.optionModelPrice('CE', 25300, k, 0.13, 0.14), 0.01, 'call ' + k)
    near(T.impliedVol(25300, k, 0.13, p), 0.14, 1e-3, 'implied volatility ' + k)
  }
})

test('simulated markets have no edge: fair prices lose about the charges', () => {
  const spot = 25000
  const days = 45
  const vol = 0.13
  const market = T.markets({ closes: closes(), spot, days, vol, count: 20000 })
  let end = 0
  for (let i = 0; i < market.count; i++) end += market.path[(i + 1) * market.steps - 1]
  near(end / market.count, spot * Math.exp((0.065 * days) / 365), 30, 'average end')
  near(market.yearly, vol, 1e-9, 'size of moves')
  const strikes = [25300, 25700]
  const prices = strikes.map((k) => T.call(spot, k, days / 365, vol))
  const c = T.position({ spot, strikes, prices, n: 4, lot: 65 })
  const r = T.simulate({ c, prices, vols: [vol, vol], lot: 65, market })
  assert.ok(r.avg < 500 && r.avg > -3000, 'average ' + r.avg)
  assert.ok(r.worst <= r.badTenth && r.badTenth < 0)
  const again = T.simulate({ c, prices, vols: [vol, vol], lot: 65, market })
  assert.deepEqual(again, r, 'same inputs, same answer')
})

test('bought calls above limit the simulated and the overnight loss', () => {
  const spot = 25300
  const days = 45
  const vol = 0.13
  const market = T.markets({ closes: closes(), spot, days })
  const lossOf = (strikes) => {
    const prices = strikes.map((k) => T.call(spot, k, days / 365, vol))
    const vols = strikes.map(() => vol)
    const c = T.position({ spot, strikes, prices, n: 4, lot: 65 })
    return {
      c,
      sim: T.simulate({ c, prices, vols, lot: 65, market }),
      jump: T.shock({ c, prices, vols, lot: 65, spot, days, jump: 0.05 }),
    }
  }
  const open = lossOf([25600, 26000])
  const capped = lossOf([25600, 26000, 27000])
  assert.ok(capped.sim.worst > open.sim.worst && capped.jump > open.jump)
  assert.ok(capped.sim.worst >= -capped.c.maxLoss - 5000, 'never past the limit, charges aside')
})

test('record, year and set sizes', () => {
  const x = [16000, 20000, -45000, 12000, 18000, -20000, 25000, 15000, 9000, 22000]
  const r = T.record(x)
  near(r.avg, 7200, 1e-9, 'average')
  near(r.sharpe, (r.t / Math.sqrt(10)) * Math.sqrt(12), 1e-9, 'Sharpe')
  assert.equal(r.badTenth, -45000)
  const y = T.year(x)
  near(y.middle, 12 * 7200, 15000, 'middle year')
  assert.ok(y.low < y.middle && y.losing > 0 && y.losing < 0.5 && y.fall > 45000)
  // Kelly by brute force.
  const capital = 1e6
  const growth = (f) => x.reduce((s, v) => s + Math.log(1 + (f * v) / capital), 0)
  let best = 0
  for (let f = 0; f < 22; f += 0.01) if (growth(f) > growth(best)) best = f
  near(T.kelly(x, capital), best, 0.02, 'Kelly')
  assert.equal(T.kelly([-5, 1], capital), 0, 'no edge, no bet')
  const s = T.sets({ capital: 3e6, riskPct: 5, margin: 7e5, badLoss: 6e4, x })
  assert.deepEqual([s.by.margin, s.by.loss, s.count, s.limit], [4, 2, 2, 'loss'])
  assert.equal(T.sets({ capital: 0, riskPct: 5, margin: 1, badLoss: 1, x }), null)
})
