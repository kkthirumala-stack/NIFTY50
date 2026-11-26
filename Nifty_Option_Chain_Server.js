
'use strict';

const http = require('node:http');
const { readFile } = require('node:fs/promises');
const path = require('node:path');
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

async function handleGeminiAnalyze(request, response) {
  let body = {};
  try {
    const raw = await new Promise((resolve, reject) => {
      let data = '';
      request.on('data', (chunk) => { data += chunk; });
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

  const { spot, legs, maxProfit, maxLoss, netPrem, breakevens, greeks } = body;
  if (!Array.isArray(legs) || !legs.length) {
    sendJson(response, 400, { error: 'No legs provided.' });
    return;
  }

  if (!GEMINI_API_KEY) {
    sendJson(response, 500, { error: 'GEMINI_API_KEY is not set on the server.' });
    return;
  }

  const legLines = legs.map((l, i) => {
    const entry = Number(l.entryPrice ?? l.premium ?? 0);
    const strike = Number(l.strike);
    const premium = Number(l.premium ?? entry);
    const lots = Number(l.lots ?? l.qty ?? 1);
    const action = l.action === 'BUY' ? 'BUY' : 'SELL';
    const type = l.type === 'CE' ? 'Call (CE)' : 'Put (PE)';
    return `${i + 1}. ${action} ${type} Strike=${strike} Premium=${premium} Lots=${lots} Qty=${lots * 75}`;
  }).join('\n');

  const prompt = `You are an expert NSE options strategist. Analyze this NIFTY multi-leg options strategy.

Spot: ${spot}
Max Profit: ${maxProfit}
Max Loss: ${maxLoss}
Net Premium: ${netPrem}
Breakevens: ${Array.isArray(breakevens) ? breakevens.join(', ') : breakevens}

Greek Aggregates:
Delta: ${greeks?.delta}
Gamma: ${greeks?.gamma}
Theta/Day: ${greeks?.theta}
Vega: ${greeks?.vega}

Strategy Legs (Entry):
${legLines}

Provide a concise, actionable AI analysis: market rationale, expected payoff, risk profile, and suggested adjustments. Keep it under 400 words.`;

  try {
    const geminiResponse = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0.7, maxOutputTokens: 1024 }
        })
      }
    );

    const data = await geminiResponse.json();
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!geminiResponse.ok) {
      sendJson(response, 502, { error: data?.error?.message || 'Gemini request failed.' });
      return;
    }
    sendJson(response, 200, { analysis: text || 'No analysis generated.' });
  } catch (error) {
    sendJson(response, 502, { error: error.message || 'Gemini request failed.' });
  }
}

const server = http.createServer(async (request, response) => {
  console.log(`Request: ${request.method} ${request.url}`);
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
