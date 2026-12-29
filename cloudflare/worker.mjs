// NIFTY builder API on Cloudflare Workers (free plan) — migration prep,
// adjust125 base. Ports the browser-facing endpoints of
// Nifty_Option_Chain_Server.js: /health, /api/nse, /api/option-chain,
// /api/quote. Static pages/data are served by GitHub Pages instead.
//
// Free-plan constraints that shaped this file:
// - 10 ms CPU per request: the NSE chain JSON is passed through as TEXT
//   (no full JSON.parse/stringify of ~200 strikes). expiryDates,
//   selectedExpiry and the adjust105 meta block are injected textually.
// - No filesystem, no long-lived process: caches are per-isolate memory
//   only (best effort, may vanish between requests). No KV needed.
// - NSE may 403 Cloudflare egress IPs (it already 403s some machines).
//   That can only be proven by deploying and calling /api/option-chain;
//   until then DO NOT delete the Render service. Upstream failure uses
//   the adjust112 soft envelope (200 + ok:false) so pages fall back to
//   snapshot/stale instead of logging console errors.
//
// /api/free-recommendation and the pricing POSTs are NOT ported yet
// (src/services/ai.js is CommonJS + node-fetch). The client already
// shows "Suggestions unavailable" + Retry on an error response.

const NSE_BASE = 'https://www.nseindia.in';
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130 Safari/537.36';
const EXPIRY_TTL_MS = 60_000;
const CHAIN_TTL_MS = 5_000;
const FAIL_TTL_MS = 10_000;

let expiryCache = null; // { expiryDates, expiresAt }
const chainCache = new Map(); // expiry -> { text, timestamp, spot, fetchedAt, expiresAt }
const chainFailures = new Map(); // expiry -> failedAt
let nseCookie = '';

function allowedOrigins(env) {
  const raw = (env && env.ALLOWED_ORIGINS) ||
    'https://kkthirumala-stack.github.io,http://127.0.0.1:8765,http://localhost:8765';
  return raw.split(',').map((s) => s.trim()).filter(Boolean);
}

function corsHeaders(request, env) {
  const headers = {
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    Vary: 'Origin',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
  };
  const origin = request.headers.get('Origin');
  if (!origin) {
    headers['Access-Control-Allow-Origin'] = '*';
  } else if (allowedOrigins(env).includes(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
  }
  return headers;
}

function json(request, env, status, data) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders(request, env), 'Content-Type': 'application/json; charset=utf-8' },
  });
}

// adjust112 soft envelope: upstream data failure is a handled state.
function upstreamError(request, env, message) {
  return json(request, env, 200, {
    ok: false, error: message, upstreamStatus: 502, stale: true,
    meta: {
      schema: 'nifty-upstream-error-v1', build: 'adjust112-cloudflare',
      freshness: { state: 'unknown', stale: true, live: false, label: 'upstream unavailable — not live' },
    },
  });
}

function captureCookies(response) {
  try {
    const raw = typeof response.headers.getSetCookie === 'function'
      ? response.headers.getSetCookie() : [];
    const pairs = raw.map((c) => c.split(';')[0].trim()).filter(Boolean);
    if (pairs.length) nseCookie = pairs.join('; ');
  } catch { /* best effort */ }
}

async function fetchNseTextOnce(url, timeoutMs) {
  const headers = {
    Accept: 'application/json',
    Referer: `${NSE_BASE}/option-chain`,
    'User-Agent': USER_AGENT,
  };
  if (nseCookie) headers.Cookie = nseCookie;
  const response = await fetch(url, {
    headers,
    signal: AbortSignal.timeout(timeoutMs),
    cache: 'no-store',
  });
  captureCookies(response);
  const text = await response.text();
  if (!response.ok) throw new Error(`NSE returned HTTP ${response.status}.`);
  return text;
}

async function fetchNseText(url) {
  try {
    return await fetchNseTextOnce(url, 15_000);
  } catch (error) {
    if (error && error.name === 'TimeoutError') throw error;
    // One primed retry: NSE commonly 403s until a session cookie exists.
    try { await fetchNseTextOnce(`${NSE_BASE}/option-chain`, 8_000); } catch { /* priming */ }
    return fetchNseTextOnce(url, 15_000);
  }
}

async function getExpiryDates() {
  if (expiryCache && expiryCache.expiresAt > Date.now()) return expiryCache.expiryDates;
  const text = await fetchNseText(`${NSE_BASE}/api/option-chain-contract-info?symbol=NIFTY`);
  const data = JSON.parse(text); // small payload
  if (!Array.isArray(data.expiryDates) || !data.expiryDates.length) {
    throw new Error('NSE returned no NIFTY expiry dates.');
  }
  expiryCache = { expiryDates: data.expiryDates, expiresAt: Date.now() + EXPIRY_TTL_MS };
  return expiryCache.expiryDates;
}

// --- adjust105 freshness meta (ported verbatim in behaviour) ---
function parseNseTimestamp(ts) {
  const raw = String(ts || '').trim();
  if (!/^(\d{1,2})-([A-Za-z]{3})-(\d{4})(?:[ ,]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/.test(raw)) return null;
  const t = Date.parse(raw.replace(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})/, '$1 $2 $3') + ' GMT+0530');
  return Number.isFinite(t) ? t : null;
}
function chainFreshness(ts, nowMs) {
  const raw = String(ts || '').trim();
  const istDay = (ms) => new Date(ms + 5.5 * 3600000).toISOString().slice(0, 10);
  const inHours = (ms) => {
    const d = new Date(ms + 5.5 * 3600000); const dw = d.getUTCDay();
    const mn = d.getUTCHours() * 60 + d.getUTCMinutes();
    return dw >= 1 && dw <= 5 && mn >= 555 && mn <= 930;
  };
  const marketOpen = inHours(nowMs);
  const base = { stale: true, live: false, ageMs: null, ageMin: null, marketOpen, sameIstDay: false };
  if (!raw) return { ...base, state: 'unknown', label: 'chain time unknown — not labelled live' };
  const t = parseNseTimestamp(raw);
  if (t === null) return { ...base, state: 'unknown', label: 'chain ' + raw + ' — age unknown, not labelled live' };
  if (t > nowMs + 5 * 60000) return { ...base, state: 'future', label: 'chain ' + raw + ' — future timestamp, not labelled live' };
  const ageMs = Math.max(0, nowMs - t), ageMin = Math.round(ageMs / 60000);
  const sameIstDay = istDay(t) === istDay(nowMs);
  const dow = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][new Date(t + 5.5 * 3600000).getUTCDay()];
  const out = { ...base, ageMs, ageMin, sameIstDay };
  if (sameIstDay && ageMin <= 20 && inHours(t) && marketOpen)
    return { ...out, state: 'live', stale: false, live: true, label: 'live chain · ' + raw };
  if (!sameIstDay) return { ...out, state: 'last-close', label: dow + ' close · ' + raw + ' — market closed / not live' };
  if (!marketOpen || !inHours(t)) return { ...out, state: 'outside-hours', label: dow + ' chain · ' + raw + ' — outside market hours / not live' };
  return { ...out, state: 'delayed', label: 'delayed chain · ' + raw + ' (' + ageMin + ' min old) — not live' };
}
function chainMeta({ expiry, timestamp, fetchedAt, cacheHit, nowMs = Date.now() }) {
  const t = parseNseTimestamp(timestamp);
  return {
    schema: 'nifty-chain-meta-v1', build: 'adjust105-cloudflare', source: 'NSE', symbol: 'NIFTY',
    expiry: expiry || null,
    chainTimestamp: timestamp || null,
    chainTimestampIso: t === null ? null : new Date(t).toISOString(),
    fetchedAt: fetchedAt ? new Date(fetchedAt).toISOString() : null,
    servedAt: new Date(nowMs).toISOString(),
    cache: { hit: !!cacheHit, ageMs: fetchedAt ? Math.max(0, nowMs - fetchedAt) : null, ttlMs: CHAIN_TTL_MS },
    freshness: chainFreshness(timestamp, nowMs),
  };
}

// Fetch (or reuse) the raw NSE chain text for one expiry. Validation is
// regex-based to stay inside the free CPU budget; the client validates
// records.data itself before using any figure.
async function getChainText(expiry) {
  const cached = chainCache.get(expiry);
  if (cached && cached.expiresAt > Date.now()) return { ...cached, cacheHit: true };
  const failedAt = chainFailures.get(expiry);
  if (failedAt && Date.now() - failedAt < FAIL_TTL_MS) {
    throw new Error('NSE temporarily unavailable (recent failure); retry shortly.');
  }
  try {
    const url = new URL(`${NSE_BASE}/api/option-chain-v3`);
    url.searchParams.set('type', 'Indices');
    url.searchParams.set('symbol', 'NIFTY');
    url.searchParams.set('expiry', expiry);
    const text = await fetchNseText(url.toString());
    const spotMatch = /"underlyingValue"\s*:\s*([0-9]+(?:\.[0-9]+)?)/.exec(text);
    const spot = spotMatch ? Number(spotMatch[1]) : NaN;
    if (!Number.isFinite(spot) || spot <= 0 || !/"data"\s*:\s*\[\s*\{/.test(text)) {
      throw new Error(`NSE returned no option rows for ${expiry}.`);
    }
    const tsMatch = /"timestamp"\s*:\s*"([^"]*)"/.exec(text);
    const entry = {
      text, spot, timestamp: tsMatch ? tsMatch[1] : '',
      fetchedAt: Date.now(), expiresAt: Date.now() + CHAIN_TTL_MS,
    };
    chainCache.set(expiry, entry);
    chainFailures.delete(expiry);
    return { ...entry, cacheHit: false };
  } catch (error) {
    chainFailures.set(expiry, Date.now());
    throw error;
  }
}

// Inject expiryDates/selectedExpiry into records and meta at top level,
// textually. Upstream shape: {"records":{...},"filtered":{...}} — the
// client reads records.* only, so `filtered` is dropped to save CPU/bandwidth.
function buildChainBody(chain, expiry, expiryDates) {
  const meta = chainMeta({
    expiry, timestamp: chain.timestamp, fetchedAt: chain.fetchedAt, cacheHit: chain.cacheHit,
  });
  const recordsStart = chain.text.indexOf('"records"');
  const filteredStart = chain.text.indexOf('"filtered"');
  if (recordsStart < 0) throw new Error('NSE chain payload shape changed (no records).');
  let records = filteredStart > recordsStart
    ? chain.text.slice(recordsStart, filteredStart).replace(/,\s*$/, '')
    : chain.text.slice(recordsStart, chain.text.lastIndexOf('}'));
  // records currently ends with the records object's closing brace.
  records = records.replace(/\}\s*$/,
    `,"expiryDates":${JSON.stringify(expiryDates)},"selectedExpiry":${JSON.stringify(expiry)}}`);
  return `{${records},"meta":${JSON.stringify(meta)}}`;
}

async function fetchYahooQuote(symbol) {
  const url = 'https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(symbol);
  const response = await fetch(url, {
    headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(15_000),
    cache: 'no-store',
  });
  if (!response.ok) throw new Error(`Yahoo Finance returned HTTP ${response.status}.`);
  const data = await response.json(); // small payload
  const meta = data?.chart?.result?.[0]?.meta;
  if (!meta || typeof meta.regularMarketPrice !== 'number') {
    throw new Error('Yahoo Finance returned no market price.');
  }
  const quoteTs = Number(meta.regularMarketTime) > 0
    ? new Date(Number(meta.regularMarketTime) * 1000).toISOString() : null;
  return {
    symbol: meta.symbol || symbol, price: meta.regularMarketPrice,
    prevClose: meta.previousClose, currency: meta.currency, exchange: meta.exchangeName,
    meta: {
      schema: 'nifty-quote-meta-v1', build: 'adjust105-cloudflare', source: 'Yahoo Finance',
      quoteTimestamp: quoteTs, fetchedAt: new Date().toISOString(),
      freshness: {
        state: quoteTs ? 'timestamped' : 'unknown', stale: !quoteTs,
        label: quoteTs ? 'quote ' + quoteTs : 'quote time unknown — not labelled live',
      },
    },
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(request, env) });
    }

    if (url.pathname === '/health' || url.pathname === '/api/health') {
      return json(request, env, 200, { status: 'ok', ok: true, host: 'cloudflare-worker' });
    }

    if (request.method !== 'GET') {
      // Honest not-ported-yet for the POST endpoints (client degrades visibly).
      return json(request, env, 501, {
        error: 'This endpoint is not available on the free Cloudflare Worker yet.',
      });
    }

    try {
      if (url.pathname === '/api/option-chain') {
        if (url.searchParams.get('symbol') !== 'NIFTY') {
          return json(request, env, 400, { error: 'Only the NIFTY option chain is supported.' });
        }
        const expiryDates = await getExpiryDates();
        const expiry = url.searchParams.get('expiry') || expiryDates[0];
        if (!expiryDates.includes(expiry)) {
          return json(request, env, 400, {
            error: 'The selected expiry is not in the current NSE contract list. Refresh and try again.',
          });
        }
        const chain = await getChainText(expiry);
        return new Response(buildChainBody(chain, expiry, expiryDates), {
          status: 200,
          headers: { ...corsHeaders(request, env), 'Content-Type': 'application/json; charset=utf-8' },
        });
      }

      if (url.pathname === '/api/nse') {
        const expiryDates = await getExpiryDates();
        const chain = await getChainText(expiryDates[0]);
        return json(request, env, 200, {
          spot: chain.spot, source: 'NSE', timestamp: chain.timestamp || '',
          meta: chainMeta({
            expiry: expiryDates[0], timestamp: chain.timestamp,
            fetchedAt: chain.fetchedAt, cacheHit: chain.cacheHit,
          }),
        });
      }

      if (url.pathname === '/api/quote') {
        const symbol = url.searchParams.get('symbol');
        if (!symbol) return json(request, env, 400, { error: 'symbol is required.' });
        return json(request, env, 200, await fetchYahooQuote(symbol));
      }

      return json(request, env, 404, { error: 'Not found.' });
    } catch (error) {
      const message = error && (error.name === 'TimeoutError' || error.name === 'AbortError')
        ? 'Upstream did not respond within 15 seconds.'
        : (error && error.message) || 'Upstream unavailable.';
      return upstreamError(request, env, message);
    }
  },
};
