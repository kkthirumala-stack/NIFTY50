'use strict'
/**
 * append-daily-close.js — append ONE true observed daily close to chain-data-daily.csv.
 *
 * Purpose: chain-data-daily.csv holds real NSE closes only (4,047 rows,
 * 2025-01-01 to 2026-12-04; 4,045 observed + 1 carried — the 4-Dec row's
 * IVs were carried from 3 Dec because the chain timed out). This script
 * appends each new trading day's REAL close (source=observed, or
 * source=carried when the spot is real but the IVs had to fall back to the
 * previous observed row) so the file never goes stale.
 * Day-by-day backtests then replay real closes instead of smoothed values.
 *
 * Sources (in order):
 *   1. Cloudflare Worker /api/option-chain?symbol=NIFTY — the server fetches NSE
 *      directly (this VM gets 403 from NSE, the Worker does not). Gives spot,
 *      the NSE snapshot timestamp (the true trading date) and ATM CE/PE IVs.
 *   2. Fallback: Yahoo Finance daily chart for ^NSEI (direct, verified 200 from
 *      this VM). Gives the close + the bar date (the true trading date). IVs
 *      fall back to the previous observed row's IVs and the fallback is logged.
 *      (The server's /api/quote is NOT used as the fallback: it returns no
 *      timestamp, so it cannot prove the market actually traded that day.)
 *
 * Safety rules — a row is NEVER fabricated for a closed-market day:
 *   - Weekend (Sat/Sun IST)            -> skip, log why.
 *   - Snapshot date already in the CSV -> skip (idempotent).
 *   - Snapshot date != target date     -> skip (holiday / stale snapshot).
 *   - A run that missed a day only ever appends the LATEST verified close;
 *     missed trading days are logged as a gap, never invented. Backfill them
 *     with the NSE bhavcopy script (scripts/fetch-nifty-history.js).
 *   - --date YYYY-MM-DD only ever appends that exact date (testing/re-runs);
 *     any other snapshot date is refused, so a backfill can never attach
 *     today's spot to a past date.
 *
 * Usage:
 *   node scripts/append-daily-close.js [--dry-run] [--date YYYY-MM-DD]
 *   NIFTY_API_BASE=https://...   (override the Worker base URL, for testing; NIFTY_RENDER_BASE still honoured)
 *
 * Exit codes: 0 = ok / skipped with a logged reason, 1 = error (fetch failed
 * or data invalid — nothing appended).
 *
 * Suggested schedule: weekdays 06:00 EST = 16:30 IST (market closes 15:30 IST).
 * The live site serves the repo CSV, so appended rows reach the live site only after
 * the CSV is committed to GitHub (see the report for the weekly-commit plan).
 */
const fs = require('node:fs')
const path = require('node:path')

const API_BASE =
  process.env.NIFTY_API_BASE ||
  process.env.NIFTY_RENDER_BASE ||
  'https://nifty-api.kkthirumala.workers.dev'
const CSV_PATH = path.join(__dirname, '..', 'chain-data-daily.csv')
const LOG_PATH = path.join(__dirname, 'append-daily-close.log')
const YAHOO_CHART_URL =
  'https://query1.finance.yahoo.com/v8/finance/chart/%5ENSEI?range=5d&interval=1d'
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
function istDateOf(epochMs) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(epochMs))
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
function shiftDay(iso, n) {
  const d = new Date(iso + 'T00:00:00Z')
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}
function nextTuesdayOnOrAfter(iso) {
  let d = iso
  while (weekdayUtc(d) !== 2) d = shiftDay(d, 1) // 2 = Tuesday (NIFTY weeklies)
  return d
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

// ── logging (console + scripts/append-daily-close.log) ──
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

// ── CSV ──
function readCsv() {
  const text = fs.readFileSync(CSV_PATH, 'utf8')
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
  const header = lines[0]
  if (!/^date,expiry,spot,ce_iv,pe_iv,source$/i.test(header)) {
    throw new Error(`Unexpected CSV header: ${header}`)
  }
  const rows = []
  for (const line of lines.slice(1)) {
    const [date, expiry, spot, ceIv, peIv, source] = line.split(',').map((s) => (s || '').trim())
    if (!isValidIso(date)) continue
    rows.push({ date, expiry, spot, ceIv, peIv, source: (source || '').toLowerCase() })
  }
  rows.sort((a, b) => a.date.localeCompare(b.date))
  return { rows, endsWithNewline: text.endsWith('\n') }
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
  const atm = Math.round(spot / 50) * 50
  let atmRow = rec.data.find((r) => Number(r.strikePrice) === atm)
  if (!atmRow) {
    atmRow = rec.data
      .filter((r) => Number.isFinite(Number(r.strikePrice)))
      .sort((a, b) => Math.abs(a.strikePrice - atm) - Math.abs(b.strikePrice - atm))[0]
  }
  const ceIv = atmRow ? Number(atmRow.CE && atmRow.CE.impliedVolatility) : NaN
  const peIv = atmRow ? Number(atmRow.PE && atmRow.PE.impliedVolatility) : NaN
  return {
    source: 'worker-chain',
    spot,
    snapshotDate,
    ceIv: Number.isFinite(ceIv) && ceIv > 0 ? ceIv : null,
    peIv: Number.isFinite(peIv) && peIv > 0 ? peIv : null,
  }
}

async function fetchCloseFromYahoo() {
  const data = await fetchJson(YAHOO_CHART_URL, 'Yahoo chart ^NSEI')
  const result = data && data.chart && data.chart.result && data.chart.result[0]
  const stamps = result && result.timestamp
  const closes =
    result &&
    result.indicators &&
    result.indicators.quote &&
    result.indicators.quote[0] &&
    result.indicators.quote[0].close
  if (!Array.isArray(stamps) || !Array.isArray(closes) || !stamps.length) {
    throw new Error('Yahoo chart returned no daily bars')
  }
  for (let i = stamps.length - 1; i >= 0; i--) {
    const close = Number(closes[i])
    if (!Number.isFinite(close) || close <= 0) continue
    const barDate = istDateOf(stamps[i] * 1000)
    return { source: 'yahoo', spot: close, snapshotDate: barDate, ceIv: null, peIv: null }
  }
  throw new Error('Yahoo chart has no valid close')
}

// ── main ──
async function main() {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    console.log('Usage: node scripts/append-daily-close.js [--dry-run] [--date YYYY-MM-DD]')
    console.log(
      'Appends one true observed daily close to chain-data-daily.csv. --dry-run changes nothing.'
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

  const { rows, endsWithNewline } = readCsv()
  const dates = new Set(rows.map((r) => r.date))
  const lastDate = rows.length ? rows[rows.length - 1].date : null
  const lastObservedDate = [...rows].reverse().find((r) => r.source === 'observed')?.date || null
  // First row of that date: parseCsv keeps the first row per date (the CSV has
  // a duplicate 2026-11-17 pair), so the fallback IVs must match it.
  const lastObserved = lastObservedDate ? rows.find((r) => r.date === lastObservedDate) : null
  log(
    'INFO',
    `CSV has ${rows.length} rows, last date ${lastDate}, last observed ${lastObserved ? lastObserved.date : 'none'}`
  )

  if (isWeekend(targetDate)) {
    log('SKIP', `${targetDate} is a weekend (IST) — market closed, nothing appended.`)
    return 0
  }
  if (dates.has(targetDate)) {
    log('SKIP', `${targetDate} already present in the CSV — nothing appended (idempotent).`)
    return 0
  }

  // Fetch the latest verified close. Primary: Worker/NSE chain. Fallback: Yahoo.
  let snap = null
  try {
    snap = await fetchChainFromWorker()
    log(
      'INFO',
      `Worker chain: spot ${snap.spot}, snapshot ${snap.snapshotDate}, ATM IV CE ${snap.ceIv ?? 'n/a'} / PE ${snap.peIv ?? 'n/a'}`
    )
  } catch (e) {
    log('WARN', `Worker /api/option-chain failed (${e.message}) — falling back to Yahoo.`)
    try {
      snap = await fetchCloseFromYahoo()
      log(
        'INFO',
        `Yahoo fallback: spot ${snap.spot}, last bar ${snap.snapshotDate} (IVs will fall back to previous observed row).`
      )
    } catch (e2) {
      log('ERROR', `Yahoo fallback also failed (${e2.message}) — nothing appended.`)
      return 1
    }
  }

  // The snapshot date — never the wall-clock date — is what gets appended.
  // This is what stops a holiday/weekend run from fabricating a row.
  if (snap.snapshotDate !== targetDate) {
    if (DATE_ARG) {
      log(
        'SKIP',
        `latest verified close is ${snap.snapshotDate}, not requested ${DATE_ARG} — historical backfill is not supported by this script (use scripts/fetch-nifty-history.js). Nothing appended.`
      )
      return 0
    }
    if (snap.snapshotDate <= lastDate) {
      log(
        'SKIP',
        `no new close: latest verified snapshot ${snap.snapshotDate} is already covered (last CSV date ${lastDate}). Market was likely closed — nothing appended.`
      )
      return 0
    }
    if (isWeekend(snap.snapshotDate)) {
      log(
        'SKIP',
        `latest verified snapshot ${snap.snapshotDate} is a weekend — refusing to append. Nothing appended.`
      )
      return 0
    }
    // Snapshot is newer than the CSV but not today (e.g. a late run, or the
    // cron missed a day). Append the snapshot date itself — never today's
    // date with the snapshot's prices.
    log(
      'WARN',
      `target ${targetDate} has no verified close yet; appending the latest verified close ${snap.snapshotDate} instead.`
    )
  }
  const effectiveDate = snap.snapshotDate
  if (dates.has(effectiveDate)) {
    log('SKIP', `${effectiveDate} already present in the CSV — nothing appended (idempotent).`)
    return 0
  }

  // Gap warning: trading days between the last CSV row and this one are lost
  // (the script only ever sees the latest snapshot). Log them, don't invent them.
  const missing = []
  for (let d = shiftDay(lastDate, 1); d < effectiveDate; d = shiftDay(d, 1)) {
    if (!isWeekend(d)) missing.push(d)
  }
  if (missing.length) {
    log(
      'WARN',
      `gap: no rows for trading day(s) ${missing.join(', ')} — they were missed (cron down / NSE blocked). Backfill via scripts/fetch-nifty-history.js; NOT fabricated here.`
    )
  }

  const expiry = nextTuesdayOnOrAfter(effectiveDate)
  let ceIv = snap.ceIv,
    peIv = snap.peIv
  // The spot is real, but when the IVs fall back to the previous observed
  // row the row is labelled 'carried', not 'observed' — the 4-Dec-2026 row
  // was written as observed with carried IVs before this distinction
  // existed, and the audit caught it.
  let ivCarried = false
  if (ceIv == null || peIv == null) {
    if (!lastObserved) {
      log(
        'ERROR',
        'no ATM IVs from the chain and no previous observed row to fall back to — nothing appended.'
      )
      return 1
    }
    ceIv = Number(lastObserved.ceIv)
    peIv = Number(lastObserved.peIv)
    ivCarried = true
    log(
      'WARN',
      `IV fallback: using previous observed row (${lastObserved.date}) IVs CE ${ceIv} / PE ${peIv} — source was ${snap.source}.`
    )
  }
  const spotOut = String(Number(Number(snap.spot).toFixed(2)))
  const row = `${effectiveDate},${expiry},${spotOut},${ceIv},${peIv},${ivCarried ? 'carried' : 'observed'}`

  if (DRY_RUN) {
    log('DRY-RUN', `would append: ${row}`)
    return 0
  }
  fs.appendFileSync(CSV_PATH, (endsWithNewline ? '' : '\n') + row + '\n')
  log('APPENDED', row)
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
