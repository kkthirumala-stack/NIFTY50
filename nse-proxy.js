const express = require('express');
const fetch = require('node-fetch');
const cors = require('cors');

const app = express();
const PORT = 3001;

app.use(cors());
app.use(express.json());

// NSE headers required for option chain
const NSE_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  'Accept': 'application/json, text/plain, */*',
  'Accept-Language': 'en-US,en;q=0.9',
  'Accept-Encoding': 'gzip, deflate, br',
  'Connection': 'keep-alive',
  'Referer': 'https://www.nseindia.com/option-chain',
  'Sec-Fetch-Dest': 'empty',
  'Sec-Fetch-Mode': 'cors',
  'Sec-Fetch-Site': 'same-origin',
  'Cache-Control': 'no-cache',
  'Pragma': 'no-cache'
};

// Cookie jar for NSE session
let nseCookies = '';

// Initialize NSE session
async function initNseSession() {
  try {
    const response = await fetch('https://www.nseindia.com/option-chain', { headers: NSE_HEADERS });
    const setCookie = response.headers.raw()['set-cookie'];
    if (setCookie) {
      nseCookies = setCookie.map(c => c.split(';')[0]).join('; ');
      console.log('NSE session initialized');
    }
  } catch (e) {
    console.error('NSE session init failed:', e.message);
  }
}

// Fetch NSE option chain for symbol + expiry
async function fetchOptionChain(symbol = 'NIFTY', expiry = '') {
  if (!nseCookies) await initNseSession();

  const url = `https://www.nseindia.com/api/option-chain-indices?symbol=${symbol}${expiry ? `&expiryDate=${expiry}` : ''}`;
  const headers = { ...NSE_HEADERS, 'Cookie': nseCookies };

  try {
    const response = await fetch(url, { headers });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } catch (e) {
    console.error('NSE fetch failed:', e.message);
    // Re-init session on failure
    nseCookies = '';
    await initNseSession();
    throw e;
  }
}

// Fetch NSE equity quotes (spot, futures)
async function fetchQuotes(symbol = 'NIFTY') {
  if (!nseCookies) await initNseSession();

  const url = `https://www.nseindia.com/api/quote-equity?symbol=${symbol}&section=trade_info`;
  const headers = { ...NSE_HEADERS, 'Cookie': nseCookies };

  try {
    const response = await fetch(url, { headers });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } catch (e) {
    console.error('NSE quotes fetch failed:', e.message);
    throw e;
  }
}

// Fetch India VIX
async function fetchVix() {
  if (!nseCookies) await initNseSession();

  const url = 'https://www.nseindia.com/api/india-vix';
  const headers = { ...NSE_HEADERS, 'Cookie': nseCookies };

  try {
    const response = await fetch(url, { headers });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } catch (e) {
    console.error('NSE VIX fetch failed:', e.message);
    throw e;
  }
}

// API Routes
app.get('/api/option-chain', async (req, res) => {
  try {
    const { symbol = 'NIFTY', expiry } = req.query;
    const data = await fetchOptionChain(symbol, expiry);
    res.json(data);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/quotes', async (req, res) => {
  try {
    const { symbol = 'NIFTY' } = req.query;
    const data = await fetchQuotes(symbol);
    res.json(data);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/vix', async (req, res) => {
  try {
    const data = await fetchVix();
    res.json(data);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/expiries', async (req, res) => {
  try {
    const { symbol = 'NIFTY' } = req.query;
    const data = await fetchOptionChain(symbol);
    const expiries = data?.records?.expiryDates || [];
    res.json({ expiries });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Health check
app.get('/health', (req, res) => res.json({ status: 'ok', nseSession: !!nseCookies }));

// Start server
app.listen(PORT, () => {
  console.log(`NSE Proxy running on http://localhost:${PORT}`);
  console.log('Endpoints:');
  console.log('  GET /api/option-chain?symbol=NIFTY&expiry=29-Dec-2026');
  console.log('  GET /api/quotes?symbol=NIFTY');
  console.log('  GET /api/vix');
  console.log('  GET /api/expiries?symbol=NIFTY');
  console.log('  GET /health');
  initNseSession();
});