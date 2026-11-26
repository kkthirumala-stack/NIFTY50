'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const net = require('node:net');
const path = require('node:path');
const test = require('node:test');

async function getAvailablePort() {
  const listener = net.createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const { port } = listener.address();
  listener.close();
  await once(listener, 'close');
  return port;
}

async function startServer({ preload = '', port, env = {} }) {
  const nodeArgs = [];
  if (preload) {
    const bridge = `
      import { createRequire } from 'node:module';
      const require = createRequire(${JSON.stringify(__filename)});
      require('node-fetch');
      require.cache[require.resolve('node-fetch')].exports = (...args) => globalThis.fetch(...args);
    `;
    nodeArgs.push('--import', `data:text/javascript,${encodeURIComponent(preload + bridge)}`);
  }
  nodeArgs.push(path.join(__dirname, 'Nifty_Option_Chain_Server.js'));
  const child = spawn(process.execPath, nodeArgs, {
    env: {
      ...process.env, HOST: '127.0.0.1', PORT: String(port), REDIS_URL: '', REDIS_HOST: '',
      GEMINI_ANALYSIS_ENABLED: 'false', GEMINI_API_KEY: '', GEMINI_MODEL: '', ...env
    },
    stdio: ['ignore', 'ignore', 'pipe']
  });
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => { stderr += chunk; });

  const baseUrl = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let attempt = 0; attempt < 50 && !ready; attempt += 1) {
    if (child.exitCode !== null) {
      throw new Error(`Server exited before becoming ready: ${stderr}`);
    }
    try {
      ready = (await fetch(`${baseUrl}/health`)).ok;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
  assert.equal(ready, true, `Server did not become ready: ${stderr}`);
  return { child, stderr, baseUrl };
}

test('coalesces simultaneous option-chain requests for the same expiry', async (t) => {
  const port = await getAvailablePort();
  const preload = `
    let chainFetchCount = 0;
    globalThis.fetch = async (input) => {
      await new Promise((resolve) => setTimeout(resolve, 40));
      if (String(input).includes('option-chain-contract-info')) {
        return { ok: true, json: async () => ({ expiryDates: ['05-Jun-2027'] }) };
      }
      chainFetchCount += 1;
      return {
        ok: true,
        json: async () => ({
          records: {
            underlyingValue: 24000,
            timestamp: 'chain-' + chainFetchCount,
            data: [{ expiryDates: '05-Jun-2027' }]
          }
        })
      };
    };
  `;
  const { child, baseUrl } = await startServer({ preload, port });
  t.after(() => child.kill());

  const endpoint = `${baseUrl}/api/option-chain?symbol=NIFTY`;
  const [firstResponse, secondResponse] = await Promise.all([
    fetch(endpoint),
    fetch(endpoint)
  ]);
  assert.equal(firstResponse.status, 200);
  assert.equal(secondResponse.status, 200);

  const first = await firstResponse.json();
  const second = await secondResponse.json();
  assert.equal(first.records.timestamp, 'chain-1');
  assert.equal(second.records.timestamp, first.records.timestamp);
});

test('accepts an ephemeral port value of 0', async (t) => {
  const preload = `
    globalThis.fetch = async (input) => {
      if (String(input).includes('option-chain-contract-info')) {
        return { ok: true, json: async () => ({ expiryDates: ['05-Jun-2027'] }) };
      }
      return {
        ok: true,
        json: async () => ({
          records: {
            underlyingValue: 24000,
            timestamp: 'chain-1',
            data: [{ expiryDates: '05-Jun-2027' }]
          }
        })
      };
    };
  `;

  const child = spawn(process.execPath, [
    '--import',
    `data:text/javascript,${encodeURIComponent(preload)}`,
    path.join(__dirname, 'Nifty_Option_Chain_Server.js')
  ], {
    env: { ...process.env, HOST: '127.0.0.1', PORT: '0' },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  t.after(() => child.kill());

  let port = null;
  for (let attempt = 0; attempt < 50 && !port; attempt += 1) {
    if (child.exitCode !== null) {
      throw new Error(`Server exited before becoming ready: ${stderr}`);
    }
    const match = stdout.match(/http:\/\/127\.0\.0\.1:(\d+)\//);
    if (match) {
      port = Number(match[1]);
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  assert.equal(child.exitCode, null, `Server exited before ready: ${stderr}`);
  assert.ok(port > 0, `Server did not report a real port: ${stdout || stderr}`);
  const response = await fetch(`http://127.0.0.1:${port}/health`);
  assert.equal(response.status, 200);
});

test('returns 502 with the NSE error message when NSE fails', async (t) => {
  const port = await getAvailablePort();
  const preload = `
    globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) });
  `;
  const { child, baseUrl } = await startServer({ preload, port });
  t.after(() => child.kill());

  const response = await fetch(`${baseUrl}/api/option-chain?symbol=NIFTY`);
  assert.equal(response.status, 502);
  const payload = await response.json();
  assert.equal(payload.error, 'NSE returned HTTP 503.');
});

test('rejects an invalid spot snapshot without caching it', async (t) => {
  const { child, baseUrl } = await startServer({
    port: await getAvailablePort(),
    preload: `
      let attempts = 0;
      globalThis.fetch = async (url) => ({
        ok: true, json: async () => String(url).includes('contract-info') ? { expiryDates: ['05-Jun-2027'] } :
          { records: { underlyingValue: ++attempts > 1 ? 24000 : null, data: [{ expiryDate: '05-Jun-2027' }] } }
      });
    `
  });
  t.after(() => child.kill());
  const endpoint = baseUrl + '/api/option-chain?symbol=NIFTY';
  const invalid = await fetch(endpoint);
  assert.equal(invalid.status, 502);
  assert.match((await invalid.json()).error, /no valid NIFTY spot/);
  const valid = await fetch(endpoint);
  assert.equal(valid.status, 200);
  assert.equal((await valid.json()).records.underlyingValue, 24000);
});

test('rejects a non-NIFTY symbol and an unknown expiry with 400', async (t) => {
  const port = await getAvailablePort();
  const preload = `
    globalThis.fetch = async (input) => {
      if (String(input).includes('option-chain-contract-info')) {
        return { ok: true, json: async () => ({ expiryDates: ['05-Jun-2027'] }) };
      }
      return {
        ok: true,
        json: async () => ({
          records: {
            underlyingValue: 24000,
            timestamp: 'chain-1',
            data: [{ expiryDates: '05-Jun-2027' }]
          }
        })
      };
    };
  `;
  const { child, baseUrl } = await startServer({ preload, port });
  t.after(() => child.kill());

  const wrongSymbol = await fetch(`${baseUrl}/api/option-chain?symbol=BANKNIFTY`);
  assert.equal(wrongSymbol.status, 400);
  assert.equal((await wrongSymbol.json()).error, 'Only the NIFTY option chain is supported.');

  const unknownExpiry = await fetch(`${baseUrl}/api/option-chain?symbol=NIFTY&expiry=01-Jan-2099`);
  assert.equal(unknownExpiry.status, 400);
  assert.equal(
    (await unknownExpiry.json()).error,
    'The selected expiry is not in the current NSE contract list. Refresh and try again.'
  );
});

test('serves the portfolio workbench route', async (t) => {
  const port = await getAvailablePort();
  const { child, baseUrl } = await startServer({ port });
  t.after(() => child.kill());

  const response = await fetch(`${baseUrl}/portfolio`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/html/);
  assert.match(await response.text(), /NIFTY Portfolio Workbench/);
});

test('serves the backtest simulator route in separate window', async (t) => {
  const port = await getAvailablePort();
  const { child, baseUrl } = await startServer({ port });
  t.after(() => child.kill());

  const response = await fetch(`${baseUrl}/backtest`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/html/);
  assert.match(await response.text(), /OPTIONS SIMULATOR &amp; BACKTESTER/);
});

test('serves only browser runtime assets and does not offer a URL proxy', async (t) => {
  const port = await getAvailablePort();
  const { child, baseUrl } = await startServer({ port });
  t.after(() => child.kill());

  for (const asset of ['payoff-math.js', 'backtest-core.js', 'libs/chart.umd.min.js', 'src/expand-boards.js']) {
    const response = await fetch(`${baseUrl}/${asset}`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /text\/javascript/);
  }
  for (const route of ['/api/proxy', '/package.json', '/Nifty_Option_Chain_Server.js', '/user_12leg_strategy.json']) {
    assert.equal((await fetch(baseUrl + route)).status, 404);
  }
});

const validAnalysis = {
  spot: 24000, lotSize: 65, legs: [{ action: 'BUY', type: 'CE', strike: 24000, entryPrice: 0, qty: 2 }]
};
const postAnalysis = (baseUrl, body, contentType = 'application/json') => fetch(baseUrl + '/api/analyze', {
  method: 'POST', headers: { 'Content-Type': contentType }, body
});

test('AI analysis is disabled unless explicitly configured', async (t) => {
  const { child, baseUrl } = await startServer({
    port: await getAvailablePort(), env: { GEMINI_API_KEY: 'test-only', GEMINI_MODEL: 'gemini-fake' }
  });
  t.after(() => child.kill());
  const response = await postAnalysis(baseUrl, JSON.stringify(validAnalysis));
  assert.equal(response.status, 503);
  assert.match((await response.json()).error, /not enabled/);
});

test('AI analysis validates input, sends the configured auth and actual lot size, and limits requests', async (t) => {
  const { child, baseUrl } = await startServer({
    port: await getAvailablePort(),
    env: { GEMINI_API_KEY: 'test-only', GEMINI_MODEL: 'gemini-fake', GEMINI_ANALYSIS_ENABLED: 'true' },
    preload: `
      let calls = 0;
      globalThis.fetch = async (url, opts) => {
        if (!String(url).endsWith('/gemini-fake:generateContent') || opts.headers['x-goog-api-key'] !== 'test-only' ||
            !opts.signal || !JSON.parse(opts.body).contents[0].parts[0].text.includes('Premium=0 Lots=2 Qty=130'))
          throw new Error('unexpected provider request');
        if (++calls === 1) return { ok: false };
        return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: 'Fixture analysis' }] } }] }) };
      };
    `
  });
  t.after(() => child.kill());
  assert.equal((await postAnalysis(baseUrl, 'null', 'text/plain')).status, 415);
  assert.equal((await postAnalysis(baseUrl, 'x'.repeat(16_385))).status, 413);
  for (const invalid of ['null', '{', JSON.stringify({ ...validAnalysis, legs: [null] }),
    JSON.stringify({ ...validAnalysis, lotSize: 1.5 })]) {
    assert.equal((await postAnalysis(baseUrl, invalid)).status, 400);
  }
  const payload = JSON.stringify(validAnalysis);
  const failed = await postAnalysis(baseUrl, payload);
  assert.equal(failed.status, 502);
  assert.deepEqual(await failed.json(), { error: 'AI analysis provider is unavailable.' });
  for (let i = 0; i < 9; i++) {
    const ok = await postAnalysis(baseUrl, payload);
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { analysis: 'Fixture analysis' });
  }
  assert.equal((await postAnalysis(baseUrl, payload)).status, 429);
  assert.equal((await fetch(baseUrl + '/health')).status, 200);
});
