'use strict'
// Writes chain-data-daily.csv from the saved NSE option closes (history/), so the
// two can never disagree: NIFTY close, at-the-money IV and the expiries that
// really traded, for every NSE trading day since 2025.
//
//   node scripts/build-daily-history.js
//
// The daily price job does this by itself after adding a day.
const fs = require('node:fs')
const path = require('node:path')
const zlib = require('node:zlib')
const { atomicWrite, ivFromPrice } = require('./rebuild-option-history')

const DIR = path.join(__dirname, '..', 'history')
const FROM = '2025-01-01'
const MAX_DAYS = 60 // expiries listed per day
const MIN_IV_DAYS = 3 // closer expiries give meaningless IVs

const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000)

// date -> { spot, expiries: expiry -> strike -> { CE, PE } }
function readDays(dir = DIR, from = FROM) {
  const index = path.join(dir, 'options-index.json')
  const months = fs.existsSync(index) ? JSON.parse(fs.readFileSync(index, 'utf8')).files : []
  const days = new Map()
  for (const name of ['nifty-option-history.csv.gz', ...months]) {
    const file = path.join(dir, name)
    if (!fs.existsSync(file)) continue
    const text = zlib.gunzipSync(fs.readFileSync(file)).toString('utf8')
    for (const line of text.trimEnd().split('\n').slice(1)) {
      if (line < from) continue
      const [date, expiry, spot, , , , strike, type, close] = line.split(',')
      if (!days.has(date)) days.set(date, { spot: Number(spot), expiries: new Map() })
      if (!type) continue
      const { expiries } = days.get(date)
      if (!expiries.has(expiry)) expiries.set(expiry, new Map())
      const strikes = expiries.get(expiry)
      if (!strikes.has(Number(strike))) strikes.set(Number(strike), {})
      strikes.get(Number(strike))[type] = Number(close)
    }
  }
  return new Map([...days].sort(([a], [b]) => a.localeCompare(b)))
}

// IV of the strike nearest NIFTY, from the nearest expiry at least three days off.
function atmIv(date, { spot, expiries }) {
  for (const expiry of [...expiries.keys()].sort()) {
    const left = daysBetween(date, expiry)
    if (left < MIN_IV_DAYS || left > MAX_DAYS) continue
    const strikes = expiries.get(expiry)
    const atm = [...strikes.keys()]
      .sort((a, b) => a - b)
      .reduce((best, k) => (Math.abs(k - spot) < Math.abs(best - spot) ? k : best))
    const { CE, PE } = strikes.get(atm)
    if (!(CE > 0) || !(PE > 0)) continue
    const ce = ivFromPrice(spot, atm, left / 365, CE, true)
    const pe = ivFromPrice(spot, atm, left / 365, PE, false)
    if (ce || pe) return [ce || pe, pe || ce]
  }
  return null
}

function buildDaily(days) {
  // NSE once moved a listed expiry (25 to 30 Sep 2025): the old date never settled.
  const last = [...days.keys()].at(-1)
  const settles = (expiry) => expiry > last || !!days.get(expiry)?.expiries.has(expiry)
  const rows = ['date,expiry,spot,ce_iv,pe_iv,source']
  for (const [date, day] of days) {
    const iv = (atmIv(date, day) || []).map((v) => (v * 100).toFixed(4))
    for (const expiry of [...day.expiries.keys()].sort())
      if (daysBetween(date, expiry) <= MAX_DAYS && settles(expiry))
        rows.push([date, expiry, day.spot, iv[0] || '', iv[1] || '', 'observed'].join(','))
  }
  return `${rows.join('\n')}\n`
}

function writeDaily(dir = DIR, file = path.join(dir, '..', 'chain-data-daily.csv')) {
  const text = buildDaily(readDays(dir))
  if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === text) return false
  atomicWrite(file, text)
  return true
}

if (require.main === module)
  console.log(writeDaily() ? 'chain-data-daily.csv updated.' : 'Already up to date.')

module.exports = { buildDaily, readDays, writeDaily }
