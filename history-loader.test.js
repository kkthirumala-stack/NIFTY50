'use strict'
// The option-history loader must give the same quotes whether or not the host
// unpacks the .gz file, and the same quotes as parsing the file in one go.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const zlib = require('node:zlib')
const B = require('./backtest-core.js')

const packed = fs.readFileSync(path.join(__dirname, 'history', 'nifty-option-history.csv.gz'))
const plain = zlib.gunzipSync(packed)

async function load(body, historicalCsv) {
  const window = { BacktestCore: B, historicalCsv }
  const fetch = async () => new Response(body)
  const source = fs.readFileSync(path.join(__dirname, 'historical-data.js'), 'utf8')
  vm.runInNewContext(source, {
    window,
    fetch,
    Response,
    Blob,
    TextDecoder,
    DecompressionStream,
    Uint8Array,
    setTimeout,
  })
  return { summary: await window.loadNiftyOptionHistory(), data: window.historicalCsv }
}

test('option history loads from raw gzip bytes and equals a one-pass parse', async () => {
  const want = B.parseCsv(plain.toString('utf8'))
  const daily = { observations: [{ iso: '2026-01-01', spot: 1 }], expiries: ['2026-01-06'] }
  const raw = await load(packed, daily)
  assert.equal(raw.summary.quotes, Object.keys(want.optionQuotes).length)
  assert.equal(raw.summary.dates, want.observations.length)
  assert.equal(raw.summary.lastDate, want.observations.at(-1).iso)
  for (const key in want.optionQuotes)
    if (raw.data.optionQuotes[key] !== want.optionQuotes[key]) assert.fail(key)
  assert.equal(raw.data.observations, daily.observations, 'the daily series is untouched')
})

test('option history also loads when the server already unpacked it', async () => {
  const sample = plain.toString('utf8').split('\n').slice(0, 3000).join('\n')
  const { summary } = await load(sample, null)
  assert.ok(summary.quotes > 2000)
})
