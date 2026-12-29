// Standalone tests (not in npm test yet): node --test cloudflare/worker.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from './worker.mjs';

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
          data: [{ strikePrice: 25300, CE: { lastPrice: 10 }, PE: { lastPrice: 12 } }],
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

test('POST endpoints honestly not ported yet', async () => {
  const res = await worker.fetch(req('/api/free-recommendation', { method: 'POST' }), ENV);
  assert.equal(res.status, 501);
  assert.match((await res.json()).error, /not available/);
});
