'use strict'
// Maths of the Ratio page, extracted from the HTML and checked against
// payoff-math.js and closed-form results.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const P = require('./payoff-math.js')

const html = fs.readFileSync(
  path.join(__dirname, 'Nifty_50_1-4_Ratio_Strategy_Builder.html'),
  'utf8'
)
function block(startText) {
  const start = html.indexOf(startText)
  assert.ok(start >= 0, startText)
  let depth = 0
  for (let i = html.indexOf('{', html.indexOf(')', start)); i < html.length; i++) {
    if (html[i] === '{') depth++
    else if (html[i] === '}' && --depth === 0) return html.slice(start, i + 1)
  }
  throw new Error('unterminated ' + startText)
}
const bsStart = html.indexOf('const BlackScholes = {')
const bs = html.slice(bsStart, html.indexOf('\n    };', bsStart) + 7)
const page = new Function(`${bs}
  const getExpiryDte = (id, dte) => (id === 'FAR' ? dte + 28 : dte)
  const hasMultipleLegExpiries = () => false
  const fmtINRSigned = String
  let history = []
  const getFilteredHistory = () => history
  const getTakeProfitCap = () => Infinity
  ${block('function estimate2026Charges(')}
  ${block('function calcLegPayoffAtNearestExpiry(')}
  ${block('function evaluateLegs(')}
  ${block('function simulateLegsStats(')}
  return { evaluateLegs, simulateLegsStats, BlackScholes, setHistory: (h) => (history = h) }`)()

const params = { spot: 25000, iv: 0.15, dte: 30, lotSize: 65, riskFree: 0.065 }
const leg = (side, qty, strike, type, premium) => ({
  side,
  qty,
  strike,
  type,
  premium,
  expiry: 'X',
})
const core = (legs) =>
  legs.map((l) => ({
    action: l.side,
    type: l.type,
    strike: l.strike,
    qty: l.qty,
    entryPrice: l.premium,
  }))

test('ratio page: breakevens and extremes match the core engine exactly', () => {
  const cases = [
    [leg('BUY', 1, 25100, 'CE', 380.35), leg('SELL', 4, 25800, 'CE', 121.4)],
    [leg('BUY', 1, 24900, 'PE', 301.15), leg('SELL', 2, 24200, 'PE', 110.05)],
    [leg('SELL', 1, 25000, 'CE', 400.2), leg('SELL', 1, 25000, 'PE', 290.7)],
    [leg('BUY', 1, 25000, 'CE', 6123.45)], // breakeven far above spot + 20%
    [leg('BUY', 1, 25033, 'CE', 210)], // strike off the 10-point grid
  ]
  for (const legs of cases) {
    const got = page.evaluateLegs(legs, params)
    const want = P.computePayoffStats({
      legs: core(legs),
      lotSize: 65,
      spot: 25000,
      years: 30 / 365,
      vol: 0.15,
    })
    assert.equal(got.breakevens.length, want.breakevens.length, JSON.stringify(got.breakevens))
    got.breakevens.forEach((b, i) => assert.ok(Math.abs(b - want.breakevens[i]) < 0.02))
    if (want.maxProfit !== null) assert.ok(Math.abs(got.maxProfit - want.maxProfit) <= 1)
    if (want.maxLoss !== null) assert.ok(Math.abs(got.maxLoss - want.maxLoss) <= 1)
  }
})

test('ratio page: POP equals the lognormal closed form (sign of the variance term)', () => {
  const sd = 0.15 * Math.sqrt(30 / 365)
  const got = page.evaluateLegs([leg('BUY', 1, 25000, 'CE', 200)], params)
  const want = 1 - P.normalCdf((Math.log(25200 / 25000) + (sd * sd) / 2) / sd)
  assert.ok(Math.abs(got.pop - want) < 0.001, `${got.pop} vs ${want}`)
})

test('ratio page: EV of a fairly priced option is only its costs', () => {
  const fair = P.optionModelPrice('CE', 25000, 25000, 30 / 365, 0.15, 0)
  const got = page.evaluateLegs([leg('BUY', 1, 25000, 'CE', fair)], params)
  assert.ok(Math.abs(got.ev + got.roundTripCharges) < 25, `${got.ev} ${got.roundTripCharges}`)
})

test('ratio page: a stop-loss books the observed loss, never the smaller cap', () => {
  page.setHistory([
    { date: 'a', spot: 25000, vix: 12 },
    { date: 'b', spot: 27500, vix: 20 },
    { date: 'c', spot: 27600, vix: 20 },
  ])
  const legs = [leg('SELL', 4, 25500, 'CE', 100)]
  const { trades } = page.simulateLegsStats(legs, 30, 25000, params)
  assert.match(trades[0].exitDate, /SL/)
  assert.ok(trades[0].pnl < -400000, String(trades[0].pnl))
})

test('ratio page: sample spots are the observed NSE closes', () => {
  const observed = new Map(
    fs
      .readFileSync(path.join(__dirname, 'chain-data-daily.csv'), 'utf8')
      .trim()
      .split(/\r?\n/)
      .slice(1)
      .map((line) => line.split(','))
      .map(([date, , spot]) => [date, Number(spot)])
  )
  const rows = [...html.matchAll(/\{ year: '\d{4}', date: '([^']+)', spot: ([\d.]+), vix/g)]
  assert.equal(rows.length, 52)
  for (const [, date, spot] of rows) {
    const iso = new Date(`${date} UTC`).toISOString().slice(0, 10)
    assert.equal(Number(spot), observed.get(iso), date)
  }
})

test('core: a future counts in portfolio risk', () => {
  const risk = P.aggregateRisk(
    [{ type: 'FUT', action: 'SELL', qty: 2, entryPrice: 25000 }],
    25000,
    65
  )
  assert.equal(risk.delta, -130)
  assert.equal(risk.maxLossUnlimited, true)
  assert.equal(risk.modeledIvLegs, 0)
})

test('core: bad inputs never become NaN, and every move lands in a histogram bucket', () => {
  for (const bad of ['abc', '25,000', Infinity, NaN, {}, undefined]) {
    const base = { type: 'CE', action: 'SELL', strike: 25000, qty: 1, entryPrice: 100 }
    for (const args of [
      [[{ ...base, qty: bad }], 25000, 65],
      [[{ ...base, entryPrice: bad }], 25000, 65],
      [[base], bad, 65],
      [[base], 25000, bad],
    ])
      assert.ok(P.estimateMargin(args[0], args[1], args[2]).totalMargin > 0, String(bad))
  }
  assert.equal(P.oiContext('abc', 25000), null)
  const stats = P.realizedMoveStats(
    [100, 104, 104].map((spot, i) => ({ iso: `2026-01-0${i + 1}`, spot })),
    1,
    3
  )
  assert.equal(
    stats.histogram.reduce((n, b) => n + b.count, 0),
    stats.count
  )
})

test('core: an uncovered short call is never labelled defined risk', () => {
  const leg = (action, qty) => ({ action, type: 'CE', strike: 25000, qty })
  const up = (legs, years) => P.tailRisk(legs, years).upsideUnlimited
  const tick = 0.07 + 1 / (365 * 86400000) // the same expiry, read 1 ms earlier
  assert.equal(up([leg('BUY', 1), leg('SELL', 4)], [tick, 0.07]), true)
  assert.equal(up([leg('BUY', 1), leg('SELL', 4)], [0.07, tick]), true)
  assert.equal(up([leg('SELL', 4), leg('BUY', 1)], [0.05, 0.13]), true, 'before the near expiry')
  assert.equal(up([leg('BUY', 1), leg('SELL', 1)], [0.05, 0.13]), true, 'after the near expiry')
  assert.equal(up([leg('SELL', 1), leg('BUY', 1)], [0.05, 0.13]), false, 'plain calendar')
  assert.equal(up([leg('SELL', 1), leg('BUY', 1)], [tick, 0.07]), false, 'plain spread')
})
