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
// /api/free-recommendation and /api/history use the local server's own rules.
// The pricing POSTs are not ported: no page calls them.
//
// Expiry-day roll-forward (2026-12-29): after the close on expiry day
// NSE still lists that expiry first in expiryDates but returns an
// empty chain for it ("no option rows for 29-Dec-2026"), while the
// next expiry (05-Jan-2027) returns rows. So when the NEAREST expiry
// has no rows, try the next ones (max 3) and serve the first with
// rows. The returned expiryDates list is sliced to start at the
// expiry actually served, because the client defaults its selector
// to expiryDates[0] and ignores selectedExpiry — serving 05-Jan
// prices under a 29-Dec label would misstate DTE. An explicitly
// requested non-nearest expiry with no rows (e.g. far 02-Feb-2027)
// still errors honestly instead of silently jumping tenor.

import ai from '../src/services/ai.js';

const NSE_BASE = 'https://www.nseindia.in';
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130 Safari/537.36';
const EXPIRY_TTL_MS = 60_000;
const CHAIN_TTL_MS = 5_000;
const FAIL_TTL_MS = 10_000;
// The page gives up after 10 s (see fetchChainOnce92), so every NSE call made
// for one request has to fit inside this, retry and roll-forward included.
const REQUEST_BUDGET_MS = 9_000;
const CALL_TIMEOUT_MS = 6_000;
// When NSE does not answer, the last chain it did send is better than none, as
// long as it is labelled. Older than this it is not served.
const STALE_MAX_MS = 24 * 3600_000;
const CHAINS_KEPT = 6; // each is up to ~1 MB of isolate memory
const QUOTE_TTL_MS = 30_000;
const QUOTES_KEPT = 50;
// NSE/BSE shares and indices only, so this is not an open Yahoo proxy.
const QUOTE_SYMBOL = /^(\^[A-Z0-9]{2,15}|[A-Z0-9][A-Z0-9&-]{0,19}\.(NS|BO))$/;

let expiryCache = null; // { expiryDates, fetchedAt, expiresAt }
let expiryFailure = null; // { failedAt, message }
const quoteCache = new Map(); // symbol -> { quote, fetchedAt }
const chainCache = new Map(); // expiry -> { text, timestamp, spot, fetchedAt, expiresAt }
const chainFailures = new Map(); // expiry -> { failedAt, code, message }
let nseCookie = '';

// Test-only: module caches otherwise leak between node --test cases.
export function __resetCachesForTests() {
  expiryCache = null;
  expiryFailure = null;
  quoteCache.clear();
  chainCache.clear();
  chainFailures.clear();
  nseCookie = '';
}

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

// Newest last; the oldest entries go once there are more than `max`.
function remember(map, key, value, max) {
  map.delete(key);
  map.set(key, value);
  while (map.size > max) map.delete(map.keys().next().value);
}

const isTimeout = (error) =>
  !!error && (error.name === 'TimeoutError' || error.name === 'AbortError');

function timeLeft(deadline, capMs) {
  const left = Math.min(capMs, deadline - Date.now());
  if (left > 0) return left;
  const error = new Error('NSE did not respond in time.');
  error.name = 'TimeoutError';
  throw error;
}

async function fetchNseText(url, deadline) {
  try {
    return await fetchNseTextOnce(url, timeLeft(deadline, CALL_TIMEOUT_MS));
  } catch (error) {
    if (isTimeout(error)) throw error;
    // One primed retry: NSE commonly 403s until a session cookie exists.
    try { await fetchNseTextOnce(`${NSE_BASE}/option-chain`, timeLeft(deadline, 3_000)); } catch { /* priming */ }
    return fetchNseTextOnce(url, timeLeft(deadline, CALL_TIMEOUT_MS));
  }
}

// Requests in flight are deliberately not shared: a Worker may not await I/O
// that another request started.
async function getExpiryDates(deadline) {
  const now = Date.now();
  if (expiryCache && expiryCache.expiresAt > now) return expiryCache.expiryDates;
  const stale = expiryCache && now - expiryCache.fetchedAt < STALE_MAX_MS ? expiryCache.expiryDates : null;
  if (expiryFailure && now - expiryFailure.failedAt < FAIL_TTL_MS) {
    if (stale) return stale;
    throw new Error(expiryFailure.message);
  }
  try {
    const text = await fetchNseText(`${NSE_BASE}/api/option-chain-contract-info?symbol=NIFTY`, deadline);
    const data = JSON.parse(text); // small payload
    if (!Array.isArray(data.expiryDates) || !data.expiryDates.length) {
      throw new Error('NSE returned no NIFTY expiry dates.');
    }
    const at = Date.now();
    expiryCache = { expiryDates: data.expiryDates, fetchedAt: at, expiresAt: at + EXPIRY_TTL_MS };
    expiryFailure = null;
    return expiryCache.expiryDates;
  } catch (error) {
    expiryFailure = { failedAt: Date.now(), message: errorText(error) };
    if (stale) return stale;
    throw error;
  }
}

function errorText(error) {
  if (isTimeout(error)) return 'NSE did not respond in time.';
  // A block page or maintenance page instead of JSON.
  if (error instanceof SyntaxError) return 'NSE sent a page instead of data.';
  return (error && error.message) || 'Upstream unavailable.';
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
function chainMeta({ expiry, timestamp, fetchedAt, cacheHit, upstreamError: failed, requestedExpiry, nowMs = Date.now() }) {
  const t = parseNseTimestamp(timestamp);
  let freshness = chainFreshness(timestamp, nowMs);
  if (failed && freshness.live) {
    freshness = {
      ...freshness, state: 'delayed', stale: true, live: false,
      label: 'NSE not answering — last chain ' + timestamp + ', not live',
    };
  }
  return {
    schema: 'nifty-chain-meta-v1', build: 'adjust105-cloudflare', source: 'NSE', symbol: 'NIFTY',
    expiry: expiry || null,
    // Expiry-day roll-forward disclosure: requestedExpiry is what the
    // client asked for (or the nearest listed), expiry is what was
    // actually served. expiryFallback=true means they differ.
    requestedExpiry: requestedExpiry || expiry || null,
    expiryFallback: !!(requestedExpiry && expiry && requestedExpiry !== expiry),
    chainTimestamp: timestamp || null,
    chainTimestampIso: t === null ? null : new Date(t).toISOString(),
    fetchedAt: fetchedAt ? new Date(fetchedAt).toISOString() : null,
    servedAt: new Date(nowMs).toISOString(),
    cache: { hit: !!cacheHit, ageMs: fetchedAt ? Math.max(0, nowMs - fetchedAt) : null, ttlMs: CHAIN_TTL_MS, stale: !!failed },
    upstreamError: failed || null,
    freshness,
  };
}

// Fetch (or reuse) the raw NSE chain text for one expiry. Validation is
// regex-based to stay inside the free CPU budget; the client validates
// records.data itself before using any figure.
async function getChainText(expiry, deadline) {
  const cached = chainCache.get(expiry);
  if (cached && cached.expiresAt > Date.now()) return { ...cached, cacheHit: true };
  const failure = chainFailures.get(expiry);
  if (failure && Date.now() - failure.failedAt < FAIL_TTL_MS) {
    // Re-throw the SAME coded error: roll-forward keys off code
    // 'NO_ROWS', so a generic retry message would break fallback
    // for every request inside the 10 s failure-cache window.
    if (lastGood(expiry, failure)) return lastGood(expiry, failure);
    const err = new Error(failure.message);
    err.code = failure.code;
    throw err;
  }
  try {
    const url = new URL(`${NSE_BASE}/api/option-chain-v3`);
    url.searchParams.set('type', 'Indices');
    url.searchParams.set('symbol', 'NIFTY');
    url.searchParams.set('expiry', expiry);
    const text = await fetchNseText(url.toString(), deadline);
    // A block or maintenance page is an outage, not an expiry without rows.
    if (!/^\s*\{/.test(text)) throw new Error('NSE sent a page instead of data.');
    const spotMatch = /"underlyingValue"\s*:\s*([0-9]+(?:\.[0-9]+)?)/.exec(text);
    const spot = spotMatch ? Number(spotMatch[1]) : NaN;
    if (!Number.isFinite(spot) || spot <= 0 || !/"data"\s*:\s*\[\s*\{/.test(text)) {
      const err = new Error(`NSE returned no option rows for ${expiry}.`);
      err.code = 'NO_ROWS';
      throw err;
    }
    const tsMatch = /"timestamp"\s*:\s*"([^"]*)"/.exec(text);
    const entry = {
      text, spot, timestamp: tsMatch ? tsMatch[1] : '',
      fetchedAt: Date.now(), expiresAt: Date.now() + CHAIN_TTL_MS,
    };
    remember(chainCache, expiry, entry, CHAINS_KEPT);
    chainFailures.delete(expiry);
    return { ...entry, cacheHit: false };
  } catch (error) {
    const failed = { failedAt: Date.now(), code: error && error.code, message: errorText(error) };
    chainFailures.set(expiry, failed);
    const saved = lastGood(expiry, failed);
    if (saved) return saved;
    throw error;
  }
}

// The last chain NSE sent for this expiry, for when it stops answering. Not
// after NO_ROWS: there NSE did answer, and the expiry is over.
function lastGood(expiry, failure) {
  const saved = chainCache.get(expiry);
  if (!saved || failure.code === 'NO_ROWS' || Date.now() - saved.fetchedAt > STALE_MAX_MS) return null;
  return { ...saved, cacheHit: true, upstreamError: failure.message };
}

// Nearest-expiry roll-forward: try expiryDates[startIdx..] (max 3)
// while failures are NO_ROWS only. Any other failure (403, timeout)
// throws immediately — do not hammer NSE across the expiry list.
// Returns { chain, expiry, expiryDates } with expiryDates sliced to
// start at the expiry actually served (see header note).
async function getChainWithRollForward(expiryDates, startIdx, deadline) {
  const maxTries = Math.min(3, expiryDates.length - startIdx);
  let lastError = null;
  for (let i = 0; i < maxTries; i++) {
    const expiry = expiryDates[startIdx + i];
    try {
      const chain = await getChainText(expiry, deadline);
      return { chain, expiry, expiryDates: expiryDates.slice(startIdx + i) };
    } catch (error) {
      if (!error || error.code !== 'NO_ROWS') throw error;
      lastError = error;
    }
  }
  throw lastError;
}

// Inject expiryDates/selectedExpiry into records and meta at top level,
// textually. Upstream shape: {"records":{...},"filtered":{...}} — the
// client reads records.* only, so `filtered` is dropped to save CPU/bandwidth.
function buildChainBody(chain, expiry, expiryDates, requestedExpiry) {
  const meta = chainMeta({
    expiry, timestamp: chain.timestamp, fetchedAt: chain.fetchedAt, cacheHit: chain.cacheHit,
    upstreamError: chain.upstreamError, requestedExpiry,
  });
  const recordsStart = chain.text.indexOf('"records"');
  const filteredStart = chain.text.indexOf('"filtered"');
  if (recordsStart < 0) throw new Error('NSE chain payload shape changed (no records).');
  let records = filteredStart > recordsStart
    ? chain.text.slice(recordsStart, filteredStart).replace(/,\s*$/, '')
    : chain.text.slice(recordsStart, chain.text.lastIndexOf('}'));
  // adjust126: NSE v3 rows name their expiry `expiryDates` (plural
  // string); the client filters rows by `expiryDate` (singular) — the
  // Node server normalized this, the raw pass-through did not, so the
  // Pages Anchor Strike select read "No strikes" on a healthy chain.
  // Rename the string form only; the records-level expiryDates ARRAY
  // (injected below) is untouched.
  records = records.split('"expiryDates":"').join('"expiryDate":"');
  // records currently ends with the records object's closing brace.
  records = records.replace(/\}\s*$/,
    `,"expiryDates":${JSON.stringify(expiryDates)},"selectedExpiry":${JSON.stringify(expiry)}}`);
  return `{${records},"meta":${JSON.stringify(meta)}}`;
}

// Daily closes for the NIFTY 50 Stocks backtest, same answer as the local server.
const HISTORY_SYMBOL = /^(\^[A-Z0-9]{2,15}|[A-Z0-9][A-Z0-9&-]{0,19}\.(NS|BO))$/;
const HISTORY_TTL_MS = 30 * 60_000;
const historyCache = new Map(); // symbol -> { history, fetchedAt }

async function getHistory(symbol) {
  const saved = historyCache.get(symbol);
  if (saved && Date.now() - saved.fetchedAt < HISTORY_TTL_MS) return saved.history;
  const url = 'https://query1.finance.yahoo.com/v8/finance/chart/' +
    encodeURIComponent(symbol) + '?range=2y&interval=1d';
  const response = await fetch(url, {
    headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(5_000), // the page waits 6 s, then uses its bundled closes
    cache: 'no-store',
  });
  if (!response.ok) throw new Error(`Yahoo Finance returned HTTP ${response.status}.`);
  const result = (await response.json())?.chart?.result?.[0];
  const closes = result?.indicators?.quote?.[0]?.close || [];
  const offset = Number(result?.meta?.gmtoffset) || 0;
  const rows = (result?.timestamp || []).flatMap((at, i) => closes[i] > 0
    ? [{ date: new Date((at + offset) * 1000).toISOString().slice(0, 10), close: closes[i] }] : []);
  if (!rows.length) throw new Error('Yahoo Finance returned no history.');
  const history = {
    symbol: result.meta?.symbol || symbol, rows,
    meta: {
      schema: 'nifty-history-meta-v1', source: 'Yahoo Finance', range: '2y', interval: '1d',
      rows: rows.length, fetchedAt: new Date().toISOString(),
    },
  };
  historyCache.delete(symbol);
  historyCache.set(symbol, { history, fetchedAt: Date.now() });
  if (historyCache.size > 20) historyCache.delete(historyCache.keys().next().value);
  return history;
}

// Rule-based suggestion for the "Free Suggestions" button.
async function suggestion(request, env) {
  const text = await request.text();
  let body = null;
  try { body = text.length <= 10_000 ? JSON.parse(text) : null; } catch { /* answered below */ }
  const { dte, capPerLot, riskMult, spot, view } = body || {};
  if (![dte, capPerLot, riskMult, spot].every((n) => n != null && Number.isFinite(Number(n))) ||
    Number(spot) <= 0) {
    return json(request, env, 400, {
      error: 'Missing or invalid parameters: dte, capPerLot, riskMult, spot',
    });
  }
  return json(request, env, 200, ai.freeRecommend({
    view: view || 'neutral', capital: Number(capPerLot), spot: Number(spot), dte: Number(dte),
    risk: riskMult === 1.4 ? 'high' : riskMult === 0.7 ? 'low' : 'medium',
  }));
}

async function fetchYahooQuote(symbol) {
  const url = 'https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(symbol);
  const response = await fetch(url, {
    headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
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

async function getQuote(symbol) {
  const saved = quoteCache.get(symbol);
  if (saved && Date.now() - saved.fetchedAt < QUOTE_TTL_MS) return saved.quote;
  const quote = await fetchYahooQuote(symbol);
  remember(quoteCache, symbol, { quote, fetchedAt: Date.now() }, QUOTES_KEPT);
  return quote;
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

    if (url.pathname === '/api/history' && request.method === 'GET') {
      const symbol = (url.searchParams.get('symbol') || '').trim().toUpperCase();
      if (!HISTORY_SYMBOL.test(symbol)) {
        return json(request, env, 400, { error: 'symbol must be an index (^NSEI) or an NSE or BSE share (RELIANCE.NS).' });
      }
      try {
        return json(request, env, 200, await getHistory(symbol));
      } catch (error) {
        return upstreamError(request, env, error.name === 'TimeoutError'
          ? 'Yahoo Finance did not respond in time.' : error.message);
      }
    }

    if (url.pathname === '/api/free-recommendation' && request.method === 'POST') {
      return suggestion(request, env);
    }

    if (request.method !== 'GET') {
      // Honest not-ported-yet for the POST endpoints (client degrades visibly).
      return json(request, env, 501, {
        error: 'This endpoint is not available on the free Cloudflare Worker yet.',
      });
    }

    const deadline = Date.now() + REQUEST_BUDGET_MS;
    try {
      if (url.pathname === '/api/option-chain') {
        if (url.searchParams.get('symbol') !== 'NIFTY') {
          return json(request, env, 400, { error: 'Only the NIFTY option chain is supported.' });
        }
        const expiryDates = await getExpiryDates(deadline);
        const requestedExpiry = url.searchParams.get('expiry') || expiryDates[0];
        const requestedIdx = expiryDates.indexOf(requestedExpiry);
        if (requestedIdx < 0) {
          return json(request, env, 400, {
            error: 'The selected expiry is not in the current NSE contract list. Refresh and try again.',
          });
        }
        // Roll forward only from the nearest expiry (expiry-day empty
        // chain). Explicit farther expiry: serve exactly that or
        // error honestly — never silently change the user's tenor.
        const served = requestedIdx === 0
          ? await getChainWithRollForward(expiryDates, 0, deadline)
          : { chain: await getChainText(requestedExpiry, deadline), expiry: requestedExpiry, expiryDates };
        return new Response(
          buildChainBody(served.chain, served.expiry, served.expiryDates, requestedExpiry), {
            status: 200,
            headers: { ...corsHeaders(request, env), 'Content-Type': 'application/json; charset=utf-8' },
          });
      }

      if (url.pathname === '/api/nse') {
        const expiryDates = await getExpiryDates(deadline);
        const served = await getChainWithRollForward(expiryDates, 0, deadline);
        return json(request, env, 200, {
          spot: served.chain.spot, source: 'NSE', timestamp: served.chain.timestamp || '',
          expiry: served.expiry,
          meta: chainMeta({
            expiry: served.expiry, timestamp: served.chain.timestamp,
            fetchedAt: served.chain.fetchedAt, cacheHit: served.chain.cacheHit,
            upstreamError: served.chain.upstreamError,
            requestedExpiry: expiryDates[0],
          }),
        });
      }

      if (url.pathname === '/api/quote') {
        const symbol = (url.searchParams.get('symbol') || '').trim().toUpperCase();
        if (!symbol) return json(request, env, 400, { error: 'symbol is required.' });
        if (!QUOTE_SYMBOL.test(symbol)) {
          return json(request, env, 400, {
            error: 'Only indices (^NSEI) and NSE or BSE shares (RELIANCE.NS) are supported.',
          });
        }
        return json(request, env, 200, await getQuote(symbol));
      }

      return json(request, env, 404, { error: 'Not found.' });
    } catch (error) {
      return upstreamError(request, env, errorText(error).replace(/^NSE(?= did not)/, 'The price source'));
    }
  },
};
