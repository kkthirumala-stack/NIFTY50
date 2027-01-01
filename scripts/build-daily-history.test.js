const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { buildDaily, readDays } = require('./build-daily-history')

const days = readDays()

test('the daily file is exactly what the NSE closes give', () => {
  const file = fs.readFileSync(path.join(__dirname, '..', 'chain-data-daily.csv'), 'utf8')
  assert.equal(file, buildDaily(days), 'run node scripts/build-daily-history.js')
})

test('every day has an IV that makes sense, and special sessions are in', () => {
  for (const line of buildDaily(days).trimEnd().split('\n').slice(1)) {
    const [date, , spot, ce, pe] = line.split(',').map((v, i) => (i < 2 ? v : Number(v)))
    assert.ok(spot > 15000 && (ce + pe) / 2 > 5 && ce < 90 && pe < 90, line)
    assert.ok(date)
  }
  for (const date of ['2025-02-01', '2026-02-01', '2026-11-08', '2026-12-24'])
    assert.ok(days.has(date), date)
})
