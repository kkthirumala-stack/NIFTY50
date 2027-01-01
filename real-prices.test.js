// The real-price panel must show exactly what the research script computes.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const html = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')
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
  const found = JSON.parse(/window\.__FIND135=(\{.*?\});\n/.exec(html)[1])
  assert.deepEqual(
    found,
    Object.fromEntries(
      Object.entries(out.finder).map(([k, s]) => [
        k,
        [...['n', 'win', 'total', 'worst'].map((f) => s.all[f]), s.worst_expiry],
      ])
    )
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
    if (name.startsWith('Canvas A1 ')) assert.equal(s.all.n, 5)
    else assert.ok(s.all.t < 2 && s.chosen_on.total < 0, name)
  }
  // Every strategy card carries its real-price result.
  const cards = [
    ...html.matchAll(
      /dte45FullNet: (-?\d+), dte45Win: ([\d.]+), dte45Trades: (\d+), dte45DD: (\d+), dte45Worst: (-?\d+), dte45T: (-?[\d.]+)/g
    ),
  ].map((m) => m.slice(1).map(Number).join())
  const real = Object.values(out.current).map(({ all: a }) =>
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
