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

async function load(body, historicalCsv, recent = {}) {
  const window = { BacktestCore: B, historicalCsv }
  // recent: later files by name; anything else missing answers 404.
  const fetch = async (url) => {
    if (url.endsWith('nifty-option-history.csv.gz')) return new Response(body)
    const file = recent[path.basename(url)]
    return file ? new Response(file) : new Response('', { status: 404 })
  }
  const source = fs.readFileSync(path.join(__dirname, 'historical-data.js'), 'utf8')
  vm.runInNewContext(source, {
    window,
    console,
    fetch,
    Response,
    Blob,
    TextDecoder,
    DecompressionStream,
    Uint8Array,
    setTimeout,
  })
  return {
    summary: await window.loadNiftyOptionHistory(),
    data: window.historicalCsv,
    real: window.__real137,
  }
}

test('option history loads from raw gzip bytes and equals a one-pass parse', async () => {
  const want = B.parseCsv(plain.toString('utf8'), undefined, { everyClose: true })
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

test('days added later reach the replay engine; a missing month does no harm', async () => {
  const daily = { observations: [{ iso: '2026-01-01', spot: 1 }], expiries: ['2026-01-06'] }
  const month = zlib.gzipSync(
    'date,expiry,spot,iv,ce_iv,pe_iv,strike,option_type,close,volume,source\n' +
      '2027-01-04,2027-01-28,26000,12,12,12,26000,CE,321.5,5,observed\n'
  )
  const files = ['options-2027-01.csv.gz']
  const index = JSON.stringify({ last: '2027-01-04', files })
  const both = await load(packed, daily, { 'options-index.json': index, [files[0]]: month })
  assert.equal(both.summary.lastDate, '2027-01-04')
  const without = await load(packed, daily, { 'options-index.json': index })
  assert.equal(without.summary.lastDate, '2026-12-03')
  assert.equal(both.summary.quotes, without.summary.quotes + 1)
})
