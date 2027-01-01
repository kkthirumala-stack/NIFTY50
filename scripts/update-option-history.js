'use strict'
// Add the trading days since the last run from NSE's official daily file.
//
//   node scripts/update-option-history.js [YYYY-MM-DD ...]   (extra days to download again)
//
// The big file (history/nifty-option-history.csv.gz) never changes, so the
// published backtest figures stay reproducible. New days go into one small file
// per month, listed in history/options-index.json, which the site also loads.
// The day's nearest chain is also saved in snapshots/ for when the live feed is down.
const fs = require('node:fs')
const path = require('node:path')
const zlib = require('node:zlib')
const {
  HEADER,
  atomicWrite,
  dayRows,
  fetchDay,
  ivFromPrice,
  lastCompletedIstWeekday,
} = require('./rebuild-option-history.js')

const { writeDaily } = require('./build-daily-history.js')

const DIR = path.join(__dirname, '..', 'history')

const next = (iso) => new Date(Date.parse(iso) + 86400000).toISOString().slice(0, 10)

// Every calendar day: NSE also trades on some weekends (Budget day, Diwali, drills).
function calendar(from, to) {
  const days = []
  for (let day = from; day <= to; day = next(day)) days.push(day)
  return days
}

// A day NSE has no file for is a holiday or a late file, so ask again for this long.
const RECHECK_DAYS = 10

const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000)

// Refuse a damaged or wrong file rather than put it in the backtests.
function check(day, date, before) {
  const fail = (why) => {
    throw new Error(`${date}: ${why}; nothing saved for this day.`)
  }
  if (day.date !== date) fail(`the file is for ${day.date}`)
  if (!(day.spot > 0)) fail('no NIFTY level')
  if (before && Math.abs(day.spot / before - 1) > 0.15) fail(`NIFTY ${day.spot} after ${before}`)
  const calls = day.quotes.filter((q) => q.type === 'CE').length
  if (calls < 100 || day.quotes.length - calls < 100)
    fail(`only ${day.quotes.length} options traded`)
}

// The saved chain the site shows when the live feed is down: nearest expiry after
// the day, strikes within 2,500 points.
function snapshot(day) {
  const expiry = [...new Set(day.quotes.map((q) => q.expiry))].filter((e) => e > day.date).sort()[0]
  if (!expiry) return null
  const years = daysBetween(day.date, expiry) / 365
  const strikes = new Map()
  for (const q of day.quotes) {
    if (q.expiry !== expiry || Math.abs(q.strike - day.spot) > 2500) continue
    const row = strikes.get(q.strike) || {
      strike: q.strike,
      ceLtp: 0,
      ceIv: 0,
      peLtp: 0,
      peIv: 0,
    }
    const side = q.type === 'CE' ? 'ce' : 'pe'
    const iv = ivFromPrice(day.spot, q.strike, years, q.close, q.type === 'CE')
    row[`${side}Ltp`] = q.close
    row[`${side}Iv`] = iv ? Math.round(iv * 1e4) / 100 : 0
    strikes.set(q.strike, row)
  }
  return {
    date: day.date,
    spot: day.spot,
    expiry,
    strikes: [...strikes.values()].sort((a, b) => a.strike - b.strike),
  }
}

function saveSnapshot(dir, day) {
  const file = path.join(dir, `${day.date}.json`)
  const data = snapshot(day)
  if (!data || fs.existsSync(file)) return
  const listPath = path.join(dir, 'index.json')
  const list = fs.existsSync(listPath) ? JSON.parse(fs.readFileSync(listPath, 'utf8')) : []
  // Not for an old day downloaded again.
  if (list.length && daysBetween(day.date, list.at(-1)) > RECHECK_DAYS) return
  const dates = [...new Set([...list, day.date])].sort()
  atomicWrite(file, JSON.stringify(data))
  atomicWrite(listPath, `${JSON.stringify(dates, null, 2)}\n`)
}

async function update({
  dir = DIR,
  snapshots = path.join(dir, '..', 'snapshots'),
  until = lastCompletedIstWeekday(),
  fetch = fetchDay,
  days = [], // also (re)download these
} = {}) {
  const indexPath = path.join(dir, 'options-index.json')
  const base = JSON.parse(fs.readFileSync(path.join(dir, 'nifty-option-history.json'), 'utf8'))
  const index = fs.existsSync(indexPath)
    ? JSON.parse(fs.readFileSync(indexPath, 'utf8'))
    : { source: base.source, last: base.lastObservedDate, files: [] }
  const recent = (index.missing || []).filter((d) => daysBetween(d, until) <= RECHECK_DAYS)
  const again = [...new Set([...recent, ...days])].sort()
  const missing = new Set(again)
  const added = []
  for (const date of [...again, ...calendar(next(index.last), until)]) {
    const day = await fetch(date)
    if (!day) {
      missing.add(date)
      console.log(`${date}: no NSE file (holiday, or not published yet)`)
      continue
    }
    const name = `options-${date.slice(0, 7)}.csv.gz`
    const file = path.join(dir, name)
    const rows = fs.existsSync(file)
      ? zlib.gunzipSync(fs.readFileSync(file)).toString('utf8').trimEnd().split('\n').slice(1)
      : []
    const before = rows.filter((r) => r.slice(0, 10) < date).at(-1)
    check(day, date, before && Number(before.split(',')[2]))
    const kept = rows.filter((r) => r.slice(0, 10) !== date)
    const at = kept.findIndex((r) => r.slice(0, 10) > date)
    kept.splice(at < 0 ? kept.length : at, 0, ...dayRows(day))
    atomicWrite(file, zlib.gzipSync([HEADER, ...kept, ''].join('\n'), { level: 9 }))
    missing.delete(date)
    index.files = [...new Set([...index.files, name])].sort()
    if (date > index.last) index.last = date
    // Only days before the last saved one: later ones are asked for anyway.
    index.missing = [...missing].filter((d) => d < index.last).sort()
    atomicWrite(indexPath, `${JSON.stringify(index, null, 2)}\n`)
    if (fs.existsSync(snapshots)) saveSnapshot(snapshots, day)
    added.push(date)
    console.log(`${date}: ${day.quotes.length} closes, NIFTY ${day.spot}`)
  }
  return added
}

if (require.main === module) {
  const days = process.argv.slice(2).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
  update({ days }).then(
    (added) => {
      if (writeDaily()) console.log('chain-data-daily.csv updated.')
      console.log(added.length ? `Added ${added.length} day(s).` : 'Already up to date.')
    },
    (error) => {
      console.error('FATAL', error.message)
      process.exitCode = 1
    }
  )
}

module.exports = { update, snapshot }
