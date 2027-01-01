;(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory()
  else root.TradeOptimizer = factory()
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict'
  // Maths behind "Best position now": price a 1-by-n call ratio, judge it on
  // its past expiries, and run it through simulated markets. No page state.
  // The past results come from scripts/research_optimizer.py.

  const RATE = 0.065
  const YEAR = 365

  function cdf(x) {
    const t = 1 / (1 + 0.2316419 * Math.abs(x))
    const d = 0.3989422804014327 * Math.exp((-x * x) / 2)
    const p =
      d *
      t *
      (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))))
    return x >= 0 ? 1 - p : p
  }

  function call(spot, strike, years, vol) {
    if (years <= 0) return Math.max(0, spot - strike)
    const root = vol * Math.sqrt(years)
    const d = (Math.log(spot / strike) + (RATE + (vol * vol) / 2) * years) / root
    return spot * cdf(d) - strike * Math.exp(-RATE * years) * cdf(d - root)
  }

  function impliedVol(spot, strike, years, price) {
    let low = 0.01
    let high = 3
    if (!(price > call(spot, strike, years, low)) || !(price < call(spot, strike, years, high)))
      return null
    for (let i = 0; i < 60; i++) {
      const mid = (low + high) / 2
      if (call(spot, strike, years, mid) > price) high = mid
      else low = mid
    }
    return (low + high) / 2
  }

  // Charges for orders [signed quantity in lots, premium], at the rates in
  // force from April 2026, with the study's slippage.
  function charges(orders, lot) {
    let total = 0
    for (const [qty, premium] of orders) {
      if (!qty || !(premium > 0)) continue
      const units = Math.abs(qty) * lot
      const value = units * premium
      const fees = value * 0.0003553 + value / 1e6
      total += 20 + fees + (20 + fees) * 0.18
      total += Math.min(1, Math.max(0.05, premium / 2)) * units
      total += value * (qty < 0 ? 0.0015 : 0.00003)
    }
    return total
  }

  // Buy 1 at k1, sell n at k2, optionally buy n-1 at k3 to cap the loss.
  // prices: what you would pay or receive now, in strike order.
  function position({ spot, strikes, prices, n, lot }) {
    const [k1, k2, k3] = strikes
    const [p1, p2, p3] = prices
    const capped = k3 != null
    const credit = n * p2 - p1 - (capped ? (n - 1) * p3 : 0)
    const width = k2 - k1
    const even = k2 + (credit + width) / (n - 1)
    return {
      k1,
      k2,
      k3: capped ? k3 : null,
      n,
      credit,
      even,
      gap: even / spot - 1,
      premium: credit * lot,
      best: (credit + width) * lot,
      maxLoss: capped ? ((n - 1) * (k3 - k2) - width - credit) * lot : null,
    }
  }

  const mean = (x) => x.reduce((a, b) => a + b, 0) / x.length

  // A small seeded generator, so the same inputs always give the same answer.
  function random(seed) {
    let a = seed >>> 0
    return () => {
      a = (a + 0x6d2b79f5) | 0
      let t = Math.imul(a ^ (a >>> 15), 1 | a)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
  }

  // x: profit per set, one number per monthly expiry. Annual ratios use 12.
  // No interest is deducted from the average: premium trades tie up margin,
  // which can itself earn interest.
  function record(x) {
    const avg = mean(x)
    const sd = Math.sqrt(x.reduce((s, v) => s + (v - avg) ** 2, 0) / (x.length - 1))
    const down = Math.sqrt(x.reduce((s, v) => s + Math.min(0, v) ** 2, 0) / x.length)
    const sorted = x.slice().sort((a, b) => a - b)
    const tail = sorted.slice(0, Math.max(1, Math.round(x.length / 10)))
    return {
      avg,
      t: sd > 0 ? (avg / sd) * Math.sqrt(x.length) : 0,
      sharpe: sd > 0 ? (avg / sd) * Math.sqrt(12) : 0,
      sortino: down > 0 ? (avg / down) * Math.sqrt(12) : null,
      badTenth: mean(tail),
      worst: sorted[0],
    }
  }

  // Redraw 12 past expiries at random many times: what a year could look like.
  function year(x, draws = 4000, seed = 11) {
    const rand = random(seed)
    const totals = new Float64Array(draws)
    const falls = new Float64Array(draws)
    for (let i = 0; i < draws; i++) {
      let run = 0
      let peak = 0
      let fall = 0
      for (let j = 0; j < 12; j++) {
        run += x[Math.floor(rand() * x.length)]
        peak = Math.max(peak, run)
        fall = Math.max(fall, peak - run)
      }
      totals[i] = run
      falls[i] = fall
    }
    totals.sort()
    falls.sort()
    return {
      losing: totals.filter((v) => v < 0).length / draws,
      low: totals[Math.floor(draws * 0.05)],
      middle: totals[Math.floor(draws / 2)],
      fall: falls[Math.floor(draws * 0.95)],
    }
  }

  // Daily closes of simulated markets: real past NIFTY moves in random order,
  // their average removed so no direction is assumed, and grown at the
  // interest rate. vol rescales them to that yearly size when given.
  function markets({ closes, spot, days, count = 2000, vol, seed = 5 }) {
    const moves = []
    for (let i = 1; i < closes.length; i++) moves.push(Math.log(closes[i] / closes[i - 1]))
    if (moves.length < 100 || !(spot > 0) || !(days > 0)) return null
    const avg = mean(moves)
    const sd = Math.sqrt(moves.reduce((s, m) => s + (m - avg) ** 2, 0) / (moves.length - 1))
    const steps = Math.max(1, Math.round((days * 245) / YEAR))
    const scale = vol > 0 ? (vol * Math.sqrt(days / YEAR)) / (sd * Math.sqrt(steps)) : 1
    const size = sd * scale
    const drift = (RATE * days) / YEAR / steps - (size * size) / 2
    const rand = random(seed)
    const path = new Float64Array(count * steps)
    for (let i = 0; i < count; i++) {
      let s = Math.log(spot)
      for (let j = 0; j < steps; j++) {
        s += (moves[Math.floor(rand() * moves.length)] - avg) * scale + drift
        path[i * steps + j] = Math.exp(s)
      }
    }
    return { path, steps, count, days, yearly: (size * Math.sqrt(steps)) / Math.sqrt(days / YEAR) }
  }

  // Trade position c by the breakeven rule through every simulated market.
  // vols: today's implied volatility of each strike, held as time passes.
  function simulate({ c, prices, vols, lot, market }) {
    const strikes = [c.k1, c.k2].concat(c.k3 ? [c.k3] : [])
    const qty = [1, -c.n].concat(c.k3 ? [c.n - 1] : [])
    const open = charges(
      qty.map((q, i) => [q, prices[i]]),
      lot
    )
    const { path, steps, count, days } = market
    const result = new Float64Array(count)
    let adjusted = 0
    for (let i = 0; i < count; i++) {
      let hit = -1
      for (let j = 0; j < steps - 1; j++)
        if (path[i * steps + j] >= c.even) {
          hit = j
          break
        }
      let held = qty
      let cash = -open
      if (hit >= 0) {
        adjusted++
        const s = path[i * steps + hit]
        const left = (days * (1 - (hit + 1) / steps)) / YEAR
        const back = call(s, c.k2, left, vols[1])
        const orders = [[c.n - 1, back]]
        cash += (c.n - 1) * (prices[1] - back) * lot
        if (c.k3) {
          const wing = call(s, c.k3, left, vols[2])
          orders.push([1 - c.n, wing])
          cash += (c.n - 1) * (wing - prices[2]) * lot
        }
        cash -= charges(orders, lot)
        held = [1, -1, 0]
      }
      const end = path[i * steps + steps - 1]
      const close = []
      for (let k = 0; k < strikes.length; k++) {
        if (!held[k]) continue
        const value = Math.max(0, end - strikes[k])
        cash += held[k] * (value - prices[k]) * lot
        if (value > 0) close.push([-held[k], value])
      }
      result[i] = cash - charges(close, lot)
    }
    const sorted = result.slice().sort()
    return {
      won: result.filter((v) => v > 0).length / count,
      avg: mean(Array.from(result)),
      badTenth: mean(Array.from(sorted.slice(0, Math.max(1, Math.round(count / 10))))),
      oneIn20: sorted[Math.floor(count * 0.05)],
      worst: sorted[0],
      adjusted: adjusted / count,
    }
  }

  // Loss today if NIFTY opens `jump` higher, before anything can be done.
  function shock({ c, prices, vols, lot, spot, days, jump, volJump = 0.03 }) {
    const strikes = [c.k1, c.k2].concat(c.k3 ? [c.k3] : [])
    const qty = [1, -c.n].concat(c.k3 ? [c.n - 1] : [])
    return strikes.reduce(
      (sum, k, i) =>
        sum +
        qty[i] * (call(spot * (1 + jump), k, days / YEAR, vols[i] + volJump) - prices[i]) * lot,
      0
    )
  }

  // Share of capital that grew past results fastest (Kelly), for one set per
  // expiry. Returned as sets; half of it is the usual ceiling.
  function kelly(x, capital) {
    if (!(capital > 0) || mean(x) <= 0) return 0
    const worst = Math.min(...x)
    if (worst >= 0) return Infinity
    let low = 0
    let high = (capital / -worst) * 0.999
    const slope = (f) => mean(x.map((v) => v / (capital + f * v)))
    if (slope(high) > 0) return high
    for (let i = 0; i < 80; i++) {
      const mid = (low + high) / 2
      if (slope(mid) > 0) low = mid
      else high = mid
    }
    return low
  }

  // Whole sets allowed by margin, by the loss limit and by half Kelly.
  function sets({ capital, riskPct, margin, badLoss, x }) {
    if (!(capital > 0) || !(riskPct > 0) || !(margin > 0) || !(badLoss > 0)) return null
    const by = {
      margin: Math.floor(capital / margin),
      loss: Math.floor((capital * riskPct) / 100 / badLoss),
      growth: Math.floor(kelly(x, capital) / 2),
    }
    const count = Math.min(by.margin, by.loss, by.growth)
    return { count, limit: ['loss', 'margin', 'growth'].find((k) => by[k] === count), by }
  }

  return {
    call,
    impliedVol,
    charges,
    position,
    record,
    year,
    markets,
    simulate,
    shock,
    kelly,
    sets,
  }
})
