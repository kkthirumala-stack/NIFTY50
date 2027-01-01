'use strict'

const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const net = require('node:net')
const path = require('node:path')
const test = require('node:test')

async function getAvailablePort() {
  const listener = net.createServer()
  listener.listen(0, '127.0.0.1')
  await once(listener, 'listening')
  const { port } = listener.address()
  listener.close()
  await once(listener, 'close')
  return port
}

async function startServer({ preload = '', port, env = {} }) {
  const nodeArgs = []
  if (preload) {
    nodeArgs.push('--import', `data:text/javascript,${encodeURIComponent(preload)}`)
  }
  nodeArgs.push(path.join(__dirname, 'Nifty_Option_Chain_Server.js'))
  const child = spawn(process.execPath, nodeArgs, {
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(port),
      REDIS_URL: '',
      REDIS_HOST: '',
      GEMINI_ANALYSIS_ENABLED: 'false',
      GEMINI_API_KEY: '',
      GEMINI_MODEL: '',
      ...env,
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  let stderr = ''
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk) => {
    stderr += chunk
  })

  const baseUrl = `http://127.0.0.1:${port}`
  let ready = false
  for (let attempt = 0; attempt < 50 && !ready; attempt += 1) {
    if (child.exitCode !== null) {
      throw new Error(`Server exited before becoming ready: ${stderr}`)
    }
    try {
      ready = (await fetch(`${baseUrl}/health`)).ok
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
  }
  assert.equal(ready, true, `Server did not become ready: ${stderr}`)
  return { child, stderr, baseUrl }
}

test('coalesces simultaneous option-chain requests for the same expiry', async (t) => {
  const port = await getAvailablePort()
  const preload = `
    let chainFetchCount = 0;
    globalThis.fetch = async (input) => {
      await new Promise((resolve) => setTimeout(resolve, 40));
      if (String(input).includes('option-chain-contract-info')) {
        return { ok: true, json: async () => ({ expiryDates: ['05-Jun-2027'] }) };
      }
      chainFetchCount += 1;
      return {
        ok: true,
        json: async () => ({
          records: {
            underlyingValue: 24000,
            timestamp: 'chain-' + chainFetchCount,
            data: [{ expiryDates: '05-Jun-2027' }]
          }
        })
      };
    };
  `
  const { child, baseUrl } = await startServer({ preload, port })
  t.after(() => child.kill())

  const endpoint = `${baseUrl}/api/option-chain?symbol=NIFTY`
  const [firstResponse, secondResponse] = await Promise.all([fetch(endpoint), fetch(endpoint)])
  assert.equal(firstResponse.status, 200)
  assert.equal(secondResponse.status, 200)

  const first = await firstResponse.json()
  const second = await secondResponse.json()
  assert.equal(first.records.timestamp, 'chain-1')
  assert.equal(second.records.timestamp, first.records.timestamp)
})

test('accepts an ephemeral port value of 0', async (t) => {
  const preload = `
    globalThis.fetch = async (input) => {
      if (String(input).includes('option-chain-contract-info')) {
        return { ok: true, json: async () => ({ expiryDates: ['05-Jun-2027'] }) };
      }
      return {
        ok: true,
        json: async () => ({
          records: {
            underlyingValue: 24000,
            timestamp: 'chain-1',
            data: [{ expiryDates: '05-Jun-2027' }]
          }
        })
      };
    };
  `

  const child = spawn(
    process.execPath,
    [
      '--import',
      `data:text/javascript,${encodeURIComponent(preload)}`,
      path.join(__dirname, 'Nifty_Option_Chain_Server.js'),
    ],
    {
      env: { ...process.env, HOST: '127.0.0.1', PORT: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  )

  let stdout = ''
  let stderr = ''
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    stdout += chunk
  })
  child.stderr.on('data', (chunk) => {
    stderr += chunk
  })
  t.after(() => child.kill())

  let port = null
  for (let attempt = 0; attempt < 50 && !port; attempt += 1) {
    if (child.exitCode !== null) {
      throw new Error(`Server exited before becoming ready: ${stderr}`)
    }
    const match = stdout.match(/http:\/\/127\.0\.0\.1:(\d+)\//)
    if (match) {
      port = Number(match[1])
      break
    }
    await new Promise((resolve) => setTimeout(resolve, 20))
  }

  assert.equal(child.exitCode, null, `Server exited before ready: ${stderr}`)
  assert.ok(port > 0, `Server did not report a real port: ${stdout || stderr}`)
  const response = await fetch(`http://127.0.0.1:${port}/health`)
  assert.equal(response.status, 200)
})

test('adjust112 soft envelope: 200 ok:false upstreamStatus 502 when NSE fails (no browser console error)', async (t) => {
  const port = await getAvailablePort()
  const preload = `
    globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) });
  `
  const { child, baseUrl } = await startServer({ preload, port })
  t.after(() => child.kill())

  const response = await fetch(`${baseUrl}/api/option-chain?symbol=NIFTY`)
  assert.equal(response.status, 200, 'soft envelope, not HTTP 502')
  const payload = await response.json()
  assert.equal(payload.ok, false)
  assert.equal(payload.upstreamStatus, 502)
  assert.equal(payload.stale, true)
  assert.equal(payload.meta.freshness.live, false)
  assert.equal(payload.error, 'NSE returned HTTP 503.')
})

test('rejects a non-NIFTY symbol and an unknown expiry with 400', async (t) => {
  const port = await getAvailablePort()
  const preload = `
    globalThis.fetch = async (input) => {
      if (String(input).includes('option-chain-contract-info')) {
        return { ok: true, json: async () => ({ expiryDates: ['05-Jun-2027'] }) };
      }
      return {
        ok: true,
        json: async () => ({
          records: {
            underlyingValue: 24000,
            timestamp: 'chain-1',
            data: [{ expiryDates: '05-Jun-2027' }]
          }
        })
      };
    };
  `
  const { child, baseUrl } = await startServer({ preload, port })
  t.after(() => child.kill())

  const wrongSymbol = await fetch(`${baseUrl}/api/option-chain?symbol=BANKNIFTY`)
  assert.equal(wrongSymbol.status, 400)
  assert.equal((await wrongSymbol.json()).error, 'Only the NIFTY option chain is supported.')

  const unknownExpiry = await fetch(`${baseUrl}/api/option-chain?symbol=NIFTY&expiry=01-Jan-2099`)
  assert.equal(unknownExpiry.status, 400)
  assert.equal(
    (await unknownExpiry.json()).error,
    'The selected expiry is not in the current NSE contract list. Refresh and try again.'
  )
})

test('serves the portfolio workbench route', async (t) => {
  const port = await getAvailablePort()
  const { child, baseUrl } = await startServer({ port })
  t.after(() => child.kill())

  const response = await fetch(`${baseUrl}/portfolio`)
  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-type'), /text\/html/)
  assert.match(await response.text(), /NIFTY Portfolio Workbench/)
})

test('serves the backtest simulator route in separate window', async (t) => {
  const port = await getAvailablePort()
  const { child, baseUrl } = await startServer({ port })
  t.after(() => child.kill())

  const response = await fetch(`${baseUrl}/backtest`)
  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-type'), /text\/html/)
  assert.match(await response.text(), /OPTIONS SIMULATOR &amp; BACKTESTER/)
})

test('serves the automatic Gemini layout review page', async (t) => {
  const port = await getAvailablePort()
  const { child, baseUrl } = await startServer({ port })
  t.after(() => child.kill())

  const page = await fetch(`${baseUrl}/gemini-review`)
  assert.equal(page.status, 200)
  assert.match(page.headers.get('content-type'), /text\/html/)
  const html = await page.text()
  assert.match(html, /Get layout feedback from Gemini/)
  assert.match(html, /Capture and review/)
  assert.match(html, /set-gemini-api-key\.ps1/)
  assert.doesNotMatch(html, /type="password"|type="file"/)

  const helper = await fetch(`${baseUrl}/gemini-layout-review.js`)
  assert.equal(helper.status, 404)
})

test('keeps automatic Gemini review disabled until a local API key is configured', async (t) => {
  const port = await getAvailablePort()
  const { child, baseUrl } = await startServer({
    port,
    env: { GEMINI_API_KEY: '', NODE_ENV: 'development' },
  })
  t.after(() => child.kill())

  const status = await fetch(`${baseUrl}/api/gemini/review-status`)
  assert.equal(status.status, 200)
  const statusPayload = await status.json()
  assert.equal(statusPayload.enabled, false)
  assert.match(statusPayload.message, /set-gemini-api-key\.ps1/)

  const review = await fetch(`${baseUrl}/api/gemini/layout-review`, { method: 'POST' })
  assert.equal(review.status, 503)
  assert.match((await review.json()).error, /Set GEMINI_API_KEY/)
})

test('keeps automatic Gemini review disabled in production even when configured', async (t) => {
  const port = await getAvailablePort()
  const { child, baseUrl } = await startServer({
    port,
    env: { GEMINI_API_KEY: 'test-key', NODE_ENV: 'production' },
  })
  t.after(() => child.kill())

  const status = await fetch(`${baseUrl}/api/gemini/review-status`)
  assert.equal((await status.json()).enabled, false)

  const review = await fetch(`${baseUrl}/api/gemini/layout-review`, {
    method: 'POST',
    headers: { Origin: baseUrl },
  })
  assert.equal(review.status, 503)
  assert.match((await review.json()).error, /only from a local development server/)
})

test('rejects cross-origin requests for automatic Gemini review', async (t) => {
  const port = await getAvailablePort()
  const { child, baseUrl } = await startServer({
    port,
    env: { GEMINI_API_KEY: 'test-key', NODE_ENV: 'development' },
  })
  t.after(() => child.kill())

  const review = await fetch(`${baseUrl}/api/gemini/layout-review`, {
    method: 'POST',
    headers: { Origin: 'https://example.com' },
  })
  assert.equal(review.status, 403)
  assert.match((await review.json()).error, /must come from this local app/)
})

test('serves the daily historical CSV the back-dated simulator replays', async (t) => {
  const port = await getAvailablePort()
  const { child, baseUrl } = await startServer({ port })
  t.after(() => child.kill())

  const response = await fetch(`${baseUrl}/chain-data-daily.csv`)
  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-type'), /text\/csv/)
  const text = await response.text()
  assert.match(text, /^date,expiry,spot,ce_iv,pe_iv,source/m)
  assert.ok(text.includes('2025-01-08'), 'daily series starts 2025-01-08')
  assert.ok(text.includes('2026-11-17'), 'daily series ends 2026-11-17')
})

test('serves the compressed NSE option history with browser-decompressed CSV headers', async (t) => {
  const port = await getAvailablePort()
  const { child, baseUrl } = await startServer({ port })
  t.after(() => child.kill())

  const response = await fetch(`${baseUrl}/history/nifty-option-history.csv.gz`)
  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-type'), /text\/csv/)
  assert.equal(response.headers.get('content-encoding'), 'gzip')
  assert.match(
    await response.text(),
    /^date,expiry,spot,iv,ce_iv,pe_iv,strike,option_type,close,volume,source/m
  )

  const metadata = await fetch(`${baseUrl}/history/nifty-option-history.json`)
  assert.equal(metadata.status, 200)
  assert.match(metadata.headers.get('content-type'), /application\/json/)
})

test('serves only browser runtime assets and does not offer a URL proxy', async (t) => {
  const port = await getAvailablePort()
  const { child, baseUrl } = await startServer({ port })
  t.after(() => child.kill())

  for (const asset of [
    'payoff-math.js',
    'backtest-core.js',
    'historical-data.js',
    'libs/chart.umd.min.js',
  ]) {
    const response = await fetch(`${baseUrl}/${asset}`)
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type'), /text\/javascript/)
  }
  for (const route of [
    '/api/proxy',
    '/package.json',
    '/Nifty_Option_Chain_Server.js',
    '/gemini-layout-review.js',
    '/user_12leg_strategy.json',
  ]) {
    assert.equal((await fetch(baseUrl + route)).status, 404)
  }
})

test('serves analytical endpoints and handles OPTIONS preflight', async (t) => {
  const port = await getAvailablePort()
  const { child, baseUrl } = await startServer({ port })
  t.after(() => child.kill())

  // Test OPTIONS preflight
  const optRes = await fetch(`${baseUrl}/api/greeks`, { method: 'OPTIONS' })
  assert.equal(optRes.status, 204)
  assert.equal(optRes.headers.get('access-control-allow-origin'), '*')

  // Test /api/greeks
  const greeksRes = await fetch(`${baseUrl}/api/greeks`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'CE', spot: 24000, strike: 24000, years: 0.1, vol: 0.15 }),
  })
  assert.equal(greeksRes.status, 200)
  const greeks = await greeksRes.json()
  assert.ok(greeks.delta > 0.4 && greeks.delta < 0.6)

  // Test /api/expected-move
  const emRes = await fetch(`${baseUrl}/api/expected-move`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ spot: 24000, vol: 0.15, years: 30 / 365 }),
  })
  assert.equal(emRes.status, 200)
  const em = await emRes.json()
  assert.ok(em.move > 0)

  // Invalid numeric inputs (spot <= 0) must be 400, not a 200 zero-move
  const emBadRes = await fetch(`${baseUrl}/api/expected-move`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ spot: -1, vol: 0.15, years: 30 / 365 }),
  })
  assert.equal(emBadRes.status, 400)

  // Test /api/pop
  const popRes = await fetch(`${baseUrl}/api/pop`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      breakevens: [23500, 24500],
      spot: 24000,
      years: 30 / 365,
      vol: 0.15,
      profitInside: true,
    }),
  })
  assert.equal(popRes.status, 200)
  const popData = await popRes.json()
  assert.ok(popData.pop > 10 && popData.pop < 99)
})

test('rejects payload exceeding MAX_PAYLOAD_BYTES in readJsonBody', async (t) => {
  const port = await getAvailablePort()
  const { child, baseUrl } = await startServer({ port })
  t.after(() => child.kill())

  const oversized = 'x'.repeat(1024 * 1024 + 50)
  const res = await fetch(`${baseUrl}/api/greeks`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ large: oversized }),
  }).catch((err) => ({ error: err.message }))

  // Request should fail or return 500 error because socket was destroyed or error caught
  assert.ok(res.error || res.status === 500)
})

test('adjust105: option-chain + nse carry server meta freshness; cache hit flagged', async (t) => {
  const port = await getAvailablePort()
  const preload = `
    globalThis.fetch = async (input) => {
      if (String(input).includes('option-chain-contract-info')) {
        return { ok: true, json: async () => ({ expiryDates: ['05-Jun-2027'] }) };
      }
      return { ok: true, json: async () => ({ records: {
        underlyingValue: 24000, timestamp: '02-Jan-2020 15:40:14',
        data: [{ expiryDates: '05-Jun-2027' }] } }) };
    };
  `
  const { child, baseUrl } = await startServer({ preload, port })
  t.after(() => child.kill())
  const first = await (await fetch(`${baseUrl}/api/option-chain?symbol=NIFTY`)).json()
  assert.equal(first.records.timestamp, '02-Jan-2020 15:40:14', 'records unchanged')
  assert.equal(first.meta.schema, 'nifty-chain-meta-v1')
  assert.equal(first.meta.build, 'adjust105')
  assert.equal(first.meta.source, 'NSE')
  assert.equal(first.meta.expiry, '05-Jun-2027')
  assert.equal(first.meta.chainTimestamp, '02-Jan-2020 15:40:14')
  assert.equal(first.meta.chainTimestampIso, '2020-01-02T10:10:14.000Z') // IST -> UTC
  assert.ok(Number.isFinite(Date.parse(first.meta.fetchedAt)))
  assert.ok(Number.isFinite(Date.parse(first.meta.servedAt)))
  assert.equal(first.meta.cache.hit, false)
  assert.equal(first.meta.cache.ttlMs, 5000)
  assert.equal(first.meta.freshness.state, 'last-close')
  assert.equal(first.meta.freshness.stale, true)
  assert.equal(first.meta.freshness.live, false)
  assert.match(first.meta.freshness.label, /Thursday close/)
  assert.ok(first.meta.freshness.ageMin > 0)
  const second = await (await fetch(`${baseUrl}/api/option-chain?symbol=NIFTY`)).json()
  assert.equal(second.meta.cache.hit, true, 'second serve within TTL is cache hit')
  assert.equal(
    second.meta.fetchedAt,
    first.meta.fetchedAt,
    'fetchedAt is upstream fetch, not serve'
  )
  const nse = await (await fetch(`${baseUrl}/api/nse`)).json()
  assert.equal(nse.spot, 24000)
  assert.equal(nse.timestamp, '02-Jan-2020 15:40:14')
  assert.equal(nse.meta.schema, 'nifty-chain-meta-v1')
  assert.equal(nse.meta.freshness.stale, true)
})

test('adjust105: garbage chain timestamp meta is unknown/stale, never live', async (t) => {
  const port = await getAvailablePort()
  const preload = `
    globalThis.fetch = async (input) => {
      if (String(input).includes('option-chain-contract-info')) {
        return { ok: true, json: async () => ({ expiryDates: ['05-Jun-2027'] }) };
      }
      return { ok: true, json: async () => ({ records: {
        underlyingValue: 24000, timestamp: 'chain-1',
        data: [{ expiryDates: '05-Jun-2027' }] } }) };
    };
  `
  const { child, baseUrl } = await startServer({ preload, port })
  t.after(() => child.kill())
  const payload = await (await fetch(`${baseUrl}/api/option-chain?symbol=NIFTY`)).json()
  assert.equal(payload.meta.chainTimestampIso, null)
  assert.equal(payload.meta.freshness.state, 'unknown')
  assert.equal(payload.meta.freshness.stale, true)
  assert.equal(payload.meta.freshness.live, false)
  assert.equal(payload.meta.freshness.ageMin, null)
})

test('adjust128: /api/history returns dated closes from Yahoo chart and rejects a missing symbol', async (t) => {
  const port = await getAvailablePort()
  const preload = `
    globalThis.fetch = async (input) => {
      if (String(input).includes('finance.yahoo.com') && String(input).includes('interval=1d')) {
        return { ok: true, json: async () => ({ chart: { result: [{
          meta: { symbol: 'RELIANCE.NS', gmtoffset: 19800 },
          timestamp: [1766764800, 1766851200, 1766937600, 1767024000],
          indicators: { quote: [{ close: [1210.5, null, 1234.25, 1240] }] } }] } }) };
      }
      return { ok: false, status: 500, json: async () => ({}) };
    };
  `
  const { child, baseUrl } = await startServer({ preload, port })
  t.after(() => child.kill())
  const history = await (await fetch(`${baseUrl}/api/history?symbol=RELIANCE.NS`)).json()
  assert.equal(history.symbol, 'RELIANCE.NS')
  assert.equal(history.rows.length, 3, 'null close dropped')
  assert.deepEqual(history.rows[0], { date: '2025-12-26', close: 1210.5 })
  assert.ok(history.rows[1].date < history.rows[2].date, 'dates ascending')
  assert.equal(history.meta.schema, 'nifty-history-meta-v1')
  assert.equal(history.meta.source, 'Yahoo Finance')
  const missing = await fetch(`${baseUrl}/api/history`)
  assert.equal(missing.status, 400)
  const body = await missing.json()
  assert.match(body.error, /symbol is required/)
})

// A pretend NSE and clock inside the server. Asking /api/quote for ^MODE… or
// ^SKIP… (seconds) changes them.
const PRETEND_NSE = `
  const now = Date.now.bind(Date), start = now();
  let skip = 0, mode = 'OK', chains = 0;
  // Friday 1 Jan 2027, 11:01 am IST
  Date.now = () => Date.parse('2027-01-01T11:01:00+05:30') + (now() - start) + skip;
  const reply = (body) => ({ ok: true, status: 200, headers: new Headers(), json: async () => body });
  globalThis.fetch = async (input) => {
    const u = decodeURIComponent(String(input));
    if (u.includes('yahoo')) {
      const m = /\\^(MODE|SKIP)([A-Z0-9]+)/.exec(u);
      if (m && m[1] === 'MODE') mode = m[2];
      if (m && m[1] === 'SKIP') skip += Number(m[2]) * 1000;
      return reply({ chart: { result: [{ meta: { regularMarketPrice: chains } }] } });
    }
    if (u.includes('option-chain-v3')) chains += 1;
    if (mode === '403') return { ok: false, status: 403, headers: new Headers() };
    if (mode === 'PAGE') return { ...reply(), json: async () => { throw new SyntaxError('<html>') } };
    if (mode === 'HANG') {
      skip += 6000;
      throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    }
    if (u.includes('contract-info'))
      return reply({ expiryDates: ['05-Jan-2027', '12-Jan-2027', '19-Jan-2027'] });
    const first = u.includes('05-Jan-2027');
    return reply({ records: { underlyingValue: 25300, timestamp: '01-Jan-2027 11:00:00',
      data: mode === 'EMPTY' && first ? [] : [{ strikePrice: 25300 }] } });
  };
`
async function pretendNse(t) {
  const port = await getAvailablePort()
  const { child, baseUrl } = await startServer({ preload: PRETEND_NSE, port })
  t.after(() => child.kill())
  const get = async (route) => (await fetch(baseUrl + route)).json()
  const tell = (what) => get(`/api/quote?symbol=${encodeURIComponent('^' + what)}`)
  return { get, tell, baseUrl, chain: () => get('/api/option-chain?symbol=NIFTY') }
}

test('when NSE stops answering, the last chain is served and never called live', async (t) => {
  const { tell, chain } = await pretendNse(t)
  const first = await chain()
  assert.equal(first.meta.freshness.live, true)
  assert.equal(first.meta.cache.stale, false)
  let wait = 120 // a new number each time: quotes are remembered by symbol
  for (const mode of ['403', 'PAGE', 'HANG']) {
    await tell('MODE' + mode)
    await tell('SKIP' + wait++)
    const body = await chain()
    assert.equal(body.records.underlyingValue, 25300, mode)
    assert.equal(body.meta.cache.stale, true, mode)
    assert.equal(body.meta.freshness.live, false, mode)
    assert.match(body.meta.freshness.label, /NSE not answering/)
    assert.ok(body.meta.upstreamError, mode)
  }
  const { price } = await tell('COUNT')
  await chain()
  assert.equal((await tell('COUNT2')).price, price, 'not asked again for ten seconds')
  await tell('SKIP90000')
  assert.equal((await chain()).ok, false, 'a day-old chain is not served')
  await tell('MODEOK')
  await tell('SKIP60')
  assert.equal((await chain()).meta.cache.stale, false, 'recovers')
})

test('an expiry that is over gives the next one; a later one is never swapped', async (t) => {
  const { get, tell, chain } = await pretendNse(t)
  await chain()
  await tell('MODEEMPTY')
  await tell('SKIP20')
  const body = await chain()
  assert.equal(body.records.selectedExpiry, '12-Jan-2027')
  assert.deepEqual(body.records.expiryDates, ['12-Jan-2027', '19-Jan-2027'])
  assert.equal(body.meta.requestedExpiry, '05-Jan-2027')
  assert.equal(body.meta.expiryFallback, true)
  assert.equal((await get('/api/nse')).expiry, '12-Jan-2027')
  const later = await get('/api/option-chain?symbol=NIFTY&expiry=19-Jan-2027')
  assert.equal(later.records.selectedExpiry, '19-Jan-2027')
  assert.equal(later.records.expiryDates.length, 3)
})

test('quotes and histories are only for Indian symbols', async (t) => {
  const { baseUrl } = await pretendNse(t)
  for (const route of ['quote', 'history'])
    for (const bad of ['BTC-USD', '../v7/quote', 'AAPL']) {
      const url = `${baseUrl}/api/${route}?symbol=${encodeURIComponent(bad)}`
      assert.equal((await fetch(url)).status, 400, `${route} ${bad}`)
    }
  for (const good of ['^INDIAVIX', 'M&M.NS', 'BAJAJ-AUTO.NS'])
    assert.equal(
      (await fetch(`${baseUrl}/api/quote?symbol=${encodeURIComponent(good)}`)).status,
      200
    )
})
