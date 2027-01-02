// The real-price panel must show exactly what the research script computes.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const html = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
const hedged = JSON.parse(/window\.__HEDGED140=(\{.*?\});\n/.exec(html)[1])
const puts = JSON.parse(/window\.__PUT141=(\{.*?\});\n/.exec(html)[1])
const shown = JSON.parse(/window\.__REAL134=(\{.*?\});\n/.exec(html)[1])

test('real-price panel figures come from the research script', (t) => {
  let out
  try {
    out = JSON.parse(
      execFileSync('python3', ['scripts/research_real_prices.py', '--json'], {
        cwd: __dirname,
        encoding: 'utf8',
        maxBuffer: 64e6,
      })
    )
  } catch (e) {
    if (e.code === 'ENOENT') return t.skip('python3 is not installed')
    throw e
  }
  const row = (s) => [
    ...['n', 'win', 'total', 'worst', 'drawdown', 't'].map((k) => s.all[k]),
    s.chosen_on.total,
    s.judged_on.total,
  ]
  assert.deepEqual(shown.listed, [out.listed.tradeable_at_45, out.listed.expiries])
  assert.equal(shown.notCalm, out.calm.capped.not_calm.total)
  for (const group of ['current', 'calm', 'weekly']) {
    assert.deepEqual(Object.keys(shown[group]), Object.keys(out[group]))
    for (const [name, s] of Object.entries(out[group]))
      assert.deepEqual(shown[group][name], row(s), name)
  }
  const rule = JSON.parse(/window\.__RULE135=(\{.*?\});\n/.exec(html)[1])
  assert.deepEqual(Object.keys(rule), Object.keys(out.rule))
  for (const [name, s] of Object.entries(out.rule))
    assert.deepEqual(
      rule[name],
      [
        ...['n', 'win', 'total', 'worst'].map((k) => s.all[k]),
        s.chosen_on.total,
        s.judged_on.total,
        s.worst_expiry,
        s.adjusted,
        s.t_expiry,
      ],
      name
    )
  // A second engine that shares no code must agree to the rupee.
  const { run } = require('./scripts/validate-breakeven-rule.js')
  for (const [name, ...shape] of [
    ['Calmer', 300, 700, 3],
    ['Standard', 300, 700, 4],
    ['More premium', 400, 800, 5],
  ]) {
    const rows = run(...shape)
    const pnl = rows.map((r) => r[1])
    const s = out.rule[name]
    assert.equal(rows.length, s.all.n, name)
    assert.ok(Math.abs(pnl.reduce((a, b) => a + b, 0) - s.all.total) < 2, name + ' total')
    assert.ok(Math.abs(Math.min(...pnl) - s.all.worst) < 2, name + ' worst')
    assert.equal(rows.filter((r) => r[2]).length, s.adjusted, name + ' adjusted')
  }
  // Claims made in the panel's text.
  for (const [name, s] of Object.entries(out.current)) {
    assert.ok(s.all.t < 2 && s.chosen_on.total < 0, name)
  }
  // Every strategy card carries its real-price result.
  const cards = [
    ...html.matchAll(
      /dte45FullNet: (-?\d+), dte45Win: ([\d.]+), dte45Trades: (\d+), dte45DD: (\d+), dte45Worst: (-?\d+), dte45T: (-?[\d.]+)/g
    ),
  ].map((m) => m.slice(1).map(Number).join())
  const real = [...Object.values(out.current), hedged.card, puts.card].map(({ all: a }) =>
    [a.total, a.win, a.n, a.drawdown, a.worst, a.t].join()
  )
  assert.deepEqual(cards.sort(), real.sort())
})

test('the site replay engine gives the research figures on the same closes', (t) => {
  const zlib = require('node:zlib')
  const B = require('./backtest-core.js')
  const packed = fs.readFileSync(path.join(__dirname, 'history', 'nifty-option-history.csv.gz'))
  const csv = B.parseCsv(zlib.gunzipSync(packed).toString(), undefined, { everyClose: true })
  const real = B.realHistory(csv.observations, csv.optionQuotes)
  const spread = [
    ['BUY', 'CE', 300, 1],
    ['SELL', 'CE', 800, 4],
  ]
  const puts = {
    when: { type: 'spotBetween', minDte: 7 },
    legs: [
      { action: 'SELL', type: 'PE', strike: 'K1', qty: 2 },
      { action: 'BUY', type: 'PE', strike: 'K1-500', qty: 2 },
    ],
  }
  const specs = {
    '1:4 plain': { legs: spread },
    '1:4 (3× stop)': { legs: spread, stopLossPct: 300 },
    '1:4 (3× stop + put spread)': { legs: spread, stopLossPct: 300, conditionalLegs: [puts] },
  }
  for (const [name, spec] of Object.entries(specs)) {
    const trades = real.expiries.map((expiry) => B.realTrade(real, { expiry, ...spec }))
    const pnl = trades.filter(Boolean).map((x) => x.pnl)
    const [n, , total, worst] = shown.current[name]
    assert.equal(pnl.length, n, name)
    assert.ok(Math.abs(pnl.reduce((a, b) => a + b, 0) - total) < 1, name)
    assert.ok(Math.abs(Math.min(...pnl) - worst) < 1, name)
  }
})

test('the position finder shows the optimizer study, and a second engine agrees', (t) => {
  let out
  try {
    out = JSON.parse(
      execFileSync('python3', ['scripts/research_optimizer.py', '--json'], {
        cwd: __dirname,
        encoding: 'utf8',
        maxBuffer: 64e6,
      })
    )
  } catch (e) {
    if (e.code === 'ENOENT') return t.skip('python3 is not installed')
    throw e
  }
  assert.deepEqual(JSON.parse(/window\.__OPT138=(\{.*?\});\n/.exec(html)[1]), out)
  // What the page says about it.
  assert.ok(out.luck.p < 0.06 && out.walk.open.total > 0)
  assert.ok(out.walk.open.total < out.walk.open.standard.total, 'searching did not beat Standard')
  assert.ok(out.walk.capped.total < out.walk.capped.standard.total / 2, 'capping costs most of it')
  assert.ok(
    Object.values(out.market).every((m) => m[2] > 0),
    'every market group made money'
  )
  const { run } = require('./scripts/validate-breakeven-rule.js')
  for (const key of ['100/700/4/0', '400/800/5/0', '300/600/2/0', '400/800/4/1000']) {
    const [a, b, n, wing] = key.split('/').map(Number)
    const [count, , worst, lateWorst, lateMean, perExpiry] = out.shapes[key]
    const rows = run(a, b, n, { wing })
    const late = run(a, b, n, { wing, late: true })
    assert.equal(rows.length, count, key)
    const groups = new Map()
    for (const [e, pnl] of rows) groups.set(e, [...(groups.get(e) || []), pnl])
    const means = [...groups].sort((x, y) => x[0] - y[0]).map(([, v]) => v)
    means.forEach((v, i) => {
      const m = v.reduce((x, y) => x + y, 0) / v.length
      assert.ok(Math.abs(m - perExpiry[i]) < 2, `${key} expiry ${i}: ${m} ${perExpiry[i]}`)
    })
    assert.ok(Math.abs(Math.min(...rows.map((r) => r[1])) - worst) < 2, key + ' worst')
    assert.ok(Math.abs(Math.min(...late.map((r) => r[1])) - lateWorst) < 2, key + ' late worst')
    const avg = late.reduce((x, r) => x + r[1], 0) / late.length
    assert.ok(Math.abs(avg - lateMean) < 2, key + ' late mean')
  }
})

test('the optimizer target: its history comes from the script, and today it finds every match', (t) => {
  const P = require('./payoff-math.js')
  // 1 Jan 2027, 23 Feb expiry: NSE bid and ask.
  const book = { 26500: [171, 173.6], 26800: [112.75, 117.05], 26700: [128.2, 132] }
  const { candidates } = P.ratioCandidates(25275.5, '23-Feb-2027')
  assert.ok(candidates.every(({ legs: [a, b] }) => a.strike < b.strike && a.strike > 25275.5))
  const priceFor = (l) => {
    const q = book[l.strike]
    return q ? { price: l.action === 'SELL' ? q[0] : q[1], modeled: false } : null
  }
  const ctx = { spot: 25275.5, lotSize: 65, vol: 0.13, yearsList: [53 / 365, 53 / 365], priceFor }
  const passed = candidates
    .map((c) => P.evaluateCandidate(c.legs, ctx))
    .filter((e) => P.passesOptimizerFilters(e, { minBeDist: 1500, minCredit: 25000 }))
  const found = passed.map((e) => [e.legs[0].strike, e.legs[1].strike, e.legs[1].qty].join('/'))
  assert.deepEqual(found.sort(), ['26500/26700/5', '26500/26800/5', '26700/26800/5'])
  const top = passed.find((e) => e.legs[1].strike === 26800 && e.legs[0].strike === 26500)
  assert.equal(Math.round(top.netPremium), 25360)
  assert.equal(Math.round(top.maxProfit), 44860)
  assert.equal(Math.round(top.breakevens[0]), 26973)

  const four = P.ratioCandidates(25275.5, '23-Feb-2027', [4]).candidates
  assert.ok(four.length > 100 && four.every((c) => c.legs[1].qty === 4))

  let out
  try {
    out = execFileSync('python3', ['scripts/research_target.py', '--json'], { cwd: __dirname })
  } catch (e) {
    if (e.code === 'ENOENT') return t.skip('python3 is not installed')
    throw e
  }
  const shownHistory = JSON.parse(/const TARGET_HISTORY = (\{.*?\});\n/.exec(html)[1])
  assert.deepEqual(shownHistory, JSON.parse(out))
})

test('the hedged 1:4 shows its study, and the site engine gives the same rupees', (t) => {
  let out
  try {
    out = JSON.parse(
      execFileSync('python3', ['scripts/research_hedged.py', '--json'], {
        cwd: __dirname,
        encoding: 'utf8',
        maxBuffer: 64e6,
      })
    )
  } catch (e) {
    if (e.code === 'ENOENT') return t.skip('python3 is not installed')
    throw e
  }
  assert.deepEqual(hedged, out.calls)
  assert.deepEqual(puts, out.puts)
  // What the page says about the puts.
  assert.ok(out.puts.weekly.t_expiry < 2 && out.puts.card.all.t < 2, 'not proven')
  assert.ok(Object.values(out.puts.weekly.years).every(([, total]) => total > 0))
  const zlib = require('node:zlib')
  const B = require('./backtest-core.js')
  const packed = fs.readFileSync(path.join(__dirname, 'history', 'nifty-option-history.csv.gz'))
  const csv = B.parseCsv(zlib.gunzipSync(packed).toString(), undefined, { everyClose: true })
  const real = B.realHistory(csv.observations, csv.optionQuotes)
  const same = (trades, want, name) => {
    const pnl = trades.map((x) => x.pnl)
    assert.equal(pnl.length, want.all.n, name)
    assert.ok(Math.abs(pnl.reduce((a, b) => a + b, 0) - want.all.total) < 2, name + ' total')
    assert.ok(Math.abs(Math.min(...pnl) - want.all.worst) < 2, name + ' worst')
  }
  // Every week: the first close of each week, in the monthly expiry nearest 45 days.
  const days = (a, b) => (Date.parse(b) - Date.parse(a)) / 864e5
  const first = new Map()
  for (const d of real.days) {
    const week = Math.floor((Date.parse(d) / 864e5 + 3) / 7)
    if (!first.has(week)) first.set(week, d)
  }
  const last = real.monthly.at(-1)
  const entries = [...first.values()].flatMap((d) => {
    const near = real.monthly
      .filter((e) => days(d, e) >= 25 && days(d, e) <= 66)
      .sort((a, b) => Math.abs(days(d, a) - 45) - Math.abs(days(d, b) - 45))[0]
    return near && (near !== last || days(d, near) >= 31) ? [[d, near]] : []
  })
  const shape = (type, near, far, last) => [
    ['BUY', type, near, 1],
    ['SELL', type, far, 4],
    ['BUY', type, last, 3],
  ]
  for (const [side, rule] of [
    ['calls', { legs: shape('CE', 300, 700, 1500), evenRange: [0.035, 0.05] }],
    ['puts', { legs: shape('PE', -300, -900, -1800), evenRange: [0, 1] }],
  ]) {
    const want = out[side]
    const card = real.expiries
      .map((expiry) => B.realTrade(real, { ...rule, expiry, buyBack: true }))
      .filter(Boolean)
    same(card, want.card, side + ' card')
    assert.equal(card.filter((x) => x.boughtBackOn).length, want.card.bought_back)
    for (const [name, buyBack] of [
      ['weekly', true],
      ['alone', false],
    ]) {
      const trades = entries
        .map(([d, expiry]) =>
          B.realTrade(real, { ...rule, expiry, entryDte: days(d, expiry), buyBack })
        )
        .filter((x, i) => x && x.entry === entries[i][0])
      same(trades, want[name], `${side} ${name}`)
      if (buyBack) {
        const back = trades.filter((x) => x.boughtBackOn)
        assert.equal(back.length, want.weekly.bought_back)
        assert.ok(
          back.every((x) => x.pnl < 0),
          'the page says every one of those lost'
        )
      }
    }
  }
})

test('closing prices count for the rule only when they are the latest close', () => {
  const { sessionClose } = require('./payoff-math.js')
  const at = (ts, now) => sessionClose(ts, new Date(now + '+05:30'))
  const friday = '01-Jan-2027 15:30:00'
  assert.equal(at(friday, '2027-01-01T15:30:00'), '2027-01-01', 'straight after the close')
  assert.equal(at(friday, '2027-01-03T12:00:00'), '2027-01-01', 'all weekend')
  assert.equal(at(friday, '2027-01-04T09:14:00'), '2027-01-01', 'until Monday opens')
  assert.equal(at(friday, '2027-01-04T09:15:00'), null, 'not while the market is open')
  assert.equal(at(friday, '2027-01-04T15:30:00'), null, 'Monday has closed since')
  assert.equal(at('01-Jan-2027', '2027-01-02T10:00:00'), '2027-01-01', 'a saved daily close')
  assert.equal(at('01-Jan-2027 14:59:00', '2027-01-02T10:00:00'), null, 'taken mid-session')
  assert.equal(at('04-Jan-2027 15:30:00', '2027-01-02T10:00:00'), null, 'a future stamp')
  for (const bad of ['', null, 'not-a-date', '2027-01-01'])
    assert.equal(at(bad, '2027-01-02T10:00:00'), null)
})
