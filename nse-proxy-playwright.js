const express = require('express');
const cors = require('cors');
const { chromium } = require('playwright');

const app = express();
const PORT = 3002;

app.use(cors());
app.use(express.json());

let browser = null;
let page = null;
let nseCookies = '';

// Initialize Playwright browser (memoized: concurrent requests share one
// in-flight init; any failure closes + nulls refs so the next call retries
// instead of wedging on a half-initialized browser forever).
let browserInitPromise = null;
async function initBrowser() {
  if (browser) return;
  if (browserInitPromise) return browserInitPromise;
  browserInitPromise = doInitBrowser()
    .catch(async (error) => {
      try { if (browser) await browser.close(); } catch { /* best effort */ }
      browser = null;
      page = null;
      throw error;
    })
    .finally(() => { browserInitPromise = null; });
  return browserInitPromise;
}

async function doInitBrowser() {
  browser = await chromium.launch({
    headless: true,
    args: [
      '--disable-blink-features=AutomationControlled',
      '--disable-features=IsolateOrigins,site-per-process',
      '--disable-site-isolation-trials',
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-accelerated-2d-canvas',
      '--no-first-run',
      '--no-zygote',
      '--disable-gpu'
    ]
  });
  
  browser.on('disconnected', () => { browser = null; page = null; });

  const context = await browser.newContext({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    viewport: { width: 1920, height: 1080 },
    locale: 'en-US',
    timezoneId: 'Asia/Kolkata',
    permissions: [],
    extraHTTPHeaders: {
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
    }
  });
  
  page = await context.newPage();
  
  // Block unnecessary resources to speed up
  await page.route('**/*.{png,jpg,jpeg,gif,svg,css,woff,woff2,ttf,eot}', route => route.abort());
  await page.route('**/analytics**', route => route.abort());
  await page.route('**/gtm**', route => route.abort());
  await page.route('**/ads**', route => route.abort());
  
  // Initialize NSE session
  await initNseSession();
}

// Initialize NSE session with Playwright
async function initNseSession() {
  if (!page) await initBrowser();
  
  try {
    console.log('Initializing NSE session with Playwright...');
    
    // First visit homepage to establish session
    await page.goto('https://www.nseindia.com', { 
      waitUntil: 'domcontentloaded',
      timeout: 60000 
    });
    
    // Wait for cookies
    await page.waitForTimeout(2000);
    
    // Then visit option chain
    await page.goto('https://www.nseindia.com/option-chain', { 
      waitUntil: 'domcontentloaded',
      timeout: 60000 
    });
    
    // Wait for cookies to be set
    await page.waitForTimeout(3000);
    
    const cookies = await page.context().cookies('https://www.nseindia.com');
    nseCookies = cookies.map(c => `${c.name}=${c.value}`).join('; ');
    console.log('NSE session initialized, cookies:', cookies.length + ' present');
    
    // Verify we can fetch API
    const testResponse = await page.evaluate(async () => {
      const res = await fetch('https://www.nseindia.com/api/option-chain-indices?symbol=NIFTY', {
        headers: {
          'Accept': 'application/json, text/plain, */*',
          'Referer': 'https://www.nseindia.com/option-chain'
        }
      });
      return res.ok;
    });
    
    if (!testResponse) {
      throw new Error('API test failed');
    }
    
    console.log('NSE API accessible');
  } catch (e) {
    console.error('NSE session init failed:', e.message);
    // Try alternative approach - direct API call with cookies
    console.log('Trying alternative approach...');
    try {
      const cookies = await page.context().cookies();
      nseCookies = cookies.map(c => `${c.name}=${c.value}`).join('; ');
      console.log('Got cookies:', cookies.length + ' present');
    } catch (e2) {
      console.error('Alternative also failed:', e2.message);
    }
    // Don't throw, continue with what we have
  }
}

// Fetch NSE option chain using Playwright page context
async function fetchOptionChain(symbol = 'NIFTY', expiry = '') {
  if (!page) await initBrowser();
  
  const url = `https://www.nseindia.com/api/option-chain-indices?symbol=${encodeURIComponent(symbol)}${expiry ? `&expiryDate=${encodeURIComponent(expiry)}` : ''}`;
  
  // Try using page.evaluate first (browser context)
  try {
    const data = await page.evaluate(async (url) => {
      const res = await fetch(url, {
        headers: {
          'Accept': 'application/json, text/plain, */*',
          'Referer': 'https://www.nseindia.com/option-chain',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
        }
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    }, url);
    
    return data;
  } catch (e) {
    console.error('Playwright fetch failed, trying with cookies:', e.message);
    
    // Fallback: use node-fetch with cookies from browser
    if (nseCookies) {
      try {
        const fetch = (await import('node-fetch')).default;
        const headers = {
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
          'Pragma': 'no-cache',
          'Cookie': nseCookies
        };
        
        const response = await fetch(url, { headers });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return await response.json();
      } catch (e2) {
        console.error('Cookie-based fetch also failed:', e2.message);
      }
    }
    
    throw e;
  }
}

// Fetch NSE equity quotes
async function fetchQuotes(symbol = 'NIFTY') {
  if (!page) await initBrowser();
  
  const url = `https://www.nseindia.com/api/quote-equity?symbol=${encodeURIComponent(symbol)}&section=trade_info`;
  
  try {
    const data = await page.evaluate(async (url) => {
      const res = await fetch(url, {
        headers: {
          'Accept': 'application/json, text/plain, */*',
          'Referer': 'https://www.nseindia.com/get-quotes/equity',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
        }
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    }, url);
    
    return data;
  } catch (e) {
    console.error('NSE quotes fetch failed:', e.message);
    throw e;
  }
}

// Fetch India VIX
async function fetchVix() {
  if (!page) await initBrowser();
  
  const url = 'https://www.nseindia.com/api/india-vix';
  
  try {
    const data = await page.evaluate(async (url) => {
      const res = await fetch(url, {
        headers: {
          'Accept': 'application/json, text/plain, */*',
          'Referer': 'https://www.nseindia.com/market-data/live-equity-market',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
        }
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    }, url);
    
    return data;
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
app.get('/health', (req, res) => res.json({ 
  status: 'ok', 
  browser: !!browser,
  page: !!page,
  nseSession: !!nseCookies 
}));

// Graceful shutdown (SIGINT + SIGTERM; browser close is time-bounded so a
// hung Chromium cannot block container/systemd stops forever).
async function shutdown(signal) {
  console.log(`${signal} received, shutting down...`);
  try {
    if (browser) {
      await Promise.race([
        browser.close(),
        new Promise(resolve => setTimeout(resolve, 5000))
      ]);
    }
  } catch { /* best effort */ }
  process.exit(0);
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

// Start server
app.listen(PORT, async () => {
  console.log(`NSE Proxy (Playwright) running on http://localhost:${PORT}`);
  console.log('Endpoints:');
  console.log('  GET /api/option-chain?symbol=NIFTY&expiry=29-Dec-2026');
  console.log('  GET /api/quotes?symbol=NIFTY');
  console.log('  GET /api/vix');
  console.log('  GET /api/expiries?symbol=NIFTY');
  console.log('  GET /health');
  
  try {
    await initBrowser();
    console.log('Browser initialized successfully');
  } catch (e) {
    console.error('Failed to initialize browser:', e.message);
  }
});