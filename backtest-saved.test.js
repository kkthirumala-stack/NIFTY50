// The saved figures Run ALL compares itself with must be reproducible. This runs
// scripts/validate_backtests.py, an independent engine that shares no code
// with the site, and compares it with what the cards say.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const html = fs.readFileSync(path.join(__dirname, 'Nifty_Strategy_Builder.html'), 'utf8')

function saved(name) {
  const quoted = [
    'name: ' + JSON.stringify(name),
    'name: ' + JSON.stringify(name).replace('×', '\\u00d7'),
  ]
  const at = Math.max(...quoted.map((q) => html.indexOf(q)))
  assert.ok(at > 0, name + ' card exists')
  const m =
    /model45: \{ net: (-?\d+), win: ([\d.]+), trades: (\d+), dd: (\d+), worst: (-?\d+) \}/.exec(
      html.slice(at)
    )
  const [total, win, trades, dd, worst] = m.slice(1).map(Number)
  return { total, win, trades, dd, worst }
}

test('saved backtest figures match an independent replay', (t) => {
  let out
  try {
    out = execFileSync(
      'python3',
      ['scripts/validate_backtests.py', '--json', '--estimates', '--end', '2026-12-31'],
      { cwd: __dirname, encoding: 'utf8', maxBuffer: 64e6 }
    )
  } catch (e) {
    if (e.code === 'ENOENT') return t.skip('python3 is not installed')
    throw e
  }
  const replay = JSON.parse(out)
  assert.equal(Object.keys(replay).length, 7, 'every strategy replayed')
  for (const [name, r] of Object.entries(replay)) {
    const s = saved(name)
    assert.equal(s.trades, r.trades, name + ' trade count')
    assert.equal(s.win, r.win, name + ' win rate')
    // The site rounds premiums to 5 paise, so totals differ by a few rupees.
    for (const k of ['total', 'worst', 'dd'])
      assert.ok(Math.abs(s[k] - r[k]) <= 250, `${name} ${k}: saved ${s[k]}, replay ${r[k]}`)
  }
})
