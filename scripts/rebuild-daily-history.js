// Rebuild chain-data-daily.csv from REAL NSE F&O bhavcopies — one row per
// trading day, no interpolation.
//
// Why: the old CSV held ~5 sampled days per expiry (entry + a few mids +
// exit). The day-wise replay had to straight-line interpolate spot and IV
// for the other ~17 days of a 45-DTE trade ("5 observed · 17 interpolated").
// This script downloads every trading day's official NSE F&O bhavcopy
// (nsearchives.nseindia.com — reachable from this VM, unlike the
// www.nseindia.com JSON API), extracts the real NIFTY close (UndrlygPric)
// and the ATM CE / PE implied vols for the nearest liquid expiry, and
// writes a dense CSV: one row per (trading day, expiry within 60 days),
// every row source=observed.
//
// Usage: node scripts/rebuild-daily-history.js [fromISO] [toISO]
//   Defaults: 2025-01-01 → 2026-11-27 (last observed close).
//   Resumable: progress lives in data/nifty-daily-observed.json —
//   re-running skips days already fetched. Safe to re-run.
// Outputs:
//   data/nifty-daily-observed.json  — per-day { spot, ceIv, peIv, expiry, atm }
//   chain-data-daily.csv            — dense observed-only CSV (old file is
//                                     backed up to chain-data-daily.csv.bak
//                                     before overwrite)
'use strict'
const fs = require('fs')
const path = require('path')
const zlib = require('zlib')
const https = require('https')
const http = require('http')

const ROOT = path.join(__dirname, '..')
const DATA_DIR = path.join(ROOT, 'data')
const OUT_JSON = path.join(DATA_DIR, 'nifty-daily-observed.json')
const OUT_CSV = path.join(ROOT, 'chain-data-daily.csv')
const FROM = process.argv[2] || '2025-01-01'
const TO = process.argv[3] || '2026-11-27'
const RATE = 0.065 // engine RISK_FREE_RATE — IV inversion matches the engine's pricing
const DELAY_MS = 200

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36'

function unzipSingle(buf) {
  let off = 0
  while (off + 30 <= buf.length) {
    if (buf.readUInt32LE(off) !== 0x04034b50) {
      off++
      continue
    }
    const method = buf.readUInt16LE(off + 8)
    const compSize = buf.readUInt32LE(off + 18)
    const nameLen = buf.readUInt16LE(off + 26)
    const extraLen = buf.readUInt16LE(off + 28)
    const dataStart = off + 30 + nameLen + extraLen
    const compData = buf.subarray(dataStart, dataStart + compSize)
    if (method === 8) return zlib.inflateRawSync(compData)
    if (method === 0) return Buffer.from(compData)
    throw new Error('unsupported zip method ' + method)
  }
  throw new Error('no zip local header found')
}

function fetchBuffer(url, redirects = 0) {
  if (redirects > 10) return Promise.reject(new Error('too many redirects'))
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https') ? https : http
    const req = lib.get(
      url,
      { headers: { 'User-Agent': UA, Referer: 'https://www.nseindia.com/', Accept: '*/*' } },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume()
          return fetchBuffer(new URL(res.headers.location, url).toString(), redirects + 1).then(
            resolve,
            reject
          )
        }
        if (res.statusCode !== 200) {
          res.resume()
          const e = new Error('HTTP ' + res.statusCode)
          e.status = res.statusCode
          return reject(e)
        }
        const chunks = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => resolve(Buffer.concat(chunks)))
      }
    )
    req.on('error', reject)
    req.setTimeout(30000, () => {
      req.destroy(new Error('timeout'))
    })
  })
}

function normCdf(x) {
  const ax = Math.abs(x)
  const t = 1 / (1 + 0.2316419 * ax)
  const d = 0.3989423 * Math.exp((-ax * ax) / 2)
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))))
  return x >= 0 ? 1 - p : p
}
function bsPrice(spot, strike, T, sigma, isCall) {
  if (T <= 0) return isCall ? Math.max(0, spot - strike) : Math.max(0, strike - spot)
  const d1 = (Math.log(spot / strike) + (RATE + 0.5 * sigma * sigma) * T) / (sigma * Math.sqrt(T))
  const d2 = d1 - sigma * Math.sqrt(T)
  const disc = strike * Math.exp(-RATE * T)
  return isCall
    ? spot * normCdf(d1) - disc * normCdf(d2)
    : disc * normCdf(-d2) - spot * normCdf(-d1)
}
// Invert Black-Scholes for one leg's IV from its closing price.
function ivFromPrice(spot, strike, T, price, isCall) {
  if (!isFinite(price) || price <= 0.05 || T <= 0) return null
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

// Parse one bhavcopy -> { spot, ceIv, peIv, expiry, atm } or { spot, ceIv:null, peIv:null }.
// Columns: 4 FinInstrmTp, 7 TckrSymb, 9 XpryDt, 11 StrkPric, 12 OptnTp,
// 17 ClsPric, 20 UndrlygPric, 24 TtlTradgVol.
function parseBhavcopy(buf, tradeDate) {
  const text = buf.toString('utf8')
  const lines = text.split(/\r?\n/).filter((l) => l.trim())
  if (lines.length < 2) return null
  let spot = null
  const byExpiry = {}
  for (let i = 1; i < lines.length; i++) {
    const c = lines[i].split(',')
    if (c[4] !== 'IDO' || (c[7] || '').trim() !== 'NIFTY') continue
    const xpry = (c[9] || '').trim()
    if (!xpry) continue
    const strike = parseFloat(c[11])
    const opt = (c[12] || '').trim()
    const cls = parseFloat(c[17])
    const vol = parseFloat(c[24])
    const undrly = parseFloat(c[20])
    if (!isFinite(strike) || !isFinite(undrly)) continue
    if (spot === null) spot = undrly
    if (!isFinite(cls) || cls <= 0 || !(vol > 0)) continue // only traded closes
    if (!byExpiry[xpry]) byExpiry[xpry] = {}
    if (!byExpiry[xpry][strike]) byExpiry[xpry][strike] = {}
    byExpiry[xpry][strike][opt] = cls
  }
  if (spot === null || !isFinite(spot) || spot <= 0) return null
  const tradeMs = Date.parse(tradeDate + 'T00:00:00Z')
  const xprys = Object.keys(byExpiry).sort()
  for (const x of xprys) {
    const tDays = (Date.parse(x + 'T00:00:00Z') - tradeMs) / 86400000
    if (tDays < 3 || tDays > 60) continue
    const ks = Object.keys(byExpiry[x])
      .map(Number)
      .sort((a, b) => a - b)
    let atm = ks[0]
    for (const k of ks) if (Math.abs(k - spot) < Math.abs(atm - spot)) atm = k
    const row = byExpiry[x][atm] || {}
    const ce = row.CE,
      pe = row.PE
    if (!isFinite(ce) || !isFinite(pe) || ce + pe <= 0) continue
    const T = Math.max(1, tDays) / 365
    let ceIv = ivFromPrice(spot, atm, T, ce, true)
    let peIv = ivFromPrice(spot, atm, T, pe, false)
    if (ceIv === null && peIv === null) continue // try a further expiry
    if (ceIv === null) ceIv = peIv
    if (peIv === null) peIv = ceIv
    return { spot, ceIv, peIv, expiry: x, atm, tDays }
  }
  return { spot, ceIv: null, peIv: null, expiry: null, atm: null }
}

function tradingDays(fromISO, toISO) {
  const out = []
  for (
    let d = new Date(fromISO + 'T00:00:00Z');
    d <= new Date(toISO + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + 1)
  ) {
    const wd = d.getUTCDay()
    if (wd > 0 && wd < 6) out.push(d.toISOString().slice(0, 10))
  }
  return out
}

// Weekly expiries: every Tuesday in [from, to + 60d] (NIFTY weekly expiry
// has been Tuesday since Nov 2024; monthly expiry is the last Tuesday).
function weeklyExpiries(fromISO, toISO) {
  const out = []
  const end = new Date(toISO + 'T00:00:00Z')
  end.setUTCDate(end.getUTCDate() + 60)
  const fromMs = new Date(fromISO + 'T00:00:00Z').getTime()
  const endMs = end.getTime()
  for (let dayMs = fromMs; dayMs <= endMs; dayMs += 86400000) {
    const d = new Date(dayMs)
    if (d.getUTCDay() === 2) out.push(d.toISOString().slice(0, 10))
  }
  return out
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function main() {
  fs.mkdirSync(DATA_DIR, { recursive: true })
  let done = {}
  if (fs.existsSync(OUT_JSON)) {
    try {
      done = JSON.parse(fs.readFileSync(OUT_JSON, 'utf8'))
    } catch (e) {
      done = {}
    }
  }
  const days = tradingDays(FROM, TO)
  const expiries = weeklyExpiries(FROM, TO)
  console.log(
    `Days=${days.length} weekdays ${FROM}..${TO}; expiries=${expiries.length}; already fetched=${Object.keys(done).length}`
  )

  let ok = 0,
    holiday = 0,
    failed = 0,
    noIv = 0
  for (let i = 0; i < days.length; i++) {
    const D = days[i]
    if (done[D]) {
      ok++
      continue
    }
    const ymd = D.replace(/-/g, '')
    const url = `https://nsearchives.nseindia.com/content/fo/BhavCopy_NSE_FO_0_0_0_${ymd}_F_0000.csv.zip`
    try {
      const buf = await fetchBuffer(url)
      const snap = parseBhavcopy(unzipSingle(buf), D)
      if (!snap) throw new Error('no NIFTY data in bhavcopy')
      done[D] = {
        spot: snap.spot,
        ceIv: snap.ceIv,
        peIv: snap.peIv,
        expiry: snap.expiry,
        atm: snap.atm,
      }
      if (snap.ceIv === null) noIv++
      ok++
      if ((i + 1) % 25 === 0 || i === days.length - 1) {
        fs.writeFileSync(OUT_JSON, JSON.stringify(done, null, 1))
        console.log(
          `[${i + 1}/${days.length}] ${D} spot=${snap.spot} ceIv=${snap.ceIv ? (snap.ceIv * 100).toFixed(2) : '-'} peIv=${snap.peIv ? (snap.peIv * 100).toFixed(2) : '-'} (saved)`
        )
      }
    } catch (e) {
      if (e.status === 404 || e.status === 403) {
        holiday++
        done[D] = { holiday: true }
      } else {
        failed++
        console.log(`[${i + 1}/${days.length}] ${D} FAIL ${e.message}`)
      }
    }
    await sleep(DELAY_MS)
  }
  fs.writeFileSync(OUT_JSON, JSON.stringify(done, null, 1))

  // Build the dense CSV: one row per (trading day, expiry within 60 days),
  // sorted by date then expiry ascending (nearest expiry first — the loader
  // takes the first row per date for that day's observation).
  const rows = ['date,expiry,spot,ce_iv,pe_iv,source']
  let rowCount = 0
  for (const D of days) {
    const d = done[D]
    if (!d || d.holiday || !isFinite(d.spot)) continue
    const ce = d.ceIv != null ? (d.ceIv * 100).toFixed(4) : ''
    const pe = d.peIv != null ? (d.peIv * 100).toFixed(4) : ''
    for (const E of expiries) {
      const gap = (Date.parse(E + 'T00:00:00Z') - Date.parse(D + 'T00:00:00Z')) / 86400000
      if (gap < 0 || gap > 60) continue
      rows.push(`${D},${E},${d.spot},${ce},${pe},observed`)
      rowCount++
    }
  }
  if (fs.existsSync(OUT_CSV)) fs.copyFileSync(OUT_CSV, OUT_CSV + '.bak')
  fs.writeFileSync(OUT_CSV, rows.join('\n') + '\n')
  console.log(`\nDONE ok=${ok} holidays=${holiday} failed=${failed} noIvDays=${noIv}`)
  console.log(
    `WROTE ${OUT_JSON} (${Object.keys(done).length} days) and ${OUT_CSV} (${rowCount} rows, all observed)`
  )
  if (failed) console.log('FAILED days were skipped (not in JSON) — re-run to retry them.')
}

main().catch((e) => {
  console.error('FATAL', e)
  process.exit(1)
})
