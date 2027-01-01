'use strict'
// Checks every saved price against NSE's own files, without changing anything:
//   - each option close, against that day's F&O file
//   - each NIFTY level, against NSE's separate index-close file
//   - days NSE traded (weekend sessions too) that are not saved
// Needs to reach nsearchives.nseindia.com: run it from GitHub, Actions > Add NSE
// closing prices > Run workflow > "Only check saved prices".
//   node scripts/verify-nse-prices.js [fromISO] [toISO]

const fs = require('node:fs')
const path = require('node:path')
const zlib = require('node:zlib')
const { fetchBuffer, fetchDay, parseCsvLine } = require('./rebuild-option-history')

const DIR = path.join(__dirname, '..', 'history')
const LANES = 3
const PAUSE_MS = 150

function savedDays(dir = DIR) {
  const index = path.join(dir, 'options-index.json')
  const extra = fs.existsSync(index) ? JSON.parse(fs.readFileSync(index, 'utf8')).files : []
  const days = new Map()
  for (const name of ['nifty-option-history.csv.gz', ...extra]) {
    const text = zlib.gunzipSync(fs.readFileSync(path.join(dir, name))).toString('utf8')
    for (const line of text.trimEnd().split('\n').slice(1)) {
      const [date, expiry, spot, , , , strike, type, close] = line.split(',')
      if (!days.has(date)) days.set(date, { spot: Number(spot), closes: new Map() })
      if (type) days.get(date).closes.set(`${expiry}|${Number(strike)}|${type}`, Number(close))
    }
  }
  return days
}

// What differs between a saved day and NSE's file for it.
function compareDay(saved, nse) {
  const out = { same: 0, wrong: [], notInNse: [], notSaved: [] }
  const left = new Map(saved.closes)
  for (const q of nse.quotes) {
    const key = `${q.expiry}|${q.strike}|${q.type}`
    if (!left.has(key)) out.notSaved.push(key)
    else if (Math.abs(left.get(key) - q.close) > 1e-9)
      out.wrong.push(`${key} saved ${left.get(key)} NSE ${q.close}`)
    else out.same += 1
    left.delete(key)
  }
  out.notInNse = [...left.keys()]
  return out
}

function parseIndexClose(text) {
  const [head, ...rows] = text.split(/\r?\n/).filter(Boolean).map(parseCsvLine)
  const close = head.findIndex((h) => /^closing index value$/i.test(h.trim()))
  const row = rows.find((r) => /^nifty 50$/i.test(r[0].trim()))
  const value = row ? Number(row[close]) : NaN
  return value > 0 ? value : null
}

async function indexClose(date) {
  const [y, m, d] = date.split('-')
  const url = `https://nsearchives.nseindia.com/content/indices/ind_close_all_${d}${m}${y}.csv`
  for (let attempt = 0; ; attempt += 1) {
    try {
      return parseIndexClose((await fetchBuffer(url)).toString('utf8'))
    } catch (error) {
      if (error.status === 404) return null
      if (attempt === 3) throw error
      await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)))
    }
  }
}

function everyDay(from, to) {
  const days = []
  for (let t = Date.parse(from); t <= Date.parse(to); t += 86400000)
    days.push(new Date(t).toISOString().slice(0, 10))
  return days
}

async function main([from, to]) {
  const saved = savedDays()
  const dates = [...saved.keys()].sort()
  const queue = everyDay(from || dates[0], to || dates.at(-1))
  const total = { days: 0, same: 0, wrong: 0, notInNse: 0, notSaved: 0 }
  const levels = []
  const missing = []
  const failed = []
  const noIndexFile = []
  await Promise.all(
    Array.from({ length: LANES }, async () => {
      for (let date = queue.shift(); date; date = queue.shift()) {
        try {
          const nse = await fetchDay(date)
          const mine = saved.get(date)
          if (nse && !mine) missing.push(`${date} NIFTY ${nse.spot}, ${nse.quotes.length} closes`)
          if (!nse && mine) failed.push(`${date}: saved, but NSE has no file`)
          if (nse && mine) {
            const r = compareDay(mine, nse)
            total.days += 1
            total.same += r.same
            for (const k of ['wrong', 'notInNse', 'notSaved']) {
              total[k] += r[k].length
              if (r[k].length) console.log(date, k, r[k].length, r[k].slice(0, 3).join(' ; '))
            }
          }
          if (nse) {
            const close = await indexClose(date)
            const level = mine ? mine.spot : nse.spot
            if (close === null) noIndexFile.push(date)
            else if (Math.abs(close - level) > 0.051)
              levels.push(`${date} ${mine ? 'saved' : 'F&O file'} ${level}, index close ${close}`)
          }
        } catch (error) {
          failed.push(`${date}: ${error.message}`)
        }
        await new Promise((resolve) => setTimeout(resolve, PAUSE_MS))
      }
    })
  )
  const list = (title, rows) =>
    console.log(`\n${title}: ${rows.length}${rows.length ? '\n  ' + rows.sort().join('\n  ') : ''}`)
  console.log('\nRESULT', JSON.stringify(total))
  list('NIFTY level differs from the index close', levels)
  list('Days NSE traded that are not saved', missing)
  list('No index file', noIndexFile)
  list('Could not be checked', failed)
  if (
    total.wrong ||
    total.notInNse ||
    total.notSaved ||
    levels.length ||
    missing.length ||
    failed.length
  )
    process.exitCode = 1
}

if (require.main === module) main(process.argv.slice(2))

module.exports = { compareDay, parseIndexClose, savedDays }
