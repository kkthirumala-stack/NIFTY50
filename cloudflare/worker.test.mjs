import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker, { __resetCachesForTests } from './worker.mjs';
import ai from '../src/services/ai.js';

const ENV = { ALLOWED_ORIGINS: 'https://kkthirumala-stack.github.io' };
const req = (path, init = {}) =>
  new Request('https://nifty-api.example.workers.dev' + path, init);

test('health + CORS allowlist', async () => {
  const ok = await worker.fetch(req('/health', {
    headers: { Origin: 'https://kkthirumala-stack.github.io' },
  }), ENV);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('Access-Control-Allow-Origin'),
    'https://kkthirumala-stack.github.io');
  const evil = await worker.fetch(req('/health', {
    headers: { Origin: 'https://evil.example' },
  }), ENV);
  assert.equal(evil.headers.get('Access-Control-Allow-Origin'), null);
});

test('option-chain: textual meta injection, soft envelope on NSE 403', async () => {
  const realFetch = globalThis.fetch;
  let mode = 'ok';
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (mode === '403') return new Response('blocked', { status: 403 });
    if (u.includes('option-chain-contract-info')) {
      return Response.json({ expiryDates: ['06-Jan-2027', '13-Jan-2027'] });
    }
    if (u.includes('option-chain-v3')) {
      return new Response(JSON.stringify({
        records: {
          underlyingValue: 25274.85, timestamp: '29-Dec-2026 15:30:00',
          data: [{ strikePrice: 25300, expiryDates: '06-Jan-2027', CE: { lastPrice: 10 }, PE: { lastPrice: 12 } }],
        },
        filtered: { data: [] },
      }), { headers: { 'Content-Type': 'application/json' } });
    }
    throw new Error('unexpected ' + u);
  };
  try {
    const res = await worker.fetch(req('/api/option-chain?symbol=NIFTY'), ENV);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.records.underlyingValue, 25274.85);
    assert.deepEqual(body.records.expiryDates, ['06-Jan-2027', '13-Jan-2027']);
    assert.equal(body.records.selectedExpiry, '06-Jan-2027');
    assert.equal(body.records.data.length, 1);
    // adjust126: row expiry renamed plural->singular for the client filter,
    // records-level expiryDates array intact (asserted above)
    assert.equal(body.records.data[0].expiryDate, '06-Jan-2027');
    assert.equal(body.records.data[0].expiryDates, undefined);
    assert.equal(body.filtered, undefined);
    assert.equal(body.meta.schema, 'nifty-chain-meta-v1');
    assert.equal(body.meta.freshness.live, false); // old stamp, never labelled live

    const bad = await worker.fetch(req('/api/option-chain?symbol=BANKNIFTY'), ENV);
    assert.equal(bad.status, 400);

    mode = '403';
    const soft = await worker.fetch(req('/api/quote?symbol=%5EINDIAVIX'), ENV);
    // Yahoo also goes through the mocked fetch -> 403 -> soft envelope, not 502
    assert.equal(soft.status, 200);
    const softBody = await soft.json();
    assert.equal(softBody.ok, false);
    assert.equal(softBody.meta.freshness.live, false);
  } finally {
    globalThis.fetch = realFetch;
  }
});

const suggest = (body) => worker.fetch(
  req('/api/free-recommendation', { method: 'POST', body: JSON.stringify(body) }), ENV);

test('Free Suggestions: same answer as the local server, bad input refused', async () => {
  const ask = { dte: 53, capPerLot: 50000, riskMult: 1.5, spot: 25300 };
  for (const view of ['neutral', 'bullish', 'bearish', 'volatile']) {
    const res = await suggest({ ...ask, view });
    assert.equal(res.status, 200);
    const want = ai.freeRecommend({ view, capital: 50000, risk: 'medium', spot: 25300, dte: 53 });
    assert.deepEqual(await res.json(), JSON.parse(JSON.stringify(want)));
    assert.ok(want.legs.length > 1);
  }
  for (const bad of [{}, null, { ...ask, spot: 0 }, { ...ask, dte: 'x' }, { ...ask, pad: 'x'.repeat(20000) }])
    assert.equal((await suggest(bad)).status, 400);
});

test('/api/history: dated closes, remembered; only Indian symbols', async () => {
  const realFetch = globalThis.fetch;
  let calls = 0;
  let ok = true;
  globalThis.fetch = async () => {
    calls++;
    if (!ok) return new Response('', { status: 429 });
    return Response.json({ chart: { result: [{
      meta: { symbol: 'M&M.NS', gmtoffset: 19800 },
      timestamp: [1766764800, 1766851200, 1766937600],
      indicators: { quote: [{ close: [1210.5, null, 1234.25] }] },
    }] } });
  };
  const get = (symbol) => worker.fetch(req('/api/history?symbol=' + encodeURIComponent(symbol)), ENV);
  try {
    for (let i = 0; i < 2; i++) {
      const body = await (await get('M&M.NS')).json();
      assert.deepEqual(body.rows, [
        { date: '2025-12-26', close: 1210.5 },
        { date: '2025-12-28', close: 1234.25 },
      ]);
    }
    assert.equal(calls, 1);
    for (const bad of ['', 'AAPL', 'BTC-USD', '../x.NS']) assert.equal((await get(bad)).status, 400);
    ok = false;
    const down = await (await get('TCS.NS')).json();
    assert.equal(down.ok, false);
    assert.match(down.error, /HTTP 429/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('expiry-day roll-forward: nearest empty -> next expiry, sliced list', async () => {
  __resetCachesForTests();
  const realFetch = globalThis.fetch;
  // 29-Dec-2026 listed first but empty (expiry day after close, as
  // observed live); 05-Jan-2027 has rows; far 02-Feb-2027 empty.
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('option-chain-contract-info')) {
      return Response.json({
        expiryDates: ['29-Dec-2026', '05-Jan-2027', '12-Jan-2027', '02-Feb-2027'],
      });
    }
    if (u.includes('option-chain-v3')) {
      const expiry = new URL(u).searchParams.get('expiry');
      const hasRows = expiry === '05-Jan-2027' || expiry === '12-Jan-2027';
      return new Response(JSON.stringify({
        records: {
          underlyingValue: 25274.85, timestamp: '29-Dec-2026 15:45:00',
          data: hasRows
            ? [{ strikePrice: 25300, expiryDates: expiry, CE: { lastPrice: 10 }, PE: { lastPrice: 12 } }] : [],
        },
        filtered: { data: [] },
      }), { headers: { 'Content-Type': 'application/json' } });
    }
    throw new Error('unexpected ' + u);
  };
  try {
    // Default (no expiry): rolls to 05-Jan, list sliced so the
    // client's expiryDates[0] default matches the served chain.
    const res = await worker.fetch(req('/api/option-chain?symbol=NIFTY'), ENV);
    const body = await res.json();
    assert.equal(body.records.selectedExpiry, '05-Jan-2027');
    assert.deepEqual(body.records.expiryDates,
      ['05-Jan-2027', '12-Jan-2027', '02-Feb-2027']);
    assert.equal(body.records.data.length, 1);
    // adjust126: row expiry renamed plural->singular for the client filter,
    // records-level expiryDates array intact (asserted above)
    assert.equal(body.records.data[0].expiryDate, '05-Jan-2027');
    assert.equal(body.records.data[0].expiryDates, undefined);
    assert.equal(body.meta.expiry, '05-Jan-2027');
    assert.equal(body.meta.requestedExpiry, '29-Dec-2026');
    assert.equal(body.meta.expiryFallback, true);
    assert.equal(body.meta.freshness.live, false);

    // Explicit nearest (saved state.expiry=29-Dec): same roll-forward,
    // incl. inside the 10 s failure-cache window.
    const explicit = await worker.fetch(
      req('/api/option-chain?symbol=NIFTY&expiry=29-Dec-2026'), ENV);
    assert.equal((await explicit.json()).records.selectedExpiry, '05-Jan-2027');

    // /api/nse rolls forward too and names the served expiry.
    const nse = await worker.fetch(req('/api/nse'), ENV);
    const nseBody = await nse.json();
    assert.equal(nseBody.spot, 25274.85);
    assert.equal(nseBody.expiry, '05-Jan-2027');
    assert.equal(nseBody.meta.expiryFallback, true);

    // Explicit far expiry with no rows: honest soft error, no tenor jump.
    const far = await worker.fetch(
      req('/api/option-chain?symbol=NIFTY&expiry=02-Feb-2027'), ENV);
    const farBody = await far.json();
    assert.equal(farBody.ok, false);
    assert.match(farBody.error, /no option rows for 02-Feb-2027/);
  } finally {
    globalThis.fetch = realFetch;
    __resetCachesForTests();
  }
});

test('POST endpoints honestly not ported yet', async () => {
  const res = await worker.fetch(req('/api/greeks', { method: 'POST' }), ENV);
  assert.equal(res.status, 501);
  assert.match((await res.json()).error, /not available/);
});

// A pretend NSE: `mode` decides how it answers, `calls` counts chain requests.
async function withNse(run) {
  __resetCachesForTests();
  const real = { fetch: globalThis.fetch, now: Date.now };
  const nse = { mode: 'ok', calls: 0, skipMs: 0, timestamp: '01-Jan-2027 11:00:00' };
  // Friday 1 Jan 2027, 11:01 am IST
  Date.now = () => Date.parse('2027-01-01T11:01:00+05:30') + nse.skipMs;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/api/option-chain-v3')) nse.calls++;
    if (nse.mode === '403') return new Response('blocked', { status: 403 });
    if (nse.mode === 'page') return new Response('<html>maintenance</html>');
    if (nse.mode === 'hang') {
      nse.skipMs += 6000;
      throw Object.assign(new Error('The operation timed out'), { name: 'TimeoutError' });
    }
    if (u.includes('yahoo')) {
      nse.calls++;
      return Response.json({ chart: { result: [{ meta: { symbol: '^INDIAVIX', regularMarketPrice: 9.5 } }] } });
    }
    if (u.includes('contract-info')) return Response.json({ expiryDates: ['05-Jan-2027', '12-Jan-2027'] });
    const data = nse.mode === 'empty' ? [] : [{ strikePrice: 25300, CE: { lastPrice: 10 } }];
    return Response.json({ records: { underlyingValue: 25300, timestamp: nse.timestamp, data }, filtered: {} });
  };
  const get = async (path) => (await worker.fetch(req(path), ENV)).json();
  try {
    await run(nse, get);
  } finally {
    globalThis.fetch = real.fetch;
    Date.now = real.now;
    __resetCachesForTests();
  }
}
const CHAIN = '/api/option-chain?symbol=NIFTY';

test('when NSE stops answering, the last chain is served and never called live', async () => {
  await withNse(async (nse, get) => {
    const first = await get(CHAIN);
    assert.equal(first.meta.freshness.live, true);
    assert.equal(first.meta.cache.stale, false);
    for (const mode of ['403', 'page', 'hang']) {
      nse.mode = mode;
      nse.skipMs += 2 * 60_000; // both lists expired
      const body = await get(CHAIN);
      assert.equal(body.records.underlyingValue, 25300, mode);
      assert.equal(body.meta.cache.stale, true, mode);
      assert.equal(body.meta.freshness.live, false, mode);
      assert.match(body.meta.freshness.label, /NSE not answering — last chain 01-Jan-2027 11:00:00/);
      assert.ok(body.meta.upstreamError, mode);
    }
    nse.skipMs += 25 * 3600_000;
    assert.equal((await get(CHAIN)).ok, false, 'a day-old chain is not served');
    nse.mode = 'ok';
    nse.skipMs += 60_000;
    assert.equal((await get(CHAIN)).meta.cache.stale, false, 'recovers');
  });
});

test('a failing NSE is not asked again for ten seconds', async () => {
  await withNse(async (nse, get) => {
    await get(CHAIN);
    nse.mode = '403';
    nse.skipMs = 2 * 60_000;
    await get(CHAIN);
    const { calls } = nse;
    await get(CHAIN);
    assert.equal(nse.calls, calls);
  });
});

test('an expiry NSE says is over is not served from the last chain', async () => {
  await withNse(async (nse, get) => {
    await get(CHAIN);
    nse.mode = 'empty';
    nse.skipMs = 10_000;
    assert.match((await get(CHAIN)).error, /no option rows/);
  });
});

test('one request never outlasts the page, which gives up after 10 s', async () => {
  await withNse(async (nse, get) => {
    nse.mode = 'hang';
    const body = await get(CHAIN);
    assert.equal(body.ok, false);
    assert.match(body.error, /did not respond in time/);
    assert.ok(nse.skipMs < 10_000);
  });
});

test('quotes: only Indian symbols, and repeats within 30 s come from memory', async () => {
  await withNse(async (nse, get) => {
    for (const bad of ['BTC-USD', '../v7/quote', 'AAPL', 'x'.repeat(40)]) {
      const res = await worker.fetch(req('/api/quote?symbol=' + encodeURIComponent(bad)), ENV);
      assert.equal(res.status, 400, bad);
    }
    assert.equal(nse.calls, 0);
    for (const good of ['^INDIAVIX', '^INDIAVIX', 'M&M.NS', 'BAJAJ-AUTO.NS'])
      assert.equal((await get('/api/quote?symbol=' + encodeURIComponent(good))).price, 9.5);
    assert.equal(nse.calls, 3);
  });
});
