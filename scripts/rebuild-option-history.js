'use strict'

const fs = require('node:fs')
const path = require('node:path')
const zlib = require('node:zlib')
const https = require('node:https')

const ROOT = path.join(__dirname, '..')
const DATA_DIR = path.join(ROOT, 'data')
const STAGING_DIR = path.join(DATA_DIR, 'nifty-option-daily')
const STATE_PATH = path.join(DATA_DIR, 'nifty-option-history-progress.json')
const OUTPUT_DIR = path.join(ROOT, 'history')
const OUTPUT_PATH = path.join(OUTPUT_DIR, 'nifty-option-history.csv.gz')
const META_PATH = path.join(OUTPUT_DIR, 'nifty-option-history.json')
const FROM = process.argv[2] || '2024-01-01'
// Default end = last COMPLETED IST trading day. Bhavcopy for a session is
// published in the evening IST; sampling "today" before publication 404s and
// the date was then persisted as permanently 'unavailable' (skipped forever
// without --retry-missing) — losing a real trading day.
function lastCompletedIstWeekday(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now)
  const get = (t) => parts.find((p) => p.type === t)?.value
  const date = new Date(`${get('year')}-${get('month')}-${get('day')}T00:00:00Z`)
  if (Number(get('hour')) < 18) date.setUTCDate(date.getUTCDate() - 1)
  while (date.getUTCDay() === 0 || date.getUTCDay() === 6) date.setUTCDate(date.getUTCDate() - 1)
  return date.toISOString().slice(0, 10)
}
const TO = process.argv[3] || lastCompletedIstWeekday()
const RETRY_MISSING = process.argv.includes('--retry-missing')
const DELAY_MS = 150
const BATCH_SIZE = 3
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36'

function validIso(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return false
  const date = new Date(`${value}T00:00:00Z`)
  return Number.isFinite(+date) && date.toISOString().slice(0, 10) === value
}

function weekdays(from, to) {
  const dates = []
  for (
    let date = new Date(`${from}T00:00:00Z`);
    date <= new Date(`${to}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + 1)
  ) {
    const weekday = date.getUTCDay()
    if (weekday > 0 && weekday < 6) dates.push(date.toISOString().slice(0, 10))
  }
  return dates
}

function unzipSingle(buffer) {
  let offset = 0
  while (offset + 30 <= buffer.length) {
    if (buffer.readUInt32LE(offset) !== 0x04034b50) {
      offset += 1
      continue
    }
    const method = buffer.readUInt16LE(offset + 8)
    const compressedSize = buffer.readUInt32LE(offset + 18)
    const nameLength = buffer.readUInt16LE(offset + 26)
    const extraLength = buffer.readUInt16LE(offset + 28)
    const start = offset + 30 + nameLength + extraLength
    const data = buffer.subarray(start, start + compressedSize)
    if (method === 8) return zlib.inflateRawSync(data)
    if (method === 0) return Buffer.from(data)
    throw new Error(`Unsupported ZIP compression method ${method}.`)
  }
  throw new Error('Bhavcopy ZIP contains no readable file.')
}

function fetchBuffer(url) {
  return new Promise((resolve, reject) => {
    const request = https.get(
      url,
      {
        headers: { 'User-Agent': USER_AGENT, Referer: 'https://www.nseindia.com/', Accept: '*/*' },
      },
      (response) => {
        if (response.statusCode !== 200) {
          response.resume()
          const error = new Error(`NSE archive returned HTTP ${response.statusCode}.`)
          error.status = response.statusCode
          reject(error)
          return
        }
        const chunks = []
        response.on('data', (chunk) => chunks.push(chunk))
        response.on('end', () => resolve(Buffer.concat(chunks)))
      }
    )
    request.setTimeout(30000, () => request.destroy(new Error('NSE archive request timed out.')))
    request.on('error', reject)
  })
}

function parseCsvLine(line) {
  const fields = []
  let field = ''
  let quoted = false
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i]
    if (char === '"') {
      if (quoted && line[i + 1] === '"') {
        field += '"'
        i += 1
      } else quoted = !quoted
    } else if (char === ',' && !quoted) {
      fields.push(field)
      field = ''
    } else {
      field += char
    }
  }
  fields.push(field)
  return fields
}

const BS_RATE = 0.065
function normCdf(x) {
  const ax = Math.abs(x)
  const t = 1 / (1 + 0.2316419 * ax)
  const d = 0.3989423 * Math.exp((-ax * ax) / 2)
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))))
  return x >= 0 ? 1 - p : p
}
function bsPrice(spot, strike, T, sigma, isCall) {
  if (T <= 0) return isCall ? Math.max(0, spot - strike) : Math.max(0, strike - spot)
  const d1 =
    (Math.log(spot / strike) + (BS_RATE + 0.5 * sigma * sigma) * T) / (sigma * Math.sqrt(T))
  const d2 = d1 - sigma * Math.sqrt(T)
  const disc = strike * Math.exp(-BS_RATE * T)
  return isCall
    ? spot * normCdf(d1) - disc * normCdf(d2)
    : disc * normCdf(-d2) - spot * normCdf(-d1)
}
function ivFromPrice(spot, strike, T, price, isCall) {
  if (!Number.isFinite(price) || price <= 0.05 || T <= 0) return null
  const intrinsic = isCall ? Math.max(0, spot - strike) : Math.max(0, strike - spot)
  if (price < intrinsic) return null
  let lo = 0.001,
    hi = 2.0
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2
    if (bsPrice(spot, strike, T, mid, isCall) < price) lo = mid
    else hi = mid
  }
  const iv = (lo + hi) / 2
  return iv > 0.02 && iv < 1.0 ? iv : null
}
// ATM IV (decimal) for the nearest expiry on/after the trade date, inverted
// from that expiry's ATM CE/PE closes — same convention as
// scripts/rebuild-daily-history.js. Returns { ce, pe, avg } decimals or nulls.
function atmIvForDay(spot, date, quotes) {
  const expiries = [...new Set(quotes.map((q) => q.expiry))].filter((e) => e >= date).sort()
  if (!expiries.length) return { ce: null, pe: null, avg: null }
  const expiry = expiries[0]
  const atm = Math.round(spot / 50) * 50
  const T =
    Math.max(0, (Date.parse(`${expiry}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`)) / 86400000) /
    365
  const ceQ = quotes.find((q) => q.expiry === expiry && q.strike === atm && q.type === 'CE')
  const peQ = quotes.find((q) => q.expiry === expiry && q.strike === atm && q.type === 'PE')
  const ce = ceQ ? ivFromPrice(spot, atm, T, ceQ.close, true) : null
  const pe = peQ ? ivFromPrice(spot, atm, T, peQ.close, false) : null
  const parts = [ce, pe].filter((v) => v !== null)
  return { ce, pe, avg: parts.length ? parts.reduce((a, b) => a + b, 0) / parts.length : null }
}

function parseBhavcopy(buffer, date) {
  const lines = buffer.toString('utf8').split(/\r?\n/).filter(Boolean)
  if (lines.length < 2) throw new Error(`NSE bhavcopy for ${date} is empty.`)
  const headers = parseCsvLine(lines[0]).map((value) => value.trim().toLowerCase())
  const column = (name) => headers.indexOf(name.toLowerCase())
  const symbolCol = column('TckrSymb')
  const expiryCol = column('XpryDt')
  const strikeCol = column('StrkPric')
  const typeCol = column('OptnTp')
  const closeCol = column('ClsPric')
  const spotCol = column('UndrlygPric')
  const volumeCol = column('TtlTradgVol')
  if (
    [symbolCol, expiryCol, strikeCol, typeCol, closeCol, spotCol, volumeCol].some(
      (index) => index < 0
    )
  ) {
    throw new Error(`Unsupported NSE bhavcopy columns for ${date}.`)
  }

  // Spot from VALIDATED rows only (mode of underlying values): a synthetic
  // first row must not poison the whole day. Quotes deduped by contract
  // (last wins, matching the consumer map) and expired contracts dropped.
  const byContract = new Map()
  const underlyingValues = []
  for (let i = 1; i < lines.length; i += 1) {
    const row = parseCsvLine(lines[i])
    if ((row[symbolCol] || '').trim() !== 'NIFTY') continue

    const type = (row[typeCol] || '').trim()
    const expiry = (row[expiryCol] || '').trim()
    const rawStrike = (row[strikeCol] || '').trim()
    const rawClose = (row[closeCol] || '').trim()
    const rawVolume = (row[volumeCol] || '').trim()
    const strike = Number(row[strikeCol])
    const close = Number(row[closeCol])
    const volume = Number(row[volumeCol])
    if (
      !['CE', 'PE'].includes(type) ||
      !validIso(expiry) ||
      expiry < date ||
      !rawStrike ||
      !rawClose ||
      !rawVolume ||
      !Number.isFinite(strike) ||
      strike <= 0 ||
      !Number.isFinite(close) ||
      close < 0 ||
      !Number.isFinite(volume) ||
      volume <= 0
    )
      continue
    const underlying = Number(row[spotCol])
    if (Number.isFinite(underlying) && underlying > 0) underlyingValues.push(underlying)
    byContract.set(`${expiry}|${strike}|${type}`, { expiry, strike, type, close, volume })
  }
  if (!underlyingValues.length)
    throw new Error(`No NIFTY underlying close in NSE bhavcopy for ${date}.`)
  const counts = new Map()
  for (const v of underlyingValues) counts.set(v, (counts.get(v) || 0) + 1)
  let spot = underlyingValues[0],
    bestCount = 0
  for (const [v, c] of counts)
    if (c > bestCount) {
      bestCount = c
      spot = v
    }
  const quotes = [...byContract.values()]
  return { date, spot, quotes, iv: atmIvForDay(spot, date, quotes) }
}

const HEADER = 'date,expiry,spot,iv,ce_iv,pe_iv,strike,option_type,close,volume,source'

// The CSV rows of one trading day, sorted by contract.
function dayRows({ date, spot, quotes, iv }) {
  const ivPct = (v) =>
    v === null || v === undefined || !Number.isFinite(v) ? '' : (v * 100).toFixed(2)
  const ivs = [iv?.avg, iv?.ce, iv?.pe].map(ivPct)
  if (!quotes.length) return [[date, '', spot, ...ivs, '', '', '', '', 'observed'].join(',')]
  return quotes
    .slice()
    .sort(
      (a, b) =>
        a.expiry.localeCompare(b.expiry) || a.strike - b.strike || a.type.localeCompare(b.type)
    )
    .map((q) =>
      [date, q.expiry, spot, ...ivs, q.strike, q.type, q.close, q.volume, 'observed'].join(',')
    )
}

function atomicWrite(filePath, data) {
  const temporary = `${filePath}.tmp`
  fs.writeFileSync(temporary, data)
  fs.renameSync(temporary, filePath)
}

async function fetchDay(date) {
  const ymd = date.replace(/-/g, '')
  const url = `https://nsearchives.nseindia.com/content/fo/BhavCopy_NSE_FO_0_0_0_${ymd}_F_0000.csv.zip`
  let lastError
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      return parseBhavcopy(unzipSingle(await fetchBuffer(url)), date)
    } catch (error) {
      if (error.status === 404) return null
      lastError = error
      if (error.status && error.status < 500 && error.status !== 429) break
      await new Promise((resolve) => setTimeout(resolve, 300 * (attempt + 1)))
    }
  }
  throw lastError
}

async function main() {
  if (!validIso(FROM) || !validIso(TO) || FROM > TO) {
    throw new Error(
      'Usage: node scripts/rebuild-option-history.js [fromISO] [toISO] [--retry-missing]'
    )
  }
  fs.mkdirSync(STAGING_DIR, { recursive: true })
  fs.mkdirSync(OUTPUT_DIR, { recursive: true })
  let state = { dates: {} }
  if (fs.existsSync(STATE_PATH)) state = JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'))
  state.dates = state.dates || {}
  const completedTo = lastCompletedIstWeekday()
  const dates = weekdays(FROM, TO)
  let fetched = 0,
    unavailable = 0,
    failed = 0
  const failedDates = []
  console.log(
    `NSE NIFTY options: ${FROM}..${TO} (${dates.length} weekdays). Resuming staged dates.`
  )

  for (let index = 0; index < dates.length; index += BATCH_SIZE) {
    const batch = dates.slice(index, index + BATCH_SIZE)
    await Promise.all(
      batch.map(async (date, offset) => {
        const stagedPath = path.join(STAGING_DIR, `${date}.json.gz`)
        if (fs.existsSync(stagedPath)) {
          state.dates[date] = 'fetched'
          fetched += 1
          return
        }
        if (state.dates[date] === 'unavailable' && !RETRY_MISSING) {
          unavailable += 1
          return
        }
        try {
          const result = await fetchDay(date)
          if (!result) {
            // Never persist 'unavailable' for a date whose bhavcopy may not be
            // published yet — it would be skipped forever without --retry-missing.
            if (date < completedTo) state.dates[date] = 'unavailable'
            unavailable += 1
          } else {
            atomicWrite(stagedPath, zlib.gzipSync(Buffer.from(JSON.stringify(result))))
            state.dates[date] = 'fetched'
            fetched += 1
          }
        } catch (error) {
          failed += 1
          failedDates.push(date)
          console.error(`[${index + offset + 1}/${dates.length}] ${date}: ${error.message}`)
        }
      })
    )
    atomicWrite(STATE_PATH, JSON.stringify(state))
    const completed = Math.min(index + batch.length, dates.length)
    if (completed % 25 < BATCH_SIZE || completed === dates.length) {
      console.log(
        `[${completed}/${dates.length}] fetched=${fetched} unavailable=${unavailable} failed=${failed}`
      )
    }
    await new Promise((resolve) => setTimeout(resolve, DELAY_MS))
  }

  const output = [HEADER]
  let quoteCount = 0
  const observedDates = []
  for (const date of dates) {
    const stagedPath = path.join(STAGING_DIR, `${date}.json.gz`)
    if (!fs.existsSync(stagedPath)) continue
    let day
    try {
      day = JSON.parse(zlib.gunzipSync(fs.readFileSync(stagedPath)).toString('utf8'))
      if (day.date !== date || !Number.isFinite(day.spot) || !Array.isArray(day.quotes)) {
        throw new Error('staged schema mismatch')
      }
    } catch (error) {
      // Quarantine the corrupt stage and clear its resume state so the next
      // run refetches this date instead of crashing forever.
      const corruptPath = `${stagedPath}.corrupt-${Date.now()}`
      try {
        fs.renameSync(stagedPath, corruptPath)
      } catch {
        /* best effort */
      }
      delete state.dates[date]
      atomicWrite(STATE_PATH, JSON.stringify(state))
      throw new Error(
        `Corrupt staged NSE data for ${date} (${error.message}) quarantined to ${path.basename(corruptPath)}; rerun to refetch.`
      )
    }
    observedDates.push(date)
    const rows = dayRows(day)
    output.push(...rows)
    quoteCount += day.quotes.length
  }
  // Publish ONLY when every requested date succeeded: previously a partial
  // dataset was written (metadata claiming the full range) before the throw.
  if (failed) {
    throw new Error(
      `${failed} archive dates failed (${failedDates.join(', ')}); fix the listed errors and rerun to complete the dataset. Nothing was published.`
    )
  }
  const csv = Buffer.from(`${output.join('\n')}\n`)
  atomicWrite(OUTPUT_PATH, zlib.gzipSync(csv, { level: 9 }))
  const metadata = {
    source: 'NSE F&O bhavcopy',
    priceField:
      'official daily contract close; only contracts with positive traded volume are included',
    requestedFrom: FROM,
    requestedTo: TO,
    firstObservedDate: observedDates[0] || null,
    lastObservedDate: observedDates.at(-1) || null,
    observedDates: observedDates.length,
    unavailableDates: dates.filter((date) => state.dates[date] === 'unavailable'),
    failedDates,
    optionQuotes: quoteCount,
    generatedAt: new Date().toISOString(),
  }
  atomicWrite(META_PATH, `${JSON.stringify(metadata, null, 2)}\n`)
  console.log(
    `WROTE ${OUTPUT_PATH} (${(fs.statSync(OUTPUT_PATH).size / 1024 / 1024).toFixed(2)} MiB gzip, ${quoteCount} traded closes, ${observedDates.length} observed dates).`
  )
}

if (require.main === module) {
  main().catch((error) => {
    console.error('FATAL', error.message)
    process.exitCode = 1
  })
}

module.exports = {
  HEADER,
  atomicWrite,
  dayRows,
  fetchBuffer,
  fetchDay,
  ivFromPrice,
  lastCompletedIstWeekday,
  parseBhavcopy,
  parseCsvLine,
  weekdays,
}
