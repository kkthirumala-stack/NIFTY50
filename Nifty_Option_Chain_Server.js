
'use strict';

const http = require('node:http');
const { readFile } = require('node:fs/promises');
const path = require('node:path');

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
  if (expiryRequest) {
    return expiryRequest;
  }

  expiryRequest = (async () => {
    const data = await fetchNseJson(`${NSE_BASE}/api/option-chain-contract-info?symbol=NIFTY`);
    if (!Array.isArray(data.expiryDates) || !data.expiryDates.length) {
      throw new Error('NSE returned no NIFTY expiry dates.');
    }
    expiryCache = { expiryDates: data.expiryDates, expiresAt: Date.now() + expiryCacheTtl };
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
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml'
};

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

const server = http.createServer(async (request, response) => {
  console.log(`Request: ${request.method} ${request.url}`);
  const url = new URL(request.url, `http://${HOST}:${PORT}`);
  if (request.method !== 'GET') {
    sendJson(response, 405, { error: 'Only GET requests are supported.' });
    return;
  }

  if (url.pathname === '/health') {
    sendJson(response, 200, { status: 'ok' });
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

  // Server-side fetch proxy: bypasses CORS & lets us add NSE headers
  // GET /api/proxy?url=<encoded_url>
  if (url.pathname === '/api/proxy') {
    const target = url.searchParams.get('url');
    if (!target) {
      sendJson(response, 400, { error: 'Missing required query param: url' });
      return;
    }
    let targetUrl;
    try {
      targetUrl = new URL(target);
    } catch {
      sendJson(response, 400, { error: 'Invalid url parameter' });
      return;
    }
    // Safety: only allow https (and http for local dev)
    if (!['http:', 'https:'].includes(targetUrl.protocol)) {
      sendJson(response, 400, { error: 'Only http/https URLs allowed' });
      return;
    }
    try {
      const res = await fetch(targetUrl, {
        headers: {
          'User-Agent': USER_AGENT,
          'Accept': 'text/csv,application/csv,application/zip,application/octet-stream,*/*',
          'Accept-Language': 'en-US,en;q=0.9',
          'Referer': 'https://www.nseindia.com/',
          'Cache-Control': 'no-cache'
        },
        cache: 'no-store'
      });
      if (!res.ok) {
        sendJson(response, 502, { error: `Upstream ${res.status} ${res.statusText}` });
        return;
      }
      const ct = res.headers.get('content-type') || '';
      const isBinary = ct.includes('zip') || ct.includes('octet-stream') || targetUrl.pathname.endsWith('.zip');
      if (isBinary) {
        const arrayBuffer = await res.arrayBuffer();
        const base64 = Buffer.from(arrayBuffer).toString('base64');
        sendJson(response, 200, { base64, contentType: ct, filename: targetUrl.pathname.split('/').pop() });
      } else {
        const text = await res.text();
        sendJson(response, 200, { text, contentType: ct });
      }
    } catch (err) {
      console.error('Proxy fetch failed:', err);
      sendJson(response, 502, { error: err.message || 'Proxy fetch failed' });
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

  // Allowlisted same-directory assets only: no traversal, no arbitrary paths.
  const assetName = STATIC_TYPES[path.extname(url.pathname)] && path.basename(url.pathname);
  if (assetName && assetName === url.pathname.slice(1)) {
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
