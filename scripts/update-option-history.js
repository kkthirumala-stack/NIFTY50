'use strict'
// Add the trading days since the last run from NSE's official daily file.
//
//   node scripts/update-option-history.js
//
// The big file (history/nifty-option-history.csv.gz) never changes, so the
// published backtest figures stay reproducible. New days go into one small file
// per month, listed in history/options-index.json, which the site also loads.
const fs = require('node:fs')
const path = require('node:path')
const zlib = require('node:zlib')
const {
  HEADER,
  atomicWrite,
  dayRows,
  fetchDay,
  lastCompletedIstWeekday,
  weekdays,
} = require('./rebuild-option-history.js')

const DIR = path.join(__dirname, '..', 'history')

const next = (iso) => new Date(Date.parse(iso) + 86400000).toISOString().slice(0, 10)

async function update({ dir = DIR, until = lastCompletedIstWeekday(), fetch = fetchDay } = {}) {
  const indexPath = path.join(dir, 'options-index.json')
  const base = JSON.parse(fs.readFileSync(path.join(dir, 'nifty-option-history.json'), 'utf8'))
  const index = fs.existsSync(indexPath)
    ? JSON.parse(fs.readFileSync(indexPath, 'utf8'))
    : { source: base.source, last: base.lastObservedDate, files: [] }
  const added = []
  for (const date of weekdays(next(index.last), until)) {
    const day = await fetch(date)
    if (!day) {
      // No file: a holiday, or not published yet. Only a later day proves which.
      console.log(`${date}: no NSE file`)
      continue
    }
    const name = `options-${date.slice(0, 7)}.csv.gz`
    const file = path.join(dir, name)
    const lines = fs.existsSync(file)
      ? zlib.gunzipSync(fs.readFileSync(file)).toString('utf8').trimEnd().split('\n')
      : [HEADER]
    atomicWrite(file, zlib.gzipSync([...lines, ...dayRows(day), ''].join('\n'), { level: 9 }))
    if (!index.files.includes(name)) index.files.push(name)
    index.last = date
    atomicWrite(indexPath, `${JSON.stringify(index, null, 2)}\n`)
    added.push(date)
    console.log(`${date}: ${day.quotes.length} closes, NIFTY ${day.spot}`)
  }
  return added
}

if (require.main === module) {
  update().then(
    (added) => console.log(added.length ? `Added ${added.length} day(s).` : 'Already up to date.'),
    (error) => {
      console.error('FATAL', error.message)
      process.exitCode = 1
    }
  )
}

module.exports = { update }
