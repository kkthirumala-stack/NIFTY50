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
