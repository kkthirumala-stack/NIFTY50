'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { chromium } = require('playwright');
const test = require('node:test');

async function start(t) {
  const app = spawn(process.execPath, ['Nifty_Option_Chain_Server.js'], {
    env: { ...process.env, HOST: '127.0.0.1', PORT: '0', GEMINI_ANALYSIS_ENABLED: 'false' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  t.after(() => app.kill());
  return new Promise((resolve, reject) => {
    let stdout = '', stderr = '';
    const timer = setTimeout(() => reject(new Error(`Server startup timed out: ${stderr}`)), 5000);
    app.stderr.on('data', (chunk) => { stderr += chunk; });
    app.stdout.on('data', (chunk) => {
      stdout += chunk;
      const url = stdout.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
      if (url) { clearTimeout(timer); resolve(url); }
    });
    app.once('error', (error) => { clearTimeout(timer); reject(error); });
    app.once('exit', (code) => { clearTimeout(timer); reject(new Error(`Server exited (${code}): ${stderr}`)); });
  });
}

const expiryDate = '05-Jun-2027';
const chain = {
  records: {
    underlyingValue: 24000, timestamp: '04-Jun-2027 15:30:00', expiryDates: [expiryDate], selectedExpiry: expiryDate,
    data: Array.from({ length: 121 }, (_, i) => {
      const strikePrice = 21000 + 50 * i;
      const quote = { strikePrice, expiryDate, openInterest: 2000, changeinOpenInterest: 30, impliedVolatility: 16, lastPrice: 100 };
      return { strikePrice, expiryDate, CE: quote, PE: quote };
    })
  }
};

test('browser: builder, simulator, portfolio, and 375px layout', { timeout: 60_000 }, async (t) => {
  const base = await start(t);
  const browser = await chromium.launch({ channel: 'chromium' });
  t.after(() => browser.close());
  const context = await browser.newContext({ acceptDownloads: true });
  const errors = [];
  const watch = (page) => {
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('response', (response) => {
      if (response.status() >= 400 && response.url().startsWith(base) && !response.url().endsWith('/api/analyze')) {
        errors.push(`${response.status()} ${response.url()}`);
      }
    });
  };
  context.on('page', watch);
  await context.route('**/api/option-chain?**', (route) => route.fulfill({ json: chain }));
  const builder = await context.newPage();
  await builder.goto(base);
  await builder.waitForFunction(() => document.querySelector('#topSpot')?.textContent === '24,000.00');
  assert.equal(await builder.evaluate(() => window.historicalCsv), null);
  assert.equal(await builder.locator('#payoffEmpty').isVisible(), true);
  await builder.locator('#aiAnalyzeBtn').click();
  assert.match(await builder.locator('#aiOutput').textContent(), /Add at least one/);
  await builder.locator('#strategyListItems .strategy-list-row').first().click();
  await builder.locator('#payoffChart').waitFor({ state: 'visible' });
  assert.match(await builder.locator('#positionCount').textContent(), /\b[1-9]\d* legs?/);
  await builder.locator('#aiAnalyzeBtn2').click();
  await builder.waitForFunction(() => /not enabled/.test(document.querySelector('#aiOutput')?.textContent));
  assert.equal(await builder.locator('#aiAnalyzeBtn').isEnabled(), true);
  assert.equal(await builder.locator('#aiAnalyzeBtn2').isEnabled(), true);
  const panel = builder.getByRole('button', { name: 'Expand panel', exact: true });
  await panel.first().click();
  assert.equal(await builder.getByRole('button', { name: 'Restore panel' }).count(), 1);
  await builder.keyboard.press('Escape');
  assert.equal(await builder.getByRole('button', { name: 'Restore panel' }).count(), 0);
  await builder.locator('#tabBacktest').click();
  const popupPromise = builder.waitForEvent('popup');
  await builder.getByRole('button', { name: /Separate Window/ }).click();
  const simulator = await popupPromise;
  assert.equal(await simulator.evaluate(() => document.compatMode), 'CSS1Compat');
  await simulator.locator('#runDayWiseBtBtn').click();
  await simulator.locator('#dayWiseBtTableBody tr').first().waitFor();
  await simulator.getByRole('button', { name: /Expiry/ }).click();
  assert.equal(await simulator.locator('#opstraDteDisplay').textContent(), '0.0 Days');
  const simulatorDownload = simulator.waitForEvent('download');
  await simulator.getByRole('button', { name: /Export CSV/ }).click();
  assert.match((await simulatorDownload).suggestedFilename(), /\.csv$/);
  await simulator.locator('#runDayWiseMcBtn').click();
  assert.match(await simulator.locator('#scenarioStatus').textContent(), /20/);

  await builder.getByRole('button', { name: /Expiry Engine/ }).click();
  await builder.locator('#btSpeedMode').selectOption('sample5');
  const csv = builder.locator('#btHistoricalCsv');
  await csv.setInputFiles({
    name: 'history.csv', mimeType: 'text/csv',
    buffer: Buffer.from('date,expiry,spot,iv\n2026-03-03,2026-03-10,24000,16\n2026-03-10,2026-03-10,24100,17\n')
  });
  await builder.locator('#btImportHistoricalBtn').click();
  await builder.waitForFunction(() => window.historicalCsv?.observations?.length === 2);
  await csv.setInputFiles({ name: 'invalid.csv', mimeType: 'text/csv', buffer: Buffer.from('a,b\n1,2') });
  await builder.locator('#btImportHistoricalBtn').click();
  await builder.waitForFunction(() => /Previous CSV is still active/.test(document.querySelector('#btHistoricalStatus')?.textContent));
  await builder.locator('#btClearHistoricalBtn').click();
  assert.equal(await builder.evaluate(() => window.historicalCsv), null);

  const portfolio = await context.newPage();
  await portfolio.goto(base + '/portfolio');
  await portfolio.locator('#addCallBtn').click();
  await portfolio.getByRole('spinbutton', { name: 'Position 1 entry price' }).fill('100');
  await portfolio.locator('#calculateScenarioBtn').click();
  await portfolio.locator('#portfolioName').fill('Test hedge');
  await portfolio.locator('#savePortfolioBtn').click();
  await portfolio.reload();
  await portfolio.locator('#savedPortfolios').selectOption({ label: 'Test hedge' });
  await portfolio.locator('#loadPortfolioBtn').click();
  assert.match(await portfolio.locator('#savedStatus').textContent(), /Loaded "Test hedge"/);
  const portfolioDownload = portfolio.waitForEvent('download');
  await portfolio.locator('#exportBtn').click();
  assert.match((await portfolioDownload).suggestedFilename(), /\.csv$/);

  const mobile = await browser.newContext({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true });
  mobile.on('page', watch);
  await mobile.route('**/api/option-chain?**', (route) => route.fulfill({ json: chain }));
  await Promise.all(['/', '/portfolio', '/backtest'].map(async (path) => {
    const page = await mobile.newPage();
    await page.goto(base + path);
    assert.deepEqual(await page.evaluate(() => [window.innerWidth, document.documentElement.scrollWidth]), [375, 375], path);
    if (path === '/') {
      await page.waitForFunction(() => document.querySelector('#mktStatusChip')?.textContent === 'NSE Snapshot');
      await page.locator('#strategyListItems .strategy-list-row').first().click();
      await page.locator('#tabBacktest').click();
      assert.deepEqual(await page.evaluate(() => [window.innerWidth, document.documentElement.scrollWidth]), [375, 375], 'embedded simulator');
    }
  }));
  assert.deepEqual(errors, []);

  const outage = await browser.newContext();
  const offline = await outage.newPage();
  const offlineErrors = [];
  offline.on('pageerror', (error) => offlineErrors.push(error.message));
  let nseAvailable = false;
  await outage.route('**/api/option-chain?**', (route) => {
    if (!nseAvailable) return route.fulfill({ status: 502, json: { error: 'NSE unavailable in fixture.' } });
    assert.equal(new URL(route.request().url()).searchParams.has('expiry'), false);
    return route.fulfill({ json: chain });
  });
  await offline.goto(base);
  await offline.waitForFunction(() => document.querySelector('#mktStatusChip')?.textContent === 'NSE Unavailable');
  assert.equal(await offline.locator('#topSpot').textContent(), '--');
  assert.match(await offline.locator('#statRow').textContent(), /Model spot/);
  await offline.locator('#strategyListItems .strategy-list-row').first().click();
  await offline.locator('#payoffChart').waitFor({ state: 'visible' });
  nseAvailable = true;
  await offline.locator('#refreshBtn').click();
  await offline.waitForFunction(() => document.querySelector('#mktStatusChip')?.textContent === 'NSE Snapshot');
  assert.deepEqual(offlineErrors, []);
});
