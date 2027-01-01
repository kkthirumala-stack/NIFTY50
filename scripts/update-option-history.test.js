'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const zlib = require('node:zlib')
const B = require('../backtest-core.js')
const { update } = require('./update-option-history.js')

const day = (date, close) => ({
  date,
  spot: 26000,
  iv: { avg: 0.12, ce: 0.12, pe: 0.12 },
  quotes: ['CE', 'PE'].flatMap((type) =>
    Array.from({ length: 120 }, (_, i) => ({
      expiry: '2027-01-28',
      strike: 23000 + 50 * i,
      type,
      close: close + i,
      volume: 5,
    }))
  ),
})

test('adds only new trading days, one file per month, and can be rerun', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nse-'))
  fs.writeFileSync(
    path.join(dir, 'nifty-option-history.json'),
    JSON.stringify({ source: 'NSE', lastObservedDate: '2026-12-29' })
  )
  const asked = []
  const fetch = async (date) => {
    asked.push(date)
    // A holiday, then a weekend.
    const shut = ['2027-01-01', '2027-01-02', '2027-01-03']
    return shut.includes(date) ? null : day(date, 100 + asked.length)
  }
  const run = (until) => update({ dir, until, fetch })
  assert.deepEqual(await run('2027-01-01'), ['2026-12-30', '2026-12-31'])
  // 1 January had no file, so it is asked for again; the days before are not.
  assert.deepEqual(await run('2027-01-04'), ['2027-01-04'])
  assert.deepEqual(asked, [
    '2026-12-30',
    '2026-12-31',
    '2027-01-01',
    '2027-01-01',
    '2027-01-02',
    '2027-01-03',
    '2027-01-04',
  ])
  assert.deepEqual(await run('2027-01-04'), [])
  assert.deepEqual(asked.slice(-3), ['2027-01-01', '2027-01-02', '2027-01-03'], 'asked again')

  const index = JSON.parse(fs.readFileSync(path.join(dir, 'options-index.json'), 'utf8'))
  assert.equal(index.last, '2027-01-04')
  assert.deepEqual(index.missing, ['2027-01-01', '2027-01-02', '2027-01-03'])
  assert.deepEqual(index.files, ['options-2026-12.csv.gz', 'options-2027-01.csv.gz'])
  const text = zlib.gunzipSync(fs.readFileSync(path.join(dir, index.files[0]))).toString()
  const parsed = B.parseCsv(text, undefined, { everyClose: true })
  assert.deepEqual(
    parsed.observations.map((o) => o.iso),
    ['2026-12-30', '2026-12-31']
  )
  assert.equal(Object.keys(parsed.optionQuotes).length, 480)
  assert.equal(parsed.optionQuotes['2026-12-31|2027-01-28|CE|23000'], 102)
})

test('a download error stops the run and keeps the days already saved', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nse-'))
  fs.writeFileSync(
    path.join(dir, 'nifty-option-history.json'),
    JSON.stringify({ source: 'NSE', lastObservedDate: '2026-12-29' })
  )
  const fetch = async (date) => {
    if (date === '2026-12-31') throw new Error('HTTP 403')
    return day(date, 100)
  }
  await assert.rejects(update({ dir, until: '2026-12-31', fetch }), /403/)
  const index = JSON.parse(fs.readFileSync(path.join(dir, 'options-index.json'), 'utf8'))
  assert.equal(index.last, '2026-12-30')
})

const folder = (last) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nse-'))
  const dir = path.join(root, 'history')
  fs.mkdirSync(dir)
  fs.mkdirSync(path.join(root, 'snapshots'))
  fs.writeFileSync(
    path.join(dir, 'nifty-option-history.json'),
    JSON.stringify({ source: 'NSE', lastObservedDate: last })
  )
  return { root, dir }
}

test('a file that was late is put back in date order, and the day is kept as a snapshot', async () => {
  const { root, dir } = folder('2027-01-04')
  let late = true
  const fetch = async (date) => (date === '2027-01-05' && late ? null : day(date, 100))
  assert.deepEqual(await update({ dir, until: '2027-01-06', fetch }), ['2027-01-06'])
  late = false
  assert.deepEqual(await update({ dir, until: '2027-01-06', fetch }), ['2027-01-05'])
  const text = zlib.gunzipSync(fs.readFileSync(path.join(dir, 'options-2027-01.csv.gz'))).toString()
  const dates = text
    .trim()
    .split('\n')
    .slice(1)
    .map((r) => r.slice(0, 10))
  assert.deepEqual([...new Set(dates)], ['2027-01-05', '2027-01-06'])
  assert.deepEqual(dates, [...dates].sort())
  const index = JSON.parse(fs.readFileSync(path.join(dir, 'options-index.json'), 'utf8'))
  assert.deepEqual([index.last, index.missing], ['2027-01-06', []])
  const snap = (f) => JSON.parse(fs.readFileSync(path.join(root, 'snapshots', f), 'utf8'))
  assert.deepEqual(snap('index.json'), ['2027-01-05', '2027-01-06'])
  const { spot, expiry, strikes } = snap('2027-01-06.json')
  assert.deepEqual([spot, expiry], [26000, '2027-01-28'])
  assert.ok(strikes.every((s) => Math.abs(s.strike - spot) <= 2500))
})

test('a damaged file is refused and nothing is saved', async () => {
  const cases = {
    'options traded': (d) => ({ ...d, quotes: d.quotes.slice(0, 3) }),
    'the file is for': (d) => ({ ...d, date: '2026-01-01' }),
    'no NIFTY level': (d) => ({ ...d, spot: 0 }),
  }
  for (const [why, damage] of Object.entries(cases)) {
    const { dir } = folder('2027-01-04')
    const fetch = async (date) => damage(day(date, 100))
    await assert.rejects(update({ dir, until: '2027-01-05', fetch }), new RegExp(why))
    assert.ok(!fs.existsSync(path.join(dir, 'options-index.json')))
  }
})
