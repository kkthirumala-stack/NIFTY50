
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

async function fetchYahooQuote(symbol) {
  const url = new URL('https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(symbol));
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetch(url, {
      headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
      signal: controller.signal,
      cache: 'no-store'
    });
    if (!response.ok) throw new Error(`Yahoo Finance returned HTTP ${response.status}.`);
    const data = await response.json();
    const meta = data && data.chart && data.chart.result && data.chart.result[0] && data.chart.result[0].meta;
    if (!meta || typeof meta.regularMarketPrice !== 'number') throw new Error('Yahoo Finance returned no market price.');
    return { symbol: meta.symbol || symbol, price: meta.regularMarketPrice, prevClose: meta.previousClose, currency: meta.currency, exchange: meta.exchangeName };
  } finally {
    clearTimeout(timeout);
  }
}

const STATIC_TYPES = {
  '.js': 'text/javascript; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};
const PUBLIC_ASSETS = new Set(['payoff-math.js', 'backtest-core.js', 'historical-data.js', 'chain-data.csv', 'chain-data-daily.csv', 'libs/chart.umd.min.js']);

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
    const isGzipCsv = filePath.endsWith('.csv.gz');
    response.writeHead(200, {
      ...CORS_HEADERS,
      'Cache-Control': 'no-store',
      'Content-Type': isGzipCsv ? STATIC_TYPES['.csv'] : STATIC_TYPES[path.extname(filePath)] || 'application/octet-stream',
      ...(isGzipCsv ? { 'Content-Encoding': 'gzip' } : {})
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

  if (url.pathname === '/api/nse') {
    try {
      const expiryDates = await getExpiryDates();
      const data = await getOptionChain(expiryDates[0]);
      sendJson(response, 200, { spot: data.records.underlyingValue, source: 'NSE', timestamp: data.records.timestamp || '' });
    } catch (error) {
      sendJson(response, 502, { error: error.message });
    }
    return;
  }

  if (url.pathname === '/api/quote') {
    const symbol = url.searchParams.get('symbol');
    if (!symbol) { sendJson(response, 400, { error: 'symbol is required.' }); return; }
    try {
      const quote = await fetchYahooQuote(symbol);
      sendJson(response, 200, quote);
    } catch (error) {
      sendJson(response, 502, { error: error.message });
    }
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

  // Daily chain snapshots: one compact JSON file per trading day under
  // snapshots/ (see scripts/capture-chain-snapshot.js). Only an exact ISO
  // date file or the index is servable — anything else falls through to
  // 404, so no directory traversal or arbitrary file reads.
  const snapMatch = /^\/snapshots\/(\d{4}-\d{2}-\d{2}\.json|index\.json)$/.exec(url.pathname);
  if (snapMatch) {
    await serveStaticFile(response, path.join(__dirname, 'snapshots', snapMatch[1]));
    return;
  }

  if (url.pathname === '/history/nifty-option-history.csv.gz' || url.pathname === '/history/nifty-option-history.json') {
    await serveStaticFile(response, path.join(__dirname, 'history', path.basename(url.pathname)));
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
