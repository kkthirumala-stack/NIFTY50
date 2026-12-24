'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const { once } = require('node:events');
const path = require('node:path');
const { chromium } = require('playwright');

async function getAvailablePort() {
  const listener = net.createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const { port } = listener.address();
  listener.close();
  await once(listener, 'close');
  return port;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function startServer() {
  const port = await getAvailablePort();
  const serverProcess = spawn(process.execPath, [path.join(__dirname, '..', 'Nifty_Option_Chain_Server.js')], {
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port) },
    stdio: ['ignore', 'ignore', 'pipe']
  });
  let serverStderr = '';
  serverProcess.stderr.on('data', (chunk) => {
    serverStderr += chunk;
  });
  const baseUrl = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let i = 0; i < 50; i++) {
    if (serverProcess.exitCode !== null || serverProcess.signalCode !== null) break;
    try {
      const res = await fetch(`${baseUrl}/health`);
      if (res.ok) { ready = true; break; }
    } catch (_) { }
    await sleep(100);
  }
  if (!ready) {
    serverProcess.kill();
    throw new Error(`Server failed to start on ${baseUrl}: ${serverStderr}`);
  }
  return { serverProcess, baseUrl };
}

test('all served pages load without JS errors and render sigma ranges', async () => {
  const { serverProcess, baseUrl } = await startServer();
  try {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

      const pagesToCheck = [
        { url: `${baseUrl}/?legacy=1`, label: 'V2 (/?legacy=1)', sigmaId: 'msRange' },
        { url: `${baseUrl}/classic`, label: 'V1 (/classic)', sigmaId: 'dashRange' },
        { url: `${baseUrl}/ratio`, label: 'Ratio (/ratio)', sigmaId: 'oneSdBadge' },
        { url: `${baseUrl}/portfolio`, label: 'Portfolio (/portfolio)', sigmaId: null },
        { url: `${baseUrl}/backtest`, label: 'Backtest (/backtest)', sigmaId: null },
        { url: `${baseUrl}/ladder`, label: 'Ladder (/ladder)', sigmaId: null },
        { url: `${baseUrl}/gemini-review`, label: 'Gemini review (/gemini-review)', sigmaId: null }
      ];

      for (const { url, label, sigmaId } of pagesToCheck) {
        const errors = [];
        page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
        page.on('console', (msg) => { if (msg.type() === 'error' && !/status of 502|ERR_NAME_NOT_RESOLVED/.test(msg.text())) errors.push('console: ' + msg.text()); });

        const response = await page.goto(url, { waitUntil: 'load', timeout: 60000 });
        assert.ok(response && response.ok(), `${label} returned non-ok status`);
        await page.waitForTimeout(3000);

        assert.equal(errors.length, 0, `${label} had JS errors: ${errors.join(' | ')}`);

        if (sigmaId) {
          const sigmaText = await page.evaluate((id) => {
            const el = document.getElementById(id);
            return el ? el.textContent : null;
          }, sigmaId);
          assert.ok(sigmaText, `${label}: #${sigmaId} element missing`);
          assert.ok(!/NaN/i.test(sigmaText), `${label}: #${sigmaId} shows NaN: ${sigmaText}`);
          assert.ok(/\d/.test(sigmaText), `${label}: #${sigmaId} has no digits: ${sigmaText}`);
        }

        // Remove listeners for next page so errors don't accumulate.
        page.removeAllListeners('pageerror');
        page.removeAllListeners('console');
      }

      // The ratio page computes its structures from current market settings.
      // Verify its live risk classifier: short puts are bounded at spot zero,
      // while an uncovered short call has an unbounded upside loss.
      await page.goto(`${baseUrl}/ratio`, { waitUntil: 'load', timeout: 60000 });
      await page.waitForFunction(
        () => typeof window.__NIFTY_RATIO_STRATEGY_CATALOGUE === 'function',
        null,
        { timeout: 30000 }
      );
      const ratioCatalogue = await page.evaluate(() => window.__NIFTY_RATIO_STRATEGY_CATALOGUE());
      assert.equal(ratioCatalogue.length, 6, 'ratio builder should expose two core and four downside structures');
      const putFront = ratioCatalogue.find((item) => /Put Front Ratio/.test(item.name));
      const callFront = ratioCatalogue.find((item) => /Call Front Ratio/.test(item.name));
      const putBack = ratioCatalogue.find((item) => /ITM-Anchor Put Back Ratio/.test(item.name));
      assert.ok(putFront, 'put front ratio should be present');
      assert.ok(callFront, 'call front ratio should be present');
      assert.ok(putBack, 'put back ratio should be present');
      assert.equal(putFront.risk, 'Defined', 'short-put loss is bounded at spot zero');
      assert.equal(putBack.risk, 'Defined', 'put back ratio should have bounded loss');
      assert.equal(callFront.risk, 'Unlimited', 'uncovered short-call tail remains unlimited risk');

      await page.goto(`${baseUrl}/classic`, { waitUntil: 'load', timeout: 60000 });
      await page.waitForFunction(
        () => typeof window.__NIFTY_STRATEGY_CATALOGUE === 'function',
        null,
        { timeout: 30000 }
      );
      const mainCatalogue = await page.evaluate(() => window.__NIFTY_STRATEGY_CATALOGUE());
      const regimeStrategy = mainCatalogue.find((item) => /Canvas A1: Regime-Gated EM 1:4 Ratio/.test(item.name));
      assert.ok(regimeStrategy, 'regime-gated Canvas A1 strategy should be in the runtime catalogue');
      assert.equal(regimeStrategy.dynamicKind, 'regime-gated');
      assert.equal(regimeStrategy.risk, 'Unlimited');
    } finally {
      await browser.close();
    }
  } finally {
    serverProcess.kill();
  }
});
