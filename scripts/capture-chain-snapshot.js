'use strict'
/**
 * capture-chain-snapshot.js — save ONE compact daily NIFTY option-chain snapshot.
 *
 * Purpose: every backtest mark in the builder is a Black-Scholes model price
 * because chain-data-daily.csv has spot + IV only — no real per-strike option
 * quotes. Historical quotes for 2025-01-08 → 2026-11-27 CANNOT be recovered
 * and are NOT fabricated here. From now on this script captures the live
 * chain each trading day so FUTURE backtests replay real LTPs where a
 * snapshot exists for that date (the simulator falls back to model prices
 * for dates with no snapshot — see backtest-core.js quotesFromSnapshots).
 *
 * Source: Cloudflare Worker /api/option-chain?symbol=NIFTY — the server fetches
 * NSE directly (this VM gets 403 from NSE, the Worker does not). Gives the NSE
 * snapshot timestamp (the true trading date), the spot, and the nearest
 * expiry's chain: 149 strikes, each with CE/PE lastPrice + impliedVolatility.
 * There is NO Yahoo fallback: Yahoo has no option chain. If the Worker fails,
 * the run fails (exit 1) and nothing is written.
 *
 * Storage: one compact JSON file per trading day under snapshots/
 * (snapshots/2026-11-27.json), plus snapshots/index.json (sorted list of
 * captured dates, rebuilt from the directory if missing/corrupt). One file
 * per day — not a single append-only file — because idempotency is then a
 * plain file-existence check, the builder can fetch exactly the dates in a
 * scenario window by name, and each file is one auditable trading day.
 * File format: { date, spot, expiry, strikes: [{ strike, ceLtp, ceIv,
 * peLtp, peIv }] } — only the fields the simulator needs, nothing else.
 * Only the NEAREST expiry is captured (what the API returns). A 45-DTE
 * trade therefore gets real marks only once its expiry becomes the nearest
 * one (its final week) and for 7-DTE trades throughout; longer-dated legs
 * still model-price. The per-row quoteSource flag ('real' | 'model' |
 * 'mixed') makes that visible instead of hiding it.
 *
 * Safety rules — a snapshot is NEVER fabricated for a closed-market day:
 *   - Weekend (Sat/Sun IST)            -> skip, log why.
 *   - Snapshot date already captured  -> skip (idempotent).
 *   - Snapshot date != target date     -> skip (holiday / stale snapshot),
 *     except the append-script rule: a weekday run whose snapshot is newer
 *     than the last captured date saves the snapshot under ITS OWN date
 *     (the file is keyed by the verified snapshot date, never the wall clock).
 *   - --date YYYY-MM-DD only ever saves that exact date (testing/re-runs);
 *     any other snapshot date is refused, so a backfill can never attach
 *     today's chain to a past date.
 *
 * Usage:
 *   node scripts/capture-chain-snapshot.js [--dry-run] [--date YYYY-MM-DD]
 *   NIFTY_API_BASE=https://...   (override the Worker base URL, for testing; NIFTY_RENDER_BASE still honoured)
 *
 * Exit codes: 0 = ok / skipped with a logged reason, 1 = error (fetch failed
 * or data invalid — nothing written).
 *
 * Suggested schedule: weekdays 06:00 EST = 16:30 IST (market closes 15:30 IST),
 * in the same cron run as append-daily-close.js. Snapshots reach the live
 * site only after they are committed to GitHub (weekly batch commit, same
 * as the CSV) — and the server must serve /snapshots/<date>.json (see
 * Nifty_Option_Chain_Server.js).
 */
const fs = require('node:fs')
const path = require('node:path')

const API_BASE =
  process.env.NIFTY_API_BASE ||
  process.env.NIFTY_RENDER_BASE ||
  'https://nifty-api.kkthirumala.workers.dev'
const SNAP_DIR = path.join(__dirname, '..', 'snapshots')
const INDEX_PATH = path.join(SNAP_DIR, 'index.json')
const LOG_PATH = path.join(__dirname, 'capture-chain-snapshot.log')
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36'
const FETCH_TIMEOUT_MS = 20_000
const DRY_RUN = process.argv.includes('--dry-run')
const DATE_ARG = (() => {
  const i = process.argv.indexOf('--date')
  return i >= 0 ? process.argv[i + 1] : null
})()

// ── date helpers (all dates are ISO YYYY-MM-DD; weekdays computed in UTC) ──
function istToday() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date())
}
function weekdayUtc(iso) {
  return new Date(iso + 'T00:00:00Z').getUTCDay()
} // 0 Sun … 6 Sat
function isWeekend(iso) {
  const d = weekdayUtc(iso)
  return d === 0 || d === 6
}
function isValidIso(iso) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso || '')) return false
  const d = new Date(iso + 'T00:00:00Z')
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso
}
const NSE_MONTHS = {
  Jan: '01',
  Feb: '02',
  Mar: '03',
  Apr: '04',
  May: '05',
  Jun: '06',
  Jul: '07',
  Aug: '08',
  Sep: '09',
  Oct: '10',
  Nov: '11',
  Dec: '12',
}
function parseNseTimestamp(ts) {
  // NSE format: "27-Nov-2026 15:40:00" -> "2026-11-27"
  const m = /^(\d{2})-([A-Za-z]{3})-(\d{4})/.exec(String(ts || '').trim())
  if (!m || !NSE_MONTHS[m[2]]) return null
  const iso = `${m[3]}-${NSE_MONTHS[m[2]]}-${m[1]}`
  return isValidIso(iso) ? iso : null
}
function parseNseDate(d) {
  // NSE expiry format: "01-Dec-2026" -> "2026-12-01"
  return parseNseTimestamp(d)
}

// ── logging (console + scripts/capture-chain-snapshot.log) ──
function log(level, msg) {
  const line = `[${new Date().toISOString()}] [IST ${istToday()}] ${level} ${msg}`
  console.log(line)
  try {
    fs.appendFileSync(LOG_PATH, line + '\n')
  } catch (e) {
    console.error('Could not write log file:', e.message)
  }
}

// ── HTTP ──
async function fetchJson(url, label) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
  try {
    const res = await fetch(url, {
      headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
      signal: controller.signal,
    })
    if (!res.ok) throw new Error(`${label} returned HTTP ${res.status}`)
    return await res.json()
  } finally {
    clearTimeout(timer)
  }
}

// ── snapshots on disk ──
function capturedDates() {
  if (!fs.existsSync(SNAP_DIR)) return []
  return fs
    .readdirSync(SNAP_DIR)
    .filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
    .map((f) => f.slice(0, 10))
    .sort()
}
function writeIndex(dates) {
  fs.mkdirSync(SNAP_DIR, { recursive: true })
  fs.writeFileSync(INDEX_PATH, JSON.stringify(dates, null, 2) + '\n')
}

// ── Sources ──
async function fetchChainFromWorker() {
  const data = await fetchJson(
    `${API_BASE}/api/option-chain?symbol=NIFTY`,
    'Worker /api/option-chain'
  )
  const rec = data && data.records
  if (
    !rec ||
    typeof rec.underlyingValue !== 'number' ||
    !Array.isArray(rec.data) ||
    !rec.data.length
  ) {
    throw new Error('Worker /api/option-chain returned no usable chain')
  }
  const spot = Number(rec.underlyingValue)
  const snapshotDate = parseNseTimestamp(rec.timestamp)
  if (!Number.isFinite(spot) || spot <= 0) throw new Error('Worker chain has no valid spot')
  if (!snapshotDate)
    throw new Error(`Worker chain timestamp not parseable: ${JSON.stringify(rec.timestamp)}`)
  const expiry = parseNseDate(rec.data[0] && (rec.data[0].expiryDate || rec.data[0].expiryDates))
  if (!expiry)
    throw new Error(
      `Worker chain expiry not parseable: ${JSON.stringify(rec.data[0] && (rec.data[0].expiryDate || rec.data[0].expiryDates))}`
    )
  const strikes = []
  for (const row of rec.data) {
    const strike = Number(row.strikePrice)
    if (!Number.isFinite(strike) || strike <= 0) continue
    const num = (v) => {
      // Number(null) is 0 — a missing LTP/IV must stay null, not become 0
      // (0 itself is a legitimate LTP for a worthless option).
      if (v === null || v === undefined || v === '') return null
      const n = Number(v)
      return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null
    }
    strikes.push({
      strike,
      ceLtp: num(row.CE && row.CE.lastPrice),
      ceIv: num(row.CE && row.CE.impliedVolatility),
      peLtp: num(row.PE && row.PE.lastPrice),
      peIv: num(row.PE && row.PE.impliedVolatility),
    })
  }
  strikes.sort((a, b) => a.strike - b.strike)
  if (!strikes.length) throw new Error('Worker chain has no usable strikes')
  return { date: snapshotDate, spot, expiry, strikes }
}

// ── main ──
async function main() {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    console.log('Usage: node scripts/capture-chain-snapshot.js [--dry-run] [--date YYYY-MM-DD]')
    console.log(
      'Saves one compact daily NIFTY option-chain snapshot under snapshots/<date>.json. --dry-run changes nothing.'
    )
    return 0
  }
  if (DATE_ARG && !isValidIso(DATE_ARG)) {
    log('ERROR', `--date must be YYYY-MM-DD, got ${JSON.stringify(DATE_ARG)}`)
    return 1
  }
  const targetDate = DATE_ARG || istToday()
  log(
    'INFO',
    `run start (target ${targetDate}${DRY_RUN ? ', DRY-RUN' : ''}${DATE_ARG ? ', explicit --date' : ''})`
  )

  const existing = capturedDates()
  const lastDate = existing.length ? existing[existing.length - 1] : null
  log('INFO', `snapshots on disk: ${existing.length}${lastDate ? `, last ${lastDate}` : ''}`)

  if (isWeekend(targetDate)) {
    log('SKIP', `${targetDate} is a weekend (IST) — market closed, nothing captured.`)
    return 0
  }
  if (existing.includes(targetDate)) {
    log('SKIP', `${targetDate} already captured — nothing written (idempotent).`)
    return 0
  }

  // No Yahoo fallback: Yahoo has no option chain. A Worker failure fails the run.
  let snap
  try {
    snap = await fetchChainFromWorker()
    log(
      'INFO',
      `Worker chain: spot ${snap.spot}, snapshot ${snap.date}, expiry ${snap.expiry}, ${snap.strikes.length} strikes`
    )
  } catch (e) {
    log('ERROR', `Worker /api/option-chain failed (${e.message}) — nothing captured.`)
    return 1
  }

  // The snapshot date — never the wall-clock date — is what gets saved.
  // This is what stops a holiday/weekend run from fabricating a file.
  if (snap.date !== targetDate) {
    if (DATE_ARG) {
      log(
        'SKIP',
        `latest verified chain is ${snap.date}, not requested ${DATE_ARG} — nothing captured.`
      )
      return 0
    }
    if (snap.date <= (lastDate || '')) {
      log(
        'SKIP',
        `no new chain: latest verified snapshot ${snap.date} is already captured (last ${lastDate}). Market was likely closed — nothing captured.`
      )
      return 0
    }
    if (isWeekend(snap.date)) {
      log(
        'SKIP',
        `latest verified snapshot ${snap.date} is a weekend — refusing to capture. Nothing captured.`
      )
      return 0
    }
    // Snapshot is newer than the last captured date but not today (e.g. a
    // late run, or the cron missed a day). Save it under ITS OWN date —
    // never today's date with the snapshot's prices.
    log(
      'WARN',
      `target ${targetDate} has no verified chain yet; capturing the latest verified chain ${snap.date} instead.`
    )
  }
  const effectiveDate = snap.date
  if (existing.includes(effectiveDate)) {
    log('SKIP', `${effectiveDate} already captured — nothing written (idempotent).`)
    return 0
  }

  const payload = {
    date: effectiveDate,
    spot: snap.spot,
    expiry: snap.expiry,
    strikes: snap.strikes,
  }
  const text = JSON.stringify(payload)
  const fileName = `${effectiveDate}.json`

  if (DRY_RUN) {
    log(
      'DRY-RUN',
      `would save snapshots/${fileName} (${snap.strikes.length} strikes, ${text.length} bytes, spot ${snap.spot}, expiry ${snap.expiry})`
    )
    return 0
  }
  fs.mkdirSync(SNAP_DIR, { recursive: true })
  fs.writeFileSync(path.join(SNAP_DIR, fileName), text + '\n')
  // Keep the index in step; rebuild from the directory if it was missing/corrupt.
  let index = []
  try {
    const parsed = JSON.parse(fs.readFileSync(INDEX_PATH, 'utf8'))
    if (Array.isArray(parsed)) index = parsed.filter(isValidIso)
  } catch (e) {
    /* missing or corrupt — rebuild below */
  }
  const merged = [...new Set([...index, ...capturedDates()])].sort()
  writeIndex(merged)
  log(
    'CAPTURED',
    `snapshots/${fileName} (${snap.strikes.length} strikes, ${text.length} bytes, spot ${snap.spot}, expiry ${snap.expiry})`
  )
  return 0
}

main()
  .then((code) => {
    process.exitCode = code
  })
  .catch((e) => {
    log('ERROR', `unexpected failure: ${e && e.stack ? e.stack.split('\n')[0] : e}`)
    process.exitCode = 1
  })
