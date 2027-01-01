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
  quotes: [{ expiry: '2027-01-28', strike: 26000, type: 'CE', close, volume: 5 }],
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
    return date === '2027-01-01' ? null : day(date, 100 + asked.length)
  }
  const run = (until) => update({ dir, until, fetch })
  assert.deepEqual(await run('2027-01-01'), ['2026-12-30', '2026-12-31'])
  // 1 January had no file, so it is asked for again; the days before are not.
  assert.deepEqual(await run('2027-01-04'), ['2027-01-04'])
  assert.deepEqual(asked, ['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-01', '2027-01-04'])
  assert.deepEqual(await run('2027-01-04'), [])

  const index = JSON.parse(fs.readFileSync(path.join(dir, 'options-index.json'), 'utf8'))
  assert.equal(index.last, '2027-01-04')
  assert.deepEqual(index.files, ['options-2026-12.csv.gz', 'options-2027-01.csv.gz'])
  const text = zlib.gunzipSync(fs.readFileSync(path.join(dir, index.files[0]))).toString()
  const parsed = B.parseCsv(text, undefined, { everyClose: true })
  assert.deepEqual(
    parsed.observations.map((o) => o.iso),
    ['2026-12-30', '2026-12-31']
  )
  assert.deepEqual(Object.values(parsed.optionQuotes), [101, 102])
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
