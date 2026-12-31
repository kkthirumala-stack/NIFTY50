// Fetch 2025-2026 NIFTY option-chain snapshots from NSE UDiFF F&O bhavcopy.
// For each expiry date E, downloads that day's bhavcopy, extracts the real index
// spot + ATM implied vol (from the nearest liquid expiry in the file), and writes:
//   C:/Code_Project/2025-2026/chain-data.json   -> { 'YYYY-MM-DD': { spot, iv }, ... }
//   C:/Code_Project/2025-2026/chain-data.csv    -> date,expiry,spot,ce_iv,pe_iv
//
// Usage: node scripts/fetch-nifty-history.js [weekly|monthly] [fromISO] [toISO]
'use strict'
const fs = require('fs')
const path = require('path')
const zlib = require('zlib')
const https = require('https')
const http = require('http')

const OUT_DIR = 'C:/Code_Project/2025-2026'
const MODE = process.argv[2] || 'weekly'
const FROM = process.argv[3] || '2025-01-01'
const TO = process.argv[4] || '2026-12-31'

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36'

// ── Minimal single-file ZIP extractor (deflate method 8, store method 0) ──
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
          return reject(new Error('HTTP ' + res.statusCode))
        }
        const chunks = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => resolve(Buffer.concat(chunks)))
      }
    )
    req.on('error', reject)
    req.setTimeout(20000, () => {
      req.destroy(new Error('timeout'))
    })
  })
}

// Black-Scholes + erf
function normCdf(x) {
  const ax = Math.abs(x)
  const t = 1 / (1 + 0.2316419 * ax)
  const d = 0.3989423 * Math.exp((-ax * ax) / 2)
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))))
  return x >= 0 ? 1 - p : p
}
function bsPrice(spot, strike, T, sigma, isCall) {
  if (T <= 0) return isCall ? Math.max(0, spot - strike) : Math.max(0, strike - spot)
  const d1 = (Math.log(spot / strike) + 0.5 * sigma * sigma * T) / (sigma * Math.sqrt(T))
  const d2 = d1 - sigma * Math.sqrt(T)
  return isCall
    ? spot * normCdf(d1) - strike * normCdf(d2)
    : strike * normCdf(-d2) - spot * normCdf(-d1)
}
function ivFromStraddle(spot, atmStrike, straddle, T) {
  if (!isFinite(spot) || !isFinite(straddle) || straddle <= 0 || T <= 0) return null
  let lo = 0.001,
    hi = 2.0
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2
    const model = bsPrice(spot, atmStrike, T, mid, true) + bsPrice(spot, atmStrike, T, mid, false)
    if (model < straddle) lo = mid
    else hi = mid
  }
  return (lo + hi) / 2
}

// Parse one bhavcopy CSV -> { spot, iv, atm, ce, pe }
// Extracts spot (UndrlygPric) and the nearest-expiry ATM IV relative to tradeDate.
function parseBhavcopy(buf, tradeDate) {
  const text = buf.toString('utf8')
  const lines = text.split(/\r?\n/).filter((l) => l.trim())
  if (lines.length < 2) return null
  let spot = null
  const byExpiry = {} // XpryDt -> { strike: {CE, PE} }
  for (let i = 1; i < lines.length; i++) {
    const c = lines[i].split(',')
    if (c[7] !== 'NIFTY' || c[4] !== 'IDO') continue // TckrSymb, FinInstrmTp=IDO(options)
    const xpry = (c[9] || '').trim()
    if (!xpry) continue
    const strike = parseFloat(c[11])
    const opt = c[12]
    const cls = parseFloat(c[17])
    const undrly = parseFloat(c[20])
    if (!isFinite(strike) || !isFinite(undrly)) continue
    if (spot === null) spot = undrly
    if (!byExpiry[xpry]) byExpiry[xpry] = {}
    if (!byExpiry[xpry][strike]) byExpiry[xpry][strike] = {}
    if (isFinite(cls)) byExpiry[xpry][strike][opt] = cls
  }
  if (spot === null) return null
  // Pick the nearest-expiry ATM option with liquid CE+PE (3..60 DTE from tradeDate)
  const tradeMs = new Date(tradeDate + 'T00:00:00Z').getTime()
  const xprys = Object.keys(byExpiry).sort()
  for (const x of xprys) {
    const tDays = (new Date(x + 'T00:00:00Z').getTime() - tradeMs) / 86400000
    if (tDays < 3 || tDays > 60) continue
    const ks = Object.keys(byExpiry[x])
      .map(Number)
      .sort((a, b) => a - b)
    let atm = ks[0]
    for (const k of ks) if (Math.abs(k - spot) < Math.abs(atm - spot)) atm = k
    const row = byExpiry[x][atm] || {}
    const ce = row.CE,
      pe = row.PE
    if (isFinite(ce) && isFinite(pe) && ce + pe > 0) {
      const T = Math.max(1, tDays) / 365
      const iv = ivFromStraddle(spot, atm, ce + pe, T)
      if (iv && iv > 0.02 && iv < 2.0) return { spot, iv, atm, ce, pe, expiry: x, tDays }
    }
  }
  return { spot, iv: null }
}

// Generate weekly (every Tuesday) or monthly (last Tuesday) expiry dates in [from, to].
// NSE moved NIFTY weekly expiry to Tuesday from Nov 2024.
function generateExpiries(mode, fromISO, toISO) {
  const from = new Date(fromISO + 'T00:00:00Z')
  const to = new Date(toISO + 'T00:00:00Z')
  const tuesdays = []
  // Step day-by-day so weekly mode captures every Tuesday.
  const fromMs = from.getTime(),
    toMs = to.getTime()
  for (let dayMs = fromMs; dayMs <= toMs; dayMs += 86400000) {
    const d = new Date(dayMs)
    if (d.getUTCDay() === 2) tuesdays.push(new Date(d)) // 2 = Tuesday
  }
  if (mode === 'monthly') {
    // Keep only the last Tuesday of each month.
    const byMonth = {}
    tuesdays.forEach((t) => {
      byMonth[t.getUTCFullYear() + '-' + t.getUTCMonth()] = t
    })
    return Object.values(byMonth)
      .map((t) => t.toISOString().slice(0, 10))
      .sort()
  }
  return tuesdays.map((t) => t.toISOString().slice(0, 10))
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true })
  const expiries = generateExpiries(MODE, FROM, TO)
  console.log(`Mode=${MODE} dates=${expiries.length} from=${FROM} to=${TO}`)

  const result = {}
  const csvLines = ['date,expiry,spot,ce_iv,pe_iv']
  let ok = 0,
    fail = 0

  for (const E of expiries) {
    const ymd = E.replace(/-/g, '')
    const url = `https://nsearchives.nseindia.com/content/fo/BhavCopy_NSE_FO_0_0_0_${ymd}_F_0000.csv.zip`
    process.stdout.write(`[${ok + fail + 1}/${expiries.length}] ${E} ... `)
    try {
      const buf = await fetchBuffer(url)
      const csv = unzipSingle(buf)
      const snap = parseBhavcopy(csv, E)
      if (!snap || !isFinite(snap.spot) || snap.spot <= 0)
        throw new Error('no NIFTY spot in bhavcopy')
      const ivPct = snap.iv ? (snap.iv * 100).toFixed(2) : ''
      result[E] = { spot: snap.spot, iv: snap.iv || null, atm: snap.atm, ce: snap.ce, pe: snap.pe }
      csvLines.push(`${E},${E},${snap.spot},${ivPct},${ivPct}`)
      ok++
      console.log(`OK spot=${snap.spot} iv=${ivPct}%`)
    } catch (e) {
      fail++
      console.log('SKIP ' + e.message)
    }
    await new Promise((r) => setTimeout(r, 250))
  }

  const jsonPath = path.join(OUT_DIR, 'chain-data.json')
  const csvPath = path.join(OUT_DIR, 'chain-data.csv')
  fs.writeFileSync(jsonPath, JSON.stringify(result, null, 2))
  fs.writeFileSync(csvPath, csvLines.join('\n'))
  console.log(`\nWROTE ${jsonPath} (${Object.keys(result).length} snapshots) and ${csvPath}`)
  console.log(`DONE ok=${ok} skip=${fail}`)
}

main().catch((e) => {
  console.error('FATAL', e)
  process.exit(1)
})
