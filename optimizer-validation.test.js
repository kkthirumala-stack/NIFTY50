// Optimizer and Leg Finder: each candidate's numbers are recomputed here from
// the legs alone, without using the site's payoff code.
const test = require('node:test')
const assert = require('node:assert/strict')
const P = require('./payoff-math.js')

const SPOT = 25309.9
const LOT = 65
const VOL = 0.107
const years = 45 / 365

const RATIO = [
  ['BUY', 'CE', 300, 1],
  ['SELL', 'CE', 800, 4],
]
const STRUCTURES = {
  ratio: RATIO,
  winged: [...RATIO, ['BUY', 'CE', 1500, 1]],
  capped: [
    ['BUY', 'CE', 650, 1],
    ['SELL', 'CE', 1050, 4],
    ['BUY', 'CE', 2150, 3],
  ],
  hedge: [
    ['SELL', 'CE', 1050, 1],
    ['SELL', 'PE', -550, 1],
    ['BUY', 'CE', 1450, 2],
    ['BUY', 'PE', -950, 2],
  ],
}

function evaluate(offsets) {
  const legs = offsets.map(([action, type, off, qty]) => ({
    action,
    type,
    qty,
    strike: 25300 + off,
  }))
  return P.optimizerCandidates(legs, { range: 300 }).candidates.map((c) =>
    P.evaluateCandidate(c.legs, {
      spot: SPOT,
      lotSize: LOT,
      vol: VOL,
      yearsList: c.legs.map(() => years),
      priceFor: (l) => ({
        price: P.optionModelPrice(l.type, SPOT, l.strike, years, VOL),
        modeled: true,
      }),
    })
  )
}

function expected(legs) {
  const pnl = (x) =>
    legs.reduce((sum, l) => {
      const worth = l.type === 'CE' ? Math.max(0, x - l.strike) : Math.max(0, l.strike - x)
      return sum + (l.action === 'BUY' ? 1 : -1) * (worth - l.entryPrice) * l.qty * LOT
    }, 0)
  const slope = legs.reduce(
    (n, l) => n + (l.type === 'CE' ? (l.action === 'BUY' ? l.qty : -l.qty) : 0),
    0
  )
  const values = [0, ...legs.map((l) => l.strike)].map(pnl)
  return {
    credit: legs.reduce(
      (n, l) => n + (l.action === 'SELL' ? 1 : -1) * l.entryPrice * l.qty * LOT,
      0
    ),
    maxProfit: slope > 0 ? null : Math.max(...values),
    maxLoss: slope < 0 ? null : Math.min(...values),
    pnl,
  }
}

const near = (a, b, what) =>
  a === null || b === null
    ? assert.equal(a, b, what)
    : assert.ok(Math.abs(a - b) < 1, `${what}: ${a} vs ${b}`)

test('every optimizer candidate has the right credit, max profit, max loss and breakevens', () => {
  for (const [name, offsets] of Object.entries(STRUCTURES)) {
    const all = evaluate(offsets)
    assert.ok(all.length > 50, name + ' has candidates')
    for (const ev of all) {
      const want = expected(ev.legs)
      near(ev.netPremium, want.credit, name + ' credit')
      near(ev.maxProfit, want.maxProfit, name + ' max profit')
      near(ev.maxLoss, want.maxLoss, name + ' max loss')
      assert.equal(ev.upsideUnlimited, want.maxLoss === null, name + ' unlimited-loss label')
      for (const be of ev.breakevens) near(want.pnl(be), 0, name + ' P&L at breakeven')
    }
  }
})

test('unlimited profit with a capped loss ranks first on reward/risk, not last', () => {
  const capped = {
    rewardRisk: 2,
    maxProfit: 200,
    maxLoss: -100,
    pop: 50,
    netPremium: 1,
    beSigma: 1,
  }
  const open = { ...capped, rewardRisk: null, maxProfit: null }
  const naked = { ...capped, rewardRisk: null, maxLoss: null }
  const order = P.rankCandidates([naked, capped, open], 'rewardRisk').map((r) => r.candidate)
  assert.deepEqual(order, [open, capped, naked])
  assert.equal(P.rankCandidates([naked, capped, open], 'balanced')[0].candidate, open)
})

test('the finder uses the gates you type, including 0, and says so in the plan', () => {
  const ask = (o) =>
    P.finder110({ spot: SPOT, vol: VOL, lotSize: LOT, expiries: [{ expiry: 'E', dte: 45 }], ...o })
  const strict = ask({ minProfit: 15000, minBeDist: 1200 })
  for (const c of strict.candidates) assert.ok(c.maxProfit >= 15000 && c.beDist >= 1200)
  assert.equal(ask({ minProfit: 15000, minBeDist: 0 }).minBeDist, 0)
  assert.equal(ask({}).minBeDist, 1500, 'empty still uses the default')
  const plan = P.finder110Plan(strict.candidates[0] || strict.misses[0], strict)[0][1]
  assert.match(plan, /₹15,000/)
  assert.match(plan, /≥1200 pts/)
})
