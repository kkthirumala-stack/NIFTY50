'use strict'

const http = require('node:http')
const { readFile } = require('node:fs/promises')
const path = require('node:path')
const { promisify } = require('node:util')
const { gzip, gzipSync } = require('node:zlib')
const gzipAsync = promisify(gzip)
const { reviewAppLayout } = require('./src/services/gemini-page-review')
const pricing = require('./src/services/pricing')
const { freeRecommend } = require('./src/services/ai.js')

const HOST = process.env.HOST || '127.0.0.1'
const DEFAULT_PORT = 8765
const resolvePort = (value) => {
  const parsed = Number(value)
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= 65535 ? parsed : DEFAULT_PORT
}
const PORT = resolvePort(process.env.PORT)
const APP_PATH = path.join(__dirname, 'Nifty_Strategy_Builder.html')
const APP_V2_PATH = path.join(__dirname, 'Nifty_Strategy_Builder_V2.html')
const PORTFOLIO_PATH = path.join(__dirname, 'Nifty_Portfolio.html')
const RATIO_PATH = path.join(__dirname, 'Nifty_50_1-4_Ratio_Strategy_Builder.html')
const SIMULATOR_PATH = path.join(__dirname, 'backtest_simulator.html')
const GEMINI_REVIEW_PATH = path.join(__dirname, 'gemini-layout-review.html')
const LADDER_PATH = path.join(__dirname, 'Nifty_Ladder_Simulator.html')
const NSE_BASE = 'https://www.nseindia.in'
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130 Safari/537.36'
const expiryCacheTtl = 60_000
const chainCacheTtl = 5_000
const failureTtl = 10_000
// The page gives up after 10 s, so all NSE calls for one request must fit in this.
const requestBudgetMs = 9_000
const callTimeoutMs = 6_000
// When NSE does not answer, serve the last chain it sent, labelled, up to this age.
const staleMaxMs = 24 * 3600_000
const quoteTtl = 30_000
// NSE/BSE shares and indices only, so this is not an open Yahoo proxy.
const QUOTE_SYMBOL = /^(\^[A-Z0-9]{2,15}|[A-Z0-9][A-Z0-9&-]{0,19}\.(NS|BO))$/
let expiryCache = null
let expiryFailure = null
const quoteCache = new Map()
let expiryRequest = null
const chainCache = new Map()
const chainRequests = new Map()
const chainFailures = new Map()
let geminiReviewInProgress = false

// CORS: same-origin and loopback/file origins are allowed (the pages are
// served by this server; file:// pages fetch the local bridge). Cross-origin
// browser reads from other sites get no ACAO header and are blocked by the
// browser; non-browser clients (no Origin) are unaffected.
/* adjust96 CSP/frame headers. Inline scripts/handlers/styles are load-
   bearing, so 'unsafe-inline' stays; object/base/form/frame are locked.
   Ratio page additionally needs Tailwind Play CDN (+eval compile). */
function securityHeadersFor(filePath) {
  const isRatio = String(filePath || '').includes('Ratio')
  const scriptSrc =
    "'self' 'unsafe-inline' https://cdn.jsdelivr.net https://cdnjs.cloudflare.com" +
    (isRatio ? " https://cdn.tailwindcss.com 'unsafe-eval'" : '')
  return {
    'Content-Security-Policy':
      "default-src 'self'; script-src " +
      scriptSrc +
      "; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:" +
      "; connect-src 'self' http://127.0.0.1:8765 http://localhost:8765 https://query1.finance.yahoo.com" +
      "; frame-src 'self'; frame-ancestors 'self'; object-src 'none'; base-uri 'self'; form-action 'self'",
    'X-Frame-Options': 'SAMEORIGIN',
  }
}
function corsHeadersFor(request) {
  const headers = {
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    Vary: 'Origin',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    ...securityHeadersFor(),
  }
  const origin = request?.headers?.origin
  if (!origin) {
    headers['Access-Control-Allow-Origin'] = '*'
    return headers
  }
  let allowed = false
  if (!allowed) {
    try {
      const parsed = new URL(origin)
      allowed =
        isLoopbackHost(parsed.hostname) ||
        parsed.origin === `http://${HOST}:${PORT}` ||
        parsed.origin === 'https://nifty-strategy-builder.onrender.com'
    } catch {
      allowed = false
    }
  }
  if (allowed) headers['Access-Control-Allow-Origin'] = origin
  return headers
}

// Per-IP sliding-window rate limiter (single-instance in-memory by design).
const RATE_WINDOW_MS = 60_000
const rateBuckets = new Map()
function rateLimited(request, limit) {
  const key = (request.socket?.remoteAddress || 'unknown') + '|' + limit // adjust123 per-limit bucket, health hits cannot exhaust quote
  const now = Date.now()
  const hits = (rateBuckets.get(key) || []).filter((t) => now - t < RATE_WINDOW_MS)
  if (hits.length >= limit) {
    rateBuckets.set(key, hits)
    return true
  }
  hits.push(now)
  rateBuckets.set(key, hits)
  if (rateBuckets.size > 1000) {
    for (const [k, v] of rateBuckets) {
      if (!v.length || now - v[v.length - 1] >= RATE_WINDOW_MS) rateBuckets.delete(k)
    }
  }
  return false
}

const MAX_LEGS = 24

let nseCookie = ''

function captureNseCookies(response) {
  try {
    const raw =
      typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : []
    const pairs = raw.map((c) => c.split(';')[0].trim()).filter(Boolean)
    if (pairs.length) nseCookie = pairs.join('; ')
  } catch {
    /* cookie capture is best-effort */
  }
}

async function fetchNseJsonOnce(url, timeoutMs) {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const headers = {
      Accept: 'application/json',
      Referer: `${NSE_BASE}/option-chain`,
      'User-Agent': USER_AGENT,
    }
    if (nseCookie) headers.Cookie = nseCookie
    const response = await fetch(url, { headers, signal: controller.signal, cache: 'no-store' })
    captureNseCookies(response)
    if (!response.ok) {
      throw new Error(`NSE returned HTTP ${response.status}.`)
    }
    try {
      return await response.json()
    } catch {
      throw new Error('NSE returned a non-JSON response. Try again later.')
    }
  } finally {
    clearTimeout(timeout)
  }
}

const isTimeout = (error) => error?.name === 'AbortError'
const errorText = (error) =>
  isTimeout(error) ? 'NSE did not respond in time.' : error?.message || 'Upstream unavailable.'

function timeLeft(deadline, capMs) {
  const left = Math.min(capMs, deadline - Date.now())
  if (left > 0) return left
  const error = new Error('NSE did not respond in time.')
  error.name = 'AbortError'
  throw error
}

async function fetchNseJson(url, deadline) {
  try {
    return await fetchNseJsonOnce(url, timeLeft(deadline, callTimeoutMs))
  } catch (error) {
    if (isTimeout(error)) throw error
    // One primed retry: NSE commonly 403s until a session cookie exists.
    try {
      await fetchNseJsonOnce(`${NSE_BASE}/option-chain`, timeLeft(deadline, 3_000))
    } catch {
      /* best-effort session priming */
    }
    return fetchNseJsonOnce(url, timeLeft(deadline, callTimeoutMs))
  }
}

/* adjust105 (Grok server-meta diff): every chain response carries meta
   {schema, source, expiry, chainTimestamp(+ISO), fetchedAt, servedAt,
   cache{hit,ageMs,ttlMs}, freshness{state,stale,live,ageMs,ageMin,label,
   marketOpen,sameIstDay}} computed on the SERVER clock, so the client
   no longer derives live/stale from its own clock alone. Freshness rule
   mirrors PayoffMath.chainAgeLabel: live only same IST day, <=20 min,
   stamp and now both Mon-Fri 09:15-15:30 IST; garbage/future = stale. */
function parseNseTimestamp105(ts) {
  const raw = String(ts || '').trim()
  if (!/^(\d{1,2})-([A-Za-z]{3})-(\d{4})(?:[ ,]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/.test(raw))
    return null
  const t = Date.parse(raw.replace(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})/, '$1 $2 $3') + ' GMT+0530')
  return Number.isFinite(t) ? t : null
}
function chainFreshness105(ts, nowMs) {
  const raw = String(ts || '').trim()
  const istDay = (ms) => new Date(ms + 5.5 * 3600000).toISOString().slice(0, 10)
  const inHours = (ms) => {
    const d = new Date(ms + 5.5 * 3600000)
    const dw = d.getUTCDay()
    const mn = d.getUTCHours() * 60 + d.getUTCMinutes()
    return dw >= 1 && dw <= 5 && mn >= 555 && mn <= 930
  }
  const marketOpen = inHours(nowMs)
  const base = {
    stale: true,
    live: false,
    ageMs: null,
    ageMin: null,
    marketOpen,
    sameIstDay: false,
  }
  if (!raw) return { ...base, state: 'unknown', label: 'chain time unknown — not labelled live' }
  const t = parseNseTimestamp105(raw)
  if (t === null)
    return {
      ...base,
      state: 'unknown',
      label: 'chain ' + raw + ' — age unknown, not labelled live',
    }
  if (t > nowMs + 5 * 60000)
    return {
      ...base,
      state: 'future',
      label: 'chain ' + raw + ' — future timestamp, not labelled live',
    }
  const ageMs = Math.max(0, nowMs - t),
    ageMin = Math.round(ageMs / 60000)
  const sameIstDay = istDay(t) === istDay(nowMs)
  const dow = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][
    new Date(t + 5.5 * 3600000).getUTCDay()
  ]
  const out = { ...base, ageMs, ageMin, sameIstDay }
  if (sameIstDay && ageMin <= 20 && inHours(t) && marketOpen)
    return { ...out, state: 'live', stale: false, live: true, label: 'live chain · ' + raw }
  if (!sameIstDay)
    return {
      ...out,
      state: 'last-close',
      label: dow + ' close · ' + raw + ' — market closed / not live',
    }
  if (!marketOpen || !inHours(t))
    return {
      ...out,
      state: 'outside-hours',
      label: dow + ' chain · ' + raw + ' — outside market hours / not live',
    }
  return {
    ...out,
    state: 'delayed',
    label: 'delayed chain · ' + raw + ' (' + ageMin + ' min old) — not live',
  }
}
function withChainMeta105(
  data,
  { expiry, requestedExpiry, fetchedAt, cacheHit, upstreamError, nowMs = Date.now() }
) {
  const ts = data?.records?.timestamp || ''
  const t = parseNseTimestamp105(ts)
  let freshness = chainFreshness105(ts, nowMs)
  if (upstreamError && freshness.live)
    freshness = {
      ...freshness,
      state: 'delayed',
      stale: true,
      live: false,
      label: 'NSE not answering — last chain ' + ts + ', not live',
    }
  return {
    ...data,
    meta: {
      schema: 'nifty-chain-meta-v1',
      build: 'adjust105',
      source: 'NSE',
      symbol: 'NIFTY',
      expiry: expiry || data?.records?.selectedExpiry || null,
      requestedExpiry: requestedExpiry || expiry || null,
      expiryFallback: !!(requestedExpiry && expiry && requestedExpiry !== expiry),
      chainTimestamp: ts || null,
      chainTimestampIso: t === null ? null : new Date(t).toISOString(),
      fetchedAt: fetchedAt ? new Date(fetchedAt).toISOString() : null,
      servedAt: new Date(nowMs).toISOString(),
      cache: {
        hit: !!cacheHit,
        ageMs: fetchedAt ? Math.max(0, nowMs - fetchedAt) : null,
        ttlMs: chainCacheTtl,
        stale: !!upstreamError,
      },
      upstreamError: upstreamError || null,
      freshness,
    },
  }
}

async function getExpiryDates(deadline) {
  const now = Date.now()
  if (expiryCache && expiryCache.expiresAt > now) return expiryCache.expiryDates
  const stale =
    expiryCache && now - expiryCache.fetchedAt < staleMaxMs ? expiryCache.expiryDates : null
  if (expiryFailure && now - expiryFailure.failedAt < failureTtl) {
    if (stale) return stale
    throw new Error(expiryFailure.message)
  }
  if (!expiryRequest) {
    expiryRequest = (async () => {
      try {
        const data = await fetchNseJson(
          `${NSE_BASE}/api/option-chain-contract-info?symbol=NIFTY`,
          deadline
        )
        if (!Array.isArray(data.expiryDates) || !data.expiryDates.length) {
          throw new Error('NSE returned no NIFTY expiry dates.')
        }
        const fetchedAt = Date.now()
        expiryCache = {
          expiryDates: data.expiryDates,
          fetchedAt,
          expiresAt: fetchedAt + expiryCacheTtl,
        }
        expiryFailure = null
        return expiryCache.expiryDates
      } catch (error) {
        expiryFailure = { failedAt: Date.now(), message: errorText(error) }
        throw error
      } finally {
        expiryRequest = null
      }
    })()
  }
  try {
    return await expiryRequest
  } catch (error) {
    if (stale) return stale
    throw error
  }
}

// The last chain NSE sent for this expiry. Not when NSE did answer and said the
// expiry has no rows: that expiry is over.
function lastGoodChain(expiry, failure) {
  const saved = chainCache.get(expiry)
  if (!saved || failure.code === 'NO_ROWS' || Date.now() - saved.fetchedAt > staleMaxMs) return null
  return {
    data: saved.data,
    fetchedAt: saved.fetchedAt,
    cacheHit: true,
    upstreamError: failure.message,
  }
}

// After the close on expiry day NSE still lists that expiry first but sends no
// rows for it. Then use the next one that has rows (at most three tries), with
// the list starting there because the page selects its first entry. An expiry
// further out is never swapped for another.
async function getChainFor(expiryDates, requestedExpiry, deadline) {
  const start = expiryDates.indexOf(requestedExpiry)
  const tries = start === 0 ? Math.min(3, expiryDates.length) : 1
  for (let i = start; ; i += 1) {
    const expiry = expiryDates[i]
    try {
      const { data, ...rest } = await getOptionChain(expiry, deadline)
      const records = {
        ...data.records,
        expiryDates: start === 0 ? expiryDates.slice(i) : expiryDates,
      }
      return withChainMeta105({ ...data, records }, { ...rest, expiry, requestedExpiry })
    } catch (error) {
      if (error.code !== 'NO_ROWS' || i + 1 >= start + tries) throw error
    }
  }
}

async function getOptionChain(expiry, deadline) {
  const cached = chainCache.get(expiry)
  if (cached && cached.expiresAt > Date.now()) {
    return { data: cached.data, fetchedAt: cached.fetchedAt, cacheHit: true }
  }
  const failure = chainFailures.get(expiry)
  if (failure && Date.now() - failure.failedAt < failureTtl) {
    const saved = lastGoodChain(expiry, failure)
    if (saved) return saved
    throw Object.assign(new Error(failure.message), { code: failure.code })
  }
  if (chainRequests.has(expiry)) {
    return chainRequests.get(expiry)
  }

  const request = (async () => {
    const url = new URL(`${NSE_BASE}/api/option-chain-v3`)
    url.searchParams.set('type', 'Indices')
    url.searchParams.set('symbol', 'NIFTY')
    url.searchParams.set('expiry', expiry)
    const source = await fetchNseJson(url, deadline)
    const records = source.records
    if (!records || !Array.isArray(records.data) || !records.data.length) {
      throw Object.assign(new Error(`NSE returned no option rows for ${expiry}.`), {
        code: 'NO_ROWS',
      })
    }
    const spot = Number(records.underlyingValue)
    if (!Number.isFinite(spot) || spot <= 0) {
      throw new Error(`NSE returned no valid NIFTY spot for ${expiry}.`)
    }

    const rows = records.data.map((row) => ({
      ...row,
      expiryDate: row?.expiryDate || row?.expiryDates || expiry,
    }))
    const data = {
      records: {
        underlyingValue: spot,
        timestamp: records.timestamp || '',
        selectedExpiry: expiry,
        data: rows,
      },
    }
    const fetchedAt = Date.now()
    chainCache.set(expiry, { data, fetchedAt, expiresAt: fetchedAt + chainCacheTtl })
    chainFailures.delete(expiry)
    return { data, fetchedAt, cacheHit: false }
  })()
  chainRequests.set(expiry, request)
  try {
    return await request
  } catch (error) {
    const failed = { failedAt: Date.now(), code: error.code, message: errorText(error) }
    chainFailures.set(expiry, failed)
    const saved = lastGoodChain(expiry, failed)
    if (saved) return saved
    throw error
  } finally {
    if (chainRequests.get(expiry) === request) {
      chainRequests.delete(expiry)
    }
  }
}

async function fetchYahooQuote(symbol) {
  const url = new URL(
    'https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(symbol)
  )
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), callTimeoutMs)
  try {
    const response = await fetch(url, {
      headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
      signal: controller.signal,
      cache: 'no-store',
    })
    if (!response.ok) throw new Error(`Yahoo Finance returned HTTP ${response.status}.`)
    const data = await response.json()
    const meta =
      data && data.chart && data.chart.result && data.chart.result[0] && data.chart.result[0].meta
    if (!meta || typeof meta.regularMarketPrice !== 'number')
      throw new Error('Yahoo Finance returned no market price.')
    const quoteTs =
      Number(meta.regularMarketTime) > 0
        ? new Date(Number(meta.regularMarketTime) * 1000).toISOString()
        : null
    return {
      symbol: meta.symbol || symbol,
      price: meta.regularMarketPrice,
      prevClose: meta.previousClose,
      currency: meta.currency,
      exchange: meta.exchangeName,
      meta: {
        schema: 'nifty-quote-meta-v1',
        build: 'adjust105',
        source: 'Yahoo Finance',
        quoteTimestamp: quoteTs,
        fetchedAt: new Date().toISOString(),
        freshness: {
          state: quoteTs ? 'timestamped' : 'unknown',
          stale: !quoteTs,
          label: quoteTs ? 'quote ' + quoteTs : 'quote time unknown — not labelled live',
        },
      },
    }
  } finally {
    clearTimeout(timeout)
  }
}

async function getQuote(symbol) {
  const saved = quoteCache.get(symbol)
  if (saved && Date.now() - saved.fetchedAt < quoteTtl) return saved.quote
  const quote = await fetchYahooQuote(symbol)
  quoteCache.delete(symbol)
  quoteCache.set(symbol, { quote, fetchedAt: Date.now() })
  if (quoteCache.size > 50) quoteCache.delete(quoteCache.keys().next().value)
  return quote
}

async function fetchYahooHistory(symbol, range = '2y') {
  const url = new URL(
    'https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(symbol)
  )
  url.searchParams.set('range', range)
  url.searchParams.set('interval', '1d')
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), callTimeoutMs)
  try {
    const response = await fetch(url, {
      headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
      signal: controller.signal,
      cache: 'no-store',
    })
    if (!response.ok) throw new Error(`Yahoo Finance returned HTTP ${response.status}.`)
    const data = await response.json()
    const result = data && data.chart && data.chart.result && data.chart.result[0]
    if (!result || !Array.isArray(result.timestamp) || !result.timestamp.length)
      throw new Error('Yahoo Finance returned no history.')
    const quote =
      result.indicators && result.indicators.quote && Array.isArray(result.indicators.quote)
        ? result.indicators.quote[0]
        : null
    const closes = quote && Array.isArray(quote.close) ? quote.close : []
    const offsetMs = Number(result.meta && result.meta.gmtoffset) * 1000 || 0
    const rows = []
    for (let i = 0; i < result.timestamp.length; i += 1) {
      const close = Number(closes[i])
      if (closes[i] == null || !Number.isFinite(close) || close <= 0) continue
      const date = new Date(Number(result.timestamp[i]) * 1000 + offsetMs)
        .toISOString()
        .slice(0, 10)
      rows.push({ date, close })
    }
    if (!rows.length) throw new Error('Yahoo Finance returned no valid closes.')
    return {
      symbol: (result.meta && result.meta.symbol) || symbol,
      rows,
      meta: {
        schema: 'nifty-history-meta-v1',
        source: 'Yahoo Finance',
        range,
        interval: '1d',
        rows: rows.length,
        fetchedAt: new Date().toISOString(),
      },
    }
  } finally {
    clearTimeout(timeout)
  }
}

const STATIC_TYPES = {
  '.js': 'text/javascript; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.css': 'text/css; charset=utf-8',
}
const PUBLIC_ASSETS = new Set([
  'payoff-math.js',
  'backtest-core.js',
  'trade-optimizer.js',
  'historical-data.js',
  'chain-data.csv',
  'chain-data-daily.csv',
  'libs/chart.umd.min.js',
  'libs/tailwind-play.min.js',
  'libs/theme.css',
  'libs/fonts/plex-400.woff2',
  'libs/fonts/plex-600.woff2',
  'libs/fonts/plex-rupee-400.woff2',
  'libs/fonts/plex-rupee-600.woff2',
])

function acceptsGzip(request) {
  const encoding = request?.headers?.['accept-encoding']
  return typeof encoding === 'string' && encoding.includes('gzip')
}

async function serveHtmlFile(response, filePath, errorMessage, request) {
  try {
    const html = await readFile(filePath)
    const useGzip = acceptsGzip(request) && html.length > 1024
    const payload = useGzip ? await gzipAsync(html) : html
    response.writeHead(200, {
      ...corsHeadersFor(request),
      ...securityHeadersFor(filePath),
      'Cache-Control': 'no-store',
      'Content-Type': 'text/html; charset=utf-8',
      ...(useGzip ? { 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' } : {}),
    })
    response.end(payload)
  } catch (error) {
    console.error(`${errorMessage}: ${error.message}`)
    sendJson(response, 500, { error: errorMessage }, request)
  }
}

async function serveStaticFile(response, filePath, request) {
  try {
    const body = await readFile(filePath)
    const isGzipCsv = filePath.endsWith('.csv.gz')
    const useGzip = !isGzipCsv && acceptsGzip(request) && body.length > 1024
    const payload = useGzip ? await gzipAsync(body) : body
    response.writeHead(200, {
      ...corsHeadersFor(request),
      'Cache-Control': 'no-store',
      'Content-Type': isGzipCsv
        ? STATIC_TYPES['.csv']
        : STATIC_TYPES[path.extname(filePath)] || 'application/octet-stream',
      ...(isGzipCsv || useGzip ? { 'Content-Encoding': 'gzip' } : {}),
      ...(useGzip ? { Vary: 'Accept-Encoding' } : {}),
    })
    response.end(payload)
  } catch {
    sendJson(response, 404, { error: 'Not found.' })
  }
}

function sendJson(response, status, data, request) {
  const body = JSON.stringify(data)
  const useGzip = request && acceptsGzip(request) && Buffer.byteLength(body) > 1024
  let payload = body
  const headers = {
    ...corsHeadersFor(request),
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json; charset=utf-8',
  }
  if (useGzip) {
    try {
      payload = gzipSync(body)
      headers['Content-Encoding'] = 'gzip'
      headers.Vary = 'Accept-Encoding'
    } catch {
      payload = body
    }
  }
  response.writeHead(status, headers)
  response.end(payload)
}

// 4xx errors from request parsing keep their crafted message; unexpected
// failures return a generic 500 (details logged server-side only).
function sendServerError(response, error, request) {
  if (Number.isInteger(error?.statusCode) && error.statusCode >= 400 && error.statusCode < 500) {
    return sendJson(response, error.statusCode, { error: error.message }, request)
  }
  console.error(`Request failed: ${error?.message || error}`)
  return sendJson(response, 500, { error: 'Internal server error.' }, request)
}

const MAX_PAYLOAD_BYTES = 1024 * 1024 // 1 MB limit

function readJsonBody(request) {
  return new Promise((resolve, reject) => {
    if (
      request.headers['content-type'] &&
      request.headers['content-type'].includes('application/json')
    ) {
      let data = ''
      let bytes = 0
      request.on('data', (chunk) => {
        bytes += chunk.length
        if (bytes > MAX_PAYLOAD_BYTES) {
          request.destroy()
          const err = new Error('Payload too large: request body exceeds 1 MB')
          err.statusCode = 413
          reject(err)
          return
        }
        data += chunk
      })
      request.on('end', () => {
        try {
          resolve(JSON.parse(data))
        } catch (e) {
          e.statusCode = 400
          reject(e)
        }
      })
      request.on('error', (err) => reject(err))
    } else {
      const err = new Error('Missing Content-Type: application/json')
      err.statusCode = 400
      reject(err)
    }
  })
}

function isLoopbackHost(host) {
  return ['127.0.0.1', 'localhost', '::1'].includes(host.toLowerCase())
}

function isLoopbackAddress(address) {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
}

function getGeminiReviewAvailability(request) {
  if (
    process.env.NODE_ENV === 'production' ||
    !isLoopbackHost(HOST) ||
    !isLoopbackAddress(request.socket.remoteAddress)
  ) {
    return {
      enabled: false,
      message: 'Automatic Gemini review is available only from a local development server.',
    }
  }
  if (!process.env.GEMINI_API_KEY || !process.env.GEMINI_API_KEY.trim()) {
    return {
      enabled: false,
      message:
        'Set GEMINI_API_KEY once with scripts/set-gemini-api-key.ps1, then restart the terminal and local server.',
    }
  }
  return {
    enabled: true,
    message: 'Ready. Screenshots are captured only after you click the review button.',
  }
}

function isSameOriginLocalRequest(request) {
  const origin = request.headers.origin
  const host = request.headers.host
  if (!origin || !host) return false
  try {
    const parsedOrigin = new URL(origin)
    const originHost = parsedOrigin.hostname.replace(/^\[|\]$/g, '').toLowerCase()
    return (
      parsedOrigin.protocol === 'http:' &&
      isLoopbackHost(originHost) &&
      parsedOrigin.host.toLowerCase() === host.toLowerCase()
    )
  } catch {
    return false
  }
}

async function handleGeminiLayoutReview(request, response) {
  const availability = getGeminiReviewAvailability(request)
  if (!availability.enabled) {
    request.resume()
    sendJson(response, 503, { error: availability.message })
    return
  }
  if (!isSameOriginLocalRequest(request)) {
    request.resume()
    sendJson(response, 403, { error: 'The review request must come from this local app.' })
    return
  }
  if (request.headers['transfer-encoding'] || Number(request.headers['content-length'] || 0) > 0) {
    request.resume()
    sendJson(response, 400, { error: 'The review request must not include a body.' })
    return
  }
  if (geminiReviewInProgress) {
    sendJson(response, 409, {
      error: 'A Gemini layout review is already running. Wait for it to finish.',
    })
    return
  }

  geminiReviewInProgress = true
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 120_000)
  response.on('close', () => {
    if (!response.writableEnded) controller.abort()
  })
  try {
    const { chromium } = require('playwright')
    const address = server.address()
    if (!address || typeof address !== 'object') {
      throw new Error('The local app server is not ready to capture screenshots.')
    }
    const reviewHost = HOST.toLowerCase() === '::1' ? '[::1]' : HOST
    const review = await reviewAppLayout({
      apiKey: process.env.GEMINI_API_KEY.trim(),
      baseUrl: `http://${reviewHost}:${address.port}`,
      browserType: chromium,
      signal: controller.signal,
    })
    if (!response.writableEnded) sendJson(response, 200, { review })
  } catch (error) {
    const message =
      error && error.name === 'AbortError'
        ? 'The Gemini layout review timed out or was cancelled. Try again.'
        : error && error.message
          ? error.message
          : 'The Gemini layout review could not be completed.'
    console.error(`Gemini local layout review failed: ${message}`)
    const userMessage =
      /Executable doesn't exist|browserType\.launch|Playwright Chromium is unavailable|Cannot find module 'playwright'/i.test(
        message
      )
        ? 'Playwright Chromium is unavailable. Run npm run install:pw and try again.'
        : message
    if (!response.writableEnded) sendJson(response, 502, { error: userMessage })
  } finally {
    clearTimeout(timeout)
    geminiReviewInProgress = false
  }
}

async function handleRequest(request, response) {
  const replyJson = (status, data) => sendJson(response, status, data, request)
  console.log(`Request: ${request.method} ${request.url}`)
  const url = new URL(request.url, `http://${HOST}:${PORT}`)

  const rateLimit =
    url.pathname === '/api/quote' ? 60 : url.pathname === '/api/free-recommendation' ? 30 : 600
  if (rateLimited(request, rateLimit)) {
    replyJson(429, { error: 'Too many requests. Please retry shortly.' })
    return
  }

  if (request.method === 'OPTIONS') {
    response.writeHead(204, corsHeadersFor(request))
    response.end()
    return
  }

  if (url.pathname === '/api/gemini/layout-review') {
    if (request.method !== 'POST') {
      replyJson(405, { error: 'Only POST requests are supported for Gemini layout review.' })
      return
    }
    await handleGeminiLayoutReview(request, response)
    return
  }
  if (url.pathname === '/api/free-recommendation') {
    if (request.method !== 'POST') {
      replyJson(405, { error: 'Only POST requests are supported.' })
      return
    }
    try {
      const body = await readJsonBody(request)
      const { dte, capPerLot, riskMult, spot, view } = body || {}
      const risk = riskMult === 1.4 ? 'high' : riskMult === 0.7 ? 'low' : 'medium'
      if (
        !Number.isFinite(Number(dte)) ||
        !Number.isFinite(Number(capPerLot)) ||
        !Number.isFinite(Number(riskMult)) ||
        !Number.isFinite(Number(spot)) ||
        Number(spot) <= 0
      ) {
        replyJson(400, { error: 'Missing or invalid parameters: dte, capPerLot, riskMult, spot' })
        return
      }
      const rec = freeRecommend({
        view: view || 'neutral',
        capital: Number(capPerLot),
        risk,
        spot: Number(spot),
        dte: Number(dte),
      })
      replyJson(200, rec)
    } catch (error) {
      sendServerError(response, error, request)
    }
    return
  }
  if (url.pathname === '/api/greeks') {
    if (request.method !== 'POST') {
      replyJson(405, { error: 'Only POST requests are supported.' })
      return
    }
    try {
      const body = await readJsonBody(request)
      const { type, spot, strike, years, vol, rate } = body || {}
      if (
        typeof type !== 'string' ||
        typeof spot !== 'number' ||
        typeof strike !== 'number' ||
        typeof years !== 'number'
      ) {
        replyJson(400, { error: 'Missing/invalid fields: type, spot, strike, years' })
        return
      }
      const g = pricing.optionGreeks(type, spot, strike, years, vol, rate)
      replyJson(200, { delta: g.delta, gamma: g.gamma, theta: g.theta, vega: g.vega, rho: g.rho })
    } catch (error) {
      sendServerError(response, error, request)
    }
    return
  }
  if (url.pathname === '/api/portfolio-greeks') {
    if (request.method !== 'POST') {
      replyJson(405, { error: 'Only POST requests are supported.' })
      return
    }
    try {
      const body = await readJsonBody(request)
      const { legs, spot, years, vol, rate, lotSize } = body || {}
      if (!Array.isArray(legs) || typeof spot !== 'number' || typeof years !== 'number') {
        replyJson(400, { error: 'Missing/invalid fields: legs, spot, years' })
        return
      }
      if (legs.length > MAX_LEGS) {
        replyJson(400, { error: 'Too many legs (max 24).' })
        return
      }
      const g = pricing.portfolioGreeks(legs, spot, years, vol, rate, lotSize)
      replyJson(200, { delta: g.delta, gamma: g.gamma, theta: g.theta, vega: g.vega, rho: g.rho })
    } catch (error) {
      sendServerError(response, error, request)
    }
    return
  }
  if (url.pathname === '/api/payoff-stats') {
    if (request.method !== 'POST') {
      replyJson(405, { error: 'Only POST requests are supported.' })
      return
    }
    try {
      const body = await readJsonBody(request)
      const { legs, lotSize, spot, years, vol } = body || {}
      if (!Array.isArray(legs) || typeof spot !== 'number' || typeof years !== 'number') {
        replyJson(400, { error: 'Missing/invalid fields: legs, spot, years' })
        return
      }
      if (legs.length > MAX_LEGS) {
        replyJson(400, { error: 'Too many legs (max 24).' })
        return
      }
      const stats = pricing.computePayoffStats({ legs, lotSize, spot, years, vol })
      replyJson(200, {
        maxProfit: stats.maxProfit,
        maxLoss: stats.maxLoss,
        breakevens: stats.breakevens,
        pop: stats.pop,
        slope: stats.slope,
      })
    } catch (error) {
      sendServerError(response, error, request)
    }
    return
  }
  if (url.pathname === '/api/pop') {
    if (request.method !== 'POST') {
      replyJson(405, { error: 'Only POST requests are supported.' })
      return
    }
    try {
      const body = await readJsonBody(request)
      const { breakevens, spot, years, vol, legs, lotSize, profitInside } = body || {}
      if (
        !Array.isArray(breakevens) ||
        typeof spot !== 'number' ||
        typeof years !== 'number' ||
        typeof vol !== 'number'
      ) {
        replyJson(400, { error: 'Missing/invalid fields: breakevens, spot, years, vol' })
        return
      }
      if (breakevens.length > 8 || (Array.isArray(legs) && legs.length > MAX_LEGS)) {
        replyJson(400, { error: 'Too many legs/breakevens (max 24 legs, 8 breakevens).' })
        return
      }
      const payoffFn =
        Array.isArray(legs) && legs.length > 0
          ? (s) => pricing.payoffAt(legs, s, lotSize || 65)
          : (s) => {
              if (!breakevens.length) return 0
              const minBe = Math.min(...breakevens)
              const maxBe = Math.max(...breakevens)
              const inside = s >= minBe && s <= maxBe
              const winInside = profitInside !== false
              return inside === winInside ? 1 : -1
            }
      const pop = pricing.estimatePop(breakevens, spot, years, vol, payoffFn)
      replyJson(200, { pop })
    } catch (error) {
      sendServerError(response, error, request)
    }
    return
  }
  if (url.pathname === '/api/expected-move') {
    if (request.method !== 'POST') {
      replyJson(405, { error: 'Only POST requests are supported.' })
      return
    }
    try {
      const body = await readJsonBody(request)
      const { spot, vol, years } = body || {}
      if (typeof spot !== 'number' || typeof vol !== 'number' || typeof years !== 'number') {
        replyJson(400, { error: 'Missing/invalid fields: spot, vol, years' })
        return
      }
      const m = pricing.expectedMove(spot, vol, years)
      if (!m) {
        replyJson(400, { error: 'Invalid inputs: spot, vol, years' })
        return
      }
      replyJson(200, { move: m.move, upper: m.upper, lower: m.lower, pct: m.pct })
    } catch (error) {
      sendServerError(response, error, request)
    }
    return
  }
  if (url.pathname === '/api/probability-of-touch') {
    if (request.method !== 'POST') {
      replyJson(405, { error: 'Only POST requests are supported.' })
      return
    }
    try {
      const body = await readJsonBody(request)
      const { spot, strike, years, vol, rate } = body || {}
      if (
        typeof spot !== 'number' ||
        typeof strike !== 'number' ||
        typeof years !== 'number' ||
        typeof vol !== 'number'
      ) {
        replyJson(400, { error: 'Missing/invalid fields: spot, strike, years, vol' })
        return
      }
      const p = pricing.probabilityOfTouch(spot, strike, years, vol, rate)
      replyJson(200, { touchProb: p })
    } catch (error) {
      sendServerError(response, error, request)
    }
    return
  }
  if (url.pathname === '/api/strategy/validate') {
    if (request.method !== 'POST') {
      replyJson(405, { error: 'Only POST requests are supported.' })
      return
    }
    try {
      const body = await readJsonBody(request)
      const { legs, spot, lotSize } = body || {}
      if (!Array.isArray(legs) || typeof spot !== 'number') {
        replyJson(400, { error: 'Missing/invalid fields: legs, spot' })
        return
      }
      if (legs.length > MAX_LEGS) {
        replyJson(400, { error: 'Too many legs (max 24).' })
        return
      }
      const resVal = pricing.validateStrategy(legs, spot, lotSize)
      replyJson(200, resVal)
    } catch (error) {
      sendServerError(response, error, request)
    }
    return
  }
  if (request.method !== 'GET') {
    replyJson(405, { error: 'Only GET requests are supported.' })
    return
  }

  if (url.pathname === '/health' || url.pathname === '/api/health') {
    replyJson(200, { status: 'ok', ok: true })
    return
  }

  if (url.pathname === '/api/gemini/review-status') {
    replyJson(200, getGeminiReviewAvailability(request))
    return
  }

  // adjust112: upstream data failures are an expected, handled state for
  // every browser page (stale/snapshot fallback). Returning HTTP 502 made
  // the browser log a console error per fetch on 4 pages (smoke 13 errors)
  // even though the app recovered. Soft envelope: 200 + ok:false +
  // upstreamStatus:502; clients validate records/price presence and
  // surface payload.error exactly as before. 400s stay real errors.
  const replyUpstreamError112 = (message) =>
    replyJson(200, {
      ok: false,
      error: message,
      upstreamStatus: 502,
      stale: true,
      meta: {
        schema: 'nifty-upstream-error-v1',
        build: 'adjust112',
        freshness: {
          state: 'unknown',
          stale: true,
          live: false,
          label: 'upstream unavailable — not live',
        },
      },
    })

  const deadline = Date.now() + requestBudgetMs

  if (url.pathname === '/api/nse') {
    try {
      const expiryDates = await getExpiryDates(deadline)
      const { records, meta } = await getChainFor(expiryDates, expiryDates[0], deadline)
      replyJson(200, {
        spot: records.underlyingValue,
        source: 'NSE',
        timestamp: records.timestamp || '',
        expiry: meta.expiry,
        meta,
      })
    } catch (error) {
      replyUpstreamError112(errorText(error))
    }
    return
  }

  if (url.pathname === '/api/quote' || url.pathname === '/api/history') {
    const symbol = (url.searchParams.get('symbol') || '').trim().toUpperCase()
    if (!symbol) {
      replyJson(400, { error: 'symbol is required.' })
      return
    }
    if (!QUOTE_SYMBOL.test(symbol)) {
      replyJson(400, {
        error: 'Only indices (^NSEI) and NSE or BSE shares (RELIANCE.NS) are supported.',
      })
      return
    }
    try {
      replyJson(
        200,
        url.pathname === '/api/quote' ? await getQuote(symbol) : await fetchYahooHistory(symbol)
      )
    } catch (error) {
      replyUpstreamError112(
        isTimeout(error) ? 'Yahoo Finance did not respond in time.' : error.message
      )
    }
    return
  }

  if (url.pathname === '/api/option-chain') {
    if (url.searchParams.get('symbol') !== 'NIFTY') {
      replyJson(400, { error: 'Only the NIFTY option chain is supported.' })
      return
    }
    try {
      const expiryDates = await getExpiryDates(deadline)
      const requestedExpiry = url.searchParams.get('expiry')
      const expiry = requestedExpiry || expiryDates[0]
      if (!expiryDates.includes(expiry)) {
        replyJson(400, {
          error:
            'The selected expiry is not in the current NSE contract list. Refresh and try again.',
        })
        return
      }
      replyJson(200, await getChainFor(expiryDates, expiry, deadline))
    } catch (error) {
      const message = errorText(error)
      console.error(`NSE option-chain request failed: ${message}`)
      replyUpstreamError112(message)
    }
    return
  }

  if (
    url.pathname === '/' ||
    url.pathname === '/Nifty_Strategy_Builder_V2.html' ||
    url.pathname === '/v2'
  ) {
    await serveHtmlFile(
      response,
      APP_V2_PATH,
      'Could not load Nifty_Strategy_Builder_V2.html.',
      request
    )
    return
  }

  if (url.pathname === '/classic' || url.pathname === '/Nifty_Strategy_Builder.html') {
    await serveHtmlFile(response, APP_PATH, 'Could not load Nifty_Strategy_Builder.html.', request)
    return
  }

  if (url.pathname === '/portfolio' || url.pathname === '/Nifty_Portfolio.html') {
    await serveHtmlFile(response, PORTFOLIO_PATH, 'Could not load Nifty_Portfolio.html.', request)
    return
  }

  if (
    url.pathname === '/backtest' ||
    url.pathname === '/simulator' ||
    url.pathname === '/backtest_simulator.html'
  ) {
    await serveHtmlFile(
      response,
      SIMULATOR_PATH,
      'Could not load backtest_simulator.html.',
      request
    )
    return
  }

  if (url.pathname === '/ratio' || url.pathname === '/Nifty_50_1-4_Ratio_Strategy_Builder.html') {
    await serveHtmlFile(
      response,
      RATIO_PATH,
      'Could not load Nifty_50_1-4_Ratio_Strategy_Builder.html.',
      request
    )
    return
  }

  if (url.pathname === '/gemini-review' || url.pathname === '/gemini-layout-review.html') {
    await serveHtmlFile(
      response,
      GEMINI_REVIEW_PATH,
      'Could not load Gemini layout review page.',
      request
    )
    return
  }

  if (url.pathname === '/ladder' || url.pathname === '/Nifty_Ladder_Simulator.html') {
    await serveHtmlFile(
      response,
      LADDER_PATH,
      'Could not load Nifty_Ladder_Simulator.html.',
      request
    )
    return
  }

  // Daily chain snapshots: one compact JSON file per trading day under
  // snapshots/ (see scripts/capture-chain-snapshot.js). Only an exact ISO
  // date file or the index is servable — anything else falls through to
  // 404, so no directory traversal or arbitrary file reads.
  const snapMatch = /^\/snapshots\/(\d{4}-\d{2}-\d{2}\.json|index\.json)$/.exec(url.pathname)
  if (snapMatch) {
    await serveStaticFile(response, path.join(__dirname, 'snapshots', snapMatch[1]), request)
    return
  }

  if (
    url.pathname === '/history/nifty-option-history.csv.gz' ||
    url.pathname === '/history/nifty-option-history.json' ||
    /^\/history\/options-(index\.json|\d{4}-\d{2}\.csv\.gz)$/.test(url.pathname)
  ) {
    await serveStaticFile(
      response,
      path.join(__dirname, 'history', path.basename(url.pathname)),
      request
    )
    return
  }

  const assetName = url.pathname.slice(1)
  if (PUBLIC_ASSETS.has(assetName)) {
    await serveStaticFile(response, path.join(__dirname, assetName), request)
    return
  }

  replyJson(404, { error: 'Not found.' })
}

const server = http.createServer((request, response) => {
  handleRequest(request, response).catch((error) => {
    console.error(`Unhandled request error: ${error?.message || error}`)
    if (!response.headersSent) {
      sendJson(response, 500, { error: 'Internal server error.' }, request)
    } else {
      response.destroy()
    }
  })
})

server.listen(PORT, HOST, () => {
  const address = server.address()
  const listenPort = address && typeof address === 'object' ? address.port : PORT
  console.log(`Nifty Strategy Builder: http://${HOST}:${listenPort}/`)
  console.log('Close this window to stop the local NSE data bridge.')
})

server.on('error', (error) => {
  console.error(`Could not start the local NSE data bridge: ${error.message}`)
  process.exit(1)
})

let shuttingDown = false
function gracefulShutdown(signal) {
  if (shuttingDown) return
  shuttingDown = true
  console.log(`${signal} received, closing server...`)
  const force = setTimeout(() => {
    server.closeAllConnections?.()
    process.exit(0)
  }, 5000)
  force.unref?.()
  server.close(() => process.exit(0))
}
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'))
process.on('SIGINT', () => gracefulShutdown('SIGINT'))
