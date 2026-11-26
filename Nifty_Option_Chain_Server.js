
'use strict';

const http = require('node:http');
const { readFile } = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const fetch = require('node-fetch');

const HOST = process.env.HOST || '127.0.0.1';
const DEFAULT_PORT = 8765;
const resolvePort = (value) => {
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : DEFAULT_PORT;
};
const PORT = resolvePort(process.env.PORT);
const APP_PATH = path.join(__dirname, 'Nifty_Strategy_Builder.html');
const PORTFOLIO_PATH = path.join(__dirname, 'Nifty_Portfolio.html');
const SIMULATOR_PATH = path.join(__dirname, 'backtest_simulator.html');
const NSE_BASE = 'https://www.nseindia.in';
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130 Safari/537.36';
const expiryCacheTtl = 60_000;
const chainCacheTtl = 5_000;
let expiryCache = null;
let expiryRequest = null;
const chainCache = new Map();
const chainRequests = new Map();

function reqId() {
  return crypto.randomBytes(6).toString('hex');
}

function log(obj) {
  try {
    console.log(JSON.stringify({ ts: new Date().toISOString(), ...obj }));
  } catch {
    console.log(String(obj));
  }
}

// Redis is optional: when REDIS_URL is unset or Redis is unreachable these
// helpers resolve to null / no-op so the in-memory caches below stay authoritative.
// The redis module is required lazily and only when configured, so the server
// never loads it (or opens sockets) in environments without Redis.
function redisConfigured() {
  return Boolean(process.env.REDIS_URL || process.env.REDIS_HOST);
}
async function cacheGet(key) {
  if (!redisConfigured()) return null;
  try {
    const { getJson } = require('./src/redis/cache');
    return await getJson(key);
  } catch { return null; }
}
async function cacheSet(key, value, ttlSeconds) {
  if (!redisConfigured()) return;
  try {
    const { setJson } = require('./src/redis/cache');
    await setJson(key, value, ttlSeconds);
  } catch { /* cache write is best-effort */ }
}

// CORS headers so the HTML can be opened as file:// and still fetch http://127.0.0.1:8765/...
const CORS_HEADERS = { 'Access-Control-Allow-Origin': '*' };

async function fetchNseJson(url) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetch(url, {
      headers: {
        Accept: 'application/json',
        Referer: `${NSE_BASE}/option-chain`,
        'User-Agent': USER_AGENT
      },
      signal: controller.signal,
      cache: 'no-store'
    });
    if (!response.ok) {
      throw new Error(`NSE returned HTTP ${response.status}.`);
    }
    try {
      return await response.json();
    } catch {
      throw new Error('NSE returned a non-JSON response. Try again later.');
    }
  } finally {
    clearTimeout(timeout);
  }
}

async function getExpiryDates() {
  if (expiryCache && expiryCache.expiresAt > Date.now()) {
    return expiryCache.expiryDates;
  }
  const redisExpiry = await cacheGet('nse:expiry:nifty');
  if (Array.isArray(redisExpiry) && redisExpiry.length) {
    expiryCache = { expiryDates: redisExpiry, expiresAt: Date.now() + expiryCacheTtl };
    return redisExpiry;
  }
  if (expiryRequest) {
    return expiryRequest;
  }

  expiryRequest = (async () => {
    const data = await fetchNseJson(`${NSE_BASE}/api/option-chain-contract-info?symbol=NIFTY`);
    if (!Array.isArray(data.expiryDates) || !data.expiryDates.length) {
      throw new Error('NSE returned no NIFTY expiry dates.');
    }
    expiryCache = { expiryDates: data.expiryDates, expiresAt: Date.now() + expiryCacheTtl };
    await cacheSet('nse:expiry:nifty', data.expiryDates, 60);
    return expiryCache.expiryDates;
  })();
  try {
    return await expiryRequest;
  } finally {
    expiryRequest = null;
  }
}

async function getOptionChain(expiry) {
  const cached = chainCache.get(expiry);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }
  const redisChain = await cacheGet(`nse:chain:${expiry}`);
  if (redisChain && redisChain.records) {
    chainCache.set(expiry, { data: redisChain, expiresAt: Date.now() + chainCacheTtl });
    return redisChain;
  }
  if (chainRequests.has(expiry)) {
    return chainRequests.get(expiry);
  }

  const request = (async () => {
    const url = new URL(`${NSE_BASE}/api/option-chain-v3`);
    url.searchParams.set('type', 'Indices');
    url.searchParams.set('symbol', 'NIFTY');
    url.searchParams.set('expiry', expiry);
    const source = await fetchNseJson(url);
    const records = source.records;
    if (!records || !Array.isArray(records.data) || !records.data.length) {
      throw new Error(`NSE returned no option rows for ${expiry}.`);
    }

    const rows = records.data.map((row) => ({
      ...row,
      expiryDate: row.expiryDates || expiry
    }));
    const data = {
      records: {
        underlyingValue: Number(records.underlyingValue),
        timestamp: records.timestamp || '',
        expiryDates: await getExpiryDates(),
        selectedExpiry: expiry,
        data: rows
      }
    };
    chainCache.set(expiry, { data, expiresAt: Date.now() + chainCacheTtl });
    await cacheSet(`nse:chain:${expiry}`, data, 5);
    return data;
  })();
  chainRequests.set(expiry, request);
  try {
    return await request;
  } finally {
    if (chainRequests.get(expiry) === request) {
      chainRequests.delete(expiry);
    }
  }
}

const STATIC_TYPES = {
  '.js': 'text/javascript; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
};
const PUBLIC_ASSETS = new Set(['payoff-math.js', 'backtest-core.js', 'chain-data.csv', 'libs/chart.umd.min.js']);

async function serveHtmlFile(response, filePath, errorMessage) {
  try {
    const html = await readFile(filePath);
    response.writeHead(200, {
      ...CORS_HEADERS,
      'Cache-Control': 'no-store',
      'Content-Type': 'text/html; charset=utf-8'
    });
    response.end(html);
  } catch (error) {
    console.error(`${errorMessage}: ${error.message}`);
    sendJson(response, 500, { error: errorMessage });
  }
}

async function serveStaticFile(response, filePath) {
  try {
    const body = await readFile(filePath);
    response.writeHead(200, {
      ...CORS_HEADERS,
      'Cache-Control': 'no-store',
      'Content-Type': STATIC_TYPES[path.extname(filePath)] || 'application/octet-stream'
    });
    response.end(body);
  } catch {
    sendJson(response, 404, { error: 'Not found.' });
  }
}

function sendJson(response, status, data) {
  response.writeHead(status, {
    ...CORS_HEADERS,
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json; charset=utf-8'
  });
  response.end(JSON.stringify(data));
}

const GEMINI_API_KEY = process.env.GEMINI_API_KEY || '';
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-2.0-flash';
const GEMINI_TIMEOUT_MS = Number(process.env.GEMINI_TIMEOUT_MS || 30000);
const GEMINI_MAX_RETRIES = Number(process.env.GEMINI_MAX_RETRIES || 2);
const MAX_LEGS = Number(process.env.MAX_LEGS || 12);
const NIFTY_LOT_SIZE = Number(process.env.NIFTY_LOT_SIZE || 75);
const MAX_BODY_BYTES = 64 * 1024;
const ANALYSIS_CACHE_TTL_MS = Number(process.env.ANALYSIS_CACHE_TTL_MS || 300_000);
const ANALYSIS_CACHE_MAX = Number(process.env.ANALYSIS_CACHE_MAX || 500);
const analysisCache = new Map();

function isRetryableGeminiError(status, error) {
  const msg = error?.message || '';
  return status === 429 || status === 503 || status === 408 || /fetch failed|network|ECONNRESET|ETIMEDOUT|timeout/i.test(msg);
}

function parseRetryAfter(header) {
  if (!header) return null;
  const seconds = Number(header);
  return Number.isFinite(seconds) ? seconds : null;
}

function backoff(attempt) {
  return new Promise((resolve) => setTimeout(resolve, 700 * (attempt + 1)));
}

async function fetchWithRetry(url, options, id) {
  let lastError;
  for (let attempt = 0; attempt <= GEMINI_MAX_RETRIES; attempt++) {
    let response;
    try {
      response = await fetch(url, { ...options, signal: AbortSignal.timeout(GEMINI_TIMEOUT_MS) });
    } catch (error) {
      lastError = error;
      log({ level: 'warn', reqId: id, stage: 'gemini.retry', attempt: attempt + 1, error: error?.message || 'network error' });
      if (!isRetryableGeminiError(undefined, error) || attempt === GEMINI_MAX_RETRIES) {
        throw error;
      }
      await backoff(attempt);
      continue;
    }
    if (response.ok) return response;
    lastError = new Error(`Gemini HTTP ${response.status}`);
    lastError.status = response.status;
    lastError.retryAfterSec = parseRetryAfter(response.headers.get('retry-after'));
    log({ level: 'warn', reqId: id, stage: 'gemini.retry', attempt: attempt + 1, status: response.status });
    if (!isRetryableGeminiError(response.status, lastError) || attempt === GEMINI_MAX_RETRIES) {
      throw lastError;
    }
    await backoff(attempt);
  }
  throw lastError;
}

function legFingerprint({ spot, legs }) {
  const payload = JSON.stringify({
    spot: Number(spot),
    legs: legs.map((l) => ({
      action: String(l.action).toUpperCase(),
      type: String(l.type).toUpperCase(),
      strike: Number(l.strike),
      premium: Number(l.premium ?? l.entryPrice ?? 0),
      lots: Number(l.lots ?? 1),
      qty: Number(l.qty ?? 0)
    }))
  });
  let hash = 0;
  for (let i = 0; i < payload.length; i++) {
    hash = ((hash << 5) - hash + payload.charCodeAt(i)) | 0;
  }
  return hash.toString(16);
}

async function handleGeminiAnalyze(request, response) {
  let body = {};
  try {
    const raw = await new Promise((resolve, reject) => {
      let data = '';
      request.on('data', (chunk) => {
        data += chunk;
        if (Buffer.byteLength(data) > MAX_BODY_BYTES) {
          reject(new Error('Request body too large.'));
          request.destroy();
        }
      });
      request.on('end', () => {
        try { resolve(JSON.parse(data)); } catch { reject(new Error('Invalid JSON body.')); }
      });
      request.on('error', reject);
    });
    body = raw;
  } catch (error) {
    sendJson(response, 400, { error: error.message });
    return;
  }

  const id = reqId();
  const t0 = Date.now();

  const { spot, legs, maxProfit, maxLoss, netPrem, breakevens, greeks } = body;
  if (!Array.isArray(legs) || !legs.length) {
    sendJson(response, 400, { error: 'No legs provided.', reqId: id });
    return;
  }
  if (legs.length > MAX_LEGS) {
    sendJson(response, 400, { error: `Too many legs (max ${MAX_LEGS}).`, reqId: id });
    return;
  }
  const spotNum = Number(spot);
  if (!Number.isFinite(spotNum) || spotNum <= 0) {
    sendJson(response, 400, { error: 'spot must be a positive number.', reqId: id });
    return;
  }
  for (let i = 0; i < legs.length; i++) {
    const l = legs[i];
    if (!l || typeof l !== 'object') {
      sendJson(response, 400, { error: `Leg ${i + 1} is invalid.`, reqId: id });
      return;
    }
    const strike = Number(l.strike);
    const premium = Number(l.premium ?? l.entryPrice ?? 0);
    const lots = Number(l.lots ?? 1);
    const qty = Number(l.qty ?? lots * NIFTY_LOT_SIZE);
    const action = String(l.action ?? '').toUpperCase();
    const type = String(l.type ?? '').toUpperCase();
    if (!Number.isFinite(strike) || strike <= 0) {
      sendJson(response, 400, { error: `Leg ${i + 1}: strike must be a positive number.`, reqId: id });
      return;
    }
    if (!Number.isFinite(premium) || premium < 0) {
      sendJson(response, 400, { error: `Leg ${i + 1}: premium must be non-negative.`, reqId: id });
      return;
    }
    if (!Number.isFinite(lots) || lots < 1 || !Number.isInteger(lots)) {
      sendJson(response, 400, { error: `Leg ${i + 1}: lots must be a positive integer.`, reqId: id });
      return;
    }
    if (!Number.isFinite(qty) || qty < 1) {
      sendJson(response, 400, { error: `Leg ${i + 1}: qty must be a positive number.`, reqId: id });
      return;
    }
    if (action !== 'BUY' && action !== 'SELL') {
      sendJson(response, 400, { error: `Leg ${i + 1}: action must be BUY or SELL.`, reqId: id });
      return;
    }
    if (type !== 'CE' && type !== 'PE') {
      sendJson(response, 400, { error: `Leg ${i + 1}: type must be CE or PE.`, reqId: id });
      return;
    }
  }

  const legLines = legs.map((l, i) => {
    const entry = Number(l.entryPrice ?? l.premium ?? 0);
    const strike = Number(l.strike);
    const premium = Number(l.premium ?? entry);
    const lots = Number(l.lots ?? 1);
    const qty = Number(l.qty ?? lots * NIFTY_LOT_SIZE);
    const notional = (premium * qty).toFixed(2);
    const action = String(l.action).toUpperCase() === 'BUY' ? 'BUY' : 'SELL';
    const type = String(l.type).toUpperCase() === 'CE' ? 'Call (CE)' : 'Put (PE)';
    return `${i + 1}. ${action} ${type} Strike=${strike} Premium=${premium} Lots=${lots} Qty=${qty} Notional≈₹${notional}`;
  }).join('\n');

  log({ level: 'info', reqId: id, stage: 'analyze.request', legs: legs.length, spot: spotNum, model: GEMINI_MODEL });

  if (!GEMINI_API_KEY) {
    sendJson(response, 500, { error: 'GEMINI_API_KEY is not set on the server.', reqId: id });
    return;
  }

  const buys = legs.filter((l) => String(l.action).toUpperCase() === 'BUY').length;
  const hasCall = legs.some((l) => String(l.type).toUpperCase() === 'CE');
  const hasPut = legs.some((l) => String(l.type).toUpperCase() === 'PE');
  let strategyHint = 'Multi-leg options strategy';
  if (legs.length === 1) strategyHint = buys ? 'Single-leg long option' : 'Single-leg short option';
  else if (hasCall && hasPut && buys === legs.length - buys) strategyHint = 'Straddle/Strangle/Iron Condor family';
  else if (!hasPut) strategyHint = buys >= legs.length - buys ? 'Call-only debit structure' : 'Call credit structure';
  else if (!hasCall) strategyHint = buys >= legs.length - buys ? 'Put-only debit structure' : 'Put credit structure';

  const fingerprint = legFingerprint({ spot: spotNum, legs });
  const cached = analysisCache.get(fingerprint);
  if (cached && cached.expiresAt > Date.now()) {
    log({ level: 'info', reqId: id, stage: 'analyze.cache.hit', fingerprint });
    sendJson(response, 200, { analysis: cached.text, model: GEMINI_MODEL, cached: true, reqId: id, tookMs: Date.now() - t0 });
    return;
  }

  const prompt = `You are an expert NSE options strategist and risk manager. Analyze the following NIFTY trade and return a concise, actionable report.

Strategy family: ${strategyHint}
Spot (NIFTY): ${spot ?? 'unknown'}
Contract context: NIFTY lot size = ${NIFTY_LOT_SIZE} per lot; contract multiplier = 1. Per-leg notional ≈ Premium × Qty.
Max Profit: ${maxProfit ?? 'unbounded/unknown'}
Max Loss: ${maxLoss ?? 'unknown'}
Net Premium: ${netPrem ?? 'unknown'}
Breakevens: ${Array.isArray(breakevens) ? (breakevens.join(', ') || 'n/a') : (breakevens ?? 'n/a')}

Greek Aggregates (portfolio):
Delta: ${greeks?.delta ?? 'n/a'}  Gamma: ${greeks?.gamma ?? 'n/a'}  Theta/Day: ${greeks?.theta ?? 'n/a'}  Vega: ${greeks?.vega ?? 'n/a'}
Interpret deltas as directional exposure; positive theta means time decay favors the position; high gamma/vega near expiry increases P&L swing.

Legs (entry; notional = Premium × Qty):
${legLines}

Risk guidelines:
- Long options: max loss limited to premium paid.
- Short/naked options and undefined-risk spreads: flag as undefined-risk; estimate margin roughly as SPAN-like exposure (underlying move × qty) plus premium, not just premium.
- Flag strikes far from spot as low-probability; flag net credit structures with undefined downside.

Return EXACTLY these sections in plain text, each on its own line:
Outlook: ...
Payoff: ...
Risk: ...
Adjustments: ...
Confidence: <low|medium|high> — one-line reason.

Be specific to the actual strikes and premiums. Flag if the structure is undefined-risk. Include an estimated margin cue for short/undefined-risk legs. Keep the whole report under 350 words. Do not add disclaimers or extra sections.`;

  const geminiRequestBody = JSON.stringify({
    systemInstruction: {
      parts: [{ text: 'You are a disciplined, risk-first NSE options strategist. You never give personalized financial advice and you always prioritize capital preservation and undefined-risk warnings.' }]
    },
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig: { temperature: 0.4, maxOutputTokens: 1024, topP: 0.9 }
  });

  let geminiResponse;
  try {
    geminiResponse = await fetchWithRetry(
      `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: geminiRequestBody },
      id
    );
  } catch (error) {
    const status = error?.status ?? 502;
    const isClientError = status >= 400 && status < 500;
    log({ level: 'error', reqId: id, stage: 'gemini.error', status, message: error?.message || 'Gemini request failed.', ms: Date.now() - t0 });
    sendJson(response, isClientError ? status : 502, {
      error: error?.message || 'Gemini request failed.',
      upstreamStatus: status,
      retryable: status === 429 || (status >= 500 && status < 600),
      retryAfterSec: error?.retryAfterSec ?? null,
      reqId: id
    });
    return;
  }

  let data;
  try {
    data = await geminiResponse.json();
  } catch {
    sendJson(response, 502, { error: `Gemini returned non-JSON body (HTTP ${geminiResponse.status}).`, reqId: id });
    return;
  }

  if (!geminiResponse.ok) {
    const status = geminiResponse.status;
    const upstream = data?.error?.message || 'Gemini request failed.';
    log({ level: 'warn', reqId: id, stage: 'gemini.http-error', status, ms: Date.now() - t0 });
    if (status === 400 || status === 401 || status === 403) {
      sendJson(response, 502, { error: `Gemini API error (${status}): ${upstream}`, upstreamStatus: status, reqId: id });
    } else if (status === 429) {
      sendJson(response, 503, { error: 'Gemini rate-limited. Retry shortly.', upstreamStatus: 429, retryable: true, retryAfterSec: geminiResponse.headers.get('retry-after'), reqId: id });
    } else if (status >= 500) {
      sendJson(response, 503, { error: `Gemini service unavailable (${status}).`, upstreamStatus: status, retryable: true, reqId: id });
    } else {
      sendJson(response, 502, { error: `Gemini request failed (HTTP ${status}).`, reqId: id });
    }
    return;
  }

  const candidates = Array.isArray(data.candidates) ? data.candidates : [];
  const finishReason = candidates[0]?.finishReason;
  const safetyRatings = candidates[0]?.safetyRatings;
  const blockReason = data?.promptFeedback?.blockReason;
  const blockMessage = data?.promptFeedback?.blockReasonMessage;

  let text = '';
  for (const candidate of candidates) {
    const parts = (candidate?.content?.parts ?? []).filter((p) => p && typeof p.text === 'string');
    if (parts.length) {
      text = parts.map((p) => p.text).join('\n');
      break;
    }
  }
  text = text.trim();

  if (!text) {
    let reason = blockReason || (finishReason ? `finish_reason=${finishReason}` : 'empty response');
    if (Array.isArray(safetyRatings) && safetyRatings.length) {
      const blocked = safetyRatings.filter((r) => r.blocked).map((r) => r.category).join(', ');
      if (blocked) reason += `; safety_blocked=${blocked}`;
    }
    log({ level: 'warn', reqId: id, stage: 'gemini.empty', reason, ms: Date.now() - t0 });
    sendJson(response, 502, {
      error: `Gemini returned no text (${reason}).${blockMessage ? ` ${blockMessage}` : ''}`,
      blockReason,
      blockMessage,
      finishReason,
      safetyRatings,
      reqId: id
    });
    return;
  }

  if (analysisCache.size >= ANALYSIS_CACHE_MAX) {
    const firstKey = analysisCache.keys().next().value;
    analysisCache.delete(firstKey);
  }
  analysisCache.set(fingerprint, { text, expiresAt: Date.now() + ANALYSIS_CACHE_TTL_MS });

  log({ level: 'info', reqId: id, stage: 'gemini.response', status: geminiResponse.status, finishReason, ms: Date.now() - t0 });
  sendJson(response, 200, { analysis: text, model: GEMINI_MODEL, finishReason, cached: false, reqId: id, tookMs: Date.now() - t0 });
}

const server = http.createServer(async (request, response) => {
  const id = reqId();
  log({ level: 'info', reqId: id, method: request.method, url: request.url });
  const url = new URL(request.url, `http://${HOST}:${PORT}`);

  if (url.pathname === '/health') {
    sendJson(response, 200, { status: 'ok' });
    return;
  }

  if (request.method === 'POST' && url.pathname === '/api/analyze') {
    await handleGeminiAnalyze(request, response);
    return;
  }

  if (request.method !== 'GET') {
    sendJson(response, 405, { error: 'Only GET requests are supported.' });
    return;
  }

  if (url.pathname === '/api/option-chain') {
    if (url.searchParams.get('symbol') !== 'NIFTY') {
      sendJson(response, 400, { error: 'Only the NIFTY option chain is supported.' });
      return;
    }
    try {
      const expiryDates = await getExpiryDates();
      const requestedExpiry = url.searchParams.get('expiry');
      const expiry = requestedExpiry || expiryDates[0];
      if (!expiryDates.includes(expiry)) {
        sendJson(response, 400, { error: 'The selected expiry is not in the current NSE contract list. Refresh and try again.' });
        return;
      }
      const data = await getOptionChain(expiry);
      sendJson(response, 200, data);
    } catch (error) {
      const message = error.name === 'AbortError'
        ? 'NSE did not respond within 15 seconds.'
        : error.message;
      console.error(`NSE option-chain request failed: ${message}`);
      sendJson(response, 502, { error: message });
    }
    return;
  }

  if (url.pathname === '/' || url.pathname === '/Nifty_Strategy_Builder.html') {
    await serveHtmlFile(response, APP_PATH, 'Could not load Nifty_Strategy_Builder.html.');
    return;
  }

  if (url.pathname === '/portfolio' || url.pathname === '/Nifty_Portfolio.html') {
    await serveHtmlFile(response, PORTFOLIO_PATH, 'Could not load Nifty_Portfolio.html.');
    return;
  }

  if (url.pathname === '/backtest' || url.pathname === '/simulator' || url.pathname === '/backtest_simulator.html') {
    await serveHtmlFile(response, SIMULATOR_PATH, 'Could not load backtest_simulator.html.');
    return;
  }

  const assetName = url.pathname.slice(1);
  if (PUBLIC_ASSETS.has(assetName)) {
    await serveStaticFile(response, path.join(__dirname, assetName));
    return;
  }

  sendJson(response, 404, { error: 'Not found.' });
});

server.listen(PORT, HOST, () => {
  const address = server.address();
  const listenPort = (address && typeof address === 'object') ? address.port : PORT;
  console.log(`Nifty Strategy Builder: http://${HOST}:${listenPort}/`);
  console.log('Close this window to stop the local NSE data bridge.');
});

server.on('error', (error) => {
  console.error(`Could not start the local NSE data bridge: ${error.message}`);
  process.exit(1);
});
